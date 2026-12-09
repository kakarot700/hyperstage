/**
 * v3.2 deterministic big-level generator. `generateBigLevel({ seed, scale })` composes a terrain
 * world of `scale x scale` districts (40 m each) built from prefab instances (pillars, walls),
 * plazas with stairs and dynamic crates, towers, key gates with sliding doors, and a ring of
 * enemies, pickups, checkpoints and hazards around every district. The layout keeps every solid
 * clear of every other (flush contacts only) and every entity on open terrain, so the result is
 * schema-valid and lint-clean (E01-E06) by construction.
 */
import type { GameEntitySpec, MaterialSpec, PlayerSpec, SceneAST, SceneNode, TerrainShape, Vec3 } from "./schema.js";
import { terrainHeightfield, terrainLocalHeightAt } from "./terrain.js";
import type { TerrainHeightfield } from "./terrain.js";

export interface BigLevelOptions {
  /** Layout seed (integer, default 1). The same seed and scale always give the same scene. */
  seed?: number;
  /** Districts per side (1..12, default 10). The world is 40 m x scale on each side. */
  scale?: number;
  /** Scene name (default "Big Level s<scale>"). */
  name?: string;
  /** Sky colour (default a dusk blue). */
  skyColor?: string;
}

/** Metres per district side. */
export const BIG_LEVEL_DISTRICT_M = 40;
export const BIG_LEVEL_MIN_SCALE = 1;
export const BIG_LEVEL_MAX_SCALE = 12;
/** Radius of the ring of entity slots around each district's centre feature. */
const SLOT_RADIUS = 16;

type DistrictKind = "plaza" | "colonnade" | "ruins" | "gatehouse" | "tower";
const DISTRICT_KINDS: readonly DistrictKind[] = ["plaza", "colonnade", "ruins", "tower"];

const STONE: MaterialSpec = { color: "#a7a296", roughness: 0.9, metalness: 0.04 };
const STONE_DARK: MaterialSpec = { color: "#5d5a54", roughness: 0.95, metalness: 0.04 };
const SANDSTONE: MaterialSpec = { color: "#c7a77a", roughness: 0.88, metalness: 0.02 };
const GRASS: MaterialSpec = { color: "#5f7d4a", roughness: 0.97, metalness: 0 };
const CRATE: MaterialSpec = { color: "#9a6b3c", roughness: 0.8, metalness: 0.02 };
const DOOR: MaterialSpec = { color: "#3c6e9e", roughness: 0.45, metalness: 0.6, emissive: "#1f6fd1", emissiveIntensity: 0.6 };
const LAVA: MaterialSpec = { color: "#ff4d00", roughness: 0.6, metalness: 0, emissive: "#ff3300", emissiveIntensity: 2 };

const fixed = { body: "static" as const };
const r4 = (value: number): number => Number(value.toFixed(4));
const v3 = (x: number, y: number, z: number): Vec3 => [r4(x), r4(y), r4(z)];

/** mulberry32: tiny deterministic PRNG (same sequence in every JS engine). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Rect {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

/** Exact min / max of the piecewise-linear terrain surface over an axis-aligned world rectangle. */
function groundRange(field: TerrainHeightfield, rect: Rect): { min: number; max: number } {
  const cellX = field.width / field.resolution;
  const cellZ = field.depth / field.resolution;
  const xs = new Set<number>([rect.x0, rect.x1]);
  const zs = new Set<number>([rect.z0, rect.z1]);
  for (let gx = Math.ceil((rect.x0 + field.width / 2) / cellX); gx * cellX - field.width / 2 < rect.x1; gx++) xs.add(gx * cellX - field.width / 2);
  for (let gz = Math.ceil((rect.z0 + field.depth / 2) / cellZ); gz * cellZ - field.depth / 2 < rect.z1; gz++) zs.add(gz * cellZ - field.depth / 2);
  // Extremes of a triangulated surface lie on vertices or on the rectangle's boundary: sample the
  // grid-line crossings plus a fine walk along the boundary and the cell diagonals' crossings.
  let min = Infinity;
  let max = -Infinity;
  const visit = (x: number, z: number): void => {
    const h = terrainLocalHeightAt(field, x, z);
    if (h < min) min = h;
    if (h > max) max = h;
  };
  for (const x of xs) for (const z of zs) visit(x, z);
  const steps = 16;
  for (let i = 0; i <= steps; i++) {
    const fx = rect.x0 + ((rect.x1 - rect.x0) * i) / steps;
    const fz = rect.z0 + ((rect.z1 - rect.z0) * i) / steps;
    visit(fx, rect.z0);
    visit(fx, rect.z1);
    visit(rect.x0, fz);
    visit(rect.x1, fz);
  }
  return { min, max };
}

