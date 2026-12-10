"""Blender live link: keeps a collection in sync with a running `hyperstage bridge`.

Incoming: scene snapshots rebuild the collection, `patched` updates transforms in place (or rebuilds
when nodes were added / removed / restyled), `frame` messages animate bodies during play, `lint`
results are stored for the panel. Outgoing: objects the user moves are sent as set_transform patches
(throttled to 10 Hz). All socket work happens on Blender's main thread from a bpy timer."""
from __future__ import annotations

import json
import time
from typing import Any, Dict, List, Optional, Set

import bpy

from . import convert, exporter, importer
from .hyperstage_core.bridge import BridgeClient, BridgeError
from .hyperstage_core.lint import lint_items, lint_summary
from .hyperstage_core.patch import apply_patch
from .hyperstage_core.plan import ImportPlan, build_plan
from .hyperstage_core.sync import diff_ops
from .hyperstage_core.wsclient import WebSocketError

LIVE_COLLECTION = "HyperStage Live"
SEND_INTERVAL = 0.1
REBUILD_OPS = {"add_node", "remove_node", "set_material", "set_physics", "set_entity", "remove_entity"}


class LiveLink:
    def __init__(self) -> None:
        self.client: Optional[BridgeClient] = None
        self.plan: Optional[ImportPlan] = None
        self.collection_name = LIVE_COLLECTION
        self.dirty: Set[str] = set()
        self.applying = False
        self.last_send = 0.0
        self.status = "disconnected"
        self.last_lint: Optional[Dict[str, Any]] = None
        self.playing = False
        self.log: List[str] = []

    # ------------------------------------------------------------------------------------ lifecycle
    @property
    def connected(self) -> bool:
        return self.client is not None and self.client.connected

    def connect(self, url: str) -> None:
        self.disconnect()
        client = BridgeClient(url, client_name=f"Blender {bpy.app.version_string}", kind="blender")
        client.connect(snapshot="json")
        self.client = client
        self.status = f"connected to {url} (session {client.session_id})"
        snapshot = client.wait_for("scene", timeout=30)
        self._load_scene(snapshot["scene"])
        if self._on_depsgraph not in bpy.app.handlers.depsgraph_update_post:
            bpy.app.handlers.depsgraph_update_post.append(self._on_depsgraph)
        if not bpy.app.timers.is_registered(self._tick):
            bpy.app.timers.register(self._tick, first_interval=SEND_INTERVAL, persistent=True)

    def disconnect(self) -> None:
        if self._on_depsgraph in bpy.app.handlers.depsgraph_update_post:
            bpy.app.handlers.depsgraph_update_post.remove(self._on_depsgraph)
        if bpy.app.timers.is_registered(self._tick):
            bpy.app.timers.unregister(self._tick)
        if self.client is not None:
            self.client.close()
        self.client = None
        self.playing = False
        self.status = "disconnected"

    # -------------------------------------------------------------------------------------- inbound
    def collection(self) -> Optional[bpy.types.Collection]:
        return bpy.data.collections.get(self.collection_name)

    def _load_scene(self, scene: Dict[str, Any]) -> None:
        self.plan = build_plan(scene)
        self.applying = True
        try:
            existing = self.collection()
            importer.build(self.plan, collection_name=self.collection_name, replace=existing)
        finally:
            self.applying = False

    def _apply_transforms(self) -> None:
        coll = self.collection()
        if coll is None or self.plan is None:
            return
        objects = importer.objects_by_hs_id(coll)
        self.applying = True
        try:
            for pn in self.plan.nodes:
                obj = objects.get(pn.id)
                if obj is None or pn.role not in ("node", "instanceChild", "entity"):
                    continue
                target = convert.matrix_for(pn.world_t, pn.world_r, pn.kind == "camera")
                scale = obj.matrix_world.to_scale()
                obj.matrix_world = target @ _scale_matrix(scale)
        finally:
            self.applying = False

    def handle(self, msg: Dict[str, Any]) -> None:
        mtype = msg["type"]
        if mtype == "scene" and msg.get("scene") is not None:
            self._load_scene(msg["scene"])
        elif mtype == "patched" and self.plan is not None:
            scene, _ = apply_patch(self.plan.scene, msg["ops"], validate=False)
            ops = {op["op"] for op in msg["ops"]}
            if ops & REBUILD_OPS:
                self._load_scene(scene)
            else:
                self.plan = build_plan(scene, validate=False)
                self._apply_transforms()
        elif mtype == "scene_replaced" and self.client is not None:
            self.client.get_scene("json")
        elif mtype == "lint":
            self.last_lint = msg
            self._write_lint_text(msg)
        elif mtype == "play_state":
            self.playing = bool(msg["playing"])
            if not self.playing:
                self._apply_transforms()
        elif mtype == "frame":
            self._apply_frame(msg)
        elif mtype == "error":
            self.log.append(f"bridge error {msg.get('code')}: {msg.get('message')}")

    def _apply_frame(self, msg: Dict[str, Any]) -> None:
        coll = self.collection()
        if coll is None:
            return
        objects = importer.objects_by_hs_id(coll)
        self.applying = True
        try:
            for nid, pose in msg["transforms"].items():
                obj = objects.get(nid)
                if obj is not None:
                    obj.matrix_world = convert.matrix_for(pose["position"], pose["quaternion"])
        finally:
            self.applying = False

    def _write_lint_text(self, msg: Dict[str, Any]) -> None:
        text = bpy.data.texts.get("HyperStage Lint") or bpy.data.texts.new("HyperStage Lint")
        text.clear()
        text.write(lint_summary(msg) + "\n\n")
        for item in lint_items(msg):
            text.write(item.line() + "\n")

    # ------------------------------------------------------------------------------------- outbound
    def _on_depsgraph(self, scene: bpy.types.Scene, depsgraph: bpy.types.Depsgraph) -> None:
        if self.applying or self.playing or not self.connected:
            return
        for update in depsgraph.updates:
            if update.is_updated_transform and isinstance(update.id, bpy.types.Object):
                obj = bpy.data.objects.get(update.id.name)
                if obj is not None and "hs_id" in obj:
                    self.dirty.add(obj["hs_id"])

    def flush(self) -> int:
        """Sends pending transform edits; returns the number of ops sent."""
        if not self.dirty or self.plan is None or self.client is None:
            return 0
        coll = self.collection()
        if coll is None:
            self.dirty.clear()
            return 0
        objects = importer.objects_by_hs_id(coll)
        states = {}
        for nid in self.dirty:
            obj = objects.get(nid)
            if obj is not None and obj.get("hs_role") in ("node", "entity"):
                state = exporter.host_state(obj)
                state.physics = None
                state.material = None
                states[nid] = state
        self.dirty.clear()
        ops = [op for op in diff_ops(self.plan, states).ops if op["op"] == "set_transform"]
        if not ops:
            return 0
        self.client.patch(ops)
        self.plan = build_plan(apply_patch(self.plan.scene, ops, validate=False)[0], validate=False)
        return len(ops)

    def _tick(self) -> Optional[float]:
        if self.client is None:
            return None
        try:
            for msg in self.client.poll(0.0):
                self.handle(msg)
            now = time.monotonic()
            if now - self.last_send >= SEND_INTERVAL:
                self.flush()
                self.last_send = now
        except (BridgeError, WebSocketError, OSError) as exc:
            self.log.append(f"live link stopped: {exc}")
            self.disconnect()
            self.status = f"disconnected ({exc})"
            return None
        return SEND_INTERVAL


