/** Small math / encoding helpers shared by the interop exporters and importers. */
import { DEG2RAD, quatAxes, quatFromEulerDeg, quatMultiply, rotateVec } from "@hyperstage/core";
import type { Quat, Vec3 } from "@hyperstage/core";

export const INTEROP_VERSION = "3.3.0";

export function quatNormalize(q: Quat): Quat {
  const n = Math.hypot(q[0], q[1], q[2], q[3]);
  if (n < 1e-12) return [0, 0, 0, 1];
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

/** Inverse of a unit quaternion (its conjugate). */
export function quatInverse(q: Quat): Quat {
  return [-q[0], -q[1], -q[2], q[3]];
}

export function quatFromAxisAngle(axis: Vec3, radians: number): Quat {
  const n = Math.hypot(axis[0], axis[1], axis[2]);
  if (n < 1e-12) return [0, 0, 0, 1];
  const s = Math.sin(radians / 2) / n;
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(radians / 2)];
}

/** Shortest rotation taking unit vector `from` onto unit vector `to`. */
export function quatFromTo(from: Vec3, to: Vec3): Quat {
  const fn = Math.hypot(from[0], from[1], from[2]);
  const tn = Math.hypot(to[0], to[1], to[2]);
  if (fn < 1e-12 || tn < 1e-12) return [0, 0, 0, 1];
  const f: Vec3 = [from[0] / fn, from[1] / fn, from[2] / fn];
  const t: Vec3 = [to[0] / tn, to[1] / tn, to[2] / tn];
  const d = f[0] * t[0] + f[1] * t[1] + f[2] * t[2];
  if (d > 1 - 1e-12) return [0, 0, 0, 1];
  if (d < -1 + 1e-12) {
    const ortho: Vec3 = Math.abs(f[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const axis: Vec3 = [f[1] * ortho[2] - f[2] * ortho[1], f[2] * ortho[0] - f[0] * ortho[2], f[0] * ortho[1] - f[1] * ortho[0]];
    return quatFromAxisAngle(axis, Math.PI);
  }
  const c: Vec3 = [f[1] * t[2] - f[2] * t[1], f[2] * t[0] - f[0] * t[2], f[0] * t[1] - f[1] * t[0]];
  return quatNormalize([c[0], c[1], c[2], 1 + d]);
}

/**
 * Orientation whose local -Z looks from `eye` at `target` with +Y kept as close to world up as possible
 * (the glTF / USD camera convention).
 */
export function lookRotation(eye: Vec3, target: Vec3): Quat {
  const f: Vec3 = [target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]];
  const fl = Math.hypot(f[0], f[1], f[2]);
  if (fl < 1e-12) return [0, 0, 0, 1];
  const z: Vec3 = [-f[0] / fl, -f[1] / fl, -f[2] / fl];
  let up: Vec3 = [0, 1, 0];
  if (Math.abs(z[1]) > 0.999999) up = [0, 0, -1];
  let x: Vec3 = [up[1] * z[2] - up[2] * z[1], up[2] * z[0] - up[0] * z[2], up[0] * z[1] - up[1] * z[0]];
  const xl = Math.hypot(x[0], x[1], x[2]);
  x = [x[0] / xl, x[1] / xl, x[2] / xl];
  const y: Vec3 = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  return quatFromMatrix(x, y, z);
}

/** Quaternion from the three orthonormal basis columns of a rotation matrix. */
export function quatFromMatrix(x: Vec3, y: Vec3, z: Vec3): Quat {
  const m00 = x[0];
  const m10 = x[1];
  const m20 = x[2];
  const m01 = y[0];
  const m11 = y[1];
  const m21 = y[2];
  const m02 = z[0];
  const m12 = z[1];
  const m22 = z[2];
  const trace = m00 + m11 + m22;
  let q: Quat;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    q = [(m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s, 0.25 / s];
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    q = [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    q = [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s];
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    q = [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s];
  }
  return quatNormalize(q);
}

/** Rigid transform (rotation then translation) plus a per-axis scale applied first. */
export interface Trs {
  t: Vec3;
  r: Quat;
  s: Vec3;
}

export const IDENTITY_TRS: Trs = { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] };

/** parent * child for TRS transforms (exact when scales are uniform or rotations axis-aligned). */
export function composeTrs(parent: Trs, child: Trs): Trs {
  const scaled: Vec3 = [child.t[0] * parent.s[0], child.t[1] * parent.s[1], child.t[2] * parent.s[2]];
  const rt = rotateVec(parent.r, scaled);
  return {
    t: [parent.t[0] + rt[0], parent.t[1] + rt[1], parent.t[2] + rt[2]],
    r: quatNormalize(quatMultiply(parent.r, child.r)),
    s: [parent.s[0] * child.s[0], parent.s[1] * child.s[1], parent.s[2] * child.s[2]],
  };
}

/** Pose of a world-space rigid transform relative to a parent rigid transform (unit scale). */
export function relativePose(parentT: Vec3, parentR: Quat, worldT: Vec3, worldR: Quat): { t: Vec3; r: Quat } {
  const inv = quatInverse(parentR);
  return {
    t: rotateVec(inv, [worldT[0] - parentT[0], worldT[1] - parentT[1], worldT[2] - parentT[2]]),
    r: quatNormalize(quatMultiply(inv, worldR)),
  };
}

/** Decomposes a column-major glTF 4x4 matrix into TRS. */
export function decomposeMatrix(m: readonly number[]): Trs {
  const col = (i: number): Vec3 => [m[i * 4] ?? 0, m[i * 4 + 1] ?? 0, m[i * 4 + 2] ?? 0];
  const c0 = col(0);
  const c1 = col(1);
  const c2 = col(2);
  let sx = Math.hypot(c0[0], c0[1], c0[2]);
  const sy = Math.hypot(c1[0], c1[1], c1[2]);
  const sz = Math.hypot(c2[0], c2[1], c2[2]);
  const det =
    c0[0] * (c1[1] * c2[2] - c1[2] * c2[1]) - c1[0] * (c0[1] * c2[2] - c0[2] * c2[1]) + c2[0] * (c0[1] * c1[2] - c0[2] * c1[1]);
  if (det < 0) sx = -sx;
  const safe = (v: Vec3, s: number): Vec3 => (Math.abs(s) < 1e-12 ? [0, 0, 0] : [v[0] / s, v[1] / s, v[2] / s]);
  return { t: [m[12] ?? 0, m[13] ?? 0, m[14] ?? 0], r: quatFromMatrix(safe(c0, sx), safe(c1, sy), safe(c2, sz)), s: [sx, sy, sz] };
}

export function round6(v: number): number {
  const r = Math.round(v * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

export function roundV3(v: Vec3): Vec3 {
  return [round6(v[0]), round6(v[1]), round6(v[2])];
}

/** Euler (deg) of a quaternion, with the snap that keeps axis-aligned authoring exact. */
export function eulerFromQuat(q: Quat, toEuler: (q: Quat) => Vec3): Vec3 {
  return roundV3(toEuler(quatNormalize(q)));
}

export function quatEqual(a: Quat, b: Quat, eps = 1e-5): boolean {
  const d = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
  return 1 - d < eps;
}

export function vecEqual(a: Vec3, b: Vec3, eps = 1e-5): boolean {
  return Math.abs(a[0] - b[0]) < eps && Math.abs(a[1] - b[1]) < eps && Math.abs(a[2] - b[2]) < eps;
}

export function eulerQuat(euler: Vec3 | undefined): Quat {
  return euler === undefined ? [0, 0, 0, 1] : quatFromEulerDeg(euler);
}

export function degToRad(deg: number): number {
  return deg * DEG2RAD;
}

/** World-space forward (-Z) of a rotation. */
export function forwardOf(q: Quat): Vec3 {
  const z = quatAxes(q)[2];
  return [-z[0], -z[1], -z[2]];
}

function linearToSrgb(c: number): number {
  const v = Math.min(1, Math.max(0, c));
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

/** Linear-light channels (glTF factors) to an sRGB #rrggbb string. */
export function linearToHex(rgb: readonly number[]): string {
  const ch = (i: number): string => Math.round(linearToSrgb(rgb[i] ?? 0) * 255).toString(16).padStart(2, "0");
  return `#${ch(0)}${ch(1)}${ch(2)}`;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_LOOKUP = ((): Int16Array => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64.length; i++) table[B64.charCodeAt(i)] = i;
  table["-".charCodeAt(0)] = 62;
  table["_".charCodeAt(0)] = 63;
  return table;
})();

/** Standard base64 (RFC 4648, padded). Portable: no Buffer, works in browsers and node. */
export function toBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  let chunk = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1] ?? 0;
    const c = bytes[i + 2] ?? 0;
    const n = (a << 16) | (b << 8) | c;
    chunk += B64.charAt((n >> 18) & 63) + B64.charAt((n >> 12) & 63);
    chunk += i + 1 < bytes.length ? B64.charAt((n >> 6) & 63) : "=";
    chunk += i + 2 < bytes.length ? B64.charAt(n & 63) : "=";
    if (chunk.length >= 8192) {
      parts.push(chunk);
      chunk = "";
    }
  }
  parts.push(chunk);
  return parts.join("");
}