/** District-local frame: centre (cx, cz) and a yaw of `turns` x 90 degrees. */
interface Frame {
  cx: number;
  cz: number;
  turns: number;
}

function toWorld(f: Frame, x: number, z: number): [number, number] {
  switch (f.turns & 3) {
    case 1:
      return [f.cx + z, f.cz - x];
    case 2:
      return [f.cx - x, f.cz - z];
    case 3:
      return [f.cx - z, f.cz + x];
    default:
      return [f.cx + x, f.cz + z];
  }
}

/** World rectangle covered by a local box footprint centred at (x, z) with half sizes (hx, hz). */
function worldRect(f: Frame, x: number, z: number, hx: number, hz: number): Rect {
  const [wx, wz] = toWorld(f, x, z);
  const odd = (f.turns & 1) === 1;
  const ax = odd ? hz : hx;
  const az = odd ? hx : hz;
  return { x0: wx - ax, z0: wz - az, x1: wx + ax, z1: wz + az };
}

/** World size of a local box size under the frame's yaw. */
function worldSize(f: Frame, size: Vec3): Vec3 {
  return (f.turns & 1) === 1 ? [size[2], size[1], size[0]] : [size[0], size[1], size[2]];
}

/** Big-level builder state. */
interface Builder {
  field: TerrainHeightfield;
  nodes: SceneNode[];
  entities: GameEntitySpec[];
  random: () => number;
}

const PILLAR_HALF = 0.65;

function addPillar(b: Builder, f: Frame, id: string, x: number, z: number): void {
  const rect = worldRect(f, x, z, PILLAR_HALF, PILLAR_HALF);
  const g = groundRange(b.field, rect);
  const [wx, wz] = toWorld(f, x, z);
  b.nodes.push({ kind: "instance", id, prefab: "pillar", position: v3(wx, g.min - 0.1, wz), rotationDeg: [0, ((f.turns & 3) * 90) % 360, 0] });
}

const WALL_HALF_LENGTH = 3.2;
const WALL_HALF_THICK = 0.5;

/** Wall prefab segment along local X (`alongZ` turns it along local Z). Returns the base height used. */
function addWall(b: Builder, f: Frame, id: string, x: number, z: number, alongZ: boolean, base?: number): number {
  const hx = alongZ ? WALL_HALF_THICK : WALL_HALF_LENGTH;
  const hz = alongZ ? WALL_HALF_LENGTH : WALL_HALF_THICK;
  const g = groundRange(b.field, worldRect(f, x, z, hx, hz));
  const y = base ?? g.min - 0.3;
  const [wx, wz] = toWorld(f, x, z);
  const yaw = (((f.turns & 3) + (alongZ ? 1 : 0)) * 90) % 360;
  b.nodes.push({ kind: "instance", id, prefab: "wall", position: v3(wx, y, wz), rotationDeg: [0, yaw, 0] });
  return y;
}