def _scale_matrix(scale):
    from mathutils import Matrix

    m = Matrix.Identity(4)
    m[0][0], m[1][1], m[2][2] = scale.x, scale.y, scale.z
    return m


def lint_collection(url: str, collection: bpy.types.Collection, link: Optional[LiveLink] = None, timeout: float = 120.0) -> Dict[str, Any]:
    """"Lint in HyperStage": sends the collection (exported to scene JSON) to the bridge, lints it,
    tags offending objects with `hs_lint` and selects them. Uses the live connection when there is
    one, otherwise a short-lived connection."""
    scene, _ = exporter.export_collection(collection)
    own = link is None or not link.connected
    client = BridgeClient(url, client_name=f"Blender {bpy.app.version_string} lint", kind="blender") if own else link.client
    try:
        if own:
            client.connect(snapshot="none")
        result = client.request_lint(scene, timeout=timeout)
    finally:
        if own:
            client.close()
    items = lint_items(result)
    flagged: Dict[str, List[str]] = {}
    for item in items:
        for nid in (item.node_id, item.related_node_id):
            if nid:
                flagged.setdefault(nid, []).append(item.line())
    for obj in collection.all_objects:
        if "hs_lint" in obj:
            del obj["hs_lint"]
        hs_id = obj.get("hs_id")
        if hs_id in flagged:
            obj["hs_lint"] = "\n".join(flagged[hs_id])
            obj.select_set(True)
        else:
            obj.select_set(False)
    if link is not None:
        link.last_lint = result
        link._write_lint_text(result)
    else:
        LiveLink()._write_lint_text(result)
    return result


LINK = LiveLink()
