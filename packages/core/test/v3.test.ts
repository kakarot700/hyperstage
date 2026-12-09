import { describe, expect, it } from "vitest";
import {
  ALL_PRESETS,
  GAME_PRESETS,
  PRESETS,
  SceneValidationError,
  buildGameWorld,
  buildSceneMeshes,
  buildShapeMesh,
  checkManifold,
  createGameSimulation,
  expandPrefabs,
  getPreset,
  meshBounds,
  meshVolume,
  parseScene,
  resolveScene,
  terrainHeightAt,
  terrainHeightfield,
} from "@hyperstage/core";
import type { GameEvent, GameInput, GameWorldData, SceneAST, SceneNode, TerrainShape } from "@hyperstage/core";

const scene = (nodes: SceneNode[], extra: Partial<SceneAST> = {}): SceneAST => ({
  name: "v3",
  gravity: [0, -9.81, 0],
  skyColor: "#08090A",
  nodes,
  ...extra,
});

const terrain: TerrainShape = { kind: "terrain", size: [40, 6, 30], seed: 42, roughness: 0.6, resolution: 24 };

describe("terrain primitive", () => {
  it("is deterministic per seed and differs across seeds", () => {
    const a = buildShapeMesh(terrain);
    const b = buildShapeMesh(terrain);
    expect(Array.from(a.positions)).toEqual(Array.from(b.positions));
    expect(Array.from(a.indices)).toEqual(Array.from(b.indices));
    const other = terrainHeightfield({ ...terrain, seed: 43 });
    expect(Array.from(other.heights)).not.toEqual(Array.from(terrainHeightfield(terrain).heights));
  });

  it("builds a closed, outward-wound manifold inside its bounding box", () => {
    for (const resolution of [4, 24, 64]) {
      const mesh = buildShapeMesh({ ...terrain, resolution });
      const report = checkManifold(mesh);
      expect(report.closed).toBe(true);
      expect(report.boundaryEdges).toBe(0);
      expect(report.inconsistentEdges).toBe(0);
      expect(meshVolume(mesh)).toBeGreaterThan(0);
      const bounds = meshBounds(mesh);
      expect(bounds.min[0]).toBeCloseTo(-20, 5);
      expect(bounds.max[2]).toBeCloseTo(15, 5);
      expect(bounds.min[1]).toBeCloseTo(-3, 5);
      expect(bounds.max[1]).toBeLessThanOrEqual(3 + 1e-6);
    }
  });

  it("resolves with its position as the bbox centre and reports exact surface heights", () => {
    const resolved = resolveScene(scene([{ id: "land", ...terrain, position: [5, 1, -2] }]));
    const g = resolved.byId.get("land");
    expect(g?.min).toEqual([-15, -2, -17]);
    expect(g?.max).toEqual([25, 4, 13]);
    const field = terrainHeightfield(terrain);
    const corner = field.heights[0] ?? 0;
    expect(terrainHeightAt(terrain, [5, 1, -2], -15, -17)).toBeCloseTo(corner + 1, 9);
    const h = terrainHeightAt(terrain, [5, 1, -2], 3.3, 1.7);
    expect(h).toBeGreaterThan(-2);
    expect(h).toBeLessThanOrEqual(4);
  });

  it("rejects rotated or dynamic terrain", () => {
    expect(() => parseScene(scene([{ id: "t", ...terrain, rotationDeg: [0, 10, 0] }]))).toThrow(SceneValidationError);
    expect(() => parseScene(scene([{ id: "t", ...terrain, physics: { body: "dynamic" } }]))).toThrow(/static/);
    expect(() => parseScene(scene([{ id: "t", ...terrain, resolution: 500 }]))).toThrow(SceneValidationError);
  });
});

const pillarPrefab: SceneNode[] = [
  { id: "base", kind: "box", size: [1, 0.5, 1], position: [0, 0.25, 0] },
  { id: "shaft", kind: "cylinder", radiusTop: 0.3, radiusBottom: 0.3, height: 3, position: [0, 2, 0] },
  { id: "cap", kind: "box", size: [1.2, 0.3, 1.2], snapTo: { target: "shaft", face: "top" } },
  { id: "lamp", kind: "light", position: [0, 4, 0], intensity: 1 },
];

