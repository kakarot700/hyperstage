import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { PRESETS, generateBigLevel, parseScene, resolveScene } from "@hyperstage/core";
import type { GameEntitySpec, SceneAST, SceneNode, Vec3 } from "@hyperstage/core";
import {
  UniformGrid,
  analyzeProgression,
  autoFixScene,
  buildNavGrid,
  floodNavCells,
  getRapier,
  lintScene,
  locateSpawnCell,
  navReachableCells,
  nearestReachablePoint,
  setBroadphaseMode,
} from "@hyperstage/spatial-linter";
import type { AabbLike, LintReport } from "@hyperstage/spatial-linter";

/** Small deterministic PRNG (mulberry32) for the random parity scenes. */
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

/** A cluttered arena: random (often interpenetrating) boxes, spheres and cylinders plus enemies and keys. */
function randomScene(seed: number): SceneAST {
  const r = rng(seed);
  const span = (k: number): number => (r() - 0.5) * k;
  const nodes: SceneNode[] = [
    { id: "floor", kind: "box", size: [40, 0.5, 40], position: [0, -0.25, 0], physics: { body: "static" } },
    { id: "spawn", kind: "spawn", position: [0, 0.05, 0] },
    { id: "goal", kind: "goal", position: [15, 1, 15], radius: 1 },
  ];
  for (let i = 0; i < 60; i++) {
    const kind = r();
    const position: Vec3 = [span(36), 0.2 + r() * 3, span(36)];
    const body = r() < 0.2 ? "dynamic" : "static";
    if (kind < 0.6) {
      nodes.push({ id: `b${i}`, kind: "box", size: [0.5 + r() * 4, 0.3 + r() * 2, 0.5 + r() * 4], position, rotationDeg: [0, r() * 90, 0], physics: { body } });
    } else if (kind < 0.8) {
      nodes.push({ id: `s${i}`, kind: "sphere", radius: 0.3 + r(), position, physics: { body } });
    } else {
      nodes.push({ id: `c${i}`, kind: "cylinder", radiusTop: 0.4 + r(), radiusBottom: 0.4 + r(), height: 0.5 + r() * 2, position, physics: { body } });
    }
  }
  const entities: GameEntitySpec[] = [];
  for (let i = 0; i < 12; i++) {
    entities.push({
      kind: "enemy",
      id: `e${i}`,
      position: [span(36), 0.6 + r() * 6, span(36)],
      behavior: "patrol",
      patrolRadius: 2,
      aggroRadius: 6,
      speed: 2,
      maxHp: 30,
      damage: 10,
    });
  }
  for (let i = 0; i < 4; i++) entities.push({ kind: "pickup", id: `k${i}`, item: "key", position: [span(36), 1 + r() * 4, span(36)] });
  return {
    name: `random-${seed}`,
    gravity: [0, -9.81, 0],
    skyColor: "#08090A",
    nodes,
    player: { spawnId: "spawn", speed: 6, jumpImpulse: 6, maxHp: 100, cameraMode: "third-person" },
    entities,
  };
}

/** Everything a lint report says about the scene (timings excluded). */
function verdict(report: LintReport): unknown {
  return { valid: report.valid, diagnostics: report.diagnostics, navPath: report.navPath, gameplay: report.gameplay ?? null, frames: report.frames.length };
}

async function lintBoth(scene: SceneAST): Promise<{ grid: unknown; brute: unknown }> {
  setBroadphaseMode("grid");
  const grid = verdict(await lintScene(scene));
  setBroadphaseMode("brute");
  const brute = verdict(await lintScene(scene));
  setBroadphaseMode("grid");
  return { grid, brute };
}

beforeAll(async () => {
  await getRapier();
});

afterEach(() => {
  setBroadphaseMode("grid");
});

