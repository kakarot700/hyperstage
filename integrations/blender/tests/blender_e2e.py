"""End-to-end test of the HyperStage add-on inside real Blender (headless):

    blender -b --factory-startup --python integrations/blender/tests/blender_e2e.py -- [--out report.json]

Imports every fixture scene through the registered operators, checks every object's world pose
against the import plan, round-trips the export, edits and re-exports, steps the rigid body
simulation, imports the GLB route, and drives the live link + "Lint in HyperStage" against the real
bridge (`pnpm exec tsx integrations/tools/run-bridge.ts`). Exits non-zero on any failure."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import traceback
from pathlib import Path

import faulthandler

import bpy

faulthandler.enable()

HERE = Path(__file__).resolve().parent
INTEGRATIONS = HERE.parent.parent
REPO = INTEGRATIONS.parent
TESTDATA = INTEGRATIONS / "testdata"
sys.path.insert(0, str(INTEGRATIONS / "blender"))

import hyperstage_blender  # noqa: E402
from hyperstage_blender import convert, exporter, importer, live_link  # noqa: E402
from hyperstage_blender.hyperstage_core.bridge import BridgeClient  # noqa: E402
from hyperstage_blender.hyperstage_core.plan import build_plan  # noqa: E402

argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
OUT = Path(argv[argv.index("--out") + 1]) if "--out" in argv else None
results = []


def check(name, fn):
    t0 = time.time()
    try:
        detail = fn()
        results.append({"test": name, "ok": True, "seconds": round(time.time() - t0, 2), "detail": detail})
        print(f"PASS {name} {detail if detail else ''}")
    except Exception as exc:  # noqa: BLE001 - report every failure and keep going
        results.append({"test": name, "ok": False, "seconds": round(time.time() - t0, 2), "error": f"{type(exc).__name__}: {exc}", "trace": traceback.format_exc()})
        print(f"FAIL {name}: {exc}\n{traceback.format_exc()}")


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def scene_path(name):
    return str(TESTDATA / "scenes" / f"{name}.hyperstage.json")


def load(name):
    return json.loads(Path(scene_path(name)).read_text())


def assert_poses(collection, plan, tol=1e-4):
    objects = importer.objects_by_hs_id(collection)
    worst = 0.0
    for pn in plan.nodes:
        if pn.role not in ("node", "instanceChild", "entity"):
            continue
        obj = objects.get(pn.id)
        assert obj is not None, f"missing object {pn.id}"
        t, r, _ = convert.hs_pose(obj.matrix_world, pn.kind == "camera")
        dt = max(abs(t[i] - pn.world_t[i]) for i in range(3))
        dq = 1 - abs(sum(a * b for a, b in zip(r, pn.world_r)))
        worst = max(worst, dt)
        assert dt < tol, f"{pn.id} position {t} != {pn.world_t}"
        assert dq < 1e-6, f"{pn.id} rotation {r} != {pn.world_r}"
    return worst


hyperstage_blender.register()
SCENES = sorted(p.name.split(".")[0] for p in (TESTDATA / "scenes").glob("*.hyperstage.json"))


def import_and_roundtrip(name):
    def run():
        reset()
        assert bpy.ops.hyperstage.import_json(filepath=scene_path(name)) == {"FINISHED"}
        collection = next(c for c in bpy.data.collections if "hs_scene" in c)
        plan = build_plan(load(name))
        worst = assert_poses(collection, plan)
        geometry = sum(1 for n in plan.nodes if n.is_geometry)
        bodies = sum(1 for o in collection.all_objects if o.rigid_body is not None)
        assert bodies == geometry, f"{bodies} rigid bodies for {geometry} geometry nodes"
        joints = sum(1 for n in plan.nodes if n.role == "joint")
        motors = sum(1 for j in load(name).get("joints", []) if "motorVelocity" in j and j["type"] in ("revolute", "prismatic"))
        constraints = sum(1 for o in collection.all_objects if o.rigid_body_constraint is not None)
        assert constraints == joints + motors, f"{constraints} constraints for {joints} joints + {motors} motors"
        out = Path(tempfile.mkdtemp()) / f"{name}.hyperstage.json"
        assert bpy.ops.hyperstage.export_json(filepath=str(out)) == {"FINISHED"}
        assert json.loads(out.read_text()) == load(name), "unchanged export must equal the source scene"
        empty_meshes = [o.name for o in collection.all_objects if o.type == "MESH" and len(o.data.polygons) == 0]
        assert not empty_meshes, f"empty meshes: {empty_meshes}"
        return f"objects={len(collection.all_objects)} bodies={bodies} constraints={constraints} max|dt|={worst:.2e}"

    return run


for scene_name in SCENES:
    check(f"import+export roundtrip {scene_name}", import_and_roundtrip(scene_name))


def edit_and_export():
    reset()
    bpy.ops.hyperstage.import_json(filepath=scene_path("coverage"))
    collection = next(c for c in bpy.data.collections if "hs_scene" in c)
    objs = importer.objects_by_hs_id(collection)
    objs["crate"].location.x += 2.0  # Blender X == HyperStage X
    objs["pill"].rigid_body.mass = 7.5
    objs["box" if "box" in objs else "plate"].active_material.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.25
    objs["coin-1"].location.z += 1.0  # Blender Z == HyperStage Y
    added = bpy.data.objects.new("New Crate", bpy.data.meshes.new("nc"))
    added.data.from_pydata([(-0.5, -0.5, -0.5), (0.5, -0.5, -0.5), (0.5, 0.5, -0.5), (-0.5, 0.5, -0.5), (-0.5, -0.5, 0.5), (0.5, -0.5, 0.5), (0.5, 0.5, 0.5), (-0.5, 0.5, 0.5)], [], [(0, 1, 2, 3), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)])
    added.location = (3.0, 4.0, 2.0)
    collection.objects.link(added)
    bpy.data.objects.remove(objs["bob"], do_unlink=True)
    bpy.context.view_layer.update()
    scene, warnings = exporter.export_collection(collection)
    by = {n["id"]: n for n in scene["nodes"]}
    src = {n["id"]: n for n in load("coverage")["nodes"]}
    plan = build_plan(load("coverage"))
    crate_t = plan.nodes[plan.by_id()["crate"]].world_t
    assert "snapTo" not in by["crate"] and abs(by["crate"]["position"][0] - (crate_t[0] + 2.0)) < 1e-4
    assert by["pill"]["physics"]["mass"] == 7.5 and by["pill"]["physics"]["allowTip"] is True
    assert by["plate"]["material"] != src["plate"]["material"]
    assert "bob" not in by and all(j["id"] != "pendulum" for j in scene["joints"])
    new = by["New-Crate"]
    assert new["kind"] == "box" and new["size"] == [1.0, 1.0, 1.0] and new["position"] == [3.0, 2.0, -4.0], new
    coin = next(e for e in scene["entities"] if e["id"] == "coin-1")
    assert abs(coin["position"][1] - 1.6) < 1e-4
    return f"warnings={warnings}"


check("edit + export (move/mass/material/add/delete)", edit_and_export)


def simulate():
    reset()
    bpy.ops.hyperstage.import_json(filepath=scene_path("rube-goldberg-cascade"))
    collection = next(c for c in bpy.data.collections if "hs_scene" in c)
    scene = bpy.context.scene
    scene.frame_start = 1
    scene.frame_end = 120
    scene.rigidbody_world.point_cache.frame_end = 120
    dynamic = [o for o in collection.all_objects if o.rigid_body is not None and o.rigid_body.type == "ACTIVE"]
    static = [o for o in collection.all_objects if o.rigid_body is not None and o.rigid_body.type == "PASSIVE"]
    start = {o.name: o.matrix_world.translation.copy() for o in dynamic + static}
    for f in range(1, 121):
        scene.frame_set(f)
    moved = {o.name: (o.matrix_world.translation - start[o.name]).length for o in dynamic}
    still = {o.name: (o.matrix_world.translation - start[o.name]).length for o in static}
    assert dynamic and max(moved.values()) > 0.5, f"dynamic bodies did not move: {moved}"
    assert max(still.values()) < 1e-6, f"static bodies moved: {still}"
    return "moved " + ", ".join(f"{k}={v:.2f}m" for k, v in moved.items())


check("rigid body simulation (rube-goldberg-cascade, 120 frames)", simulate)


def hinge_sim():
    reset()
    bpy.ops.hyperstage.import_json(filepath=scene_path("coverage"))
    collection = next(c for c in bpy.data.collections if "hs_scene" in c)
    scene = bpy.context.scene
    scene.rigidbody_world.point_cache.frame_end = 90
    door = importer.objects_by_hs_id(collection)["door-panel"]
    door.rigid_body.kinematic = False  # let the motorised hinge drive it
    door.rigid_body.mass = 5.0
    q0 = door.matrix_world.to_quaternion()
    p0 = door.matrix_world.translation.copy()
    for f in range(1, 91):
        scene.frame_set(f)
    angle = q0.rotation_difference(door.matrix_world.to_quaternion()).angle
    axis = q0.rotation_difference(door.matrix_world.to_quaternion()).axis
    hinge = importer.objects_by_hs_id(collection)["door-hinge"].matrix_world.translation
    assert angle > 0.2, f"door did not swing ({angle} rad)"
    assert abs(abs(axis.z) - 1) < 0.05, f"door swung about {axis}, expected Blender Z (HyperStage Y)"
    dist0 = (p0 - hinge).length
    dist1 = (door.matrix_world.translation - hinge).length
    assert abs(dist0 - dist1) < 0.05, "door left its hinge"
    return f"swung {angle:.2f} rad about {tuple(round(a, 3) for a in axis)}"


check("revolute joint + motor drives the door about HyperStage +Y", hinge_sim)


def glb_route():
    reset()
    assert bpy.ops.hyperstage.import_glb(filepath=str(TESTDATA / "glb" / "coverage.glb")) == {"FINISHED"}
    collection = next(c for c in bpy.data.collections if "hs_scene" in c)
    plan = build_plan(load("coverage"))
    worst = assert_poses(collection, plan, tol=1e-3)
    geometry = sum(1 for n in plan.nodes if n.is_geometry)
    bodies = sum(1 for o in collection.all_objects if o.rigid_body is not None)
    constraints = sum(1 for o in collection.all_objects if o.rigid_body_constraint is not None)
    assert bodies == geometry, (bodies, geometry)
    lights = sum(1 for o in collection.all_objects if o.type == "LIGHT")
    scene, warnings = exporter.export_collection(collection)
    assert scene == load("coverage"), "GLB-imported collection must export back to the authored scene"
    return f"bodies={bodies} constraints={constraints} lights={lights} max|dt|={worst:.2e}"


check("GLB route (Blender glTF importer + HS extras/physics)", glb_route)


class BridgeProc:
    def __init__(self, scene_file):
        self.proc = subprocess.Popen([shutil.which("pnpm"), "exec", "tsx", str(INTEGRATIONS / "tools" / "run-bridge.ts"), scene_file, "0", "90"], cwd=str(REPO), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        line = self.proc.stdout.readline().strip()
        assert line.startswith("READY "), line
        self.url = line.split(" ", 1)[1]

    def stop(self):
        self.proc.terminate()
        self.proc.wait(10)


def pump(link, seconds, until=None):
    end = time.time() + seconds
    while time.time() < end:
        link._tick()
        if until is not None and until():
            return True
        time.sleep(0.02)
    return until() if until is not None else True


def live():
    reset()
    bridge = BridgeProc(scene_path("coverage"))
    link = live_link.LINK
    try:
        link.connect(bridge.url)
        collection = link.collection()
        assert collection is not None
        assert_poses(collection, build_plan(load("coverage")))
        observer = BridgeClient(bridge.url, client_name="observer", kind="test")
        observer.connect(snapshot="none")
        obj = importer.objects_by_hs_id(collection)["pill"]
        obj.location.x += 1.25
        bpy.context.view_layer.update()
        link.dirty.add("pill")
        sent = link.flush()
        assert sent == 1, sent
        patched = observer.wait_for("patched", timeout=10)
        assert patched["ops"][0]["id"] == "pill" and abs(patched["ops"][0]["position"][0] - 4.25) < 1e-4, patched
        # Inbound patch from another client moves the Blender object.
        rid = observer.patch([{"op": "set_transform", "id": "crate", "position": [5.0, 1.0, 5.0]}])
        observer.wait_for("patched", rid)
        crate = importer.objects_by_hs_id(collection)["crate"]
        ok = pump(link, 5, lambda: (crate.matrix_world.translation - convert.location([5.0, 1.0, 5.0])).length < 1e-4)
        assert ok, f"crate at {crate.matrix_world.translation}"
        # Inbound structural change rebuilds the collection.
        rid = observer.patch([{"op": "add_node", "node": {"kind": "sphere", "id": "remote-ball", "radius": 0.5, "position": [0, 6, 0], "physics": {"body": "dynamic", "mass": 1}}}])
        observer.wait_for("patched", rid)
        assert pump(link, 5, lambda: "remote-ball" in importer.objects_by_hs_id(link.collection()))
        # Lint in HyperStage over the live connection.
        assert bpy.ops.hyperstage.lint() == {"FINISHED"}
        lint = link.last_lint
        assert lint is not None and isinstance(lint["valid"], bool)
        text = bpy.data.texts["HyperStage Lint"].as_string()
        # Play streams frames into Blender.
        link.client.play(fps=30)
        frames = []
        link_handle = link.handle

        def spy(msg):
            if msg["type"] == "frame":
                frames.append(msg["tick"])
            link_handle(msg)

        link.handle = spy
        pump(link, 20, lambda: len(frames) >= 3)
        link.handle = link_handle
        assert len(frames) >= 3, frames
        observer.close()
        return f"patch out/in ok, rebuild ok, lint valid={lint['valid']} diagnostics={len(lint['diagnostics'])} ({text.splitlines()[0]}), frames={len(frames)}"
    finally:
        link.disconnect()
        bridge.stop()


check("live link + Lint in HyperStage against the real bridge", live)


def lint_offline():
    reset()
    bridge = BridgeProc(scene_path("broken-tower"))
    try:
        bpy.context.preferences.addons
        bpy.ops.hyperstage.import_json(filepath=scene_path("coverage"))
        collection = next(c for c in bpy.data.collections if "hs_scene" in c)
        objs = importer.objects_by_hs_id(collection)
        objs["crate"].location = objs["ground"].location  # bury the crate in the ground slab
        bpy.context.view_layer.update()
        result = live_link.lint_collection(bridge.url, collection)
        flagged = [o["hs_id"] for o in collection.all_objects if "hs_lint" in o]
        assert result["diagnostics"], "an overlapping crate must produce diagnostics"
        assert "crate" in flagged, flagged
        return f"valid={result['valid']} diagnostics={len(result['diagnostics'])} flagged={flagged[:6]}"
    finally:
        bridge.stop()


check("Lint in HyperStage (one-shot connection) flags the buried crate", lint_offline)

hyperstage_blender.unregister()
passed = sum(1 for r in results if r["ok"])
summary = {"blender": bpy.app.version_string, "python": sys.version.split()[0], "passed": passed, "failed": len(results) - passed, "results": results}
if OUT is not None:
    OUT.write_text(json.dumps(summary, indent=2))
print(f"BLENDER E2E: {passed}/{len(results)} passed on Blender {bpy.app.version_string}")
sys.exit(0 if passed == len(results) else 1)
