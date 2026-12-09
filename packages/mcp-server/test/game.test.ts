import { describe, expect, it } from "vitest";
import { PRESETS, buildGameWorld, createGameSimulation, getPreset, isGameScene } from "@hyperstage/core";
import type { GameEvent, GameInput, GameSimulation, GameState, GameWorldData, MeshKernel, PackedGameWorld } from "@hyperstage/core";
import { GAME_EXPORT_MARKERS, exportSceneHtml, gameRuntimeModuleSource } from "../src/html-exporter.js";
import { loadThreeSources } from "../src/three-sources.js";
import { gameViewHelpers } from "../src/game/helpers.js";
import type { GameViewHelpers } from "../src/game/helpers.js";

type AsyncFunctionCtor = new (...args: string[]) => (...args: unknown[]) => Promise<unknown>;
const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor as AsyncFunctionCtor;

interface RuntimeModule {
  createGameSimulation: (world: GameWorldData, options?: { seed?: number }) => GameSimulation;
  meshKernel: () => MeshKernel;
  unpackGameWorld: (packed: PackedGameWorld, binary: Uint8Array, kernel: MeshKernel) => GameWorldData;
  gameViewHelpers: () => GameViewHelpers;
  mountGameView: (...args: unknown[]) => unknown;
}

const preset7 = getPreset(7);
if (preset7 === undefined) throw new Error("preset 7 missing");
const three = loadThreeSources();
const gameHtml = exportSceneHtml({ scene: preset7.scene, frames: [], navPath: [], three, title: "Chrono" });

function scriptText(html: string, id: string): string {
  const match = new RegExp(`<script type="(?:text/plain|application/json)" id="${id}">([^<]*)</script>`).exec(html);
  if (match === null || match[1] === undefined) throw new Error(`missing #${id}`);
  return match[1];
}
const decodeB64 = (text: string): string => Buffer.from(text.trim(), "base64").toString("utf8");
const moduleScript = (html: string): string => {
  const match = /<script type="module">([\s\S]*?)<\/script>/.exec(html);
  if (match === null || match[1] === undefined) throw new Error("no module script");
  return match[1];
};

/** The exported world, unpacked with the runtime module inlined in the HTML. */
function unpackFromHtml(mod: RuntimeModule, html: string): GameWorldData {
  const packed = (JSON.parse(scriptText(html, "hs-data")) as { world: PackedGameWorld }).world;
  const binary = new Uint8Array(Buffer.from(scriptText(html, "hs-world-bin"), "base64"));
  return mod.unpackGameWorld(packed, binary, mod.meshKernel());
}

async function importRuntime(source: string): Promise<RuntimeModule> {
  const url = `data:text/javascript;base64,${Buffer.from(source, "utf8").toString("base64")}`;
  return (await import(/* @vite-ignore */ url)) as RuntimeModule;
}

const scripted = (t: number): GameInput => ({
  moveX: t > 200 && t < 260 ? 0.6 : 0,
  moveZ: t < 380 ? -1 : 0.4,
  jump: t % 75 === 30,
  fire: t % 20 === 0,
  aimYaw: (t % 120) * 0.01,
  aimPitch: 0.05,
  respawn: t === 400,
});

function runSim(factory: RuntimeModule["createGameSimulation"], world: GameWorldData, ticks: number): { log: GameEvent[]; state: GameState } {
  const sim = factory(world, { seed: 7 });
  for (let t = 0; t < ticks; t++) sim.step(scripted(t));
  return { log: sim.eventLog(), state: sim.getState() };
}

