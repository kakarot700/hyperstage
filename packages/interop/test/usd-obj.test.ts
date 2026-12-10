import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ALL_PRESETS, getPreset } from "@hyperstage/core";
import { FBX_ALTERNATIVE_NOTE, exportObj, exportUsda } from "../src/index.js";

/** Python environment for OpenUSD (`pip install usd-core`); PXR_PYTHONPATH adds a --target install dir. */
const pythonEnv = { ...process.env, PYTHONPATH: [process.env.PXR_PYTHONPATH, process.env.PYTHONPATH].filter((p) => p !== undefined && p !== "").join(delimiter) };
const pxrAvailable = spawnSync("python3", ["-c", "import pxr.Usd"], { env: pythonEnv, encoding: "utf8", timeout: 60000 }).status === 0;
const work = mkdtempSync(join(tmpdir(), "hyperstage-usd-"));

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

const PXR_CHECK = `
import json, sys
from pxr import Usd, UsdGeom, UsdLux, UsdPhysics
out = {}
for f in sys.argv[1:]:
    stage = Usd.Stage.Open(f)
    prims = list(stage.Traverse())
    out[f] = {
        "prims": len(prims),
        "rigidBodies": sum(1 for p in prims if p.HasAPI(UsdPhysics.RigidBodyAPI)),
        "colliders": sum(1 for p in prims if p.HasAPI(UsdPhysics.CollisionAPI)),
        "mass": sum(1 for p in prims if p.HasAPI(UsdPhysics.MassAPI)),
        "joints": sum(1 for p in prims if p.IsA(UsdPhysics.Joint)),
        "lights": sum(1 for p in prims if p.IsA(UsdLux.SphereLight)),
        "meshes": sum(1 for p in prims if p.IsA(UsdGeom.Mesh)),
        "cameras": sum(1 for p in prims if p.IsA(UsdGeom.Camera)),
        "scenes": sum(1 for p in prims if p.IsA(UsdPhysics.Scene)),
        "upAxis": UsdGeom.GetStageUpAxis(stage),
        "metersPerUnit": UsdGeom.GetStageMetersPerUnit(stage),
        "defaultPrim": str(stage.GetDefaultPrim().GetPath()),
    }
print(json.dumps(out))
`;

describe("USDA export", () => {
  it.each(ALL_PRESETS.map((p) => [p.index, p.id, p.scene] as const))("preset %i (%s) writes Y-up metre USDA with UsdPhysics + UsdLux", (_index, _id, scene) => {
    const { text, stats } = exportUsda(scene);
    expect(text.startsWith("#usda 1.0\n")).toBe(true);
    expect(text).toContain('upAxis = "Y"');
    expect(text).toContain("metersPerUnit = 1");
    expect(text).toContain('def PhysicsScene "physicsScene"');
    expect(text).toContain("custom string hyperstage:sceneJson");
    // Prefab instances can carry their own lights, so the stage has at least the authored ones.
    expect(stats.lights).toBeGreaterThanOrEqual(scene.nodes.filter((n) => n.kind === "light").length);
    expect(stats.meshes).toBeGreaterThan(0);
    expect(stats.colliders).toBeGreaterThan(0);
    let depth = 0;
    for (const ch of text.replace(/"(?:[^"\\]|\\.)*"/g, "")) {
      if (ch === "{") depth++;
      if (ch === "}") depth--;
      expect(depth).toBeGreaterThanOrEqual(0);
    }
    expect(depth).toBe(0);
  });

  it.skipIf(!pxrAvailable)("every preset opens in OpenUSD (pxr) with the exported physics, lights and meshes", () => {
    const files = ALL_PRESETS.map((p) => {
      const path = join(work, `p${p.index}.usda`);
      writeFileSync(path, exportUsda(p.scene).text);
      return { path, stats: exportUsda(p.scene).stats };
    });
    const run = spawnSync("python3", ["-c", PXR_CHECK, ...files.map((f) => f.path)], { env: pythonEnv, encoding: "utf8", timeout: 110000 });
    expect(run.stderr).not.toMatch(/Error|Traceback/);
    expect(run.status).toBe(0);
    const result = JSON.parse(run.stdout) as Record<string, { prims: number; rigidBodies: number; colliders: number; joints: number; lights: number; meshes: number; cameras: number; scenes: number; upAxis: string; metersPerUnit: number; defaultPrim: string }>;
    for (const f of files) {
      const r = result[f.path];
      expect(r).toBeDefined();
      if (r === undefined) continue;
      expect(r.upAxis).toBe("Y");
      expect(r.metersPerUnit).toBe(1);
      expect(r.defaultPrim).toBe("/World");
      expect(r.scenes).toBe(1);
      expect(r.rigidBodies).toBe(f.stats.rigidBodies);
      expect(r.colliders).toBe(f.stats.colliders);
      expect(r.joints).toBe(f.stats.joints);
      expect(r.lights).toBe(f.stats.lights);
      expect(r.cameras).toBe(f.stats.cameras);
      expect(r.meshes).toBeGreaterThanOrEqual(f.stats.meshes);
    }
  });

  it("reports whether the pxr check ran", () => {
    // Visible in the test log so a skipped OpenUSD check is never mistaken for a pass.
    console.info(pxrAvailable ? "[usd] OpenUSD (pxr) available: stage-open check ran" : "[usd] OpenUSD (pxr) NOT available: stage-open check skipped (pip install usd-core, or set PXR_PYTHONPATH)");
    expect(typeof pxrAvailable).toBe("boolean");
  });
});

describe("OBJ + MTL export", () => {
  it("writes world-space objects that reference the MTL library", () => {
    const scene = getPreset(4)?.scene;
    if (scene === undefined) throw new Error("no preset 4");
    const r = exportObj(scene, { mtlFileName: "villa.mtl" });
    expect(r.obj).toContain("mtllib villa.mtl");
    const objects = r.obj.split("\n").filter((l) => l.startsWith("o "));
    expect(objects.length).toBe(r.stats.objects);
    expect(r.obj.split("\n").filter((l) => l.startsWith("v ")).length).toBe(r.stats.vertices);
    expect(r.obj.split("\n").filter((l) => l.startsWith("f ")).length).toBe(r.stats.triangles);
    const usemtl = new Set(r.obj.split("\n").filter((l) => l.startsWith("usemtl ")).map((l) => l.slice(7)));
    const newmtl = new Set(r.mtl.split("\n").filter((l) => l.startsWith("newmtl ")).map((l) => l.slice(7)));
    for (const m of usemtl) expect(newmtl.has(m)).toBe(true);
    const maxIndex = Math.max(...r.obj.split("\n").filter((l) => l.startsWith("f ")).flatMap((l) => l.slice(2).split(" ").map((t) => Number(t.split("/")[0]))));
    expect(maxIndex).toBe(r.stats.vertices);
  });

  it("documents glTF / USD as the FBX path", () => {
    expect(FBX_ALTERNATIVE_NOTE).toMatch(/FBX is proprietary/);
  });
});
