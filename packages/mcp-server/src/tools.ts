import { aabbClearance, bodyKindOf, exportGlb, exportStl, isGameScene, parseSceneJson, resolveScene, round6 } from "@hyperstage/core";
import type { SceneAST, Vec3 } from "@hyperstage/core";
import { computeNavigation, findSpawnGoal, lintScene, simulateScene } from "@hyperstage/spatial-linter";
import type { LintReport, SpatialDiagnostic } from "@hyperstage/spatial-linter";
import { clipFromFrames, exportGltf, exportObj, exportUsda, fromBase64, gltfJsonText, importGltf } from "@hyperstage/interop";
import type { GltfExportOptions, GltfImportResult } from "@hyperstage/interop";
import { listExamples } from "./examples.js";
import type { ExampleCategory, SceneExample } from "./examples.js";
import { bytesToBase64, exportSceneHtml } from "./html-exporter.js";
import type { ThreeSources } from "./html-exporter.js";

export interface CompileAndLintResult {
  [key: string]: unknown;
  summary: {
    scene: string;
    valid: boolean;
    elapsedMs: number;
    errorCount: number;
    warningCount: number;
    frameCount: number;
    navPathLength: number;
    codes: string[];
  };
  diagnostics: SpatialDiagnostic[];
  navPath: Vec3[];
  telemetry: LintReport["telemetry"];
  /** v3: key / door progression (game scenes only). */
  gameplay?: LintReport["gameplay"];
}

export async function compileAndLint(sceneJson: string): Promise<CompileAndLintResult> {
  const scene = parseSceneJson(sceneJson);
  const report = await lintScene(scene);
  const result: CompileAndLintResult = {
    summary: {
      scene: scene.name,
      valid: report.valid,
      elapsedMs: report.elapsedMs,
      errorCount: report.diagnostics.filter((d) => d.severity === "error").length,
      warningCount: report.diagnostics.filter((d) => d.severity === "warning").length,
      frameCount: report.frames.length,
      navPathLength: report.navPath.length,
      codes: [...new Set(report.diagnostics.map((d) => d.code))],
    },
    diagnostics: report.diagnostics,
    navPath: report.navPath,
    telemetry: report.telemetry,
  };
  if (report.gameplay !== undefined) result.gameplay = report.gameplay;
  return result;
}

export interface BoundsEntry {
  id: string;
  kind: string;
  body: string;
  center: Vec3;
  halfExtents: Vec3;
  min: Vec3;
  max: Vec3;
}

export interface ClearanceEntry {
  a: string;
  b: string;
  /** Surface clearance in metres; negative values are penetration depth. */
  clearanceMeters: number;
  touching: boolean;
}

export interface InspectBoundsResult {
  [key: string]: unknown;
  scene: string;
  bounds: BoundsEntry[];
  clearances: ClearanceEntry[];
  topologicalOrder: string[];
}

export function inspectBounds(sceneJson: string, maxPairs = 2000): InspectBoundsResult {
  const scene = parseSceneJson(sceneJson);
  const resolved = resolveScene(scene);
  const r = (v: Vec3): Vec3 => [round6(v[0]), round6(v[1]), round6(v[2])];
  const bounds = resolved.geometry.map((g) => ({
    id: g.id,
    kind: g.node.kind,
    body: bodyKindOf(g.node),
    center: r(g.center),
    halfExtents: r(g.halfExtents),
    min: r(g.min),
    max: r(g.max),
  }));
  const clearances: ClearanceEntry[] = [];
  const geometry = resolved.geometry;
  for (let i = 0; i < geometry.length && clearances.length < maxPairs; i++) {
    for (let j = i + 1; j < geometry.length && clearances.length < maxPairs; j++) {
      const a = geometry[i];
      const b = geometry[j];
      if (a === undefined || b === undefined) continue;
      const clearance = round6(aabbClearance(a, b));
      clearances.push({ a: a.id, b: b.id, clearanceMeters: clearance, touching: Math.abs(clearance) <= 0.002 });
    }
  }
  clearances.sort((x, y) => x.clearanceMeters - y.clearanceMeters);
  return { scene: scene.name, bounds, clearances, topologicalOrder: resolved.topologicalOrder };
}

export interface SimulatePhysicsResult {
  [key: string]: unknown;
  ticks: number;
  timeSec: number;
  elapsedMs: number;
  finalTransforms: Record<string, { position: Vec3; quaternion: [number, number, number, number] }>;
  peakVelocities: Record<string, { linear: number; angular: number }>;
}

