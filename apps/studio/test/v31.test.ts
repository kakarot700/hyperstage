import { describe, expect, it } from "vitest";
import { PRESETS, getPreset, resolveScene } from "@hyperstage/core";
import type { SceneAST } from "@hyperstage/core";
import { lintScene } from "@hyperstage/spatial-linter";
import { DELIVER_FORMATS, deliverFileName, enqueueJob, formatBytes, sceneForHtml, sceneSlug, updateJob } from "../src/lib/deliver";
import { GRAPH_NODE_H, GRAPH_NODE_W, buildNodeGraph, edgePath, fitView, zoomAt } from "../src/lib/nodeGraph";
import { DEFAULT_PAGE, DEFAULT_PANELS, PAGES, PANEL_TOGGLES, cyclePage, editColumns, pageForShortcut } from "../src/lib/pages";
import { DIAGNOSTIC_CODES, awakeSeries, bodyCounts, diagnosticCounts, passTimings, sceneThumbnail, sparkline } from "../src/lib/scopes";
import { TICK_HZ, formatTimecode, parseTimecode, rulerMarks, stepFrame } from "../src/lib/timeline";
import { STUDIO_VERSION } from "../src/App";

const scene = (n: number): SceneAST => {
  const p = getPreset(n);
  if (p === undefined) throw new Error(`preset ${n} missing`);
  return p.scene;
};

describe("studio version", () => {
  it("is 3.2.0", () => {
    expect(STUDIO_VERSION).toBe("3.2.0");
  });
});

describe("timecode formatter", () => {
  it("formats HH:MM:SS:FF at 60 fps", () => {
    expect(TICK_HZ).toBe(60);
    expect(formatTimecode(0)).toBe("00:00:00:00");
    expect(formatTimecode(59)).toBe("00:00:00:59");
    expect(formatTimecode(60)).toBe("00:00:01:00");
    expect(formatTimecode(134)).toBe("00:00:02:14");
    expect(formatTimecode(60 * 61 + 5)).toBe("00:01:01:05");
    expect(formatTimecode(60 * 3600)).toBe("01:00:00:00");
  });
  it("supports other frame rates and clamps bad input", () => {
    expect(formatTimecode(24 * 2 + 14, 24)).toBe("00:00:02:14");
    expect(formatTimecode(-5)).toBe("00:00:00:00");
    expect(formatTimecode(10.9)).toBe("00:00:00:10");
  });
  it("round-trips through parseTimecode", () => {
    for (const f of [0, 1, 59, 60, 134, 179, 3661 * 60 + 7]) expect(parseTimecode(formatTimecode(f))).toBe(f);
    expect(parseTimecode("00:00:01:60")).toBeNull();
    expect(parseTimecode("nope")).toBeNull();
  });
  it("labels ruler marks every half second", () => {
    const marks = rulerMarks(180);
    expect(marks.map((m) => m.label)).toEqual(["00:00:00:00", "00:00:00:30", "00:00:01:00", "00:00:01:30", "00:00:02:00", "00:00:02:30"]);
    expect(marks[0]?.at).toBe(0);
    expect(rulerMarks(1)).toEqual([]);
  });
  it("steps the transport with clamping or looping", () => {
    expect(stepFrame(0, -1, 180, false)).toBe(0);
    expect(stepFrame(179, 1, 180, false)).toBe(179);
    expect(stepFrame(179, 1, 180, true)).toBe(0);
    expect(stepFrame(0, -1, 180, true)).toBe(179);
    expect(stepFrame(5, 3, 0, true)).toBe(0);
  });
});

describe("page switching", () => {
  it("has Resolve's five pages in bar order with unique test ids", () => {
    expect(PAGES.map((p) => p.label)).toEqual(["Media", "Edit", "Nodes", "Physics", "Deliver"]);
    expect(new Set(PAGES.map((p) => p.testId)).size).toBe(5);
    expect(DEFAULT_PAGE).toBe("edit");
  });
  it("maps Shift+digit shortcuts to pages", () => {
    expect(pageForShortcut("Digit2", true)).toBe("media");
    expect(pageForShortcut("Digit4", true)).toBe("edit");
    expect(pageForShortcut("Digit5", true)).toBe("nodes");
    expect(pageForShortcut("Digit6", true)).toBe("physics");
    expect(pageForShortcut("Digit8", true)).toBe("deliver");
    expect(pageForShortcut("Digit4", false)).toBeNull();
    expect(pageForShortcut("Digit3", true)).toBeNull();
    expect(pageForShortcut("KeyA", true)).toBeNull();
  });
  it("cycles pages with wrap-around", () => {
    expect(cyclePage("edit", 1)).toBe("nodes");
    expect(cyclePage("deliver", 1)).toBe("media");
    expect(cyclePage("media", -1)).toBe("deliver");
  });
  it("lays out Edit columns for the visible panels", () => {
    expect(PANEL_TOGGLES.map((t) => t.label)).toEqual(["Scene Tree", "DSL", "Nodes", "Inspector", "Diagnostics"]);
    expect(editColumns(DEFAULT_PANELS).split(" minmax").length).toBe(3);
    expect(editColumns({ tree: false, dsl: false, nodes: false, inspector: false, diagnostics: false })).toBe("minmax(0, 1fr)");
    expect(editColumns({ ...DEFAULT_PANELS, inspector: false, diagnostics: false }).endsWith("minmax(0, 1fr)")).toBe(true);
  });
});

