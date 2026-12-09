import { add, dot, quatAxes, round6, roundVec, scale, sub } from "@hyperstage/core";
import type { GoalNode, ResolvedGeometry, ResolvedScene, SpawnNode, Vec3 } from "@hyperstage/core";
import { broadphaseOf } from "./broadphase.js";
import type { Broadphase } from "./broadphase.js";
import { meshColumnSpans, meshProxyOf, segmentAabb, segmentMesh } from "./geometry.js";
import { terrainSegmentHit, terrainSurfaceAt } from "./terrain.js";
import type { SpatialDiagnostic } from "./types.js";

export const NAV_CELL_M = 0.25;
export const NAV_CLEARANCE_M = 1.5;
export const NAV_STEP_M = 0.5;
export const NAV_JUMP_M = 2.0;
export const NAV_MAX_DROP_M = 4.0;
/** Height above the take-off surface that must stay clear along a gap jump. */
export const JUMP_TORSO_M = 0.9;
const MAX_LAYERS = 8;
const MAX_CELLS_PER_AXIS = 480;
const WALKABLE_COS = Math.cos((50 * Math.PI) / 180);

export interface NavResult {
  reachable: boolean;
  pathLengthMeters: number;
  waypoints: Vec3[];
  closestReachable: Vec3 | null;
  cells: number;
}

export interface Column {
  heights: number[];
}

/** Height of the walkable top face of `g` at (x, z), plus the vertical thickness of the body there. */
export function topAt(g: ResolvedGeometry, x: number, z: number): { top: number; bottom: number; walkable: boolean } | null {
  const node = g.node;
  if (node.kind === "terrain") {
    // Terrain: the exact triangulated surface (same diagonal as the mesh and the Rapier heightfield).
    const surface = terrainSurfaceAt(g, x, z);
    if (surface === null) return null;
    return { top: surface.top, bottom: g.min[1], walkable: surface.normalY >= WALKABLE_COS };
  }
  if (node.kind === "sphere") {
    const dx = x - g.center[0];
    const dz = z - g.center[2];
    const r = node.radius;
    const d2 = dx * dx + dz * dz;
    if (d2 > r * r) return null;
    const h = Math.sqrt(r * r - d2);
    return { top: g.center[1] + h, bottom: g.center[1] - h, walkable: false };
  }
  if (node.kind === "cylinder" && (node.rotationDeg === undefined || node.rotationDeg.every((v) => v === 0))) {
    const dx = x - g.center[0];
    const dz = z - g.center[2];
    const r = Math.max(node.radiusTop, node.radiusBottom);
    if (dx * dx + dz * dz > r * r) return null;
    return { top: g.max[1], bottom: g.min[1], walkable: dx * dx + dz * dz <= node.radiusTop * node.radiusTop };
  }
  const axes = quatAxes(g.quaternion);
  let upIndex = 0;
  let upAbs = -1;
  for (let i = 0; i < 3; i++) {
    const a = Math.abs(axes[i]?.[1] ?? 0);
    if (a > upAbs) {
      upAbs = a;
      upIndex = i;
    }
  }
  const upAxis = axes[upIndex] ?? [0, 1, 0];
  const n: Vec3 = upAxis[1] >= 0 ? upAxis : scale(upAxis, -1);
  const hn = g.localHalf[upIndex] ?? 0;
  const p0 = add(g.center, scale(n, hn));
  if (Math.abs(n[1]) < 1e-6) return null;
  const y = p0[1] - ((x - p0[0]) * n[0] + (z - p0[2]) * n[2]) / n[1];
  const d: Vec3 = [x - p0[0], y - p0[1], z - p0[2]];
  for (let i = 0; i < 3; i++) {
    if (i === upIndex) continue;
    const axis = axes[i] ?? [0, 0, 0];
    if (Math.abs(dot(d, axis)) > (g.localHalf[i] ?? 0) + 1e-6) return null;
  }
  const thickness = (2 * hn) / n[1];
  return { top: y, bottom: y - thickness, walkable: n[1] >= WALKABLE_COS };
}

