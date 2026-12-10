"""GLB route: Blender's own glTF importer brings in the exact baked meshes (CSG results, terrain,
materials, lights, cameras); this module then reads `extras.HS_hyperstage` and the
KHR_physics_rigid_bodies layer and adds Blender rigid bodies, constraints and gameplay tags."""
from __future__ import annotations

import json
import os
from typing import Dict

import bpy

from mathutils import Matrix

from . import convert, importer
from .hyperstage_core.glb import load_gltf, physics_infos, scene_from_gltf
from .hyperstage_core.plan import build_plan

HS_KEY = "HS_hyperstage"


def _extras(obj: bpy.types.Object):
    value = obj.get(HS_KEY)
    if value is None:
        return None
    return value.to_dict() if hasattr(value, "to_dict") else dict(value)


def import_glb(path: str) -> tuple:
    doc = load_gltf(path)
    scene = scene_from_gltf(doc)
    plan = build_plan(scene)
    report = importer.ImportReport()
    collection = bpy.data.collections.new(os.path.basename(path).split(".")[0] or plan.name)
    bpy.context.scene.collection.children.link(collection)
    collection["hs_scene"] = json.dumps(scene)
    collection["hs_source_path"] = path
    collection["hs_from_glb"] = True

    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    imported = [o for o in bpy.data.objects if o not in before]
    for obj in imported:
        for coll in list(obj.users_collection):
            coll.objects.unlink(obj)
        collection.objects.link(obj)

    by_id: Dict[str, bpy.types.Object] = {}
    joint_helpers = []
    for obj in imported:
        hs = _extras(obj)
        if hs is None:
            continue
        role = hs.get("role")
        if role in ("joint", "jointAnchor"):
            joint_helpers.append(obj)
            continue
        obj["hs_id"] = hs["id"]
        obj["hs_role"] = role
        obj["hs_kind"] = hs.get("kind", "")
        if "source" in hs:
            obj["hs_source"] = json.dumps(hs["source"])
        if "prefabChild" in hs:
            obj["hs_prefab_child"] = hs["prefabChild"]
        obj.rotation_mode = "QUATERNION"
        by_id[hs["id"]] = obj
        report.objects += 1
    # glTF animations (door openings, rollout clips) would fight the rigid body simulation: keep the
    # action for reference, detach it and put every object back in its authored rest pose.
    for obj in imported:
        if obj.animation_data is not None:
            if obj.animation_data.action is not None:
                obj["hs_gltf_action"] = obj.animation_data.action.name
            obj.animation_data_clear()
    for pn in plan.nodes:
        obj = by_id.get(pn.id)
        if obj is not None and pn.role in ("node", "instanceChild", "entity"):
            scale = obj.matrix_world.to_scale()
            obj.matrix_world = convert.matrix_for(pn.world_t, pn.world_r, pn.kind == "camera") @ Matrix.Diagonal((scale.x, scale.y, scale.z, 1.0))
    # Constraint empties are rebuilt from the plan with Blender's axis conventions.
    for obj in joint_helpers:
        bpy.data.objects.remove(obj, do_unlink=True)

    importer._world(plan)
    bpy.context.view_layer.update()
    infos = {i.name: i for i in physics_infos(doc)}
    for pn in plan.nodes:
        obj = by_id.get(pn.id)
        if obj is None:
            continue
        if pn.is_geometry and obj.type == "MESH":
            importer._rigid_body(obj, pn, report)
        elif pn.kind == "light":
            report.lights += 1
        elif pn.kind == "camera":
            report.cameras += 1
        else:
            report.markers += 1
        info = infos.get(pn.id)
        if info is not None and info.trigger_shape is not None:
            obj["hs_trigger"] = json.dumps(info.trigger_shape)
    for pn in plan.nodes:
        if pn.role == "joint":
            importer._joint(pn, plan, by_id, collection, report)
    missing = [pn.id for pn in plan.nodes if pn.role in ("node", "instanceChild", "entity") and pn.id not in by_id]
    if missing:
        report.warnings.append("GLB nodes without HyperStage extras: " + ", ".join(missing[:10]))
    bpy.context.view_layer.update()
    return collection, report
