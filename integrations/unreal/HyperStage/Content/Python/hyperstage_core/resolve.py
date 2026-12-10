"""Prefab expansion and snapTo resolution, a line-for-line port of @hyperstage/core
(prefabs.ts, shapes.ts, resolver.ts) so every plugin places nodes exactly like HyperStage."""
from __future__ import annotations

import copy
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Sequence, Tuple

from .hsmath import (
    IDENTITY_QUAT,
    Quat,
    Vec3,
    add,
    euler_deg_from_quat,
    oriented_half_extents,
    quat_from_euler_deg,
    quat_mul,
    rotate,
    round6,
    round_vec,
    sub,
)

GEOMETRY_KINDS = ("box", "sphere", "cylinder", "ramp", "capsule", "torus", "gltf", "csg", "terrain")
NON_GEOMETRY_KINDS = ("camera", "light", "spawn", "goal", "instance")
FACE_AXIS: Dict[str, Tuple[int, int]] = {
    "top": (1, 1),
    "bottom": (1, -1),
    "north": (2, -1),
    "south": (2, 1),
    "east": (0, 1),
    "west": (0, -1),
}

Node = Dict[str, Any]
Scene = Dict[str, Any]


class SceneError(ValueError):
    """Raised for scenes the importer cannot place (unknown prefab, snap cycle, bad target...)."""


def is_geometry(node: Node) -> bool:
    return node.get("kind") in GEOMETRY_KINDS


def body_kind(node: Node) -> str:
    return (node.get("physics") or {}).get("body", "static")


# ---------------------------------------------------------------------------------------------- shapes


def shape_quaternion(spec: Node) -> Quat:
    base = quat_from_euler_deg(spec["rotationDeg"]) if spec.get("rotationDeg") is not None else list(IDENTITY_QUAT)
    if spec.get("kind") == "ramp" and spec.get("angleDeg") is not None:
        return quat_mul(base, quat_from_euler_deg([0.0, 0.0, spec["angleDeg"]]))
    return base


def gltf_size(spec: Node) -> Vec3:
    s = spec.get("scale") or [1.0, 1.0, 1.0]
    f = spec["fallbackSize"]
    return [f[0] * s[0], f[1] * s[1], f[2] * s[2]]


def _symmetric(h: Sequence[float]) -> Tuple[Vec3, Vec3]:
    return [-h[0], -h[1], -h[2]], [h[0], h[1], h[2]]


def transform_aabb(box: Tuple[Vec3, Vec3], q: Quat, t: Sequence[float]) -> Tuple[Vec3, Vec3]:
    mn = [float("inf")] * 3
    mx = [float("-inf")] * 3
    for i in range(8):
        corner = [
            box[1][0] if i & 1 else box[0][0],
            box[1][1] if i & 2 else box[0][1],
            box[1][2] if i & 4 else box[0][2],
        ]
        p = rotate(q, corner)
        for a in range(3):
            v = p[a] + t[a]
            mn[a] = min(mn[a], v)
            mx[a] = max(mx[a], v)
    return mn, mx


def shape_local_bounds(spec: Node) -> Tuple[Vec3, Vec3]:
    kind = spec["kind"]
    if kind in ("box", "ramp", "terrain"):
        return _symmetric([spec["size"][0] / 2, spec["size"][1] / 2, spec["size"][2] / 2])
    if kind == "sphere":
        r = spec["radius"]
        return _symmetric([r, r, r])
    if kind == "cylinder":
        r = max(spec["radiusTop"], spec["radiusBottom"])
        return _symmetric([r, spec["height"] / 2, r])
    if kind == "capsule":
        return _symmetric([spec["radius"], spec["height"] / 2, spec["radius"]])
    if kind == "torus":
        r = spec["radius"] + spec["tube"]
        return _symmetric([r, spec["tube"], r])
    if kind == "gltf":
        s = gltf_size(spec)
        return _symmetric([abs(s[0]) / 2, abs(s[1]) / 2, abs(s[2]) / 2])
    if kind == "csg":
        a = placed_bounds(spec["base"])
        b = placed_bounds(spec["tool"])
        op = spec["operation"]
        if op == "subtract":
            return a
        if op == "union":
            return [min(a[0][i], b[0][i]) for i in range(3)], [max(a[1][i], b[1][i]) for i in range(3)]
        mn = [max(a[0][i], b[0][i]) for i in range(3)]
        mx = [min(a[1][i], b[1][i]) for i in range(3)]
        if any(mn[i] > mx[i] for i in range(3)):
            return [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]
        return mn, mx
    raise SceneError(f'unknown shape kind "{kind}"')


def placed_bounds(spec: Node) -> Tuple[Vec3, Vec3]:
    position = spec.get("position") or [0.0, 0.0, 0.0]
    if spec["kind"] == "sphere":
        r = spec["radius"]
        return [position[0] - r, position[1] - r, position[2] - r], [position[0] + r, position[1] + r, position[2] + r]
    return transform_aabb(shape_local_bounds(spec), shape_quaternion(spec), position)