describe("Preset 7 game export HTML", () => {
  it("has the game mode meta and the runtime, audio, mesh and three blocks", () => {
    expect(gameHtml.startsWith("<!doctype html>")).toBe(true);
    expect(gameHtml).toContain(GAME_EXPORT_MARKERS.mode);
    for (const id of [GAME_EXPORT_MARKERS.runtime, GAME_EXPORT_MARKERS.audio, "hs-mesh-bin", "hs-world-bin", "hs-three-core", "hs-three-module", "hs-data"]) {
      expect(gameHtml).toContain(`id="${id}"`);
    }
    expect(gameHtml).toContain("<title>Chrono</title>");
    expect(gameHtml).toContain("Built with HyperStage");
    expect(gameHtml).not.toMatch(/<script[^>]+src=/);
    expect(gameHtml).not.toContain('id="hs-orbit"');
    const data = JSON.parse(scriptText(gameHtml, "hs-data")) as { world: PackedGameWorld; meshes: unknown[]; lights: unknown[] };
    expect(data.world.statics.length).toBeGreaterThan(20);
    expect(data.meshes.length).toBeGreaterThan(20);
    expect(data.lights.length).toBeGreaterThanOrEqual(4);
    expect(Buffer.from(scriptText(gameHtml, "hs-mesh-bin"), "base64").length).toBeGreaterThan(1000);
    expect(decodeB64(scriptText(gameHtml, GAME_EXPORT_MARKERS.audio))).toContain("createSfxEngine");
  });

  it("non-game exports carry no game markers", () => {
    const nonGame = PRESETS.filter((p) => !isGameScene(p.scene));
    expect(nonGame.map((p) => p.index)).toEqual([1, 2, 3, 4, 5, 6]);
    for (const preset of nonGame) {
      const html = exportSceneHtml({ scene: preset.scene, frames: [], navPath: [], three });
      expect(html).not.toContain("hyperstage-mode");
      expect(html).not.toContain(GAME_EXPORT_MARKERS.runtime);
      expect(html).not.toContain(`id="${GAME_EXPORT_MARKERS.audio}"`);
      expect(html).not.toContain(GAME_EXPORT_MARKERS.debugHook);
      expect(html).toContain('id="hs-orbit"');
    }
  });

  it("embeds a syntactically valid runtime module and boot script", async () => {
    const source = decodeB64(scriptText(gameHtml, GAME_EXPORT_MARKERS.runtime));
    expect(source).toBe(gameRuntimeModuleSource());
    expect(source).toContain("const __name =");
    const mod = await importRuntime(source);
    expect(typeof mod.createGameSimulation).toBe("function");
    expect(typeof mod.gameViewHelpers).toBe("function");
    expect(typeof mod.mountGameView).toBe("function");
    // The boot script uses top-level await and dynamic import only: compiling it as an async body checks its syntax.
    const boot = moduleScript(gameHtml);
    expect(boot).toContain("mountGameView");
    expect(() => new AsyncFunction(boot)).not.toThrow();
  });

  it("the inlined simulation gives the same event log and state as core", async () => {
    const mod = await importRuntime(decodeB64(scriptText(gameHtml, GAME_EXPORT_MARKERS.runtime)));
    const world = unpackFromHtml(mod, gameHtml);
    // The packed world rebuilt by the inlined kernel is exactly the core world.
    expect(world).toEqual(buildGameWorld(preset7.scene));
    const core = runSim(createGameSimulation, buildGameWorld(preset7.scene), 480);
    const inlined = runSim(mod.createGameSimulation, world, 480);
    expect(core.log.length).toBeGreaterThan(10);
    expect(core.log.some((e) => e.type === "shoot")).toBe(true);
    expect(core.log.some((e) => e.type === "respawn" && e.reason === "manual")).toBe(true);
    expect(inlined.log).toEqual(core.log);
    expect(inlined.state).toEqual(core.state);
    const inlinedHelpers = mod.gameViewHelpers();
    expect(inlinedHelpers.formatHud(core.state, world)).toEqual(gameViewHelpers().formatHud(core.state, world));
  });
});

describe("v3.2 big-level export", () => {
  it("preset 8 exports under 6 MB with deduplicated geometry and an exact packed world", async () => {
    const preset8 = getPreset(8);
    if (preset8 === undefined) throw new Error("preset 8 missing");
    const html = exportSceneHtml({ scene: preset8.scene, frames: [], navPath: [], three });
    expect(Buffer.byteLength(html)).toBeLessThan(6 * 1024 * 1024);
    const data = JSON.parse(scriptText(html, "hs-data")) as { meshes: { geometry: number }[]; geometries: unknown[]; materials: unknown[] };
    expect(data.meshes.length).toBeGreaterThan(1500);
    expect(data.geometries.length).toBeLessThan(data.meshes.length / 5);
    expect(data.materials.length).toBeLessThan(32);
    const mod = await importRuntime(decodeB64(scriptText(html, GAME_EXPORT_MARKERS.runtime)));
    const world = unpackFromHtml(mod, html);
    expect(world).toEqual(buildGameWorld(preset8.scene));
    const core = runSim(createGameSimulation, buildGameWorld(preset8.scene), 240);
    expect(runSim(mod.createGameSimulation, world, 240)).toEqual(core);
  }, 120000);
});

