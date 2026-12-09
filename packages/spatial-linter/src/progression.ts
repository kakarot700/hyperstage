import { add, normalize, orientedHalfExtents, quatMultiply, rotateVec, sub } from "@hyperstage/core";
import type {
  DoorEntity,
  EnemyEntity,
  GameEntitySpec,
  GoalNode,
  PickupEntity,
  Quat,
  ResolvedGeometry,
  ResolvedScene,
  SpawnNode,
  Vec3,
} from "@hyperstage/core";
import { NavReach, buildNavGrid, floodNavCells, locateSpawnCell, navCellId, navCellPoint } from "./pass-navmesh.js";
import type { NavCellSet, NavGrid } from "./pass-navmesh.js";

/** A key pickup counts as collectable when it floats at most this high above a reachable walkable cell. */
export const KEY_REACH_ABOVE_M = 2.2;
/** ...and at most this far below it. */
export const KEY_REACH_BELOW_M = 0.6;
/** Extra horizontal reach beyond the pickup's collection radius (player capsule radius + slack). */
export const KEY_REACH_SLACK_M = 0.5;
/** An enemy can be engaged (and its drop collected) from a reachable cell within this horizontal distance. */
export const ENEMY_ENGAGE_M = 3;
/** ...and within this vertical band around the enemy's centre. */
export const ENEMY_ENGAGE_HEIGHT_M = 4;
/** A key moved by the auto-fixer floats this high above the walkable cell it lands on. */
export const KEY_FLOAT_M = 1;

export interface KeyStatus {
  pickup: PickupEntity;
  value: number;
  reachable: boolean;
  /** Set when the key is an enemy drop: it is collectable when this enemy can be engaged. */
  droppedBy: EnemyEntity | null;
}

export interface Progression {
  /** Player start (player.spawnId, else the first spawn node); null when the scene has none. */
  spawn: SpawnNode | null;
  /** Nav state with doors closed (before any key is collected). */
  initialGrid: NavGrid;
  initialReach: NavReach;
  /** Nav state with every door the reachable keys unlock opened. */
  grid: NavGrid;
  reach: NavReach;
  geometry: ResolvedGeometry[];
  openedDoors: string[];
  keys: KeyStatus[];
  keysAvailable: number;
  keysRequired: number;
  doors: DoorEntity[];
}

function quatFromAxisAngle(axis: Vec3, angleRad: number): Quat {
  const k = normalize(axis);
  const s = Math.sin(angleRad / 2);
  return [k[0] * s, k[1] * s, k[2] * s, Math.cos(angleRad / 2)];
}

/** The door's body in its fully open pose (hinge rotation about the pivot, then slide). */
export function openDoorGeometry(g: ResolvedGeometry, door: DoorEntity): ResolvedGeometry {
  let center: Vec3 = g.center;
  let quaternion: Quat = g.quaternion;
  if (door.hinge !== undefined) {
    const q = quatFromAxisAngle(door.hinge.axis, (door.hinge.angleDeg * Math.PI) / 180);
    center = add(door.hinge.pivot, rotateVec(q, sub(g.center, door.hinge.pivot)));
    quaternion = quatMultiply(q, g.quaternion);
  }
  if (door.slide !== undefined) center = add(center, door.slide);
  const halfExtents = orientedHalfExtents(quaternion, g.localHalf);
  return { ...g, center, quaternion, halfExtents, min: sub(center, halfExtents), max: add(center, halfExtents) };
}

function keyValue(pickup: PickupEntity): number {
  return Math.round(pickup.value ?? 1);
}