describe("node graph", () => {
  it("is a pure function of the SceneAST", () => {
    expect(buildNodeGraph(scene(4))).toEqual(buildNodeGraph(scene(4)));
  });
  it("adds snapTo edges from target to snapped node (preset 1)", () => {
    const s = scene(1);
    const g = buildNodeGraph(s);
    const snapped = s.nodes.filter((n) => "snapTo" in n && n.snapTo !== undefined);
    expect(g.edges.filter((e) => e.kind === "snap")).toHaveLength(snapped.length);
    for (const e of g.edges.filter((x) => x.kind === "snap")) {
      const from = g.nodes.find((n) => n.id === e.from);
      const to = g.nodes.find((n) => n.id === e.to);
      expect(from).toBeDefined();
      expect(to?.column).toBeGreaterThan(from?.column ?? Infinity);
    }
    expect(g.nodes.filter((n) => n.sceneId !== null && n.kind !== "operand")).toHaveLength(s.nodes.length);
  });
  it("adds base/tool operand nodes for CSG", () => {
    const g = buildNodeGraph(scene(4));
    const csgIds = scene(4).nodes.filter((n) => n.kind === "csg").map((n) => n.id);
    expect(csgIds.length).toBeGreaterThan(0);
    for (const id of csgIds) {
      const inputs = g.edges.filter((e) => e.kind === "operand" && e.to === id).map((e) => e.label).sort();
      expect(inputs).toEqual(["base", "tool"]);
    }
  });
  it("adds joint edges (preset 2)", () => {
    const s = scene(2);
    const g = buildNodeGraph(s);
    expect(g.edges.filter((e) => e.kind === "joint")).toHaveLength(s.joints?.length ?? -1);
  });
  it("links prefabs to instances, doors, drops and the player (preset 7)", () => {
    const s = scene(7);
    const g = buildNodeGraph(s);
    const instances = s.nodes.filter((n) => n.kind === "instance");
    expect(g.nodes.filter((n) => n.kind === "prefab")).toHaveLength(Object.keys(s.prefabs ?? {}).length);
    expect(g.edges.filter((e) => e.kind === "prefab")).toHaveLength(instances.length);
    expect(g.nodes.filter((n) => n.kind === "entity")).toHaveLength(s.entities?.length ?? -1);
    expect(g.edges.filter((e) => e.kind === "door").length).toBe(s.entities?.filter((e) => e.kind === "door").length);
    expect(g.edges.filter((e) => e.kind === "drop").length).toBe(s.entities?.filter((e) => e.kind === "enemy" && e.dropItemId !== undefined).length);
    expect(g.edges.some((e) => e.kind === "spawn" && e.to === "player")).toBe(true);
    expect(new Set(g.nodes.map((n) => n.id)).size).toBe(g.nodes.length);
    for (const e of g.edges) {
      expect(g.nodes.some((n) => n.id === e.from)).toBe(true);
      expect(g.nodes.some((n) => n.id === e.to)).toBe(true);
    }
  });
  it("places nodes on a non-overlapping grid, wrapping tall columns", () => {
    for (const preset of PRESETS) {
      const g = buildNodeGraph(preset.scene, 12);
      const cells = new Set(g.nodes.map((n) => `${n.x},${n.y}`));
      expect(cells.size).toBe(g.nodes.length);
      expect(Math.max(...g.nodes.map((n) => n.row))).toBeLessThan(12);
      for (const n of g.nodes) {
        expect(n.x + GRAPH_NODE_W).toBeLessThanOrEqual(g.width);
        expect(n.y + GRAPH_NODE_H).toBeLessThanOrEqual(g.height);
      }
    }
  });
  it("draws wires, zooms about a point and fits the view", () => {
    expect(edgePath({ x: 0, y: 0 }, { x: 300, y: 0 })).toMatch(/^M150,18 C/);
    const z = zoomAt({ x: 0, y: 0, scale: 1 }, { x: 100, y: 100 }, 2);
    expect(z).toEqual({ x: -100, y: -100, scale: 2 });
    expect(zoomAt({ x: 0, y: 0, scale: 1 }, { x: 0, y: 0 }, 100).scale).toBe(3);
    const fit = fitView({ width: 1000, height: 500 }, 600, 400);
    expect(fit.scale).toBeCloseTo((600 - 64) / 1000);
    expect(fit.x).toBeCloseTo((600 - 1000 * fit.scale) / 2);
  });
  it("handles an empty scene", () => {
    const g = buildNodeGraph({ name: "e", gravity: [0, -9.81, 0], skyColor: "#000000", nodes: [] });
    expect(g).toEqual({ nodes: [], edges: [], width: 0, height: 0 });
  });
});

