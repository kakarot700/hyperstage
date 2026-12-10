/**
 * Wavefront OBJ + MTL writer: one `o` object per geometry node with world-space vertices, per-vertex
 * normals and triangles; one MTL material per resolved material (Kd / Ks / Ns / d / Ke plus the
 * PBR extension keys Pr / Pm that Blender, Godot and three.js read). Lights, cameras, physics and
 * gameplay data have no OBJ equivalent: use glTF or USD for those.
 */
import { buildSceneMeshes, hexToRgb } from "@hyperstage/core";
import type { ResolvedMaterial, SceneAST } from "@hyperstage/core";
import type { ModelOptions } from "./model.js";
import { INTEROP_VERSION } from "./util.js";

export interface ObjExportOptions extends ModelOptions {
  /** File name the OBJ's `mtllib` line points at (default `<scene>.mtl`). */
  mtlFileName?: string;
}

export interface ObjExportResult {
  obj: string;
  mtl: string;
  mtlFileName: string;
  stats: { objects: number; vertices: number; triangles: number; materials: number };
}

function num(v: number): string {
  const r = Math.round(v * 1e6) / 1e6;
  return Object.is(r, -0) ? "0" : String(r);
}

function safeName(s: string): string {
  return s.replace(/\s+/g, "_");
}

/** Exports every geometry node as world-space OBJ objects with an MTL library. */
export function exportObj(scene: SceneAST, options: ObjExportOptions = {}): ObjExportResult {
  const meshes = buildSceneMeshes(scene, options.segments === undefined ? {} : { segments: options.segments });
  const mtlFileName = options.mtlFileName ?? `${safeName(scene.name).replace(/[^A-Za-z0-9_.-]/g, "_") || "scene"}.mtl`;
  const materials = new Map<string, { name: string; material: ResolvedMaterial }>();
  const obj: string[] = [`# HyperStage ${INTEROP_VERSION} OBJ export of ${scene.name}`, "# units: metres, +Y up", `mtllib ${mtlFileName}`];
  let vertexBase = 1;
  let vertices = 0;
  let triangles = 0;
  let objects = 0;
  for (const m of meshes) {
    const tri = m.world.indices.length / 3;
    if (tri === 0) continue;
    const key = JSON.stringify(m.material);
    let mat = materials.get(key);
    if (mat === undefined) {
      mat = { name: `${m.material.name}_${materials.size}`, material: m.material };
      materials.set(key, mat);
    }
    obj.push(`o ${safeName(m.id)}`);
    const p = m.world.positions;
    const n = m.world.normals;
    for (let i = 0; i < p.length; i += 3) obj.push(`v ${num(p[i] ?? 0)} ${num(p[i + 1] ?? 0)} ${num(p[i + 2] ?? 0)}`);
    for (let i = 0; i < n.length; i += 3) obj.push(`vn ${num(n[i] ?? 0)} ${num(n[i + 1] ?? 0)} ${num(n[i + 2] ?? 0)}`);
    obj.push(`usemtl ${mat.name}`);
    obj.push("s off");
    const idx = m.world.indices;
    for (let t = 0; t < idx.length; t += 3) {
      const a = (idx[t] ?? 0) + vertexBase;
      const b = (idx[t + 1] ?? 0) + vertexBase;
      const c = (idx[t + 2] ?? 0) + vertexBase;
      obj.push(`f ${a}//${a} ${b}//${b} ${c}//${c}`);
    }
    const count = p.length / 3;
    vertexBase += count;
    vertices += count;
    triangles += tri;
    objects++;
  }
  const mtl: string[] = [`# HyperStage ${INTEROP_VERSION} MTL for ${scene.name}`];
  for (const { name, material } of materials.values()) {
    const [r, g, b] = hexToRgb(material.color);
    const [er, eg, eb] = hexToRgb(material.emissive);
    const k = material.emissiveIntensity;
    mtl.push(
      "",
      `newmtl ${name}`,
      `Kd ${num(r)} ${num(g)} ${num(b)}`,
      `Ka 0 0 0`,
      `Ks ${num(0.04 + 0.96 * material.metalness)} ${num(0.04 + 0.96 * material.metalness)} ${num(0.04 + 0.96 * material.metalness)}`,
      `Ns ${num(Math.max(1, (1 - material.roughness) * 1000))}`,
      `Ke ${num(Math.min(1, er * k))} ${num(Math.min(1, eg * k))} ${num(Math.min(1, eb * k))}`,
      `d ${num(material.opacity)}`,
      `Pr ${num(material.roughness)}`,
      `Pm ${num(material.metalness)}`,
      `illum ${material.opacity < 1 ? 4 : 2}`,
    );
  }
  return {
    obj: `${obj.join("\n")}\n`,
    mtl: `${mtl.join("\n")}\n`,
    mtlFileName,
    stats: { objects, vertices, triangles, materials: materials.size },
  };
}

/**
 * Why there is no FBX writer: FBX is a proprietary, undocumented Autodesk format whose only
 * conforming writer is the closed FBX SDK. glTF 2.0 (open, ISO/IEC 12113) and USD are imported
 * natively by Blender, Unity (glTFast / USD packages), Unreal (Interchange glTF + USD Stage),
 * Godot and Maya / 3ds Max, so HyperStage ships those instead.
 */
export const FBX_ALTERNATIVE_NOTE =
  "FBX is proprietary (Autodesk FBX SDK only), so HyperStage does not write it. Use .glb (glTF 2.0, with KHR physics + HS_hyperstage extras) or .usda (UsdPhysics) — Blender, Unity, Unreal, Godot, Maya and 3ds Max import both natively or via official plugins; convert to FBX inside those tools if a pipeline insists.";
