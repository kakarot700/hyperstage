"""Host state -> HyperStage edits.

Hosts (Blender, Unreal, ...) report what an imported object looks like now (`HostState`, already
converted back to HyperStage space). `diff_ops` turns the differences against the import plan into
bridge patch ops; `export_scene` applies them to the authored scene for a file export. Unchanged
objects produce no ops, so snapTo relations, prefab instances and every authored field survive a
round trip untouched."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Sequence, Tuple

from .hsmath import Quat, Vec3, length, quat_axes, round_vec, sub, vec_equal
from .materials import material_input_from_resolved, resolve_material
from .patch import PatchOp, apply_patch, clean_euler, node_rotation_from_world, quat_close
from .plan import ImportPlan, PlanNode
from .resolve import GEOMETRY_KINDS

POS_EPS = 1e-4
ROT_EPS = 1e-7


@dataclass
class HostState:
    """Current state of one host object, in HyperStage space."""

    world_t: Vec3
    world_r: Quat
    #: Physics as the host sees it (None = no rigid body / not reported).
    physics: Optional[Dict[str, Any]] = None
    #: Resolved PBR material as the host sees it (None = not reported).
    material: Optional[Dict[str, Any]] = None


@dataclass
class NewObject:
    """An object authored in the host that HyperStage has never seen (exported as a new node)."""

    node: Dict[str, Any]


@dataclass
class DiffResult:
    ops: List[PatchOp] = field(default_factory=list)
    warnings: List[str] = field(default_factory=list)
    camera_targets: Dict[str, Vec3] = field(default_factory=dict)


def _physics_equal(a: Optional[Dict[str, Any]], b: Optional[Dict[str, Any]]) -> bool:
    a = a or {"body": "static"}
    b = b or {"body": "static"}
    if a.get("body", "static") != b.get("body", "static"):
        return False
    for key in ("mass", "friction", "restitution"):
        va, vb = a.get(key), b.get(key)
        if va is None and vb is None:
            continue
        if va is None or vb is None or abs(float(va) - float(vb)) > 1e-4:
            return False
    return bool(a.get("allowTip", False)) == bool(b.get("allowTip", False))


def _material_equal(a: Dict[str, Any], b: Dict[str, Any]) -> bool:
    for key in ("metalness", "roughness", "opacity", "emissiveIntensity"):
        if abs(float(a[key]) - float(b[key])) > 2e-3:
            return False
    return a["color"].lower() == b["color"].lower() and (a["emissiveIntensity"] == 0 or a["emissive"].lower() == b["emissive"].lower())


def _merge_physics(authored: Optional[Dict[str, Any]], host: Dict[str, Any]) -> Dict[str, Any]:
    """Host physics with authored keys the host cannot represent (e.g. allowTip) kept."""
    out = {k: v for k, v in host.items() if v is not None}
    if authored and "allowTip" in authored and "allowTip" not in out:
        out["allowTip"] = authored["allowTip"]
    return out


def diff_ops(plan: ImportPlan, states: Dict[str, HostState], removed: Sequence[str] = (), new_objects: Sequence[NewObject] = ()) -> DiffResult:
    result = DiffResult()
    for pn in plan.nodes:
        if pn.role not in ("node", "entity", "instanceChild"):
            continue
        state = states.get(pn.id)
        if state is None:
            continue
        moved = not vec_equal(state.world_t, pn.world_t, POS_EPS)
        turned = not quat_close(state.world_r, pn.world_r, ROT_EPS)
        if pn.role == "instanceChild":
            if moved or turned:
                result.warnings.append(f'"{pn.id}" is part of a prefab instance; move the instance instead (child transforms are not exported)')
            _child_overrides(pn, state, result)
            continue
        if pn.role == "entity":
            if pn.kind != "door" and moved:
                result.ops.append({"op": "set_transform", "id": pn.id, "position": round_vec(state.world_t)})
            continue
        kind = pn.kind
        if kind == "camera":
            if moved:
                result.ops.append({"op": "set_transform", "id": pn.id, "position": round_vec(state.world_t)})
            if turned:
                dist = length(sub(pn.node["target"], pn.node["position"])) or 1.0
                fwd = quat_axes(state.world_r)[2]
                result.camera_targets[pn.id] = round_vec([state.world_t[i] - fwd[i] * dist for i in range(3)])
            continue
        if kind in ("light", "spawn", "goal"):
            if moved:
                result.ops.append({"op": "set_transform", "id": pn.id, "position": round_vec(state.world_t)})
            continue
        op: PatchOp = {"op": "set_transform", "id": pn.id}
        if moved:
            op["position"] = round_vec(state.world_t)
        if turned:
            op["rotationDeg"] = clean_euler(state.world_r) if kind == "instance" else node_rotation_from_world(pn.node, state.world_r)
        if len(op) > 2:
            result.ops.append(op)
        if kind in GEOMETRY_KINDS:
            authored = pn.source.get("physics") if pn.source else None
            if state.physics is not None and not _physics_equal(authored, state.physics):
                physics = _merge_physics(authored, state.physics)
                result.ops.append({"op": "set_physics", "id": pn.id, "physics": None if physics == {"body": "static"} and authored is None else physics})
            if state.material is not None and not _material_equal(resolve_material(pn.source.get("material") if pn.source else None), state.material):
                result.ops.append({"op": "set_material", "id": pn.id, "material": material_input_from_resolved(state.material)})
    for obj in new_objects:
        result.ops.append({"op": "add_node", "node": obj.node})
    entity_ids = {pn.id for pn in plan.nodes if pn.role == "entity"}
    node_ids = {pn.id for pn in plan.nodes if pn.role == "node"}
    for rid in removed:
        if rid in node_ids:
            result.ops.append({"op": "remove_node", "id": rid})
        elif rid in entity_ids:
            result.ops.append({"op": "remove_entity", "id": rid})
    return result


def _child_overrides(pn: PlanNode, state: HostState, result: DiffResult) -> None:
    """Material / physics edits on prefab children are recorded for `export_scene` as overrides."""
    if pn.node is None or pn.node.get("kind") not in GEOMETRY_KINDS:
        return
    if state.material is not None and pn.material is not None and not _material_equal(pn.material, state.material):
        result.warnings.append(f'override:{pn.id}:material')
    if state.physics is not None and not _physics_equal(pn.node.get("physics"), state.physics):
        result.warnings.append(f'override:{pn.id}:physics')


def export_scene(plan: ImportPlan, states: Dict[str, HostState], removed: Sequence[str] = (), new_objects: Sequence[NewObject] = ()) -> Tuple[Dict[str, Any], List[str]]:
    """Authored scene with the host's edits applied. Returns (scene, warnings)."""
    diff = diff_ops(plan, states, removed, new_objects)
    scene, cascaded = apply_patch(plan.scene, diff.ops, validate=False)
    warnings = [w for w in diff.warnings if not w.startswith("override:")]
    for nid, target in diff.camera_targets.items():
        for node in scene["nodes"]:
            if node["id"] == nid:
                node["target"] = target
    # Prefab child material / physics edits become instance overrides.
    by_id = {pn.id: pn for pn in plan.nodes}
    for w in diff.warnings:
        if not w.startswith("override:"):
            continue
        _, cid, what = w.split(":")
        pn = by_id[cid]
        parent = plan.nodes[pn.parent]
        state = states[cid]
        for node in scene["nodes"]:
            if node["id"] == parent.id and node["kind"] == "instance":
                ov = node.setdefault("overrides", {}).setdefault(pn.prefab_child, {})
                if what == "material" and state.material is not None:
                    ov["material"] = material_input_from_resolved(state.material)
                if what == "physics" and state.physics is not None:
                    ov["physics"] = _merge_physics(pn.node.get("physics"), state.physics)
    if cascaded:
        warnings.append("also removed (they referenced deleted nodes): " + ", ".join(cascaded))
    from .schema import validate_scene

    validate_scene(scene)
    return scene, warnings


def unique_id(base: str, taken: set) -> str:
    """A scene-valid id derived from a host object name."""
    clean = "".join(c if (c.isalnum() or c in "_.:-") else "-" for c in base).strip("-") or "node"
    clean = clean[:120]
    candidate, n = clean, 2
    while candidate in taken:
        candidate = f"{clean}-{n}"
        n += 1
    taken.add(candidate)
    return candidate
