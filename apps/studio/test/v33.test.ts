import { describe, expect, it } from "vitest";
import { PRESETS, parseGlb } from "@hyperstage/core";
import type { SceneAST } from "@hyperstage/core";
import { exportGltf, gltfJsonText } from "@hyperstage/interop";
import { DELIVER_FORMATS, MODEL_IMPORT_ACCEPT, deliverFileName, enqueueJob, importModelFile, renderModelFiles } from "../src/lib/deliver";
import { PAGES } from "../src/lib/pages";

function scene(index: number): SceneAST {
  const p = PRESETS[index - 1];
  if (p === undefined) throw new Error(`no preset ${index}`);
  return p.scene;
}

describe("v3.3 Deliver formats", () => {
  it("offers glb, gltf, usda, obj and stl next to html", () => {
    for (const id of ["glb", "gltf", "usda", "obj", "stl"] as const) expect(DELIVER_FORMATS.some((f) => f.id === id)).toBe(true);
    expect(PAGES.find((p) => p.id === "deliver")?.hint).toContain(".usda");
    expect(deliverFileName("Motorized Rover", "usda")).toBe("motorized-rover.usda");
    const q = enqueueJob(enqueueJob(enqueueJob([], "usda", scene(2), true), "obj", scene(2), true), "gltf", scene(2), true);
    expect(q.map((j) => j.detail)).toEqual(["OpenUSD + UsdPhysics", "OBJ + MTL", "glTF 2.0 JSON + physics"]);
  });

  it("renders every model format to real files", () => {
    const rover = scene(2);
    const glb = renderModelFiles(rover, "glb", "rover.glb");
    const glbData = glb.files[0]?.data;
    if (!(glbData instanceof Uint8Array)) throw new Error("glb must be binary");
    const doc = parseGlb(glbData).json as { extensionsUsed: string[] };
    expect(doc.extensionsUsed).toContain("KHR_physics_rigid_bodies");
    expect(glb.summary).toMatch(/6 bodies, 5 joints/);
    const gltf = renderModelFiles(rover, "gltf", "rover.gltf");
    expect(typeof gltf.files[0]?.data === "string" && gltf.files[0].data.includes('"asset"')).toBe(true);
    const usda = renderModelFiles(rover, "usda", "rover.usda");
    expect(String(usda.files[0]?.data).startsWith("#usda 1.0")).toBe(true);
    const obj = renderModelFiles(rover, "obj", "rover.obj");
    expect(obj.files.map((f) => f.name)).toEqual(["rover.obj", "rover.mtl"]);
    expect(String(obj.files[0]?.data)).toContain("mtllib rover.mtl");
    const stl = renderModelFiles(rover, "stl", "rover.stl");
    expect(stl.files[0]?.data).toBeInstanceOf(Uint8Array);
  });

  it("imports .glb and .gltf files back into the editor scene", () => {
    expect(MODEL_IMPORT_ACCEPT).toContain(".glb");
    expect(MODEL_IMPORT_ACCEPT).toContain(".gltf");
    const arena = scene(3);
    const fromGlb = importModelFile("arena.glb", exportGltf(arena).glb);
    expect(fromGlb.scene.name).toBe(arena.name);
    expect(fromGlb.report.mode).toBe("hyperstage");
    expect(fromGlb.summary).toContain("lossless");
    const fromText = importModelFile("arena.gltf", new TextEncoder().encode(gltfJsonText(exportGltf(arena))));
    expect(JSON.parse(JSON.stringify(fromText.scene))).toEqual(JSON.parse(JSON.stringify(fromGlb.scene)));
    expect(() => importModelFile("broken.glb", new Uint8Array([0, 1, 2, 3]))).toThrow();
  });
});