def shape_half_size(spec: Node) -> Vec3:
    mn, mx = shape_local_bounds(spec)
    return [max(abs(mn[i]), abs(mx[i])) for i in range(3)]


def local_half_size(node: Node) -> Vec3:
    kind = node["kind"]
    if kind in ("box", "ramp"):
        return [node["size"][0] / 2, node["size"][1] / 2, node["size"][2] / 2]
    if kind == "sphere":
        return [node["radius"]] * 3
    if kind == "cylinder":
        r = max(node["radiusTop"], node["radiusBottom"])
        return [r, node["height"] / 2, r]
    return shape_half_size(node)


def node_quaternion(node: Node) -> Quat:
    return shape_quaternion(node)


def world_half(node: Node) -> Vec3:
    local = shape_half_size(node)
    if node["kind"] == "sphere":
        return local
    return oriented_half_extents(shape_quaternion(node), local)


# ---------------------------------------------------------------------------------------------- prefabs


@dataclass
class Follower:
    node_id: str
    anchor_id: str
    offset: Vec3


@dataclass
class Expansion:
    scene: Scene
    followers: List[Follower]
    instances: Dict[str, List[str]]


def _compose_rotation(q: Quat, child: Optional[Sequence[float]], has_rotation: bool) -> Optional[Vec3]:
    if not has_rotation:
        return list(child) if child is not None else None
    combined = q if child is None else quat_mul(q, quat_from_euler_deg(child))
    return round_vec(euler_deg_from_quat(combined))


def _expand_instance(instance: Node, children: List[Node], followers: List[Follower]) -> List[Node]:
    prefix = instance["id"] + "."
    origin = instance.get("position") or [0.0, 0.0, 0.0]
    rot = instance.get("rotationDeg")
    has_rotation = rot is not None and any(v != 0 for v in rot)
    q = quat_from_euler_deg(rot) if has_rotation else list(IDENTITY_QUAT)
    local_ids = {c["id"] for c in children}
    root = next((c for c in children if is_geometry(c) and c.get("snapTo") is None), None)
    snap = instance.get("snapTo")
    if snap is not None and root is None:
        raise SceneError(f'instance "{instance["id"]}" uses snapTo but prefab "{instance["prefab"]}" has no unsnapped geometry node to anchor')
    root_local = (root.get("position") if root is not None else None) or [0.0, 0.0, 0.0]
    root_id = prefix + root["id"] if root is not None else ""
    root_half: Vec3 = [0.0, 0.0, 0.0]
    placed: Dict[str, Node] = {}
    ordered = children if root is None else [root] + [c for c in children if c is not root]
    overrides = instance.get("overrides") or {}
    for child in ordered:
        cid = prefix + child["id"]
        if is_geometry(child):
            override = overrides.get(child["id"]) or {}
            rotation = _compose_rotation(q, child.get("rotationDeg"), has_rotation)
            base = copy.deepcopy(child)
            base["id"] = cid
            if rotation is None:
                base.pop("rotationDeg", None)
            else:
                base["rotationDeg"] = rotation
            if "material" in override:
                base["material"] = copy.deepcopy(override["material"])
            if "physics" in override:
                base["physics"] = copy.deepcopy(override["physics"])
            csnap = child.get("snapTo")
            if csnap is not None and csnap["target"] in local_ids:
                new_snap = dict(csnap)
                new_snap["target"] = prefix + csnap["target"]
                if csnap.get("offset") is not None:
                    new_snap["offset"] = round_vec(rotate(q, csnap["offset"]))
                base["snapTo"] = new_snap
                base.pop("position", None)
            elif snap is not None and child is root:
                base["snapTo"] = dict(snap)
                base.pop("position", None)
                root_half = world_half(base)
            elif snap is not None:
                rel = rotate(q, sub(child.get("position") or [0.0, 0.0, 0.0], root_local))
                half = world_half(base)
                base["snapTo"] = {"target": root_id, "face": "top", "offset": round_vec([rel[0], rel[1] - root_half[1] - half[1], rel[2]])}
                base.pop("position", None)
            else:
                base["position"] = round_vec(add(origin, rotate(q, child.get("position") or [0.0, 0.0, 0.0])))
            placed[child["id"]] = base
        elif child.get("kind") == "light":
            light = copy.deepcopy(child)
            light["id"] = cid
            if snap is not None:
                followers.append(Follower(cid, root_id, round_vec(rotate(q, sub(child["position"], root_local)))))
            else:
                light["position"] = round_vec(add(origin, rotate(q, child["position"])))
            placed[child["id"]] = light
        else:
            raise SceneError(f'prefab "{instance["prefab"]}" child "{child["id"]}" is a {child.get("kind")} node; prefabs may only contain geometry and light nodes')
    return [placed[c["id"]] for c in children if c["id"] in placed]


