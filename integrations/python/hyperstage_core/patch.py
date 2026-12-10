"""Bridge protocol v1 patch ops: builders, validation and a local `apply_patch` that behaves like
`applyPatch` in @hyperstage/interop bridge-protocol.ts (used for offline export and to keep the
host's copy of the scene in sync with `patched` broadcasts)."""
from __future__ import annotations

import copy
from typing import Any, Dict, List, Optional, Sequence, Tuple

from .hsmath import Quat, Vec3, euler_deg_from_quat, quat_from_euler_deg, quat_inverse, quat_mul, quat_normalize, round_vec, rotate
from .resolve import GEOMETRY_KINDS
from .schema import validate_scene

PatchOp = Dict[str, Any]
OP_NAMES = ("set_transform", "set_material", "set_physics", "add_node", "remove_node", "set_entity", "remove_entity")


class PatchError(ValueError):
    pass


def clean_euler(q: Sequence[float]) -> Vec3:
    """Euler XYZ degrees rounded to micro-degrees, with -0 and tiny noise removed."""
    e = round_vec(euler_deg_from_quat(quat_normalize(q)))
    return [0.0 if abs(x) < 1e-6 else x for x in e]


def node_rotation_from_world(node: Dict[str, Any], world_r: Sequence[float]) -> Vec3:
    """Authored `rotationDeg` for a geometry node whose final world orientation is `world_r`
    (ramps carry their slope tilt in the world orientation, not in rotationDeg)."""
    q = list(world_r)
    if node.get("kind") == "ramp":
        tilt = quat_from_euler_deg([0.0, 0.0, node.get("angleDeg", 0.0)])
        q = quat_mul(q, quat_inverse(tilt))
    return clean_euler(q)


def set_transform(node_id: str, position: Optional[Sequence[float]] = None, rotation_deg: Optional[Sequence[float]] = None) -> PatchOp:
    op: PatchOp = {"op": "set_transform", "id": node_id}
    if position is not None:
        op["position"] = round_vec(position)
    if rotation_deg is not None:
        op["rotationDeg"] = [float(x) for x in rotation_deg]
    return op


def validate_op(op: Any) -> None:
    if not isinstance(op, dict) or op.get("op") not in OP_NAMES:
        raise PatchError(f"unknown patch op {op!r}")
    allowed = {
        "set_transform": {"op", "id", "position", "rotationDeg"},
        "set_material": {"op", "id", "material"},
        "set_physics": {"op", "id", "physics"},
        "add_node": {"op", "node", "index"},
        "remove_node": {"op", "id"},
        "set_entity": {"op", "entity"},
        "remove_entity": {"op", "id"},
    }[op["op"]]
    extra = set(op) - allowed
    if extra:
        raise PatchError(f'{op["op"]}: unexpected keys {sorted(extra)}')


def _replace(scene: Dict[str, Any], node_id: str, fn) -> bool:
    for i, n in enumerate(scene["nodes"]):
        if n["id"] == node_id:
            scene["nodes"][i] = fn(n)
            return True
    return False


