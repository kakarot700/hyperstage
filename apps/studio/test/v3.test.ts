import { describe, expect, it } from "vitest";
import { PRESETS, getPreset, resolveScene } from "@hyperstage/core";
import type { SceneAST } from "@hyperstage/core";
import { buildSceneTree, inspectNode } from "../src/lib/sceneTree";
import { DEFAULT_GAME_CAMERA, gameCameraModeOf, playButtonLabel, playHint, playModeOf } from "../src/lib/playMode";
import { presetLabel, presetPositionForKey, presetTabLabel, presetTabs } from "../src/lib/presetTabs";

function preset(index: number): SceneAST {
  const p = getPreset(index);
  if (p === undefined) throw new Error(`preset ${index} missing`);
  return p.scene;
}

describe("preset tabs", () => {
  it("has eight tabs, the seventh is Chrono Citadel and the eighth Sky Archipelago", () => {
    const tabs = presetTabs();
    expect(tabs.map((t) => t.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(tabs.map((t) => t.testId)).toEqual(["preset-1", "preset-2", "preset-3", "preset-4", "preset-5", "preset-6", "preset-7", "preset-8"]);
    expect(tabs[7]?.preset.id).toBe("sky-archipelago");
    const seventh = tabs[6];
    expect(seventh?.label).toBe("Chrono Citadel");
    expect(seventh?.preset.id).toBe("chrono-citadel");
    expect(seventh?.preset.scene.player).toBeDefined();
  });

  it("keeps the v1/v2 labels", () => {
    expect(presetLabel("Broken Tower -> Auto-Fixed Castle")).toBe("Broken Tower");
    expect(presetTabLabel("Chrono Citadel \u2014 Complete 3D Action Adventure")).toBe("Chrono Citadel");
    expect(presetTabs().slice(0, 6).map((t) => t.label)).toEqual(PRESETS.slice(0, 6).map((p) => presetTabLabel(p.title)));
  });

  it("maps digit keys 1..8 to preset positions", () => {
    expect(presetPositionForKey("1")).toBe(0);
    expect(presetPositionForKey("7")).toBe(6);
    expect(presetPositionForKey("8")).toBe(7);
    expect(presetPositionForKey("9")).toBeNull();
    expect(presetPositionForKey("0")).toBeNull();
    expect(presetPositionForKey("x")).toBeNull();
    expect(presetPositionForKey("9", 9)).toBe(8);
  });
});

describe("play mode selection", () => {
  it("plays scenes with a player in the game view, spawn-only scenes as a walk-through", () => {
    expect(playModeOf(null)).toBe("none");
    expect(playModeOf(preset(7))).toBe("game");
    expect(playModeOf(preset(3))).toBe("walk");
    expect(playModeOf(preset(6))).toBe("none");
    const kinds = PRESETS.map((p) => playModeOf(p.scene));
    expect(kinds.filter((k) => k === "game")).toHaveLength(2);
    expect(playModeOf(preset(8))).toBe("game");
  });

  it("opens third-person by default and honours an authored camera mode", () => {
    const game = preset(7);
    expect(DEFAULT_GAME_CAMERA).toBe("third-person");
    expect(gameCameraModeOf(game)).toBe(game.player?.cameraMode ?? "third-person");
    const player = game.player;
    if (player === undefined) throw new Error("preset 7 has no player");
    expect(gameCameraModeOf({ ...game, player: { ...player, cameraMode: "isometric" } })).toBe("isometric");
    expect(gameCameraModeOf(preset(3))).toBe("third-person");
  });

  it("labels the toggle and hint per play kind (R respawns in games)", () => {
    expect(playButtonLabel("game", false)).toBe("▶ PLAY GAME");
    expect(playButtonLabel("walk", false)).toBe("▶ PLAY · WASD + SPACE");
    expect(playButtonLabel("game", true)).toBe("■ EXIT PLAY");
    expect(playHint("game")).toContain("R respawn");
    expect(playHint("game")).toContain("M mute");
    expect(playHint("walk")).not.toContain("respawn");
  });
});

describe("scene tree for v3 scenes", () => {
  const scene = preset(7);
  const resolved = resolveScene(scene);

  it("shows terrain with its own icon and instances with their prefab and expanded children", () => {
    const rows = buildSceneTree(scene, null, resolved);
    const terrain = rows.find((r) => r.kind === "terrain");
    expect(terrain?.icon).toBe("terrain");
    const instances = rows.filter((r) => r.kind === "instance");
    const authoredInstances = scene.nodes.filter((n) => n.kind === "instance");
    expect(instances).toHaveLength(authoredInstances.length);
    for (const row of instances) {
      expect(row.icon).toBe("instance");
      expect(row.prefab).not.toBeNull();
      const expanded = resolved.instances.get(row.id) ?? [];
      expect(expanded.length).toBeGreaterThan(0);
      const at = rows.indexOf(row);
      const children = rows.slice(at + 1, at + 1 + expanded.length);
      expect(children.map((c) => c.id)).toEqual(expanded);
      for (const child of children) {
        expect(child.instanceOf).toBe(row.id);
        expect(child.depth).toBe(row.depth + 1);
      }
      expect(row.childCount).toBeGreaterThanOrEqual(expanded.length);
    }
    // Every authored node and every expanded node appears exactly once.
    const ids = rows.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const node of scene.nodes) expect(ids).toContain(node.id);
    for (const list of resolved.instances.values()) for (const id of list) expect(ids).toContain(id);
  });

  it("without the resolved scene lists only authored nodes", () => {
    const rows = buildSceneTree(scene, null);
    expect(rows).toHaveLength(scene.nodes.length);
    expect(rows.every((r) => r.instanceOf === null)).toBe(true);
  });

  it("inspects terrain and expanded prefab children with resolved bounds", () => {
    const terrain = scene.nodes.find((n) => n.kind === "terrain");
    if (terrain === undefined) throw new Error("preset 7 has no terrain");
    const t = inspectNode(scene, resolved, null, terrain.id, 0);
    expect(t?.kind).toBe("terrain");
    expect(t?.size?.[0]).toBeGreaterThan(10);
    const childId = [...resolved.instances.values()][0]?.find((id) => resolved.byId.has(id));
    if (childId === undefined) throw new Error("no expanded geometry child");
    const child = inspectNode(scene, resolved, null, childId, 0);
    expect(child?.id).toBe(childId);
    expect(child?.center).not.toBeNull();
    expect(child?.body).not.toBe("none");
  });

  it("renders every expanded solid: resolved geometry covers terrain and prefab children", () => {
    const kinds = new Set(resolved.geometry.map((g) => g.node.kind));
    expect(kinds.has("terrain")).toBe(true);
    const expandedGeometry = [...resolved.instances.values()].flat().filter((id) => resolved.byId.has(id));
    expect(expandedGeometry.length).toBeGreaterThan(0);
    expect(resolved.scene.nodes.filter((n) => n.kind === "light").length).toBeGreaterThan(scene.nodes.filter((n) => n.kind === "light").length);
  });
});
