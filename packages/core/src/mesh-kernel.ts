/**
 * v3.2 mesh kernel: the raw-mesh arithmetic shared by the core mesh builders and every exported
 * runtime. `meshKernel` is self-contained (no imports, no module-scope references) so exporters
 * inline it with `toString()`; because core builds its box / terrain meshes and world transforms
 * through the same function, a runtime that rebuilds them from compact parameters gets
 * bit-identical vertices.
 */

/** Plain-array triangle mesh (same shape as the CSG RawMesh). */
export interface KernelRawMesh {
  positions: number[];
  normals: number[];
  indices: number[];
}

export type KernelVec3 = [number, number, number];
export type KernelQuat = [number, number, number, number];

export interface MeshKernel {
  /** Closed box centred on the origin: 24 vertices (flat face normals), 12 triangles. */
  boxRaw(size: readonly number[]): KernelRawMesh;
  /**
   * Closed terrain solid in its local frame from its height samples (row-major by Z then X,
   * (resolution + 1)^2 values): smooth top grid, flat side walls, triangle-fan bottom.
   */
  terrainRaw(heights: ArrayLike<number>, resolution: number, width: number, depth: number, maxHeight: number): KernelRawMesh;
  /** Positions rotated by `q` then translated by `t` (float64, not rounded). */
  transformPositions(positions: ArrayLike<number>, q: readonly number[], t: readonly number[]): number[];
  /** Normals rotated by `q`. */
  transformNormals(normals: ArrayLike<number>, q: readonly number[]): number[];
}