/** True when some reachable cell lies within `horizontal` of `p` and `p` is in [h - below, h + above] of it. */
export function reachableNear(grid: NavGrid, reach: NavCellSet, p: Vec3, horizontal: number, above: number, below: number): boolean {
  const { cell, nx, nz } = grid;
  const span = Math.ceil(horizontal / cell) + 1;
  const cx = Math.floor((p[0] - grid.minX) / cell);
  const cz = Math.floor((p[2] - grid.minZ) / cell);
  for (let ix = Math.max(0, cx - span); ix <= Math.min(nx - 1, cx + span); ix++) {
    for (let iz = Math.max(0, cz - span); iz <= Math.min(nz - 1, cz + span); iz++) {
      const x = grid.minX + (ix + 0.5) * cell;
      const z = grid.minZ + (iz + 0.5) * cell;
      if (Math.hypot(x - p[0], z - p[2]) > horizontal) continue;
      const heights = grid.columns[ix * nz + iz]?.heights ?? [];
      for (let layer = 0; layer < heights.length; layer++) {
        const h = heights[layer] ?? 0;
        if (p[1] - h > above || h - p[1] > below) continue;
        if (reach.has(navCellId(grid, ix, iz, layer))) return true;
      }
    }
  }
  return false;
}

/** Most candidate cells `nearestReachablePoint` tests against its `accept` predicate. */
export const NEAREST_CANDIDATE_LIMIT = 4096;

/**
 * The reachable cell closest to `p` (horizontal distance + half the height difference) that
 * `accept` admits; ties keep the earlier cell in flood order, so the result is deterministic.
 */
export function nearestReachablePoint(grid: NavGrid, reach: NavCellSet, p: Vec3, accept: (q: Vec3) => boolean = () => true): Vec3 | null {
  const ids: number[] = [];
  const scoreList: number[] = [];
  for (const id of reach) {
    const q = navCellPoint(grid, id);
    ids.push(id);
    scoreList.push(Math.hypot(q[0] - p[0], q[2] - p[2]) + Math.abs(q[1] - p[1]) * 0.5);
  }
  const n = ids.length;
  if (n === 0) return null;
  const scores = Float64Array.from(scoreList);
  // Only the NEAREST_CANDIDATE_LIMIT best cells are ever tested: find the score of the limit-th
  // best (O(n) selection), keep every cell at or under it, and sort just those by (score, order).
  const limit = Math.min(n, NEAREST_CANDIDATE_LIMIT);
  const threshold = limit === n ? Infinity : kthSmallest(scores.slice(), limit - 1);
  const keep: number[] = [];
  for (let i = 0; i < n; i++) if ((scores[i] ?? Infinity) <= threshold) keep.push(i);
  keep.sort((a, b) => (scores[a] ?? 0) - (scores[b] ?? 0) || a - b);
  const tested = Math.min(keep.length, limit);
  for (let k = 0; k < tested; k++) {
    const q = navCellPoint(grid, ids[keep[k] ?? 0] ?? 0);
    if (accept(q)) return q;
  }
  return null;
}

