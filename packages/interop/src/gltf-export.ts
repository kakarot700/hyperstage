/**
 * glTF 2.0 / GLB writer for HyperStage scenes.
 *
 * - Meshes: the shared local geometry from the interchange model (identical shapes share accessors),
 *   one glTF mesh per (geometry, material) pair, PBR metallic-roughness materials.
 * - Hierarchy: authored nodes are roots in declaration order; prefab instances are parent nodes whose
 *   children are the expanded prefab nodes; doors and joints hang under the bodies they belong to.
 * - Lights: KHR_lights_punctual point lights. Cameras: perspective cameras looking down -Z.
 * - Physics: KHR_physics_rigid_bodies + KHR_implicit_shapes (motion, colliders, physics materials,
 *   joints with limits and velocity drives, gameplay trigger volumes).
 * - Gameplay data and the authored scene: `extras.HS_hyperstage` on the root and on every node.
 * - Animation: door open motions, plus optional rollout clips (`clipFromFrames`).
 */
import { DEFAULT_DOOR_OPEN_SECONDS, hexToLinearRgb, quatMultiply, rotateVec } from "@hyperstage/core";
import type { JointSpec, Quat, ResolvedMaterial, SceneAST, Vec3 } from "@hyperstage/core";
import type { FrameSnapshot } from "@hyperstage/spatial-linter";
import { HS_EXTRAS_KEY, HS_FORMAT_VERSION } from "./gltf-types.js";
import type {
  GltfAccessorOut,
  GltfAnimationOut,
  GltfBufferViewOut,
  GltfCameraOut,
  GltfDocumentOut,
  GltfMaterialOut,
  GltfMeshOut,
  GltfNodeOut,
  HsNodeExtras,
  HsRootExtras,
  JsonValue,
  KhrLight,
  KhrNodePhysics,
  KhrPhysicsJoint,
  KhrPhysicsMaterial,
  KhrShape,
} from "./gltf-types.js";
import { buildInteropModel } from "./model.js";
import type { ImplicitShape, InteropModel, ModelNode, ModelOptions } from "./model.js";
import { INTEROP_VERSION, degToRad, quatFromAxisAngle, quatNormalize, relativePose, toBase64 } from "./util.js";

export const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;
const FLOAT = 5126;
const UNSIGNED_SHORT = 5123;
const UNSIGNED_INT = 5125;
const ARRAY_BUFFER = 34962;
const ELEMENT_ARRAY_BUFFER = 34963;

/** World-space keyframes for some nodes, e.g. a physics rollout. */
export interface AnimationClip {
  name: string;
  /** Seconds, strictly increasing. */
  times: number[];
  tracks: { nodeId: string; translations?: Vec3[]; rotations?: Quat[] }[];
}

export interface GltfExportOptions extends ModelOptions {
  /** Extra animation clips (world-space keyframes) appended after the door animations. */
  clips?: AnimationClip[];
  /** Emit door open animations for door entities (default true). */
  doorAnimations?: boolean;
}

export interface GltfExportStats {
  nodes: number;
  meshes: number;
  sharedGeometries: number;
  materials: number;
  triangles: number;
  lights: number;
  cameras: number;
  colliders: number;
  rigidBodies: number;
  joints: number;
  triggers: number;
  animations: number;
}

export interface GltfExportResult {
  /** The glTF JSON (buffers[0] has no uri: it is the GLB BIN chunk). */
  gltf: GltfDocumentOut;
  bin: Uint8Array;
  /** Binary glTF container. */
  glb: Uint8Array;
  stats: GltfExportStats;
}