function addBox(b: Builder, f: Frame, id: string, x: number, z: number, size: Vec3, bottom: number, top: number, material: MaterialSpec): void {
  const [wx, wz] = toWorld(f, x, z);
  const s = worldSize(f, size);
  b.nodes.push({
    id,
    kind: "box",
    size: [r4(s[0]), r4(top - bottom), r4(s[2])],
    position: v3(wx, (bottom + top) / 2, wz),
    material,
    physics: fixed,
  });
}

/** Plaza: a raised 10 x 10 m deck with stairs, four corner pillars and dynamic crates on top. */
function plaza(b: Builder, f: Frame, id: string): void {
  const deck = groundRange(b.field, worldRect(f, 0, 0, 5, 5));
  const approach = groundRange(b.field, worldRect(f, 0, 7.5, 1.5, 2.5));
  const top = Math.ceil((Math.max(deck.max, approach.max) + 1.2) * 10) / 10;
  addBox(b, f, `${id}-deck`, 0, 0, [10, 1, 10], deck.min - 0.4, top, SANDSTONE);
  // Stairs down the local +Z side: 0.4 m rise, 0.8 m run, each step flush against the previous one.
  for (let k = 1; k <= 6; k++) {
    const z0 = 5 + 0.8 * (k - 1);
    const stepTop = top - 0.4 * k;
    const under = groundRange(b.field, worldRect(f, 0, z0 + 0.4, 1.5, 0.4));
    if (stepTop <= under.min + 0.05) break;
    addBox(b, f, `${id}-step-${k}`, 0, z0 + 0.4, [3, 1, 0.8], under.min - 0.3, stepTop, STONE);
    const next = groundRange(b.field, worldRect(f, 0, z0 + 1.2, 1.5, 0.4));
    if (stepTop - next.min <= 0.45) break;
  }
  for (const [i, [px, pz]] of ([[-7.5, -7.5], [7.5, -7.5], [-7.5, 7.5], [7.5, 7.5]] as [number, number][]).entries()) {
    addPillar(b, f, `${id}-pillar-${i + 1}`, px, pz);
  }
  const crateSpots: [number, number][] = [[-3, -3], [3, -3], [-3, 1.5], [2.5, 2]];
  for (const [i, [px, pz]] of crateSpots.entries()) {
    const [wx, wz] = toWorld(f, px, pz);
    b.nodes.push({
      id: `${id}-crate-${i + 1}`,
      kind: "box",
      size: [1, 1, 1],
      position: v3(wx, top + 0.5 + 0.002, wz),
      material: CRATE,
      physics: { body: "dynamic", mass: 20, friction: 0.9 },
    });
  }
}

/** Colonnade: two rows of five pillars. */
function colonnade(b: Builder, f: Frame, id: string): void {
  let n = 0;
  for (const px of [-4, 4]) {
    for (const pz of [-9, -4.5, 0, 4.5, 9]) addPillar(b, f, `${id}-pillar-${++n}`, px, pz);
  }
}

/** Stacked three-tier tower (flush static boxes). */
function tower(b: Builder, f: Frame, id: string, x: number, z: number): void {
  const g = groundRange(b.field, worldRect(f, x, z, 1.5, 1.5));
  const t1 = g.max + 2.5;
  addBox(b, f, `${id}-tier-1`, x, z, [3, 1, 3], g.min - 0.3, t1, STONE_DARK);
  addBox(b, f, `${id}-tier-2`, x, z, [2.2, 1, 2.2], t1, t1 + 2, STONE);
  addBox(b, f, `${id}-tier-3`, x, z, [1.4, 1, 1.4], t1 + 2, t1 + 3.4, SANDSTONE);
}

/** Ruins: a square of four wall segments with open corners around a tower. */
function ruins(b: Builder, f: Frame, id: string): void {
  addWall(b, f, `${id}-wall-n`, 0, -8, false);
  addWall(b, f, `${id}-wall-s`, 0, 8, false);
  addWall(b, f, `${id}-wall-w`, -8, 0, true);
  addWall(b, f, `${id}-wall-e`, 8, 0, true);
  tower(b, f, `${id}-tower`, 0, 0);
}

