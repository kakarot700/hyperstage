## Double-precision vector / quaternion math on Arrays, identical to @hyperstage/core math.ts.
## Vectors are [x, y, z], quaternions [x, y, z, w]; Euler angles are degrees, intrinsic XYZ.
class_name HSMath
extends RefCounted

const DEG2RAD := PI / 180.0


static func round6(v: float) -> float:
	var r := floorf(v * 1e6 + 0.5) / 1e6 if absf(v) < 1e9 else v
	return 0.0 if r == 0.0 else r


static func round_vec(v: Array) -> Array:
	return [round6(v[0]), round6(v[1]), round6(v[2])]


static func vadd(a: Array, b: Array) -> Array:
	return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]


static func vsub(a: Array, b: Array) -> Array:
	return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]


static func vscale(a: Array, s: float) -> Array:
	return [a[0] * s, a[1] * s, a[2] * s]


static func vdot(a: Array, b: Array) -> float:
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


static func vcross(a: Array, b: Array) -> Array:
	return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]


static func vlen(a: Array) -> float:
	return sqrt(vdot(a, a))


static func vnorm(a: Array) -> Array:
	var n := vlen(a)
	return vscale(a, 1.0 / n) if n > 1e-12 else [0.0, 0.0, 0.0]


static func quat_from_euler_deg(e: Array) -> Array:
	var hx: float = e[0] * DEG2RAD / 2.0
	var hy: float = e[1] * DEG2RAD / 2.0
	var hz: float = e[2] * DEG2RAD / 2.0
	var c1 := cos(hx)
	var c2 := cos(hy)
	var c3 := cos(hz)
	var s1 := sin(hx)
	var s2 := sin(hy)
	var s3 := sin(hz)
	return [s1 * c2 * c3 + c1 * s2 * s3, c1 * s2 * c3 - s1 * c2 * s3, c1 * c2 * s3 + s1 * s2 * c3, c1 * c2 * c3 - s1 * s2 * s3]


static func qmul(a: Array, b: Array) -> Array:
	return [
		a[0] * b[3] + a[3] * b[0] + a[1] * b[2] - a[2] * b[1],
		a[1] * b[3] + a[3] * b[1] + a[2] * b[0] - a[0] * b[2],
		a[2] * b[3] + a[3] * b[2] + a[0] * b[1] - a[1] * b[0],
		a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
	]


static func qaxes(q: Array) -> Array:
	var x: float = q[0]
	var y: float = q[1]
	var z: float = q[2]
	var w: float = q[3]
	var x2 := x + x
	var y2 := y + y
	var z2 := z + z
	var xx := x * x2
	var xy := x * y2
	var xz := x * z2
	var yy := y * y2
	var yz := y * z2
	var zz := z * z2
	var wx := w * x2
	var wy := w * y2
	var wz := w * z2
	return [[1.0 - (yy + zz), xy + wz, xz - wy], [xy - wz, 1.0 - (xx + zz), yz + wx], [xz + wy, yz - wx, 1.0 - (xx + yy)]]


static func rotate(q: Array, v: Array) -> Array:
	var ax: Array = qaxes(q)
	var a: Array = ax[0]
	var b: Array = ax[1]
	var c: Array = ax[2]
	return [a[0] * v[0] + b[0] * v[1] + c[0] * v[2], a[1] * v[0] + b[1] * v[1] + c[1] * v[2], a[2] * v[0] + b[2] * v[1] + c[2] * v[2]]


static func oriented_half(q: Array, h: Array) -> Array:
	var ax: Array = qaxes(q)
	var a: Array = ax[0]
	var b: Array = ax[1]
	var c: Array = ax[2]
	return [
		absf(a[0]) * h[0] + absf(b[0]) * h[1] + absf(c[0]) * h[2],
		absf(a[1]) * h[0] + absf(b[1]) * h[1] + absf(c[1]) * h[2],
		absf(a[2]) * h[0] + absf(b[2]) * h[1] + absf(c[2]) * h[2],
	]