describe("prefabs and instances", () => {
  it("expands instances into prefixed, transformed nodes", () => {
    const s = parseScene(
      scene(
        [
          { id: "floor", kind: "box", size: [20, 1, 20], position: [0, -0.5, 0] },
          { kind: "instance", id: "p1", prefab: "pillar", position: [4, 0, -3] },
          { kind: "instance", id: "p2", prefab: "pillar", position: [-4, 0, 3], rotationDeg: [0, 90, 0], overrides: { shaft: { material: "brushed-metal" } } },
        ],
        { prefabs: { pillar: pillarPrefab } },
      ),
    );
    const { scene: flat, instances } = expandPrefabs(s);
    expect(flat.prefabs).toBeUndefined();
    expect(flat.nodes.some((n) => n.kind === "instance")).toBe(false);
    expect(instances.get("p1")).toEqual(["p1.base", "p1.shaft", "p1.cap", "p1.lamp"]);
    const resolved = resolveScene(s);
    expect(resolved.sourceScene).toBe(s);
    expect(resolved.byId.get("p1.base")?.center).toEqual([4, 0.25, -3]);
    expect(resolved.byId.get("p1.shaft")?.center).toEqual([4, 2, -3]);
    expect(resolved.byId.get("p1.cap")?.center).toEqual([4, 3.65, -3]);
    expect(resolved.byId.get("p2.base")?.center).toEqual([-4, 0.25, 3]);
    expect(resolved.byId.get("p2.shaft")?.node.material).toBe("brushed-metal");
    expect(resolved.byId.get("p2.base")?.node.rotationDeg?.[1]).toBeCloseTo(90, 6);
    const lamp = resolved.bakedScene.nodes.find((n) => n.id === "p1.lamp");
    expect(lamp?.kind === "light" ? lamp.position : null).toEqual([4, 4, -3]);
  });

  it("snaps a whole instance with instance-level snapTo", () => {
    const resolved = resolveScene(
      parseScene(
        scene(
          [
            { id: "table", kind: "box", size: [4, 1, 4], position: [0, 3, 0] },
            { kind: "instance", id: "t1", prefab: "pillar", snapTo: { target: "table", face: "top", offset: [1, 0, 1] } },
          ],
          { prefabs: { pillar: pillarPrefab } },
        ),
      ),
    );
    // Table top is y = 3.5: base sits on it, shaft keeps its relative offset, the lamp follows.
    expect(resolved.byId.get("t1.base")?.center).toEqual([1, 3.75, 1]);
    expect(resolved.byId.get("t1.shaft")?.center).toEqual([1, 5.5, 1]);
    expect(resolved.byId.get("t1.cap")?.center).toEqual([1, 7.15, 1]);
    const lamp = resolved.scene.nodes.find((n) => n.id === "t1.lamp");
    expect(lamp?.kind === "light" ? lamp.position : null).toEqual([1, 7.5, 1]);
  });

  it("lets other nodes target expanded ids and validates prefab references", () => {
    const ok = scene(
      [
        { kind: "instance", id: "p1", prefab: "pillar", position: [0, 0, 0] },
        { id: "orb", kind: "sphere", radius: 0.3, snapTo: { target: "p1.cap", face: "top" } },
      ],
      { prefabs: { pillar: pillarPrefab } },
    );
    expect(resolveScene(parseScene(ok)).byId.get("orb")?.center).toEqual([0, 4.1, 0]);
    expect(() => parseScene(scene([{ kind: "instance", id: "x", prefab: "missing" }]))).toThrow(/unknown prefab/);
    expect(() =>
      parseScene(scene([{ kind: "instance", id: "x", prefab: "pillar", overrides: { nope: { material: "warm-oak" } } }], { prefabs: { pillar: pillarPrefab } })),
    ).toThrow(/unknown prefab child/);
    expect(() =>
      parseScene(scene([{ kind: "spawn", id: "p1.base", position: [0, 0, 0] }, { kind: "instance", id: "p1", prefab: "pillar" }], { prefabs: { pillar: pillarPrefab } })),
    ).toThrow(/duplicate/);
    expect(() => parseScene(scene([], { prefabs: { bad: [{ id: "c", kind: "camera", position: [0, 0, 0], target: [0, 0, 1] }] } }))).toThrow(/geometry and light/);
  });

  it("leaves scenes without prefabs untouched (v2 backward compatibility)", () => {
    const withoutPrefabs = PRESETS.filter((p) => p.scene.prefabs === undefined && !p.scene.nodes.some((n) => n.kind === "instance"));
    expect(withoutPrefabs.map((p) => p.index)).toEqual([1, 2, 3, 4, 5, 6]);
    for (const preset of withoutPrefabs) {
      const resolved = resolveScene(preset.scene);
      expect(resolved.scene).toBe(preset.scene);
    }
  });
});

