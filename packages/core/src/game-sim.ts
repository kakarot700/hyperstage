/**
 * Deterministic fixed-step game simulation (v3).
 *
 * `createGameSimulation` is fully self-contained: it references no module-level bindings, so its
 * source can be inlined into a standalone HTML player with `createGameSimulation.toString()`.
 * All inputs are plain JSON (`GameWorldData`, built by `buildGameWorld`), so identical worlds and
 * identical input sequences always produce identical event logs and states.
 */

export type GameVec3 = [number, number, number];

export interface GameWeaponData {
  cooldownSeconds: number;
  damage: number;
  projectileSpeed: number;
}

export interface GamePlayerData {
  spawn: GameVec3;
  speed: number;
  jumpImpulse: number;
  maxHp: number;
  radius: number;
  height: number;
  cameraMode: "third-person" | "first-person" | "isometric";
  weapon: GameWeaponData | null;
}

export interface GameEnemyData {
  id: string;
  position: GameVec3;
  behavior: "patrol" | "chase" | "turret";
  patrolRadius: number;
  aggroRadius: number;
  speed: number;
  maxHp: number;
  damage: number;
  radius: number;
  dropItemId: string | null;
}

export interface GamePickupData {
  id: string;
  position: GameVec3;
  item: "health" | "coin" | "key";
  value: number;
  radius: number;
  /** True for enemy drops: inactive until the dropping enemy is defeated. */
  hidden: boolean;
}

export interface GameCheckpointData {
  id: string;
  position: GameVec3;
  radius: number;
}

export interface GameHazardData {
  id: string;
  min: GameVec3;
  max: GameVec3;
  damagePerSecond: number;
}

export interface GameGoalData {
  id: string;
  position: GameVec3;
  radius: number;
  requiredKeys: number;
}

export interface GameDoorData {
  id: string;
  nodeId: string;
  requiredKeys: number;
  /** Closed-pose world triangles, 9 numbers per triangle. */
  triangles: number[];
  hinge: { pivot: GameVec3; axis: GameVec3; angleRad: number } | null;
  slide: GameVec3 | null;
  openSeconds: number;
}

/** Plain-JSON world description consumed by the simulation. */
export interface GameWorldData {
  gravity: GameVec3;
  /** World-space static collision triangles, 9 numbers per triangle. */
  staticTriangles: number[];
  doors: GameDoorData[];
  player: GamePlayerData;
  enemies: GameEnemyData[];
  pickups: GamePickupData[];
  checkpoints: GameCheckpointData[];
  hazards: GameHazardData[];
  goals: GameGoalData[];
  /** Falling below this height costs HP and respawns the player. */
  killPlaneY: number;
}

export interface GameInput {
  /** World-space desired move direction on X (any length; clamped to 1). */
  moveX: number;
  /** World-space desired move direction on Z. */
  moveZ: number;
  jump: boolean;
  fire: boolean;
  /** Aim yaw in radians (0 = -Z, positive turns toward -X, three.js convention). */
  aimYaw: number;
  /** Aim pitch in radians (positive = up). */
  aimPitch: number;
  /** Respawn at the last checkpoint (R). */
  respawn?: boolean;
}

export type GameStatus = "playing" | "dead" | "victory";

export type GameEvent =
  | { type: "jump"; tick: number }
  | { type: "land"; tick: number; impactSpeed: number }
  | { type: "shoot"; tick: number; projectileId: number; owner: string }
  | { type: "hit"; tick: number; targetId: string; sourceId: string; damage: number; hp: number }
  | { type: "enemyDefeat"; tick: number; enemyId: string }
  | { type: "pickup"; tick: number; pickupId: string; item: "health" | "coin" | "key"; value: number }
  | { type: "checkpoint"; tick: number; checkpointId: string }
  | { type: "doorUnlock"; tick: number; doorId: string }
  | { type: "doorOpened"; tick: number; doorId: string }
  | { type: "respawn"; tick: number; reason: "manual" | "fall" | "death" }
  | { type: "gameOver"; tick: number }
  | { type: "victory"; tick: number; goalId: string };

export type GameEventType = GameEvent["type"];

export interface GamePlayerState {
  position: GameVec3;
  velocity: GameVec3;
  hp: number;
  maxHp: number;
  onGround: boolean;
  keys: number;
  score: number;
  checkpointId: string | null;
}

export interface GameEnemyState {
  id: string;
  position: GameVec3;
  hp: number;
  maxHp: number;
  mode: "patrol" | "chase" | "turret" | "dead";
  yaw: number;
}

export interface GameProjectileState {
  id: number;
  owner: string;
  position: GameVec3;
  velocity: GameVec3;
}

export interface GamePickupState {
  id: string;
  item: "health" | "coin" | "key";
  position: GameVec3;
  active: boolean;
  collected: boolean;
}