describe("physics scopes", () => {
  it("reports pass timings, body counts, awake bodies and per-code diagnostics", async () => {
    const s = scene(1);
    const resolved = resolveScene(s);
    const report = await lintScene(s);
    const timings = passTimings(report);
    expect(timings.map((t) => t.key)).toEqual(["resolve", "overlap", "physics", "camera", "navmesh", "gameplay"]);
    expect(timings.reduce((sum, t) => sum + t.share, 0)).toBeCloseTo(1);
    const counts = diagnosticCounts(report);
    expect(counts.map((c) => c.code)).toEqual([...DIAGNOSTIC_CODES]);
    expect(counts.reduce((n, c) => n + c.errors + c.warnings, 0)).toBe(report.diagnostics.length);
    const bodies = bodyCounts(resolved);
    expect(bodies.total).toBe(resolved.geometry.length);
    expect(bodies.dynamic).toBe(report.telemetry.dynamicBodyCount);
    const awake = awakeSeries(report.frames);
    expect(awake).toHaveLength(report.frames.length);
    expect(awake[0]).toBe(0);
    expect(Math.max(...awake)).toBeGreaterThan(0);
    expect(diagnosticCounts(null).every((c) => c.errors === 0 && c.warnings === 0)).toBe(true);
  });
  it("draws sparklines and preset thumbnails inside their boxes", () => {
    expect(sparkline([0, 2, 1], 100, 10)).toBe("0.0,10.0 50.0,0.0 100.0,5.0");
    expect(sparkline([], 10, 10)).toBe("");
    for (const preset of PRESETS) {
      const rects = sceneThumbnail(resolveScene(preset.scene), 192, 108);
      expect(rects.length).toBeGreaterThan(0);
      for (const r of rects) {
        expect(r.x).toBeGreaterThanOrEqual(-0.01);
        expect(r.y).toBeGreaterThanOrEqual(-0.01);
        expect(r.x + r.w).toBeLessThanOrEqual(192.01);
        expect(r.y + r.h).toBeLessThanOrEqual(108.01);
        expect(r.color).toMatch(/^#[0-9a-f]{6}$/);
      }
    }
  });
});

describe("deliver queue", () => {
  it("names files and formats sizes", () => {
    expect(DELIVER_FORMATS.map((f) => f.id)).toEqual(["html", "glb", "gltf", "usda", "obj", "stl"]);
    expect(sceneSlug("Chrono Citadel")).toBe("chrono-citadel");
    expect(sceneSlug("!!!")).toBe("scene");
    expect(deliverFileName("Chrono Citadel", "html", true, true)).toBe("chrono-citadel.html");
    expect(deliverFileName("Chrono Citadel", "html", false, true)).toBe("chrono-citadel-viewer.html");
    expect(deliverFileName("Chrono Citadel", "stl", false, true)).toBe("chrono-citadel.stl");
    expect(formatBytes(812)).toBe("812 B");
    expect(formatBytes(14540)).toBe("14.2 KiB");
    expect(formatBytes(2.31 * 1024 * 1024)).toBe("2.31 MiB");
  });
  it("strips the game only when the playable flag is off", () => {
    const game = scene(7);
    expect(sceneForHtml(game, true)).toBe(game);
    const viewer = sceneForHtml(game, false);
    expect(viewer.player).toBeUndefined();
    expect(viewer.entities).toBeUndefined();
    expect(game.player).toBeDefined();
    expect(sceneForHtml(scene(1), false)).toBe(scene(1));
  });
  it("queues jobs with increasing ids and updates them", () => {
    let q = enqueueJob([], "html", scene(7), true);
    q = enqueueJob(q, "glb", scene(7), true);
    q = enqueueJob(q, "html", scene(1), true);
    expect(q.map((j) => j.id)).toEqual([1, 2, 3]);
    expect(q.map((j) => j.playable)).toEqual([true, false, false]);
    expect(q[0]?.detail).toBe("playable game");
    expect(q[2]?.detail).toBe("viewer");
    q = updateJob(q, 2, { status: "done", bytes: 1234 });
    expect(q[1]).toMatchObject({ status: "done", bytes: 1234 });
    expect(q[0]?.status).toBe("queued");
  });
});
