/** Compiles a SceneAST with `player` / `entities` into the plain-JSON world consumed by `createGameSimulation`. */
import type { GameDoorData, GameVec3, GameWorldData } from "./game-sim.js";
import { buildSceneMeshes } from "./mesh.js";
import type { TriangleMesh } from "./mesh.js";
import { resolveScene } from "./resolver.js";
import type { ResolvedScene } from "./resolver.js";
import { bodyKindOf } from "./schema.js";
import type { GoalNode, SceneAST, SpawnNode } from "./schema.js";

export const DEFAULT_PLAYER_RADIUS = 0.35;
export const DEFAULT_PLAYER_HEIGHT = 1.7;
export const DEFAULT_ENEMY_RADIUS = 0.5;
export const DEFAULT_PICKUP_RADIUS = 0.6;
export const DEFAULT_DOOR_OPEN_SECONDS = 2.5;

export class GameWorldError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GameWorldError";
  }
}

export interface BuildGameWorldOptions {
  /** Tessellation for round collision shapes (default 12). */
  segments?: number;
}

function trianglesOf(mesh: TriangleMesh, out: number[]): void {
  const { positions, indices } = mesh;
  for (let i = 0; i + 2 < indices.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = (indices[i + k] ?? 0) * 3;
      out.push(positions[v] ?? 0, positions[v + 1] ?? 0, positions[v + 2] ?? 0);
    }
  }
}

const DEG2RAD = Math.PI / 180;

/** True when the scene declares a playable character. */
export function isGameScene(scene: SceneAST): boolean {
  return scene.player !== undefined;
}

/**
 * Builds static collision triangles (static + kinematic geometry; dynamic props are excluded),
 * door triangles in their closed pose, and every entity with defaults applied.
 */
export function buildGameWorld(input: SceneAST | ResolvedScene, options?: BuildGameWorldOptions): GameWorldData {
  const resolved = "geometry" in input ? input : resolveScene(input);
  const scene = resolved.scene;
  const player = scene.player;
  if (player === undefined) throw new GameWorldError(`scene "${scene.name}" has no player`);
  const spawn = scene.nodes.find((n): n is SpawnNode => n.kind === "spawn" && n.id === player.spawnId);
  if (spawn === undefined) throw new GameWorldError(`player spawnId "${player.spawnId}" is not a spawn node`);
  const entities = scene.entities ?? [];
  const doorNodes = new Set<string>();
  for (const e of entities) if (e.kind === "door") doorNodes.add(e.nodeId);

  const meshes = buildSceneMeshes(resolved, { segments: options?.segments ?? 12 });
  const staticTriangles: number[] = [];
  const doorTriangles = new Map<string, number[]>();
  let minY = Infinity;
  for (const m of meshes) {
    if (bodyKindOf(m.node) === "dynamic") continue;
    minY = Math.min(minY, m.bounds.min[1]);
    if (doorNodes.has(m.id)) {
      const list: number[] = [];
      trianglesOf(m.world, list);
      doorTriangles.set(m.id, list);
    } else {
      trianglesOf(m.world, staticTriangles);
    }
  }
  if (!Number.isFinite(minY)) minY = Math.min(0, spawn.position[1]);

  const dropped = new Set<string>();
  for (const e of entities) if (e.kind === "enemy" && e.dropItemId !== undefined) dropped.add(e.dropItemId);

  const doors: GameDoorData[] = [];
  const world: GameWorldData = {
    gravity: [scene.gravity[0], scene.gravity[1], scene.gravity[2]],
    staticTriangles,
    doors,
    player: {
      spawn: [spawn.position[0], spawn.position[1], spawn.position[2]],
      speed: player.speed,
      jumpImpulse: player.jumpImpulse,
      maxHp: player.maxHp,
      radius: player.radius ?? DEFAULT_PLAYER_RADIUS,
      height: player.height ?? DEFAULT_PLAYER_HEIGHT,
      cameraMode: player.cameraMode,
      weapon:
        player.weapon === undefined
          ? null
          : { cooldownSeconds: player.weapon.cooldownMs / 1000, damage: player.weapon.damage, projectileSpeed: player.weapon.projectileSpeed },
    },
    enemies: [],
    pickups: [],
    checkpoints: [],
    hazards: [],
    goals: scene.nodes
      .filter((n): n is GoalNode => n.kind === "goal")
      .map((g) => ({ id: g.id, position: [g.position[0], g.position[1], g.position[2]] as GameVec3, radius: g.radius, requiredKeys: g.requiredKeys ?? 0 })),
    killPlaneY: Math.min(minY, spawn.position[1]) - 20,
  };
  for (const e of entities) {
    switch (e.kind) {
      case "enemy":
        world.enemies.push({
          id: e.id,
          position: [e.position[0], e.position[1], e.position[2]],
          behavior: e.behavior,
          patrolRadius: e.patrolRadius,
          aggroRadius: e.aggroRadius,
          speed: e.speed,
          maxHp: e.maxHp,
          damage: e.damage,
          radius: e.radius ?? DEFAULT_ENEMY_RADIUS,
          dropItemId: e.dropItemId ?? null,
        });
        break;
      case "pickup":
        world.pickups.push({
          id: e.id,
          position: [e.position[0], e.position[1], e.position[2]],
          item: e.item,
          value: e.value ?? (e.item === "key" ? 1 : e.item === "health" ? 25 : 10),
          radius: e.radius ?? DEFAULT_PICKUP_RADIUS,
          hidden: dropped.has(e.id),
        });
        break;
      case "checkpoint":
        world.checkpoints.push({ id: e.id, position: [e.position[0], e.position[1], e.position[2]], radius: e.radius });
        break;
      case "hazard": {
        const [x, y, z] = e.position;
        const [sx, sy, sz] = e.size;
        world.hazards.push({ id: e.id, min: [x - sx / 2, y - sy / 2, z - sz / 2], max: [x + sx / 2, y + sy / 2, z + sz / 2], damagePerSecond: e.damagePerSecond });
        break;
      }
      case "door": {
        const triangles = doorTriangles.get(e.nodeId);
        if (triangles === undefined) throw new GameWorldError(`door "${e.id}" node "${e.nodeId}" is not a static or kinematic geometry node`);
        doors.push({
          id: e.id,
          nodeId: e.nodeId,
          requiredKeys: e.requiredKeys,
          triangles,
          hinge: e.hinge === undefined ? null : { pivot: [...e.hinge.pivot], axis: [...e.hinge.axis], angleRad: e.hinge.angleDeg * DEG2RAD },
          slide: e.slide === undefined ? null : [...e.slide],
          openSeconds: e.openSeconds ?? DEFAULT_DOOR_OPEN_SECONDS,
        });
        break;
      }
    }
  }
  return world;
}
