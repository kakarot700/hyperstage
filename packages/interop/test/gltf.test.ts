import validator from "gltf-validator";
import { describe, expect, it } from "vitest";
import { ALL_PRESETS, getPreset, parseScene } from "@hyperstage/core";
import type { SceneAST } from "@hyperstage/core";
import { GLB_MAGIC, GltfImportError, HS_EXTRAS_KEY, clipFromFrames, exportGltf, gltfJsonText, importGltf, readGlb } from "../src/index.js";
import { KHRONOS_MODELS, khronos, plain } from "./helpers.js";

function preset(id: number): SceneAST {
  const p = getPreset(id);
  if (p === undefined) throw new Error(`no preset ${id}`);
  return p.scene;
}

describe("glTF 2.0 / GLB export", () => {
  it.each(ALL_PRESETS.map((p) => [p.index, p.id, p.scene] as const))("preset %i (%s) passes the Khronos gltf-validator with 0 errors", async (_index, id, scene) => {
    const result = exportGltf(scene);
    const report = await validator.validateBytes(result.glb, { maxIssues: 100, writeTimestamp: false, uri: `${id}.glb` });
    const errors = report.issues.messages.filter((m) => m.severity === 0).map((m) => `${m.code} ${m.pointer ?? ""} ${m.message}`);
    expect(errors).toEqual([]);
    expect(report.issues.numErrors).toBe(0);
    // The validator counts each glTF mesh once; stats.triangles counts every placed instance.
    const accessors = result.gltf.accessors ?? [];
    const meshTriangles = (result.gltf.meshes ?? []).reduce((sum, m) => sum + m.primitives.reduce((s, p) => s + (accessors[p.indices ?? -1]?.count ?? 0) / 3, 0), 0);
    expect(report.info?.totalTriangleCount).toBe(meshTriangles);
    expect(result.stats.triangles).toBeGreaterThanOrEqual(meshTriangles);
    const view = new DataView(result.glb.buffer, result.glb.byteOffset, result.glb.byteLength);
    expect(view.getUint32(0, true)).toBe(GLB_MAGIC);
    expect(view.getUint32(8, true)).toBe(result.glb.byteLength);
  });

  it("writes KHR physics, lights, cameras and the HS_hyperstage root extras", () => {
    const scene = preset(2);
    const { gltf, stats } = exportGltf(scene);
    expect(gltf.asset.version).toBe("2.0");
    expect(gltf.extensionsUsed).toEqual(expect.arrayContaining(["KHR_physics_rigid_bodies", "KHR_implicit_shapes", "KHR_lights_punctual"]));
    expect(gltf.extras[HS_EXTRAS_KEY].format).toBe("hyperstage-gltf");
    expect(stats.rigidBodies).toBeGreaterThan(0);
    expect(stats.joints).toBe(scene.joints?.length ?? 0);
    expect(stats.lights).toBe(scene.nodes.filter((n) => n.kind === "light").length);
    expect(stats.cameras).toBe(scene.nodes.filter((n) => n.kind === "camera").length);
    const dynamic = gltf.nodes.filter((n) => n.extensions?.KHR_physics_rigid_bodies?.motion !== undefined && n.extensions.KHR_physics_rigid_bodies.motion.isKinematic !== true);
    expect(dynamic.length).toBeGreaterThan(0);
    for (const n of gltf.nodes) expect(n.extras[HS_EXTRAS_KEY].id).toBeTypeOf("string");
  });

  it("shares accessors between identical shapes", () => {
    const { stats } = exportGltf(preset(8));
    expect(stats.sharedGeometries).toBeLessThan(stats.nodes);
    expect(stats.meshes).toBeGreaterThan(0);
  });

  it("appends rollout clips as glTF animations that still validate", async () => {
    const scene = preset(1);
    const ids = scene.nodes.filter((n) => n.kind === "box").map((n) => n.id).slice(0, 2);
    const frames = [0, 1, 2].map((tick) => ({
      tick,
      timeSec: tick / 60,
      transforms: Object.fromEntries(ids.map((id, i) => [id, { position: [i, tick * 0.1, 0] as [number, number, number], quaternion: [0, 0, 0, 1] as [number, number, number, number] }])),
    }));
    const result = exportGltf(scene, { clips: [clipFromFrames("rollout", frames)] });
    expect(result.gltf.animations?.some((a) => a.name === "rollout")).toBe(true);
    const report = await validator.validateBytes(result.glb, { writeTimestamp: false });
    expect(report.issues.numErrors).toBe(0);
  });
});

