import { describe, expect, it } from "vitest";
import {
  BIG_LEVEL_DISTRICT_M,
  BIG_LEVEL_MAX_SCALE,
  SKY_ARCHIPELAGO_SCALE,
  SKY_ARCHIPELAGO_SEED,
  bigLevelScale,
  buildGameWorld,
  buildSceneMeshes,
  createGameSimulation,
  decodeGameWorld,
  generateBigLevel,
  getPreset,
  meshKernel,
  packGameWorld,
  parseScene,
  resolveScene,
  shapeMeshSource,
  shapeSourceRaw,
  skyArchipelago,
} from "@hyperstage/core";
import type { GameInput } from "@hyperstage/core";

describe("v3.2 big-level generator", () => {
  it("is deterministic per (seed, scale) and differs across seeds", () => {
    const a = generateBigLevel({ seed: 4, scale: 3 });
    const b = generateBigLevel({ seed: 4, scale: 3 });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(JSON.stringify(generateBigLevel({ seed: 5, scale: 3 }))).not.toBe(JSON.stringify(a));
    expect(JSON.stringify(skyArchipelago())).toBe(JSON.stringify(generateBigLevel({ seed: SKY_ARCHIPELAGO_SEED, scale: SKY_ARCHIPELAGO_SCALE, name: skyArchipelago().name, skyColor: skyArchipelago().skyColor })));
  });

  it("produces schema-valid scenes whose size grows with the scale", () => {
    let previous = 0;
    for (const scale of [1, 3, 10]) {
      const scene = parseScene(generateBigLevel({ seed: 1, scale }));
      const resolved = resolveScene(scene);
      expect(resolved.geometry.length).toBeGreaterThan(previous);
      previous = resolved.geometry.length;
      const terrain = scene.nodes.find((n) => n.kind === "terrain");
      expect(terrain?.kind === "terrain" ? terrain.size[0] : 0).toBeGreaterThanOrEqual(BIG_LEVEL_DISTRICT_M * scale);
      expect(scene.player).toBeDefined();
      // A one-district level is just the spawn district (keys, no enemies); larger ones add enemies and gates.
      expect((scene.entities ?? []).some((e) => e.kind === "pickup" && e.item === "key")).toBe(true);
      if (scale >= 3) expect((scene.entities ?? []).some((e) => e.kind === "enemy")).toBe(true);
      if (scale >= 3) expect((scene.entities ?? []).some((e) => e.kind === "door")).toBe(true);
    }
    expect(previous).toBeGreaterThan(1500);
    expect(bigLevelScale({ scale: 99 })).toBe(BIG_LEVEL_MAX_SCALE);
  });

  it("preset 8 is the seed-8 scale-10 big level", () => {
    const preset = getPreset(8);
    expect(preset?.id).toBe("sky-archipelago");
    expect(preset?.scene.player).toBeDefined();
    expect(resolveScene(parseScene(preset?.scene)).geometry.length).toBeGreaterThan(1500);
  });
});

describe("v3.2 mesh kernel and packed worlds", () => {
  it("kernel-rebuilt local meshes equal the core builders (box, terrain, cylinder)", () => {
    const resolved = resolveScene(parseScene(generateBigLevel({ seed: 2, scale: 2 })));
    const meshes = buildSceneMeshes(resolved);
    const kinds = new Set<string>();
    for (const m of meshes) {
      const raw = shapeSourceRaw(shapeMeshSource(m.node));
      kinds.add(m.node.kind);
      expect(Float32Array.from(raw.positions)).toEqual(m.local.positions);
      expect(Float32Array.from(raw.normals)).toEqual(m.local.normals);
      expect(Uint32Array.from(raw.indices)).toEqual(m.local.indices);
      const world = meshKernel().transformPositions(raw.positions, m.quaternion, m.center);
      expect(Float32Array.from(world)).toEqual(m.world.positions);
    }
    expect([...kinds].sort()).toEqual(["box", "cylinder", "terrain"]);
  });

  it("decodeGameWorld(packGameWorld(scene)) equals buildGameWorld(scene) at a fraction of the size", () => {
    for (const scene of [getPreset(7)?.scene, getPreset(8)?.scene, generateBigLevel({ seed: 3, scale: 2 })]) {
      if (scene === undefined) throw new Error("missing preset");
      const pack = packGameWorld(scene);
      const world = buildGameWorld(scene);
      expect(decodeGameWorld(pack)).toEqual(world);
      const packedBytes = JSON.stringify(pack.world).length + pack.binary.byteLength;
      expect(packedBytes).toBeLessThan(JSON.stringify(world).length / 2);
    }
    const preset8 = getPreset(8);
    if (preset8 === undefined) throw new Error("preset 8 missing");
    const big = packGameWorld(preset8.scene);
    expect(big.world.shapes.length).toBeLessThan(big.world.statics.length / 5);
  });
});

describe("v3.2 game simulation on a big level", () => {
  const input = (t: number): GameInput => ({
    moveX: Math.floor(t / 60) % 2 === 0 ? 1 : -1,
    moveZ: -1,
    jump: t % 90 === 0,
    fire: t % 15 === 0,
    aimYaw: t * 0.01,
    aimPitch: 0,
  });

  it("keeps a mean tick well under 5 ms over 300 ticks at scale 10, first tick included", () => {
    // Non-flaky under a loaded CI box: each trial is timed on this process's CPU clock (not the wall
    // clock, which counts time other processes hold the core) and the best of three trials counts.
    const world = buildGameWorld(generateBigLevel({ seed: 1, scale: 10 }));
    const means: number[] = [];
    for (let trial = 0; trial < 3; trial++) {
      const sim = createGameSimulation(world);
      const cpu0 = process.cpuUsage();
      for (let t = 0; t < 300; t++) sim.step(input(t));
      const cpu = process.cpuUsage(cpu0);
      means.push((cpu.user + cpu.system) / 1000 / 300);
      expect(sim.getState().tick).toBe(300);
    }
    expect(Math.min(...means)).toBeLessThan(5);
  });

  it("the creation warm-up leaves no trace: two simulations give identical logs and states", () => {
    const world = buildGameWorld(generateBigLevel({ seed: 1, scale: 2 }));
    const a = createGameSimulation(world, { seed: 3 });
    const b = createGameSimulation(world, { seed: 3 });
    expect(a.getState().tick).toBe(0);
    expect(a.eventLog()).toEqual([]);
    for (let t = 0; t < 120; t++) {
      a.step(input(t));
      b.step(input(t));
    }
    expect(a.eventLog()).toEqual(b.eventLog());
    expect(a.getState()).toEqual(b.getState());
  });
});
