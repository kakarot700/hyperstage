import { resolveMaterial } from "@hyperstage/core";
import type { ResolvedScene, SceneAST } from "@hyperstage/core";
import type { DiagnosticCode, FrameSnapshot, LintReport } from "@hyperstage/spatial-linter";

/** The linter's passes in run order, with the diagnostic each one reports. */
export const PASS_ORDER = [
  { key: "resolve", label: "Resolve", code: null },
  { key: "overlap", label: "Overlap", code: "E01" },
  { key: "physics", label: "Physics", code: "E02/E05" },
  { key: "camera", label: "Camera", code: "E03" },
  { key: "navmesh", label: "NavMesh", code: "E04" },
  { key: "gameplay", label: "Gameplay", code: "E06" },
] as const;

export const DIAGNOSTIC_CODES: readonly DiagnosticCode[] = [
  "E01_INTERPENETRATION",
  "E02_UNSTABLE_PHYSICS",
  "E03_CAMERA_OCCLUSION",
  "E04_UNREACHABLE_GOAL",
  "E05_BROKEN_JOINT",
  "E06_BROKEN_GAMEPLAY_LOOP",
];

export interface PassTiming {
  key: (typeof PASS_ORDER)[number]["key"];
  label: string;
  code: string | null;
  ms: number;
  /** Share of the summed pass time, 0..1. */
  share: number;
}

/** Per-pass wall-clock timings of a lint, in run order. */
export function passTimings(report: LintReport): PassTiming[] {
  const total = PASS_ORDER.reduce((s, p) => s + report.telemetry.passMs[p.key], 0);
  return PASS_ORDER.map((p) => {
    const ms = report.telemetry.passMs[p.key];
    return { key: p.key, label: p.label, code: p.code, ms, share: total > 0 ? ms / total : 0 };
  });
}

/** Diagnostics per code E01..E06 (all six codes present, zero when clean). */
export function diagnosticCounts(report: LintReport | null): { code: DiagnosticCode; errors: number; warnings: number }[] {
  return DIAGNOSTIC_CODES.map((code) => {
    const list = report?.diagnostics.filter((d) => d.code === code) ?? [];
    return { code, errors: list.filter((d) => d.severity === "error").length, warnings: list.filter((d) => d.severity === "warning").length };
  });
}

/** Moving bodies per frame: a body is awake when it moved more than `epsilon` metres since the last frame. */
export function awakeSeries(frames: FrameSnapshot[], epsilon = 1e-4): number[] {
  const out: number[] = [];
  for (let i = 0; i < frames.length; i++) {
    const cur = frames[i]?.transforms ?? {};
    const prev = i > 0 ? (frames[i - 1]?.transforms ?? {}) : null;
    let awake = 0;
    if (prev !== null) {
      for (const [id, t] of Object.entries(cur)) {
        const p = prev[id]?.position;
        if (p === undefined) continue;
        if (Math.hypot(t.position[0] - p[0], t.position[1] - p[1], t.position[2] - p[2]) > epsilon) awake++;
      }
    }
    out.push(awake);
  }
  return out;
}

/** Body counts by physics kind over the resolved (prefab-expanded) geometry. */
export function bodyCounts(resolved: ResolvedScene): { static: number; dynamic: number; kinematic: number; total: number } {
  const counts = { static: 0, dynamic: 0, kinematic: 0, total: 0 };
  for (const g of resolved.geometry) {
    const body = g.node.physics?.body ?? "static";
    counts[body]++;
    counts.total++;
  }
  return counts;
}

/** Polyline points for a series drawn into a `w` × `h` box (y grows downwards, max value at the top). */
export function sparkline(values: number[], w: number, h: number, maxValue?: number): string {
  if (values.length === 0) return "";
  const max = Math.max(1e-9, maxValue ?? Math.max(...values));
  const step = values.length > 1 ? w / (values.length - 1) : 0;
  return values.map((v, i) => `${(i * step).toFixed(1)},${(h - (Math.min(v, max) / max) * h).toFixed(1)}`).join(" ");
}

export interface ThumbRect {
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
}

/**
 * A front-elevation (X/Y) silhouette of a scene for the Media page bins: each solid's AABB is
 * projected into a `w` × `h` box keeping the aspect ratio, drawn back (far Z) to front.
 */
export function sceneThumbnail(resolved: ResolvedScene, w: number, h: number, pad = 6): ThumbRect[] {
  if (resolved.geometry.length === 0) return [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const g of resolved.geometry) {
    minX = Math.min(minX, g.min[0]);
    minY = Math.min(minY, g.min[1]);
    maxX = Math.max(maxX, g.max[0]);
    maxY = Math.max(maxY, g.max[1]);
  }
  const spanX = Math.max(1e-6, maxX - minX);
  const spanY = Math.max(1e-6, maxY - minY);
  const scale = Math.min((w - pad * 2) / spanX, (h - pad * 2) / spanY);
  const offX = (w - spanX * scale) / 2;
  const offY = (h - spanY * scale) / 2;
  return [...resolved.geometry]
    .sort((a, b) => a.center[2] - b.center[2])
    .map((g) => ({
      x: offX + (g.min[0] - minX) * scale,
      y: h - offY - (g.max[1] - minY) * scale,
      w: Math.max(0.5, (g.max[0] - g.min[0]) * scale),
      h: Math.max(0.5, (g.max[1] - g.min[1]) * scale),
      color: resolveMaterial(g.node.material).color,
    }));
}

/** Short Media-page metadata for a scene: node, solid and joint counts plus whether it is a game. */
export function sceneSummary(scene: SceneAST, resolved: ResolvedScene): { nodes: number; solids: number; joints: number; entities: number; game: boolean } {
  return {
    nodes: scene.nodes.length,
    solids: resolved.geometry.length,
    joints: scene.joints?.length ?? 0,
    entities: scene.entities?.length ?? 0,
    game: scene.player !== undefined,
  };
}