describe("gameplay schema", () => {
  const base = (extra: Partial<SceneAST>): SceneAST =>
    scene([{ id: "floor", kind: "box", size: [10, 1, 10], position: [0, -0.5, 0] }, { id: "s", kind: "spawn", position: [0, 0, 0] }, { id: "gate", kind: "box", size: [2, 2, 0.2], position: [0, 1, -3] }], extra);
  const player = { spawnId: "s", speed: 5, jumpImpulse: 5, maxHp: 100, cameraMode: "third-person" as const };

  it("accepts a valid player and entity set", () => {
    expect(() =>
      parseScene(
        base({
          player,
          entities: [
            { kind: "pickup", id: "k", item: "key", position: [2, 1, 0] },
            { kind: "door", id: "d", nodeId: "gate", requiredKeys: 1, slide: [0, 3, 0] },
            { kind: "enemy", id: "e", behavior: "turret", position: [3, 1, 3], patrolRadius: 0, aggroRadius: 8, speed: 0, maxHp: 10, damage: 5 },
          ],
        }),
      ),
    ).not.toThrow();
  });

  it("rejects broken references and impossible key counts", () => {
    expect(() => parseScene(base({ player: { ...player, spawnId: "floor" } }))).toThrow(/spawn node/);
    expect(() => parseScene(base({ player: { ...player, maxHp: 0 } }))).toThrow(SceneValidationError);
    expect(() => parseScene(base({ entities: [{ kind: "door", id: "d", nodeId: "gate", requiredKeys: 2, slide: [0, 3, 0] }, { kind: "pickup", id: "k", item: "key", position: [0, 1, 0] }] }))).toThrow(/requires 2 keys/);
    expect(() => parseScene(base({ entities: [{ kind: "door", id: "d", nodeId: "nope", requiredKeys: 0, slide: [0, 1, 0] }] }))).toThrow(/not a geometry node/);
    expect(() => parseScene(base({ entities: [{ kind: "enemy", id: "e", behavior: "patrol", position: [0, 1, 0], patrolRadius: 2, aggroRadius: 4, speed: 1, maxHp: 5, damage: 1, dropItemId: "ghost" }] }))).toThrow(/not a pickup/);
    expect(() => parseScene(base({ entities: [{ kind: "checkpoint", id: "floor", position: [0, 1, 0], radius: 1 }] }))).toThrow(/duplicate id/);
    expect(() => parseScene(scene([{ id: "g", kind: "goal", position: [0, 0, 0], radius: 1, requiredKeys: 1 }]))).toThrow(/keys/);
  });
});

/** Small arena: floor, a gate door that slides up after 1 key, a goal behind it, a key and an enemy that drops a coin. */
function arena(): SceneAST {
  return parseScene(
    scene(
      [
        { id: "floor", kind: "box", size: [20, 1, 30], position: [0, -0.5, -5] },
        { id: "wall-l", kind: "box", size: [8, 4, 0.5], position: [-6, 2, -6] },
        { id: "wall-r", kind: "box", size: [8, 4, 0.5], position: [6, 2, -6] },
        { id: "gate", kind: "box", size: [4, 4, 0.5], position: [0, 2, -6] },
        { id: "s", kind: "spawn", position: [0, 0.02, 4] },
        { id: "exit", kind: "goal", position: [0, 1, -14], radius: 1, requiredKeys: 1 },
      ],
      {
        player: { spawnId: "s", speed: 6, jumpImpulse: 5, maxHp: 100, cameraMode: "third-person", weapon: { cooldownMs: 200, damage: 25, projectileSpeed: 30 } },
        entities: [
          { kind: "pickup", id: "key-1", item: "key", position: [0, 1, 0] },
          { kind: "pickup", id: "loot", item: "coin", value: 50, position: [0, 1, 0] },
          { kind: "enemy", id: "drone", behavior: "turret", position: [6, 1.3, 4], patrolRadius: 0, aggroRadius: 3, speed: 0, maxHp: 50, damage: 5, dropItemId: "loot" },
          { kind: "door", id: "gate-door", nodeId: "gate", requiredKeys: 1, slide: [0, 5, 0], openSeconds: 0.5 },
        ],
      },
    ),
  );
}

/** Scripted input track: shoot east at the drone, then walk north through the gate to the goal. */
function script(tick: number): GameInput {
  const aimEast = -Math.PI / 2;
  if (tick < 60) return { moveX: 0, moveZ: 0, jump: false, fire: true, aimYaw: aimEast, aimPitch: 0 };
  if (tick === 70) return { moveX: 0, moveZ: 0, jump: true, fire: false, aimYaw: 0, aimPitch: 0 };
  return { moveX: 0, moveZ: -1, jump: false, fire: false, aimYaw: 0, aimPitch: 0 };
}