/** Tower district: a central tower ringed by four pillars. */
function towerDistrict(b: Builder, f: Frame, id: string): void {
  tower(b, f, `${id}-tower`, 0, 0);
  for (const [i, [px, pz]] of ([[-6, -6], [6, -6], [-6, 6], [6, 6]] as [number, number][]).entries()) addPillar(b, f, `${id}-pillar-${i + 1}`, px, pz);
}

/** Gatehouse: two wall segments around a sliding key door, flanked by pillars. */
function gatehouse(b: Builder, f: Frame, id: string, requiredKeys: number): void {
  const span = groundRange(b.field, worldRect(f, 0, 0, 8, WALL_HALF_THICK));
  const base = span.min - 0.3;
  addWall(b, f, `${id}-wall-w`, -4.75, 0, false, base);
  addWall(b, f, `${id}-wall-e`, 4.75, 0, false, base);
  const doorTop = Math.max(base + 4, span.max + 2.6);
  addBox(b, f, `${id}-door`, 0, 0, [3, 1, 0.4], base, doorTop, DOOR);
  const doorNode = b.nodes[b.nodes.length - 1];
  if (doorNode !== undefined && doorNode.kind === "box") doorNode.physics = { body: "kinematic", friction: 0.8 };
  b.entities.push({ kind: "door", id: `${id}-gate`, nodeId: `${id}-door`, requiredKeys, slide: [0, r4(doorTop - base + 0.2), 0], openSeconds: 1.6 });
  for (const [i, [px, pz]] of ([[-6, -5], [6, -5], [-6, 5], [6, 5]] as [number, number][]).entries()) addPillar(b, f, `${id}-pillar-${i + 1}`, px, pz);
}

/** World position of ring slot `slot` (0..7) of a district, `lift` metres above the terrain under a footprint of half size `half`. */
function slotPoint(b: Builder, f: Frame, slot: number, lift: number, half: number): Vec3 {
  const angle = (slot * Math.PI) / 4;
  const [wx, wz] = toWorld(f, Math.cos(angle) * SLOT_RADIUS, Math.sin(angle) * SLOT_RADIUS);
  const g = groundRange(b.field, { x0: wx - half, z0: wz - half, x1: wx + half, z1: wz + half });
  return v3(wx, g.max + lift, wz);
}

export function bigLevelScale(options: BigLevelOptions = {}): number {
  const raw = Math.round(options.scale ?? 10);
  return Math.min(BIG_LEVEL_MAX_SCALE, Math.max(BIG_LEVEL_MIN_SCALE, Number.isFinite(raw) ? raw : 10));
}

