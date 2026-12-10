"""HyperStage for Blender: import / export HyperStage scene JSON and GLB with physics, a live link
to `hyperstage bridge`, and "Lint in HyperStage"."""

bl_info = {
    "name": "HyperStage",
    "author": "HyperStage",
    "version": (3, 3, 0),
    "blender": (4, 0, 0),
    "location": "File > Import/Export > HyperStage; 3D View > Sidebar > HyperStage",
    "description": "HyperStage scenes with rigid bodies and constraints, live link and spatial lint",
    "category": "Import-Export",
}

import bpy
from bpy.props import BoolProperty, StringProperty
from bpy_extras.io_utils import ExportHelper, ImportHelper

from . import exporter, glb_bl, importer, live_link
from .hyperstage_core.bridge import DEFAULT_URL, BridgeError
from .hyperstage_core.lint import lint_summary
from .hyperstage_core.resolve import SceneError
from .hyperstage_core.schema import SceneValidationError
from .hyperstage_core.wsclient import WebSocketError

NETWORK_ERRORS = (BridgeError, WebSocketError, OSError)


def _prefs(context) -> "HyperStagePreferences":
    return context.preferences.addons[__package__].preferences


def _bridge_url(context) -> str:
    try:
        return _prefs(context).bridge_url
    except KeyError:
        return DEFAULT_URL


def _target_collection(context) -> bpy.types.Collection:
    coll = context.view_layer.active_layer_collection.collection
    if coll is context.scene.collection:
        tagged = [c for c in bpy.data.collections if "hs_scene" in c]
        if tagged:
            return tagged[-1]
    return coll


class HyperStagePreferences(bpy.types.AddonPreferences):
    bl_idname = __package__
    bridge_url: StringProperty(name="Bridge URL", default=DEFAULT_URL, description="WebSocket URL of `hyperstage bridge`")


class HS_OT_import_json(bpy.types.Operator, ImportHelper):
    """Import a HyperStage scene (.hyperstage.json) with rigid bodies, constraints, lights and gameplay markers"""

    bl_idname = "hyperstage.import_json"
    bl_label = "Import HyperStage Scene"
    bl_options = {"REGISTER", "UNDO"}
    filename_ext = ".json"
    filter_glob: StringProperty(default="*.json", options={"HIDDEN"})

    def execute(self, context):
        try:
            collection, report = importer.import_file(self.filepath)
        except (SceneValidationError, SceneError, ValueError) as exc:
            self.report({"ERROR"}, str(exc))
            return {"CANCELLED"}
        for warning in report.warnings:
            self.report({"WARNING"}, warning)
        self.report({"INFO"}, f"HyperStage: {report.objects} objects, {report.rigid_bodies} rigid bodies, {report.constraints} constraints into '{collection.name}'")
        return {"FINISHED"}


class HS_OT_import_glb(bpy.types.Operator, ImportHelper):
    """Import a HyperStage GLB (Blender glTF importer + HyperStage physics and gameplay extras)"""

    bl_idname = "hyperstage.import_glb"
    bl_label = "Import HyperStage GLB"
    bl_options = {"REGISTER", "UNDO"}
    filename_ext = ".glb"
    filter_glob: StringProperty(default="*.glb;*.gltf", options={"HIDDEN"})

    def execute(self, context):
        try:
            collection, report = glb_bl.import_glb(self.filepath)
        except (SceneValidationError, SceneError, ValueError) as exc:
            self.report({"ERROR"}, str(exc))
            return {"CANCELLED"}
        for warning in report.warnings:
            self.report({"WARNING"}, warning)
        self.report({"INFO"}, f"HyperStage GLB: {report.objects} objects, {report.rigid_bodies} rigid bodies, {report.constraints} constraints")
        return {"FINISHED"}


class HS_OT_export_json(bpy.types.Operator, ExportHelper):
    """Export the active collection as a HyperStage scene (.hyperstage.json)"""

    bl_idname = "hyperstage.export_json"
    bl_label = "Export HyperStage Scene"
    filename_ext = ".hyperstage.json"
    filter_glob: StringProperty(default="*.json", options={"HIDDEN"})

    def execute(self, context):
        collection = _target_collection(context)
        try:
            warnings = exporter.export_to_file(collection, self.filepath)
        except (SceneValidationError, SceneError, ValueError) as exc:
            self.report({"ERROR"}, str(exc))
            return {"CANCELLED"}
        for warning in warnings:
            self.report({"WARNING"}, warning)
        self.report({"INFO"}, f"Exported '{collection.name}' to {self.filepath}")
        return {"FINISHED"}


class HS_OT_connect(bpy.types.Operator):
    """Connect to a running `hyperstage bridge` and mirror its scene"""

    bl_idname = "hyperstage.live_connect"
    bl_label = "Connect Live Link"

    def execute(self, context):
        try:
            live_link.LINK.connect(_bridge_url(context))
        except NETWORK_ERRORS as exc:
            self.report({"ERROR"}, f"HyperStage bridge: {exc}")
            return {"CANCELLED"}
        self.report({"INFO"}, live_link.LINK.status)
        return {"FINISHED"}