describe("v3.2 broadphase", () => {
  it("UniformGrid queries and pairs are ordered supersets of the exact AABB overlaps", () => {
    const r = rng(42);
    const items: AabbLike[] = [];
    for (let i = 0; i < 400; i++) {
      const c: Vec3 = [(r() - 0.5) * 200, r() * 10, (r() - 0.5) * 200];
      const h: Vec3 = [0.1 + r() * (i % 50 === 0 ? 120 : 4), 0.1 + r() * 2, 0.1 + r() * 4];
      items.push({ min: [c[0] - h[0], c[1] - h[1], c[2] - h[2]], max: [c[0] + h[0], c[1] + h[1], c[2] + h[2]] });
    }
    const grid = new UniformGrid(items);
    const touches = (a: AabbLike, b: AabbLike): boolean => a.min[0] <= b.max[0] && b.min[0] <= a.max[0] && a.min[2] <= b.max[2] && b.min[2] <= a.max[2];
    const pairs = grid.candidatePairs();
    const pairKeys = new Set<number>();
    for (let p = 0; p < pairs.length; p += 2) {
      const i = pairs[p] ?? 0;
      const j = pairs[p + 1] ?? 0;
      expect(i).toBeLessThan(j);
      if (p > 0) {
        const pi = pairs[p - 2] ?? 0;
        const pj = pairs[p - 1] ?? 0;
        expect(pi < i || (pi === i && pj < j)).toBe(true);
      }
      pairKeys.add(i * items.length + j);
    }
    for (let i = 0; i < items.length; i++) {
      const a = items[i];
      if (a === undefined) continue;
      const hits = grid.query(a.min, a.max);
      expect([...hits].sort((x, y) => x - y)).toEqual(hits);
      for (let j = 0; j < items.length; j++) {
        const b = items[j];
        if (b === undefined || !touches(a, b)) continue;
        expect(hits).toContain(j);
        if (i < j) expect(pairKeys.has(i * items.length + j)).toBe(true);
      }
    }
  });

  it("grid broadphase diagnostics equal brute force on presets 1-8", async () => {
    for (const preset of PRESETS) {
      const { grid, brute } = await lintBoth(preset.scene);
      expect(grid, preset.id).toEqual(brute);
    }
  }, 240000);

  it("grid broadphase diagnostics equal brute force on random cluttered scenes and generated levels", async () => {
    let diagnostics = 0;
    for (const seed of [1, 2, 3, 4]) {
      const scene = randomScene(seed);
      const { grid, brute } = await lintBoth(scene);
      expect(grid, scene.name).toEqual(brute);
      diagnostics += (await lintScene(scene)).diagnostics.length;
    }
    // The random scenes really exercise the E01 / E06 paths.
    expect(diagnostics).toBeGreaterThan(10);
    for (const seed of [3, 11]) {
      const { grid, brute } = await lintBoth(generateBigLevel({ seed, scale: 1 }));
      expect(grid, `big-level ${seed}`).toEqual(brute);
    }
  }, 240000);

  it("typed flood equals the reference Set flood and nearestReachablePoint keeps flood order on ties", () => {
    const resolved = resolveScene(parseScene(generateBigLevel({ seed: 5, scale: 1 })));
    const progression = analyzeProgression(resolved);
    const spawn = progression.spawn;
    expect(spawn).not.toBeNull();
    if (spawn === null) return;
    const grid = buildNavGrid(progression.geometry, [spawn.position]);
    const start = locateSpawnCell(grid, spawn.position);
    expect(start).not.toBeNull();
    if (start === null) return;
    const typed = floodNavCells(grid, start);
    const reference = navReachableCells(grid, start);
    expect([...typed]).toEqual([...reference]);
    expect(typed.size).toBeGreaterThan(1000);
    const probe: Vec3 = [spawn.position[0] + 7, spawn.position[1], spawn.position[2] - 3];
    expect(nearestReachablePoint(grid, typed, probe)).toEqual(nearestReachablePoint(grid, reference, probe));
  });

  it("autofix of a broken random scene is identical under both broadphases", async () => {
    const scene = randomScene(7);
    setBroadphaseMode("brute");
    const brute = await autoFixScene(scene);
    setBroadphaseMode("grid");
    const grid = await autoFixScene(scene);
    expect(grid.applied).toEqual(brute.applied);
    expect(grid.scene).toEqual(brute.scene);
    expect(grid.applied.length).toBeGreaterThan(0);
  }, 120000);
});
