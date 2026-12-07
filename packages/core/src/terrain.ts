/**
 * Deterministic procedural heightmap terrain (v3). Pure arithmetic only, so the same
 * `{ size, seed, roughness, resolution }` always yields bit-identical heights and meshes.
 */
import type { RawMesh } from "./csg.js";
import type { TerrainShape, Vec3 } from "./schema.js";

export const TERRAIN_DEFAULT_RESOLUTION = 32;
export const TERRAIN_MIN_RESOLUTION = 4;
export const TERRAIN_MAX_RESOLUTION = 128;
/** Lowest terrain surface as a fraction of maxHeight (keeps the solid closed with a real floor slab). */
export const TERRAIN_BASE_FRACTION = 0.08;
const OCTAVES = 5;

export interface TerrainHeightfield {
  /** Grid cells per side; there are (resolution + 1)^2 samples. */
  resolution: number;
  /** Sample heights in the terrain's local frame (y in [-maxHeight/2, maxHeight/2]), row-major by Z then X: index = iz * (resolution + 1) + ix. */
  heights: Float64Array;
  /** Width (X) and depth (Z) of the terrain. */
  width: number;
  depth: number;
  maxHeight: number;
}

export function terrainResolution(spec: Pick<TerrainShape, "resolution">): number {
  const r = Math.round(spec.resolution ?? TERRAIN_DEFAULT_RESOLUTION);
  if (!Number.isFinite(r)) return TERRAIN_DEFAULT_RESOLUTION;
  return Math.min(TERRAIN_MAX_RESOLUTION, Math.max(TERRAIN_MIN_RESOLUTION, r));
}

/** 32-bit integer hash of a lattice point (deterministic across engines). */
function hash3(ix: number, iz: number, seed: number): number {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iz | 0, 668265263) ^ Math.imul(seed | 0, 2246822519 | 0);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

function valueNoise(x: number, z: number, seed: number): number {
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const fx = smooth(x - x0);
  const fz = smooth(z - z0);
  const a = hash3(x0, z0, seed);
  const b = hash3(x0 + 1, z0, seed);
  const c = hash3(x0, z0 + 1, seed);
  const d = hash3(x0 + 1, z0 + 1, seed);
  const top = a + (b - a) * fx;
  const bottom = c + (d - c) * fx;
  return top + (bottom - top) * fz;
}

/** Normalised fBm in [0, 1] at grid coordinates (u, v) in [0, 1]. */
function fbm(u: number, v: number, seed: number, roughness: number): number {
  const persistence = 0.25 + 0.5 * Math.min(1, Math.max(0, roughness));
  let amplitude = 1;
  let frequency = 3;
  let sum = 0;
  let norm = 0;
  for (let octave = 0; octave < OCTAVES; octave++) {
    sum += amplitude * valueNoise(u * frequency, v * frequency, seed + octave * 1013);
    norm += amplitude;
    amplitude *= persistence;
    frequency *= 2;
  }
  return sum / norm;
}

/** Samples the terrain heightfield (local frame). */
export function terrainHeightfield(spec: TerrainShape): TerrainHeightfield {
  const resolution = terrainResolution(spec);
  const [width, maxHeight, depth] = spec.size;
  const n = resolution + 1;
  const heights = new Float64Array(n * n);
  const floor = -maxHeight / 2;
  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const noise = fbm(ix / resolution, iz / resolution, spec.seed, spec.roughness);
      // Contrast stretch around the mid value keeps hills and valleys inside [0, 1].
      const shaped = Math.min(1, Math.max(0, (noise - 0.5) * 1.6 + 0.5));
      const fraction = TERRAIN_BASE_FRACTION + (1 - TERRAIN_BASE_FRACTION) * shaped;
      heights[iz * n + ix] = Number((floor + fraction * maxHeight).toFixed(6));
    }
  }
  return { resolution, heights, width, depth, maxHeight };
}

function sampleAt(field: TerrainHeightfield, ix: number, iz: number): number {
  return field.heights[iz * (field.resolution + 1) + ix] ?? 0;
}

/**
 * Exact surface height of the terrain mesh at local (x, z), matching its triangulation.
 * Points outside the footprint are clamped to the edge.
 */
export function terrainLocalHeightAt(field: TerrainHeightfield, x: number, z: number): number {
  const r = field.resolution;
  const gx = Math.min(r, Math.max(0, ((x + field.width / 2) / field.width) * r));
  const gz = Math.min(r, Math.max(0, ((z + field.depth / 2) / field.depth) * r));
  const ix = Math.min(r - 1, Math.floor(gx));
  const iz = Math.min(r - 1, Math.floor(gz));
  const fx = gx - ix;
  const fz = gz - iz;
  const h00 = sampleAt(field, ix, iz);
  const h10 = sampleAt(field, ix + 1, iz);
  const h01 = sampleAt(field, ix, iz + 1);
  const h11 = sampleAt(field, ix + 1, iz + 1);
  // Cells are split along the (1,0)-(0,1) diagonal: triangle (00, 01, 10) when fx + fz <= 1.
  if (fx + fz <= 1) return h00 + (h10 - h00) * fx + (h01 - h00) * fz;
  return h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz);
}