describe("game view helpers", () => {
  const H = gameViewHelpers();
  const close = (a: readonly number[], b: readonly number[]): void => {
    expect(a.length).toBe(b.length);
    a.forEach((v, i) => expect(v).toBeCloseTo(b[i] ?? Number.NaN, 3));
  };
  const world = buildGameWorld(preset7.scene);
  const base = createGameSimulation(world).getState();

  it("cycles camera modes and clamps pitch per mode", () => {
    expect(H.CAMERA_MODES).toEqual(["third-person", "first-person", "isometric"]);
    expect(H.nextCameraMode("third-person")).toBe("first-person");
    expect(H.nextCameraMode("first-person")).toBe("isometric");
    expect(H.nextCameraMode("isometric")).toBe("third-person");
    expect(H.clampPitch("third-person", 5)).toBe(1.25);
    expect(H.clampPitch("first-person", -5)).toBe(-1.4);
    expect(H.clampPitch("isometric", 0)).toBe(0.6);
    expect(H.clampPitch("first-person", Number.NaN)).toBe(0);
  });

  it("computes camera poses", () => {
    const feet: [number, number, number] = [1, 2, 3];
    const tp = H.thirdPersonPose(feet, 1.7, 0, 0, 6);
    close(tp.position, [1, 2 + 1.53, 9]);
    close(tp.lookAt, [1, 2 + 1.53 + 0.35, 1]);
    const up = H.thirdPersonPose(feet, 1.7, 0, 0.5, 6);
    expect(up.position[1]).toBeGreaterThan(tp.position[1]);
    const side = H.thirdPersonPose(feet, 1.7, Math.PI / 2, 0, 6);
    close(side.position, [7, 3.53, 3]);
    const fp = H.firstPersonPose(feet, 1.7, 0, 0);
    close(fp.position, [1, 2 + 1.564, 3]);
    close(fp.lookAt, [1, 2 + 1.564, 2]);
    const iso = H.isometricPose([0, 0, 0], 10);
    expect(iso.position[0]).toBeCloseTo(iso.position[2], 4);
    expect(iso.position[1]).toBeCloseTo(Math.sin(0.6) * 10, 3);
    close(iso.lookAt, [0, 0.8, 0]);
  });

  it("maps keys to camera-relative movement and aim", () => {
    const none = { forward: false, back: false, left: false, right: false };
    expect(H.moveFromKeys(none, 0)).toEqual({ moveX: 0, moveZ: 0 });
    expect(H.moveFromKeys({ ...none, forward: true }, 0)).toEqual({ moveX: 0, moveZ: -1 });
    const right = H.moveFromKeys({ ...none, right: true }, 0);
    close([right.moveX, right.moveZ], [1, 0]);
    const diag = H.moveFromKeys({ ...none, forward: true, right: true }, 0);
    expect(Math.hypot(diag.moveX, diag.moveZ)).toBeCloseTo(1, 3);
    const turned = H.moveFromKeys({ ...none, forward: true }, Math.PI / 2);
    close([turned.moveX, turned.moveZ], [-1, 0]);
    close(H.forwardFromYaw(0), [0, -1]);
    expect(H.yawFromDirection(0, -1)).toBeCloseTo(0, 6);
    expect(H.yawFromDirection(-1, 0)).toBeCloseTo(Math.PI / 2, 6);
    expect(H.aimFor("first-person", 0.3, 0.2, 9)).toEqual({ aimYaw: 0.3, aimPitch: 0.2 });
    expect(H.aimFor("isometric", 0.3, 0.2, 1.1)).toEqual({ aimYaw: 1.1, aimPitch: 0 });
    const tp = H.aimFor("third-person", 0.3, 0.4, 0);
    expect(tp.aimYaw).toBe(0.3);
    expect(Math.abs(tp.aimPitch)).toBeLessThanOrEqual(0.5);
    expect(H.isoAimYaw(0, 0, 0)).toBe(0);
    expect(H.isoAimYaw(0, 0, -10)).toBeCloseTo(0, 6); // mouse above centre = screen forward
    close(H.rotateAbout([1, 0, 0], [0, 0, 0], [0, 1, 0], Math.PI / 2), [0, 0, -1]);
    close(H.rotateAbout([2, 1, 0], [1, 1, 0], [0, 0, 2], Math.PI), [0, 1, 0]);
  });

  it("formats the HUD and the objective through the game", () => {
    const hud = H.formatHud(base, world);
    expect(hud.hpText).toBe(`${base.player.maxHp} / ${base.player.maxHp}`);
    expect(hud.hpLevel).toBe("ok");
    expect(hud.scoreText).toBe("00000");
    expect(hud.keysText).toBe("0 / 3");
    expect(hud.keysComplete).toBe(false);
    expect(hud.banner).toBeNull();
    expect(H.objectiveFor(base, world)).toBe("Collect energy keys 0/3");
    const hurt: GameState = { ...base, player: { ...base.player, hp: base.player.maxHp * 0.2 } };
    expect(H.formatHud(hurt, world).hpLevel).toBe("critical");
    const keyed: GameState = { ...base, player: { ...base.player, keys: 3 } };
    expect(H.objectiveFor(keyed, world)).toBe("Unlock the gate");
    const opened: GameState = { ...keyed, doors: base.doors.map((d) => ({ ...d, unlocked: true, progress: 1 })) };
    expect(H.objectiveFor(opened, world)).toBe("Reach the goal");
    const opening: GameState = { ...keyed, doors: base.doors.map((d) => ({ ...d, unlocked: true, progress: 0.5 })) };
    expect(H.objectiveFor(opening, world)).toBe("Gate opening…");
    const dead: GameState = { ...base, status: "dead" };
    expect(H.formatHud(dead, world).banner?.tone).toBe("defeat");
    expect(H.objectiveFor(dead, world)).toBe("Press R to respawn");
    const won: GameState = { ...base, status: "victory", time: 125, player: { ...base.player, score: 420 } };
    const banner = H.formatHud(won, world).banner;
    expect(banner?.title).toBe("Victory");
    expect(banner?.subtitle).toContain("2:05");
    expect(banner?.subtitle).toContain("420");
  });

  it("maps simulation events to SFX and toasts", () => {
    const tick = 1;
    expect(H.soundForEvent({ type: "jump", tick })).toBe("jump");
    expect(H.soundForEvent({ type: "land", tick, impactSpeed: 4 })).toBe("land");
    expect(H.soundForEvent({ type: "shoot", tick, projectileId: 1, owner: "player" })).toBe("shoot");
    expect(H.soundForEvent({ type: "hit", tick, targetId: "player", sourceId: "e", damage: 5, hp: 95 })).toBe("hit");
    expect(H.soundForEvent({ type: "enemyDefeat", tick, enemyId: "e" })).toBe("enemyDefeat");
    expect(H.soundForEvent({ type: "pickup", tick, pickupId: "k", item: "key", value: 1 })).toBe("pickup");
    expect(H.soundForEvent({ type: "doorUnlock", tick, doorId: "d" })).toBe("doorUnlock");
    expect(H.soundForEvent({ type: "victory", tick, goalId: "g" })).toBe("victory");
    expect(H.soundForEvent({ type: "gameOver", tick })).toBe("gameOver");
    expect(H.soundForEvent({ type: "doorOpened", tick, doorId: "d" })).toBeNull();
    expect(H.soundForEvent({ type: "checkpoint", tick, checkpointId: "c" })).toBeNull();
    expect(H.soundForEvent({ type: "respawn", tick, reason: "fall" })).toBeNull();
    expect(H.toastForEvent({ type: "pickup", tick, pickupId: "k", item: "key", value: 1 })).toBe("Energy key acquired");
    expect(H.toastForEvent({ type: "pickup", tick, pickupId: "h", item: "health", value: 25 })).toBe("+25 HP");
    expect(H.toastForEvent({ type: "jump", tick })).toBeNull();
  });
});
