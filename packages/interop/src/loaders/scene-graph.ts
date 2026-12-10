/**
 * Engine-neutral scene graph for web engine loaders (three.js, Babylon.js, PlayCanvas).
 *
 * `readHyperStageScene` turns a HyperStage scene (SceneAST), a HyperStage GLB, or any glTF 2.0 file
 * (.glb bytes, .gltf JSON text with embedded data-URI buffers, or a parsed glTF object) into plain
 * data: a node tree with parent-local TRS, triangle meshes (POSITION / NORMAL / indices), PBR
 * materials, KHR_lights_punctual lights, cameras, and the physics metadata of
 * KHR_physics_rigid_bodies + KHR_implicit_shapes (bodies, colliders, physics materials, triggers,
 * joints) plus the HyperStage gameplay data from `extras.HS_hyperstage`. Each engine module maps this
 * graph onto its own classes, so all three engines see the same scene.
 *
 * Not read: textures, skins, morph targets, sparse accessors and non-triangle primitives (each is
 * reported in `warnings`). Animations are listed by name only.
 */
import type { GameEntitySpec, JointSpec, PlayerSpec, Quat, SceneAST, SceneNode, TriggerSpec, Vec3 } from "@hyperstage/core";
import { exportGltf } from "../gltf-export.js";
import type { GltfExportOptions } from "../gltf-export.js";
import { GltfImportError, parseGltfJsonText, readGlb } from "../gltf-import.js";
import { HS_EXTRAS_KEY } from "../gltf-types.js";
import type { ImplicitShape } from "../model.js";
import { decomposeMatrix, fromBase64, isRecord, numberArray, quatOf, vec3Of } from "../util.js";

export type BodyMotion = "static" | "dynamic" | "kinematic";

/** Collider shape: an analytic KHR_implicit_shapes shape, or the node's own triangle mesh. */
export type LoaderColliderShape = ImplicitShape | { type: "mesh"; convexHull: boolean };

export interface LoaderPhysics {
  /** Motion of the rigid body this collider belongs to (nearest node with `motion`, itself included). */
  body: BodyMotion;
  /** Index of the node carrying `motion` (the body); equals the node itself for HyperStage files. -1 for static colliders. */
  bodyNode: number;
  mass?: number;
  /** KHR physics material dynamic friction (default 0.5 when absent). */
  friction: number;
  staticFriction: number;
  restitution: number;
  shape: LoaderColliderShape;
  /** HyperStage `physics.allowTip` (lets a static-looking stack tip). */
  allowTip?: boolean;
}

export interface LoaderJoint {
  /** HyperStage joint id (`HS_hyperstage.id`) or `joint<n>`. */
  id: string;
  /** Node holding the joint frame (attached to body A). */
  node: number;
  /** The anchor node on body B (`connectedNode`). */
  connectedNode: number;
  enableCollision: boolean;
  limits: { linearAxes?: number[]; angularAxes?: number[]; min?: number; max?: number }[];
  drives: { type: "linear" | "angular"; axis: number; velocityTarget: number; damping: number; maxForce?: number }[];
  /** Authored HyperStage joint, when present. */
  source?: JointSpec;
}

export interface LoaderLight {
  type: "point" | "spot" | "directional";
  /** Linear RGB. */
  color: [number, number, number];
  /** Candela for point/spot, lux for directional (KHR_lights_punctual units). */
  intensity: number;
  range?: number;
  innerConeAngle?: number;
  outerConeAngle?: number;
  castShadow?: boolean;
}

export interface LoaderCamera {
  type: "perspective" | "orthographic";
  /** Vertical field of view in radians (perspective). */
  yfov: number;
  znear: number;
  zfar: number;
  aspectRatio?: number;
  /** Orthographic half extents. */
  xmag?: number;
  ymag?: number;
}

export interface LoaderMaterial {
  name: string;
  /** Linear RGBA base colour. */
  baseColor: [number, number, number, number];
  metallic: number;
  roughness: number;
  /** Linear RGB emissive colour, already multiplied by KHR_materials_emissive_strength. */
  emissive: [number, number, number];
  emissiveStrength: number;
  alphaMode: "OPAQUE" | "MASK" | "BLEND";
  alphaCutoff: number;
  doubleSided: boolean;
}