class MinHeap {
  private readonly ids: number[] = [];
  private readonly keys: number[] = [];
  get size(): number {
    return this.ids.length;
  }
  push(id: number, key: number): void {
    this.ids.push(id);
    this.keys.push(key);
    let i = this.ids.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if ((this.keys[parent] ?? 0) <= key) break;
      this.swap(i, parent);
      i = parent;
    }
  }
  pop(): number | undefined {
    const top = this.ids[0];
    const lastId = this.ids.pop();
    const lastKey = this.keys.pop();
    if (this.ids.length > 0 && lastId !== undefined && lastKey !== undefined) {
      this.ids[0] = lastId;
      this.keys[0] = lastKey;
      let i = 0;
      const n = this.ids.length;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < n && (this.keys[l] ?? 0) < (this.keys[m] ?? 0)) m = l;
        if (r < n && (this.keys[r] ?? 0) < (this.keys[m] ?? 0)) m = r;
        if (m === i) break;
        this.swap(i, m);
        i = m;
      }
    }
    return top;
  }
  private swap(a: number, b: number): void {
    const ia = this.ids[a] ?? 0;
    const ka = this.keys[a] ?? 0;
    this.ids[a] = this.ids[b] ?? 0;
    this.keys[a] = this.keys[b] ?? 0;
    this.ids[b] = ia;
    this.keys[b] = ka;
  }
}

const DIRS_X = Int8Array.of(1, -1, 0, 0, 1, 1, -1, -1);
const DIRS_Z = Int8Array.of(0, 0, 1, -1, 1, -1, 1, -1);
/** Most moves out of one nav cell: 8 directions x MAX_LAYERS landing layers. */
export const MAX_NAV_MOVES = 8 * MAX_LAYERS;

/** A rasterised walkable-surface grid: per column, the sorted heights of clear walkable layers. */
export interface NavGrid {
  cell: number;
  nx: number;
  nz: number;
  minX: number;
  minZ: number;
  columns: Column[];
  geometry: readonly ResolvedGeometry[];
  /** Layer count per column (index ix * nz + iz); mirrors `columns`. */
  layerCount: Uint8Array;
  /** Walkable heights, flat: (ix * nz + iz) * MAX_LAYERS + layer; mirrors `columns`. */
  layerHeights: Float64Array;
}

const cellCenterX = (grid: NavGrid, ix: number): number => grid.minX + (ix + 0.5) * grid.cell;
const cellCenterZ = (grid: NavGrid, iz: number): number => grid.minZ + (iz + 0.5) * grid.cell;
const encodeCell = (grid: NavGrid, ix: number, iz: number, layer: number): number => (ix * grid.nz + iz) * MAX_LAYERS + layer;
/** Id of layer `layer` of column (ix, iz). */
export const navCellId = encodeCell;
/** Upper bound (exclusive) of nav cell ids on `grid`. */
export const navCellCapacity = (grid: NavGrid): number => grid.nx * grid.nz * MAX_LAYERS;
function decodeCell(grid: NavGrid, id: number): [number, number, number] {
  const layer = id % MAX_LAYERS;
  const c = (id - layer) / MAX_LAYERS;
  return [Math.floor(c / grid.nz), c % grid.nz, layer];
}

/** World point (cell centre at the walkable height) of a nav cell id. */
export function navCellPoint(grid: NavGrid, id: number): Vec3 {
  const [ix, iz, layer] = decodeCell(grid, id);
  return [cellCenterX(grid, ix), grid.columns[ix * grid.nz + iz]?.heights[layer] ?? 0, cellCenterZ(grid, iz)];
}

/** Rasterised spans of one body on one grid layout (cached across door rounds). */
interface BodyRaster {
  layout: string;
  columns: Int32Array;
  tops: Float64Array;
  bottoms: Float64Array;
  walkable: Uint8Array;
}

const rasterCache = new WeakMap<ResolvedGeometry, BodyRaster>();