def apply_patch(scene_in: Dict[str, Any], ops: Sequence[PatchOp], validate: bool = True) -> Tuple[Dict[str, Any], List[str]]:
    scene = copy.deepcopy(scene_in)
    removed: List[str] = []
    for op in ops:
        validate_op(op)
        kind = op["op"]
        if kind == "set_transform":
            def upd(node: Dict[str, Any]) -> Dict[str, Any]:
                if node["kind"] == "camera":
                    if "position" not in op:
                        return node
                    d = [op["position"][i] - node["position"][i] for i in range(3)]
                    return {**node, "position": list(op["position"]), "target": [node["target"][i] + d[i] for i in range(3)]}
                if node["kind"] in ("light", "spawn", "goal"):
                    if "rotationDeg" in op:
                        raise PatchError(f'{node["kind"]} "{node["id"]}" has no rotation')
                    return node if "position" not in op else {**node, "position": list(op["position"])}
                out = dict(node)
                if "position" in op:
                    out["position"] = list(op["position"])
                    out.pop("snapTo", None)
                if "rotationDeg" in op:
                    out["rotationDeg"] = list(op["rotationDeg"])
                return out

            if not _replace(scene, op["id"], upd):
                entities = scene.get("entities") or []
                idx = next((i for i, e in enumerate(entities) if e["id"] == op["id"]), -1)
                if idx < 0:
                    raise PatchError(f'set_transform: unknown node or entity "{op["id"]}"')
                if entities[idx]["kind"] == "door":
                    raise PatchError(f'set_transform: door "{op["id"]}" moves with its node "{entities[idx]["nodeId"]}"')
                if "position" in op:
                    entities[idx] = {**entities[idx], "position": list(op["position"])}
        elif kind in ("set_material", "set_physics"):
            def upd2(node: Dict[str, Any]) -> Dict[str, Any]:
                if node["kind"] not in GEOMETRY_KINDS:
                    raise PatchError(f'{kind}: "{op["id"]}" is a {node["kind"]} node, not geometry')
                out = dict(node)
                if kind == "set_material":
                    out["material"] = copy.deepcopy(op["material"])
                elif op["physics"] is None:
                    out.pop("physics", None)
                else:
                    out["physics"] = copy.deepcopy(op["physics"])
                return out

            if not _replace(scene, op["id"], upd2):
                raise PatchError(f'{kind}: unknown node "{op["id"]}"')
        elif kind == "add_node":
            node = op["node"]
            if any(n["id"] == node["id"] for n in scene["nodes"]):
                raise PatchError(f'add_node: id "{node["id"]}" already exists')
            index = min(op.get("index", len(scene["nodes"])), len(scene["nodes"]))
            scene["nodes"].insert(index, copy.deepcopy(node))
        elif kind == "remove_node":
            nid = op["id"]
            idx = next((i for i, n in enumerate(scene["nodes"]) if n["id"] == nid), -1)
            if idx < 0:
                raise PatchError(f'remove_node: unknown node "{nid}"')
            scene["nodes"].pop(idx)

            def gone(x: str) -> bool:
                return x == nid or x.startswith(nid + ".")

            if scene.get("joints") is not None:
                keep = []
                for j in scene["joints"]:
                    if gone(j["bodyA"]) or gone(j["bodyB"]):
                        removed.append(j["id"])
                    else:
                        keep.append(j)
                scene["joints"] = keep
            if scene.get("entities") is not None:
                keep = []
                for e in scene["entities"]:
                    if e["kind"] == "door" and gone(e["nodeId"]):
                        removed.append(e["id"])
                    else:
                        keep.append(e)
                scene["entities"] = keep
            if scene.get("triggers") is not None:
                joint_ids = {j["id"] for j in scene.get("joints") or []}
                keep = []
                for t in scene["triggers"]:
                    if gone(t["onEnterNodeId"]) or gone(t["targetId"]) or (t["action"] == "enable_motor" and t["targetId"] not in joint_ids):
                        removed.append(t["id"])
                    else:
                        keep.append(t)
                scene["triggers"] = keep
            for n in scene["nodes"]:
                if n["kind"] in GEOMETRY_KINDS and n.get("snapTo") is not None and gone(n["snapTo"]["target"]):
                    raise PatchError(f'remove_node: "{n["id"]}" snaps to "{nid}"; move it first (set_transform)')
        elif kind == "set_entity":
            entities = scene.setdefault("entities", [])
            idx = next((i for i, e in enumerate(entities) if e["id"] == op["entity"]["id"]), -1)
            if idx >= 0:
                entities[idx] = copy.deepcopy(op["entity"])
            else:
                entities.append(copy.deepcopy(op["entity"]))
        elif kind == "remove_entity":
            entities = scene.get("entities") or []
            idx = next((i for i, e in enumerate(entities) if e["id"] == op["id"]), -1)
            if idx < 0:
                raise PatchError(f'remove_entity: unknown entity "{op["id"]}"')
            entities.pop(idx)
    if validate:
        validate_scene(scene)
    return scene, removed


def world_point_to_local(t: Sequence[float], r: Sequence[float], p: Sequence[float]) -> Vec3:
    return rotate(quat_inverse(r), [p[i] - t[i] for i in range(3)])


def quat_close(a: Quat, b: Quat, eps: float = 1e-6) -> bool:
    return 1 - abs(sum(x * y for x, y in zip(a, b))) < eps
