import { quatFromEulerDeg, quatMultiply, rotateVec } from "./math.js";
import type { GameEntitySpec, GeometrySpec, SceneAST, SceneNode, TerrainShape, Vec3 } from "./schema.js";
import { terrainHeightAt } from "./terrain.js";

/** v3 showcase preset: a complete playable action adventure compiled from one SceneAST. */

const fixed = { body: "static" as const };
const round = (value: number): number => Number(value.toFixed(4));
const v = (x: number, y: number, z: number): Vec3 => [round(x), round(y), round(z)];

const TERRAIN: TerrainShape = { kind: "terrain", size: [100, 3, 100], seed: 1337, roughness: 0.45, resolution: 40 };
const TERRAIN_CENTER: Vec3 = [0, 0, 0];
const ground = (x: number, z: number): number => terrainHeightAt(TERRAIN, TERRAIN_CENTER, x, z);

/** Citadel plateau top and drawbridge geometry (metres). */
const PLATEAU_TOP = 4;
const PLATEAU_FRONT_Z = -20;
const BRIDGE_LENGTH = 6;
const BRIDGE_THICKNESS = 0.4;
const LANDING_SOUTH_Z = -8;
const RAMP_LENGTH = 13;
const RAMP_THICKNESS = 0.4;

const STONE = { color: "#9a9384", roughness: 0.92, metalness: 0.04 };
const STONE_DARK = { color: "#5f5a52", roughness: 0.95, metalness: 0.04 };
const MOSS_STONE = { color: "#6f7a5c", roughness: 0.95, metalness: 0.02 };
const LAVA = { color: "#ff4d00", roughness: 0.6, metalness: 0, emissive: "#ff3300", emissiveIntensity: 2.2 };
const FLAME = { color: "#ffb347", roughness: 0.4, metalness: 0, emissive: "#ff8c1a", emissiveIntensity: 3 };

/** Nested CSG subtract of several openings from one solid. */
function carve(base: GeometrySpec, openings: GeometrySpec[]): GeometrySpec {
  return openings.reduce<GeometrySpec>((acc, tool) => ({ kind: "csg", operation: "subtract", base: acc, tool }), base);
}

/** Ramp rising toward -Z whose high end meets (0, topY, highZ) and whose low end sits on the terrain. */
function approachRamp(): SceneNode {
  const lowZGuess = LANDING_SOUTH_Z + RAMP_LENGTH * 0.95;
  const rise = PLATEAU_TOP - ground(0, lowZGuess);
  const angleDeg = round((Math.asin(Math.min(0.95, Math.max(0.05, rise / RAMP_LENGTH))) * 180) / Math.PI);
  const q = quatMultiply(quatFromEulerDeg([0, 90, 0]), quatFromEulerDeg([0, 0, angleDeg]));
  // High end of the top surface in the ramp's local frame is (+L/2, +t/2, 0).
  const highTop = rotateVec(q, [RAMP_LENGTH / 2, RAMP_THICKNESS / 2, 0]);
  // The slab's underside reaches further toward -Z than its top: butt the furthest corner flush
  // (1 mm clear) against the landing's south face so the two static parts never interpenetrate.
  let reachZ = Infinity;
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) reachZ = Math.min(reachZ, rotateVec(q, [(sx * RAMP_LENGTH) / 2, (sy * RAMP_THICKNESS) / 2, sz * 2])[2]);
    }
  }
  const center = v(0 - highTop[0], PLATEAU_TOP - highTop[1], LANDING_SOUTH_Z + 0.001 - reachZ);
  return {
    id: "approach-ramp",
    kind: "ramp",
    size: [RAMP_LENGTH, RAMP_THICKNESS, 4],
    angleDeg,
    rotationDeg: [0, 90, 0],
    position: center,
    material: STONE_DARK,
    physics: { body: "static", friction: 1 },
  };
}