/** Generates a deterministic, lint-clean, playable big level. */
export function generateBigLevel(options: BigLevelOptions = {}): SceneAST {
  const scale = bigLevelScale(options);
  const seed = Math.abs(Math.floor(options.seed ?? 1)) % 2147483647;
  const random = rng(seed * 7919 + scale);
  const world = BIG_LEVEL_DISTRICT_M * scale;
  const terrain: TerrainShape = {
    kind: "terrain",
    size: [world, r4(3 + 0.5 * scale), world],
    seed: (seed * 104729 + 17) % 2147483647,
    roughness: 0.4,
    resolution: Math.min(128, Math.max(8, Math.round(12.8 * scale))),
  };
  const field = terrainHeightfield(terrain);
  const b: Builder = { field, nodes: [], entities: [], random };
  b.nodes.push({ id: "terrain", ...terrain, position: [0, 0, 0], material: GRASS, physics: fixed });

  const keyCount = Math.max(3, scale);
  const doorCount = Math.max(1, Math.round(scale * 1.2));
  const districts = scale * scale;
  const last = districts - 1;
  // Spread the gatehouses and the key holders evenly over the district sequence (never the first or last).
  const pick = (count: number, offset: number): Set<number> => {
    const out = new Set<number>();
    if (districts <= 2) return out;
    for (let i = 0; i < count; i++) out.add(1 + ((Math.floor(((i + offset) * (districts - 2)) / count) + i) % (districts - 2)));
    return out;
  };
  const gateDistricts = pick(doorCount, 0.5);
  const keyDistricts = [...pick(keyCount, 0.25)];
  while (keyDistricts.length < keyCount) keyDistricts.push(keyDistricts.length % districts);
  const keyAt = new Map<number, number>();
  for (const d of keyDistricts) keyAt.set(d, (keyAt.get(d) ?? 0) + 1);
  let keysPlaced = 0;
  let doorsPlaced = 0;

  for (let d = 0; d < districts; d++) {
    const ix = d % scale;
    const iz = Math.floor(d / scale);
    const f: Frame = {
      cx: -world / 2 + BIG_LEVEL_DISTRICT_M * (ix + 0.5),
      cz: -world / 2 + BIG_LEVEL_DISTRICT_M * (iz + 0.5),
      turns: Math.floor(random() * 4),
    };
    const id = `d${ix}-${iz}`;
    if (gateDistricts.has(d) && doorsPlaced < doorCount) {
      doorsPlaced += 1;
      gatehouse(b, f, id, 1 + ((doorsPlaced - 1) % keyCount));
    } else {
      const kind = DISTRICT_KINDS[Math.floor(random() * DISTRICT_KINDS.length)] ?? "plaza";
      if (kind === "plaza") plaza(b, f, id);
      else if (kind === "colonnade") colonnade(b, f, id);
      else if (kind === "ruins") ruins(b, f, id);
      else towerDistrict(b, f, id);
    }

    // Ring slots: 0 / 4 enemies, 1 / 6 coins, 2 spawn | goal | checkpoint, 3 health, 5 key, 7 hazard.
    if (d === 0) b.nodes.push({ id: "spawn", kind: "spawn", position: slotPoint(b, f, 2, 0.05, 0.4) });
    else if (d === last) b.nodes.push({ id: "summit-goal", kind: "goal", position: slotPoint(b, f, 2, 1.2, 1.5), radius: 1.5, requiredKeys: keyCount });
    else if (d % 9 === 4) b.entities.push({ kind: "checkpoint", id: `${id}-checkpoint`, position: slotPoint(b, f, 2, 0.9, 1.6), radius: 1.6 });

    const keysHere = keyAt.get(d) ?? 0;
    let dropKey: string | undefined;
    for (let k = 0; k < keysHere && keysPlaced < keyCount; k++) {
      keysPlaced += 1;
      const keyId = `${id}-key-${k + 1}`;
      if (k === 0 && keysPlaced % 2 === 0 && d !== 0) {
        dropKey = keyId;
        b.entities.push({ kind: "pickup", id: keyId, item: "key", position: slotPoint(b, f, 0, 1.4, 0.7) });
      } else {
        b.entities.push({ kind: "pickup", id: keyId, item: "key", position: slotPoint(b, f, 5, 1, 0.7) });
      }
    }
    const enemyRoll = random();
    if (d !== 0 && (dropKey !== undefined || enemyRoll < 0.62)) {
      const behaviorRoll = random();
      const behavior = dropKey === undefined && behaviorRoll > 0.85 ? "turret" : behaviorRoll > 0.6 ? "chase" : "patrol";
      b.entities.push({
        kind: "enemy",
        id: `${id}-sentinel`,
        behavior,
        position: slotPoint(b, f, 0, 1.4, 0.7),
        patrolRadius: behavior === "turret" ? 0 : 3.5,
        aggroRadius: behavior === "turret" ? 14 : 10,
        speed: behavior === "turret" ? 0 : 2.4,
        maxHp: 40 + Math.floor(random() * 3) * 20,
        damage: 10,
        radius: 0.6,
        ...(dropKey === undefined ? {} : { dropItemId: dropKey }),
      });
      if (random() < 0.3) {
          b.entities.push({
          kind: "enemy",
          id: `${id}-warden`,
          behavior: "patrol",
          position: slotPoint(b, f, 4, 1.4, 0.7),
          patrolRadius: 3,
          aggroRadius: 9,
          speed: 2.2,
          maxHp: 40,
          damage: 10,
          radius: 0.6,
        });
      }
    }
    b.entities.push({ kind: "pickup", id: `${id}-coin-a`, item: "coin", value: 10, position: slotPoint(b, f, 1, 1, 0.6) });
    if (d % 2 === 1) b.entities.push({ kind: "pickup", id: `${id}-coin-b`, item: "coin", value: 10, position: slotPoint(b, f, 6, 1, 0.6) });
    if (d % 4 === 3) b.entities.push({ kind: "pickup", id: `${id}-health`, item: "health", value: 30, position: slotPoint(b, f, 3, 1, 0.6) });
    if (d % 12 === 7) {
      const p = slotPoint(b, f, 7, 0, 1.5);
      const g = groundRange(field, { x0: p[0] - 1.5, z0: p[2] - 1.5, x1: p[0] + 1.5, z1: p[2] + 1.5 });
      b.nodes.push({ id: `${id}-lava`, kind: "box", size: [3, r4(g.max - g.min + 0.3), 3], position: v3(p[0], (g.min - 0.2 + g.max + 0.1) / 2, p[2]), material: LAVA, physics: fixed });
      b.entities.push({ kind: "hazard", id: `${id}-lava-hazard`, position: v3(p[0], g.max + 1, p[2]), size: [3, 2, 3], damagePerSecond: 25 });
    }
  }

  const half = world / 2;
  b.nodes.push(
    { id: "sun", kind: "light", position: v3(half * 0.4, Math.max(60, world * 0.35), half * 0.3), intensity: 2.6, color: "#fff1d6", castShadow: true },
    { id: "rim", kind: "light", position: v3(-half * 0.5, Math.max(30, world * 0.15), -half * 0.6), intensity: 0.7, color: "#8fb4ff" },
    // Aim above the terrain's highest point so the framed subject is never a body sunk inside the terrain box.
    { id: "hero-cam", kind: "camera", position: v3(-half * 1.05, Math.max(40, world * 0.3), half * 1.05), target: v3(0, terrain.size[1] / 2 + 20, 0), fov: 50, isHero: true },
  );

  const player: PlayerSpec = {
    spawnId: "spawn",
    speed: 7,
    jumpImpulse: 6.5,
    maxHp: 120,
    cameraMode: "third-person",
    weapon: { cooldownMs: 220, damage: 20, projectileSpeed: 32 },
  };

  return {
    name: options.name ?? `Big Level s${scale}`,
    gravity: [0, -9.81, 0],
    skyColor: options.skyColor ?? "#9cc3e6",
    prefabs: {
      pillar: [
        { id: "plinth", kind: "box", size: [1.3, 0.5, 1.3], position: [0, 0.25, 0], material: STONE, physics: fixed },
        { id: "shaft", kind: "cylinder", radiusTop: 0.38, radiusBottom: 0.45, height: 3.6, position: [0, 2.3, 0], material: STONE, physics: fixed },
        { id: "capital", kind: "box", size: [1.2, 0.4, 1.2], position: [0, 4.3, 0], material: STONE_DARK, physics: fixed },
      ],
      wall: [
        { id: "body", kind: "box", size: [6, 4, 0.8], position: [0, 2, 0], material: STONE, physics: fixed },
        { id: "coping", kind: "box", size: [6.4, 0.3, 1], position: [0, 4.15, 0], material: STONE_DARK, physics: fixed },
      ],
    },
    nodes: b.nodes,
    player,
    entities: b.entities,
  };
}
