import copy

import pytest
from conftest import SCENES, TESTDATA, load_scene

from hyperstage_core import build_plan
from hyperstage_core.glb import load_gltf, parse_glb, physics_infos, scene_from_gltf
from hyperstage_core.hsmath import quat_from_euler_deg, quat_mul
from hyperstage_core.materials import resolve_material
from hyperstage_core.patch import PatchError, apply_patch
from hyperstage_core.schema import SceneValidationError, validate_scene
from hyperstage_core.sync import HostState, NewObject, diff_ops, export_scene


def states_of(plan):
    return {n.id: HostState(list(n.world_t), list(n.world_r), copy.deepcopy(n.body), copy.deepcopy(n.material)) for n in plan.nodes if n.role in ("node", "entity", "instanceChild")}


@pytest.mark.parametrize("name", SCENES)
def test_unchanged_host_state_round_trips_losslessly(name):
    scene = load_scene(name)
    plan = build_plan(scene)
    out, warnings = export_scene(plan, states_of(plan))
    assert out == scene
    assert warnings == []
    assert diff_ops(plan, states_of(plan)).ops == []


def test_moving_a_snapped_node_bakes_position_and_drops_snap():
    scene = load_scene("coverage")
    plan = build_plan(scene)
    states = states_of(plan)
    crate = states["crate"]
    crate.world_t = [crate.world_t[0] + 1.5, crate.world_t[1], crate.world_t[2]]
    out, _ = export_scene(plan, states)
    node = next(n for n in out["nodes"] if n["id"] == "crate")
    assert "snapTo" not in node
    assert node["position"] == pytest.approx(crate.world_t)
    # The ball still snaps to the crate and follows it.
    replanned = build_plan(out)
    ball = replanned.nodes[replanned.by_id()["ball"]]
    assert ball.world_t[0] == pytest.approx(crate.world_t[0])


def test_ramp_rotation_excludes_slope_tilt():
    scene = load_scene("coverage")
    plan = build_plan(scene)
    states = states_of(plan)
    ramp = states["ramp"]
    ramp.world_r = quat_mul(quat_from_euler_deg([0, 90, 0]), quat_from_euler_deg([0, 0, 18]))
    out, _ = export_scene(plan, states)
    node = next(n for n in out["nodes"] if n["id"] == "ramp")
    assert node["rotationDeg"] == pytest.approx([0, 90, 0], abs=1e-6)
    assert node["angleDeg"] == 18


def test_physics_material_instance_entity_and_removal_edits():
    scene = load_scene("coverage")
    plan = build_plan(scene)
    states = states_of(plan)
    states["pill"].physics = {"body": "dynamic", "mass": 9.0}
    states["plate"].material = resolve_material({"color": "#112233", "roughness": 0.5})
    states["tower-a"].world_t = [20.0, 0.0, -12.0]
    states["coin-1"].world_t = [3.0, 0.6, 2.0]
    states["tower-b.top"].material = resolve_material("warm-oak")
    new = NewObject({"kind": "box", "id": "added", "size": [1, 1, 1], "position": [0, 5, 0]})
    out, warnings = export_scene(plan, states, removed=["slider"], new_objects=[new])
    by = {n["id"]: n for n in out["nodes"]}
    assert by["pill"]["physics"] == {"body": "dynamic", "mass": 9.0, "allowTip": True}
    assert by["plate"]["material"] == {"color": "#112233", "roughness": 0.5}
    assert by["tower-a"]["position"] == [20.0, 0.0, -12.0]
    assert by["tower-b"]["overrides"]["top"]["material"] == "warm-oak"
    assert "added" in by and "slider" not in by
    assert all(j["id"] != "slide" for j in out["joints"])
    assert next(e for e in out["entities"] if e["id"] == "coin-1")["position"] == [3.0, 0.6, 2.0]
    assert any("slide" in w for w in warnings)
    validate_scene(out)


def test_apply_patch_errors_match_reference_rules():
    scene = load_scene("coverage")
    with pytest.raises(PatchError):
        apply_patch(scene, [{"op": "set_transform", "id": "sun", "rotationDeg": [0, 1, 0]}])
    with pytest.raises(PatchError):
        apply_patch(scene, [{"op": "remove_node", "id": "ground"}])  # crate snaps to it
    with pytest.raises(PatchError):
        apply_patch(scene, [{"op": "set_transform", "id": "vault-door", "position": [0, 0, 0]}])
    with pytest.raises(SceneValidationError):
        apply_patch(scene, [{"op": "set_physics", "id": "crate", "physics": {"body": "wobbly"}}])


@pytest.mark.parametrize("name", SCENES)
def test_glb_extras_recover_authored_scene(name):
    data = (TESTDATA / "glb" / f"{name}.glb").read_bytes()
    doc, binary = parse_glb(data)
    assert len(binary) > 0
    assert scene_from_gltf(doc) == load_scene(name)
    infos = physics_infos(doc)
    plan = build_plan(load_scene(name))
    geometry = [n for n in plan.nodes if n.collider is not None]
    assert sum(1 for i in infos if i.collider_shape is not None or i.collider_mesh_node is not None) == len(geometry)
    assert sum(1 for i in infos if i.joint is not None) == sum(1 for n in plan.nodes if n.role == "joint")
    assert load_gltf(str(TESTDATA / "glb" / f"{name}.glb")) == doc


def test_schema_reports_paths():
    bad = {"name": "x", "gravity": [0, -9.8], "skyColor": "blue", "nodes": [{"kind": "box", "id": "a b", "size": [1, -1, 1]}, {"kind": "sphere", "id": "s", "radius": 1, "snapTo": {"target": "nope", "face": "top"}}]}
    with pytest.raises(SceneValidationError) as err:
        validate_scene(bad)
    text = str(err.value.issues)
    for fragment in ("gravity", "skyColor", "nodes.0.id", "nodes.0.size", "nodes.1.snapTo.target"):
        assert fragment in text
