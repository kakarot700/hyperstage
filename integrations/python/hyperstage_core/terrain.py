"""Deterministic terrain heightfield, bit-compatible with @hyperstage/core terrain.ts."""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Dict, List

DEFAULT_RESOLUTION = 32
MIN_RESOLUTION = 4
MAX_RESOLUTION = 128
BASE_FRACTION = 0.08
OCTAVES = 5
_M32 = 0xFFFFFFFF


def _imul(a: int, b: int) -> int:
    return ((a & _M32) * (b & _M32)) & _M32


def _hash3(ix: int, iz: int, seed: int) -> float:
    h = _imul(ix, 374761393) ^ _imul(iz, 668265263) ^ _imul(seed, 2246822519)
    h &= _M32
    h = _imul(h ^ (h >> 13), 1274126177)
    h ^= h >> 16
    return (h & _M32) / 4294967295.0


def _smooth(t: float) -> float:
    return t * t * (3 - 2 * t)


def _value_noise(x: float, z: float, seed: int) -> float:
    x0 = math.floor(x)
    z0 = math.floor(z)
    fx = _smooth(x - x0)
    fz = _smooth(z - z0)
    a = _hash3(x0, z0, seed)
    b = _hash3(x0 + 1, z0, seed)
    c = _hash3(x0, z0 + 1, seed)
    d = _hash3(x0 + 1, z0 + 1, seed)
    top = a + (b - a) * fx
    bottom = c + (d - c) * fx
    return top + (bottom - top) * fz


def _fbm(u: float, v: float, seed: int, roughness: float) -> float:
    persistence = 0.25 + 0.5 * min(1.0, max(0.0, roughness))
    amplitude, frequency, total, norm = 1.0, 3.0, 0.0, 0.0
    for octave in range(OCTAVES):
        total += amplitude * _value_noise(u * frequency, v * frequency, seed + octave * 1013)
        norm += amplitude
        amplitude *= persistence
        frequency *= 2
    return total / norm


def resolution_of(spec: Dict[str, Any]) -> int:
    r = spec.get("resolution", DEFAULT_RESOLUTION)
    r = int(math.floor(float(r) + 0.5))
    return min(MAX_RESOLUTION, max(MIN_RESOLUTION, r))


@dataclass
class Heightfield:
    resolution: int
    heights: List[float]
    width: float
    depth: float
    max_height: float

    def at(self, ix: int, iz: int) -> float:
        return self.heights[iz * (self.resolution + 1) + ix]


def heightfield(spec: Dict[str, Any]) -> Heightfield:
    resolution = resolution_of(spec)
    width, max_height, depth = spec["size"]
    n = resolution + 1
    floor = -max_height / 2
    heights: List[float] = []
    for iz in range(n):
        for ix in range(n):
            noise = _fbm(ix / resolution, iz / resolution, int(spec["seed"]), float(spec["roughness"]))
            shaped = min(1.0, max(0.0, (noise - 0.5) * 1.6 + 0.5))
            fraction = BASE_FRACTION + (1 - BASE_FRACTION) * shaped
            heights.append(float(f"{floor + fraction * max_height:.6f}"))
    return Heightfield(resolution, heights, float(width), float(depth), float(max_height))


def local_height_at(field: Heightfield, x: float, z: float) -> float:
    r = field.resolution
    gx = min(r, max(0.0, ((x + field.width / 2) / field.width) * r))
    gz = min(r, max(0.0, ((z + field.depth / 2) / field.depth) * r))
    ix = min(r - 1, int(math.floor(gx)))
    iz = min(r - 1, int(math.floor(gz)))
    fx = gx - ix
    fz = gz - iz
    h00, h10 = field.at(ix, iz), field.at(ix + 1, iz)
    h01, h11 = field.at(ix, iz + 1), field.at(ix + 1, iz + 1)
    if fx + fz <= 1:
        return h00 + (h10 - h00) * fx + (h01 - h00) * fz
    return h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz)
