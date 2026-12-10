"""Builds Blender objects from a HyperStage import plan: meshes with Principled materials, rigid
bodies, rigid body constraints (+ motors), point lights, cameras, gameplay markers and prefab
instance hierarchies. Every object carries `hs_id` / `hs_role` / `hs_kind` custom properties and the
collection stores the authored scene (`hs_scene`) so the export and the live link can diff edits."""
from __future__ import annotations

import json
import math
import os
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

import bpy
from mathutils import Matrix, Quaternion, Vector

from . import convert, materials_bl
from .hyperstage_core import meshgen
from .hyperstage_core.coords import BLENDER
from .hyperstage_core.hsmath import quat_from_to, quat_mul
from .hyperstage_core.materials import hex_to_linear
from .hyperstage_core.plan import ImportPlan, PlanNode, build_plan
from .hyperstage_core.resolve import shape_quaternion

#: Blender point light watts per glTF candela (Blender's own glTF importer convention: W = cd * 4pi / 683).
WATTS_PER_CANDELA = 4 * math.pi / 683
FIXED_DT = 1.0 / 60.0

ENTITY_DISPLAY = {"enemy": "SPHERE", "pickup": "SPHERE", "checkpoint": "CIRCLE", "hazard": "CUBE", "door": "SINGLE_ARROW"}


@dataclass
class ImportReport:
    objects: int = 0
    rigid_bodies: int = 0
    constraints: int = 0
    lights: int = 0
    cameras: int = 0
    markers: int = 0
    warnings: List[str] = field(default_factory=list)


def _link(obj: bpy.types.Object, collection: bpy.types.Collection) -> None:
    collection.objects.link(obj)


def _tag(obj: bpy.types.Object, pn: PlanNode) -> None:
    obj["hs_id"] = pn.id
    obj["hs_role"] = pn.role
    obj["hs_kind"] = pn.kind
    if pn.source is not None:
        obj["hs_source"] = json.dumps(pn.source)
    if pn.prefab_child is not None:
        obj["hs_prefab_child"] = pn.prefab_child


def _mesh_data(name: str, mesh: meshgen.Mesh) -> bpy.types.Mesh:
    data = bpy.data.meshes.new(name)
    data.from_pydata(convert.vertices(mesh.positions), [], [tuple(t) for t in mesh.triangles])
    data.validate(clean_customdata=False)
    data.update()
    if mesh.smooth:
        for poly in data.polygons:
            poly.use_smooth = True
    return data


def _apply_boolean(target: bpy.types.Object, tool: bpy.types.Object, operation: str) -> None:
    mod = target.modifiers.new("hs_csg", "BOOLEAN")
    mod.operation = {"subtract": "DIFFERENCE", "union": "UNION", "intersect": "INTERSECT"}[operation]
    mod.object = tool
    mod.solver = "EXACT"
    depsgraph = bpy.context.evaluated_depsgraph_get()
    evaluated = target.evaluated_get(depsgraph)
    new_data = bpy.data.meshes.new_from_object(evaluated, depsgraph=depsgraph)
    old = target.data
    target.modifiers.remove(mod)
    target.data = new_data
    bpy.data.meshes.remove(old)


def _csg_object(spec: Dict[str, Any], name: str, scratch: bpy.types.Collection) -> bpy.types.Object:
    """Object holding the boolean result of `spec` expressed in the CSG node's local frame."""

    def operand(op_spec: Dict[str, Any], label: str) -> bpy.types.Object:
        if op_spec["kind"] == "csg":
            obj = _csg_object(op_spec, label, scratch)
            q = shape_quaternion(op_spec)
            t = op_spec.get("position") or [0.0, 0.0, 0.0]
            obj.data.transform(convert.matrix_for(t, q))
            return obj
        obj = bpy.data.objects.new(label, _mesh_data(label, meshgen.operand_mesh(op_spec)))
        scratch.objects.link(obj)
        return obj

    base = operand(spec["base"], f"{name}.base")
    tool = operand(spec["tool"], f"{name}.tool")
    bpy.context.view_layer.update()
    _apply_boolean(base, tool, spec["operation"])
    tool_mesh = tool.data
    bpy.data.objects.remove(tool)
    bpy.data.meshes.remove(tool_mesh)
    return base