export function meshKernel(): MeshKernel {
  const at = (values: ArrayLike<number>, i: number): number => values[i] ?? 0;

  // Rotation matrix columns of a unit quaternion (identical arithmetic to core `quatAxes`).
  const axesOf = (q: readonly number[]): number[] => {
    const x = q[0] ?? 0;
    const y = q[1] ?? 0;
    const z = q[2] ?? 0;
    const w = q[3] ?? 1;
    const x2 = x + x;
    const y2 = y + y;
    const z2 = z + z;
    const xx = x * x2;
    const xy = x * y2;
    const xz = x * z2;
    const yy = y * y2;
    const yz = y * z2;
    const zz = z * z2;
    const wx = w * x2;
    const wy = w * y2;
    const wz = w * z2;
    return [1 - (yy + zz), xy + wz, xz - wy, xy - wz, 1 - (xx + zz), yz + wx, xz + wy, yz - wx, 1 - (xx + yy)];
  };

  const rotateInto = (values: ArrayLike<number>, q: readonly number[], t: readonly number[] | null): number[] => {
    const m = axesOf(q);
    const a0 = m[0] ?? 0;
    const a1 = m[1] ?? 0;
    const a2 = m[2] ?? 0;
    const b0 = m[3] ?? 0;
    const b1 = m[4] ?? 0;
    const b2 = m[5] ?? 0;
    const c0 = m[6] ?? 0;
    const c1 = m[7] ?? 0;
    const c2 = m[8] ?? 0;
    const out = new Array<number>(values.length);
    for (let i = 0; i + 2 < values.length; i += 3) {
      const vx = at(values, i);
      const vy = at(values, i + 1);
      const vz = at(values, i + 2);
      const px = a0 * vx + b0 * vy + c0 * vz;
      const py = a1 * vx + b1 * vy + c1 * vz;
      const pz = a2 * vx + b2 * vy + c2 * vz;
      if (t === null) {
        out[i] = px;
        out[i + 1] = py;
        out[i + 2] = pz;
      } else {
        out[i] = px + (t[0] ?? 0);
        out[i + 1] = py + (t[1] ?? 0);
        out[i + 2] = pz + (t[2] ?? 0);
      }
    }
    return out;
  };

  const boxRaw = (size: readonly number[]): KernelRawMesh => {
    const mesh: KernelRawMesh = { positions: [], normals: [], indices: [] };
    const h0 = (size[0] ?? 0) / 2;
    const h1 = (size[1] ?? 0) / 2;
    const h2 = (size[2] ?? 0) / 2;
    // [normal, u, v] per face.
    const faces: number[][] = [
      [1, 0, 0, 0, 1, 0, 0, 0, 1],
      [-1, 0, 0, 0, 0, 1, 0, 1, 0],
      [0, 1, 0, 0, 0, 1, 1, 0, 0],
      [0, -1, 0, 1, 0, 0, 0, 0, 1],
      [0, 0, 1, 1, 0, 0, 0, 1, 0],
      [0, 0, -1, 0, 1, 0, 1, 0, 0],
    ];
    for (const f of faces) {
      const n0 = f[0] ?? 0;
      const n1 = f[1] ?? 0;
      const n2 = f[2] ?? 0;
      const u0 = f[3] ?? 0;
      const u1 = f[4] ?? 0;
      const u2 = f[5] ?? 0;
      const v0 = f[6] ?? 0;
      const v1 = f[7] ?? 0;
      const v2 = f[8] ?? 0;
      const base = mesh.positions.length / 3;
      const corners = [-1, -1, 1, -1, 1, 1, -1, 1];
      for (let k = 0; k < 8; k += 2) {
        const su = corners[k] ?? 0;
        const sv = corners[k + 1] ?? 0;
        mesh.positions.push((n0 + u0 * su + v0 * sv) * h0, (n1 + u1 * su + v1 * sv) * h1, (n2 + u2 * su + v2 * sv) * h2);
        mesh.normals.push(n0, n1, n2);
      }
      mesh.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    return mesh;
  };

  const terrainRaw = (heights: ArrayLike<number>, resolution: number, width: number, depth: number, maxHeight: number): KernelRawMesh => {
    const r = resolution;
    const n = r + 1;
    const sampleAt = (ix: number, iz: number): number => heights[iz * n + ix] ?? 0;
    const dx = width / r;
    const dz = depth / r;
    const xs = (i: number): number => -width / 2 + i * dx;
    const zs = (j: number): number => -depth / 2 + j * dz;
    const floor = -maxHeight / 2;
    const mesh: KernelRawMesh = { positions: [], normals: [], indices: [] };
    const pushTri = (a: number[], b: number[], c: number[], outward: number[]): void => {
      const ux = (b[0] ?? 0) - (a[0] ?? 0);
      const uy = (b[1] ?? 0) - (a[1] ?? 0);
      const uz = (b[2] ?? 0) - (a[2] ?? 0);
      const vx = (c[0] ?? 0) - (a[0] ?? 0);
      const vy = (c[1] ?? 0) - (a[1] ?? 0);
      const vz = (c[2] ?? 0) - (a[2] ?? 0);
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      let first = b;
      let second = c;
      if (nx * (outward[0] ?? 0) + ny * (outward[1] ?? 0) + nz * (outward[2] ?? 0) < 0) {
        first = c;
        second = b;
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
      const len = Math.hypot(nx, ny, nz) || 1;
      const base = mesh.positions.length / 3;
      for (const p of [a, first, second]) {
        mesh.positions.push(p[0] ?? 0, p[1] ?? 0, p[2] ?? 0);
        mesh.normals.push(nx / len, ny / len, nz / len);
      }
      mesh.indices.push(base, base + 1, base + 2);
    };

    // Top grid (shared vertices with central-difference normals).
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const hl = sampleAt(Math.max(0, i - 1), j);
        const hr = sampleAt(Math.min(r, i + 1), j);
        const hd = sampleAt(i, Math.max(0, j - 1));
        const hu = sampleAt(i, Math.min(r, j + 1));
        const sx = (hr - hl) / ((Math.min(r, i + 1) - Math.max(0, i - 1)) * dx);
        const sz = (hu - hd) / ((Math.min(r, j + 1) - Math.max(0, j - 1)) * dz);
        const len = Math.hypot(sx, 1, sz);
        mesh.positions.push(xs(i), sampleAt(i, j), zs(j));
        mesh.normals.push(-sx / len, 1 / len, -sz / len);
      }
    }
    for (let j = 0; j < r; j++) {
      for (let i = 0; i < r; i++) {
        const p00 = j * n + i;
        const p10 = p00 + 1;
        const p01 = p00 + n;
        const p11 = p01 + 1;
        mesh.indices.push(p00, p01, p10, p10, p01, p11);
      }
    }

    // Perimeter walk (counter-clockwise seen from above) and side walls.
    const perimeter: number[][] = [];
    for (let i = 0; i < r; i++) perimeter.push([xs(i), sampleAt(i, 0), zs(0)]);
    for (let j = 0; j < r; j++) perimeter.push([xs(r), sampleAt(r, j), zs(j)]);
    for (let i = r; i > 0; i--) perimeter.push([xs(i), sampleAt(i, r), zs(r)]);
    for (let j = r; j > 0; j--) perimeter.push([xs(0), sampleAt(0, j), zs(j)]);
    const count = perimeter.length;
    for (let k = 0; k < count; k++) {
      const a = perimeter[k];
      const b = perimeter[(k + 1) % count];
      if (a === undefined || b === undefined) continue;
      const ax = a[0] ?? 0;
      const az = a[2] ?? 0;
      const bx = b[0] ?? 0;
      const bz = b[2] ?? 0;
      const mx = (ax + bx) / 2;
      const mz = (az + bz) / 2;
      const outward =
        Math.abs(mz + depth / 2) < 1e-9 && Math.abs(az - bz) < 1e-12
          ? [0, 0, -1]
          : Math.abs(mx - width / 2) < 1e-9 && Math.abs(ax - bx) < 1e-12
            ? [1, 0, 0]
            : Math.abs(mz - depth / 2) < 1e-9 && Math.abs(az - bz) < 1e-12
              ? [0, 0, 1]
              : [-1, 0, 0];
      const a0 = [ax, floor, az];
      const b0 = [bx, floor, bz];
      pushTri(a, b, a0, outward);
      pushTri(b, b0, a0, outward);
    }

    // Bottom fan.
    const centre = [0, floor, 0];
    for (let k = 0; k < count; k++) {
      const a = perimeter[k];
      const b = perimeter[(k + 1) % count];
      if (a === undefined || b === undefined) continue;
      pushTri([a[0] ?? 0, floor, a[2] ?? 0], [b[0] ?? 0, floor, b[2] ?? 0], centre, [0, -1, 0]);
    }
    return mesh;
  };

  return {
    boxRaw,
    terrainRaw,
    transformPositions: (positions, q, t) => rotateInto(positions, q, t),
    transformNormals: (normals, q) => rotateInto(normals, q, null),
  };
}