static func euler_deg_from_quat(q: Array) -> Array:
	var ax: Array = qaxes(q)
	var c0: Array = ax[0]
	var c1: Array = ax[1]
	var c2: Array = ax[2]
	var m13: float = c2[0]
	var y := asin(clampf(m13, -1.0, 1.0))
	var x: float
	var z: float
	if absf(m13) < 0.9999999:
		x = atan2(-c2[1], c2[2])
		z = atan2(-c1[0], c0[0])
	else:
		x = atan2(c1[2], c1[1])
		z = 0.0
	return [x / DEG2RAD, y / DEG2RAD, z / DEG2RAD]


static func qnorm(q: Array) -> Array:
	var n := sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3])
	if n < 1e-12:
		return [0.0, 0.0, 0.0, 1.0]
	return [q[0] / n, q[1] / n, q[2] / n, q[3] / n]


static func qinv(q: Array) -> Array:
	return [-q[0], -q[1], -q[2], q[3]]


static func quat_axis_angle(axis: Array, radians: float) -> Array:
	var n := vlen(axis)
	if n < 1e-12:
		return [0.0, 0.0, 0.0, 1.0]
	var s := sin(radians / 2.0) / n
	return [axis[0] * s, axis[1] * s, axis[2] * s, cos(radians / 2.0)]


static func quat_from_to(from: Array, to: Array) -> Array:
	var fn := vlen(from)
	var tn := vlen(to)
	if fn < 1e-12 or tn < 1e-12:
		return [0.0, 0.0, 0.0, 1.0]
	var f := vscale(from, 1.0 / fn)
	var t := vscale(to, 1.0 / tn)
	var d := vdot(f, t)
	if d > 1.0 - 1e-12:
		return [0.0, 0.0, 0.0, 1.0]
	if d < -1.0 + 1e-12:
		var ortho: Array = [1.0, 0.0, 0.0] if absf(f[0]) < 0.9 else [0.0, 1.0, 0.0]
		return quat_axis_angle(vcross(f, ortho), PI)
	var c := vcross(f, t)
	return qnorm([c[0], c[1], c[2], 1.0 + d])


static func quat_from_matrix(x: Array, y: Array, z: Array) -> Array:
	var m00: float = x[0]
	var m10: float = x[1]
	var m20: float = x[2]
	var m01: float = y[0]
	var m11: float = y[1]
	var m21: float = y[2]
	var m02: float = z[0]
	var m12: float = z[1]
	var m22: float = z[2]
	var trace := m00 + m11 + m22
	var q: Array
	if trace > 0.0:
		var s := 0.5 / sqrt(trace + 1.0)
		q = [(m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s, 0.25 / s]
	elif m00 > m11 and m00 > m22:
		var s := 2.0 * sqrt(1.0 + m00 - m11 - m22)
		q = [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]
	elif m11 > m22:
		var s := 2.0 * sqrt(1.0 + m11 - m00 - m22)
		q = [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s]
	else:
		var s := 2.0 * sqrt(1.0 + m22 - m00 - m11)
		q = [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s]
	return qnorm(q)


static func look_rotation(eye: Array, target: Array) -> Array:
	var f := vsub(target, eye)
	var fl := vlen(f)
	if fl < 1e-12:
		return [0.0, 0.0, 0.0, 1.0]
	var z: Array = [-f[0] / fl, -f[1] / fl, -f[2] / fl]
	var up: Array = [0.0, 0.0, -1.0] if absf(z[1]) > 0.999999 else [0.0, 1.0, 0.0]
	var x := vnorm(vcross(up, z))
	var y := vcross(z, x)
	return quat_from_matrix(x, y, z)


static func relative_pose(pt: Array, pr: Array, wt: Array, wr: Array) -> Array:
	var inv := qinv(pr)
	return [rotate(inv, vsub(wt, pt)), qnorm(qmul(inv, wr))]


static func to_vector3(v: Array) -> Vector3:
	return Vector3(v[0], v[1], v[2])


static func to_quaternion(q: Array) -> Quaternion:
	return Quaternion(q[0], q[1], q[2], q[3]).normalized()


static func from_vector3(v: Vector3) -> Array:
	return [float(v.x), float(v.y), float(v.z)]


static func from_quaternion(q: Quaternion) -> Array:
	return [float(q.x), float(q.y), float(q.z), float(q.w)]


static func transform(t: Array, q: Array) -> Transform3D:
	return Transform3D(Basis(to_quaternion(q)), to_vector3(t))
