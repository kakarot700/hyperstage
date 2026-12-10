import math
import random

import pytest

from hyperstage_core import meshgen
from hyperstage_core.coords import BASES, BLENDER, UNITY, UNREAL
from hyperstage_core.hsmath import normalize, quat_from_axis_angle, quat_from_euler_deg, rotate


def rand_quat(rng):
    return quat_from_euler_deg([rng.uniform(-180, 180), rng.uniform(-90, 90), rng.uniform(-180, 180)])


@pytest.mark.parametrize("basis", list(BASES.values()), ids=lambda b: b.name)
def test_rotation_conversion_commutes_with_points(basis):
    rng = random.Random(7)
    for _ in range(200):
        q = rand_quat(rng)
        v = [rng.uniform(-5, 5) for _ in range(3)]
        lhs = basis.point(rotate(q, v))
        rhs = rotate(basis.quat(q), basis.point(v))
        assert lhs == pytest.approx(rhs, abs=1e-9)
        assert basis.quat_back(basis.quat(q)) == pytest.approx(q, abs=1e-12)
        assert basis.point_back(basis.point(v)) == pytest.approx(v, abs=1e-12)


@pytest.mark.parametrize("basis", list(BASES.values()), ids=lambda b: b.name)
def test_rotation_axis_keeps_positive_angles(basis):
    rng = random.Random(3)
    for _ in range(50):
        axis = normalize([rng.uniform(-1, 1) for _ in range(3)])
        angle = rng.uniform(-3, 3)
        converted = basis.quat(quat_from_axis_angle(axis, angle))
        direct = quat_from_axis_angle(basis.rotation_axis(axis), angle)
        assert abs(sum(a * b for a, b in zip(converted, direct))) == pytest.approx(1.0, abs=1e-9)


def test_handedness():
    assert BLENDER.det == 1 and UNITY.det == -1 and UNREAL.det == -1
    assert BLENDER.point([0, 1, 0]) == [0, 0, 1]  # HyperStage up is Blender +Z
    assert UNREAL.point([1, 2, 3]) == [100, 300, 200]
    assert UNITY.point([1, 2, 3]) == [1, 2, -3]
    assert UNREAL.size([1, 2, 3]) == [100, 300, 200]


@pytest.mark.parametrize(
    "mesh,volume,rel",
    [
        (meshgen.box([1, 2, 3]), 6.0, 1e-12),
        (meshgen.sphere(1.0, 64), 4 / 3 * math.pi, 0.01),
        (meshgen.cylinder(1.0, 1.0, 2.0, 64), 2 * math.pi, 0.01),
        (meshgen.cylinder(0.5, 1.0, 2.0, 64), math.pi * 2 / 3 * (1 + 0.5 + 0.25), 0.01),
        (meshgen.capsule(0.5, 2.0, 64), math.pi * 0.25 * 1.0 + 4 / 3 * math.pi * 0.125, 0.01),
        (meshgen.torus(1.0, 0.2, 64), 2 * math.pi ** 2 * 0.04, 0.02),
    ],
)
def test_meshes_are_closed_outward_and_sized(mesh, volume, rel):
    assert mesh.signed_volume() == pytest.approx(volume, rel=rel)
    # Weld by position (flat-shaded boxes duplicate corner vertices per face).
    key = [tuple(round(c, 9) for c in p) for p in mesh.positions]
    edges = {}
    for a, b, c in mesh.triangles:
        for e in ((key[a], key[b]), (key[b], key[c]), (key[c], key[a])):
            edges[e] = edges.get(e, 0) + 1
    for (a, b), n in edges.items():
        assert n == 1 and edges.get((b, a)) == 1, "every directed edge has exactly one opposite (closed 2-manifold)"


def test_terrain_mesh_closed_and_matches_heightfield():
    spec = {"kind": "terrain", "size": [20, 3, 20], "seed": 1234, "roughness": 0.55, "resolution": 16}
    mesh = meshgen.terrain(spec)
    mn, mx = mesh.bounds()
    assert mn == pytest.approx([-10, -1.5, -10])
    assert mx[1] <= 1.5 + 1e-9
    assert mesh.signed_volume() > 0
    edges = {}
    for a, b, c in mesh.triangles:
        for e in ((a, b), (b, c), (c, a)):
            edges[e] = edges.get(e, 0) + 1
    assert all(edges.get((b, a)) == 1 for (a, b) in edges)
