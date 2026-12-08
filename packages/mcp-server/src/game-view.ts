/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * `@hyperstage/mcp-server/game-view`: the playable three.js game view shared by the standalone
 * HTML exporter and the Studio's Play Mode.
 */
import * as THREE from "three";
import { buildGameWorld, buildSceneMeshes, bodyKindOf, createGameSimulation, resolveScene } from "@hyperstage/core";
import type { GameWorldData, LightNode, ResolvedScene, SceneAST } from "@hyperstage/core";
import { createSfxEngine } from "@hyperstage/audio";
import { gameViewHelpers } from "./game/helpers.js";
import type { GameCameraMode } from "./game/helpers.js";
import { mountGameView } from "./game/runtime.js";
import type { GameViewHandle, GameViewLight, GameViewMesh } from "./game/runtime.js";

export { gameViewHelpers } from "./game/helpers.js";
export type { CameraPose, GameCameraMode, GameSoundName, GameViewHelpers, HelperVec3, HudModel, MoveKeys } from "./game/helpers.js";
export { mountGameView } from "./game/runtime.js";
export type { GameDebugHook, GameViewDebugInfo, GameViewHandle, GameViewLight, GameViewMesh, GameViewRuntime } from "./game/runtime.js";

export interface CreateGameViewOptions {
  /** Element the view fills (it should be positioned and sized; the view is `position:absolute; inset:0`). */
  container: HTMLElement;
  /** A scene with `player` (authored or already resolved; prefab instances are expanded). */
  scene: SceneAST | ResolvedScene;
  /** Overrides `player.cameraMode`. */
  cameraMode?: GameCameraMode;
  /** Play procedural SFX (default true). */
  audio?: boolean;
  muted?: boolean;
  /** Publish `window.__hyperstageGame` (default true). */
  exposeDebugHook?: boolean;
  title?: string;
  seed?: number;
  /** Curved-surface tessellation for scene meshes (default 32). */
  segments?: number;
  /** v3.1: renderer pixel ratio (default min(devicePixelRatio, 2)); Studio passes 1 for its proxy preview. */
  pixelRatio?: number;
}

/** Render data for every geometry node of a resolved scene (instances expanded, terrain/CSG meshed). */
export function gameMeshesOf(resolved: ResolvedScene, segments = 32): GameViewMesh[] {
  return buildSceneMeshes(resolved, { segments }).map((m) => ({
    id: m.id,
    body: bodyKindOf(m.node),
    positions: m.local.positions,
    normals: m.local.normals,
    indices: m.local.indices,
    position: m.center,
    quaternion: m.quaternion,
    color: m.material.color,
    metalness: m.material.metalness,
    roughness: m.material.roughness,
    opacity: m.material.opacity,
    emissive: m.material.emissive,
    emissiveIntensity: m.material.emissiveIntensity,
    transparent: m.material.transparent,
  }));
}

/** Lights of the expanded, baked scene (prefab lights included, following their instances). */
export function gameLightsOf(resolved: ResolvedScene): GameViewLight[] {
  return resolved.bakedScene.nodes
    .filter((n): n is LightNode => n.kind === "light")
    .map((l) => {
      const light: GameViewLight = { position: l.position, intensity: l.intensity };
      if (l.color !== undefined) light.color = l.color;
      if (l.castShadow !== undefined) light.castShadow = l.castShadow;
      return light;
    });
}

/** Resolves the scene, builds the game world and mounts a playable view into `options.container`. */
export function createGameView(options: CreateGameViewOptions): GameViewHandle & { world: GameWorldData } {
  const resolved = "geometry" in options.scene ? options.scene : resolveScene(options.scene);
  const world = buildGameWorld(resolved);
  const runtime = {
    THREE,
    createSimulation: createGameSimulation,
    createSfxEngine: options.audio === false ? null : createSfxEngine,
    helpers: gameViewHelpers(),
    container: options.container,
    world,
    meshes: gameMeshesOf(resolved, options.segments ?? 32),
    lights: gameLightsOf(resolved),
    skyColor: resolved.scene.skyColor,
    title: options.title ?? resolved.sourceScene.name,
    exposeDebugHook: options.exposeDebugHook ?? true,
    seed: options.seed ?? 1,
    muted: options.muted ?? false,
    ...(options.cameraMode === undefined ? {} : { cameraMode: options.cameraMode }),
    ...(options.pixelRatio === undefined ? {} : { pixelRatio: options.pixelRatio }),
  };
  return { ...mountGameView(runtime), world };
}