export interface GameDoorState {
  id: string;
  nodeId: string;
  unlocked: boolean;
  /** Opening progress in [0, 1]. */
  progress: number;
  /** Current hinge angle (radians) and slide offset; apply about `hinge.pivot` to the closed pose. */
  angleRad: number;
  offset: GameVec3;
}

export interface GameState {
  tick: number;
  time: number;
  status: GameStatus;
  player: GamePlayerState;
  enemies: GameEnemyState[];
  projectiles: GameProjectileState[];
  pickups: GamePickupState[];
  doors: GameDoorState[];
  keysRequired: number;
}

export interface GameSimulationOptions {
  /** Seed for patrol phases (default 1). */
  seed?: number;
  /** Maximum events kept in the log (default 100000; oldest dropped first). */
  maxLogEvents?: number;
}

export interface GameSimulation {
  readonly dt: number;
  /** Advances exactly one fixed tick and returns that tick's events. */
  step(input: GameInput): GameEvent[];
  /** Advances by real elapsed time using a fixed-step accumulator (catches up to 0.5 s = 30 ticks per call). */
  advance(elapsedSeconds: number, input: GameInput): GameEvent[];
  getState(): GameState;
  eventLog(): GameEvent[];
  reset(): void;
}

/** Builds a deterministic game simulation. Self-contained: safe to inline via `toString()`. */
export function createGameSimulation(world: GameWorldData, options?: GameSimulationOptions): GameSimulation {
  const DT = 1 / 60;
  const CELL = 4;
  const MAX_CATCH_UP_SECONDS = 0.5;
  const MAX_STEPS_PER_ADVANCE = Math.round(MAX_CATCH_UP_SECONDS / DT);
  const MAX_FALL = 40;
  const ENEMY_CONTACT_COOLDOWN = 1;
  const TURRET_INTERVAL = 1.5;
  const ENEMY_PROJECTILE_SPEED = 12;
  const PROJECTILE_LIFE = 3;
  const PROJECTILE_RADIUS = 0.12;
  const FALL_DAMAGE = 25;
  const seedBase = Math.floor(options?.seed ?? 1) >>> 0;
  const maxLog = Math.max(1, Math.floor(options?.maxLogEvents ?? 100000));

  type V = [number, number, number];
  const r6 = (x: number): number => Math.round(x * 1e6) / 1e6;
  const vlen = (x: number, y: number, z: number): number => Math.sqrt(x * x + y * y + z * z);

  // ---------- broadphase grid over static triangles ----------
  const tris = world.staticTriangles;
  const triCount = Math.floor(tris.length / 9);
  const grid = new Map<number, number[]>();
  const cellKey = (cx: number, cz: number): number => (cx + 32768) * 65536 + (cz + 32768);
  for (let t = 0; t < triCount; t++) {
    const o = t * 9;
    const x0 = Math.min(tris[o] ?? 0, tris[o + 3] ?? 0, tris[o + 6] ?? 0);
    const x1 = Math.max(tris[o] ?? 0, tris[o + 3] ?? 0, tris[o + 6] ?? 0);
    const z0 = Math.min(tris[o + 2] ?? 0, tris[o + 5] ?? 0, tris[o + 8] ?? 0);
    const z1 = Math.max(tris[o + 2] ?? 0, tris[o + 5] ?? 0, tris[o + 8] ?? 0);
    for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++) {
      for (let cz = Math.floor(z0 / CELL); cz <= Math.floor(z1 / CELL); cz++) {
        const key = cellKey(cx, cz);
        const list = grid.get(key);
        if (list === undefined) grid.set(key, [t]);
        else list.push(t);
      }
    }
  }
  let queryStamp = 0;
  const stamps = new Uint32Array(triCount);
  function queryTriangles(cx: number, cz: number, radius: number, out: number[]): void {
    out.length = 0;
    queryStamp++;
    for (let gx = Math.floor((cx - radius) / CELL); gx <= Math.floor((cx + radius) / CELL); gx++) {
      for (let gz = Math.floor((cz - radius) / CELL); gz <= Math.floor((cz + radius) / CELL); gz++) {
        const list = grid.get(cellKey(gx, gz));
        if (list === undefined) continue;
        for (const t of list) {
          if (stamps[t] === queryStamp) continue;
          stamps[t] = queryStamp;
          out.push(t);
        }
      }
    }
  }

  // ---------- geometry helpers ----------
  /** Closest point on triangle (a, b, c) to p (Ericson, Real-Time Collision Detection 5.1.5). */
  function closestOnTri(px: number, py: number, pz: number, src: ArrayLike<number>, o: number, out: V): void {
    const ax = src[o] ?? 0, ay = src[o + 1] ?? 0, az = src[o + 2] ?? 0;
    const bx = src[o + 3] ?? 0, by = src[o + 4] ?? 0, bz = src[o + 5] ?? 0;
    const cx = src[o + 6] ?? 0, cy = src[o + 7] ?? 0, cz = src[o + 8] ?? 0;
    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const apx = px - ax, apy = py - ay, apz = pz - az;
    const d1 = abx * apx + aby * apy + abz * apz;
    const d2 = acx * apx + acy * apy + acz * apz;
    if (d1 <= 0 && d2 <= 0) { out[0] = ax; out[1] = ay; out[2] = az; return; }
    const bpx = px - bx, bpy = py - by, bpz = pz - bz;
    const d3 = abx * bpx + aby * bpy + abz * bpz;
    const d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) { out[0] = bx; out[1] = by; out[2] = bz; return; }
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) {
      const v = d1 / (d1 - d3);
      out[0] = ax + abx * v; out[1] = ay + aby * v; out[2] = az + abz * v; return;
    }
    const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
    const d5 = abx * cpx + aby * cpy + abz * cpz;
    const d6 = acx * cpx + acy * cpy + acz * cpz;
    if (d6 >= 0 && d5 <= d6) { out[0] = cx; out[1] = cy; out[2] = cz; return; }
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) {
      const w = d2 / (d2 - d6);
      out[0] = ax + acx * w; out[1] = ay + acy * w; out[2] = az + acz * w; return;
    }
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
      const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
      out[0] = bx + (cx - bx) * w; out[1] = by + (cy - by) * w; out[2] = bz + (cz - bz) * w; return;
    }
    const denom = 1 / (va + vb + vc);
    const v = vb * denom;
    const w = vc * denom;
    out[0] = ax + abx * v + acx * w; out[1] = ay + aby * v + acy * w; out[2] = az + abz * v + acz * w;
  }

  // ---------- doors ----------
  interface DoorRt { data: GameDoorData; unlocked: boolean; progress: number; tris: number[]; opened: boolean }
  function rotateAbout(p: V, pivot: V, k: V, angle: number): V {
    const vx = p[0] - pivot[0], vy = p[1] - pivot[1], vz = p[2] - pivot[2];
    const c = Math.cos(angle), s = Math.sin(angle);
    const kd = k[0] * vx + k[1] * vy + k[2] * vz;
    const cx = k[1] * vz - k[2] * vy, cy = k[2] * vx - k[0] * vz, cz = k[0] * vy - k[1] * vx;
    return [
      pivot[0] + vx * c + cx * s + k[0] * kd * (1 - c),
      pivot[1] + vy * c + cy * s + k[1] * kd * (1 - c),
      pivot[2] + vz * c + cz * s + k[2] * kd * (1 - c),
    ];
  }
  function doorPose(door: DoorRt): { angle: number; offset: V } {
    const t = door.progress;
    const angle = door.data.hinge === null ? 0 : door.data.hinge.angleRad * t;
    const slide = door.data.slide;
    return { angle, offset: slide === null ? [0, 0, 0] : [slide[0] * t, slide[1] * t, slide[2] * t] };
  }
  function updateDoorTris(door: DoorRt): void {
    const src = door.data.triangles;
    const pose = doorPose(door);
    const hinge = door.data.hinge;
    let axis: V = [1, 0, 0];
    if (hinge !== null) {
      const l = vlen(hinge.axis[0], hinge.axis[1], hinge.axis[2]) || 1;
      axis = [hinge.axis[0] / l, hinge.axis[1] / l, hinge.axis[2] / l];
    }
    const out: number[] = new Array<number>(src.length);
    for (let i = 0; i + 2 < src.length; i += 3) {
      let p: V = [src[i] ?? 0, src[i + 1] ?? 0, src[i + 2] ?? 0];
      if (hinge !== null && pose.angle !== 0) p = rotateAbout(p, hinge.pivot, axis, pose.angle);
      out[i] = p[0] + pose.offset[0];
      out[i + 1] = p[1] + pose.offset[1];
      out[i + 2] = p[2] + pose.offset[2];
    }
    door.tris = out;
  }

  // ---------- mutable state ----------
  interface EnemyRt { data: GameEnemyData; pos: V; hp: number; mode: "patrol" | "chase" | "turret" | "dead"; phase: number; contactCooldown: number; fireCooldown: number; yaw: number }
  interface PickupRt { data: GamePickupData; pos: V; active: boolean; collected: boolean }
  interface ProjectileRt { id: number; owner: string; pos: V; vel: V; life: number; damage: number }
  interface PlayerRt { pos: V; vel: V; hp: number; onGround: boolean; keys: number; score: number; checkpoint: V; checkpointId: string | null; fireCooldown: number; hazardTimer: number }

  let tick = 0;
  let status: GameStatus = "playing";
  let accumulator = 0;
  let nextProjectileId = 1;
  let log: GameEvent[] = [];
  let tickEvents: GameEvent[] = [];
  let player: PlayerRt;
  let enemies: EnemyRt[];
  let pickups: PickupRt[];
  let projectiles: ProjectileRt[];
  let doors: DoorRt[];
  let visitedCheckpoints: Set<string>;
  let rngState = 0;
  const keysRequired = Math.max(0, ...world.doors.map((d) => d.requiredKeys), ...world.goals.map((g) => g.requiredKeys));

  function rng(): number {
    rngState = (rngState + 0x6d2b79f5) | 0;
    let t = rngState;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  function emit(event: GameEvent): void {
    tickEvents.push(event);
    log.push(event);
    if (log.length > maxLog) log = log.slice(log.length - maxLog);
  }

  function reset(): void {
    tick = 0;
    status = "playing";
    accumulator = 0;
    nextProjectileId = 1;
    log = [];
    tickEvents = [];
    rngState = seedBase | 0;
    const spawn = world.player.spawn;
    player = {
      pos: [spawn[0], spawn[1], spawn[2]],
      vel: [0, 0, 0],
      hp: world.player.maxHp,
      onGround: false,
      keys: 0,
      score: 0,
      checkpoint: [spawn[0], spawn[1], spawn[2]],
      checkpointId: null,
      fireCooldown: 0,
      hazardTimer: 0,
    };
    enemies = world.enemies.map((data) => ({
      data,
      pos: [data.position[0], data.position[1], data.position[2]] as V,
      hp: data.maxHp,
      mode: data.behavior === "turret" ? ("turret" as const) : ("patrol" as const),
      phase: rng() * Math.PI * 2,
      contactCooldown: 0,
      fireCooldown: TURRET_INTERVAL * (0.5 + rng() * 0.5),
      yaw: 0,
    }));
    pickups = world.pickups.map((data) => ({ data, pos: [data.position[0], data.position[1], data.position[2]] as V, active: !data.hidden, collected: false }));
    projectiles = [];
    doors = world.doors.map((data) => {
      const door: DoorRt = { data, unlocked: data.requiredKeys === 0, progress: 0, tris: data.triangles.slice(), opened: false };
      return door;
    });
    visitedCheckpoints = new Set<string>();
  }

  // ---------- collision ----------
  const scratch: number[] = [];
  const cp: V = [0, 0, 0];
  /** Pushes a sphere out of static + door triangles. Returns the max upward contact normal seen. */
  // Sphere being resolved (module-level scratch so the hot path allocates nothing).
  let rsC: V = cp;
  let rsRadius = 0;
  let rsVel: V | null = null;
  let rsBestUp = -1;
  /** Pushes the current sphere out of triangle `t` of `src`; true when it touched. */
  function pushOut(src: ArrayLike<number>, t: number): boolean {
    const c = rsC;
    const radius = rsRadius;
    closestOnTri(c[0], c[1], c[2], src, t * 9, cp);
    const dx = c[0] - cp[0], dy = c[1] - cp[1], dz = c[2] - cp[2];
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 >= radius * radius) return false;
    const d = Math.sqrt(d2);
    let nx: number, ny: number, nz: number;
    if (d > 1e-9) { nx = dx / d; ny = dy / d; nz = dz / d; } else {
      const o = t * 9, s = src;
      const ux = (s[o + 3] ?? 0) - (s[o] ?? 0), uy = (s[o + 4] ?? 0) - (s[o + 1] ?? 0), uz = (s[o + 5] ?? 0) - (s[o + 2] ?? 0);
      const wx = (s[o + 6] ?? 0) - (s[o] ?? 0), wy = (s[o + 7] ?? 0) - (s[o + 1] ?? 0), wz = (s[o + 8] ?? 0) - (s[o + 2] ?? 0);
      nx = uy * wz - uz * wy; ny = uz * wx - ux * wz; nz = ux * wy - uy * wx;
      const l = vlen(nx, ny, nz) || 1;
      nx /= l; ny /= l; nz /= l;
    }
    const push = radius - d + 1e-5;
    c[0] += nx * push; c[1] += ny * push; c[2] += nz * push;
    if (ny > rsBestUp) rsBestUp = ny;
    const vel = rsVel;
    if (vel !== null) {
      const vn = vel[0] * nx + vel[1] * ny + vel[2] * nz;
      if (vn < 0) { vel[0] -= vn * nx; vel[1] -= vn * ny; vel[2] -= vn * nz; }
    }
    return true;
  }
  /** Pushes a sphere out of static + door triangles. Returns the max upward contact normal seen. */
  function resolveSphere(c: V, radius: number, vel: V | null): number {
    rsC = c;
    rsRadius = radius;
    rsVel = vel;
    rsBestUp = -1;
    for (let iter = 0; iter < 4; iter++) {
      let moved = false;
      // Static triangles near the sphere first, then every door triangle (same order as v3.1).
      queryTriangles(c[0], c[2], radius + 0.05, scratch);
      const count = scratch.length;
      for (let k = 0; k < count; k++) if (pushOut(tris, scratch[k] ?? 0)) moved = true;
      for (const door of doors) {
        const n = Math.floor(door.tris.length / 9);
        for (let t = 0; t < n; t++) if (pushOut(door.tris, t)) moved = true;
      }
      if (!moved) break;
    }
    return rsBestUp;
  }

  function pointHitsWorld(p: V, radius: number): boolean {
    queryTriangles(p[0], p[2], radius, scratch);
    for (const t of scratch) {
      closestOnTri(p[0], p[1], p[2], tris, t * 9, cp);
      if ((p[0] - cp[0]) ** 2 + (p[1] - cp[1]) ** 2 + (p[2] - cp[2]) ** 2 < radius * radius) return true;
    }
    for (const door of doors) {
      const n = Math.floor(door.tris.length / 9);
      for (let t = 0; t < n; t++) {
        closestOnTri(p[0], p[1], p[2], door.tris, t * 9, cp);
        if ((p[0] - cp[0]) ** 2 + (p[1] - cp[1]) ** 2 + (p[2] - cp[2]) ** 2 < radius * radius) return true;
      }
    }
    return false;
  }

  /** Squared distance from p to the player's capsule axis segment. */
  function playerSegDist(p: V): number {
    const r = world.player.radius;
    const y0 = player.pos[1] + r;
    const y1 = player.pos[1] + Math.max(r, world.player.height - r);
    const y = Math.min(y1, Math.max(y0, p[1]));
    return Math.sqrt((p[0] - player.pos[0]) ** 2 + (p[1] - y) ** 2 + (p[2] - player.pos[2]) ** 2);
  }

  function playerCenter(): V {
    return [player.pos[0], player.pos[1] + world.player.height / 2, player.pos[2]];
  }

  function damagePlayer(amount: number, sourceId: string): void {
    if (status !== "playing" || amount <= 0) return;
    player.hp = r6(Math.max(0, player.hp - amount));
    emit({ type: "hit", tick, targetId: "player", sourceId, damage: r6(amount), hp: player.hp });
    if (player.hp <= 0) {
      status = "dead";
      player.vel = [0, 0, 0];
      emit({ type: "gameOver", tick });
    }
  }

  function respawn(reason: "manual" | "fall" | "death"): void {
    player.pos = [player.checkpoint[0], player.checkpoint[1], player.checkpoint[2]];
    player.vel = [0, 0, 0];
    player.onGround = false;
    if (status === "dead") {
      player.hp = world.player.maxHp;
      status = "playing";
    }
    projectiles = projectiles.filter((p) => p.owner === "player");
    emit({ type: "respawn", tick, reason });
  }

  // ---------- player ----------
  function stepPlayer(input: GameInput): void {
    const pd = world.player;
    let mx = Number.isFinite(input.moveX) ? input.moveX : 0;
    let mz = Number.isFinite(input.moveZ) ? input.moveZ : 0;
    const ml = Math.sqrt(mx * mx + mz * mz);
    if (ml > 1) { mx /= ml; mz /= ml; }
    const control = player.onGround ? 1 : 0.35;
    const targetX = mx * pd.speed;
    const targetZ = mz * pd.speed;
    const blend = Math.min(1, control * 12 * DT);
    player.vel[0] += (targetX - player.vel[0]) * blend;
    player.vel[2] += (targetZ - player.vel[2]) * blend;
    if (input.jump && player.onGround) {
      player.vel[1] = pd.jumpImpulse;
      player.onGround = false;
      emit({ type: "jump", tick });
    }
    player.vel[0] += world.gravity[0] * DT;
    player.vel[1] = Math.max(-MAX_FALL, player.vel[1] + world.gravity[1] * DT);
    player.vel[2] += world.gravity[2] * DT;

    const wasGround = player.onGround;
    const fallSpeed = -player.vel[1];
    const r = pd.radius;
    const travel = vlen(player.vel[0], player.vel[1], player.vel[2]) * DT;
    const sub = Math.min(8, Math.max(1, Math.ceil(travel / (r * 0.5))));
    let grounded = false;
    for (let s = 0; s < sub; s++) {
      player.pos[0] += (player.vel[0] * DT) / sub;
      player.pos[1] += (player.vel[1] * DT) / sub;
      player.pos[2] += (player.vel[2] * DT) / sub;
      const feet: V = [player.pos[0], player.pos[1] + r, player.pos[2]];
      const up = resolveSphere(feet, r, player.vel);
      player.pos = [feet[0], feet[1] - r, feet[2]];
      const head: V = [player.pos[0], player.pos[1] + Math.max(r, pd.height - r), player.pos[2]];
      resolveSphere(head, r, player.vel);
      player.pos = [head[0], head[1] - Math.max(r, pd.height - r), head[2]];
      if (up > 0.6) grounded = true;
    }
    // Ground probe: stay grounded on gentle downhill steps.
    if (!grounded && wasGround && player.vel[1] <= 0) {
      const probe: V = [player.pos[0], player.pos[1] + r - 0.12, player.pos[2]];
      const up = resolveSphere(probe, r, null);
      if (up > 0.6) { player.pos = [probe[0], probe[1] - r, probe[2]]; grounded = true; }
    }
    if (grounded && player.vel[1] < 0) player.vel[1] = 0;
    if (grounded && !wasGround && fallSpeed > 2) emit({ type: "land", tick, impactSpeed: r6(fallSpeed) });
    player.onGround = grounded;
    player.pos = [r6(player.pos[0]), r6(player.pos[1]), r6(player.pos[2])];
    player.vel = [r6(player.vel[0]), r6(player.vel[1]), r6(player.vel[2])];

    // Weapon.
    player.fireCooldown = Math.max(0, player.fireCooldown - DT);
    const weapon = pd.weapon;
    if (weapon !== null && input.fire && player.fireCooldown <= 0) {
      player.fireCooldown = weapon.cooldownSeconds;
      const yaw = Number.isFinite(input.aimYaw) ? input.aimYaw : 0;
      const pitch = Number.isFinite(input.aimPitch) ? input.aimPitch : 0;
      const dir: V = [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
      const origin: V = [player.pos[0] + dir[0] * (r + 0.2), player.pos[1] + pd.height * 0.75, player.pos[2] + dir[2] * (r + 0.2)];
      const id = nextProjectileId++;
      projectiles.push({ id, owner: "player", pos: origin, vel: [dir[0] * weapon.projectileSpeed, dir[1] * weapon.projectileSpeed, dir[2] * weapon.projectileSpeed], life: PROJECTILE_LIFE, damage: weapon.damage });
      emit({ type: "shoot", tick, projectileId: id, owner: "player" });
    }
  }

  // ---------- enemies ----------
  function stepEnemies(): void {
    const target = playerCenter();
    for (const e of enemies) {
      if (e.mode === "dead") continue;
      const d = e.data;
      const dx = target[0] - e.pos[0], dz = target[2] - e.pos[2];
      const dist = Math.sqrt(dx * dx + (target[1] - e.pos[1]) ** 2 + dz * dz);
      e.contactCooldown = Math.max(0, e.contactCooldown - DT);
      if (d.behavior === "turret") {
        e.yaw = Math.atan2(-dx, -dz);
        e.fireCooldown -= DT;
        if (status === "playing" && dist <= d.aggroRadius && e.fireCooldown <= 0) {
          e.fireCooldown = TURRET_INTERVAL;
          const l = dist || 1;
          const dir: V = [dx / l, (target[1] - e.pos[1]) / l, dz / l];
          const id = nextProjectileId++;
          projectiles.push({ id, owner: d.id, pos: [e.pos[0] + dir[0] * (d.radius + 0.2), e.pos[1] + dir[1] * (d.radius + 0.2), e.pos[2] + dir[2] * (d.radius + 0.2)], vel: [dir[0] * ENEMY_PROJECTILE_SPEED, dir[1] * ENEMY_PROJECTILE_SPEED, dir[2] * ENEMY_PROJECTILE_SPEED], life: PROJECTILE_LIFE, damage: d.damage });
          emit({ type: "shoot", tick, projectileId: id, owner: d.id });
        }
        continue;
      }
      const leash = d.behavior === "chase" ? 3 : 1.5;
      if (status === "playing" && dist <= d.aggroRadius) e.mode = "chase";
      else if (e.mode === "chase" && (dist > d.aggroRadius * leash || status !== "playing")) e.mode = "patrol";
      let goalX: number, goalZ: number;
      if (e.mode === "chase") {
        goalX = target[0];
        goalZ = target[2];
      } else {
        const w = d.patrolRadius > 0 ? d.speed / Math.max(d.patrolRadius, 0.5) * 0.5 : 0;
        e.phase += w * DT;
        goalX = d.position[0] + Math.cos(e.phase) * d.patrolRadius;
        goalZ = d.position[2] + Math.sin(e.phase) * d.patrolRadius;
      }
      const gx = goalX - e.pos[0], gz = goalZ - e.pos[2];
      const gl = Math.sqrt(gx * gx + gz * gz);
      const stepLen = Math.min(gl, d.speed * DT);
      if (gl > 1e-6) {
        e.pos[0] += (gx / gl) * stepLen;
        e.pos[2] += (gz / gl) * stepLen;
        e.yaw = Math.atan2(-gx, -gz);
      }
      const c: V = [e.pos[0], e.pos[1], e.pos[2]];
      resolveSphere(c, d.radius, null);
      e.pos = [r6(c[0]), r6(d.position[1]), r6(c[2])];
      if (status === "playing" && e.contactCooldown <= 0 && playerSegDist(e.pos) < d.radius + world.player.radius + 0.05) {
        e.contactCooldown = ENEMY_CONTACT_COOLDOWN;
        damagePlayer(d.damage, d.id);
        const kl = Math.sqrt(dx * dx + dz * dz) || 1;
        player.vel[0] = r6((dx / kl) * 6);
        player.vel[2] = r6((dz / kl) * 6);
        player.vel[1] = r6(Math.max(player.vel[1], 3));
        player.onGround = false;
      }
    }
  }

  // ---------- projectiles ----------
  function stepProjectiles(): void {
    const next: ProjectileRt[] = [];
    for (const p of projectiles) {
      p.life -= DT;
      const travel = vlen(p.vel[0], p.vel[1], p.vel[2]) * DT;
      const sub = Math.max(1, Math.ceil(travel / 0.25));
      let alive = p.life > 0;
      for (let s = 0; s < sub && alive; s++) {
        p.pos = [p.pos[0] + (p.vel[0] * DT) / sub, p.pos[1] + (p.vel[1] * DT) / sub, p.pos[2] + (p.vel[2] * DT) / sub];
        if (p.owner === "player") {
          for (const e of enemies) {
            if (e.mode === "dead") continue;
            const dd = vlen(p.pos[0] - e.pos[0], p.pos[1] - e.pos[1], p.pos[2] - e.pos[2]);
            if (dd > e.data.radius + PROJECTILE_RADIUS) continue;
            e.hp = r6(Math.max(0, e.hp - p.damage));
            emit({ type: "hit", tick, targetId: e.data.id, sourceId: "player", damage: r6(p.damage), hp: e.hp });
            if (e.data.behavior !== "turret") e.mode = "chase";
            if (e.hp <= 0) {
              e.mode = "dead";
              player.score += 100;
              emit({ type: "enemyDefeat", tick, enemyId: e.data.id });
              if (e.data.dropItemId !== null) {
                for (const pk of pickups) {
                  if (pk.data.id === e.data.dropItemId && !pk.collected) {
                    pk.active = true;
                    pk.pos = [e.pos[0], e.pos[1], e.pos[2]];
                  }
                }
              }
            }
            alive = false;
            break;
          }
        } else if (status === "playing" && playerSegDist(p.pos) < world.player.radius + PROJECTILE_RADIUS) {
          damagePlayer(p.damage, p.owner);
          alive = false;
        }
        if (alive && pointHitsWorld(p.pos, PROJECTILE_RADIUS)) alive = false;
      }
      if (alive) {
        p.pos = [r6(p.pos[0]), r6(p.pos[1]), r6(p.pos[2])];
        next.push(p);
      }
    }
    projectiles = next;
  }

  // ---------- triggers: pickups, checkpoints, hazards, doors, goals ----------
  function stepInteractions(): void {
    if (status !== "playing") return;
    const center = playerCenter();
    for (const pk of pickups) {
      if (!pk.active || pk.collected) continue;
      if (playerSegDist(pk.pos) > pk.data.radius + world.player.radius) continue;
      pk.collected = true;
      pk.active = false;
      if (pk.data.item === "key") player.keys += Math.round(pk.data.value);
      else if (pk.data.item === "coin") player.score += pk.data.value;
      else player.hp = r6(Math.min(world.player.maxHp, player.hp + pk.data.value));
      emit({ type: "pickup", tick, pickupId: pk.data.id, item: pk.data.item, value: pk.data.value });
    }
    for (const door of doors) {
      if (!door.unlocked && player.keys >= door.data.requiredKeys) {
        door.unlocked = true;
        emit({ type: "doorUnlock", tick, doorId: door.data.id });
      }
    }
    for (const c of world.checkpoints) {
      if (vlen(center[0] - c.position[0], center[1] - c.position[1], center[2] - c.position[2]) > c.radius + world.player.radius) continue;
      player.checkpoint = [c.position[0], c.position[1], c.position[2]];
      if (player.checkpointId !== c.id) {
        player.checkpointId = c.id;
        if (!visitedCheckpoints.has(c.id)) {
          visitedCheckpoints.add(c.id);
          emit({ type: "checkpoint", tick, checkpointId: c.id });
        }
      }
    }
    let inHazard: GameHazardData | null = null;
    for (const h of world.hazards) {
      if (center[0] >= h.min[0] && center[0] <= h.max[0] && player.pos[1] <= h.max[1] && center[1] >= h.min[1] && center[2] >= h.min[2] && center[2] <= h.max[2]) {
        inHazard = h;
        break;
      }
    }
    if (inHazard !== null) {
      player.hazardTimer -= DT;
      if (player.hazardTimer <= 0) {
        player.hazardTimer = 0.5;
        damagePlayer(inHazard.damagePerSecond * 0.5, inHazard.id);
      }
    } else {
      player.hazardTimer = 0;
    }
    if (status !== "playing") return;
    for (const g of world.goals) {
      if (player.keys < g.requiredKeys) continue;
      if (vlen(center[0] - g.position[0], center[1] - g.position[1], center[2] - g.position[2]) > g.radius + world.player.height / 2) continue;
      status = "victory";
      player.vel = [0, 0, 0];
      emit({ type: "victory", tick, goalId: g.id });
      return;
    }
    if (player.pos[1] < world.killPlaneY) {
      damagePlayer(FALL_DAMAGE, "fall");
      if (status === "playing") respawn("fall");
    }
  }

  function stepDoors(): void {
    for (const door of doors) {
      if (!door.unlocked || door.progress >= 1) continue;
      door.progress = r6(Math.min(1, door.progress + DT / Math.max(DT, door.data.openSeconds)));
      updateDoorTris(door);
      if (door.progress >= 1 && !door.opened) {
        door.opened = true;
        emit({ type: "doorOpened", tick, doorId: door.data.id });
      }
    }
  }

  function step(input: GameInput): GameEvent[] {
    tickEvents = [];
    tick++;
    if (input.respawn === true && status !== "victory") respawn(status === "dead" ? "death" : "manual");
    if (status === "playing") stepPlayer(input);
    stepDoors();
    stepEnemies();
    stepProjectiles();
    stepInteractions();
    return tickEvents;
  }

  function advance(elapsedSeconds: number, input: GameInput): GameEvent[] {
    // Sim time tracks wall time at any frame rate down to 1 / MAX_CATCH_UP_SECONDS fps;
    // a longer stall (tab hidden, debugger) is dropped instead of fast-forwarded.
    const elapsed = Number.isFinite(elapsedSeconds) ? Math.max(0, elapsedSeconds) : 0;
    accumulator += Math.min(MAX_CATCH_UP_SECONDS, elapsed);
    const events: GameEvent[] = [];
    let steps = 0;
    while (accumulator >= DT - 1e-9 && steps < MAX_STEPS_PER_ADVANCE) {
      accumulator = Math.max(0, accumulator - DT);
      steps++;
      const once = steps === 1 ? input : { ...input, jump: false, respawn: false };
      events.push(...step(once));
    }
    if (steps === MAX_STEPS_PER_ADVANCE) accumulator = 0;
    return events;
  }

  function getState(): GameState {
    return {
      tick,
      time: r6(tick * DT),
      status,
      player: {
        position: [player.pos[0], player.pos[1], player.pos[2]],
        velocity: [player.vel[0], player.vel[1], player.vel[2]],
        hp: player.hp,
        maxHp: world.player.maxHp,
        onGround: player.onGround,
        keys: player.keys,
        score: player.score,
        checkpointId: player.checkpointId,
      },
      enemies: enemies.map((e) => ({ id: e.data.id, position: [e.pos[0], e.pos[1], e.pos[2]], hp: e.hp, maxHp: e.data.maxHp, mode: e.mode, yaw: r6(e.yaw) })),
      projectiles: projectiles.map((p) => ({ id: p.id, owner: p.owner, position: [p.pos[0], p.pos[1], p.pos[2]], velocity: [p.vel[0], p.vel[1], p.vel[2]] })),
      pickups: pickups.map((p) => ({ id: p.data.id, item: p.data.item, position: [p.pos[0], p.pos[1], p.pos[2]], active: p.active, collected: p.collected })),
      doors: doors.map((d) => {
        const pose = doorPose(d);
        return { id: d.data.id, nodeId: d.data.nodeId, unlocked: d.unlocked, progress: d.progress, angleRad: r6(pose.angle), offset: [r6(pose.offset[0]), r6(pose.offset[1]), r6(pose.offset[2])] };
      }),
      keysRequired,
    };
  }

  player = { pos: [0, 0, 0], vel: [0, 0, 0], hp: 0, onGround: false, keys: 0, score: 0, checkpoint: [0, 0, 0], checkpointId: null, fireCooldown: 0, hazardTimer: 0 };
  enemies = [];
  pickups = [];
  projectiles = [];
  doors = [];
  visitedCheckpoints = new Set<string>();
  // Warm-up: one throwaway tick compiles the collision / AI hot paths and touches the broadphase
  // grid, so the first real tick is not a ~10-20 ms outlier on big levels; reset() then restores the
  // exact initial state (tick, RNG, log, entities), so results are unchanged.
  reset();
  step({ moveX: 0, moveZ: 0, jump: false, fire: false, aimYaw: 0, aimPitch: 0 });
  reset();

  return { dt: DT, step, advance, getState, eventLog: () => log.slice(), reset };
}