class HS_OT_disconnect(bpy.types.Operator):
    """Disconnect the live link"""

    bl_idname = "hyperstage.live_disconnect"
    bl_label = "Disconnect Live Link"

    def execute(self, context):
        live_link.LINK.disconnect()
        return {"FINISHED"}


class HS_OT_push(bpy.types.Operator):
    """Replace the bridge scene with the active collection"""

    bl_idname = "hyperstage.live_push"
    bl_label = "Push Scene to HyperStage"

    @classmethod
    def poll(cls, context):
        return live_link.LINK.connected

    def execute(self, context):
        link = live_link.LINK
        try:
            scene, warnings = exporter.export_collection(_target_collection(context))
            rid = link.client.set_scene(scene)
            link.client.wait_for("scene_replaced", rid, timeout=30)
        except (SceneValidationError, SceneError, ValueError) + NETWORK_ERRORS as exc:
            self.report({"ERROR"}, str(exc))
            return {"CANCELLED"}
        for warning in warnings:
            self.report({"WARNING"}, warning)
        return {"FINISHED"}


class HS_OT_lint(bpy.types.Operator):
    """Lint in HyperStage: run the spatial linter (overlaps, physics rollout, camera, navigation, gameplay) on this collection"""

    bl_idname = "hyperstage.lint"
    bl_label = "Lint in HyperStage"

    def execute(self, context):
        link = live_link.LINK
        try:
            result = live_link.lint_collection(_bridge_url(context), _target_collection(context), link if link.connected else None)
        except (SceneValidationError, SceneError, ValueError) + NETWORK_ERRORS as exc:
            self.report({"ERROR"}, f"Lint failed: {exc}")
            return {"CANCELLED"}
        level = {"INFO"} if result.get("valid") else {"WARNING"}
        self.report(level, lint_summary(result) + " (details in the 'HyperStage Lint' text block; offending objects selected)")
        return {"FINISHED"}


class HS_OT_play(bpy.types.Operator):
    """Simulate the bridge scene and stream frames into Blender"""

    bl_idname = "hyperstage.live_play"
    bl_label = "Play"
    stop: BoolProperty(default=False)

    @classmethod
    def poll(cls, context):
        return live_link.LINK.connected

    def execute(self, context):
        client = live_link.LINK.client
        if self.stop:
            client.stop()
        else:
            client.play()
        return {"FINISHED"}


class HS_PT_panel(bpy.types.Panel):
    bl_label = "HyperStage"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "HyperStage"

    def draw(self, context):
        layout = self.layout
        link = live_link.LINK
        col = layout.column(align=True)
        col.operator(HS_OT_import_json.bl_idname, icon="IMPORT")
        col.operator(HS_OT_import_glb.bl_idname, icon="IMPORT")
        col.operator(HS_OT_export_json.bl_idname, icon="EXPORT")
        layout.separator()
        box = layout.box()
        box.label(text="Live link")
        box.label(text=link.status)
        if link.connected:
            row = box.row(align=True)
            row.operator(HS_OT_play.bl_idname, text="Play", icon="PLAY").stop = False
            row.operator(HS_OT_play.bl_idname, text="Stop", icon="PAUSE").stop = True
            box.operator(HS_OT_push.bl_idname, icon="EXPORT")
            box.operator(HS_OT_disconnect.bl_idname, icon="UNLINKED")
        else:
            box.operator(HS_OT_connect.bl_idname, icon="LINKED")
        layout.operator(HS_OT_lint.bl_idname, icon="CHECKMARK")
        if link.last_lint is not None:
            layout.label(text=lint_summary(link.last_lint)[:90])
        obj = context.active_object
        if obj is not None and "hs_id" in obj:
            info = layout.box()
            info.label(text=f"{obj['hs_kind']} · {obj['hs_id']}")
            for line in str(obj.get("hs_lint", "")).splitlines()[:6]:
                info.label(text=line[:90], icon="ERROR")


def _menu_import(self, context):
    self.layout.operator(HS_OT_import_json.bl_idname, text="HyperStage Scene (.hyperstage.json)")
    self.layout.operator(HS_OT_import_glb.bl_idname, text="HyperStage GLB (.glb, physics)")


def _menu_export(self, context):
    self.layout.operator(HS_OT_export_json.bl_idname, text="HyperStage Scene (.hyperstage.json)")


CLASSES = (HyperStagePreferences, HS_OT_import_json, HS_OT_import_glb, HS_OT_export_json, HS_OT_connect, HS_OT_disconnect, HS_OT_push, HS_OT_lint, HS_OT_play, HS_PT_panel)


def register():
    for cls in CLASSES:
        bpy.utils.register_class(cls)
    bpy.types.TOPBAR_MT_file_import.append(_menu_import)
    bpy.types.TOPBAR_MT_file_export.append(_menu_export)


def unregister():
    live_link.LINK.disconnect()
    bpy.types.TOPBAR_MT_file_export.remove(_menu_export)
    bpy.types.TOPBAR_MT_file_import.remove(_menu_import)
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)