export interface LoaderPrimitive {
  positions: Float32Array;
  /** Present when the file has NORMAL; engines compute flat normals otherwise. */
  normals?: Float32Array;
  /** Triangle list; absent for non-indexed geometry. */
  indices?: Uint32Array;
  /** Index into `materials`, or -1 for the default material. */
  material: number;
  /** POSITION accessor bounds (local space). */
  min: Vec3;
  max: Vec3;
}

export interface LoaderMesh {
  name: string;
  primitives: LoaderPrimitive[];
}

/** `extras.HS_hyperstage` of a node. */
export interface LoaderHsData {
  role: "node" | "instanceChild" | "entity" | "joint" | "jointAnchor";
  id: string;
  kind: string;
  /** Authored SceneNode / GameEntitySpec / JointSpec. */
  source?: SceneNode | GameEntitySpec | JointSpec;
  prefabChild?: string;
  isHero?: boolean;
  castShadow?: boolean;
}

export interface LoaderNode {
  /** Stable id: the HyperStage id when present, else the glTF name, else `node<i>` (unique). */
  id: string;
  name: string;
  /** Index into `nodes`, -1 for roots. */
  parent: number;
  children: number[];
  translation: Vec3;
  /** Unit quaternion [x, y, z, w]. */
  rotation: Quat;
  scale: Vec3;
  mesh?: number;
  light?: LoaderLight;
  camera?: LoaderCamera;
  physics?: LoaderPhysics;
  /** Gameplay trigger volume (KHR physics `trigger`). */
  trigger?: ImplicitShape;
  /** Present on HyperStage nodes. */
  hs?: LoaderHsData;
}

export interface HyperStageSceneGraph {
  name: string;
  /** World gravity in m/s² (HyperStage scenes carry their own; generic glTF gets -9.81 Y). */
  gravity: Vec3;
  /** sRGB hex background colour. */
  skyColor: string;
  /** True when the source was a HyperStage scene / GLB. */
  hyperstage: boolean;
  nodes: LoaderNode[];
  /** Indices of root nodes in scene order. */
  roots: number[];
  meshes: LoaderMesh[];
  materials: LoaderMaterial[];
  joints: LoaderJoint[];
  animations: string[];
  triggers: TriggerSpec[];
  player?: PlayerSpec;
  warnings: string[];
}

export type SceneGraphInput = SceneAST | Uint8Array | ArrayBuffer | string | Record<string, unknown>;

export interface ReadSceneGraphOptions {
  /** Export options used when the input is a SceneAST. */
  export?: GltfExportOptions;
}

