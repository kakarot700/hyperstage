import { round6, roundVec } from "@hyperstage/core";
import type { EnemyEntity, GoalNode, ResolvedGeometry, ResolvedScene, Vec3 } from "@hyperstage/core";
import { broadphaseOf } from "./broadphase.js";
import { contact, lintMeshOf, meshContact, meshProxyOf, shapeOf } from "./geometry.js";
import type { Shape } from "./geometry.js";
import { columnSurfaces } from "./pass-navmesh.js";
import { KEY_FLOAT_M, nearestReachablePoint } from "./progression.js";
import type { Progression } from "./progression.js";
import { isTerrain, terrainTopAt } from "./terrain.js";
import type { GameplayRule, SpatialDiagnostic } from "./types.js";

/** Penetration of an enemy body into level geometry above this is "embedded". */
export const ENEMY_EMBED_TOLERANCE_M = 0.01;
/** An enemy hovering more than this above the nearest surface below it has no ground. */
export const ENEMY_MAX_GROUND_GAP_M = 4;
/** Gap the auto-fixer leaves between a lifted / moved enemy and the surface beneath it. */
export const ENEMY_GROUND_CLEARANCE_M = 0.25;
/** Extra separation the auto-fixer adds between two enemies it pushes apart. */
export const ENEMY_SEPARATION_SLACK_M = 0.05;

const DEFAULT_ENEMY_RADIUS = 0.5;

function radiusOf(enemy: EnemyEntity): number {
  return enemy.radius ?? DEFAULT_ENEMY_RADIUS;
}

/** The enemy body as a resolved static sphere, so mesh-proxy contact can be reused. */
function enemyGeometry(enemy: EnemyEntity, center: Vec3 = enemy.position): ResolvedGeometry {
  const r = radiusOf(enemy);
  return {
    id: enemy.id,
    node: { id: enemy.id, kind: "sphere", radius: r, position: center },
    center,
    quaternion: [0, 0, 0, 1],
    localHalf: [r, r, r],
    halfExtents: [r, r, r],
    min: [center[0] - r, center[1] - r, center[2] - r],
    max: [center[0] + r, center[1] + r, center[2] + r],
    order: -1,
  };
}

/** Sample offsets over the enemy's footprint disk (centre plus two rings of eight). */
function footprint(r: number): [number, number][] {
  const out: [number, number][] = [[0, 0]];
  for (const k of [0.5, 0.9]) {
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      out.push([Math.cos(a) * r * k, Math.sin(a) * r * k]);
    }
  }
  return out;
}

/** Deepest penetration of the enemy sphere into any level body, with that body's id. */
export function enemyEmbedding(geometry: readonly ResolvedGeometry[], enemy: EnemyEntity): { depth: number; bodyId: string | null } {
  const sphere = enemyGeometry(enemy);
  const r = radiusOf(enemy);
  const c = enemy.position;
  const shape: Shape = { type: "sphere", center: c, radius: r };
  let best = { depth: 0, bodyId: null as string | null };
  for (const index of broadphaseOf(geometry).query(sphere.min, sphere.max)) {
    const g = geometry[index];
    if (g === undefined) continue;
    if (g.max[0] <= sphere.min[0] || sphere.max[0] <= g.min[0]) continue;
    if (g.max[1] <= sphere.min[1] || sphere.max[1] <= g.min[1]) continue;
    if (g.max[2] <= sphere.min[2] || sphere.max[2] <= g.min[2]) continue;
    let depth = 0;
    if (isTerrain(g)) {
      for (const [dx, dz] of footprint(r)) {
        const ground = terrainTopAt(g, c[0] + dx, c[2] + dz);
        if (ground === null) continue;
        const underside = c[1] - Math.sqrt(Math.max(0, r * r - dx * dx - dz * dz));
        depth = Math.max(depth, ground - underside);
      }
    } else {
      const mesh = meshProxyOf(g);
      const proxy = contact(shape, shapeOf(g));
      depth = mesh === null ? proxy.depth : meshContact(lintMeshOf(sphere), mesh, proxy.normal).depth;
    }
    if (depth > best.depth) best = { depth, bodyId: g.id };
  }
  return best;
}

/** Enemy centre over a nav cell at height `h`, ENEMY_GROUND_CLEARANCE_M above it. */
function hoverOver(enemy: EnemyEntity, q: Vec3): Vec3 {
  return roundVec([q[0], q[1] + radiusOf(enemy) + ENEMY_GROUND_CLEARANCE_M, q[2]]);
}

/** True when the enemy placed over cell `q` would be clear of every level body. */
function clearOver(geometry: readonly ResolvedGeometry[], enemy: EnemyEntity, q: Vec3): boolean {
  return enemyEmbedding(geometry, { ...enemy, position: hoverOver(enemy, q) }).depth <= ENEMY_EMBED_TOLERANCE_M;
}

