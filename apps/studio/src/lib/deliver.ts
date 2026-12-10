import { exportStl } from "@hyperstage/core";
import type { SceneAST } from "@hyperstage/core";
import { exportGltf, exportObj, exportUsda, gltfJsonText, importGltf } from "@hyperstage/interop";
import type { GltfImportReport } from "@hyperstage/interop";

export type DeliverFormat = "html" | "glb" | "gltf" | "usda" | "obj" | "stl";

export interface DeliverFormatInfo {
  id: DeliverFormat;
  label: string;
  mime: string;
  description: string;
}

export const DELIVER_FORMATS: readonly DeliverFormatInfo[] = [
  { id: "html", label: "HTML", mime: "text/html", description: "Standalone viewer, or a playable game for scenes with a player" },
  { id: "glb", label: "glTF Binary", mime: "model/gltf-binary", description: "glTF 2.0 for Blender, Unity, Unreal, Godot and web engines: PBR meshes, lights, cameras, KHR physics bodies + joints, gameplay extras" },
  { id: "gltf", label: "glTF JSON", mime: "model/gltf+json", description: "Same as .glb as readable JSON with the buffer embedded" },
  { id: "usda", label: "OpenUSD", mime: "model/vnd.usda", description: "USD text with UsdPhysics bodies, colliders, joints and UsdLux lights (Omniverse, Houdini, Unreal USD Stage)" },
  { id: "obj", label: "OBJ + MTL", mime: "model/obj", description: "Wavefront OBJ with an MTL library: geometry and materials only" },
  { id: "stl", label: "STL", mime: "model/stl", description: "Binary STL for 3D printing" },
];

export type JobStatus = "queued" | "rendering" | "done" | "failed";

export interface RenderJob {
  id: number;
  format: DeliverFormat;
  fileName: string;
  sceneName: string;
  /** HTML only: export the playable game (true) or a plain viewer (false). */
  playable: boolean;
  status: JobStatus;
  /** Output size in bytes once rendered. */
  bytes: number | null;
  detail: string;
}

/** `chrono-citadel` for "Chrono Citadel"; `scene` when nothing is left. */
export function sceneSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "scene";
}

/** Output file name for a deliverable; a non-playable HTML export of a game scene gets `-viewer`. */
export function deliverFileName(sceneName: string, format: DeliverFormat, playableGame = false, isGame = false): string {
  const suffix = format === "html" && isGame && !playableGame ? "-viewer" : "";
  return `${sceneSlug(sceneName)}${suffix}.${format}`;
}

/** Human-readable size: `812 B`, `14.2 KiB`, `2.31 MiB`. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

/** The scene an HTML export renders: game scenes lose `player`/`entities` when the playable flag is off. */
export function sceneForHtml(scene: SceneAST, playable: boolean): SceneAST {
  if (playable || scene.player === undefined) return scene;
  const viewer: SceneAST = { ...scene };
  delete viewer.player;
  delete viewer.entities;
  return viewer;
}

/** Appends a queued job (ids increase from 1). */
export function enqueueJob(queue: RenderJob[], format: DeliverFormat, scene: SceneAST, playable: boolean): RenderJob[] {
  const id = queue.reduce((m, j) => Math.max(m, j.id), 0) + 1;
  const isGame = scene.player !== undefined;
  const effectivePlayable = format === "html" && isGame && playable;
  return [
    ...queue,
    {
      id,
      format,
      fileName: deliverFileName(scene.name, format, effectivePlayable, isGame),
      sceneName: scene.name,
      playable: effectivePlayable,
      status: "queued",
      bytes: null,
      detail: format === "html" ? (effectivePlayable ? "playable game" : "viewer") : FORMAT_DETAIL[format],
    },
  ];
}

/** Returns the queue with job `id` updated. */
export function updateJob(queue: RenderJob[], id: number, patch: Partial<Pick<RenderJob, "status" | "bytes" | "detail">>): RenderJob[] {
  return queue.map((j) => (j.id === id ? { ...j, ...patch } : j));
}

const FORMAT_DETAIL: Record<Exclude<DeliverFormat, "html">, string> = {
  glb: "glTF 2.0 + physics",
  gltf: "glTF 2.0 JSON + physics",
  usda: "OpenUSD + UsdPhysics",
  obj: "OBJ + MTL",
  stl: "binary STL",
};

/** One downloadable file of a deliverable. */
export interface DeliverFile {
  name: string;
  mime: string;
  data: Uint8Array | string;
}

/** Renders a model deliverable (every format except html) to its file(s); OBJ comes with its .mtl. */
export function renderModelFiles(scene: SceneAST, format: Exclude<DeliverFormat, "html">, fileName: string): { files: DeliverFile[]; summary: string } {
  const mime = DELIVER_FORMATS.find((f) => f.id === format)?.mime ?? "application/octet-stream";
  switch (format) {
    case "glb":
    case "gltf": {
      const result = exportGltf(scene);
      const data = format === "glb" ? result.glb : gltfJsonText(result);
      const size = typeof data === "string" ? new TextEncoder().encode(data).length : data.length;
      const s = result.stats;
      return { files: [{ name: fileName, mime, data }], summary: `${formatBytes(size)} .${format} (${s.triangles} triangles, ${s.rigidBodies} bodies, ${s.joints} joints, ${s.lights} lights)` };
    }
    case "usda": {
      const result = exportUsda(scene);
      return { files: [{ name: fileName, mime, data: result.text }], summary: `${formatBytes(new TextEncoder().encode(result.text).length)} .usda (${result.stats.prims} prims, ${result.stats.rigidBodies} bodies)` };
    }
    case "obj": {
      const mtlName = fileName.replace(/\.obj$/i, "") + ".mtl";
      const result = exportObj(scene, { mtlFileName: mtlName });
      return {
        files: [
          { name: fileName, mime, data: result.obj },
          { name: mtlName, mime: "model/mtl", data: result.mtl },
        ],
        summary: `.obj + .mtl (${result.stats.objects} objects, ${result.stats.triangles} triangles)`,
      };
    }
    case "stl": {
      const result = exportStl(scene);
      return { files: [{ name: fileName, mime, data: result.bytes }], summary: `${formatBytes(result.bytes.length)} .stl (${result.stats.triangles} triangles)` };
    }
  }
}

/** File types the Import button accepts. */
export const MODEL_IMPORT_ACCEPT = ".glb,.gltf,model/gltf-binary,model/gltf+json";

/** Converts an imported .glb / .gltf into a validated scene for the editor, with a one-line summary. */
export function importModelFile(fileName: string, bytes: Uint8Array): { scene: SceneAST; summary: string; report: GltfImportReport } {
  const isText = /\.gltf$/i.test(fileName);
  const result = importGltf(isText ? new TextDecoder().decode(bytes) : bytes, { sourceName: fileName });
  const r = result.report;
  const extra = r.mode === "hyperstage" ? (r.edited.length > 0 ? `, ${r.edited.length} edited` : ", lossless") : `, ${r.meshes} placeholder mesh(es)`;
  return { scene: result.scene, summary: `${fileName}: ${r.nodes} nodes (${r.mode}${extra})`, report: r };
}