function rasterizeBody(g: ResolvedGeometry, minX: number, minZ: number, cell: number, nx: number, nz: number, layout: string): BodyRaster {
  const cached = rasterCache.get(g);
  if (cached !== undefined && cached.layout === layout) return cached;
  const cols: number[] = [];
  const tops: number[] = [];
  const bottoms: number[] = [];
  const walk: number[] = [];
  const mesh = meshProxyOf(g);
  if (mesh !== null) {
    // Closed capsule/torus/CSG meshes: every solid interval of the column is a span, so a
    // doorway leaves only the lintel overhead and the floor beneath stays walkable.
    for (const [key, list] of meshColumnSpans(mesh, minX, minZ, cell, nx, nz)) {
      for (const span of list) {
        cols.push(key);
        tops.push(span.top);
        bottoms.push(span.bottom);
        walk.push(span.topNormalY >= WALKABLE_COS ? 1 : 0);
      }
    }
  } else {
    const ix0 = Math.max(0, Math.floor((g.min[0] - minX) / cell));
    const ix1 = Math.min(nx - 1, Math.floor((g.max[0] - minX) / cell));
    const iz0 = Math.max(0, Math.floor((g.min[2] - minZ) / cell));
    const iz1 = Math.min(nz - 1, Math.floor((g.max[2] - minZ) / cell));
    for (let ix = ix0; ix <= ix1; ix++) {
      const x = minX + (ix + 0.5) * cell;
      for (let iz = iz0; iz <= iz1; iz++) {
        const s = topAt(g, x, minZ + (iz + 0.5) * cell);
        if (s === null) continue;
        cols.push(ix * nz + iz);
        tops.push(s.top);
        bottoms.push(s.bottom);
        walk.push(s.walkable ? 1 : 0);
      }
    }
  }
  const raster: BodyRaster = {
    layout,
    columns: Int32Array.from(cols),
    tops: Float64Array.from(tops),
    bottoms: Float64Array.from(bottoms),
    walkable: Uint8Array.from(walk),
  };
  rasterCache.set(g, raster);
  return raster;
}

const EMPTY_HEIGHTS: number[] = [];