/** Decodes standard or URL-safe base64; whitespace is ignored. Throws on any other character. */
export function fromBase64(text: string): Uint8Array {
  const clean = text.replace(/[\s=]+/g, "");
  if (clean.length % 4 === 1) throw new Error("invalid base64 length");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < clean.length; i++) {
    const code = clean.charCodeAt(i);
    const v = code < 128 ? (B64_LOOKUP[code] ?? -1) : -1;
    if (v < 0) throw new Error(`invalid base64 character at ${i}`);
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (acc >> bits) & 0xff;
    }
  }
  return o === out.length ? out : out.subarray(0, o);
}

/** Makes a HyperStage node id (letters, digits, _ . : -) from an arbitrary name, unique within `taken`. */
export function uniqueNodeId(raw: string, taken: Set<string>, fallback: string): string {
  let base = raw.replace(/[^A-Za-z0-9_.:-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 100);
  if (base === "") base = fallback;
  let id = base;
  let n = 2;
  while (taken.has(id)) id = `${base}_${n++}`;
  taken.add(id);
  return id;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function numberArray(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: number[] = [];
  for (const v of value) {
    if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
    out.push(v);
  }
  return out;
}

export function vec3Of(value: unknown): Vec3 | undefined {
  const a = numberArray(value);
  return a !== undefined && a.length === 3 ? [a[0] ?? 0, a[1] ?? 0, a[2] ?? 0] : undefined;
}

export function quatOf(value: unknown): Quat | undefined {
  const a = numberArray(value);
  return a !== undefined && a.length === 4 ? [a[0] ?? 0, a[1] ?? 0, a[2] ?? 0, a[3] ?? 1] : undefined;
}
