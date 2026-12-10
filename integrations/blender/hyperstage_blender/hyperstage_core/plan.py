"""Import plan: a flat, engine-neutral description of everything a plugin creates for a scene.

Port of @hyperstage/interop model.ts (`buildInteropModel`) without the render-mesh baking: every
authored node, expanded prefab child, gameplay entity and joint becomes one PlanNode with a world
pose (HyperStage space: right-handed, +Y up, metres), its resolved material, collider and body.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

from .hsmath import Quat, Vec3, look_rotation, quat_from_euler_deg, quat_from_to, quat_mul, quat_normalize, relative_pose, rotate
from .materials import resolve_material
from .resolve import GEOMETRY_KINDS, ResolvedScene, SceneError, body_kind, gltf_size, is_geometry, resolve_scene
from .schema import validate_scene

ZERO: Vec3 = [0.0, 0.0, 0.0]
IDENTITY: Quat = [0.0, 0.0, 0.0, 1.0]

DEFAULT_PICKUP_RADIUS = 0.6
DEFAULT_ENEMY_RADIUS = 0.5


@dataclass
class PlanNode:
    id: str
    role: str  # node | instanceChild | entity | joint | jointAnchor
    kind: str
    parent: int
    world_t: Vec3
    world_r: Quat
    order: int
    children: List[int] = field(default_factory=list)
    local_t: Vec3 = field(default_factory=lambda: list(ZERO))
    local_r: Quat = field(default_factory=lambda: list(IDENTITY))
    #: Flat scene node (expanded ids, snap resolved) for geometry / light / camera / spawn / goal.
    node: Optional[Dict[str, Any]] = None
    #: Authored data (SceneNode for role node, entity for entity, joint for joint).
    source: Optional[Dict[str, Any]] = None
    material: Optional[Dict[str, Any]] = None
    #: {"shape": {...} | "mesh", "convexHull": bool}
    collider: Optional[Dict[str, Any]] = None
    #: {"body": static|dynamic|kinematic, "mass"?, "friction"?, "restitution"?, "allowTip"?}
    body: Optional[Dict[str, Any]] = None
    trigger: Optional[Dict[str, Any]] = None
    connected: Optional[int] = None
    prefab_child: Optional[str] = None

    @property
    def is_geometry(self) -> bool:
        return self.node is not None and self.node.get("kind") in GEOMETRY_KINDS


@dataclass
class ImportPlan:
    scene: Dict[str, Any]
    resolved: ResolvedScene
    nodes: List[PlanNode]

    def by_id(self) -> Dict[str, int]:
        out: Dict[str, int] = {}
        for i, n in enumerate(self.nodes):
            if n.role in ("node", "instanceChild", "entity", "joint"):
                out[n.id] = i
        return out

    @property
    def name(self) -> str:
        return str(self.scene["name"])

    @property
    def gravity(self) -> Vec3:
        return list(self.scene["gravity"])

    @property
    def sky_color(self) -> str:
        return str(self.scene["skyColor"])


def collider_of(node: Dict[str, Any]) -> Dict[str, Any]:
    moving = body_kind(node) != "static"
    kind = node["kind"]
    if kind in ("box", "ramp"):
        return {"shape": {"type": "box", "size": list(node["size"])}, "convexHull": False}
    if kind == "sphere":
        return {"shape": {"type": "sphere", "radius": node["radius"]}, "convexHull": False}
    if kind == "cylinder":
        return {"shape": {"type": "cylinder", "height": node["height"], "radiusTop": node["radiusTop"], "radiusBottom": node["radiusBottom"]}, "convexHull": False}
    if kind == "capsule":
        return {"shape": {"type": "capsule", "height": max(0.0, node["height"] - 2 * node["radius"]), "radiusTop": node["radius"], "radiusBottom": node["radius"]}, "convexHull": False}
    if kind == "gltf":
        return {"shape": {"type": "box", "size": gltf_size(node)}, "convexHull": False}
    return {"shape": "mesh", "convexHull": moving}


def body_of(node: Dict[str, Any]) -> Dict[str, Any]:
    p = node.get("physics") or {}
    body: Dict[str, Any] = {"body": p.get("body", "static")}
    for key in ("mass", "friction", "restitution", "allowTip"):
        if key in p:
            body[key] = p[key]
    return body


def joint_frame(joint: Dict[str, Any], body_a_r: Quat) -> Quat:
    """World joint frame: local X is the hinge / slide axis (matches KHR export)."""
    if joint["type"] in ("revolute", "prismatic"):
        axis_frame = quat_from_to([1.0, 0.0, 0.0], joint["axis"])
    else:
        axis_frame = list(IDENTITY)
    return quat_normalize(quat_mul(body_a_r, axis_frame))


def build_plan(source: Dict[str, Any], validate: bool = True) -> ImportPlan:
    """Validates and resolves a HyperStage scene and returns its import plan."""
    if validate:
        validate_scene(source)
    resolved = resolve_scene(source)
    flat_by_id = {n["id"]: n for n in resolved.scene["nodes"]}
    nodes: List[PlanNode] = []
    index_by_id: Dict[str, int] = {}

    def add(node: PlanNode) -> int:
        parent = nodes[node.parent] if node.parent >= 0 else None
        if parent is None:
            node.local_t, node.local_r = list(node.world_t), list(node.world_r)
        else:
            node.local_t, node.local_r = relative_pose(parent.world_t, parent.world_r, node.world_t, node.world_r)
        idx = len(nodes)
        nodes.append(node)
        if parent is not None:
            parent.children.append(idx)
        return idx

    def add_flat(flat: Dict[str, Any], role: str, parent: int, order: int, src: Optional[Dict[str, Any]], prefab_child: Optional[str] = None) -> int:
        kind = flat["kind"]
        pn = PlanNode(id=flat["id"], role=role, kind=kind, parent=parent, world_t=list(ZERO), world_r=list(IDENTITY), order=order, node=flat, source=src, prefab_child=prefab_child)
        if kind == "camera":
            pn.world_t = list(flat["position"])
            pn.world_r = look_rotation(flat["position"], flat["target"])
        elif kind in ("light", "spawn"):
            pn.world_t = list(flat["position"])
        elif kind == "goal":
            pn.world_t = list(flat["position"])
            pn.trigger = {"type": "sphere", "radius": flat["radius"]}
        elif is_geometry(flat):
            g = resolved.by_id.get(flat["id"])
            if g is not None:
                pn.world_t = list(g.center)
                pn.world_r = list(g.quaternion)
            pn.material = resolve_material(flat.get("material"))
            pn.collider = collider_of(flat)
            pn.body = body_of(flat)
        idx = add(pn)
        index_by_id[flat["id"]] = idx
        return idx

    for order, node in enumerate(source["nodes"]):
        if node["kind"] != "instance":
            add_flat(flat_by_id.get(node["id"], node), "node", -1, order, node)
            continue
        expanded = resolved.instances.get(node["id"], [])
        prefab = (source.get("prefabs") or {}).get(node["prefab"], [])
        r = quat_from_euler_deg(node["rotationDeg"]) if node.get("rotationDeg") is not None else list(IDENTITY)
        origin = list(node.get("position") or ZERO)
        if node.get("snapTo") is not None:
            root = next((c for c in prefab if is_geometry(c) and c.get("snapTo") is None), None)
            root_resolved = resolved.by_id.get(f'{node["id"]}.{root["id"]}') if root is not None else None
            if root is not None and root_resolved is not None:
                rel = rotate(r, root.get("position") or ZERO)
                origin = [root_resolved.center[i] - rel[i] for i in range(3)]
        parent = add(PlanNode(id=node["id"], role="node", kind="instance", parent=-1, world_t=origin, world_r=r, order=order, source=node))
        index_by_id[node["id"]] = parent
        for child_order, cid in enumerate(expanded):
            flat = flat_by_id.get(cid)
            if flat is not None:
                add_flat(flat, "instanceChild", parent, child_order, None, cid[len(node["id"]) + 1 :])

    for order, entity in enumerate(source.get("entities") or []):
        kind = entity["kind"]
        if kind == "door":
            host = index_by_id.get(entity["nodeId"], -1)
            hn = nodes[host] if host >= 0 else None
            add(PlanNode(id=entity["id"], role="entity", kind="door", parent=host, world_t=list(hn.world_t) if hn else list(ZERO), world_r=list(hn.world_r) if hn else list(IDENTITY), order=order, source=entity))
            continue
        trigger = None
        if kind == "checkpoint":
            trigger = {"type": "sphere", "radius": entity["radius"]}
        elif kind == "pickup":
            trigger = {"type": "sphere", "radius": entity.get("radius", DEFAULT_PICKUP_RADIUS)}
        elif kind == "hazard":
            trigger = {"type": "box", "size": list(entity["size"])}
        add(PlanNode(id=entity["id"], role="entity", kind=kind, parent=-1, world_t=list(entity["position"]), world_r=list(IDENTITY), order=order, source=entity, trigger=trigger))

    for order, joint in enumerate(source.get("joints") or []):
        a = index_by_id.get(joint["bodyA"])
        b = index_by_id.get(joint["bodyB"])
        if a is None or b is None:
            raise SceneError(f'joint "{joint["id"]}" references a missing body')
        body_a, body_b = nodes[a], nodes[b]
        frame = joint_frame(joint, body_a.world_r)
        pa = rotate(body_a.world_r, joint["anchorA"])
        pb = rotate(body_b.world_r, joint["anchorB"])
        ji = add(PlanNode(id=joint["id"], role="joint", kind="joint", parent=a, world_t=[body_a.world_t[i] + pa[i] for i in range(3)], world_r=frame, order=order, source=joint))
        ai = add(PlanNode(id=f'{joint["id"]}:anchorB', role="jointAnchor", kind="joint", parent=b, world_t=[body_b.world_t[i] + pb[i] for i in range(3)], world_r=frame, order=order))
        nodes[ji].connected = ai

    return ImportPlan(scene=source, resolved=resolved, nodes=nodes)


def load_scene_file(path: str) -> Dict[str, Any]:
    with open(path, "r", encoding="utf-8") as fh:
        return json.load(fh)