def expand_prefabs(scene: Scene) -> Expansion:
    instances: Dict[str, List[str]] = {}
    followers: List[Follower] = []
    has_instances = any(n.get("kind") == "instance" for n in scene["nodes"])
    if not has_instances and scene.get("prefabs") is None:
        return Expansion(scene, followers, instances)
    prefabs = scene.get("prefabs") or {}
    nodes: List[Node] = []
    for node in scene["nodes"]:
        if node.get("kind") != "instance":
            nodes.append(node)
            continue
        children = prefabs.get(node["prefab"])
        if children is None:
            raise SceneError(f'instance "{node["id"]}" references unknown prefab "{node["prefab"]}"')
        expanded = _expand_instance(node, children, followers)
        instances[node["id"]] = [n["id"] for n in expanded]
        nodes.extend(expanded)
    flat = {k: v for k, v in scene.items() if k != "prefabs"}
    flat["nodes"] = nodes
    return Expansion(flat, followers, instances)


# ---------------------------------------------------------------------------------------------- resolver


@dataclass
class ResolvedGeometry:
    id: str
    node: Node
    center: Vec3
    quaternion: Quat
    local_half: Vec3
    half_extents: Vec3
    order: int


@dataclass
class ResolvedScene:
    scene: Scene
    source_scene: Scene
    instances: Dict[str, List[str]]
    geometry: List[ResolvedGeometry]
    by_id: Dict[str, ResolvedGeometry]
    topological_order: List[str] = field(default_factory=list)


def snap_center(rule: Dict[str, Any], target_center: Sequence[float], target_half: Sequence[float], child_half: Sequence[float]) -> Vec3:
    if rule["face"] not in FACE_AXIS:
        raise SceneError(f'unknown snap face "{rule["face"]}"')
    axis, sign = FACE_AXIS[rule["face"]]
    align = rule.get("align") or "center"
    center = list(target_center)
    center[axis] = target_center[axis] + sign * (target_half[axis] + child_half[axis])
    for ortho in range(3):
        if ortho == axis:
            continue
        tc, th, ch = target_center[ortho], target_half[ortho], child_half[ortho]
        center[ortho] = tc - th + ch if align == "min" else tc + th - ch if align == "max" else tc
    if rule.get("offset") is not None:
        center = add(center, rule["offset"])
    return center


def resolve_scene(source: Scene) -> ResolvedScene:
    expansion = expand_prefabs(source)
    scene = expansion.scene
    nodes = scene["nodes"]
    by_node = {n["id"]: n for n in nodes}
    children: Dict[str, List[str]] = {}
    indegree = {n["id"]: 0 for n in nodes}
    for node in nodes:
        snap = node.get("snapTo") if is_geometry(node) else None
        if snap is None:
            continue
        target = by_node.get(snap["target"])
        if target is None or not is_geometry(target):
            raise SceneError(f'node "{node["id"]}" snaps to unknown or non-geometry target "{snap["target"]}"')
        children.setdefault(target["id"], []).append(node["id"])
        indegree[node["id"]] += 1
    queue = [n["id"] for n in nodes if indegree[n["id"]] == 0]
    order: List[str] = []
    head = 0
    while head < len(queue):
        nid = queue[head]
        head += 1
        order.append(nid)
        for child in children.get(nid, []):
            indegree[child] -= 1
            if indegree[child] == 0:
                queue.append(child)
    if len(order) < len(nodes):
        stuck = [n["id"] for n in nodes if n["id"] not in set(order)]
        raise SceneError("snapTo anchor cycle detected among: " + ", ".join(stuck))
    by_id: Dict[str, ResolvedGeometry] = {}
    for index, nid in enumerate(order):
        node = by_node[nid]
        if not is_geometry(node):
            continue
        q = node_quaternion(node)
        local = local_half_size(node)
        half = local if node["kind"] == "sphere" else oriented_half_extents(q, local)
        center = list(node.get("position") or [0.0, 0.0, 0.0])
        snap = node.get("snapTo")
        if snap is not None:
            target = by_id[snap["target"]]
            center = snap_center(snap, target.center, target.half_extents, half)
        by_id[nid] = ResolvedGeometry(nid, node, round_vec(center), q, local, half, index)
    if expansion.followers:
        positions = {}
        for follower in expansion.followers:
            anchor = by_id.get(follower.anchor_id)
            if anchor is not None:
                positions[follower.node_id] = round_vec(add(anchor.center, follower.offset))
        new_nodes = []
        for node in nodes:
            if node["id"] in positions and node.get("kind") == "light":
                node = dict(node)
                node["position"] = positions[node["id"]]
            new_nodes.append(node)
        scene = dict(scene)
        scene["nodes"] = new_nodes
    geometry = [by_id[n["id"]] for n in scene["nodes"] if is_geometry(n) and n["id"] in by_id]
    return ResolvedScene(scene, source, expansion.instances, geometry, by_id, order)


__all__ = [
    "GEOMETRY_KINDS",
    "SceneError",
    "ResolvedGeometry",
    "ResolvedScene",
    "body_kind",
    "expand_prefabs",
    "is_geometry",
    "local_half_size",
    "node_quaternion",
    "placed_bounds",
    "resolve_scene",
    "round6",
    "shape_half_size",
    "shape_local_bounds",
    "shape_quaternion",
    "snap_center",
]