/** Rasterises `geometry` into a nav grid whose bounds also cover `points`. */
export function buildNavGrid(geometry: readonly ResolvedGeometry[], points: readonly Vec3[]): NavGrid {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p[0]);
    maxX = Math.max(maxX, p[0]);
    minZ = Math.min(minZ, p[2]);
    maxZ = Math.max(maxZ, p[2]);
  }
  for (const g of geometry) {
    minX = Math.min(minX, g.min[0]);
    maxX = Math.max(maxX, g.max[0]);
    minZ = Math.min(minZ, g.min[2]);
    maxZ = Math.max(maxZ, g.max[2]);
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    maxX = 0;
    minZ = 0;
    maxZ = 0;
  }
  minX -= NAV_CELL_M;
  minZ -= NAV_CELL_M;
  maxX += NAV_CELL_M;
  maxZ += NAV_CELL_M;
  const cell = Math.max(NAV_CELL_M, (maxX - minX) / MAX_CELLS_PER_AXIS, (maxZ - minZ) / MAX_CELLS_PER_AXIS);
  const nx = Math.max(1, Math.ceil((maxX - minX) / cell));
  const nz = Math.max(1, Math.ceil((maxZ - minZ) / cell));
  const n = nx * nz;
  const layout = `${minX}|${minZ}|${cell}|${nx}|${nz}`;

  // Rasterise every body (cached per body object, so door rounds only redo the moved doors), then
  // bucket the spans per column in body order (a stable counting sort).
  const rasters = geometry.map((g) => rasterizeBody(g, minX, minZ, cell, nx, nz, layout));
  const start = new Int32Array(n + 1);
  let total = 0;
  for (const r of rasters) {
    total += r.columns.length;
    for (let k = 0; k < r.columns.length; k++) {
      const at = (r.columns[k] ?? 0) + 1;
      start[at] = (start[at] ?? 0) + 1;
    }
  }
  for (let c = 0; c < n; c++) start[c + 1] = (start[c + 1] ?? 0) + (start[c] ?? 0);
  const fill = start.slice(0, n);
  const top = new Float64Array(total);
  const bottom = new Float64Array(total);
  const walk = new Uint8Array(total);
  for (const r of rasters) {
    for (let k = 0; k < r.columns.length; k++) {
      const c = r.columns[k] ?? 0;
      const at = fill[c] ?? 0;
      fill[c] = at + 1;
      top[at] = r.tops[k] ?? 0;
      bottom[at] = r.bottoms[k] ?? 0;
      walk[at] = r.walkable[k] ?? 0;
    }
  }

  const columns: Column[] = new Array<Column>(n);
  const layerCount = new Uint8Array(n);
  const layerHeights = new Float64Array(n * MAX_LAYERS);
  const heights: number[] = [];
  for (let c = 0; c < n; c++) {
    const s0 = start[c] ?? 0;
    const s1 = start[c + 1] ?? 0;
    heights.length = 0;
    for (let s = s0; s < s1; s++) {
      if (walk[s] !== 1) continue;
      const st = top[s] ?? 0;
      let clear = true;
      for (let o = s0; o < s1; o++) {
        if (o === s) continue;
        if ((bottom[o] ?? 0) < st + NAV_CLEARANCE_M && (top[o] ?? 0) > st + 0.02) {
          clear = false;
          break;
        }
      }
      if (!clear) continue;
      let duplicate = false;
      for (const h of heights) {
        if (Math.abs(h - st) < 0.05) {
          duplicate = true;
          break;
        }
      }
      if (!duplicate) heights.push(st);
    }
    if (heights.length === 0) {
      columns[c] = { heights: EMPTY_HEIGHTS };
      continue;
    }
    heights.sort((a, b) => a - b);
    const kept = heights.slice(0, MAX_LAYERS);
    columns[c] = { heights: kept };
    layerCount[c] = kept.length;
    for (let l = 0; l < kept.length; l++) layerHeights[c * MAX_LAYERS + l] = kept[l] ?? 0;
  }
  return { cell, nx, nz, minX, minZ, columns, geometry, layerCount, layerHeights };
}

/** Nearest nav cell to `p` within 1 m horizontally whose height lies in [p.y - below, p.y + above]. */
export function locateNavCell(grid: NavGrid, p: Vec3, above: number, below: number): number | null {
  const { cell, nx, nz } = grid;
  const cx = Math.floor((p[0] - grid.minX) / cell);
  const cz = Math.floor((p[2] - grid.minZ) / cell);
  let best: number | null = null;
  let bestScore = Infinity;
  const radius = Math.ceil(1 / cell);
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dz = -radius; dz <= radius; dz++) {
      const ix = cx + dx;
      const iz = cz + dz;
      if (ix < 0 || iz < 0 || ix >= nx || iz >= nz) continue;
      const heights = grid.columns[ix * nz + iz]?.heights ?? [];
      for (let layer = 0; layer < heights.length; layer++) {
        const h = heights[layer] ?? 0;
        if (h > p[1] + above || h < p[1] - below) continue;
        const score = Math.hypot(dx * cell, dz * cell) + Math.abs(p[1] - h) * 0.1;
        if (score < bestScore) {
          bestScore = score;
          best = encodeCell(grid, ix, iz, layer);
        }
      }
    }
  }
  return best;
}

const JUMP_EPS: Vec3 = [1e-4, 1e-4, 1e-4];

/** Scratch state for the jump-clearance test (one per traversal, so traversals stay reentrant). */
interface JumpProbe {
  broadphase: Broadphase;
  candidates: number[];
  lo: Vec3;
  hi: Vec3;
  a: Vec3;
  delta: Vec3;
}

function jumpProbe(grid: NavGrid): JumpProbe {
  return { broadphase: broadphaseOf(grid.geometry), candidates: [], lo: [0, 0, 0], hi: [0, 0, 0], a: [0, 0, 0], delta: [0, 0, 0] };
}

