/**
 * Deterministic procedural heightmap terrain (v3). Pure arithmetic only, so the same
 * `{ size, seed, roughness, resolution }` always yields bit-identical heights and meshes.
 */
import type { RawMesh } from "./csg.js";
import { meshKernel } from "./mesh-kernel.js";
import type { TerrainShape, Vec3 } from "./schema.js";

export const TERRAIN_DEFAULT_RESOLUTION = 32;
export const TERRAIN_MIN_RESOLUTION = 4;
export const TERRAIN_MAX_RESOLUTION = 128;
/** Lowest terrain surface as a fraction of maxHeight (keeps the solid closed with a real floor slab). */
export const TERRAIN_BASE_FRACTION = 0.08;
const OCTAVES = 5;
const KERNEL = meshKernel();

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

/**
 * Closed, outward-wound terrain solid in its local frame: smooth-shaded top grid, flat side walls
 * down to the floor at y = -maxHeight/2, and a triangle-fan bottom.
 */
export function terrainRawMesh(spec: TerrainShape): RawMesh {
  const field = terrainHeightfield(spec);
  return KERNEL.terrainRaw(field.heights, field.resolution, field.width, field.depth, field.maxHeight);
}
