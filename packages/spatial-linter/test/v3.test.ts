import { beforeAll, describe, expect, it } from "vitest";
import { GAME_PRESETS, resolveScene, terrainHeightAt } from "@hyperstage/core";
import type { GameEntitySpec, PlayerSpec, SceneAST, SceneNode, TerrainShape, Vec3 } from "@hyperstage/core";
import {
  analyzeProgression,
  autoFixScene,
  getRapier,
  lintScene,
  passGameplay,
  rapierHeightfieldArgs,
  simulateScene,
} from "@hyperstage/spatial-linter";
import type { GameplayRule, LintReport } from "@hyperstage/spatial-linter";

const codes = (report: LintReport): string[] => report.diagnostics.map((d) => d.code);
const rules = (report: LintReport): (GameplayRule | undefined)[] =>
  report.diagnostics.filter((d) => d.code === "E06_BROKEN_GAMEPLAY_LOOP").map((d) => d.gameplayRule);

const TERRAIN: TerrainShape = { kind: "terrain", size: [20, 2, 20], seed: 7, roughness: 0.5, resolution: 16 };
const terrainNode: SceneNode = { id: "hills", ...TERRAIN, position: [0, 0, 0], physics: { body: "static" } };
const groundAt = (x: number, z: number): number => terrainHeightAt(TERRAIN, [0, 0, 0], x, z);

const player: PlayerSpec = { spawnId: "spawn", speed: 6, jumpImpulse: 6, maxHp: 100, cameraMode: "third-person" };
const arena: SceneNode = { id: "arena", kind: "box", size: [30, 0.5, 30], position: [0, -0.25, 0] };
const spawn: SceneNode = { id: "spawn", kind: "spawn", position: [0, 0.05, 10] };
const enemy = (id: string, position: Vec3): GameEntitySpec => ({
  kind: "enemy",
  id,
  position,
  behavior: "patrol",
  patrolRadius: 2,
  aggroRadius: 6,
  speed: 2,
  maxHp: 30,
  damage: 10,
});
const key = (id: string, position: Vec3): GameEntitySpec => ({ kind: "pickup", id, item: "key", position });
const game = (name: string, nodes: SceneNode[], entities: GameEntitySpec[]): SceneAST => ({
  name,
  gravity: [0, -9.81, 0],
  skyColor: "#08090A",
  nodes,
  player,
  entities,
});

/** A wall across z = 0 with a 2 m gateway closed by a door that swings open about x = -1. */
const walled = (goalKeys: number | undefined, keyPosition: Vec3, doorKeys = 1): SceneAST => {
  const goal: SceneNode =
    goalKeys === undefined
      ? { id: "goal", kind: "goal", position: [0, 1, -10], radius: 1 }
      : { id: "goal", kind: "goal", position: [0, 1, -10], radius: 1, requiredKeys: goalKeys };
  return game(
    "walled",
    [
      arena,
      { id: "wall-west", kind: "box", size: [14, 4, 1], position: [-8, 2, 0] },
      { id: "wall-east", kind: "box", size: [14, 4, 1], position: [8, 2, 0] },
      { id: "gate", kind: "box", size: [2, 4, 0.5], position: [0, 2, 0], physics: { body: "kinematic" } },
      { id: "tower", kind: "box", size: [2, 6, 2], position: [8, 3, 8] },
      spawn,
      goal,
    ],
    [
      key("key-a", keyPosition),
      { kind: "door", id: "gate-door", nodeId: "gate", requiredKeys: doorKeys, hinge: { pivot: [-1, 0, 0], axis: [0, 1, 0], angleDeg: 90 } },
    ],
  );
};

beforeAll(async () => {
  await getRapier();
});