/** Highest solid top under the enemy footprint among spans whose bottom lies below `below` (the sphere's top). */
function highestTopUnder(geometry: readonly ResolvedGeometry[], enemy: EnemyEntity, below: number): number | null {
  const r = radiusOf(enemy);
  const c = enemy.position;
  let top: number | null = null;
  const candidates = broadphaseOf(geometry).query([c[0] - r, c[1], c[2] - r], [c[0] + r, c[1], c[2] + r]);
  for (const [dx, dz] of footprint(r)) {
    for (const index of candidates) {
      const g = geometry[index];
      if (g === undefined) continue;
      for (const s of columnSurfaces(g, c[0] + dx, c[2] + dz)) {
        if (s.bottom >= below) continue;
        if (top === null || s.top > top) top = s.top;
      }
    }
  }
  return top;
}

/** Highest surface top at the enemy's centre column at or below its underside (null: nothing below). */
export function groundBelow(geometry: readonly ResolvedGeometry[], enemy: EnemyEntity): number | null {
  const c = enemy.position;
  const underside = c[1] - radiusOf(enemy);
  let top: number | null = null;
  for (const index of broadphaseOf(geometry).query(c, c)) {
    const g = geometry[index];
    if (g === undefined) continue;
    for (const s of columnSurfaces(g, c[0], c[2])) {
      if (s.top > underside + ENEMY_EMBED_TOLERANCE_M) continue;
      if (top === null || s.top > top) top = s.top;
    }
  }
  return top;
}

function diagnostic(
  rule: GameplayRule,
  nodeId: string,
  message: string,
  metrics: Record<string, number>,
  extra: Partial<SpatialDiagnostic> = {},
): SpatialDiagnostic {
  return { code: "E06_BROKEN_GAMEPLAY_LOOP", severity: "error", nodeId, message, metrics, gameplayRule: rule, ...extra };
}

/**
 * Pass 6 (E06_BROKEN_GAMEPLAY_LOOP): player maxHp > 0; every enemy clear of the level geometry
 * with ground beneath it and not overlapping another enemy; every door / goal with requiredKeys
 * backed by enough collectable keys (doors closed until the reachable keys unlock them).
 */
