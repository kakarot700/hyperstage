/**
 * Generates the shared test fixtures every plugin test suite checks against:
 *   - <out>/samples/<preset>.hyperstage.json  (all presets, authored form)
 *   - integrations/testdata/scenes/<preset>.hyperstage.json (subset used by the plugin tests)
 *   - integrations/testdata/golden/<preset>.golden.json (world poses, colliders, materials, joint frames
 *     and terrain heights computed by @hyperstage/core + @hyperstage/interop, the reference implementation)
 *   - integrations/testdata/glb/<preset>.glb (GLB exports for the GLB-extras readers)
 *
 * Run from the repo root: pnpm exec tsx integrations/tools/gen-fixtures.ts [samplesDir]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PRESETS, GAME_PRESETS, parseScene, resolveMaterial, terrainHeightfield } from "../../packages/core/src/index.js";
import type { SceneAST } from "../../packages/core/src/index.js";
import { buildInteropModel } from "../../packages/interop/src/model.js";
import { exportGltf } from "../../packages/interop/src/gltf-export.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const samplesDir = resolve(process.argv[2] ?? "/workspace/work/v33/samples");
const testScenes = join(root, "testdata", "scenes");
const goldenDir = join(root, "testdata", "golden");
const glbDir = join(root, "testdata", "glb");
for (const d of [samplesDir, testScenes, goldenDir, glbDir]) mkdirSync(d, { recursive: true });

const r6 = (v: number): number => {
  const x = Math.round(v * 1e6) / 1e6;
  return Object.is(x, -0) ? 0 : x;
};
const rv = (v: readonly number[]): number[] => v.map(r6);

function golden(scene: SceneAST): unknown {
  const model = buildInteropModel(scene);
  const nodes = model.nodes.map((n) => {
    const out: Record<string, unknown> = { id: n.id, role: n.role, kind: n.kind, parent: n.parent < 0 ? null : model.nodes[n.parent]?.id ?? null, worldT: rv(n.worldT), worldR: rv(n.worldR) };
    if (n.geometry !== undefined) {
      out.collider = n.geometry.collider;
      out.body = n.geometry.body;
      out.material = n.geometry.material;
    }
    if (n.trigger !== undefined) out.trigger = n.trigger;
    if (n.light !== undefined) out.light = { intensity: n.light.intensity, color: resolveMaterial({ color: n.light.color ?? "#ffffff" }).color };
    if (n.connected !== undefined) out.connected = model.nodes[n.connected]?.id;
    return out;
  });
  const terrain: Record<string, unknown> = {};
  for (const n of model.resolved.scene.nodes) {
    if (n.kind !== "terrain") continue;
    const f = terrainHeightfield(n);
    let sum = 0;
    for (const h of f.heights) sum += h;
    terrain[n.id] = { resolution: f.resolution, count: f.heights.length, first: Array.from(f.heights.slice(0, 8)), sum: r6(sum), last: f.heights[f.heights.length - 1] };
  }
  return { name: scene.name, gravity: scene.gravity, skyColor: scene.skyColor, nodes, terrain };
}

/** Feature-coverage scene: every shape kind, every joint type, snap align/offset, rotated prefab instances, all trigger actions and entities. */
const COVERAGE: SceneAST = parseScene({
  name: "Integration Coverage",
  gravity: [0, -9.81, 0],
  skyColor: "#87a8d0",
  nodes: [
    { kind: "box", id: "ground", size: [40, 1, 40], position: [0, -0.5, 0], material: "matte-concrete", physics: { body: "static", friction: 0.8 } },
    { kind: "box", id: "crate", size: [1, 1, 1], snapTo: { target: "ground", face: "top", align: "min", offset: [1, 0, 2] }, material: "warm-oak", physics: { body: "dynamic", mass: 12, restitution: 0.2, friction: 0.6 } },
    { kind: "sphere", id: "ball", radius: 0.4, snapTo: { target: "crate", face: "top" }, material: { color: "#e11d48", metalness: 0.2, roughness: 0.3 }, physics: { body: "dynamic", mass: 2 } },
    { kind: "cylinder", id: "post", radiusTop: 0.2, radiusBottom: 0.3, height: 3, snapTo: { target: "ground", face: "top", align: "max" }, rotationDeg: [0, 30, 0], material: "brushed-metal" },
    { kind: "ramp", id: "ramp", size: [6, 0.4, 3], angleDeg: 18, position: [-6, 2, 4], rotationDeg: [0, 45, 0], material: "anodized-dark", physics: { body: "static", friction: 0.3 } },
    { kind: "capsule", id: "pill", radius: 0.3, height: 1.4, position: [3, 0.3, -3], rotationDeg: [0, 0, 90], physics: { body: "dynamic", mass: 4, allowTip: true } },
    { kind: "torus", id: "ring", radius: 1, tube: 0.15, position: [-3, 2, -5], rotationDeg: [90, 0, 0], material: { color: "#22d3ee", emissive: "#22d3ee", emissiveIntensity: 3 } },
    { kind: "gltf", id: "statue", url: "models/statue.glb", fallbackSize: [1, 2, 1], scale: [1.5, 1.5, 1.5], snapTo: { target: "ground", face: "top", offset: [-8, 0, -8] } },
    { kind: "csg", id: "arch", operation: "subtract", base: { kind: "box", size: [4, 3, 1] }, tool: { kind: "cylinder", radiusTop: 1, radiusBottom: 1, height: 2, position: [0, -0.5, 0], rotationDeg: [90, 0, 0] }, position: [8, 1.5, -6], material: "ceramic-white" },
    { kind: "terrain", id: "hills", size: [20, 3, 20], seed: 1234, roughness: 0.55, resolution: 16, position: [0, -1.5, -30] },
    { kind: "box", id: "frame", size: [0.4, 4, 0.4], position: [10, 2, 6], physics: { body: "static" } },
    { kind: "box", id: "door-panel", size: [2, 3, 0.2], position: [11.2, 1.5, 6], physics: { body: "kinematic" }, material: "warm-oak" },
    { kind: "box", id: "slider", size: [1, 0.5, 1], position: [0, 3, 10], physics: { body: "dynamic", mass: 3 } },
    { kind: "box", id: "rail", size: [8, 0.2, 0.4], position: [0, 2.6, 10], physics: { body: "static" } },
    { kind: "sphere", id: "bob", radius: 0.3, position: [4, 6, 10], physics: { body: "dynamic", mass: 1 } },
    { kind: "box", id: "beam", size: [0.3, 0.3, 0.3], position: [4, 8, 10], physics: { body: "static" } },
    { kind: "box", id: "plate", size: [2, 0.1, 2], position: [-10, 0.05, 0], material: "emissive-amber" },
    { kind: "instance", id: "tower-a", prefab: "tower", position: [12, 0, -12], rotationDeg: [0, 90, 0], overrides: { top: { material: "emissive-cyan" } } },
    { kind: "instance", id: "tower-b", prefab: "tower", snapTo: { target: "ground", face: "top", offset: [-12, 0, 12] } },
    { kind: "light", id: "sun", position: [5, 20, 5], intensity: 900, color: "#fff4e0", castShadow: true },
    { kind: "camera", id: "hero-cam", position: [18, 12, 18], target: [0, 1, 0], fov: 55, isHero: true },
    { kind: "spawn", id: "spawn", position: [0, 1, 6] },
    { kind: "goal", id: "goal", position: [-12, 1, -12], radius: 1.5, requiredKeys: 1 },
  ],
  prefabs: {
    tower: [
      { kind: "box", id: "base", size: [2, 4, 2], position: [0, 2, 0], material: "matte-concrete", physics: { body: "static" } },
      { kind: "box", id: "top", size: [2.4, 0.5, 2.4], snapTo: { target: "base", face: "top" } },
      { kind: "light", id: "beacon", position: [0, 5, 0], intensity: 40, color: "#ffcc66" },
    ],
  },
  joints: [
    { id: "door-hinge", type: "revolute", bodyA: "frame", bodyB: "door-panel", anchorA: [0.2, -0.5, 0], anchorB: [-1, 0, 0], axis: [0, 1, 0], limitsDeg: [0, 110], motorVelocity: 1.5, motorMaxForce: 80 },
    { id: "slide", type: "prismatic", bodyA: "rail", bodyB: "slider", anchorA: [0, 0.15, 0], anchorB: [0, -0.25, 0], axis: [1, 0, 0], limits: [-3, 3], motorVelocity: 0.5, motorMaxForce: 40 },
    { id: "pendulum", type: "spherical", bodyA: "beam", bodyB: "bob", anchorA: [0, 0, 0], anchorB: [0, 2, 0] },
    { id: "weld", type: "fixed", bodyA: "crate", bodyB: "ball", anchorA: [0, 0.5, 0], anchorB: [0, -0.4, 0] },
  ],
  triggers: [
    { id: "t-door", onEnterNodeId: "plate", action: "enable_motor", targetId: "door-hinge", value: 2 },
    { id: "t-goal", onEnterNodeId: "plate", action: "unlock_goal", targetId: "goal" },
    { id: "t-kick", onEnterNodeId: "plate", action: "impulse", targetId: "pill", value: [0, 5, 0] },
  ],
  player: { spawnId: "spawn", speed: 6, jumpImpulse: 5, maxHp: 100, cameraMode: "third-person", weapon: { cooldownMs: 300, damage: 10, projectileSpeed: 30 } },
  entities: [
    { kind: "enemy", id: "grunt", position: [5, 0.5, -5], behavior: "patrol", patrolRadius: 4, aggroRadius: 8, speed: 2, maxHp: 30, damage: 10, dropItemId: "key-1" },
    { kind: "pickup", id: "key-1", position: [5, 0.5, -5], item: "key" },
    { kind: "pickup", id: "coin-1", position: [2, 0.6, 2], item: "coin", value: 5 },
    { kind: "checkpoint", id: "cp-1", position: [0, 0.5, 0], radius: 2 },
    { kind: "hazard", id: "lava", position: [-4, 0.1, -10], size: [3, 0.2, 3], damagePerSecond: 25 },
    { kind: "door", id: "vault-door", nodeId: "door-panel", requiredKeys: 1, hinge: { pivot: [10.2, 1.5, 6], axis: [0, 1, 0], angleDeg: -90 }, openSeconds: 1.2 },
  ],
});

