export * from "./types.js";
export { getRapier } from "./rapier-loader.js";
export type { RapierModule } from "./rapier-loader.js";
export { passOverlap, translatePatch, terrainPenetration, OVERLAP_TOLERANCE_M } from "./pass-overlap.js";
export {
  passPhysics,
  rollout,
  nearestSurfaceBelow,
  snapOntoPatch,
  PHYSICS_DT,
  DEFAULT_TICKS,
  VOID_Y,
  DRIFT_LIMIT_M,
  TIP_LIMIT_DEG,
  passJoints,
  worldAnchors,
  measureJoint,
  alignedAnchorB,
  JOINT_SEPARATION_LIMIT_M,
  TRIGGER_TOLERANCE_M,
} from "./pass-physics.js";
export type { RolloutResult, JointStats } from "./pass-physics.js";
export { passCamera, measureOcclusion, CAMERA_GRID, OCCLUSION_LIMIT } from "./pass-camera.js";
export type { OcclusionResult } from "./pass-camera.js";
export {
  passNavmesh,
  computeNavigation,
  findSpawnGoal,
  buildNavGrid,
  navigateOnGrid,
  navReachableCells,
  floodNavCells,
  NavReach,
  navCellCapacity,
  MAX_NAV_MOVES,
  forEachNavMove,
  locateNavCell,
  locateSpawnCell,
  navCellPoint,
  navCellId,
  columnSurfaces,
  topAt,
  NAV_CELL_M,
  NAV_CLEARANCE_M,
  NAV_STEP_M,
  NAV_JUMP_M,
  JUMP_TORSO_M,
} from "./pass-navmesh.js";
export type { NavResult, NavGrid, Column, NavCellSet } from "./pass-navmesh.js";
export { UniformGrid, BruteForceIndex, broadphaseOf, setBroadphaseMode } from "./broadphase.js";
export type { AabbLike, Broadphase, BroadphaseMode } from "./broadphase.js";
export {
  contact,
  shapeOf,
  segmentAabb,
  meshesIntersect,
  meshContact,
  segmentMesh,
  meshColumnSpans,
  meshFallbackNotes,
} from "./geometry.js";
export type { Shape, Contact } from "./geometry.js";
export {
  passGameplay,
  enemyEmbedding,
  groundBelow,
  ENEMY_EMBED_TOLERANCE_M,
  ENEMY_MAX_GROUND_GAP_M,
  ENEMY_GROUND_CLEARANCE_M,
  ENEMY_SEPARATION_SLACK_M,
} from "./pass-gameplay.js";
export {
  analyzeProgression,
  isGameplayScene,
  playerSpawn,
  openDoorGeometry,
  reachableNear,
  nearestReachablePoint,
  KEY_REACH_ABOVE_M,
  KEY_REACH_BELOW_M,
  KEY_REACH_SLACK_M,
  ENEMY_ENGAGE_M,
  ENEMY_ENGAGE_HEIGHT_M,
  KEY_FLOAT_M,
  NEAREST_CANDIDATE_LIMIT,
} from "./progression.js";
export type { Progression, KeyStatus } from "./progression.js";
export { terrainFieldOf, terrainSurfaceAt, terrainTopAt, terrainSegmentHit, rapierHeightfieldArgs, isTerrain } from "./terrain.js";
export { lintScene, simulateScene } from "./linter.js";
export type { SimulationResult } from "./linter.js";
export { autoFixScene, MAX_FIX_PASSES } from "./auto-fixer.js";
export type { AutoFixResult, AppliedFix } from "./auto-fixer.js";
