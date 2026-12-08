import type { SceneAST } from "@hyperstage/core";

export type DeliverFormat = "html" | "glb" | "stl";

export interface DeliverFormatInfo {
  id: DeliverFormat;
  label: string;
  mime: string;
  description: string;
}

export const DELIVER_FORMATS: readonly DeliverFormatInfo[] = [
  { id: "html", label: "HTML", mime: "text/html", description: "Standalone viewer, or a playable game for scenes with a player" },
  { id: "glb", label: "glTF Binary", mime: "model/gltf-binary", description: "Binary glTF 2.0 with PBR materials" },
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
      detail: format === "html" ? (effectivePlayable ? "playable game" : "viewer") : format === "glb" ? "glTF 2.0" : "binary STL",
    },
  ];
}

/** Returns the queue with job `id` updated. */
export function updateJob(queue: RenderJob[], id: number, patch: Partial<Pick<RenderJob, "status" | "bytes" | "detail">>): RenderJob[] {
  return queue.map((j) => (j.id === id ? { ...j, ...patch } : j));
}