/** A jump is blocked when a solid crosses the torso-height line between take-off and landing. */
function jumpBlocked(grid: NavGrid, probe: JumpProbe, ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
  const { a, delta, lo, hi } = probe;
  a[0] = ax;
  a[1] = ay;
  a[2] = az;
  delta[0] = bx - ax;
  delta[1] = by - ay;
  delta[2] = bz - az;
  lo[0] = Math.min(ax, bx);
  lo[1] = Math.min(ay, by);
  lo[2] = Math.min(az, bz);
  hi[0] = Math.max(ax, bx);
  hi[1] = Math.max(ay, by);
  hi[2] = Math.max(az, bz);
  const candidates = probe.broadphase.query(lo, hi, probe.candidates);
  for (const index of candidates) {
    const g = grid.geometry[index];
    if (g === undefined) continue;
    const boxT = segmentAabb(a, delta, add(g.min, JUMP_EPS), sub(g.max, JUMP_EPS));
    if (boxT === null) continue;
    const mesh = meshProxyOf(g);
    const t = mesh === null ? (g.node.kind === "terrain" ? terrainSegmentHit(g, a, delta) : boxT) : segmentMesh(a, delta, mesh);
    if (t !== null && t < 1) return true;
  }
  return false;
}

/**
 * Every walk / step / drop / gap-jump move out of nav cell `from`, written into `outTo` / `outCost`
 * (each at least MAX_NAV_MOVES long) in the canonical move order; returns the move count.
 */
function navMoves(grid: NavGrid, probe: JumpProbe, from: number, outTo: Int32Array, outCost: Float64Array): number {
  const { cell, nx, nz, layerCount, layerHeights } = grid;
  const maxJumpCells = Math.floor(NAV_JUMP_M / cell + 1e-9);
  const layer0 = from % MAX_LAYERS;
  const col = (from - layer0) / MAX_LAYERS;
  const ix = Math.floor(col / nz);
  const iz = col - ix * nz;
  const h = layerHeights[from] ?? 0;
  const cx = grid.minX + (ix + 0.5) * cell;
  const cz = grid.minZ + (iz + 0.5) * cell;
  let count = 0;
  for (let d = 0; d < 8; d++) {
    const dx = DIRS_X[d] ?? 0;
    const dz = DIRS_Z[d] ?? 0;
    const stepLen = Math.hypot(dx, dz) * cell;
    // Walk / step-up / drop-down to the adjacent column.
    const ax = ix + dx;
    const az = iz + dz;
    let adjacentSupport = false;
    if (ax >= 0 && az >= 0 && ax < nx && az < nz) {
      const c2 = ax * nz + az;
      const layers = layerCount[c2] ?? 0;
      for (let layer = 0; layer < layers; layer++) {
        const rise = (layerHeights[c2 * MAX_LAYERS + layer] ?? 0) - h;
        if (rise <= NAV_STEP_M && -rise <= NAV_MAX_DROP_M) {
          if (Math.abs(rise) <= NAV_STEP_M) adjacentSupport = true;
          outTo[count] = c2 * MAX_LAYERS + layer;
          outCost[count] = stepLen + Math.abs(rise);
          count++;
        }
      }
    }
    if (adjacentSupport) continue;
    // Gap jump: horizontal gaps up to 2.0 m with landing at most 0.5 m higher.
    for (let k = 2; k <= maxJumpCells; k++) {
      const jx = ix + dx * k;
      const jz = iz + dz * k;
      if (jx < 0 || jz < 0 || jx >= nx || jz >= nz) break;
      if (Math.hypot(dx * k, dz * k) * cell > NAV_JUMP_M + 1e-9) break;
      const cb = (ix + dx * (k - 1)) * nz + (iz + dz * (k - 1));
      const betweenLayers = layerCount[cb] ?? 0;
      let ceiling = false;
      for (let layer = 0; layer < betweenLayers; layer++) {
        const hb = layerHeights[cb * MAX_LAYERS + layer] ?? 0;
        if (hb > h + NAV_STEP_M && hb < h + NAV_CLEARANCE_M) {
          ceiling = true;
          break;
        }
      }
      if (ceiling) break;
      const cj = jx * nz + jz;
      const layers = layerCount[cj] ?? 0;
      let landed = false;
      for (let layer = 0; layer < layers; layer++) {
        const h2 = layerHeights[cj * MAX_LAYERS + layer] ?? 0;
        const rise = h2 - h;
        if (Math.abs(rise) > NAV_STEP_M) continue;
        const top = Math.max(h, h2) + JUMP_TORSO_M;
        if (jumpBlocked(grid, probe, cx, h + JUMP_TORSO_M, cz, grid.minX + (jx + 0.5) * cell, top, grid.minZ + (jz + 0.5) * cell)) continue;
        landed = true;
        outTo[count] = cj * MAX_LAYERS + layer;
        outCost[count] = Math.hypot(dx * k, dz * k) * cell * 1.5 + Math.abs(rise);
        count++;
      }
      if (landed) break;
    }
  }
  return count;
}

