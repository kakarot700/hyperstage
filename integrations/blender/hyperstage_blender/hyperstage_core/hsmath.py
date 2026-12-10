"""Vector / quaternion math matching @hyperstage/core (math.ts) and @hyperstage/interop (util.ts).

Conventions: right-handed, +Y up, metres. Quaternions are [x, y, z, w]. Euler angles are degrees,
intrinsic XYZ (three.js order), exactly as `quatFromEulerDeg` in core.
"""
from __future__ import annotations

import math
from typing import List, Sequence, Tuple

Vec3 = List[float]
Quat = List[float]

DEG2RAD = math.pi / 180.0
IDENTITY_QUAT: Tuple[float, float, float, float] = (0.0, 0.0, 0.0, 1.0)


def js_round(value: float) -> float:
    """JavaScript Math.round (half rounds toward +infinity)."""
    return float(math.floor(value + 0.5))


def round6(value: float) -> float:
    r = js_round(value * 1e6) / 1e6
    return 0.0 if r == 0 else r


def round_vec(v: Sequence[float]) -> Vec3:
    return [round6(v[0]), round6(v[1]), round6(v[2])]


def add(a: Sequence[float], b: Sequence[float]) -> Vec3:
    return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]


def sub(a: Sequence[float], b: Sequence[float]) -> Vec3:
    return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]


def scale(a: Sequence[float], s: float) -> Vec3:
    return [a[0] * s, a[1] * s, a[2] * s]


def dot(a: Sequence[float], b: Sequence[float]) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def cross(a: Sequence[float], b: Sequence[float]) -> Vec3:
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]


def length(a: Sequence[float]) -> float:
    return math.sqrt(dot(a, a))


def normalize(a: Sequence[float]) -> Vec3:
    n = length(a)
    return scale(a, 1.0 / n) if n > 1e-12 else [0.0, 0.0, 0.0]


def quat_from_euler_deg(euler: Sequence[float]) -> Quat:
    hx = euler[0] * DEG2RAD / 2
    hy = euler[1] * DEG2RAD / 2
    hz = euler[2] * DEG2RAD / 2
    c1, c2, c3 = math.cos(hx), math.cos(hy), math.cos(hz)
    s1, s2, s3 = math.sin(hx), math.sin(hy), math.sin(hz)
    return [
        s1 * c2 * c3 + c1 * s2 * s3,
        c1 * s2 * c3 - s1 * c2 * s3,
        c1 * c2 * s3 + s1 * s2 * c3,
        c1 * c2 * c3 - s1 * s2 * s3,
    ]


def quat_mul(a: Sequence[float], b: Sequence[float]) -> Quat:
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return [
        ax * bw + aw * bx + ay * bz - az * by,
        ay * bw + aw * by + az * bx - ax * bz,
        az * bw + aw * bz + ax * by - ay * bx,
        aw * bw - ax * bx - ay * by - az * bz,
    ]


def quat_axes(q: Sequence[float]) -> Tuple[Vec3, Vec3, Vec3]:
    """Columns of the rotation matrix (local X, Y, Z axes in world space)."""
    x, y, z, w = q
    x2, y2, z2 = x + x, y + y, z + z
    xx, xy, xz = x * x2, x * y2, x * z2
    yy, yz, zz = y * y2, y * z2, z * z2
    wx, wy, wz = w * x2, w * y2, w * z2
    return (
        [1 - (yy + zz), xy + wz, xz - wy],
        [xy - wz, 1 - (xx + zz), yz + wx],
        [xz + wy, yz - wx, 1 - (xx + yy)],
    )


def rotate(q: Sequence[float], v: Sequence[float]) -> Vec3:
    ax, ay, az = quat_axes(q)
    return [
        ax[0] * v[0] + ay[0] * v[1] + az[0] * v[2],
        ax[1] * v[0] + ay[1] * v[1] + az[1] * v[2],
        ax[2] * v[0] + ay[2] * v[1] + az[2] * v[2],
    ]


def oriented_half_extents(q: Sequence[float], half: Sequence[float]) -> Vec3:
    ax, ay, az = quat_axes(q)
    return [
        abs(ax[0]) * half[0] + abs(ay[0]) * half[1] + abs(az[0]) * half[2],
        abs(ax[1]) * half[0] + abs(ay[1]) * half[1] + abs(az[1]) * half[2],
        abs(ax[2]) * half[0] + abs(ay[2]) * half[1] + abs(az[2]) * half[2],
    ]