def _shape_object(pn: PlanNode, collection: bpy.types.Collection, source_dir: Optional[str], report: ImportReport) -> bpy.types.Object:
    node = pn.node
    assert node is not None
    if node["kind"] == "csg":
        scratch = bpy.data.collections.new("hs_csg_scratch")
        bpy.context.scene.collection.children.link(scratch)
        try:
            tmp = _csg_object(node, pn.id, scratch)
            data = tmp.data
            data.name = pn.id
            scratch.objects.unlink(tmp)
            bpy.data.objects.remove(tmp)
        finally:
            bpy.context.scene.collection.children.unlink(scratch)
            bpy.data.collections.remove(scratch)
        obj = bpy.data.objects.new(pn.id, data)
    else:
        obj = bpy.data.objects.new(pn.id, _mesh_data(pn.id, meshgen.shape_mesh(node)))
    _link(obj, collection)
    if node["kind"] == "gltf":
        _attach_gltf_model(obj, node, collection, source_dir, report)
    obj.data.materials.append(materials_bl.get_or_create(pn.material))
    return obj


def _attach_gltf_model(placeholder: bpy.types.Object, node: Dict[str, Any], collection: bpy.types.Collection, source_dir: Optional[str], report: ImportReport) -> None:
    """HyperStage never fetches gltf nodes (bounds come from fallbackSize). When the referenced model
    is available next to the scene file, show it inside the bounds box; otherwise keep the box."""
    url = node["url"]
    path = url if os.path.isabs(url) else os.path.join(source_dir or "", url)
    if url.startswith(("http://", "https://")) or not os.path.isfile(path):
        report.warnings.append(f'gltf node "{node["id"]}": model "{url}" not found locally; showing its fallback bounds box')
        return
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    imported = [o for o in bpy.data.objects if o not in before]
    s = node.get("scale") or [1.0, 1.0, 1.0]
    for obj in imported:
        for coll in list(obj.users_collection):
            coll.objects.unlink(obj)
        collection.objects.link(obj)
        if obj.parent is None:
            obj.parent = placeholder
            obj.matrix_parent_inverse = Matrix.Identity(4)
            obj.scale = Vector(BLENDER.size(s))
    placeholder.display_type = "BOUNDS"


def _rigid_body(obj: bpy.types.Object, pn: PlanNode, report: ImportReport) -> None:
    body = pn.body or {"body": "static"}
    collider = pn.collider or {"shape": "mesh", "convexHull": False}
    _rigid_body_world().collection.objects.link(obj)  # linking creates obj.rigid_body
    rb = obj.rigid_body
    kind = body["body"]
    rb.type = "PASSIVE" if kind == "static" else "ACTIVE"
    rb.kinematic = kind == "kinematic"
    rb.enabled = kind != "static"
    if "mass" in body:
        rb.mass = float(body["mass"])
    rb.friction = float(body.get("friction", 0.5))
    rb.restitution = float(body.get("restitution", 0.0))
    shape = collider["shape"]
    if shape == "mesh":
        rb.collision_shape = "CONVEX_HULL" if collider["convexHull"] else "MESH"
    else:
        t = shape["type"]
        if t == "box":
            rb.collision_shape = "BOX"
        elif t == "sphere":
            rb.collision_shape = "SPHERE"
        elif t == "capsule":
            rb.collision_shape = "CAPSULE"
        elif t == "cylinder":
            rb.collision_shape = "CYLINDER" if abs(shape["radiusTop"] - shape["radiusBottom"]) < 1e-9 else "CONVEX_HULL"
    rb.collision_margin = 0.0
    obj["hs_body_import"] = json.dumps(body)
    report.rigid_bodies += 1


def _rigid_body_world() -> bpy.types.RigidBodyWorld:
    scene = bpy.context.scene
    if scene.rigidbody_world is None:
        bpy.ops.rigidbody.world_add()
    rbw = scene.rigidbody_world
    if rbw.collection is None:
        rbw.collection = bpy.data.collections.new("RigidBodyWorld")
    if rbw.constraints is None:
        rbw.constraints = bpy.data.collections.new("RigidBodyConstraints")
    return rbw


def _constraint_empty(name: str, matrix: Matrix, collection: bpy.types.Collection, ctype: str, a: bpy.types.Object, b: bpy.types.Object) -> bpy.types.Object:
    empty = bpy.data.objects.new(name, None)
    empty.empty_display_type = "ARROWS"
    empty.empty_display_size = 0.3
    empty.matrix_world = matrix
    collection.objects.link(empty)
    # Linking into the world's constraint collection creates obj.rigid_body_constraint (the
    # rigidbody.constraint_add operator needs a UI context and is avoided on purpose).
    _rigid_body_world().constraints.objects.link(empty)
    rbc = empty.rigid_body_constraint
    rbc.type = ctype
    rbc.object1 = a
    rbc.object2 = b
    rbc.disable_collisions = True
    return empty


