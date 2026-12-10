"""Structural validation of HyperStage scene JSON (the checks an importer needs before placing
anything). The authoritative validator is the zod schema in @hyperstage/core; this mirrors its
field requirements, enums, ranges and reference rules so plugins reject bad files with clear paths."""
from __future__ import annotations

import math
import re
from typing import Any, Dict, List, Sequence

from .materials import PRESET_NAMES

_ID = re.compile(r"^[A-Za-z0-9_.:-]+$")
_COLOR = re.compile(r"^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$")
GEOMETRY = ("box", "sphere", "cylinder", "ramp", "capsule", "torus", "gltf", "csg", "terrain")
FACES = ("top", "bottom", "north", "south", "east", "west")


class SceneValidationError(ValueError):
    def __init__(self, issues: List[str]):
        super().__init__("Invalid HyperStage scene: " + "; ".join(issues[:8]) + (f" (+{len(issues) - 8} more)" if len(issues) > 8 else ""))
        self.issues = issues


class _V:
    def __init__(self) -> None:
        self.issues: List[str] = []

    def fail(self, path: str, msg: str) -> None:
        self.issues.append(f"{path or '<root>'}: {msg}")

    def num(self, obj: Dict[str, Any], key: str, path: str, required: bool = True, lo: float = -math.inf, hi: float = math.inf, positive: bool = False, integer: bool = False) -> None:
        if key not in obj:
            if required:
                self.fail(f"{path}.{key}", "is required")
            return
        v = obj[key]
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
            self.fail(f"{path}.{key}", "must be a finite number")
            return
        if positive and v <= 0:
            self.fail(f"{path}.{key}", "must be > 0")
        if v < lo or v > hi:
            self.fail(f"{path}.{key}", f"must be within [{lo}, {hi}]")
        if integer and int(v) != v:
            self.fail(f"{path}.{key}", "must be an integer")

    def vec3(self, obj: Dict[str, Any], key: str, path: str, required: bool = True, positive: bool = False) -> None:
        if key not in obj:
            if required:
                self.fail(f"{path}.{key}", "is required")
            return
        v = obj[key]
        if not isinstance(v, list) or len(v) != 3 or any(isinstance(x, bool) or not isinstance(x, (int, float)) or not math.isfinite(x) for x in v):
            self.fail(f"{path}.{key}", "must be [x, y, z] finite numbers")
        elif positive and any(x <= 0 for x in v):
            self.fail(f"{path}.{key}", "components must be > 0")

    def ident(self, obj: Dict[str, Any], key: str, path: str, required: bool = True) -> None:
        if key not in obj:
            if required:
                self.fail(f"{path}.{key}", "is required")
            return
        v = obj[key]
        if not isinstance(v, str) or not (1 <= len(v) <= 128) or not _ID.match(v):
            self.fail(f"{path}.{key}", "must be an id of letters, digits, '_', '.', ':' or '-'")

    def color(self, obj: Dict[str, Any], key: str, path: str, required: bool = True) -> None:
        if key not in obj:
            if required:
                self.fail(f"{path}.{key}", "is required")
            return
        if not isinstance(obj[key], str) or not _COLOR.match(obj[key]):
            self.fail(f"{path}.{key}", "must be a #rgb or #rrggbb colour")

    def enum(self, obj: Dict[str, Any], key: str, path: str, values: Sequence[str], required: bool = True) -> None:
        if key not in obj:
            if required:
                self.fail(f"{path}.{key}", "is required")
            return
        if obj[key] not in values:
            self.fail(f"{path}.{key}", f"must be one of {', '.join(values)}")

    def material(self, m: Any, path: str) -> None:
        if isinstance(m, str):
            if m not in PRESET_NAMES:
                self.fail(path, f'unknown material preset "{m}"')
            return
        if not isinstance(m, dict):
            self.fail(path, "must be a preset name or {color, ...}")
            return
        self.color(m, "color", path)
        self.num(m, "metalness", path, False, 0, 1)
        self.num(m, "roughness", path, False, 0, 1)
        self.num(m, "opacity", path, False, 0, 1)
        self.color(m, "emissive", path, False)
        self.num(m, "emissiveIntensity", path, False, 0, 100)

    def physics(self, p: Any, path: str) -> None:
        if not isinstance(p, dict):
            self.fail(path, "must be an object")
            return
        self.enum(p, "body", path, ("static", "dynamic", "kinematic"))
        self.num(p, "mass", path, False, positive=True)
        self.num(p, "restitution", path, False, 0, 2)
        self.num(p, "friction", path, False, 0, 10)

    def shape(self, n: Dict[str, Any], path: str, depth: int = 0) -> None:
        kind = n.get("kind")
        if kind in ("box", "ramp", "terrain"):
            self.vec3(n, "size", path, positive=True)
        if kind == "ramp":
            self.num(n, "angleDeg", path, True, -89, 89)
        elif kind == "sphere":
            self.num(n, "radius", path, positive=True)
        elif kind == "cylinder":
            for k in ("radiusTop", "radiusBottom", "height"):
                self.num(n, k, path, positive=True)
        elif kind == "capsule":
            self.num(n, "radius", path, positive=True)
            self.num(n, "height", path, positive=True)
            if isinstance(n.get("radius"), (int, float)) and isinstance(n.get("height"), (int, float)) and n["height"] < 2 * n["radius"]:
                self.fail(f"{path}.height", "capsule height must be >= 2 * radius")
        elif kind == "torus":
            self.num(n, "radius", path, positive=True)
            self.num(n, "tube", path, positive=True)
            if isinstance(n.get("radius"), (int, float)) and isinstance(n.get("tube"), (int, float)) and n["tube"] >= n["radius"]:
                self.fail(f"{path}.tube", "torus tube must be smaller than radius")
        elif kind == "gltf":
            if not isinstance(n.get("url"), str) or not n["url"]:
                self.fail(f"{path}.url", "is required")
            self.vec3(n, "fallbackSize", path, positive=True)
            self.vec3(n, "scale", path, False, positive=True)
        elif kind == "terrain":
            self.num(n, "seed", path, True, 0, 2147483647, integer=True)
            self.num(n, "roughness", path, True, 0, 1)
            self.num(n, "resolution", path, False, 4, 128, integer=True)
        elif kind == "csg":
            self.enum(n, "operation", path, ("union", "subtract", "intersect"))
            if depth >= 6:
                self.fail(path, "csg nesting deeper than 6 levels")
                return
            for key in ("base", "tool"):
                op = n.get(key)
                if not isinstance(op, dict) or op.get("kind") not in GEOMETRY or op.get("kind") == "terrain":
                    self.fail(f"{path}.{key}", "must be a geometry spec")
                else:
                    self.vec3(op, "position", f"{path}.{key}", False)
                    self.vec3(op, "rotationDeg", f"{path}.{key}", False)
                    self.shape(op, f"{path}.{key}", depth + 1)

    def node(self, n: Any, path: str) -> None:
        if not isinstance(n, dict):
            self.fail(path, "must be an object")
            return
        kind = n.get("kind")
        self.ident(n, "id", path)
        if kind in GEOMETRY:
            self.vec3(n, "position", path, False)
            self.vec3(n, "rotationDeg", path, False)
            if "material" in n:
                self.material(n["material"], f"{path}.material")
            if "physics" in n:
                self.physics(n["physics"], f"{path}.physics")
            if "snapTo" in n:
                self.snap(n["snapTo"], f"{path}.snapTo")
            self.shape(n, path)
        elif kind == "camera":
            self.vec3(n, "position", path)
            self.vec3(n, "target", path)
            self.num(n, "fov", path, False, 5, 170)
        elif kind == "light":
            self.vec3(n, "position", path)
            self.num(n, "intensity", path, True, 0)
            self.color(n, "color", path, False)
        elif kind == "spawn":
            self.vec3(n, "position", path)
        elif kind == "goal":
            self.vec3(n, "position", path)
            self.num(n, "radius", path, positive=True)
            self.num(n, "requiredKeys", path, False, 0, 1000, integer=True)
        elif kind == "instance":
            if not isinstance(n.get("prefab"), str):
                self.fail(f"{path}.prefab", "is required")
            self.vec3(n, "position", path, False)
            self.vec3(n, "rotationDeg", path, False)
            if "snapTo" in n:
                self.snap(n["snapTo"], f"{path}.snapTo")
        else:
            self.fail(f"{path}.kind", f'unknown node kind "{kind}"')

    def snap(self, s: Any, path: str) -> None:
        if not isinstance(s, dict):
            self.fail(path, "must be an object")
            return
        self.ident(s, "target", path)
        self.enum(s, "face", path, FACES)
        self.enum(s, "align", path, ("center", "min", "max"), False)
        self.vec3(s, "offset", path, False)