function run(world: GameWorldData, ticks: number, seed = 1): { log: GameEvent[]; final: string } {
  const sim = createGameSimulation(world, { seed });
  for (let t = 0; t < ticks; t++) sim.step(script(t));
  return { log: sim.eventLog(), final: JSON.stringify(sim.getState()) };
}

describe("deterministic game simulation", () => {
  it("compiles a JSON-only world", () => {
    const world = buildGameWorld(arena());
    expect(JSON.parse(JSON.stringify(world))).toEqual(world);
    expect(world.staticTriangles.length % 9).toBe(0);
    expect(world.doors[0]?.triangles.length).toBe(12 * 9);
    expect(world.pickups.find((p) => p.id === "loot")?.hidden).toBe(true);
  });

  it("same inputs give the same event log and state", () => {
    const world = buildGameWorld(arena());
    const a = run(world, 420);
    const b = run(JSON.parse(JSON.stringify(world)) as GameWorldData, 420);
    expect(a.log.length).toBeGreaterThan(5);
    expect(a.log).toEqual(b.log);
    expect(a.final).toBe(b.final);
  });

  it("plays the whole loop: shoot, defeat + drop, jump, key, door, victory", () => {
    const { log, final } = run(buildGameWorld(arena()), 420);
    const types = log.map((e) => e.type);
    for (const t of ["shoot", "hit", "enemyDefeat", "jump", "land", "pickup", "doorUnlock", "doorOpened", "victory"]) expect(types).toContain(t);
    const order = (t: string): number => types.indexOf(t as GameEvent["type"]);
    expect(order("enemyDefeat")).toBeLessThan(order("doorUnlock"));
    expect(order("doorUnlock")).toBeLessThan(order("doorOpened"));
    expect(order("doorOpened")).toBeLessThan(order("victory"));
    const state = JSON.parse(final) as { status: string; player: { keys: number; score: number } };
    expect(state.status).toBe("victory");
    expect(state.player.keys).toBe(1);
    expect(state.player.score).toBe(100);
  });

  it("closed doors block the player and hazards / falls cost HP", () => {
    const world = buildGameWorld(arena());
    world.pickups = world.pickups.filter((p) => p.item !== "key");
    const sim = createGameSimulation(world);
    for (let t = 0; t < 300; t++) sim.step({ moveX: 0, moveZ: -1, jump: false, fire: false, aimYaw: 0, aimPitch: 0 });
    expect(sim.getState().player.position[2]).toBeGreaterThan(-6);
    expect(sim.getState().status).toBe("playing");

    const pit = createGameSimulation({ ...world, hazards: [{ id: "lava", min: [-10, -1, -20], max: [10, 2, 10], damagePerSecond: 40 }] });
    let events: GameEvent[] = [];
    for (let t = 0; t < 400; t++) events = events.concat(pit.step({ moveX: 0, moveZ: 0, jump: false, fire: false, aimYaw: 0, aimPitch: 0 }));
    expect(events.some((e) => e.type === "gameOver")).toBe(true);
    expect(pit.getState().status).toBe("dead");
    const back = pit.step({ moveX: 0, moveZ: 0, jump: false, fire: false, aimYaw: 0, aimPitch: 0, respawn: true });
    expect(back.some((e) => e.type === "respawn")).toBe(true);
    expect(pit.getState().player.hp).toBe(100);
  });

  it("is self-contained so it can be inlined via toString()", () => {
    const source = createGameSimulation.toString();
    const factory = new Function(`return (${source});`)() as typeof createGameSimulation;
    const world = buildGameWorld(arena());
    const inlined = factory(world);
    const direct = createGameSimulation(world);
    for (let t = 0; t < 240; t++) {
      inlined.step(script(t));
      direct.step(script(t));
    }
    expect(inlined.eventLog()).toEqual(direct.eventLog());
  });
});