def _joint(pn: PlanNode, plan: ImportPlan, objects: Dict[str, bpy.types.Object], collection: bpy.types.Collection, report: ImportReport) -> None:
    joint = pn.source
    assert joint is not None
    a, b = objects.get(joint["bodyA"]), objects.get(joint["bodyB"])
    if a is None or b is None:
        report.warnings.append(f'joint "{pn.id}": body object missing')
        return
    jtype = joint["type"]
    t = pn.world_t
    # Blender measures limits and drives object1 relative to object2, HyperStage measures bodyB
    # relative to bodyA, so every constraint gets object1 = bodyB and object2 = bodyA.
    if jtype == "revolute":
        # Blender hinges rotate about the empty's local Z. Empties use the conjugated basis, so
        # Blender-local Z is HyperStage-local Y: turn the joint frame's Y onto its X (the axis).
        frame = quat_mul(pn.world_r, quat_from_to([0.0, 1.0, 0.0], [1.0, 0.0, 0.0]))
        empty = _constraint_empty(pn.id, convert.matrix_for(t, frame), collection, "HINGE", b, a)
        rbc = empty.rigid_body_constraint
        if "limitsDeg" in joint:
            rbc.use_limit_ang_z = True
            rbc.limit_ang_z_lower = math.radians(joint["limitsDeg"][0])
            rbc.limit_ang_z_upper = math.radians(joint["limitsDeg"][1])
    elif jtype == "prismatic":
        empty = _constraint_empty(pn.id, convert.matrix_for(t, pn.world_r), collection, "SLIDER", b, a)
        rbc = empty.rigid_body_constraint
        if "limits" in joint:
            rbc.use_limit_lin_x = True
            rbc.limit_lin_x_lower = joint["limits"][0]
            rbc.limit_lin_x_upper = joint["limits"][1]
    elif jtype == "spherical":
        empty = _constraint_empty(pn.id, convert.matrix_for(t, pn.world_r), collection, "POINT", b, a)
    else:
        empty = _constraint_empty(pn.id, convert.matrix_for(t, pn.world_r), collection, "FIXED", b, a)
    _tag(empty, pn)
    report.constraints += 1
    if jtype in ("revolute", "prismatic") and "motorVelocity" in joint:
        # Blender motors drive along / about the constraint's local X, which is the joint axis here.
        motor = _constraint_empty(f"{pn.id}.motor", convert.matrix_for(t, pn.world_r), collection, "MOTOR", b, a)
        mrbc = motor.rigid_body_constraint
        impulse = float(joint.get("motorMaxForce", 1000.0)) * FIXED_DT
        if jtype == "revolute":
            mrbc.use_motor_ang = True
            mrbc.motor_ang_target_velocity = float(joint["motorVelocity"])
            mrbc.motor_ang_max_impulse = impulse
        else:
            mrbc.use_motor_lin = True
            mrbc.motor_lin_target_velocity = float(joint["motorVelocity"])
            mrbc.motor_lin_max_impulse = impulse
        motor["hs_id"] = f"{pn.id}.motor"
        motor["hs_role"] = "jointMotor"
        motor["hs_kind"] = jtype
        report.constraints += 1


def _light(pn: PlanNode, collection: bpy.types.Collection) -> bpy.types.Object:
    node = pn.node
    data = bpy.data.lights.new(pn.id, "POINT")
    data.energy = float(node["intensity"]) * WATTS_PER_CANDELA
    data.color = hex_to_linear(node.get("color", "#ffffff"))
    data.use_shadow = bool(node.get("castShadow", False))
    data["hs_intensity_cd"] = float(node["intensity"])
    obj = bpy.data.objects.new(pn.id, data)
    _link(obj, collection)
    return obj


def _camera(pn: PlanNode, collection: bpy.types.Collection) -> bpy.types.Object:
    node = pn.node
    data = bpy.data.cameras.new(pn.id)
    data.sensor_fit = "VERTICAL"
    data.angle_y = math.radians(node.get("fov", 50.0))
    data.clip_start = 0.05
    data.clip_end = 5000.0
    obj = bpy.data.objects.new(pn.id, data)
    _link(obj, collection)
    if node.get("isHero"):
        bpy.context.scene.camera = obj
    return obj


def _marker(pn: PlanNode, collection: bpy.types.Collection) -> bpy.types.Object:
    obj = bpy.data.objects.new(pn.id, None)
    kind = pn.kind
    if kind == "spawn":
        obj.empty_display_type = "ARROWS"
        obj.empty_display_size = 1.0
    elif kind == "goal":
        obj.empty_display_type = "SPHERE"
        obj.empty_display_size = float(pn.node["radius"])
    elif kind == "instance":
        obj.empty_display_type = "PLAIN_AXES"
        obj.empty_display_size = 0.5
    else:
        src = pn.source or {}
        obj.empty_display_type = ENTITY_DISPLAY.get(kind, "PLAIN_AXES")
        if kind == "hazard":
            obj.empty_display_size = 0.5
            obj.scale = Vector(BLENDER.size(src["size"]))
        elif kind in ("checkpoint", "pickup", "enemy"):
            radius = src.get("radius", {"pickup": 0.6, "enemy": 0.5}.get(kind, 1.0))
            obj.empty_display_size = float(radius)
        else:
            obj.empty_display_size = 0.5
    _link(obj, collection)
    return obj