function toJson(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

class BinWriter {
  readonly views: GltfBufferViewOut[] = [];
  readonly accessors: GltfAccessorOut[] = [];
  private readonly parts: Uint8Array[] = [];
  private size = 0;

  private view(data: Float32Array | Uint16Array | Uint32Array, target: number | undefined): number {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const view: GltfBufferViewOut = { buffer: 0, byteOffset: this.size, byteLength: bytes.byteLength };
    if (target !== undefined) view.target = target;
    this.views.push(view);
    this.parts.push(bytes);
    this.size += bytes.byteLength;
    const pad = (4 - (this.size % 4)) % 4;
    if (pad > 0) {
      this.parts.push(new Uint8Array(pad));
      this.size += pad;
    }
    return this.views.length - 1;
  }

  floats(data: Float32Array, type: "SCALAR" | "VEC3" | "VEC4", target: number | undefined, withBounds: boolean): number {
    const width = type === "SCALAR" ? 1 : type === "VEC3" ? 3 : 4;
    const accessor: GltfAccessorOut = { bufferView: this.view(data, target), componentType: FLOAT, count: data.length / width, type };
    if (withBounds) {
      const min = new Array<number>(width).fill(Infinity);
      const max = new Array<number>(width).fill(-Infinity);
      for (let i = 0; i < data.length; i++) {
        const a = i % width;
        const v = data[i] ?? 0;
        if (v < (min[a] ?? 0)) min[a] = v;
        if (v > (max[a] ?? 0)) max[a] = v;
      }
      accessor.min = min;
      accessor.max = max;
    }
    this.accessors.push(accessor);
    return this.accessors.length - 1;
  }

  indices(data: Uint32Array, vertexCount: number): number {
    const small = vertexCount <= 65535;
    const typed = small ? Uint16Array.from(data) : data;
    this.accessors.push({
      bufferView: this.view(typed, ELEMENT_ARRAY_BUFFER),
      componentType: small ? UNSIGNED_SHORT : UNSIGNED_INT,
      count: data.length,
      type: "SCALAR",
    });
    return this.accessors.length - 1;
  }

  bytes(): Uint8Array {
    const out = new Uint8Array(this.size);
    let offset = 0;
    for (const p of this.parts) {
      out.set(p, offset);
      offset += p.byteLength;
    }
    return out;
  }
}

function round(value: number, digits = 6): number {
  const f = 10 ** digits;
  const r = Math.round(value * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

function gltfMaterial(m: ResolvedMaterial, name: string): GltfMaterialOut {
  const [r, g, b] = hexToLinearRgb(m.color);
  const out: GltfMaterialOut = {
    name,
    pbrMetallicRoughness: {
      baseColorFactor: [round(r), round(g), round(b), round(m.opacity)],
      metallicFactor: round(m.metalness),
      roughnessFactor: round(m.roughness),
    },
  };
  if (m.emissiveIntensity > 0 && m.emissive !== "#000000") {
    const [er, eg, eb] = hexToLinearRgb(m.emissive);
    const k = Math.min(1, m.emissiveIntensity);
    out.emissiveFactor = [round(er * k), round(eg * k), round(eb * k)];
    if (m.emissiveIntensity > 1) out.extensions = { KHR_materials_emissive_strength: { emissiveStrength: round(m.emissiveIntensity) } };
  }
  if (m.transparent) out.alphaMode = "BLEND";
  return out;
}

function khrShape(shape: ImplicitShape): KhrShape {
  switch (shape.type) {
    case "box":
      return { type: "box", box: { size: [shape.size[0], shape.size[1], shape.size[2]] } };
    case "sphere":
      return { type: "sphere", sphere: { radius: shape.radius } };
    case "capsule":
      return { type: "capsule", capsule: { height: shape.height, radiusTop: shape.radiusTop, radiusBottom: shape.radiusBottom } };
    case "cylinder":
      return { type: "cylinder", cylinder: { height: shape.height, radiusTop: shape.radiusTop, radiusBottom: shape.radiusBottom } };
  }
}

/** KHR joint description (joint frame: local X = hinge / slide axis). */
export function khrJoint(joint: JointSpec): KhrPhysicsJoint {
  const lockLinear = { linearAxes: [0, 1, 2], min: 0, max: 0 };
  const lockAngular = { angularAxes: [0, 1, 2], min: 0, max: 0 };
  switch (joint.type) {
    case "fixed":
      return { limits: [lockLinear, lockAngular] };
    case "spherical":
      return { limits: [lockLinear] };
    case "revolute": {
      const limits = [lockLinear, { angularAxes: [1, 2], min: 0, max: 0 }];
      if (joint.limitsDeg !== undefined) limits.push({ angularAxes: [0], min: round(degToRad(joint.limitsDeg[0])), max: round(degToRad(joint.limitsDeg[1])) });
      const out: KhrPhysicsJoint = { limits };
      if (joint.motorVelocity !== undefined) {
        out.drives = [{ type: "angular", mode: "force", axis: 0, velocityTarget: joint.motorVelocity, damping: 1, ...(joint.motorMaxForce === undefined ? {} : { maxForce: joint.motorMaxForce }) }];
      }
      return out;
    }
    case "prismatic": {
      const limits = [{ linearAxes: [1, 2], min: 0, max: 0 }, lockAngular];
      if (joint.limits !== undefined) limits.push({ linearAxes: [0], min: joint.limits[0], max: joint.limits[1] });
      const out: KhrPhysicsJoint = { limits };
      if (joint.motorVelocity !== undefined) {
        out.drives = [{ type: "linear", mode: "force", axis: 0, velocityTarget: joint.motorVelocity, damping: 1, ...(joint.motorMaxForce === undefined ? {} : { maxForce: joint.motorMaxForce }) }];
      }
      return out;
    }
  }
}

function isIdentityQuat(q: Quat): boolean {
  return q[0] === 0 && q[1] === 0 && q[2] === 0 && q[3] === 1;
}

/** Converts a lint / simulation rollout into a world-space clip (every `stride`-th frame). */
export function clipFromFrames(name: string, frames: readonly FrameSnapshot[], stride = 1): AnimationClip {
  const step = Math.max(1, Math.floor(stride));
  const picked = frames.filter((_, i) => i % step === 0 || i === frames.length - 1);
  const ids = picked.length > 0 ? Object.keys(picked[0]?.transforms ?? {}) : [];
  return {
    name,
    times: picked.map((f) => f.timeSec),
    tracks: ids.map((nodeId) => ({
      nodeId,
      translations: picked.map((f) => f.transforms[nodeId]?.position ?? [0, 0, 0]),
      rotations: picked.map((f) => f.transforms[nodeId]?.quaternion ?? [0, 0, 0, 1]),
    })),
  };
}

/** Door open motion: hinge rotation about the world pivot, then the slide, over `openSeconds`. */
function doorClips(model: InteropModel): AnimationClip[] {
  const clips: AnimationClip[] = [];
  for (const entity of model.scene.entities ?? []) {
    if (entity.kind !== "door") continue;
    const host = model.nodes.find((n) => n.id === entity.nodeId && n.geometry !== undefined);
    if (host === undefined) continue;
    let t: Vec3 = host.worldT;
    let r: Quat = host.worldR;
    if (entity.hinge !== undefined) {
      const qh = quatFromAxisAngle(entity.hinge.axis, degToRad(entity.hinge.angleDeg));
      const rel = rotateVec(qh, [t[0] - entity.hinge.pivot[0], t[1] - entity.hinge.pivot[1], t[2] - entity.hinge.pivot[2]]);
      t = [entity.hinge.pivot[0] + rel[0], entity.hinge.pivot[1] + rel[1], entity.hinge.pivot[2] + rel[2]];
      r = quatNormalize(quatMultiply(qh, r));
    }
    if (entity.slide !== undefined) t = [t[0] + entity.slide[0], t[1] + entity.slide[1], t[2] + entity.slide[2]];
    clips.push({
      name: `door:${entity.id}:open`,
      times: [0, entity.openSeconds ?? DEFAULT_DOOR_OPEN_SECONDS],
      tracks: [{ nodeId: host.id, translations: [host.worldT, t], rotations: [host.worldR, r] }],
    });
  }
  return clips;
}

function nodeExtras(n: ModelNode): HsNodeExtras {
  const extras: HsNodeExtras = { role: n.role, id: n.id, kind: n.kind, order: n.order, pose: { t: [...n.worldT], r: [...n.worldR] } };
  if (n.source !== undefined) extras.source = toJson(n.source);
  if (n.prefabChild !== undefined) extras.prefabChild = n.prefabChild;
  if (n.geometry?.body.allowTip !== undefined) extras.allowTip = n.geometry.body.allowTip;
  if (n.light?.castShadow !== undefined) extras.castShadow = n.light.castShadow;
  if (n.camera?.isHero !== undefined) extras.isHero = n.camera.isHero;
  return extras;
}

/** Exports a scene as glTF 2.0 JSON + BIN and as a GLB container. */
export function exportGltf(scene: SceneAST, options: GltfExportOptions = {}): GltfExportResult {
  const model = buildInteropModel(scene, options);
  const bin = new BinWriter();
  const stats: GltfExportStats = {
    nodes: model.nodes.length,
    meshes: 0,
    sharedGeometries: model.meshes.length,
    materials: 0,
    triangles: 0,
    lights: 0,
    cameras: 0,
    colliders: 0,
    rigidBodies: 0,
    joints: 0,
    triggers: 0,
    animations: 0,
  };

  // Geometry: one POSITION / NORMAL / indices accessor set per shared model mesh.
  const geometryAccessors = model.meshes.map((m) => {
    const vertexCount = m.mesh.positions.length / 3;
    return {
      position: bin.floats(m.mesh.positions, "VEC3", ARRAY_BUFFER, true),
      normal: bin.floats(m.mesh.normals, "VEC3", ARRAY_BUFFER, false),
      indices: bin.indices(m.mesh.indices, vertexCount),
      triangles: m.mesh.indices.length / 3,
    };
  });

  const materials: GltfMaterialOut[] = [];
  const materialIndex = new Map<string, number>();
  const meshes: GltfMeshOut[] = [];
  const meshIndex = new Map<string, number>();
  const cameras: GltfCameraOut[] = [];
  const lights: KhrLight[] = [];
  const shapes: KhrShape[] = [];
  const shapeIndex = new Map<string, number>();
  const physicsMaterials: KhrPhysicsMaterial[] = [];
  const physicsMaterialIndex = new Map<string, number>();
  const physicsJoints: KhrPhysicsJoint[] = [];
  let usesEmissiveStrength = false;

  const shapeRef = (shape: ImplicitShape): number => {
    const khr = khrShape(shape);
    const key = JSON.stringify(khr);
    let index = shapeIndex.get(key);
    if (index === undefined) {
      index = shapes.length;
      shapes.push(khr);
      shapeIndex.set(key, index);
    }
    return index;
  };

  const nodes: GltfNodeOut[] = model.nodes.map((n, nodeIndex) => {
    const out: GltfNodeOut = { name: n.id, extras: { [HS_EXTRAS_KEY]: nodeExtras(n) } };
    if (n.localT[0] !== 0 || n.localT[1] !== 0 || n.localT[2] !== 0) out.translation = [n.localT[0], n.localT[1], n.localT[2]];
    const r = quatNormalize(n.localR);
    if (!isIdentityQuat(r)) out.rotation = r;
    if (n.children.length > 0) out.children = [...n.children];
    const physics: KhrNodePhysics = {};

    if (n.geometry !== undefined) {
      const g = n.geometry;
      const matKey = JSON.stringify(g.material);
      let mat = materialIndex.get(matKey);
      if (mat === undefined) {
        mat = materials.length;
        const name = g.material.name === "custom" ? `custom_${mat}` : g.material.name;
        const gm = gltfMaterial(g.material, name);
        if (gm.extensions !== undefined) usesEmissiveStrength = true;
        materials.push(gm);
        materialIndex.set(matKey, mat);
      }
      const key = `${g.mesh}:${mat}`;
      let mesh = meshIndex.get(key);
      const acc = geometryAccessors[g.mesh];
      if (mesh === undefined && acc !== undefined) {
        mesh = meshes.length;
        meshes.push({ name: `${n.id}`, primitives: [{ attributes: { POSITION: acc.position, NORMAL: acc.normal }, indices: acc.indices, material: mat, mode: 4 }] });
        meshIndex.set(key, mesh);
      }
      if (mesh !== undefined) out.mesh = mesh;
      stats.triangles += acc?.triangles ?? 0;

      const collider: KhrNodePhysics["collider"] = {
        geometry: g.collider.shape === "mesh" ? { node: nodeIndex, convexHull: g.collider.convexHull } : { shape: shapeRef(g.collider.shape) },
      };
      if (g.body.friction !== undefined || g.body.restitution !== undefined) {
        const pm: KhrPhysicsMaterial = { staticFriction: g.body.friction ?? 0.5, dynamicFriction: g.body.friction ?? 0.5, restitution: g.body.restitution ?? 0 };
        const pmKey = JSON.stringify(pm);
        let pmi = physicsMaterialIndex.get(pmKey);
        if (pmi === undefined) {
          pmi = physicsMaterials.length;
          physicsMaterials.push(pm);
          physicsMaterialIndex.set(pmKey, pmi);
        }
        collider.physicsMaterial = pmi;
      }
      physics.collider = collider;
      stats.colliders++;
      if (g.body.body === "dynamic") {
        physics.motion = g.body.mass === undefined ? {} : { mass: g.body.mass };
        stats.rigidBodies++;
      } else if (g.body.body === "kinematic") {
        physics.motion = { isKinematic: true, ...(g.body.mass === undefined ? {} : { mass: g.body.mass }) };
        stats.rigidBodies++;
      }
    }

    if (n.camera !== undefined) {
      cameras.push({ name: n.id, type: "perspective", perspective: { yfov: round(degToRad(n.camera.fov ?? 50)), znear: 0.05, zfar: 5000 } });
      out.camera = cameras.length - 1;
      stats.cameras++;
    }
    if (n.light !== undefined) {
      const [r0, g0, b0] = hexToLinearRgb(n.light.color ?? "#ffffff");
      lights.push({ name: n.id, type: "point", color: [round(r0), round(g0), round(b0)], intensity: n.light.intensity });
      out.extensions = { ...out.extensions, KHR_lights_punctual: { light: lights.length - 1 } };
      stats.lights++;
    }
    if (n.trigger !== undefined) {
      physics.trigger = { geometry: { shape: shapeRef(n.trigger) } };
      stats.triggers++;
    }
    if (n.role === "joint" && n.connected !== undefined && n.source !== undefined && "bodyA" in n.source) {
      physicsJoints.push(khrJoint(n.source));
      physics.joint = { connectedNode: n.connected, joint: physicsJoints.length - 1, enableCollision: false };
      stats.joints++;
    }
    if (Object.keys(physics).length > 0) out.extensions = { ...out.extensions, KHR_physics_rigid_bodies: physics };
    return out;
  });

  // Animations: world keyframes converted to each node's parent frame.
  const indexOf = new Map<string, number>();
  model.nodes.forEach((n, i) => {
    if (n.role === "node" || n.role === "instanceChild") indexOf.set(n.id, i);
  });
  const clips = [...(options.doorAnimations === false ? [] : doorClips(model)), ...(options.clips ?? [])];
  const animations: GltfAnimationOut[] = [];
  for (const clip of clips) {
    if (clip.times.length === 0) continue;
    const input = bin.floats(Float32Array.from(clip.times), "SCALAR", undefined, true);
    const anim: GltfAnimationOut = { name: clip.name, channels: [], samplers: [] };
    for (const track of clip.tracks) {
      const node = indexOf.get(track.nodeId);
      const target = node === undefined ? undefined : model.nodes[node];
      if (node === undefined || target === undefined) continue;
      const parent = target.parent >= 0 ? model.nodes[target.parent] : undefined;
      const local = (t: Vec3, r: Quat): { t: Vec3; r: Quat } => (parent === undefined ? { t, r } : relativePose(parent.worldT, parent.worldR, t, r));
      const count = clip.times.length;
      if (track.translations !== undefined && track.translations.length === count) {
        const data = new Float32Array(count * 3);
        track.translations.forEach((t, i) => {
          const l = local(t, track.rotations?.[i] ?? target.worldR).t;
          data.set(l, i * 3);
        });
        anim.samplers.push({ input, output: bin.floats(data, "VEC3", undefined, false), interpolation: "LINEAR" });
        anim.channels.push({ sampler: anim.samplers.length - 1, target: { node, path: "translation" } });
      }
      if (track.rotations !== undefined && track.rotations.length === count) {
        const data = new Float32Array(count * 4);
        track.rotations.forEach((r, i) => {
          data.set(quatNormalize(local(track.translations?.[i] ?? target.worldT, r).r), i * 4);
        });
        anim.samplers.push({ input, output: bin.floats(data, "VEC4", undefined, false), interpolation: "LINEAR" });
        anim.channels.push({ sampler: anim.samplers.length - 1, target: { node, path: "rotation" } });
      }
    }
    if (anim.channels.length > 0) animations.push(anim);
  }
  stats.animations = animations.length;
  stats.meshes = meshes.length;
  stats.materials = materials.length;

  const binBytes = bin.bytes();
  const used: string[] = [];
  if (usesEmissiveStrength) used.push("KHR_materials_emissive_strength");
  if (lights.length > 0) used.push("KHR_lights_punctual");
  const usesPhysics = stats.colliders + stats.triggers + stats.joints > 0;
  if (usesPhysics) used.push("KHR_physics_rigid_bodies");
  if (shapes.length > 0) used.push("KHR_implicit_shapes");

  const rootExtras: HsRootExtras = {
    format: "hyperstage-gltf",
    version: HS_FORMAT_VERSION,
    generator: `HyperStage ${INTEROP_VERSION}`,
    scene: { name: scene.name, gravity: [...scene.gravity], skyColor: scene.skyColor },
  };
  const present = (["joints", "entities"] as const).filter((k) => scene[k] !== undefined);
  if (present.length > 0) rootExtras.present = [...present];
  if (scene.triggers !== undefined) rootExtras.scene.triggers = toJson(scene.triggers);
  if (scene.prefabs !== undefined) rootExtras.scene.prefabs = toJson(scene.prefabs);
  if (scene.player !== undefined) rootExtras.scene.player = toJson(scene.player);

  const gltf: GltfDocumentOut = {
    asset: { version: "2.0", generator: `HyperStage ${INTEROP_VERSION}` },
    scene: 0,
    scenes: [{ name: scene.name, nodes: model.nodes.map((n, i) => (n.parent < 0 ? i : -1)).filter((i) => i >= 0) }],
    nodes,
    extras: { [HS_EXTRAS_KEY]: rootExtras },
  };
  if (used.length > 0) gltf.extensionsUsed = used;
  const extensions: NonNullable<GltfDocumentOut["extensions"]> = {};
  if (lights.length > 0) extensions.KHR_lights_punctual = { lights };
  if (shapes.length > 0) extensions.KHR_implicit_shapes = { shapes };
  if (physicsMaterials.length > 0 || physicsJoints.length > 0) {
    extensions.KHR_physics_rigid_bodies = {
      ...(physicsMaterials.length > 0 ? { physicsMaterials } : {}),
      ...(physicsJoints.length > 0 ? { physicsJoints } : {}),
    };
  }
  if (Object.keys(extensions).length > 0) gltf.extensions = extensions;
  if (meshes.length > 0) gltf.meshes = meshes;
  if (materials.length > 0) gltf.materials = materials;
  if (cameras.length > 0) gltf.cameras = cameras;
  if (animations.length > 0) gltf.animations = animations;
  if (bin.accessors.length > 0) {
    gltf.accessors = bin.accessors;
    gltf.bufferViews = bin.views;
    gltf.buffers = [{ byteLength: binBytes.byteLength }];
  }
  return { gltf, bin: binBytes, glb: writeGlb(gltf, binBytes), stats };
}

/** Packs glTF JSON + BIN into a GLB container. */
export function writeGlb(gltf: GltfDocumentOut, bin: Uint8Array): Uint8Array {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonLength = (jsonBytes.byteLength + 3) & ~3;
  const binLength = (bin.byteLength + 3) & ~3;
  const hasBin = bin.byteLength > 0;
  const total = 12 + 8 + jsonLength + (hasBin ? 8 + binLength : 0);
  const bytes = new Uint8Array(total);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, GLB_MAGIC, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, CHUNK_JSON, true);
  bytes.set(jsonBytes, 20);
  bytes.fill(0x20, 20 + jsonBytes.byteLength, 20 + jsonLength);
  if (hasBin) {
    const start = 20 + jsonLength;
    view.setUint32(start, binLength, true);
    view.setUint32(start + 4, CHUNK_BIN, true);
    bytes.set(bin, start + 8);
  }
  return bytes;
}

/** `.gltf` text with the binary buffer embedded as a base64 data URI. */
export function gltfJsonText(result: GltfExportResult): string {
  const doc: GltfDocumentOut = { ...result.gltf };
  if (doc.buffers !== undefined && result.bin.byteLength > 0) {
    doc.buffers = [{ byteLength: result.bin.byteLength, uri: `data:application/octet-stream;base64,${toBase64(result.bin)}` }];
  }
  return `${JSON.stringify(doc, null, 2)}\n`;
}