/** Calls `visit(to, cost)` for every walk / step / drop / gap-jump move out of nav cell `from`. */
export function forEachNavMove(grid: NavGrid, from: number, visit: (to: number, cost: number) => void): void {
  const to = new Int32Array(MAX_NAV_MOVES);
  const cost = new Float64Array(MAX_NAV_MOVES);
  const count = navMoves(grid, jumpProbe(grid), from, to, cost);
  for (let m = 0; m < count; m++) visit(to[m] ?? 0, cost[m] ?? 0);
}

/** Read-only set of nav cell ids, iterated in flood (visit) order. `Set<number>` satisfies it. */
export interface NavCellSet {
  readonly size: number;
  has(id: number): boolean;
  [Symbol.iterator](): Iterator<number>;
}

/** Flood-fill result: a visited bitmap plus the visit order (typed arrays, no per-cell allocation). */
export class NavReach implements NavCellSet {
  constructor(
    /** 1 for every reached cell id. */
    readonly visited: Uint8Array,
    /** Reached cell ids in visit order (`size` entries are used). */
    readonly order: Int32Array,
    readonly size: number,
  ) {}

  static empty(): NavReach {
    return new NavReach(new Uint8Array(0), new Int32Array(0), 0);
  }

  has(id: number): boolean {
    return id >= 0 && id < this.visited.length && this.visited[id] === 1;
  }

  *[Symbol.iterator](): Iterator<number> {
    for (let i = 0; i < this.size; i++) yield this.order[i] ?? 0;
  }
}

/** Every nav cell reachable from `start` (BFS over the same moves the A* uses), as typed arrays. */
export function floodNavCells(grid: NavGrid, start: number): NavReach {
  const capacity = navCellCapacity(grid);
  const visited = new Uint8Array(capacity);
  if (start < 0 || start >= capacity) return NavReach.empty();
  let queue = new Int32Array(Math.min(capacity, 1 << 16));
  const to = new Int32Array(MAX_NAV_MOVES);
  const cost = new Float64Array(MAX_NAV_MOVES);
  const probe = jumpProbe(grid);
  visited[start] = 1;
  queue[0] = start;
  let tail = 1;
  for (let head = 0; head < tail; head++) {
    const count = navMoves(grid, probe, queue[head] ?? 0, to, cost);
    for (let m = 0; m < count; m++) {
      const next = to[m] ?? 0;
      if (visited[next] === 1) continue;
      visited[next] = 1;
      if (tail === queue.length) {
        const grown = new Int32Array(Math.min(capacity, queue.length * 2));
        grown.set(queue);
        queue = grown;
      }
      queue[tail++] = next;
    }
  }
  return new NavReach(visited, queue, tail);
}

/** Every nav cell reachable from `start` (flood fill over the same moves the A* uses), in visit order. */
export function navReachableCells(grid: NavGrid, start: number): Set<number> {
  return new Set<number>(floodNavCells(grid, start));
}

/** Locates the spawn cell with the same tolerances as the E04 pass. */
export function locateSpawnCell(grid: NavGrid, spawn: Vec3): number | null {
  return locateNavCell(grid, spawn, NAV_STEP_M, 3);
}