def validate_scene(scene: Any) -> None:
    """Raises SceneValidationError listing every problem found."""
    v = _V()
    if not isinstance(scene, dict):
        raise SceneValidationError(["<root>: scene must be a JSON object"])
    if not isinstance(scene.get("name"), str) or not scene["name"]:
        v.fail("name", "is required")
    v.vec3(scene, "gravity", "")
    v.color(scene, "skyColor", "")
    nodes = scene.get("nodes")
    if not isinstance(nodes, list):
        v.fail("nodes", "must be an array")
        raise SceneValidationError(v.issues)
    ids: Dict[str, str] = {}
    geometry_ids = set()
    for i, n in enumerate(nodes):
        v.node(n, f"nodes.{i}")
        if isinstance(n, dict) and isinstance(n.get("id"), str):
            if n["id"] in ids:
                v.fail(f"nodes.{i}.id", f'duplicate id "{n["id"]}"')
            ids[n["id"]] = n.get("kind", "")
            if n.get("kind") in GEOMETRY:
                geometry_ids.add(n["id"])
    prefabs = scene.get("prefabs") or {}
    if not isinstance(prefabs, dict):
        v.fail("prefabs", "must be an object")
        prefabs = {}
    for name, children in prefabs.items():
        if not isinstance(children, list) or not children:
            v.fail(f"prefabs.{name}", "must be a non-empty array")
            continue
        for j, c in enumerate(children):
            v.node(c, f"prefabs.{name}.{j}")
            if isinstance(c, dict) and c.get("kind") not in GEOMETRY and c.get("kind") != "light":
                v.fail(f"prefabs.{name}.{j}.kind", "prefabs may only contain geometry and light nodes")
    for i, n in enumerate(nodes):
        if isinstance(n, dict) and n.get("kind") == "instance":
            children = prefabs.get(n.get("prefab"))
            if children is None:
                v.fail(f"nodes.{i}.prefab", f'unknown prefab "{n.get("prefab")}"')
                continue
            for c in children:
                if isinstance(c, dict) and isinstance(c.get("id"), str):
                    eid = f'{n["id"]}.{c["id"]}'
                    ids[eid] = c.get("kind", "")
                    if c.get("kind") in GEOMETRY:
                        geometry_ids.add(eid)
    for i, n in enumerate(nodes):
        snap = n.get("snapTo") if isinstance(n, dict) else None
        if isinstance(snap, dict) and isinstance(snap.get("target"), str):
            if snap["target"] not in geometry_ids:
                v.fail(f"nodes.{i}.snapTo.target", f'snapTo target "{snap["target"]}" does not exist')
            elif snap["target"] == n.get("id"):
                v.fail(f"nodes.{i}.snapTo.target", "a node cannot snap to itself")
    for i, j in enumerate(scene.get("joints") or []):
        path = f"joints.{i}"
        if not isinstance(j, dict):
            v.fail(path, "must be an object")
            continue
        v.ident(j, "id", path)
        v.enum(j, "type", path, ("fixed", "revolute", "prismatic", "spherical"))
        for key in ("bodyA", "bodyB"):
            v.ident(j, key, path)
            if isinstance(j.get(key), str) and j[key] not in geometry_ids:
                v.fail(f"{path}.{key}", f'"{j[key]}" is not a geometry node')
        v.vec3(j, "anchorA", path)
        v.vec3(j, "anchorB", path)
        if j.get("type") in ("revolute", "prismatic"):
            v.vec3(j, "axis", path)
            if isinstance(j.get("axis"), list) and len(j["axis"]) == 3 and math.hypot(*j["axis"]) < 1e-9:
                v.fail(f"{path}.axis", "must be non-zero")
        if j.get("bodyA") == j.get("bodyB"):
            v.fail(f"{path}.bodyB", "a joint cannot connect a body to itself")
    for i, t in enumerate(scene.get("triggers") or []):
        path = f"triggers.{i}"
        v.ident(t, "id", path)
        v.ident(t, "onEnterNodeId", path)
        v.ident(t, "targetId", path)
        v.enum(t, "action", path, ("enable_motor", "unlock_goal", "impulse"))
    for i, e in enumerate(scene.get("entities") or []):
        path = f"entities.{i}"
        if not isinstance(e, dict):
            v.fail(path, "must be an object")
            continue
        v.ident(e, "id", path)
        kind = e.get("kind")
        if kind == "door":
            v.ident(e, "nodeId", path)
            v.num(e, "requiredKeys", path, True, 0, 1000, integer=True)
            if isinstance(e.get("nodeId"), str) and e["nodeId"] not in geometry_ids:
                v.fail(f"{path}.nodeId", f'"{e["nodeId"]}" is not a geometry node')
        elif kind in ("enemy", "pickup", "checkpoint", "hazard"):
            v.vec3(e, "position", path)
            if kind == "hazard":
                v.vec3(e, "size", path, positive=True)
            if kind == "enemy":
                v.enum(e, "behavior", path, ("patrol", "chase", "turret"))
            if kind == "pickup":
                v.enum(e, "item", path, ("health", "coin", "key"))
            if kind == "checkpoint":
                v.num(e, "radius", path, positive=True)
        else:
            v.fail(f"{path}.kind", f'unknown entity kind "{kind}"')
    if v.issues:
        raise SceneValidationError(v.issues)
