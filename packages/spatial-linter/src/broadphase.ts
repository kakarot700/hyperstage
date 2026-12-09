import type { Vec3 } from "@hyperstage/core";

/** Anything with a world-space axis-aligned bounding box. */
export interface AabbLike {
  min: Vec3;
  max: Vec3;
}

/** Items spanning more grid cells than this (terrain, huge floors) are kept in a separate list. */
const LARGE_ITEM_CELLS = 256;
const MAX_CELLS_PER_AXIS = 256;
const MIN_CELL_M = 1;

/**
 * v3.2 broadphase: a uniform grid over the XZ plane. Every item is registered in each cell its
 * AABB touches (closed intervals, so flush contacts are candidates too); items that would cover
 * more than 256 cells live in a `large` list tested against everything. Queries and candidate
 * pairs come back in ascending index order, so a pass that iterates them visits pairs in exactly
 * the order the all-pairs loop did and emits identical diagnostics.
 */
/** Spatial index the passes query: candidate supersets in ascending index order. */
export interface Broadphase {
  query(min: Vec3, max: Vec3, out?: number[]): number[];
  candidatePairs(): number[];
}

export class UniformGrid implements Broadphase {
  readonly cell: number;
  readonly nx: number;
  readonly nz: number;
  readonly minX: number;
  readonly minZ: number;
  readonly count: number;
  private readonly cells: number[][];
  private readonly large: number[] = [];
  private readonly isLarge: Uint8Array;
  private readonly stamp: Uint32Array;
  private stampValue = 0;

  constructor(readonly items: readonly AabbLike[], cellSize?: number) {
    this.count = items.length;
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    let extentSum = 0;
    let finite = 0;
    for (const item of items) {
      if (!(item.min[0] <= item.max[0]) || !(item.min[2] <= item.max[2])) continue;
      minX = Math.min(minX, item.min[0]);
      minZ = Math.min(minZ, item.min[2]);
      maxX = Math.max(maxX, item.max[0]);
      maxZ = Math.max(maxZ, item.max[2]);
      extentSum += Math.max(item.max[0] - item.min[0], item.max[2] - item.min[2]);
      finite += 1;
    }
    if (!Number.isFinite(minX)) {
      minX = 0;
      minZ = 0;
      maxX = 0;
      maxZ = 0;
    }
    const width = Math.max(maxX - minX, 1e-6);
    const depth = Math.max(maxZ - minZ, 1e-6);
    // Default cell: about twice the mean item extent, bounded so the grid stays small.
    const meanExtent = finite > 0 ? extentSum / finite : 1;
    const auto = Math.max(MIN_CELL_M, Math.min(meanExtent * 2, Math.sqrt((width * depth) / Math.max(1, finite)) * 2));
    let cell = cellSize ?? auto;
    cell = Math.max(cell, width / MAX_CELLS_PER_AXIS, depth / MAX_CELLS_PER_AXIS, 1e-3);
    this.cell = cell;
    this.minX = minX;
    this.minZ = minZ;
    this.nx = Math.max(1, Math.floor(width / cell) + 1);
    this.nz = Math.max(1, Math.floor(depth / cell) + 1);
    this.cells = Array.from({ length: this.nx * this.nz }, () => []);
    this.isLarge = new Uint8Array(items.length);
    this.stamp = new Uint32Array(items.length);
    items.forEach((item, index) => {
      if (!(item.min[0] <= item.max[0]) || !(item.min[2] <= item.max[2])) {
        this.isLarge[index] = 1;
        this.large.push(index);
        return;
      }
      const ix0 = this.ix(item.min[0]);
      const ix1 = this.ix(item.max[0]);
      const iz0 = this.iz(item.min[2]);
      const iz1 = this.iz(item.max[2]);
      if ((ix1 - ix0 + 1) * (iz1 - iz0 + 1) > LARGE_ITEM_CELLS) {
        this.isLarge[index] = 1;
        this.large.push(index);
        return;
      }
      for (let ix = ix0; ix <= ix1; ix++) {
        for (let iz = iz0; iz <= iz1; iz++) this.cells[ix * this.nz + iz]?.push(index);
      }
    });
  }

  private ix(x: number): number {
    return Math.min(this.nx - 1, Math.max(0, Math.floor((x - this.minX) / this.cell)));
  }