def euler_deg_from_quat(q: Sequence[float]) -> Vec3:
    c0, c1, c2 = quat_axes(q)
    m11, m12, m13 = c0[0], c1[0], c2[0]
    m22, m23 = c1[1], c2[1]
    m32, m33 = c1[2], c2[2]
    y = math.asin(min(1.0, max(-1.0, m13)))
    if abs(m13) < 0.9999999:
        x = math.atan2(-m23, m33)
        z = math.atan2(-m12, m11)
    else:
        x = math.atan2(m32, m22)
        z = 0.0
    return [x / DEG2RAD, y / DEG2RAD, z / DEG2RAD]


def quat_normalize(q: Sequence[float]) -> Quat:
    n = math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3])
    if n < 1e-12:
        return [0.0, 0.0, 0.0, 1.0]
    return [q[0] / n, q[1] / n, q[2] / n, q[3] / n]


def quat_inverse(q: Sequence[float]) -> Quat:
    return [-q[0], -q[1], -q[2], q[3]]


def quat_from_axis_angle(axis: Sequence[float], radians: float) -> Quat:
    n = length(axis)
    if n < 1e-12:
        return [0.0, 0.0, 0.0, 1.0]
    s = math.sin(radians / 2) / n
    return [axis[0] * s, axis[1] * s, axis[2] * s, math.cos(radians / 2)]


def quat_from_to(frm: Sequence[float], to: Sequence[float]) -> Quat:
    fn, tn = length(frm), length(to)
    if fn < 1e-12 or tn < 1e-12:
        return [0.0, 0.0, 0.0, 1.0]
    f = scale(frm, 1 / fn)
    t = scale(to, 1 / tn)
    d = dot(f, t)
    if d > 1 - 1e-12:
        return [0.0, 0.0, 0.0, 1.0]
    if d < -1 + 1e-12:
        ortho = [1.0, 0.0, 0.0] if abs(f[0]) < 0.9 else [0.0, 1.0, 0.0]
        return quat_from_axis_angle(cross(f, ortho), math.pi)
    c = cross(f, t)
    return quat_normalize([c[0], c[1], c[2], 1 + d])


def quat_from_matrix(x: Sequence[float], y: Sequence[float], z: Sequence[float]) -> Quat:
    m00, m10, m20 = x
    m01, m11, m21 = y
    m02, m12, m22 = z
    trace = m00 + m11 + m22
    if trace > 0:
        s = 0.5 / math.sqrt(trace + 1)
        q = [(m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s, 0.25 / s]
    elif m00 > m11 and m00 > m22:
        s = 2 * math.sqrt(1 + m00 - m11 - m22)
        q = [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]
    elif m11 > m22:
        s = 2 * math.sqrt(1 + m11 - m00 - m22)
        q = [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s]
    else:
        s = 2 * math.sqrt(1 + m22 - m00 - m11)
        q = [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s]
    return quat_normalize(q)


def look_rotation(eye: Sequence[float], target: Sequence[float]) -> Quat:
    """Orientation whose local -Z looks from eye at target, +Y as close to world up as possible."""
    f = sub(target, eye)
    fl = length(f)
    if fl < 1e-12:
        return [0.0, 0.0, 0.0, 1.0]
    z = [-f[0] / fl, -f[1] / fl, -f[2] / fl]
    up = [0.0, 0.0, -1.0] if abs(z[1]) > 0.999999 else [0.0, 1.0, 0.0]
    x = normalize(cross(up, z))
    y = cross(z, x)
    return quat_from_matrix(x, y, z)


def relative_pose(parent_t: Sequence[float], parent_r: Sequence[float], world_t: Sequence[float], world_r: Sequence[float]) -> Tuple[Vec3, Quat]:
    inv = quat_inverse(parent_r)
    return rotate(inv, sub(world_t, parent_t)), quat_normalize(quat_mul(inv, world_r))


def quat_equal(a: Sequence[float], b: Sequence[float], eps: float = 1e-5) -> bool:
    d = abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3])
    return 1 - d < eps


def vec_equal(a: Sequence[float], b: Sequence[float], eps: float = 1e-5) -> bool:
    return abs(a[0] - b[0]) < eps and abs(a[1] - b[1]) < eps and abs(a[2] - b[2]) < eps