const FLOAT = 5126;
const COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const COMPONENT_BYTES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function num(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function str(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function isSceneAst(value: unknown): value is SceneAST {
  return isRecord(value) && Array.isArray(value.nodes) && typeof value.name === "string" && !("asset" in value);
}

interface Doc {
  root: Record<string, unknown>;
  buffers: (Uint8Array | null)[];
}

function parseDoc(input: Uint8Array | string | Record<string, unknown>): Doc {
  let root: Record<string, unknown>;
  let glbBin: Uint8Array | null = null;
  if (input instanceof Uint8Array) {
    const isGlb = input.byteLength >= 4 && input[0] === 0x67 && input[1] === 0x6c && input[2] === 0x54 && input[3] === 0x46;
    if (isGlb) {
      const { json, bin } = readGlb(input);
      if (!isRecord(json)) throw new GltfImportError("GLB JSON chunk is not an object");
      root = json;
      glbBin = bin;
    } else {
      return parseDoc(new TextDecoder().decode(input));
    }
  } else if (typeof input === "string") {
    const parsed = parseGltfJsonText(input);
    if (!isRecord(parsed)) throw new GltfImportError(".gltf JSON is not an object");
    root = parsed;
  } else {
    root = input;
  }
  const asset = isRecord(root.asset) ? root.asset : undefined;
  if (asset === undefined || typeof asset.version !== "string" || !asset.version.startsWith("2.")) throw new GltfImportError("only glTF 2.x is supported (asset.version)");
  const buffers = records(root.buffers).map((b, i): Uint8Array | null => {
    const uri = b.uri;
    if (typeof uri !== "string") return i === 0 ? glbBin : null;
    const m = /^data:[^,]*;base64,(.*)$/s.exec(uri);
    return m?.[1] === undefined ? null : fromBase64(m[1]);
  });
  return { root, buffers };
}

class AccessorReader {
  constructor(
    private readonly doc: Doc,
    private readonly warnings: string[],
  ) {}

  /** Reads an accessor as a flat number list (normalized integers are not rescaled). */
  read(index: number): { data: Float64Array; count: number; components: number; accessor: Record<string, unknown> } | null {
    const accessor = records(this.doc.root.accessors)[index];
    if (accessor === undefined) return null;
    if (accessor.sparse !== undefined) {
      this.warnings.push(`accessor ${index}: sparse accessors are not supported`);
      return null;
    }
    const components = COMPONENTS[str(accessor.type, "")] ?? 0;
    const componentType = num(accessor.componentType, 0);
    const size = COMPONENT_BYTES[componentType] ?? 0;
    const count = num(accessor.count, 0);
    if (components === 0 || size === 0) return null;
    const data = new Float64Array(count * components);
    if (typeof accessor.bufferView !== "number") return { data, count, components, accessor };
    const view = records(this.doc.root.bufferViews)[accessor.bufferView];
    const buffer = view === undefined ? null : (this.doc.buffers[num(view.buffer, -1)] ?? null);
    if (view === undefined || buffer === null) {
      this.warnings.push(`accessor ${index}: buffer is external or missing (only GLB / data-URI buffers are read)`);
      return null;
    }
    const stride = num(view.byteStride, components * size);
    const base = buffer.byteOffset + num(view.byteOffset, 0) + num(accessor.byteOffset, 0);
    const dv = new DataView(buffer.buffer);
    for (let i = 0; i < count; i++) {
      for (let c = 0; c < components; c++) {
        const at = base + i * stride + c * size;
        let v: number;
        switch (componentType) {
          case 5120:
            v = dv.getInt8(at);
            break;
          case 5121:
            v = dv.getUint8(at);
            break;
          case 5122:
            v = dv.getInt16(at, true);
            break;
          case 5123:
            v = dv.getUint16(at, true);
            break;
          case 5125:
            v = dv.getUint32(at, true);
            break;
          default:
            v = dv.getFloat32(at, true);
        }
        data[i * components + c] = v;
      }
    }
    return { data, count, components, accessor };
  }
}

function shapeOf(raw: Record<string, unknown> | undefined): ImplicitShape | undefined {
  if (raw === undefined) return undefined;
  const type = raw.type;
  const body = typeof type === "string" && isRecord(raw[type]) ? (raw[type] as Record<string, unknown>) : undefined;
  if (body === undefined) return undefined;
  switch (type) {
    case "box": {
      const size = vec3Of(body.size) ?? [1, 1, 1];
      return { type: "box", size };
    }
    case "sphere":
      return { type: "sphere", radius: num(body.radius, 0.5) };
    case "capsule":
      return { type: "capsule", height: num(body.height, 0.5), radiusTop: num(body.radiusTop, 0.25), radiusBottom: num(body.radiusBottom, 0.25) };
    case "cylinder":
      return { type: "cylinder", height: num(body.height, 0.5), radiusTop: num(body.radiusTop, 0.25), radiusBottom: num(body.radiusBottom, 0.25) };
    default:
      return undefined;
  }
}

function hsOf(node: Record<string, unknown>): LoaderHsData | undefined {
  const extras = isRecord(node.extras) ? node.extras : undefined;
  const hs = extras !== undefined && isRecord(extras[HS_EXTRAS_KEY]) ? (extras[HS_EXTRAS_KEY] as Record<string, unknown>) : undefined;
  if (hs === undefined || typeof hs.id !== "string") return undefined;
  const role = hs.role;
  if (role !== "node" && role !== "instanceChild" && role !== "entity" && role !== "joint" && role !== "jointAnchor") return undefined;
  const out: LoaderHsData = { role, id: hs.id, kind: str(hs.kind, "") };
  if (isRecord(hs.source)) out.source = hs.source as unknown as SceneNode | GameEntitySpec | JointSpec;
  if (typeof hs.prefabChild === "string") out.prefabChild = hs.prefabChild;
  if (typeof hs.isHero === "boolean") out.isHero = hs.isHero;
  if (typeof hs.castShadow === "boolean") out.castShadow = hs.castShadow;
  return out;
}

function materialOf(raw: Record<string, unknown>, index: number): LoaderMaterial {
  const pbr = isRecord(raw.pbrMetallicRoughness) ? raw.pbrMetallicRoughness : {};
  const base = numberArray(pbr.baseColorFactor) ?? [1, 1, 1, 1];
  const emissive = numberArray(raw.emissiveFactor) ?? [0, 0, 0];
  const ext = isRecord(raw.extensions) ? raw.extensions : {};
  const strengthExt = isRecord(ext.KHR_materials_emissive_strength) ? ext.KHR_materials_emissive_strength : {};
  const strength = num(strengthExt.emissiveStrength, 1);
  const alphaMode = raw.alphaMode === "BLEND" || raw.alphaMode === "MASK" ? raw.alphaMode : "OPAQUE";
  return {
    name: str(raw.name, `material${index}`),
    baseColor: [base[0] ?? 1, base[1] ?? 1, base[2] ?? 1, base[3] ?? 1],
    metallic: num(pbr.metallicFactor, 1),
    roughness: num(pbr.roughnessFactor, 1),
    emissive: [(emissive[0] ?? 0) * strength, (emissive[1] ?? 0) * strength, (emissive[2] ?? 0) * strength],
    emissiveStrength: strength,
    alphaMode,
    alphaCutoff: num(raw.alphaCutoff, 0.5),
    doubleSided: raw.doubleSided === true,
  };
}

/** Reads a glTF 2.0 document (or exports a SceneAST to one first) into the engine-neutral graph. */
export function readHyperStageScene(input: SceneGraphInput, options: ReadSceneGraphOptions = {}): HyperStageSceneGraph {
  const source = isSceneAst(input) ? exportGltf(input, options.export ?? {}).glb : input instanceof ArrayBuffer ? new Uint8Array(input) : input;
  const doc = parseDoc(source);
  const warnings: string[] = [];
  const reader = new AccessorReader(doc, warnings);
  const root = doc.root;
  const rootExt = isRecord(root.extensions) ? root.extensions : {};
  const lightsExt = isRecord(rootExt.KHR_lights_punctual) ? records(rootExt.KHR_lights_punctual.lights) : [];
  const shapesExt = isRecord(rootExt.KHR_implicit_shapes) ? records(rootExt.KHR_implicit_shapes.shapes) : [];
  const physicsExt = isRecord(rootExt.KHR_physics_rigid_bodies) ? rootExt.KHR_physics_rigid_bodies : {};
  const physicsMaterials = records(physicsExt.physicsMaterials);
  const physicsJoints = records(physicsExt.physicsJoints);
  if (records(root.textures).length > 0) warnings.push("textures are not loaded (material factors only)");
  if (records(root.skins).length > 0) warnings.push("skins are not loaded");

  const materials = records(root.materials).map(materialOf);
  const meshes: LoaderMesh[] = records(root.meshes).map((mesh, mi) => {
    const primitives: LoaderPrimitive[] = [];
    records(mesh.primitives).forEach((prim, pi) => {
      const mode = num(prim.mode, 4);
      if (mode !== 4) {
        warnings.push(`mesh ${mi} primitive ${pi}: mode ${mode} is not a triangle list (skipped)`);
        return;
      }
      if (prim.targets !== undefined) warnings.push(`mesh ${mi} primitive ${pi}: morph targets are ignored`);
      const attributes = isRecord(prim.attributes) ? prim.attributes : {};
      const pos = typeof attributes.POSITION === "number" ? reader.read(attributes.POSITION) : null;
      if (pos === null || pos.components !== 3 || num(pos.accessor.componentType, 0) !== FLOAT) {
        warnings.push(`mesh ${mi} primitive ${pi}: no readable float POSITION (skipped)`);
        return;
      }
      const out: LoaderPrimitive = {
        positions: Float32Array.from(pos.data),
        material: typeof prim.material === "number" ? prim.material : -1,
        min: vec3Of(pos.accessor.min) ?? [0, 0, 0],
        max: vec3Of(pos.accessor.max) ?? [0, 0, 0],
      };
      const nrm = typeof attributes.NORMAL === "number" ? reader.read(attributes.NORMAL) : null;
      if (nrm !== null && nrm.components === 3 && nrm.count === pos.count) out.normals = Float32Array.from(nrm.data);
      const idx = typeof prim.indices === "number" ? reader.read(prim.indices) : null;
      if (idx !== null) out.indices = Uint32Array.from(idx.data);
      primitives.push(out);
    });
    return { name: str(mesh.name, `mesh${mi}`), primitives };
  });

  const gltfNodes = records(root.nodes);
  const parent = new Int32Array(gltfNodes.length).fill(-1);
  gltfNodes.forEach((n, i) => {
    for (const c of Array.isArray(n.children) ? n.children : []) if (typeof c === "number" && c >= 0 && c < gltfNodes.length) parent[c] = i;
  });
  const taken = new Set<string>();
  const unique = (raw: string): string => {
    let id = raw;
    let k = 2;
    while (taken.has(id)) id = `${raw}_${k++}`;
    taken.add(id);
    return id;
  };
  const motionOf = (n: Record<string, unknown>): Record<string, unknown> | undefined => {
    const ext = isRecord(n.extensions) && isRecord(n.extensions.KHR_physics_rigid_bodies) ? n.extensions.KHR_physics_rigid_bodies : undefined;
    return ext !== undefined && isRecord(ext.motion) ? ext.motion : undefined;
  };

  const nodes: LoaderNode[] = gltfNodes.map((n, i) => {
    const hs = hsOf(n);
    const name = str(n.name, "");
    let translation: Vec3 = vec3Of(n.translation) ?? [0, 0, 0];
    let rotation: Quat = quatOf(n.rotation) ?? [0, 0, 0, 1];
    let scale: Vec3 = vec3Of(n.scale) ?? [1, 1, 1];
    const matrix = numberArray(n.matrix);
    if (matrix !== undefined && matrix.length === 16) {
      const trs = decomposeMatrix(matrix);
      translation = trs.t;
      rotation = trs.r;
      scale = trs.s;
    }
    const out: LoaderNode = {
      id: unique(hs?.id ?? (name !== "" ? name : `node${i}`)),
      name: name !== "" ? name : `node${i}`,
      parent: parent[i] ?? -1,
      children: (Array.isArray(n.children) ? n.children : []).filter((c): c is number => typeof c === "number"),
      translation,
      rotation,
      scale,
    };
    if (hs !== undefined) out.hs = hs;
    if (typeof n.mesh === "number" && meshes[n.mesh] !== undefined) out.mesh = n.mesh;
    const ext = isRecord(n.extensions) ? n.extensions : {};
    const lightRef = isRecord(ext.KHR_lights_punctual) ? ext.KHR_lights_punctual.light : undefined;
    const light = typeof lightRef === "number" ? lightsExt[lightRef] : undefined;
    if (light !== undefined) {
      const type = light.type === "spot" || light.type === "directional" ? light.type : "point";
      const color = numberArray(light.color) ?? [1, 1, 1];
      const l: LoaderLight = { type, color: [color[0] ?? 1, color[1] ?? 1, color[2] ?? 1], intensity: num(light.intensity, 1) };
      if (typeof light.range === "number") l.range = light.range;
      if (type === "spot") {
        const spot = isRecord(light.spot) ? light.spot : {};
        l.innerConeAngle = num(spot.innerConeAngle, 0);
        l.outerConeAngle = num(spot.outerConeAngle, Math.PI / 4);
      }
      if (hs?.castShadow !== undefined) l.castShadow = hs.castShadow;
      out.light = l;
    }
    const camera = typeof n.camera === "number" ? records(root.cameras)[n.camera] : undefined;
    if (camera !== undefined) {
      if (camera.type === "orthographic" && isRecord(camera.orthographic)) {
        const o = camera.orthographic;
        out.camera = { type: "orthographic", yfov: 0, znear: num(o.znear, 0.01), zfar: num(o.zfar, 1000), xmag: num(o.xmag, 1), ymag: num(o.ymag, 1) };
      } else {
        const p = isRecord(camera.perspective) ? camera.perspective : {};
        const c: LoaderCamera = { type: "perspective", yfov: num(p.yfov, (50 * Math.PI) / 180), znear: num(p.znear, 0.05), zfar: num(p.zfar, 5000) };
        if (typeof p.aspectRatio === "number") c.aspectRatio = p.aspectRatio;
        out.camera = c;
      }
    }
    const phys = isRecord(ext.KHR_physics_rigid_bodies) ? ext.KHR_physics_rigid_bodies : undefined;
    if (phys !== undefined) {
      const collider = isRecord(phys.collider) ? phys.collider : undefined;
      if (collider !== undefined && isRecord(collider.geometry)) {
        const geometry = collider.geometry;
        let shape: LoaderColliderShape | undefined;
        if (typeof geometry.shape === "number") shape = shapeOf(shapesExt[geometry.shape]);
        else if (typeof geometry.node === "number") shape = { type: "mesh", convexHull: geometry.convexHull === true };
        if (shape === undefined) warnings.push(`node ${out.id}: collider geometry could not be resolved`);
        else {
          let bodyNode = -1;
          for (let k: number = i; k >= 0; k = parent[k] ?? -1) {
            const g = gltfNodes[k];
            if (g !== undefined && motionOf(g) !== undefined) {
              bodyNode = k;
              break;
            }
          }
          const motion = bodyNode >= 0 ? motionOf(gltfNodes[bodyNode] ?? {}) : undefined;
          const pm = typeof collider.physicsMaterial === "number" ? physicsMaterials[collider.physicsMaterial] : undefined;
          const physics: LoaderPhysics = {
            body: motion === undefined ? "static" : motion.isKinematic === true ? "kinematic" : "dynamic",
            bodyNode,
            friction: num(pm?.dynamicFriction, 0.5),
            staticFriction: num(pm?.staticFriction, num(pm?.dynamicFriction, 0.5)),
            restitution: num(pm?.restitution, 0),
            shape,
          };
          if (motion !== undefined && typeof motion.mass === "number") physics.mass = motion.mass;
          const hsSource = hs?.role === "node" && isRecord(hs.source) ? (hs.source as Record<string, unknown>) : undefined;
          const hsPhysics = hsSource !== undefined && isRecord(hsSource.physics) ? hsSource.physics : undefined;
          if (hsPhysics !== undefined && typeof hsPhysics.allowTip === "boolean") physics.allowTip = hsPhysics.allowTip;
          out.physics = physics;
        }
      }
      const trigger = isRecord(phys.trigger) && isRecord(phys.trigger.geometry) ? phys.trigger.geometry : undefined;
      if (trigger !== undefined && typeof trigger.shape === "number") {
        const shape = shapeOf(shapesExt[trigger.shape]);
        if (shape !== undefined) out.trigger = shape;
      }
    }
    return out;
  });

  const joints: LoaderJoint[] = [];
  gltfNodes.forEach((n, i) => {
    const ext = isRecord(n.extensions) && isRecord(n.extensions.KHR_physics_rigid_bodies) ? n.extensions.KHR_physics_rigid_bodies : undefined;
    const j = ext !== undefined && isRecord(ext.joint) ? ext.joint : undefined;
    if (j === undefined || typeof j.connectedNode !== "number") return;
    const def = typeof j.joint === "number" ? physicsJoints[j.joint] : undefined;
    const node = nodes[i];
    const joint: LoaderJoint = {
      id: node?.hs?.role === "joint" ? node.hs.id : `joint${joints.length}`,
      node: i,
      connectedNode: j.connectedNode,
      enableCollision: j.enableCollision === true,
      limits: records(def?.limits).map((l) => {
        const out: LoaderJoint["limits"][number] = {};
        const lin = numberArray(l.linearAxes);
        const ang = numberArray(l.angularAxes);
        if (lin !== undefined) out.linearAxes = lin;
        if (ang !== undefined) out.angularAxes = ang;
        if (typeof l.min === "number") out.min = l.min;
        if (typeof l.max === "number") out.max = l.max;
        return out;
      }),
      drives: records(def?.drives).map((d) => {
        const out: LoaderJoint["drives"][number] = {
          type: d.type === "linear" ? "linear" : "angular",
          axis: num(d.axis, 0),
          velocityTarget: num(d.velocityTarget, 0),
          damping: num(d.damping, 0),
        };
        if (typeof d.maxForce === "number") out.maxForce = d.maxForce;
        return out;
      }),
    };
    if (node?.hs?.role === "joint" && node.hs.source !== undefined) joint.source = node.hs.source as JointSpec;
    joints.push(joint);
  });

  const scenes = records(root.scenes);
  const sceneIndex = typeof root.scene === "number" ? root.scene : 0;
  const sceneDef = scenes[sceneIndex];
  const roots = sceneDef !== undefined ? (numberArray(sceneDef.nodes) ?? []) : nodes.map((n, i) => (n.parent < 0 ? i : -1)).filter((i) => i >= 0);

  const rootExtras = isRecord(root.extras) && isRecord(root.extras[HS_EXTRAS_KEY]) ? (root.extras[HS_EXTRAS_KEY] as Record<string, unknown>) : undefined;
  const meta = rootExtras !== undefined && rootExtras.format === "hyperstage-gltf" && isRecord(rootExtras.scene) ? rootExtras.scene : undefined;
  const graph: HyperStageSceneGraph = {
    name: meta !== undefined ? str(meta.name, "HyperStage scene") : str(sceneDef?.name, "glTF scene"),
    gravity: (meta !== undefined ? vec3Of(meta.gravity) : undefined) ?? [0, -9.81, 0],
    skyColor: meta !== undefined ? str(meta.skyColor, "#08090A") : "#08090A",
    hyperstage: meta !== undefined,
    nodes,
    roots,
    meshes,
    materials,
    joints,
    animations: records(root.animations).map((a, i) => str(a.name, `animation${i}`)),
    triggers: meta !== undefined && Array.isArray(meta.triggers) ? (meta.triggers as unknown as TriggerSpec[]) : [],
    warnings,
  };
  if (meta !== undefined && isRecord(meta.player)) graph.player = meta.player as unknown as PlayerSpec;
  return graph;
}

/** Physics body summary for wiring a physics engine (Rapier, cannon-es, Ammo, Havok). */
export interface PhysicsBodyDescriptor {
  /** Node id. */
  id: string;
  node: number;
  body: BodyMotion;
  mass?: number;
  friction: number;
  restitution: number;
  shape: LoaderColliderShape;
  /** World pose of the collider (scale folded into shape sizes is the caller's job; HyperStage files use scale 1). */
  position: Vec3;
  rotation: Quat;
  scale: Vec3;
}

function qmul(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

function qrot(q: Quat, v: Vec3): Vec3 {
  const [x, y, z, w] = q;
  const ix = w * v[0] + y * v[2] - z * v[1];
  const iy = w * v[1] + z * v[0] - x * v[2];
  const iz = w * v[2] + x * v[1] - y * v[0];
  const iw = -x * v[0] - y * v[1] - z * v[2];
  return [ix * w + iw * -x + iy * -z - iz * -y, iy * w + iw * -y + iz * -x - ix * -z, iz * w + iw * -z + ix * -y - iy * -x];
}

/** World TRS of every node (parents first; scale composed component-wise, exact for unsheared trees). */
export function worldTransforms(graph: HyperStageSceneGraph): { position: Vec3; rotation: Quat; scale: Vec3 }[] {
  const out: ({ position: Vec3; rotation: Quat; scale: Vec3 } | undefined)[] = new Array(graph.nodes.length);
  const visit = (i: number): { position: Vec3; rotation: Quat; scale: Vec3 } => {
    const done = out[i];
    if (done !== undefined) return done;
    const n = graph.nodes[i];
    if (n === undefined) throw new Error(`no node ${i}`);
    let w: { position: Vec3; rotation: Quat; scale: Vec3 };
    if (n.parent < 0) w = { position: n.translation, rotation: n.rotation, scale: n.scale };
    else {
      const p = visit(n.parent);
      const scaled: Vec3 = [n.translation[0] * p.scale[0], n.translation[1] * p.scale[1], n.translation[2] * p.scale[2]];
      const r = qrot(p.rotation, scaled);
      w = {
        position: [p.position[0] + r[0], p.position[1] + r[1], p.position[2] + r[2]],
        rotation: qmul(p.rotation, n.rotation),
        scale: [p.scale[0] * n.scale[0], p.scale[1] * n.scale[1], p.scale[2] * n.scale[2]],
      };
    }
    out[i] = w;
    return w;
  };
  return graph.nodes.map((_, i) => visit(i));
}

/** Every collider as a body descriptor in world space, in node order. */
export function physicsBodies(graph: HyperStageSceneGraph): PhysicsBodyDescriptor[] {
  const world = worldTransforms(graph);
  const out: PhysicsBodyDescriptor[] = [];
  graph.nodes.forEach((n, i) => {
    const w = world[i];
    if (n.physics === undefined || w === undefined) return;
    const d: PhysicsBodyDescriptor = {
      id: n.id,
      node: i,
      body: n.physics.body,
      friction: n.physics.friction,
      restitution: n.physics.restitution,
      shape: n.physics.shape,
      position: w.position,
      rotation: w.rotation,
      scale: w.scale,
    };
    if (n.physics.mass !== undefined) d.mass = n.physics.mass;
    out.push(d);
  });
  return out;
}

/** Metadata each engine attaches to its native object (three `userData.hyperstage`, Babylon `metadata.hyperstage`, PlayCanvas `HyperStagePlayCanvasResult.metadata`). */
export interface HyperStageNodeMetadata {
  id: string;
  role: LoaderHsData["role"] | "gltf";
  kind: string;
  physics?: LoaderPhysics;
  trigger?: ImplicitShape;
  /** Authored entity for gameplay nodes (pickup, checkpoint, hazard, door, enemy...). */
  entity?: GameEntitySpec;
  /** Authored scene node. */
  source?: SceneNode;
  joint?: JointSpec;
}

export function nodeMetadata(node: LoaderNode): HyperStageNodeMetadata {
  const meta: HyperStageNodeMetadata = { id: node.id, role: node.hs?.role ?? "gltf", kind: node.hs?.kind ?? (node.mesh !== undefined ? "mesh" : node.light !== undefined ? "light" : node.camera !== undefined ? "camera" : "group") };
  if (node.physics !== undefined) meta.physics = node.physics;
  if (node.trigger !== undefined) meta.trigger = node.trigger;
  if (node.hs?.source !== undefined) {
    if (node.hs.role === "entity") meta.entity = node.hs.source as GameEntitySpec;
    else if (node.hs.role === "joint") meta.joint = node.hs.source as JointSpec;
    else if (node.hs.role === "node") meta.source = node.hs.source as SceneNode;
  }
  return meta;
}

/** Area-weighted smooth vertex normals for a primitive that has no NORMAL attribute. */
export function computeVertexNormals(positions: Float32Array, indices: Uint32Array | undefined): Float32Array {
  const normals = new Float32Array(positions.length);
  const triCount = indices === undefined ? positions.length / 9 : indices.length / 3;
  for (let t = 0; t < triCount; t++) {
    const a = indices === undefined ? t * 3 : (indices[t * 3] ?? 0);
    const b = indices === undefined ? t * 3 + 1 : (indices[t * 3 + 1] ?? 0);
    const c = indices === undefined ? t * 3 + 2 : (indices[t * 3 + 2] ?? 0);
    const ax = positions[a * 3] ?? 0, ay = positions[a * 3 + 1] ?? 0, az = positions[a * 3 + 2] ?? 0;
    const ex = (positions[b * 3] ?? 0) - ax, ey = (positions[b * 3 + 1] ?? 0) - ay, ez = (positions[b * 3 + 2] ?? 0) - az;
    const fx = (positions[c * 3] ?? 0) - ax, fy = (positions[c * 3 + 1] ?? 0) - ay, fz = (positions[c * 3 + 2] ?? 0) - az;
    const nx = ey * fz - ez * fy, ny = ez * fx - ex * fz, nz = ex * fy - ey * fx;
    for (const v of [a, b, c]) {
      normals[v * 3] = (normals[v * 3] ?? 0) + nx;
      normals[v * 3 + 1] = (normals[v * 3 + 1] ?? 0) + ny;
      normals[v * 3 + 2] = (normals[v * 3 + 2] ?? 0) + nz;
    }
  }
  for (let v = 0; v < normals.length; v += 3) {
    const l = Math.hypot(normals[v] ?? 0, normals[v + 1] ?? 0, normals[v + 2] ?? 0) || 1;
    normals[v] = (normals[v] ?? 0) / l;
    normals[v + 1] = (normals[v + 1] ?? 0) / l;
    normals[v + 2] = (normals[v + 2] ?? 0) / l;
  }
  return normals;
}

/** Linear-light channel to sRGB (for engines whose colour pickers take sRGB). */
export function linearToSrgbChannel(c: number): number {
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}
