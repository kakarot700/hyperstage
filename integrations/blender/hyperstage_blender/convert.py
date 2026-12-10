"""bpy-facing conversions between Blender transforms and HyperStage space (mathutils only)."""
from __future__ import annotations

import math
from typing import Sequence, Tuple

from mathutils import Matrix, Quaternion, Vector

from .hyperstage_core.coords import BLENDER
from .hyperstage_core.hsmath import quat_inverse, quat_mul

#: +90 degrees about X: Blender's camera / light frame expressed in HyperStage axes (Yup -> Zup).
_YUP_TO_ZUP = [math.sin(math.pi / 4), 0.0, 0.0, math.cos(math.pi / 4)]


def bq(q: Sequence[float]) -> Quaternion:
    """HyperStage [x, y, z, w] -> mathutils Quaternion (w, x, y, z)."""
    return Quaternion((q[3], q[0], q[1], q[2]))


def hq(q: Quaternion) -> list:
    return [q.x, q.y, q.z, q.w]


def location(t: Sequence[float]) -> Vector:
    return Vector(BLENDER.point(t))


def body_rotation(r: Sequence[float]) -> Quaternion:
    """Rotation of a mesh / empty whose local data is expressed in Blender axes (conjugation)."""
    return bq(BLENDER.quat(r))


def view_rotation(r: Sequence[float]) -> Quaternion:
    """Rotation of a camera / spot light: their local -Z / +Y view frame is kept (glTF convention)."""
    return bq(quat_mul(_YUP_TO_ZUP, r))


def matrix_for(t: Sequence[float], r: Sequence[float], view: bool = False) -> Matrix:
    rot = view_rotation(r) if view else body_rotation(r)
    return Matrix.Translation(location(t)) @ rot.to_matrix().to_4x4()


def hs_pose(matrix_world: Matrix, view: bool = False) -> Tuple[list, list, list]:
    """(world_t, world_r, local scale in HyperStage axes) of a Blender world matrix."""
    loc, rot, scale = matrix_world.decompose()
    t = BLENDER.point_back([loc.x, loc.y, loc.z])
    if view:
        r = quat_mul(quat_inverse(_YUP_TO_ZUP), hq(rot))
    else:
        r = BLENDER.quat_back(hq(rot))
    s = BLENDER.size_back([scale.x, scale.y, scale.z])
    return t, r, s


def vertices(points: Sequence[Sequence[float]]) -> list:
    return [tuple(BLENDER.direction(p)) for p in points]