export function passGameplay(resolved: ResolvedScene, progression: Progression): SpatialDiagnostic[] {
  const out: SpatialDiagnostic[] = [];
  const scene = resolved.scene;
  const geometry = resolved.geometry;
  const player = scene.player;
  if (player !== undefined && !(player.maxHp > 0)) {
    out.push(
      diagnostic("player_max_hp", player.spawnId, `Player maxHp is ${player.maxHp}; the player would start dead`, {
        maxHp: Number.isFinite(player.maxHp) ? player.maxHp : 0,
      }),
    );
  }

  const enemies = (scene.entities ?? []).filter((e): e is EnemyEntity => e.kind === "enemy");
  for (const enemy of enemies) {
    const r = radiusOf(enemy);
    const c = enemy.position;
    const embed = enemyEmbedding(geometry, enemy);
    if (embed.depth > ENEMY_EMBED_TOLERANCE_M) {
      const top = highestTopUnder(geometry, enemy, c[1] + r);
      const lifted: Vec3 = roundVec([c[0], (top ?? c[1] - r) + r + ENEMY_GROUND_CLEARANCE_M, c[2]]);
      out.push(
        diagnostic(
          "enemy_embedded",
          enemy.id,
          `Enemy "${enemy.id}" is embedded ${(embed.depth * 1000).toFixed(1)} mm in "${embed.bodyId ?? "level"}"`,
          { penetrationMeters: round6(embed.depth), liftMeters: round6(lifted[1] - c[1]) },
          {
            entityId: enemy.id,
            ...(embed.bodyId === null ? {} : { relatedNodeId: embed.bodyId }),
            suggestedEntityFix: {
              entityId: enemy.id,
              patch: { position: lifted },
              rationale: `Lift enemy "${enemy.id}" onto the top of the geometry under it, ${ENEMY_GROUND_CLEARANCE_M} m clear.`,
            },
          },
        ),
      );
      continue;
    }
    const ground = groundBelow(geometry, enemy);
    const gap = ground === null ? null : c[1] - r - ground;
    if (gap === null || gap > ENEMY_MAX_GROUND_GAP_M) {
      const target = nearestReachablePoint(progression.grid, progression.reach, c, (q) => clearOver(geometry, enemy, q));
      const d = diagnostic(
        "enemy_no_ground",
        enemy.id,
        gap === null
          ? `Enemy "${enemy.id}" has no ground beneath it`
          : `Enemy "${enemy.id}" floats ${gap.toFixed(2)} m above the ground (max ${ENEMY_MAX_GROUND_GAP_M} m)`,
        gap === null ? { groundFound: 0 } : { groundGapMeters: round6(gap) },
        { entityId: enemy.id },
      );
      if (target !== null) {
        d.suggestedEntityFix = {
          entityId: enemy.id,
          patch: { position: hoverOver(enemy, target) },
          rationale: `Move enemy "${enemy.id}" over the nearest walkable ground the player can reach.`,
        };
      }
      out.push(d);
    }
  }

  for (let i = 0; i < enemies.length; i++) {
    const a = enemies[i];
    if (a === undefined) continue;
    for (let j = i + 1; j < enemies.length; j++) {
      const b = enemies[j];
      if (b === undefined) continue;
      const ra = radiusOf(a);
      const rb = radiusOf(b);
      const d3 = Math.hypot(b.position[0] - a.position[0], b.position[1] - a.position[1], b.position[2] - a.position[2]);
      const overlap = ra + rb - d3;
      if (overlap <= ENEMY_EMBED_TOLERANCE_M) continue;
      const dx = b.position[0] - a.position[0];
      const dz = b.position[2] - a.position[2];
      const dh = Math.hypot(dx, dz);
      const dir: [number, number] = dh < 1e-6 ? [1, 0] : [dx / dh, dz / dh];
      const reach = ra + rb + ENEMY_SEPARATION_SLACK_M;
      const moved: Vec3 = roundVec([a.position[0] + dir[0] * reach, b.position[1], a.position[2] + dir[1] * reach]);
      out.push(
        diagnostic("enemy_overlap", b.id, `Enemies "${a.id}" and "${b.id}" overlap by ${(overlap * 1000).toFixed(1)} mm`, { overlapMeters: round6(overlap) }, {
          entityId: b.id,
          relatedNodeId: a.id,
          suggestedEntityFix: {
            entityId: b.id,
            patch: { position: moved },
            rationale: `Push enemy "${b.id}" horizontally away from "${a.id}" until their bodies are ${ENEMY_SEPARATION_SLACK_M} m apart.`,
          },
        }),
      );
    }
  }

  if (progression.spawn !== null) {
    const available = progression.keysAvailable;
    let deficit = false;
    for (const door of progression.doors) {
      if (door.requiredKeys <= available) continue;
      deficit = true;
      out.push(
        diagnostic(
          "keys_insufficient",
          door.nodeId,
          `Door "${door.id}" needs ${door.requiredKeys} keys but only ${available} can be collected`,
          { keysMissing: door.requiredKeys - available, keysRequired: door.requiredKeys, keysAvailable: available },
          { entityId: door.id },
        ),
      );
    }
    const goals = scene.nodes.filter((n): n is GoalNode => n.kind === "goal" && (n.requiredKeys ?? 0) > available);
    for (const goal of goals) {
      deficit = true;
      const required = goal.requiredKeys ?? 0;
      out.push(
        diagnostic("keys_insufficient", goal.id, `Goal "${goal.id}" needs ${required} keys but only ${available} can be collected`, {
          keysMissing: required - available,
          keysRequired: required,
          keysAvailable: available,
        }),
      );
    }
    if (deficit) {
      for (const key of progression.keys) {
        if (key.reachable) continue;
        const enemy = key.droppedBy;
        const anchor = enemy === null ? key.pickup.position : enemy.position;
        const target = nearestReachablePoint(progression.initialGrid, progression.initialReach, anchor, (q) =>
          enemy === null ? true : clearOver(geometry, enemy, q),
        );
        const d = diagnostic(
          "key_unreachable",
          key.pickup.id,
          enemy === null
            ? `Key "${key.pickup.id}" cannot be reached from the spawn`
            : `Key "${key.pickup.id}" drops from enemy "${enemy.id}", which the player cannot reach`,
          { keyValue: key.value },
          { entityId: enemy === null ? key.pickup.id : enemy.id },
        );
        if (target !== null) {
          d.suggestedEntityFix =
            enemy === null
              ? {
                  entityId: key.pickup.id,
                  patch: { position: roundVec([target[0], target[1] + KEY_FLOAT_M, target[2]]) },
                  rationale: `Move key "${key.pickup.id}" over the nearest walkable cell reachable with every door closed.`,
                }
              : {
                  entityId: enemy.id,
                  patch: { position: hoverOver(enemy, target) },
                  rationale: `Move enemy "${enemy.id}" (it drops key "${key.pickup.id}") over the nearest walkable cell reachable with every door closed.`,
                };
        }
        out.push(d);
      }
    }
  }
  return out;
}