describe("v3 terrain collider", () => {
  it("the Rapier heightfield matches the core terrain surface exactly", async () => {
    const rapier = await getRapier();
    const world = new rapier.World({ x: 0, y: -9.81, z: 0 });
    const centre: Vec3 = [3, 1.5, -2];
    const args = rapierHeightfieldArgs({ id: "hf", ...TERRAIN, position: centre });
    const collider = world.createCollider(
      rapier.ColliderDesc.heightfield(args.nrows, args.ncols, args.heights, { x: args.scale[0], y: args.scale[1], z: args.scale[2] }).setTranslation(
        centre[0],
        centre[1],
        centre[2],
      ),
    );
    let worst = 0;
    for (let i = 0; i < 64; i++) {
      const x = centre[0] - 9.7 + ((i * 7.31) % 19.4);
      const z = centre[2] - 9.7 + ((i * 3.77) % 19.4);
      const toi = collider.castRay(new rapier.Ray({ x, y: 50, z }, { x: 0, y: -1, z: 0 }), 100, true);
      expect(toi).toBeGreaterThan(0);
      worst = Math.max(worst, Math.abs(50 - toi - terrainHeightAt(TERRAIN, centre, x, z)));
    }
    world.free();
    expect(worst).toBeLessThan(1e-3);
  });

  it("dynamic bodies land on the terrain instead of falling through", async () => {
    const x = 2.3;
    const z = -1.7;
    const sim = await simulateScene(
      {
        name: "drop",
        gravity: [0, -9.81, 0],
        skyColor: "#08090A",
        nodes: [terrainNode, { id: "ball", kind: "box", size: [0.6, 0.6, 0.6], position: [x, groundAt(x, z) + 2, z], physics: { body: "dynamic" } }],
      },
      120,
    );
    const final = sim.finalTransforms.ball;
    expect(final).toBeDefined();
    const p = final?.position ?? [0, -100, 0];
    expect(p[1]).toBeGreaterThan(groundAt(p[0], p[2]) - 0.05);
    expect(p[1]).toBeLessThan(groundAt(x, z) + 1);
  });

  it("E01 exempts static parts embedded in terrain but flags sunken dynamic bodies", async () => {
    const report = await lintScene({
      name: "terrain-e01",
      gravity: [0, -9.81, 0],
      skyColor: "#08090A",
      nodes: [
        terrainNode,
        { id: "foundation", kind: "box", size: [3, 2, 3], position: [-4, groundAt(-4, 4), 4] },
        { id: "crate", kind: "box", size: [1, 1, 1], position: [4, groundAt(4, -4) + 0.2, -4], physics: { body: "dynamic" } },
      ],
    });
    const e01 = report.diagnostics.filter((d) => d.code === "E01_INTERPENETRATION");
    expect(e01.map((d) => d.nodeId)).toEqual(["crate"]);
    expect(e01[0]?.relatedNodeId).toBe("hills");
    expect(e01[0]?.metrics.mtvY ?? 0).toBeGreaterThan(0.25);
    const fixed = await autoFixScene({
      name: "terrain-e01-fix",
      gravity: [0, -9.81, 0],
      skyColor: "#08090A",
      nodes: [terrainNode, { id: "crate", kind: "box", size: [1, 1, 1], position: [4, groundAt(4, -4) + 0.2, -4], physics: { body: "dynamic" } }],
    });
    expect(codes(fixed.report)).not.toContain("E01_INTERPENETRATION");
  });

  it("navigation follows the terrain height", async () => {
    const report = await lintScene({
      name: "terrain-nav",
      gravity: [0, -9.81, 0],
      skyColor: "#08090A",
      nodes: [
        terrainNode,
        { id: "spawn", kind: "spawn", position: [-8, groundAt(-8, -8) + 0.05, -8] },
        { id: "goal", kind: "goal", position: [8, groundAt(8, 8) + 1, 8], radius: 1 },
      ],
    });
    expect(codes(report)).toEqual([]);
    expect(report.navPath.length).toBeGreaterThan(1);
    for (const p of report.navPath) expect(Math.abs(p[1] - groundAt(p[0], p[2]))).toBeLessThan(0.2);
  });
});

describe("v3 doors and keys on the nav grid", () => {
  it("a closed door blocks the goal until a reachable key opens it", async () => {
    const report = await lintScene(walled(undefined, [5, 1, 8]));
    expect(codes(report)).toEqual([]);
    expect(report.gameplay?.openedDoors).toEqual(["gate-door"]);
    expect(report.gameplay?.reachableKeys).toEqual(["key-a"]);
    expect(report.navPath.length).toBeGreaterThan(1);
  });

  it("a key-gated goal counts as reachable when enough keys are reachable", async () => {
    const report = await lintScene(walled(1, [5, 1, 8]));
    expect(report.valid).toBe(true);
    expect(report.gameplay).toEqual({ openedDoors: ["gate-door"], reachableKeys: ["key-a"], unreachableKeys: [], keysAvailable: 1, keysRequired: 1 });
  });
});

