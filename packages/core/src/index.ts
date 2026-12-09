export * from "./schema.js";
export * from "./math.js";
export * from "./resolver.js";
export * from "./presets.js";
export * from "./materials.js";
export * from "./shapes.js";
export {
  buildGeometryMesh,
  buildNodeMesh,
  buildSceneMeshes,
  buildShapeMesh,
  checkManifold,
  csgMesh,
  mergeMeshes,
  meshBounds,
  meshTriangleCount,
  meshVolume,
  transformMesh,
} from "./mesh.js";
export type { ManifoldReport, MeshOptions, SceneMesh, TriangleMesh } from "./mesh.js";
export { CSG_EPSILON } from "./csg.js";
export { exportGlb, parseGlb, GLB_CHUNK_BIN, GLB_CHUNK_JSON, GLB_MAGIC } from "./exporters/export-glb.js";
export type {
  GlbExportResult,
  GltfAccessor,
  GltfBufferView,
  GltfDocument,
  GltfMaterial,
  GltfMesh,
  GltfNode,
} from "./exporters/export-glb.js";
export { exportStl, STL_HEADER_BYTES, STL_TRIANGLE_BYTES } from "./exporters/export-stl.js";
export type { StlExportOptions } from "./exporters/export-stl.js";
export type { ExportOptions, ExportResult, ExportStats } from "./exporters/common.js";
export { Fragment, compileJsx, isHyperElement, jsx, jsxs } from "./jsx-runtime.js";
export type { Component, HyperChild, HyperElement, JSX, SceneProps } from "./jsx-runtime.js";
export {
  TERRAIN_BASE_FRACTION,
  TERRAIN_DEFAULT_RESOLUTION,
  TERRAIN_MAX_RESOLUTION,
  TERRAIN_MIN_RESOLUTION,
  terrainHeightAt,
  terrainHeightfield,
  terrainLocalHeightAt,
  terrainResolution,
} from "./terrain.js";
export type { TerrainHeightfield } from "./terrain.js";
export { PrefabError, expandPrefabs } from "./prefabs.js";
export type { PrefabExpansion, PrefabFollower } from "./prefabs.js";
export { createGameSimulation } from "./game-sim.js";
export type {
  GameCheckpointData,
  GameDoorData,
  GameDoorState,
  GameEnemyData,
  GameEnemyState,
  GameEvent,
  GameEventType,
  GameGoalData,
  GameHazardData,
  GameInput,
  GamePickupData,
  GamePickupState,
  GamePlayerData,
  GamePlayerState,
  GameProjectileState,
  GameSimulation,
  GameSimulationOptions,
  GameState,
  GameStatus,
  GameVec3,
  GameWeaponData,
  GameWorldData,
} from "./game-sim.js";
export {
  DEFAULT_DOOR_OPEN_SECONDS,
  DEFAULT_ENEMY_RADIUS,
  DEFAULT_PICKUP_RADIUS,
  DEFAULT_PLAYER_HEIGHT,
  DEFAULT_PLAYER_RADIUS,
  GameWorldError,
  buildGameWorld,
  isGameScene,
} from "./game-world.js";
export type { BuildGameWorldOptions } from "./game-world.js";
export { chronoCitadel } from "./presets-v3.js";
export { BIG_LEVEL_DISTRICT_M, BIG_LEVEL_MAX_SCALE, BIG_LEVEL_MIN_SCALE, bigLevelScale, generateBigLevel } from "./big-level.js";
export type { BigLevelOptions } from "./big-level.js";
export { SKY_ARCHIPELAGO_SCALE, SKY_ARCHIPELAGO_SEED, skyArchipelago } from "./presets-v32.js";
export { meshKernel } from "./mesh-kernel.js";
export type { KernelQuat, KernelRawMesh, KernelVec3, MeshKernel } from "./mesh-kernel.js";
export { shapeMeshSource, shapeSourceRaw } from "./mesh.js";
export type { ShapeMeshSource } from "./mesh.js";
export { PackWriter, decodeGameWorld, packGameWorld, rawMeshKey, unpackGameWorld } from "./world-pack.js";
export type { GameWorldPack, PackedDoor, PackedGameWorld, PackedPlacement, PackedRange, PackedShape } from "./world-pack.js";