describe("glTF / GLB import", () => {
  it.each(ALL_PRESETS.map((p) => [p.index, p.id, p.scene] as const))("preset %i (%s) round-trips losslessly through GLB", (_index, _id, scene) => {
    const back = importGltf(exportGltf(scene).glb);
    expect(back.report.mode).toBe("hyperstage");
    expect(back.report.edited).toEqual([]);
    expect(back.report.added).toEqual([]);
    expect(plain(back.scene)).toEqual(plain(parseScene(scene)));
  });

  it("round-trips through .gltf text with an embedded data-URI buffer", () => {
    const scene = preset(3);
    const text = gltfJsonText(exportGltf(scene));
    expect(text).toContain("data:application/octet-stream;base64,");
    expect(plain(importGltf(text).scene)).toEqual(plain(parseScene(scene)));
  });

  it("picks up a node moved in a DCC tool and keeps everything else", () => {
    const scene = preset(1);
    const exported = exportGltf(scene);
    const doc = structuredClone(exported.gltf);
    const index = doc.nodes.findIndex((n) => n.extras[HS_EXTRAS_KEY].role === "node" && n.extras[HS_EXTRAS_KEY].kind === "box" && doc.scenes[0]?.nodes.includes(doc.nodes.indexOf(n)));
    const node = doc.nodes[index];
    if (node === undefined) throw new Error("no root box");
    const t = node.translation ?? [0, 0, 0];
    node.translation = [t[0] + 1.5, t[1], t[2]];
    const id = node.extras[HS_EXTRAS_KEY].id;
    const back = importGltf(gltfJsonText({ ...exported, gltf: doc }));
    expect(back.report.edited).toEqual([id]);
    const moved = back.scene.nodes.find((n) => n.id === id);
    expect(moved !== undefined && "position" in moved ? moved.position?.[0] : undefined).toBeCloseTo(t[0] + 1.5, 5);
    expect(back.scene.nodes.length).toBe(parseScene(scene).nodes.length);
  });

  it.each(KHRONOS_MODELS.map((m) => [m] as const))("imports the Khronos sample %s as a valid generic scene", (model) => {
    const result = importGltf(khronos(model), { sourceName: `${model}.glb` });
    expect(result.report.mode).toBe("generic");
    expect(result.scene.nodes.length).toBeGreaterThan(0);
    expect(() => parseScene(result.scene)).not.toThrow();
    if (model === "LightsPunctualLamp") expect(result.report.lights).toBeGreaterThan(0);
    if (model === "BoxAnimated") expect(result.report.warnings).toContain("animations are not imported");
    if (model === "CesiumMilkTruck") expect(result.report.meshes).toBeGreaterThanOrEqual(2);
    const placeholder = result.scene.nodes.find((n) => n.kind === "gltf");
    expect(placeholder === undefined || ("url" in placeholder && placeholder.url.startsWith(`${model}.glb#node`))).toBe(true);
  });

  it("rejects files that are not glTF 2", () => {
    expect(() => importGltf(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]))).toThrow(GltfImportError);
    expect(() => importGltf({ asset: { version: "1.0" } })).toThrow(GltfImportError);
    const { json } = readGlb(exportGltf(preset(1)).glb);
    expect(json).toMatchObject({ asset: { version: "2.0" } });
  });
});
