"""Render meshes for HyperStage shapes in the shape's local frame (HyperStage axes, metres).

Each builder returns a Mesh of positions and counter-clockwise (outward-facing) triangles. Round
shapes are tessellated with `segments` around their axis (local +Y). Hosts convert axes afterwards.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Dict, List, Sequence, Tuple

from .hsmath import Vec3, rotate
from .resolve import SceneError, gltf_size, shape_quaternion
from .terrain import heightfield

DEFAULT_SEGMENTS = 32


@dataclass
class Mesh:
    positions: List[Vec3] = field(default_factory=list)
    triangles: List[Tuple[int, int, int]] = field(default_factory=list)
    smooth: bool = False

    def add_vertex(self, p: Sequence[float]) -> int:
        self.positions.append([float(p[0]), float(p[1]), float(p[2])])
        return len(self.positions) - 1

    def extend(self, other: "Mesh") -> None:
        base = len(self.positions)
        self.positions.extend([list(p) for p in other.positions])
        self.triangles.extend([(a + base, b + base, c + base) for a, b, c in other.triangles])
        self.smooth = self.smooth or other.smooth

    def transformed(self, q: Sequence[float], t: Sequence[float]) -> "Mesh":
        out = Mesh(smooth=self.smooth)
        for p in self.positions:
            r = rotate(q, p)
            out.positions.append([r[0] + t[0], r[1] + t[1], r[2] + t[2]])
        out.triangles = list(self.triangles)
        return out

    def signed_volume(self) -> float:
        v = 0.0
        for a, b, c in self.triangles:
            p, q, r = self.positions[a], self.positions[b], self.positions[c]
            v += (p[0] * (q[1] * r[2] - q[2] * r[1]) - p[1] * (q[0] * r[2] - q[2] * r[0]) + p[2] * (q[0] * r[1] - q[1] * r[0])) / 6.0
        return v

    def bounds(self) -> Tuple[Vec3, Vec3]:
        mn = [min(p[i] for p in self.positions) for i in range(3)]
        mx = [max(p[i] for p in self.positions) for i in range(3)]
        return mn, mx


def box(size: Sequence[float]) -> Mesh:
    hx, hy, hz = size[0] / 2, size[1] / 2, size[2] / 2
    m = Mesh()
    # (normal axis, sign) faces, each a quad wound counter-clockwise seen from outside.
    faces = [
        ([hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz], [hx, -hy, hz]),
        ([-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz], [-hx, -hy, -hz]),
        ([-hx, hy, -hz], [-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz]),
        ([-hx, -hy, hz], [-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz]),
        ([-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]),
        ([hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]),
    ]
    for quad in faces:
        i = [m.add_vertex(p) for p in quad]
        m.triangles.append((i[0], i[1], i[2]))
        m.triangles.append((i[0], i[2], i[3]))
    return m


def _lathe(profile: List[Tuple[float, float]], segments: int) -> Mesh:
    """Revolves (radius, y) profile points (bottom to top) around +Y; zero radius = pole."""
    m = Mesh(smooth=True)
    rings: List[List[int]] = []
    for r, y in profile:
        if r <= 1e-12:
            rings.append([m.add_vertex([0.0, y, 0.0])])
            continue
        ring = []
        for s in range(segments):
            a = 2 * math.pi * s / segments
            ring.append(m.add_vertex([r * math.sin(a), y, r * math.cos(a)]))
        rings.append(ring)
    for k in range(len(rings) - 1):
        lo, hi = rings[k], rings[k + 1]
        for s in range(segments):
            s1 = (s + 1) % segments
            if len(lo) == 1 and len(hi) == 1:
                continue
            if len(lo) == 1:
                m.triangles.append((lo[0], hi[s1], hi[s]))
            elif len(hi) == 1:
                m.triangles.append((lo[s], lo[s1], hi[0]))
            else:
                m.triangles.append((lo[s], hi[s1], hi[s]))
                m.triangles.append((lo[s], lo[s1], hi[s1]))
    return m


def sphere(radius: float, segments: int = DEFAULT_SEGMENTS) -> Mesh:
    stacks = max(4, segments // 2)
    profile = [(radius * math.sin(math.pi * i / stacks), -radius * math.cos(math.pi * i / stacks)) for i in range(stacks + 1)]
    profile[0] = (0.0, -radius)
    profile[-1] = (0.0, radius)
    return _lathe(profile, segments)


def cylinder(radius_top: float, radius_bottom: float, height: float, segments: int = DEFAULT_SEGMENTS) -> Mesh:
    h = height / 2
    return _lathe([(0.0, -h), (radius_bottom, -h), (radius_top, h), (0.0, h)], segments)


def capsule(radius: float, height: float, segments: int = DEFAULT_SEGMENTS) -> Mesh:
    half_body = max(0.0, height / 2 - radius)
    cap_steps = max(2, segments // 4)
    profile: List[Tuple[float, float]] = []
    for i in range(cap_steps + 1):
        a = math.pi / 2 * i / cap_steps
        profile.append((radius * math.sin(a), -half_body - radius * math.cos(a)))
    for i in range(cap_steps + 1):
        a = math.pi / 2 * i / cap_steps
        profile.append((radius * math.cos(a), half_body + radius * math.sin(a)))
    profile[0] = (0.0, -half_body - radius)
    profile[-1] = (0.0, half_body + radius)
    return _lathe(profile, segments)


def torus(radius: float, tube: float, segments: int = DEFAULT_SEGMENTS) -> Mesh:
    tubular = max(8, segments // 2)
    m = Mesh(smooth=True)
    grid: List[List[int]] = []
    for i in range(segments):
        u = 2 * math.pi * i / segments
        row = []
        for j in range(tubular):
            v = 2 * math.pi * j / tubular
            r = radius + tube * math.cos(v)
            row.append(m.add_vertex([r * math.sin(u), tube * math.sin(v), r * math.cos(u)]))
        grid.append(row)
    for i in range(segments):
        i1 = (i + 1) % segments
        for j in range(tubular):
            j1 = (j + 1) % tubular
            a, b, c, d = grid[i][j], grid[i1][j], grid[i1][j1], grid[i][j1]
            m.triangles.append((a, b, c))
            m.triangles.append((a, c, d))
    return m


def terrain(spec: Dict[str, Any]) -> Mesh:
    """Closed heightfield solid: the surface grid (cells split along the (1,0)-(0,1) diagonal like
    core), four skirts and a floor at -maxHeight/2."""
    f = heightfield(spec)
    r = f.resolution
    n = r + 1
    m = Mesh()
    floor = -f.max_height / 2

    def xz(ix: int, iz: int) -> Tuple[float, float]:
        return (-f.width / 2 + f.width * ix / r, -f.depth / 2 + f.depth * iz / r)

    top = []
    for iz in range(n):
        for ix in range(n):
            x, z = xz(ix, iz)
            top.append(m.add_vertex([x, f.at(ix, iz), z]))
    for iz in range(r):
        for ix in range(r):
            v00, v10 = top[iz * n + ix], top[iz * n + ix + 1]
            v01, v11 = top[(iz + 1) * n + ix], top[(iz + 1) * n + ix + 1]
            m.triangles.append((v00, v01, v10))
            m.triangles.append((v11, v10, v01))
    # Skirts along the four borders down to the floor, then the floor.
    border = [(ix, 0) for ix in range(r)] + [(r, iz) for iz in range(r)] + [(ix, r) for ix in range(r, 0, -1)] + [(0, iz) for iz in range(r, 0, -1)]
    bottom_ring = []
    for ix, iz in border:
        x, z = xz(ix, iz)
        bottom_ring.append(m.add_vertex([x, floor, z]))
    count = len(border)
    for k in range(count):
        k1 = (k + 1) % count
        t0 = top[border[k][1] * n + border[k][0]]
        t1 = top[border[k1][1] * n + border[k1][0]]
        b0, b1 = bottom_ring[k], bottom_ring[k1]
        m.triangles.append((t0, t1, b1))
        m.triangles.append((t0, b1, b0))
    center = m.add_vertex([0.0, floor, 0.0])
    for k in range(count):
        m.triangles.append((center, bottom_ring[k], bottom_ring[(k + 1) % count]))
    return m


def shape_mesh(spec: Dict[str, Any], segments: int = DEFAULT_SEGMENTS) -> Mesh:
    """Mesh of a non-CSG shape (ramps are boxes: their tilt lives in the node orientation)."""
    kind = spec["kind"]
    if kind in ("box", "ramp"):
        return box(spec["size"])
    if kind == "sphere":
        return sphere(spec["radius"], segments)
    if kind == "cylinder":
        return cylinder(spec["radiusTop"], spec["radiusBottom"], spec["height"], segments)
    if kind == "capsule":
        return capsule(spec["radius"], spec["height"], segments)
    if kind == "torus":
        return torus(spec["radius"], spec["tube"], segments)
    if kind == "gltf":
        return box(gltf_size(spec))
    if kind == "terrain":
        return terrain(spec)
    raise SceneError(f'shape_mesh: "{kind}" has no direct mesh (CSG needs a boolean backend)')


def operand_mesh(spec: Dict[str, Any], segments: int = DEFAULT_SEGMENTS) -> Mesh:
    """A CSG operand placed in its parent CSG frame (position, rotation and ramp tilt applied)."""
    return shape_mesh(spec, segments).transformed(shape_quaternion(spec), spec.get("position") or [0.0, 0.0, 0.0])