/** Voxelised walkable-surface navigation with step-up and gap-jump A*. */
export function computeNavigation(
  resolved: ResolvedScene,
  spawn: SpawnNode,
  goal: GoalNode,
  geometry: readonly ResolvedGeometry[] = resolved.geometry,
): NavResult {
  return navigateOnGrid(buildNavGrid(geometry, [spawn.position, goal.position]), spawn, goal);
}

/** A* from `spawn` to `goal` over a prebuilt nav grid. */
export function navigateOnGrid(grid: NavGrid, spawn: SpawnNode, goal: GoalNode): NavResult {
  const cell = grid.cell;
  const pointOf = (id: number): Vec3 => navCellPoint(grid, id);
  const start = locateSpawnCell(grid, spawn.position);
  const cells = grid.nx * grid.nz;
  if (start === null) {
    return { reachable: false, pathLengthMeters: 0, waypoints: [], closestReachable: null, cells };
  }
  const goalReached = (id: number): boolean => {
    const p = pointOf(id);
    const horizontal = Math.hypot(p[0] - goal.position[0], p[2] - goal.position[2]);
    return horizontal <= goal.radius + cell * 0.75 && Math.abs(goal.position[1] - p[1]) <= 2.0;
  };
  const heuristic = (id: number): number => {
    const p = pointOf(id);
    return Math.hypot(p[0] - goal.position[0], p[2] - goal.position[2]);
  };

  const capacity = navCellCapacity(grid);
  const gScore = new Float64Array(capacity).fill(Infinity);
  const cameFrom = new Int32Array(capacity).fill(-1);
  const closed = new Uint8Array(capacity);
  const open = new MinHeap();
  const moveTo = new Int32Array(MAX_NAV_MOVES);
  const moveCost = new Float64Array(MAX_NAV_MOVES);
  const probe = jumpProbe(grid);
  gScore[start] = 0;
  open.push(start, heuristic(start));
  let found: number | null = null;
  let closest = start;
  let closestDist = Infinity;

  while (open.size > 0) {
    const current = open.pop();
    if (current === undefined) break;
    if (closed[current] === 1) continue;
    closed[current] = 1;
    const cp = pointOf(current);
    const gd = Math.hypot(cp[0] - goal.position[0], cp[1] - goal.position[1], cp[2] - goal.position[2]);
    if (gd < closestDist) {
      closestDist = gd;
      closest = current;
    }
    if (goalReached(current)) {
      found = current;
      break;
    }
    const base = gScore[current] ?? Infinity;
    const count = navMoves(grid, probe, current, moveTo, moveCost);
    for (let m = 0; m < count; m++) {
      const to = moveTo[m] ?? 0;
      if (closed[to] === 1) continue;
      const tentative = base + (moveCost[m] ?? 0);
      if (tentative < (gScore[to] ?? Infinity)) {
        gScore[to] = tentative;
        cameFrom[to] = current;
        open.push(to, tentative + heuristic(to));
      }
    }
  }

  const closestPoint = pointOf(closest);
  if (found === null) {
    return { reachable: false, pathLengthMeters: 0, waypoints: [], closestReachable: roundVec(closestPoint), cells };
  }

  const raw: Vec3[] = [];
  let cursor = found;
  while (cursor >= 0) {
    raw.push(pointOf(cursor));
    cursor = cameFrom[cursor] ?? -1;
  }
  raw.reverse();
  // Smooth: drop interior points that continue the same heading on the same slope.
  const waypoints: Vec3[] = [];
  for (let i = 0; i < raw.length; i++) {
    const p = raw[i];
    if (p === undefined) continue;
    const prev = waypoints[waypoints.length - 1];
    const next = raw[i + 1];
    if (prev !== undefined && next !== undefined) {
      const d1: Vec3 = [p[0] - prev[0], p[1] - prev[1], p[2] - prev[2]];
      const d2: Vec3 = [next[0] - p[0], next[1] - p[1], next[2] - p[2]];
      const l1 = Math.hypot(d1[0], d1[1], d1[2]);
      const l2 = Math.hypot(d2[0], d2[1], d2[2]);
      if (l1 > 0 && l2 > 0 && dot(d1, d2) / (l1 * l2) > 0.9995) continue;
    }
    waypoints.push(roundVec(p));
  }
  let pathLength = 0;
  for (let i = 1; i < waypoints.length; i++) {
    const a = waypoints[i - 1];
    const b = waypoints[i];
    if (a !== undefined && b !== undefined) pathLength += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  }
  return {
    reachable: true,
    pathLengthMeters: round6(pathLength),
    waypoints,
    closestReachable: roundVec(closestPoint),
    cells,
  };
}