/** World-space surface height of a terrain node centred at `center` at world (x, z). */
export function terrainHeightAt(spec: TerrainShape, center: Vec3, x: number, z: number): number {
  return center[1] + terrainLocalHeightAt(terrainHeightfield(spec), x - center[0], z - center[2]);
}

type P = [number, number, number];

function pushTri(mesh: RawMesh, a: P, b: P, c: P, outward: P): void {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const uz = b[2] - a[2];
  const vx = c[0] - a[0];
  const vy = c[1] - a[1];
  const vz = c[2] - a[2];
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  let first = b;
  let second = c;
  if (nx * outward[0] + ny * outward[1] + nz * outward[2] < 0) {
    first = c;
    second = b;
    nx = -nx;
    ny = -ny;
    nz = -nz;
  }
  const len = Math.hypot(nx, ny, nz) || 1;
  const base = mesh.positions.length / 3;
  for (const p of [a, first, second]) {
    mesh.positions.push(p[0], p[1], p[2]);
    mesh.normals.push(nx / len, ny / len, nz / len);
  }
  mesh.indices.push(base, base + 1, base + 2);
}

/**
 * Closed, outward-wound terrain solid in its local frame: smooth-shaded top grid, flat side walls
 * down to the floor at y = -maxHeight/2, and a triangle-fan bottom.
 */
export function terrainRawMesh(spec: TerrainShape): RawMesh {
  const field = terrainHeightfield(spec);
  const r = field.resolution;
  const n = r + 1;
  const { width, depth, maxHeight } = field;
  const dx = width / r;
  const dz = depth / r;
  const xs = (i: number): number => -width / 2 + i * dx;
  const zs = (j: number): number => -depth / 2 + j * dz;
  const floor = -maxHeight / 2;
  const mesh: RawMesh = { positions: [], normals: [], indices: [] };

  // Top grid (shared vertices with central-difference normals).
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const hl = sampleAt(field, Math.max(0, i - 1), j);
      const hr = sampleAt(field, Math.min(r, i + 1), j);
      const hd = sampleAt(field, i, Math.max(0, j - 1));
      const hu = sampleAt(field, i, Math.min(r, j + 1));
      const sx = (hr - hl) / ((Math.min(r, i + 1) - Math.max(0, i - 1)) * dx);
      const sz = (hu - hd) / ((Math.min(r, j + 1) - Math.max(0, j - 1)) * dz);
      const len = Math.hypot(sx, 1, sz);
      mesh.positions.push(xs(i), sampleAt(field, i, j), zs(j));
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
  const perimeter: P[] = [];
  for (let i = 0; i < r; i++) perimeter.push([xs(i), sampleAt(field, i, 0), zs(0)]);
  for (let j = 0; j < r; j++) perimeter.push([xs(r), sampleAt(field, r, j), zs(j)]);
  for (let i = r; i > 0; i--) perimeter.push([xs(i), sampleAt(field, i, r), zs(r)]);
  for (let j = r; j > 0; j--) perimeter.push([xs(0), sampleAt(field, 0, j), zs(j)]);
  const count = perimeter.length;
  for (let k = 0; k < count; k++) {
    const a = perimeter[k];
    const b = perimeter[(k + 1) % count];
    if (a === undefined || b === undefined) continue;
    const mx = (a[0] + b[0]) / 2;
    const mz = (a[2] + b[2]) / 2;
    const outward: P =
      Math.abs(mz + depth / 2) < 1e-9 && Math.abs(a[2] - b[2]) < 1e-12
        ? [0, 0, -1]
        : Math.abs(mx - width / 2) < 1e-9 && Math.abs(a[0] - b[0]) < 1e-12
          ? [1, 0, 0]
          : Math.abs(mz - depth / 2) < 1e-9 && Math.abs(a[2] - b[2]) < 1e-12
            ? [0, 0, 1]
            : [-1, 0, 0];
    const a0: P = [a[0], floor, a[2]];
    const b0: P = [b[0], floor, b[2]];
    pushTri(mesh, a, b, a0, outward);
    pushTri(mesh, b, b0, a0, outward);
  }

  // Bottom fan.
  const centre: P = [0, floor, 0];
  for (let k = 0; k < count; k++) {
    const a = perimeter[k];
    const b = perimeter[(k + 1) % count];
    if (a === undefined || b === undefined) continue;
    pushTri(mesh, [a[0], floor, a[2]], [b[0], floor, b[2]], centre, [0, -1, 0]);
  }
  return mesh;
}