/** The k-th smallest value (0-based) of `values` (reorders it in place; Hoare quickselect). */
function kthSmallest(values: Float64Array, k: number): number {
  let lo = 0;
  let hi = values.length - 1;
  while (lo < hi) {
    const pivot = values[(lo + hi) >> 1] ?? 0;
    let i = lo;
    let j = hi;
    while (i <= j) {
      while ((values[i] ?? 0) < pivot) i++;
      while ((values[j] ?? 0) > pivot) j--;
      if (i <= j) {
        const t = values[i] ?? 0;
        values[i] = values[j] ?? 0;
        values[j] = t;
        i++;
        j--;
      }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else return values[k] ?? 0;
  }
  return values[k] ?? 0;
}

function keyReachable(grid: NavGrid, reach: NavCellSet, key: KeyStatus): boolean {
  if (key.droppedBy !== null) {
    return reachableNear(grid, reach, key.droppedBy.position, ENEMY_ENGAGE_M, ENEMY_ENGAGE_HEIGHT_M, ENEMY_ENGAGE_HEIGHT_M);
  }
  const radius = key.pickup.radius ?? 0.6;
  return reachableNear(grid, reach, key.pickup.position, radius + KEY_REACH_SLACK_M, KEY_REACH_ABOVE_M, KEY_REACH_BELOW_M);
}

export function playerSpawn(resolved: ResolvedScene): SpawnNode | null {
  const spawns = resolved.scene.nodes.filter((n): n is SpawnNode => n.kind === "spawn");
  const wanted = resolved.scene.player?.spawnId;
  return spawns.find((s) => s.id === wanted) ?? spawns[0] ?? null;
}

/** True when the scene declares gameplay (a player or game entities). */
export function isGameplayScene(resolved: ResolvedScene): boolean {
  return resolved.scene.player !== undefined || (resolved.scene.entities ?? []).length > 0;
}

/**
 * Key / door progression on the nav grid: doors start closed; every pass collects the keys the
 * player can reach, opens each door whose requiredKeys that total covers, and re-floods, until
 * no further door opens. Deterministic (entity order, BFS visit order).
 */
export function analyzeProgression(resolved: ResolvedScene): Progression {
  const entities: GameEntitySpec[] = resolved.scene.entities ?? [];
  const doors = entities.filter((e): e is DoorEntity => e.kind === "door");
  const enemies = entities.filter((e): e is EnemyEntity => e.kind === "enemy");
  const goals = resolved.scene.nodes.filter((n): n is GoalNode => n.kind === "goal");
  const spawn = playerSpawn(resolved);
  const keys: KeyStatus[] = entities
    .filter((e): e is PickupEntity => e.kind === "pickup" && e.item === "key")
    .map((pickup) => ({
      pickup,
      value: keyValue(pickup),
      reachable: false,
      droppedBy: enemies.find((enemy) => enemy.dropItemId === pickup.id) ?? null,
    }));
  const points: Vec3[] = [
    ...resolved.scene.nodes.flatMap((n): Vec3[] => (n.kind === "spawn" || n.kind === "goal" ? [n.position] : [])),
    ...entities.filter((e): e is Exclude<GameEntitySpec, DoorEntity> => e.kind !== "door").map((e) => e.position),
  ];
  const keysRequired = Math.max(0, ...doors.map((d) => d.requiredKeys), ...goals.map((g) => g.requiredKeys ?? 0));

  let geometry: ResolvedGeometry[] = [...resolved.geometry];
  const opened = new Set<string>();
  const openedDoors: string[] = [];
  for (const door of doors) {
    if (door.requiredKeys <= 0) {
      opened.add(door.id);
      openedDoors.push(door.id);
    }
  }
  const applyDoors = (): void => {
    geometry = resolved.geometry.map((g) => {
      const door = doors.find((d) => d.nodeId === g.id && opened.has(d.id));
      return door === undefined ? g : openDoorGeometry(g, door);
    });
  };
  applyDoors();

  const flood = (grid: NavGrid): NavReach => {
    if (spawn === null) return NavReach.empty();
    const start = locateSpawnCell(grid, spawn.position);
    return start === null ? NavReach.empty() : floodNavCells(grid, start);
  };
  let grid = buildNavGrid(geometry, points);
  let reach = flood(grid);
  const initialGrid = grid;
  const initialReach = reach;
  let keysAvailable = 0;
  for (let pass = 0; pass <= doors.length; pass++) {
    keysAvailable = 0;
    for (const key of keys) {
      if (!key.reachable) key.reachable = keyReachable(grid, reach, key);
      if (key.reachable) keysAvailable += key.value;
    }
    const unlock = doors.filter((d) => !opened.has(d.id) && d.requiredKeys <= keysAvailable);
    if (unlock.length === 0) break;
    for (const door of unlock) {
      opened.add(door.id);
      openedDoors.push(door.id);
    }
    applyDoors();
    grid = buildNavGrid(geometry, points);
    reach = flood(grid);
  }
  return { spawn, initialGrid, initialReach, grid, reach, geometry, openedDoors, keys, keysAvailable, keysRequired, doors };
}