def _place(obj: bpy.types.Object, pn: PlanNode, objects_by_index: Dict[int, bpy.types.Object], view: bool = False) -> None:
    parent = objects_by_index.get(pn.parent) if pn.parent >= 0 else None
    scale = obj.scale.copy()
    if parent is not None:
        obj.parent = parent
        obj.matrix_parent_inverse = Matrix.Identity(4)
        obj.matrix_world = convert.matrix_for(pn.world_t, pn.world_r, view)
    else:
        obj.matrix_world = convert.matrix_for(pn.world_t, pn.world_r, view)
    obj.rotation_mode = "QUATERNION"
    obj.scale = scale


def _world(plan: ImportPlan) -> None:
    scene = bpy.context.scene
    scene.gravity = Vector(BLENDER.point(plan.gravity))
    world = scene.world or bpy.data.worlds.new("HyperStage")
    scene.world = world
    world.use_nodes = True
    bg = next((n for n in world.node_tree.nodes if n.type == "BACKGROUND"), None)
    r, g, b = hex_to_linear(plan.sky_color)
    if bg is not None:
        bg.inputs["Color"].default_value = (r, g, b, 1.0)
    world.color = (r, g, b)
    rbw = _rigid_body_world()
    rbw.enabled = True
    if hasattr(rbw, "substeps_per_frame"):
        rbw.substeps_per_frame = max(rbw.substeps_per_frame, 10)


def build(plan: ImportPlan, collection_name: Optional[str] = None, source_path: Optional[str] = None, replace: Optional[bpy.types.Collection] = None) -> tuple:
    """Creates (or rebuilds into `replace`) a collection for the plan. Returns (collection, report)."""
    report = ImportReport()
    if replace is not None:
        clear_collection(replace)
        collection = replace
    else:
        collection = bpy.data.collections.new(collection_name or plan.name)
        bpy.context.scene.collection.children.link(collection)
    collection["hs_scene"] = json.dumps(plan.scene)
    collection["hs_source_path"] = source_path or ""
    _world(plan)
    source_dir = os.path.dirname(source_path) if source_path else None
    objects_by_index: Dict[int, bpy.types.Object] = {}
    objects_by_id: Dict[str, bpy.types.Object] = {}
    for index, pn in enumerate(plan.nodes):
        if pn.role in ("joint", "jointAnchor"):
            continue
        view = False
        if pn.is_geometry:
            obj = _shape_object(pn, collection, source_dir, report)
        elif pn.kind == "light":
            obj = _light(pn, collection)
            report.lights += 1
        elif pn.kind == "camera":
            obj = _camera(pn, collection)
            view = True
            report.cameras += 1
        else:
            obj = _marker(pn, collection)
            report.markers += 1
        _tag(obj, pn)
        _place(obj, pn, objects_by_index, view)
        objects_by_index[index] = obj
        objects_by_id[pn.id] = obj
        report.objects += 1
    bpy.context.view_layer.update()
    for pn in plan.nodes:
        if pn.is_geometry:
            _rigid_body(objects_by_id[pn.id], pn, report)
    for pn in plan.nodes:
        if pn.role == "joint":
            _joint(pn, plan, objects_by_id, collection, report)
    bpy.context.view_layer.update()
    return collection, report


def clear_collection(collection: bpy.types.Collection) -> None:
    for obj in list(collection.objects):
        data = obj.data
        bpy.data.objects.remove(obj, do_unlink=True)
        if data is not None and data.users == 0:
            if isinstance(data, bpy.types.Mesh):
                bpy.data.meshes.remove(data)
            elif isinstance(data, bpy.types.Light):
                bpy.data.lights.remove(data)
            elif isinstance(data, bpy.types.Camera):
                bpy.data.cameras.remove(data)


def import_file(path: str) -> tuple:
    with open(path, "r", encoding="utf-8") as fh:
        scene = json.load(fh)
    plan = build_plan(scene)
    name = os.path.basename(path).split(".")[0] or plan.name
    return build(plan, collection_name=name, source_path=path)


def objects_by_hs_id(collection: bpy.types.Collection) -> Dict[str, bpy.types.Object]:
    return {obj["hs_id"]: obj for obj in collection.all_objects if "hs_id" in obj}