  private iz(z: number): number {
    return Math.min(this.nz - 1, Math.max(0, Math.floor((z - this.minZ) / this.cell)));
  }

  /**
   * Indices (ascending, unique) of every item whose AABB may touch the box [min, max]: a superset
   * of the items whose closed AABB intersects it on X and Z (Y is not indexed).
   */
  query(min: Vec3, max: Vec3, out: number[] = []): number[] {
    out.length = 0;
    this.stampValue = (this.stampValue + 1) >>> 0;
    if (this.stampValue === 0) {
      this.stamp.fill(0);
      this.stampValue = 1;
    }
    const s = this.stampValue;
    for (const index of this.large) {
      this.stamp[index] = s;
      out.push(index);
    }
    if (max[0] >= this.minX - this.cell && max[2] >= this.minZ - this.cell) {
      const ix0 = this.ix(min[0]);
      const ix1 = this.ix(max[0]);
      const iz0 = this.iz(min[2]);
      const iz1 = this.iz(max[2]);
      for (let ix = ix0; ix <= ix1; ix++) {
        for (let iz = iz0; iz <= iz1; iz++) {
          const list = this.cells[ix * this.nz + iz];
          if (list === undefined) continue;
          for (const index of list) {
            if (this.stamp[index] === s) continue;
            this.stamp[index] = s;
            out.push(index);
          }
        }
      }
    }
    if (out.length > 1) out.sort((a, b) => a - b);
    return out;
  }

  /**
   * Candidate pairs [i, j] (i < j) flattened as i0, j0, i1, j1 ..., sorted by i then j: every pair
   * whose AABBs share a grid cell, plus every pair with a large item. A superset of the pairs whose
   * closed AABBs intersect, in the same order as a nested i < j loop.
   */
  candidatePairs(): number[] {
    const n = this.count;
    const keys: number[] = [];
    for (const list of this.cells) {
      for (let a = 0; a < list.length; a++) {
        const i = list[a] ?? 0;
        for (let b = a + 1; b < list.length; b++) {
          const j = list[b] ?? 0;
          keys.push(i < j ? i * n + j : j * n + i);
        }
      }
    }
    for (const big of this.large) {
      for (let other = 0; other < n; other++) {
        if (other === big || (this.isLarge[other] === 1 && other < big)) continue;
        keys.push(big < other ? big * n + other : other * n + big);
      }
    }
    keys.sort((a, b) => a - b);
    const out: number[] = [];
    let previous = -1;
    for (const key of keys) {
      if (key === previous) continue;
      previous = key;
      const i = Math.floor(key / n);
      out.push(i, key - i * n);
    }
    return out;
  }
}

/** Reference index: every item is a candidate of every query and every pair (the all-pairs loops). */
export class BruteForceIndex implements Broadphase {
  constructor(readonly items: readonly AabbLike[]) {}

  query(_min: Vec3, _max: Vec3, out: number[] = []): number[] {
    out.length = 0;
    for (let i = 0; i < this.items.length; i++) out.push(i);
    return out;
  }

  candidatePairs(): number[] {
    const out: number[] = [];
    for (let i = 0; i < this.items.length; i++) for (let j = i + 1; j < this.items.length; j++) out.push(i, j);
    return out;
  }
}

/** "grid" (default) or "brute" (verification: the passes fall back to all-pairs candidate sets). */
export type BroadphaseMode = "grid" | "brute";

let mode: BroadphaseMode = "grid";
const gridCache = new WeakMap<readonly AabbLike[], UniformGrid>();
const bruteCache = new WeakMap<readonly AabbLike[], BruteForceIndex>();

/** Switches every lint pass between the grid broadphase and brute force; returns the previous mode. */
export function setBroadphaseMode(next: BroadphaseMode): BroadphaseMode {
  const previous = mode;
  mode = next;
  return previous;
}

/** Cached broadphase index for an (immutable) array of bodies. */
export function broadphaseOf(items: readonly AabbLike[]): Broadphase {
  if (mode === "brute") {
    let brute = bruteCache.get(items);
    if (brute === undefined) {
      brute = new BruteForceIndex(items);
      bruteCache.set(items, brute);
    }
    return brute;
  }
  let grid = gridCache.get(items);
  if (grid === undefined) {
    grid = new UniformGrid(items);
    gridCache.set(items, grid);
  }
  return grid;
}
