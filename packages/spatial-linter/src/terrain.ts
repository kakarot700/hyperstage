import { terrainHeightfield, terrainLocalHeightAt } from "@hyperstage/core";
import type { ResolvedGeometry, TerrainHeightfield, TerrainNode, Vec3 } from "@hyperstage/core";

const fieldCache = new WeakMap<TerrainNode, TerrainHeightfield>();

/** Cached heightfield of a terrain node (one noise evaluation per node object). */
export function terrainFieldOf(node: TerrainNode): TerrainHeightfield {
  const cached = fieldCache.get(node);
  if (cached !== undefined) return cached;
  const field = terrainHeightfield(node);
  fieldCache.set(node, field);
  return field;
}

export function isTerrain(g: ResolvedGeometry): g is ResolvedGeometry & { node: TerrainNode } {
  return g.node.kind === "terrain";
}

/** Surface of a terrain body at world (x, z): height and the up component of its normal; null outside its footprint. */
export function terrainSurfaceAt(g: ResolvedGeometry, x: number, z: number): { top: number; normalY: number } | null {
  if (g.node.kind !== "terrain") return null;
  const field = terrainFieldOf(g.node);
  const lx = x - g.center[0];
  const lz = z - g.center[2];
  if (Math.abs(lx) > field.width / 2 + 1e-9 || Math.abs(lz) > field.depth / 2 + 1e-9) return null;
  const top = g.center[1] + terrainLocalHeightAt(field, lx, lz);
  const e = (Math.min(field.width, field.depth) / field.resolution) * 0.25;
  const gx = (terrainLocalHeightAt(field, lx + e, lz) - terrainLocalHeightAt(field, lx - e, lz)) / (2 * e);
  const gz = (terrainLocalHeightAt(field, lx, lz + e) - terrainLocalHeightAt(field, lx, lz - e)) / (2 * e);
  return { top, normalY: 1 / Math.sqrt(1 + gx * gx + gz * gz) };
}

/** Terrain height at (x, z), clamped to the footprint edge (null when the point is outside it). */
export function terrainTopAt(g: ResolvedGeometry, x: number, z: number): number | null {
  return terrainSurfaceAt(g, x, z)?.top ?? null;
}

/**
 * First parameter t in [0, 1] where the segment origin + t * delta dips below the terrain
 * surface (or below its base inside the footprint); null when it stays above.
 */
export function terrainSegmentHit(g: ResolvedGeometry, origin: Vec3, delta: Vec3): number | null {
  if (g.node.kind !== "terrain") return null;
  const field = terrainFieldOf(g.node);
  const cellSize = Math.min(field.width, field.depth) / field.resolution;
  const horizontal = Math.hypot(delta[0], delta[2]);
  const steps = Math.max(2, Math.min(512, Math.ceil(horizontal / (cellSize * 0.25)) + 1));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = origin[0] + delta[0] * t;
    const y = origin[1] + delta[1] * t;
    const z = origin[2] + delta[2] * t;
    const top = terrainTopAt(g, x, z);
    if (top !== null && y < top && y > g.min[1]) return t;
  }
  return null;
}

/**
 * Rapier heightfield arguments for a terrain body: `resolution` x `resolution` cells, heights in
 * Rapier's column-major order (row index = z sample, column index = x sample), scale = footprint.
 * Rapier splits each cell along the same (1,0)-(0,1) diagonal as the core terrain mesh.
 */
export function rapierHeightfieldArgs(node: TerrainNode): { nrows: number; ncols: number; heights: Float32Array; scale: Vec3 } {
  const field = terrainFieldOf(node);
  const r = field.resolution;
  const heights = new Float32Array((r + 1) * (r + 1));
  for (let iz = 0; iz <= r; iz++) {
    for (let ix = 0; ix <= r; ix++) {
      heights[iz + ix * (r + 1)] = field.heights[iz * (r + 1) + ix] ?? 0;
    }
  }
  return { nrows: r, ncols: r, heights, scale: [field.width, 1, field.depth] };
}