export async function simulatePhysics(sceneJson: string, ticks: number): Promise<SimulatePhysicsResult> {
  const scene = parseSceneJson(sceneJson);
  const sim = await simulateScene(scene, ticks);
  const peakVelocities: SimulatePhysicsResult["peakVelocities"] = {};
  for (const id of Object.keys(sim.peakSpeeds)) {
    peakVelocities[id] = {
      linear: round6(sim.peakSpeeds[id] ?? 0),
      angular: round6(sim.peakAngularSpeeds[id] ?? 0),
    };
  }
  return {
    ticks: sim.ticks,
    timeSec: round6(sim.ticks / 60),
    elapsedMs: sim.elapsedMs,
    finalTransforms: sim.finalTransforms,
    peakVelocities,
  };
}

export interface PlayabilityResult {
  [key: string]: unknown;
  reachable: boolean;
  pathLengthMeters: number;
  waypoints: Vec3[];
  closestReachable: Vec3 | null;
}

export class MissingSpawnGoalError extends Error {
  constructor() {
    super("Scene needs exactly one spawn node and one goal node to test playability");
    this.name = "MissingSpawnGoalError";
  }
}

export function testPlayability(sceneJson: string): PlayabilityResult {
  const scene = parseSceneJson(sceneJson);
  const resolved = resolveScene(scene);
  const pair = findSpawnGoal(resolved);
  if (pair === null) throw new MissingSpawnGoalError();
  const nav = computeNavigation(resolved, pair.spawn, pair.goal);
  return {
    reachable: nav.reachable,
    pathLengthMeters: nav.pathLengthMeters,
    waypoints: nav.waypoints,
    closestReachable: nav.closestReachable,
  };
}

export interface ExportHtmlResult {
  [key: string]: unknown;
  title: string;
  bytes: number;
  frameCount: number;
  /** True when the scene has a `player`: the file is a playable game (own simulation, HUD, SFX) rather than a physics replay. */
  playable: boolean;
  html: string;
}

export async function exportHtml(sceneJson: string, three: ThreeSources, title?: string): Promise<ExportHtmlResult> {
  const scene: SceneAST = parseSceneJson(sceneJson);
  const report = await lintScene(scene);
  const finalTitle = title ?? scene.name;
  const html = exportSceneHtml({ scene, frames: report.frames, navPath: report.navPath, title: finalTitle, three });
  const playable = isGameScene(scene);
  return { title: finalTitle, bytes: new TextEncoder().encode(html).length, frameCount: playable ? 0 : report.frames.length, playable, html };
}

export const CAD_FORMATS = ["glb", "stl"] as const;
export type CadFormat = (typeof CAD_FORMATS)[number];

export const CAD_MIME_TYPES: Readonly<Record<CadFormat, string>> = {
  glb: "model/gltf-binary",
  stl: "model/stl",
};

export interface ExportCadResult {
  [key: string]: unknown;
  scene: string;
  format: CadFormat;
  mimeType: string;
  encoding: "base64";
  /** The binary file, base64-encoded. */
  data: string;
  bytes: number;
  triangles: number;
  vertices: number;
  meshes: number;
  /** Overall extents in millimetres, in the file's axis order (GLB: Y-up; STL: Z-up). */
  boundsMm: Vec3;
}

/** Exports every geometry node as a binary glTF 2.0 (.glb, Y-up, metres) or binary STL (Z-up, millimetres). */
export function exportCad(sceneJson: string, format: CadFormat): ExportCadResult {
  const scene = parseSceneJson(sceneJson);
  const result = format === "glb" ? exportGlb(scene) : exportStl(scene);
  return {
    scene: scene.name,
    format,
    mimeType: CAD_MIME_TYPES[format],
    encoding: "base64",
    data: bytesToBase64(result.bytes),
    bytes: result.bytes.length,
    triangles: result.stats.triangles,
    vertices: result.stats.vertices,
    meshes: result.stats.meshes,
    boundsMm: result.stats.boundsMm,
  };
}

export interface GetExamplesResult {
  [key: string]: unknown;
  category: ExampleCategory | null;
  count: number;
  examples: SceneExample[];
}

/** Canonical SceneAST templates: every built-in preset (auto-categorised) plus one hand-written template per category. */
export function getExamples(category?: ExampleCategory): GetExamplesResult {
  const examples = listExamples(category);
  return { category: category ?? null, count: examples.length, examples };
}

export const SCENE_FORMATS = ["glb", "gltf", "usda", "obj"] as const;
export type SceneFormat = (typeof SCENE_FORMATS)[number];

export const SCENE_FORMAT_MIME_TYPES: Readonly<Record<SceneFormat, string>> = {
  glb: "model/gltf-binary",
  gltf: "model/gltf+json",
  usda: "model/vnd.usda",
  obj: "model/obj",
};