describe("Preset 7: Chrono Citadel", () => {
  const preset = getPreset(7);

  it("is registered as a playable game preset", () => {
    expect(preset?.id).toBe("chrono-citadel");
    expect(getPreset("chrono-citadel")).toBe(preset);
    expect(GAME_PRESETS).toHaveLength(2);
    expect(PRESETS[6]).toBe(preset);
    expect(GAME_PRESETS[0]).toBe(preset);
    expect(ALL_PRESETS).toBe(PRESETS);
    expect(ALL_PRESETS.map((p) => p.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(preset?.title).toBe("Chrono Citadel \u2014 Complete 3D Action Adventure");
  });

  it("validates, resolves and meshes (terrain, CSG, prefabs, entities)", () => {
    const s = parseScene(preset?.scene);
    const resolved = resolveScene(s);
    const kinds = new Set(resolved.geometry.map((g) => g.node.kind));
    for (const k of ["terrain", "csg", "box", "cylinder", "sphere", "ramp"]) expect(kinds.has(k as never)).toBe(true);
    expect(resolved.instances.size).toBeGreaterThanOrEqual(8);
    expect((s.entities ?? []).filter((e) => e.kind === "enemy")).toHaveLength(3);
    expect((s.entities ?? []).filter((e) => e.kind === "pickup" && e.item === "key")).toHaveLength(3);
    expect(s.player?.cameraMode).toBe("third-person");
    const meshes = buildSceneMeshes(resolved, { segments: 12 });
    const land = meshes.find((m) => m.node.kind === "terrain");
    expect(land !== undefined && checkManifold(land.local).closed).toBe(true);
    expect(JSON.stringify(resolveScene(s).bakedScene)).toBe(JSON.stringify(resolved.bakedScene));
  });

  it("simulates deterministically: the player climbs to the gate landing and the closed bridge holds", () => {
    const world = buildGameWorld(preset?.scene ?? scene([]));
    const go = (): { log: GameEvent[]; state: string } => {
      const sim = createGameSimulation(world);
      for (let t = 0; t < 420; t++) sim.step({ moveX: 0, moveZ: -1, jump: false, fire: t % 30 === 0, aimYaw: 0, aimPitch: 0 });
      return { log: sim.eventLog(), state: JSON.stringify(sim.getState()) };
    };
    const a = go();
    expect(a).toEqual(go());
    expect(a.log.some((e) => e.type === "checkpoint" && e.checkpointId === "landing-checkpoint")).toBe(true);
    expect(a.log.some((e) => e.type === "doorUnlock")).toBe(false);
  });

  it("keeps the player on or above the terrain surface from spawn in every direction", () => {
    const s = preset?.scene ?? scene([]);
    const land = s.nodes.find((n): n is Extract<SceneNode, { kind: "terrain" }> => n.kind === "terrain");
    expect(land).toBeDefined();
    if (land === undefined) return;
    const world = buildGameWorld(s);
    const [w, , d] = land.size;
    const centre = land.position ?? [0, 0, 0];
    const spawnGround = terrainHeightAt(land, centre, world.player.spawn[0], world.player.spawn[2]);
    expect(world.player.spawn[1]).toBeGreaterThanOrEqual(spawnGround);
    const dirs: Array<[number, number]> = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [0.7, -0.7]];
    for (const [mx, mz] of dirs) {
      const sim = createGameSimulation(world);
      let lowest = Infinity;
      for (let t = 0; t < 300; t++) {
        sim.step({ moveX: mx, moveZ: mz, jump: t % 90 === 45, fire: false, aimYaw: 0, aimPitch: 0 });
        const p = sim.getState().player.position;
        if (Math.abs(p[0] - centre[0]) > w / 2 - 1 || Math.abs(p[2] - centre[2]) > d / 2 - 1) continue;
        lowest = Math.min(lowest, p[1] - terrainHeightAt(land, centre, p[0], p[2]));
      }
      expect(lowest).toBeGreaterThanOrEqual(-0.01);
    }
    const idle = createGameSimulation(world);
    for (let t = 0; t < 120; t++) idle.step({ moveX: 0, moveZ: 0, jump: false, fire: false, aimYaw: 0, aimPitch: 0 });
    expect(idle.getState().player.onGround).toBe(true);
  });

  it("advance() keeps sim time with wall time at low frame rates and caps long stalls", () => {
    const world = buildGameWorld(preset?.scene ?? scene([]));
    const still: GameInput = { moveX: 0, moveZ: 0, jump: false, fire: false, aimYaw: 0, aimPitch: 0 };
    const slow = createGameSimulation(world);
    for (let f = 0; f < 15; f++) slow.advance(0.2, still); // 5 fps for 3 s
    expect(slow.getState().tick).toBe(180);
    const fast = createGameSimulation(world);
    for (let f = 0; f < 180; f++) fast.advance(1 / 60, still);
    expect(fast.getState().tick).toBe(180);
    const stalled = createGameSimulation(world);
    stalled.advance(10, still);
    expect(stalled.getState().tick).toBe(30);
  });
});