export function findSpawnGoal(resolved: ResolvedScene): { spawn: SpawnNode; goal: GoalNode } | null {
  const spawn = resolved.scene.nodes.find((n): n is SpawnNode => n.kind === "spawn");
  const goal = resolved.scene.nodes.find((n): n is GoalNode => n.kind === "goal");
  return spawn !== undefined && goal !== undefined ? { spawn, goal } : null;
}

/**
 * Pass 4 (E04_UNREACHABLE_GOAL). Game scenes pass the progression grid: terrain-following, with
 * every door the reachable keys unlock in its open pose and every other door closed.
 */
export function passNavmesh(resolved: ResolvedScene, grid?: NavGrid): { diagnostics: SpatialDiagnostic[]; navPath: Vec3[]; cells: number } {
  const pair = findSpawnGoal(resolved);
  if (pair === null) return { diagnostics: [], navPath: [], cells: 0 };
  const nav = grid === undefined ? computeNavigation(resolved, pair.spawn, pair.goal) : navigateOnGrid(grid, pair.spawn, pair.goal);
  if (nav.reachable) return { diagnostics: [], navPath: nav.waypoints, cells: nav.cells };
  const closest = nav.closestReachable;
  const diagnostic: SpatialDiagnostic = {
    code: "E04_UNREACHABLE_GOAL",
    severity: "error",
    nodeId: pair.goal.id,
    relatedNodeId: pair.spawn.id,
    message:
      closest === null
        ? `Spawn "${pair.spawn.id}" is not standing on any walkable surface`
        : `Goal "${pair.goal.id}" is unreachable from "${pair.spawn.id}" (closest reachable point [${closest.map((v) => v.toFixed(2)).join(", ")}])`,
    metrics:
      closest === null
        ? { navCells: nav.cells }
        : {
            closestX: closest[0],
            closestY: closest[1],
            closestZ: closest[2],
            distanceToGoal: round6(Math.hypot(closest[0] - pair.goal.position[0], closest[1] - pair.goal.position[1], closest[2] - pair.goal.position[2])),
            navCells: nav.cells,
          },
  };
  if (closest !== null) {
    diagnostic.suggestedFix = {
      nodeId: pair.goal.id,
      patch: { position: roundVec([closest[0], closest[1] + 1, closest[2]]) },
      rationale: `Move goal "${pair.goal.id}" onto the closest reachable walkable surface (step-ups <= ${NAV_STEP_M} m, gaps <= ${NAV_JUMP_M} m).`,
    };
  }
  return { diagnostics: [diagnostic], navPath: [], cells: nav.cells };
}

/** Solid vertical intervals of body `g` in the column through world (x, z), with walkable flags. */
export function columnSurfaces(g: ResolvedGeometry, x: number, z: number): { top: number; bottom: number; walkable: boolean }[] {
  if (x < g.min[0] || x > g.max[0] || z < g.min[2] || z > g.max[2]) return [];
  const mesh = meshProxyOf(g);
  if (mesh !== null) {
    const size = 0.01;
    const spans = meshColumnSpans(mesh, x - size / 2, z - size / 2, size, 1, 1).get(0) ?? [];
    return spans.map((s) => ({ top: s.top, bottom: s.bottom, walkable: s.topNormalY >= WALKABLE_COS }));
  }
  const s = topAt(g, x, z);
  return s === null ? [] : [s];
}
