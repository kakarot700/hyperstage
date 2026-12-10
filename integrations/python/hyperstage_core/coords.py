"""Axis conversions between HyperStage space (right-handed, +Y up, metres) and host engines.

A Basis is a signed permutation matrix M plus a unit scale: engine_vector = scale * M * hs_vector.
Rotations follow R_engine = M R_hs M^-1. For a proper M (det +1) the quaternion's vector part maps
like a vector; for a reflection (det -1, i.e. a left-handed engine) it maps like a pseudovector,
gaining a minus sign. `rotation_axis` gives the engine axis about which a positive HyperStage angle
stays positive (used for joint limits and motor velocities)."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Sequence, Tuple

from .hsmath import Quat, Vec3, quat_normalize

Matrix = Tuple[Tuple[int, int, int], Tuple[int, int, int], Tuple[int, int, int]]


@dataclass(frozen=True)
class Basis:
    name: str
    m: Matrix
    scale: float

    @property
    def det(self) -> int:
        m = self.m
        return (
            m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
            - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
            + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
        )

    def _apply(self, v: Sequence[float]) -> Vec3:
        m = self.m
        return [m[r][0] * v[0] + m[r][1] * v[1] + m[r][2] * v[2] for r in range(3)]

    def _apply_t(self, v: Sequence[float]) -> Vec3:
        m = self.m
        return [m[0][c] * v[0] + m[1][c] * v[1] + m[2][c] * v[2] for c in range(3)]

    def point(self, v: Sequence[float]) -> Vec3:
        """HyperStage position/offset -> engine units and axes."""
        return [x * self.scale for x in self._apply(v)]

    def point_back(self, v: Sequence[float]) -> Vec3:
        return self._apply_t([x / self.scale for x in v])

    def direction(self, v: Sequence[float]) -> Vec3:
        """Unitless direction (no scale)."""
        return self._apply(v)

    def direction_back(self, v: Sequence[float]) -> Vec3:
        return self._apply_t(v)

    def size(self, v: Sequence[float]) -> Vec3:
        """Extents along local axes (always positive), in engine units."""
        return [abs(x) * self.scale for x in self._apply(v)]

    def size_back(self, v: Sequence[float]) -> Vec3:
        return [abs(x) / self.scale for x in self._apply_t(v)]

    def length(self, x: float) -> float:
        return x * self.scale

    def quat(self, q: Sequence[float]) -> Quat:
        v = self._apply(q[:3])
        d = self.det
        return quat_normalize([d * v[0], d * v[1], d * v[2], q[3]])

    def quat_back(self, q: Sequence[float]) -> Quat:
        d = self.det
        v = self._apply_t([d * q[0], d * q[1], d * q[2]])
        return quat_normalize([v[0], v[1], v[2], q[3]])

    def rotation_axis(self, axis: Sequence[float]) -> Vec3:
        d = self.det
        return [d * x for x in self._apply(axis)]


HYPERSTAGE = Basis("hyperstage", ((1, 0, 0), (0, 1, 0), (0, 0, 1)), 1.0)
GODOT = Basis("godot", ((1, 0, 0), (0, 1, 0), (0, 0, 1)), 1.0)
#: Blender: right-handed, +Z up, -Y forward. (x, y, z)_hs -> (x, -z, y).
BLENDER = Basis("blender", ((1, 0, 0), (0, 0, -1), (0, 1, 0)), 1.0)
#: Unity: left-handed, +Y up. (x, y, z)_hs -> (x, y, -z) (the UnityGLTF convention).
UNITY = Basis("unity", ((1, 0, 0), (0, 1, 0), (0, 0, -1)), 1.0)
#: Unreal: left-handed, +Z up, centimetres. (x, y, z)_hs -> 100 * (x, z, y).
UNREAL = Basis("unreal", ((1, 0, 0), (0, 0, 1), (0, 1, 0)), 100.0)

BASES = {b.name: b for b in (HYPERSTAGE, GODOT, BLENDER, UNITY, UNREAL)}