const TEST_SUBSET = new Set(["broken-tower", "motorized-rover", "csg-villa", "planetary-gearset", "rube-goldberg-cascade", "parkour-arena", "chrono-citadel"]);
const all = [...PRESETS];
for (const g of GAME_PRESETS) if (!all.some((p) => p.id === g.id)) all.push(g);
const summary: string[] = [];
all.push({ id: "coverage", index: all.length, title: "Integration Coverage", description: "plugin test coverage scene", playable: true, scene: COVERAGE });
TEST_SUBSET.add("coverage");
for (const preset of all) {
  const json = `${JSON.stringify(preset.scene, null, 2)}\n`;
  writeFileSync(join(samplesDir, `${preset.id}.hyperstage.json`), json);
  if (TEST_SUBSET.has(preset.id)) {
    writeFileSync(join(testScenes, `${preset.id}.hyperstage.json`), json);
    writeFileSync(join(goldenDir, `${preset.id}.golden.json`), `${JSON.stringify(golden(preset.scene))}\n`);
    const { glb, stats } = exportGltf(preset.scene);
    writeFileSync(join(glbDir, `${preset.id}.glb`), glb);
    summary.push(`${preset.id}: nodes=${stats.nodes} bodies=${stats.rigidBodies} joints=${stats.joints} triggers=${stats.triggers}`);
  }
  summary.push(`sample ${preset.id} (${preset.scene.nodes.length} nodes)`);
}
console.log(summary.join("\n"));