describe("v3 E06_BROKEN_GAMEPLAY_LOOP", () => {
  it("flags player maxHp <= 0", () => {
    const resolved = resolveScene(game("hp", [arena, spawn], []));
    const broken = { ...resolved, scene: { ...resolved.scene, player: { ...player, maxHp: 0 } } };
    const diagnostics = passGameplay(broken, analyzeProgression(broken));
    expect(diagnostics.map((d) => [d.code, d.gameplayRule, d.nodeId])).toEqual([["E06_BROKEN_GAMEPLAY_LOOP", "player_max_hp", "spawn"]]);
    expect(diagnostics[0]?.metrics.maxHp).toBe(0);
  });

  it("flags embedded enemies, enemies without ground and overlapping enemies", async () => {
    const report = await lintScene(
      game("enemies", [arena, spawn], [enemy("sunk", [3, 0.2, 3]), enemy("adrift", [40, 1, 0]), enemy("first", [-4, 1, -4]), enemy("second", [-4.3, 1, -4])]),
    );
    const e06 = report.diagnostics.filter((d) => d.code === "E06_BROKEN_GAMEPLAY_LOOP");
    expect(e06.map((d) => [d.gameplayRule, d.entityId])).toEqual([
      ["enemy_embedded", "sunk"],
      ["enemy_no_ground", "adrift"],
      ["enemy_overlap", "second"],
    ]);
    expect(e06[0]?.metrics.penetrationMeters).toBeCloseTo(0.3, 3);
    expect(e06[0]?.relatedNodeId).toBe("arena");
    expect(e06[0]?.suggestedEntityFix?.patch.position).toEqual([3, 0.75, 3]);
    expect(e06[2]?.metrics.overlapMeters).toBeCloseTo(0.7, 6);
    expect(e06.every((d) => d.suggestedEntityFix !== undefined)).toBe(true);
    expect(report.valid).toBe(false);
  });

  it("enemies floating too high above the ground are flagged", async () => {
    const report = await lintScene(game("float", [arena, spawn], [enemy("kite", [2, 7, 2])]));
    expect(rules(report)).toEqual(["enemy_no_ground"]);
    expect(report.diagnostics[0]?.metrics.groundGapMeters).toBeCloseTo(6.5, 6);
  });

  it("flags doors and goals whose required keys cannot all be collected", async () => {
    const report = await lintScene(walled(1, [8, 7, 8]));
    expect(rules(report)).toEqual(["keys_insufficient", "keys_insufficient", "key_unreachable"]);
    const [door, goal, stray] = report.diagnostics.filter((d) => d.code === "E06_BROKEN_GAMEPLAY_LOOP");
    expect(door?.entityId).toBe("gate-door");
    expect(door?.nodeId).toBe("gate");
    expect(goal?.nodeId).toBe("goal");
    expect(door?.metrics.keysMissing).toBe(1);
    expect(stray?.entityId).toBe("key-a");
    // The door stays closed, so the goal behind it is also unreachable (E04).
    expect(codes(report)).toContain("E04_UNREACHABLE_GOAL");
    expect(report.gameplay?.unreachableKeys).toEqual(["key-a"]);
    expect(report.gameplay?.openedDoors).toEqual([]);
  });

  it("a key dropped by an unreachable enemy is unreachable", async () => {
    const scene = walled(undefined, [8, 7, 8]);
    scene.entities = [
      ...(scene.entities ?? []).filter((e) => e.kind !== "pickup"),
      key("key-drop", [0, 1, -12]),
      { kind: "enemy", id: "warden", position: [0, 1, -12], behavior: "patrol", patrolRadius: 2, aggroRadius: 6, speed: 2, maxHp: 30, damage: 10, dropItemId: "key-drop" },
    ];
    const report = await lintScene(scene);
    const stray = report.diagnostics.find((d) => d.gameplayRule === "key_unreachable");
    expect(stray?.nodeId).toBe("key-drop");
    expect(stray?.entityId).toBe("warden");
    const fixed = await autoFixScene(scene);
    expect(fixed.report.valid).toBe(true);
    expect(fixed.report.gameplay?.reachableKeys).toEqual(["key-drop"]);
  });
});