/** 7. Chrono Citadel: terrain, CSG ruins, prefab pillars/torches, 3 sentinels, 3 keys and a drawbridge. */
export function chronoCitadel(): SceneAST {
  const spawnZ = 30;
  const spawn: Vec3 = v(0, ground(0, spawnZ) + 0.05, spawnZ);
  const keySpots: [string, number, number][] = [
    ["energy-key-west", -26, 8],
    ["energy-key-east", 27, -4],
  ];
  const sentinelSpots: [string, number, number, string | undefined][] = [
    ["sentinel-west", -22, 6, undefined],
    ["sentinel-east", 23, -2, undefined],
    ["sentinel-gate", 10, 6, "energy-key-sentinel"],
  ];
  const pillarSpots: [number, number, number][] = [
    [-8, 18, 0],
    [8, 18, 0],
    [-8, 8, 12],
    [8, 8, -9],
    [-14, -4, 25],
  ];
  const torchSpots: [number, number][] = [
    [-3, 2.5],
    [3, 2.5],
    [-6, -12],
    [6, -12],
  ];
  const bridgeCenterZ = PLATEAU_FRONT_Z + BRIDGE_THICKNESS / 2;
  const landingDepth = LANDING_SOUTH_Z - (PLATEAU_FRONT_Z + BRIDGE_LENGTH + BRIDGE_THICKNESS);
  const landingCenterZ = (PLATEAU_FRONT_Z + BRIDGE_LENGTH + BRIDGE_THICKNESS + LANDING_SOUTH_Z) / 2;
  const moatZ = (PLATEAU_FRONT_Z + PLATEAU_FRONT_Z + BRIDGE_LENGTH + BRIDGE_THICKNESS) / 2;
  const moatGround = ground(0, moatZ);

  const shrine = carve({ kind: "box", size: [10, 6, 8] }, [
    { kind: "box", size: [8.8, 5.6, 6.8], position: [0, -0.4, 0] },
    { kind: "box", size: [3, 4, 2], position: [0, -1, 4] },
    { kind: "cylinder", radiusTop: 1.5, radiusBottom: 1.5, height: 2, position: [0, 1, 4], rotationDeg: [90, 0, 0] },
    { kind: "box", size: [2.4, 1.6, 2], position: [-4.5, 0.6, -1] },
  ]);
  const gateWall = carve({ kind: "box", size: [30, 6, 1] }, [{ kind: "box", size: [4.2, 4.6, 1.4], position: [0, -0.7, 0] }]);

  const nodes: SceneNode[] = [
    { id: "valley-terrain", ...TERRAIN, position: TERRAIN_CENTER, material: MOSS_STONE, physics: fixed },
    { id: "citadel-plateau", kind: "box", size: [30, 5.5, 30], position: [0, PLATEAU_TOP - 2.75, PLATEAU_FRONT_Z - 15], material: STONE_DARK, physics: fixed },
    { id: "gate-wall", ...gateWall, snapTo: { target: "citadel-plateau", face: "top", align: "max", offset: [0, 0, 0] }, material: STONE, physics: fixed },
    { id: "temple-shrine", ...shrine, snapTo: { target: "citadel-plateau", face: "top", offset: [0, 0, -8] }, material: STONE, physics: fixed },
    {
      id: "gate-landing",
      kind: "box",
      size: [8, PLATEAU_TOP + 1.5, round(landingDepth)],
      position: v(0, (PLATEAU_TOP - 1.5) / 2, landingCenterZ),
      material: STONE_DARK,
      physics: fixed,
    },
    approachRamp(),
    {
      id: "drawbridge",
      kind: "box",
      size: [4, BRIDGE_LENGTH, BRIDGE_THICKNESS],
      position: v(0, PLATEAU_TOP - BRIDGE_THICKNESS + BRIDGE_LENGTH / 2, bridgeCenterZ),
      material: "warm-oak",
      physics: { body: "kinematic", friction: 1 },
    },
    { id: "lava-moat", kind: "box", size: [8, 0.3, BRIDGE_LENGTH], position: v(0, moatGround + 0.15, moatZ + 0.2), material: LAVA, physics: fixed },
    ...pillarSpots.map(([x, z, yaw], i): SceneNode => ({
      kind: "instance",
      id: `pillar-${i + 1}`,
      prefab: "ruined-pillar",
      position: v(x, ground(x, z) - 0.15, z),
      rotationDeg: [0, yaw, 0],
    })),
    ...torchSpots.map(([x, z], i): SceneNode => ({
      kind: "instance",
      id: `torch-${i + 1}`,
      prefab: "temple-torch",
      snapTo: { target: "citadel-plateau", face: "top", offset: [x, 0, z] },
    })),
    { id: "spawn", kind: "spawn", position: spawn },
    { id: "citadel-heart", kind: "goal", position: [0, PLATEAU_TOP + 1.2, PLATEAU_FRONT_Z - 23], radius: 1.4, requiredKeys: 3 },
    { id: "sun", kind: "light", position: [30, 40, 25], intensity: 2.6, color: "#ffe2b8", castShadow: true },
    { id: "rim", kind: "light", position: [-30, 18, -40], intensity: 0.8, color: "#7aa7ff" },
    { id: "hero-cam", kind: "camera", position: [24, 16, 40], target: [0, 2, -6], fov: 55, isHero: true },
  ];

  const entities: GameEntitySpec[] = [
    ...keySpots.map(([id, x, z]): GameEntitySpec => ({ kind: "pickup", id, item: "key", position: v(x, ground(x, z) + 1, z) })),
    { kind: "pickup", id: "energy-key-sentinel", item: "key", position: v(10, ground(10, 6) + 1, 6) },
    { kind: "pickup", id: "health-orb-1", item: "health", value: 35, position: v(-12, ground(-12, 20) + 1, 20) },
    { kind: "pickup", id: "health-orb-2", item: "health", value: 35, position: v(14, ground(14, 12) + 1, 12) },
    ...[-4, 0, 4].map((x, i): GameEntitySpec => ({ kind: "pickup", id: `chrono-coin-${i + 1}`, item: "coin", value: 10, position: v(x, ground(x, 20) + 1, 20) })),
    ...sentinelSpots.map(([id, x, z, drop]): GameEntitySpec => ({
      kind: "enemy",
      id,
      behavior: "patrol",
      position: v(x, ground(x, z) + 1.4, z),
      patrolRadius: 4,
      aggroRadius: 11,
      speed: 2.6,
      maxHp: 60,
      damage: 15,
      radius: 0.6,
      ...(drop === undefined ? {} : { dropItemId: drop }),
    })),
    { kind: "checkpoint", id: "landing-checkpoint", position: v(0, PLATEAU_TOP + 0.9, landingCenterZ), radius: 1.6 },
    { kind: "hazard", id: "moat-lava", position: v(0, moatGround + 1, moatZ + 0.2), size: [8, 2.4, BRIDGE_LENGTH], damagePerSecond: 30 },
    {
      kind: "door",
      id: "citadel-drawbridge",
      nodeId: "drawbridge",
      requiredKeys: 3,
      hinge: { pivot: v(0, PLATEAU_TOP - BRIDGE_THICKNESS, PLATEAU_FRONT_Z + BRIDGE_THICKNESS), axis: [1, 0, 0], angleDeg: 90 },
      openSeconds: 2.5,
    },
  ];

  return {
    name: "Chrono Citadel",
    gravity: [0, -9.81, 0],
    skyColor: "#1a1430",
    prefabs: {
      "ruined-pillar": [
        { id: "plinth", kind: "box", size: [1.3, 0.5, 1.3], position: [0, 0.25, 0], material: STONE, physics: fixed },
        { id: "shaft", kind: "cylinder", radiusTop: 0.38, radiusBottom: 0.45, height: 3.6, position: [0, 2.3, 0], material: STONE, physics: fixed },
        { id: "capital", kind: "box", size: [1.2, 0.4, 1.2], position: [0, 4.3, 0], material: STONE_DARK, physics: fixed },
      ],
      "temple-torch": [
        { id: "post", kind: "cylinder", radiusTop: 0.07, radiusBottom: 0.1, height: 1.6, position: [0, 0.8, 0], material: "anodized-dark", physics: fixed },
        { id: "flame", kind: "sphere", radius: 0.18, position: [0, 1.78, 0], material: FLAME, physics: fixed },
        { id: "glow", kind: "light", position: [0, 2.1, 0], intensity: 1.2, color: "#ff9b3d" },
      ],
    },
    nodes,
    player: {
      spawnId: "spawn",
      speed: 6,
      jumpImpulse: 6,
      maxHp: 100,
      cameraMode: "third-person",
      weapon: { cooldownMs: 250, damage: 20, projectileSpeed: 28 },
    },
    entities,
  };
}
