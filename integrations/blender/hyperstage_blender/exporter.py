"""Blender -> HyperStage scene JSON.

Imported collections are exported by diffing every tagged object against the stored authored scene
(lossless for anything unchanged: snapTo, prefabs, gameplay data). Objects without HyperStage tags
become new nodes; a collection that was never imported is exported from scratch."""
from __future__ import annotations

import json
import math
from typing import Any, Dict, List, Optional, Tuple

import bpy

from . import convert, materials_bl
from .hyperstage_core.coords import BLENDER
from .hyperstage_core.hsmath import quat_axes, rotate, round_vec
from .hyperstage_core.materials import linear_to_hex, material_input_from_resolved
from .hyperstage_core.patch import clean_euler
from .hyperstage_core.plan import ImportPlan, build_plan
from .hyperstage_core.schema import validate_scene
from .hyperstage_core.sync import HostState, NewObject, export_scene, unique_id
from .importer import WATTS_PER_CANDELA

VIEW_KINDS = ("camera",)


def body_from_rigid_body(obj: bpy.types.Object) -> Optional[Dict[str, Any]]:
    """HyperStage physics of a Blender rigid body. When the settings still equal what the importer
    set, the authored physics is returned unchanged (so unset defaults stay unset)."""
    rb = obj.rigid_body
    if rb is None:
        return None
    if rb.type == "PASSIVE":
        kind = "kinematic" if rb.kinematic else "static"
    else:
        kind = "kinematic" if rb.kinematic else "dynamic"
    imported = json.loads(obj["hs_body_import"]) if "hs_body_import" in obj else None
    if imported is not None:
        same = (
            imported["body"] == kind
            and abs(rb.mass - float(imported.get("mass", rb.mass))) < 1e-5
            and abs(rb.friction - float(imported.get("friction", 0.5))) < 1e-5
            and abs(rb.restitution - float(imported.get("restitution", 0.0))) < 1e-5
        )
        if same:
            return dict(imported)
    body: Dict[str, Any] = {"body": kind}
    if kind != "static":
        body["mass"] = round(float(rb.mass), 6)
    if abs(rb.friction - 0.5) > 1e-6:
        body["friction"] = round(float(rb.friction), 6)
    if rb.restitution > 1e-6:
        body["restitution"] = round(float(rb.restitution), 6)
    if imported is not None and "allowTip" in imported:
        body["allowTip"] = imported["allowTip"]
    return body


def host_state(obj: bpy.types.Object) -> HostState:
    view = obj.get("hs_kind") in VIEW_KINDS
    t, r, _ = convert.hs_pose(obj.matrix_world, view)
    physics = body_from_rigid_body(obj) if obj.type == "MESH" else None
    material = None
    if obj.type == "MESH" and obj.active_material is not None:
        material = materials_bl.read(obj.active_material)
    return HostState(t, r, physics, material)