describe("v3 autoFixScene for E06", () => {
  it("lifts embedded enemies, separates overlapping ones and moves stray enemies and keys, deterministically", async () => {
    const scene = game("fix-me", [arena, spawn, { id: "goal", kind: "goal", position: [0, 1, -10], radius: 1 }], [
      enemy("sunk", [3, 0.2, 3]),
      enemy("adrift", [40, 1, 0]),
      enemy("first", [-4, 1, -4]),
      enemy("second", [-4.3, 1, -4]),
    ]);
    const a = await autoFixScene(scene);
    const b = await autoFixScene(scene);
    expect(a.initialReport.valid).toBe(false);
    expect(a.report.valid).toBe(true);
    expect(a.applied.map((f) => [f.code, f.nodeId])).toEqual([
      ["E06_BROKEN_GAMEPLAY_LOOP", "sunk"],
      ["E06_BROKEN_GAMEPLAY_LOOP", "adrift"],
      ["E06_BROKEN_GAMEPLAY_LOOP", "second"],
    ]);
    expect(JSON.stringify(a.scene)).toBe(JSON.stringify(b.scene));
    const byId = new Map((a.scene.entities ?? []).map((e) => [e.id, e]));
    const sunk = byId.get("sunk");
    const second = byId.get("second");
    const adrift = byId.get("adrift");
    expect(sunk?.kind === "enemy" ? sunk.position : null).toEqual([3, 0.75, 3]);
    expect(second?.kind === "enemy" ? second.position : null).toEqual([-5.05, 1, -4]);
    const adriftPos: Vec3 = adrift?.kind === "enemy" ? adrift.position : [99, 99, 99];
    expect(Math.abs(adriftPos[0])).toBeLessThanOrEqual(15);
    expect(adriftPos[1]).toBeCloseTo(0.75, 6);
  });

  it("moves an unreachable key to the nearest reachable cell so the door opens", async () => {
    const fixed = await autoFixScene(walled(1, [8, 7, 8]));
    expect(fixed.initialReport.valid).toBe(false);
    expect(fixed.report.valid).toBe(true);
    expect(fixed.applied.map((f) => [f.code, f.nodeId])).toEqual([["E06_BROKEN_GAMEPLAY_LOOP", "key-a"]]);
    const moved = (fixed.scene.entities ?? []).find((e) => e.id === "key-a");
    const p: Vec3 = moved?.kind === "pickup" ? moved.position : [0, 0, 0];
    expect(p[1]).toBeCloseTo(1, 6);
    expect(Math.hypot(p[0] - 8, p[2] - 8)).toBeLessThan(2);
    expect(fixed.report.gameplay?.openedDoors).toEqual(["gate-door"]);
  });
});

describe("v3 Preset 7", () => {
  it("Chrono Citadel lints with zero diagnostics and a path across the opened drawbridge", async () => {
    const preset = GAME_PRESETS.find((p) => p.id === "chrono-citadel");
    expect(preset).toBeDefined();
    const report = await lintScene(preset?.scene);
    expect(report.diagnostics).toEqual([]);
    expect(report.valid).toBe(true);
    expect(report.gameplay?.openedDoors).toEqual(["citadel-drawbridge"]);
    expect(report.gameplay?.keysAvailable).toBe(3);
    expect(report.gameplay?.unreachableKeys).toEqual([]);
    const last = report.navPath[report.navPath.length - 1];
    expect(last).toBeDefined();
    // The path ends inside the shrine on the plateau (top at y = 4), past the drawbridge at z = -20.
    expect(last?.[1] ?? 0).toBeCloseTo(4, 1);
    expect(last?.[2] ?? 0).toBeLessThan(-20);
  });
});