export interface ExportSceneFormatResult {
  [key: string]: unknown;
  scene: string;
  format: SceneFormat;
  fileName: string;
  mimeType: string;
  /** glb is base64; gltf / usda / obj are UTF-8 text. */
  encoding: "base64" | "utf8";
  data: string;
  bytes: number;
  /** The .mtl library that goes next to an .obj. */
  companion?: { fileName: string; mimeType: string; encoding: "utf8"; data: string };
  stats: Record<string, number>;
  /** What the format carries: which HyperStage data survives in it. */
  carries: string[];
}

function fileSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "scene";
}

/**
 * Exports a scene for engines and DCC tools: glTF 2.0 (.glb / .gltf with KHR_physics_rigid_bodies,
 * KHR_implicit_shapes, KHR_lights_punctual and HS_hyperstage gameplay extras), USD text (.usda with
 * UsdPhysics + UsdLux) or OBJ + MTL (geometry and materials only).
 */
export async function exportSceneFormat(sceneJson: string, format: SceneFormat, rolloutTicks?: number): Promise<ExportSceneFormatResult> {
  const scene = parseSceneJson(sceneJson);
  const slug = fileSlug(scene.name);
  const encoder = new TextEncoder();
  if (format === "glb" || format === "gltf") {
    const options: GltfExportOptions = {};
    if (rolloutTicks !== undefined) options.clips = [clipFromFrames("rollout", (await simulateScene(scene, rolloutTicks)).frames)];
    const result = exportGltf(scene, options);
    const text = format === "gltf" ? gltfJsonText(result) : undefined;
    const data = text ?? bytesToBase64(result.glb);
    return {
      scene: scene.name,
      format,
      fileName: `${slug}.${format}`,
      mimeType: SCENE_FORMAT_MIME_TYPES[format],
      encoding: text === undefined ? "base64" : "utf8",
      data,
      bytes: text === undefined ? result.glb.length : encoder.encode(text).length,
      stats: { ...result.stats },
      carries: ["meshes", "PBR materials", "hierarchy + prefab instances", "lights", "cameras", "rigid bodies + colliders + physics materials", "joints", "triggers", "gameplay entities (extras.HS_hyperstage)", "door / rollout animations", "lossless re-import"],
    };
  }
  if (format === "usda") {
    const result = exportUsda(scene);
    return {
      scene: scene.name,
      format,
      fileName: `${slug}.usda`,
      mimeType: SCENE_FORMAT_MIME_TYPES.usda,
      encoding: "utf8",
      data: result.text,
      bytes: encoder.encode(result.text).length,
      stats: { ...result.stats },
      carries: ["meshes", "UsdPreviewSurface materials", "UsdPhysics rigid bodies, mass, colliders, physics materials", "UsdPhysics joints + drives", "UsdLux lights", "cameras", "authored scene as hyperstage:sceneJson"],
    };
  }
  const mtlFileName = `${slug}.mtl`;
  const result = exportObj(scene, { mtlFileName });
  return {
    scene: scene.name,
    format,
    fileName: `${slug}.obj`,
    mimeType: SCENE_FORMAT_MIME_TYPES.obj,
    encoding: "utf8",
    data: result.obj,
    bytes: encoder.encode(result.obj).length,
    companion: { fileName: mtlFileName, mimeType: "model/mtl", encoding: "utf8", data: result.mtl },
    stats: { ...result.stats },
    carries: ["world-space meshes", "MTL materials (no physics, lights or gameplay: use glb or usda)"],
  };
}

export interface ImportSceneFileResult {
  [key: string]: unknown;
  scene: SceneAST;
  report: GltfImportResult["report"];
  /** Lint summary of the imported scene (when requested). */
  lint?: { valid: boolean; codes: string[]; errorCount: number; warningCount: number };
}

/** Imports a .glb (base64) or .gltf (UTF-8 JSON) file into a validated SceneAST. */
export async function importSceneFile(data: string, encoding: "base64" | "utf8", fileName = "model.glb", lint = false): Promise<ImportSceneFileResult> {
  const input = encoding === "base64" ? fromBase64(data) : data;
  const result = importGltf(input, { sourceName: fileName });
  const out: ImportSceneFileResult = { scene: result.scene, report: result.report };
  if (lint) {
    const report = await lintScene(result.scene);
    out.lint = {
      valid: report.valid,
      codes: [...new Set(report.diagnostics.map((d) => d.code))],
      errorCount: report.diagnostics.filter((d) => d.severity === "error").length,
      warningCount: report.diagnostics.filter((d) => d.severity === "warning").length,
    };
  }
  return out;
}