def _new_node(obj: bpy.types.Object, taken: set) -> Optional[Dict[str, Any]]:
    """A HyperStage node for an untagged Blender object (None for unsupported object types)."""
    nid = unique_id(obj.name, taken)
    if obj.type == "LIGHT" and obj.data.type in ("POINT", "SPOT", "AREA", "SUN"):
        t, _, _ = convert.hs_pose(obj.matrix_world)
        intensity = obj.data.get("hs_intensity_cd", obj.data.energy / WATTS_PER_CANDELA)
        node = {"kind": "light", "id": nid, "position": round_vec(t), "intensity": round(float(intensity), 4), "color": linear_to_hex(tuple(obj.data.color))}
        if obj.data.use_shadow:
            node["castShadow"] = True
        return node
    if obj.type == "CAMERA":
        t, r, _ = convert.hs_pose(obj.matrix_world, view=True)
        fwd = quat_axes(r)[2]
        node = {"kind": "camera", "id": nid, "position": round_vec(t), "target": round_vec([t[i] - fwd[i] * 10.0 for i in range(3)])}
        node["fov"] = round(math.degrees(obj.data.angle_y), 4)
        return node
    if obj.type != "MESH":
        return None
    t, r, s = convert.hs_pose(obj.matrix_world)
    # Local bounding box in HyperStage axes, scaled.
    corners = [BLENDER.direction_back(c) for c in obj.bound_box]
    lo = [min(c[i] for c in corners) for i in range(3)]
    hi = [max(c[i] for c in corners) for i in range(3)]
    size = [max(1e-4, (hi[i] - lo[i]) * s[i]) for i in range(3)]
    center_local = [(hi[i] + lo[i]) / 2 * s[i] for i in range(3)]
    off = rotate(r, center_local)
    position = round_vec([t[i] + off[i] for i in range(3)])
    shape = obj.rigid_body.collision_shape if obj.rigid_body is not None else obj.get("hs_shape", "BOX")
    node: Dict[str, Any]
    if shape == "SPHERE":
        node = {"kind": "sphere", "id": nid, "radius": round(max(size) / 2, 6)}
    elif shape in ("CYLINDER", "CONE"):
        radius = round(max(size[0], size[2]) / 2, 6)
        node = {"kind": "cylinder", "id": nid, "radiusTop": radius if shape == "CYLINDER" else 0.001, "radiusBottom": radius, "height": round(size[1], 6)}
    elif shape == "CAPSULE":
        radius = round(max(size[0], size[2]) / 2, 6)
        node = {"kind": "capsule", "id": nid, "radius": radius, "height": round(max(size[1], 2 * radius), 6)}
    else:
        node = {"kind": "box", "id": nid, "size": [round(x, 6) for x in size]}
    node["position"] = position
    euler = clean_euler(r)
    if any(abs(x) > 1e-6 for x in euler):
        node["rotationDeg"] = euler
    if obj.active_material is not None:
        resolved = materials_bl.read(obj.active_material)
        if resolved is not None:
            node["material"] = material_input_from_resolved(resolved)
    body = body_from_rigid_body(obj)
    if body is not None:
        node["physics"] = body
    return node


def _scale_edits(scene: Dict[str, Any], collection: bpy.types.Collection, plan: ImportPlan, warnings: List[str]) -> None:
    """Object scale on imported boxes / ramps / terrain becomes a new size; other shapes warn."""
    by_node = {n["id"]: n for n in scene["nodes"]}
    for obj in collection.all_objects:
        if obj.get("hs_role") != "node" or obj.type != "MESH":
            continue
        _, _, s = convert.hs_pose(obj.matrix_world)
        if all(abs(x - 1.0) < 1e-5 for x in s):
            continue
        node = by_node.get(obj["hs_id"])
        if node is None:
            continue
        if node["kind"] in ("box", "ramp", "terrain"):
            node["size"] = [round(node["size"][i] * s[i], 6) for i in range(3)]
        elif node["kind"] == "sphere" and max(s) - min(s) < 1e-5:
            node["radius"] = round(node["radius"] * s[0], 6)
        else:
            warnings.append(f'"{node["id"]}": non-uniform scale on a {node["kind"]} is not representable; scale ignored')


def export_collection(collection: bpy.types.Collection) -> Tuple[Dict[str, Any], List[str]]:
    stored = collection.get("hs_scene")
    taken: set = set()
    if stored:
        scene = json.loads(stored)
        plan = build_plan(scene)
        taken = {n.id for n in plan.nodes}
        states: Dict[str, HostState] = {}
        present = set()
        new_objects: List[NewObject] = []
        for obj in collection.all_objects:
            hs_id = obj.get("hs_id")
            if hs_id is not None:
                present.add(hs_id)
                if obj.get("hs_role") in ("node", "entity", "instanceChild"):
                    states[hs_id] = host_state(obj)
            elif obj.parent is None or "hs_id" not in obj.parent:
                node = _new_node(obj, taken)
                if node is not None:
                    new_objects.append(NewObject(node))
        removed = [pn.id for pn in plan.nodes if pn.role in ("node", "entity") and pn.id not in present]
        out, warnings = export_scene(plan, states, removed, new_objects)
        _scale_edits(out, collection, plan, warnings)
        validate_scene(out)
        return out, warnings
    scene_bl = bpy.context.scene
    world = scene_bl.world
    sky = "#87a8d0"
    if world is not None:
        sky = linear_to_hex(tuple(world.color))
    nodes = [n for n in (_new_node(o, taken) for o in collection.all_objects) if n is not None]
    out = {"name": collection.name or "Blender Scene", "gravity": round_vec(BLENDER.point_back(list(scene_bl.gravity))), "skyColor": sky, "nodes": nodes}
    validate_scene(out)
    return out, []


def export_to_file(collection: bpy.types.Collection, path: str) -> List[str]:
    scene, warnings = export_collection(collection)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(scene, fh, indent=2)
        fh.write("\n")
    return warnings
