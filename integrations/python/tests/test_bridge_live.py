"""Live tests against the real @hyperstage/interop BridgeServer (started via tsx), using the
stdlib WebSocket client the Blender add-on and the Unreal Python plugin ship."""
import pytest
from conftest import load_scene

from hyperstage_core.bridge import BridgeClient, BridgeError
from hyperstage_core.glb import b64decode, parse_glb, scene_from_gltf
from hyperstage_core.lint import lint_items, lint_summary
from hyperstage_core.patch import apply_patch


def test_handshake_snapshot_patch_lint_play(bridge_factory):
    bridge = bridge_factory("coverage")
    client = BridgeClient(bridge.url, client_name="pytest", kind="blender")
    welcome = client.connect(snapshot="json")
    assert welcome["protocol"] == "hyperstage-bridge" and welcome["version"] == 1
    assert "patch" in welcome["capabilities"]
    snap = client.wait_for("scene")
    assert snap["format"] == "json"
    assert snap["scene"] == load_scene("coverage")

    ops = [{"op": "set_transform", "id": "pill", "position": [3.5, 3.0, -3.0], "rotationDeg": [0, 0, 45]}, {"op": "set_physics", "id": "plate", "physics": {"body": "static", "friction": 0.9}}]
    rid = client.patch(ops, base_revision=client.revision)
    patched = client.wait_for("patched", rid)
    assert patched["ops"] == ops and patched["origin"]
    rid = client.get_scene("json")
    after = client.wait_for("scene", rid)["scene"]
    local, _ = apply_patch(snap["scene"], ops)
    assert after == local, "local apply_patch must match the bridge's applyPatch"

    rid = client.lint()
    lint = client.wait_for("lint", rid, timeout=60)
    assert isinstance(lint["valid"], bool)
    assert "HyperStage lint" in lint_summary(lint)
    assert all(i.severity in ("error", "warning") for i in lint_items(lint))

    rid = client.play(fps=30)
    started = client.wait_for("play_state", rid, timeout=60)
    assert started["playing"] is True
    frame = client.wait_for("frame", timeout=30)
    assert "pill" in frame["transforms"]
    assert len(frame["transforms"]["pill"]["quaternion"]) == 4
    rid = client.stop()
    stopped = client.wait_for("play_state", rid, timeout=30)
    assert stopped["playing"] is False
    rid = client.ping()
    assert client.wait_for("pong", rid)["serverTime"] > 0
    client.close()


def test_errors_and_broadcast_to_second_client(bridge_factory):
    bridge = bridge_factory("motorized-rover")
    a = BridgeClient(bridge.url, client_name="a", kind="blender")
    b = BridgeClient(bridge.url, client_name="b", kind="unreal")
    a.connect(snapshot="none")
    b.connect(snapshot="glb")
    glb_msg = b.wait_for("scene")
    doc, _ = parse_glb(b64decode(glb_msg["glbBase64"]))
    assert scene_from_gltf(doc) == load_scene("motorized-rover")

    with pytest.raises(BridgeError) as err:
        rid = a.patch([{"op": "remove_node", "id": "does-not-exist"}])
        a.wait_for("patched", rid)
    assert err.value.code == "invalid_patch"

    rid = a.patch([{"op": "set_transform", "id": "chassis", "position": [0, 2, 0]}])
    a.wait_for("patched", rid)
    seen = b.wait_for("patched")
    assert seen["ops"][0]["id"] == "chassis"

    with pytest.raises(BridgeError) as err:
        rid = a.patch([{"op": "set_transform", "id": "chassis", "position": [0, 3, 0]}], base_revision=0)
        a.wait_for("patched", rid)
    assert err.value.code == "stale_revision"

    scene = load_scene("broken-tower")
    rid = a.set_scene(scene)
    replaced = a.wait_for("scene_replaced", rid)
    assert replaced["revision"] > 0
    assert b.wait_for("scene_replaced")["revision"] == replaced["revision"]
    lint = a.request_lint(timeout=60)
    assert lint["revision"] == replaced["revision"]
    a.close()
    b.close()
