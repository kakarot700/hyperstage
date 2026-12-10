/**
 * glTF 2.0 / GLB importer.
 *
 * - HyperStage files (root `extras.HS_hyperstage.format === "hyperstage-gltf"`) are rebuilt from the
 *   authored data in the extras, so export -> import is lossless. Nodes moved or rotated in a DCC tool
 *   (their world pose differs from the exported `pose`) take the new transform; nodes added in the
 *   DCC tool without HyperStage extras are imported like generic glTF.
 * - Generic glTF (any exporter): mesh nodes become `gltf` placeholder nodes (url `<source>#node<i>`,
 *   bounds from the POSITION accessor min/max times the world scale), with the first primitive's PBR
 *   factors as material; KHR_lights_punctual lights become lights; cameras become cameras;
 *   KHR_physics_rigid_bodies motion / colliders / physics materials become physics specs, and
 *   implicit-shape colliders on mesh-less nodes become box / sphere / capsule / cylinder nodes.
 */
import { eulerDegFromQuat, parseScene, quatFromEulerDeg, quatMultiply, rotateVec } from "@hyperstage/core";
import type {
  CameraNode,
  GameEntitySpec,
  GeometryNode,
  JointSpec,
  LightNode,
  MaterialSpec,
  PhysicsSpec,
  PlayerSpec,
  Quat,
  SceneAST,
  SceneNode,
  TriggerSpec,
  Vec3,
} from "@hyperstage/core";
import { HS_EXTRAS_KEY } from "./gltf-types.js";
import {
  IDENTITY_TRS,
  composeTrs,
  decomposeMatrix,
  forwardOf,
  isRecord,
  linearToHex,
  numberArray,
  quatEqual,
  quatInverse,
  quatNormalize,
  quatOf,
  round6,
  roundV3,
  uniqueNodeId,
  vec3Of,
  vecEqual,
} from "./util.js";
import type { Trs } from "./util.js";

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

export interface GltfImportOptions {
  /** Name used for placeholder urls and the scene name of generic files (e.g. the file name). */
  sourceName?: string;
  /** Scene name override. */
  name?: string;
}

export interface GltfImportReport {
  mode: "hyperstage" | "generic";
  /** Scene nodes produced. */
  nodes: number;
  meshes: number;
  lights: number;
  cameras: number;
  bodies: number;
  /** HyperStage ids whose transform was taken from the file because it changed after export. */
  edited: string[];
  /** Nodes without HyperStage extras that were imported generically. */
  added: string[];
  warnings: string[];
}

export interface GltfImportResult {
  scene: SceneAST;
  report: GltfImportReport;
}

export class GltfImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GltfImportError";
  }
}

/** Splits a GLB container into its JSON document and BIN chunk. */
export function readGlb(bytes: Uint8Array): { json: unknown; bin: Uint8Array | null } {
  if (bytes.byteLength < 20) throw new GltfImportError("GLB too short");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== GLB_MAGIC) throw new GltfImportError("not a GLB (bad magic)");
  if (view.getUint32(4, true) !== 2) throw new GltfImportError("unsupported GLB version");
  const total = view.getUint32(8, true);
  if (total > bytes.byteLength) throw new GltfImportError("GLB length mismatch");
  const jsonLength = view.getUint32(12, true);
  if (view.getUint32(16, true) !== CHUNK_JSON) throw new GltfImportError("first GLB chunk must be JSON");
  if (20 + jsonLength > total) throw new GltfImportError("bad JSON chunk length");
  const json: unknown = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)));
  const binStart = 20 + jsonLength;
  if (binStart + 8 > total) return { json, bin: null };
  const binLength = view.getUint32(binStart, true);
  if (view.getUint32(binStart + 4, true) !== CHUNK_BIN) return { json, bin: null };
  return { json, bin: bytes.subarray(binStart + 8, binStart + 8 + binLength) };
}

function isGlb(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4 && new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true) === GLB_MAGIC;
}

interface Doc {
  nodes: Record<string, unknown>[];
  root: Record<string, unknown>;
}

function arrayOfRecords(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map((v) => (isRecord(v) ? v : {})) : [];
}

function localTrs(node: Record<string, unknown>): Trs {
  const matrix = numberArray(node.matrix);
  if (matrix !== undefined && matrix.length === 16) return decomposeMatrix(matrix);
  return {
    t: vec3Of(node.translation) ?? [0, 0, 0],
    r: quatNormalize(quatOf(node.rotation) ?? [0, 0, 0, 1]),
    s: vec3Of(node.scale) ?? [1, 1, 1],
  };
}

/** World TRS of every node reachable from the default scene, plus each node's parent. */
function worldTransforms(doc: Doc): { world: Map<number, Trs>; parent: Map<number, number>; roots: number[] } {
  const scenes = arrayOfRecords(doc.root.scenes);
  const sceneIndex = typeof doc.root.scene === "number" ? doc.root.scene : 0;
  const scene = scenes[sceneIndex];
  let roots = numberArray(scene?.nodes) ?? [];
  if (scene === undefined) {
    const childSet = new Set<number>();
    for (const n of doc.nodes) for (const c of numberArray(n.children) ?? []) childSet.add(c);
    roots = doc.nodes.map((_, i) => i).filter((i) => !childSet.has(i));
  }
  const world = new Map<number, Trs>();
  const parent = new Map<number, number>();
  const visit = (index: number, parentTrs: Trs, parentIndex: number): void => {
    const node = doc.nodes[index];
    if (node === undefined || world.has(index)) return;
    const trs = composeTrs(parentTrs, localTrs(node));
    world.set(index, trs);
    if (parentIndex >= 0) parent.set(index, parentIndex);
    for (const c of numberArray(node.children) ?? []) visit(c, trs, index);
  };
  for (const r of roots) visit(r, IDENTITY_TRS, -1);
  return { world, parent, roots };
}

function hsExtras(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  const extras = value.extras;
  if (!isRecord(extras)) return undefined;
  const hs = extras[HS_EXTRAS_KEY];
  return isRecord(hs) ? hs : undefined;
}

function cloneJson<T>(value: unknown): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isGeometryKind(kind: string): boolean {
  return ["box", "sphere", "cylinder", "ramp", "capsule", "torus", "gltf", "csg", "terrain"].includes(kind);
}

/** Applies a changed world pose to an authored scene node. */
function applyPose(node: SceneNode, before: { t: Vec3; r: Quat }, after: Trs): SceneNode {
  const moved = !vecEqual(before.t, after.t, 1e-6);
  const turned = !quatEqual(before.r, after.r, 1e-9);
  switch (node.kind) {
    case "camera": {
      const dist = Math.hypot(node.target[0] - node.position[0], node.target[1] - node.position[1], node.target[2] - node.position[2]) || 10;
      const f = forwardOf(after.r);
      const position = roundV3(after.t);
      return { ...node, position, target: roundV3([position[0] + f[0] * dist, position[1] + f[1] * dist, position[2] + f[2] * dist]) };
    }
    case "light":
    case "spawn":
    case "goal":
      return moved ? { ...node, position: roundV3(after.t) } : node;
    case "instance": {
      const out = { ...node };
      if (moved || node.snapTo !== undefined) {
        out.position = roundV3(after.t);
        delete out.snapTo;
      }
      if (turned) out.rotationDeg = roundV3(eulerDegFromQuat(after.r));
      return out;
    }
    default: {
      const out: GeometryNode = { ...node };
      if (moved) {
        out.position = roundV3(after.t);
        delete out.snapTo;
      }
      if (turned && out.kind !== "terrain") {
        const authored = out.kind === "ramp" ? quatMultiply(after.r, quatInverse(quatFromEulerDeg([0, 0, out.angleDeg]))) : after.r;
        out.rotationDeg = roundV3(eulerDegFromQuat(quatNormalize(authored)));
        if (out.snapTo !== undefined && !moved) {
          out.position = roundV3(after.t);
          delete out.snapTo;
        }
      }
      return out;
    }
  }
}

function poseOf(hs: Record<string, unknown>): { t: Vec3; r: Quat } | undefined {
  const pose = hs.pose;
  if (!isRecord(pose)) return undefined;
  const t = vec3Of(pose.t);
  const r = quatOf(pose.r);
  return t !== undefined && r !== undefined ? { t, r } : undefined;
}

/** Generic conversion state shared by the two import modes. */
class GenericBuilder {
  readonly nodes: SceneNode[] = [];
  readonly warnings: string[] = [];
  meshes = 0;
  lights = 0;
  cameras = 0;
  bodies = 0;

  constructor(
    private readonly doc: Doc,
    private readonly world: Map<number, Trs>,
    private readonly taken: Set<string>,
    private readonly sourceName: string,
  ) {}

  private material(meshIndex: number): MaterialSpec | undefined {
    const mesh = arrayOfRecords(this.doc.root.meshes)[meshIndex];
    const prim = arrayOfRecords(mesh?.primitives)[0];
    const matIndex = typeof prim?.material === "number" ? prim.material : -1;
    const mat = arrayOfRecords(this.doc.root.materials)[matIndex];
    if (mat === undefined) return undefined;
    const pbr = isRecord(mat.pbrMetallicRoughness) ? mat.pbrMetallicRoughness : {};
    const base = numberArray(pbr.baseColorFactor) ?? [1, 1, 1, 1];
    const spec: MaterialSpec = {
      color: linearToHex(base),
      metalness: round6(Math.min(1, Math.max(0, typeof pbr.metallicFactor === "number" ? pbr.metallicFactor : 1))),
      roughness: round6(Math.min(1, Math.max(0, typeof pbr.roughnessFactor === "number" ? pbr.roughnessFactor : 1))),
    };
    const alpha = base[3] ?? 1;
    if (alpha < 1 && mat.alphaMode === "BLEND") spec.opacity = round6(Math.max(0, alpha));
    const emissive = numberArray(mat.emissiveFactor);
    if (emissive !== undefined && emissive.some((v) => v > 0)) {
      spec.emissive = linearToHex(emissive);
      const ext = isRecord(mat.extensions) ? mat.extensions.KHR_materials_emissive_strength : undefined;
      const strength = isRecord(ext) && typeof ext.emissiveStrength === "number" ? ext.emissiveStrength : 1;
      spec.emissiveIntensity = round6(Math.min(100, strength));
    }
    if (isRecord(pbr.baseColorTexture)) this.warn("textures are not imported; base colour factors only");
    return spec;
  }

  private warn(message: string): void {
    if (!this.warnings.includes(message)) this.warnings.push(message);
  }

  private meshLocalBounds(meshIndex: number): { min: Vec3; max: Vec3 } | undefined {
    const mesh = arrayOfRecords(this.doc.root.meshes)[meshIndex];
    const accessors = arrayOfRecords(this.doc.root.accessors);
    const min: Vec3 = [Infinity, Infinity, Infinity];
    const max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const prim of arrayOfRecords(mesh?.primitives)) {
      if (isRecord(prim.targets) || Array.isArray(prim.targets)) this.warn("morph targets are not imported");
      const attrs = isRecord(prim.attributes) ? prim.attributes : {};
      const acc = typeof attrs.POSITION === "number" ? accessors[attrs.POSITION] : undefined;
      const lo = vec3Of(acc?.min);
      const hi = vec3Of(acc?.max);
      if (lo === undefined || hi === undefined) continue;
      for (let a = 0; a < 3; a++) {
        min[a] = Math.min(min[a] ?? 0, lo[a] ?? 0);
        max[a] = Math.max(max[a] ?? 0, hi[a] ?? 0);
      }
    }
    return Number.isFinite(min[0]) ? { min, max } : undefined;
  }

  private physics(node: Record<string, unknown>): { spec?: PhysicsSpec; shape?: Record<string, unknown> } {
    const ext = isRecord(node.extensions) ? node.extensions.KHR_physics_rigid_bodies : undefined;
    if (!isRecord(ext)) return {};
    const rootExt = isRecord(this.doc.root.extensions) ? this.doc.root.extensions : {};
    const rb = isRecord(rootExt.KHR_physics_rigid_bodies) ? rootExt.KHR_physics_rigid_bodies : {};
    const shapes = arrayOfRecords(isRecord(rootExt.KHR_implicit_shapes) ? rootExt.KHR_implicit_shapes.shapes : undefined);
    const motion = isRecord(ext.motion) ? ext.motion : undefined;
    const collider = isRecord(ext.collider) ? ext.collider : undefined;
    if (motion === undefined && collider === undefined) return {};
    const spec: PhysicsSpec = { body: motion === undefined ? "static" : motion.isKinematic === true ? "kinematic" : "dynamic" };
    if (motion !== undefined && typeof motion.mass === "number" && motion.mass > 0) spec.mass = motion.mass;
    const pmIndex = typeof collider?.physicsMaterial === "number" ? collider.physicsMaterial : -1;
    const pm = arrayOfRecords(rb.physicsMaterials)[pmIndex];
    if (pm !== undefined) {
      const friction = typeof pm.dynamicFriction === "number" ? pm.dynamicFriction : typeof pm.staticFriction === "number" ? pm.staticFriction : undefined;
      if (friction !== undefined) spec.friction = Math.min(10, Math.max(0, friction));
      if (typeof pm.restitution === "number") spec.restitution = Math.min(2, Math.max(0, pm.restitution));
    }
    if (motion !== undefined) this.bodies++;
    const geometry = isRecord(collider?.geometry) ? collider.geometry : undefined;
    const shape = typeof geometry?.shape === "number" ? shapes[geometry.shape] : undefined;
    return { spec, ...(shape === undefined ? {} : { shape }) };
  }

  /** Converts node `index` (and, when it is not a HyperStage node, nothing below it). */
  convert(index: number): string[] {
    const node = this.doc.nodes[index];
    const trs = this.world.get(index);
    if (node === undefined || trs === undefined) return [];
    const created: string[] = [];
    const name = typeof node.name === "string" ? node.name : "";
    const extensions = isRecord(node.extensions) ? node.extensions : {};
    const physics = this.physics(node);
    if (isRecord(node.skin) || typeof node.skin === "number") this.warn("skins are not imported (meshes keep their bind pose bounds)");

    if (typeof node.mesh === "number") {
      const bounds = this.meshLocalBounds(node.mesh);
      if (bounds !== undefined) {
        const size: Vec3 = [bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2]];
        const centerLocal: Vec3 = [(bounds.max[0] + bounds.min[0]) / 2, (bounds.max[1] + bounds.min[1]) / 2, (bounds.max[2] + bounds.min[2]) / 2];
        const scaled: Vec3 = [centerLocal[0] * trs.s[0], centerLocal[1] * trs.s[1], centerLocal[2] * trs.s[2]];
        const offset = rotateVec(trs.r, scaled);
        const id = uniqueNodeId(name !== "" ? name : `mesh_${index}`, this.taken, `mesh_${index}`);
        const scale = roundV3([Math.abs(trs.s[0]), Math.abs(trs.s[1]), Math.abs(trs.s[2])]);
        const out: GeometryNode = {
          kind: "gltf",
          id,
          url: `${this.sourceName}#node${index}`,
          fallbackSize: roundV3([Math.max(1e-4, size[0]), Math.max(1e-4, size[1]), Math.max(1e-4, size[2])]),
          position: roundV3([trs.t[0] + offset[0], trs.t[1] + offset[1], trs.t[2] + offset[2]]),
        };
        if (!vecEqual(scale, [1, 1, 1], 1e-6) && scale.every((s) => s > 0)) out.scale = scale;
        if (!quatEqual(trs.r, [0, 0, 0, 1], 1e-12)) out.rotationDeg = roundV3(eulerDegFromQuat(trs.r));
        const material = this.material(node.mesh);
        if (material !== undefined) out.material = material;
        if (physics.spec !== undefined) out.physics = physics.spec;
        this.nodes.push(out);
        created.push(id);
        this.meshes++;
      }
    } else if (physics.shape !== undefined) {
      const geometry = this.shapeNode(physics.shape, name !== "" ? name : `collider_${index}`, trs);
      if (geometry !== undefined) {
        if (physics.spec !== undefined) geometry.physics = physics.spec;
        this.nodes.push(geometry);
        created.push(geometry.id);
      }
    }

    if (typeof node.camera === "number") {
      const camera = arrayOfRecords(this.doc.root.cameras)[node.camera];
      const persp = isRecord(camera?.perspective) ? camera.perspective : undefined;
      const fov = typeof persp?.yfov === "number" ? (persp.yfov * 180) / Math.PI : 50;
      const id = uniqueNodeId(name !== "" ? `${name}_camera` : `camera_${index}`, this.taken, `camera_${index}`);
      const f = forwardOf(trs.r);
      const position = roundV3(trs.t);
      const out: CameraNode = {
        kind: "camera",
        id,
        position,
        target: roundV3([position[0] + f[0] * 10, position[1] + f[1] * 10, position[2] + f[2] * 10]),
        fov: round6(Math.min(170, Math.max(5, fov))),
      };
      if (camera?.type === "orthographic") this.warn("orthographic cameras are imported as perspective cameras");
      if (this.cameras === 0) out.isHero = true;
      this.nodes.push(out);
      created.push(id);
      this.cameras++;
    }

    const lightRef = isRecord(extensions.KHR_lights_punctual) ? extensions.KHR_lights_punctual.light : undefined;
    if (typeof lightRef === "number") {
      const rootExt = isRecord(this.doc.root.extensions) ? this.doc.root.extensions : {};
      const lights = arrayOfRecords(isRecord(rootExt.KHR_lights_punctual) ? rootExt.KHR_lights_punctual.lights : undefined);
      const light = lights[lightRef];
      if (light !== undefined) {
        const id = uniqueNodeId(name !== "" ? `${name}_light` : `light_${index}`, this.taken, `light_${index}`);
        const out: LightNode = {
          kind: "light",
          id,
          position: roundV3(trs.t),
          intensity: typeof light.intensity === "number" && light.intensity >= 0 ? light.intensity : 1,
        };
        const color = numberArray(light.color);
        if (color !== undefined && color.length === 3) out.color = linearToHex(color);
        if (light.type !== "point") this.warn(`${String(light.type)} lights are imported as point lights at the node position`);
        this.nodes.push(out);
        created.push(id);
        this.lights++;
      }
    }
    return created;
  }

  private shapeNode(shape: Record<string, unknown>, name: string, trs: Trs): GeometryNode | undefined {
    const id = uniqueNodeId(name, this.taken, "collider");
    const base = { id, position: roundV3(trs.t), ...(quatEqual(trs.r, [0, 0, 0, 1], 1e-12) ? {} : { rotationDeg: roundV3(eulerDegFromQuat(trs.r)) }) };
    const s = Math.max(Math.abs(trs.s[0]), Math.abs(trs.s[1]), Math.abs(trs.s[2]));
    const params = isRecord(shape[String(shape.type)]) ? (shape[String(shape.type)] as Record<string, unknown>) : {};
    const num = (key: string, fallback: number): number => (typeof params[key] === "number" ? (params[key] as number) : fallback);
    switch (shape.type) {
      case "box": {
        const size = vec3Of(params.size) ?? [1, 1, 1];
        return { kind: "box", ...base, size: roundV3([Math.abs(size[0] * trs.s[0]), Math.abs(size[1] * trs.s[1]), Math.abs(size[2] * trs.s[2])]) };
      }
      case "sphere":
        return { kind: "sphere", ...base, radius: round6(num("radius", 0.5) * s) };
      case "capsule": {
        const r = Math.max(num("radiusTop", 0.25), num("radiusBottom", 0.25)) * s;
        return { kind: "capsule", ...base, radius: round6(r), height: round6(num("height", 0.5) * s + 2 * r) };
      }
      case "cylinder":
        return { kind: "cylinder", ...base, radiusTop: round6(num("radiusTop", 0.25) * s), radiusBottom: round6(num("radiusBottom", 0.25) * s), height: round6(num("height", 0.5) * s) };
      default:
        this.warn(`implicit shape type ${String(shape.type)} is not imported`);
        return undefined;
    }
  }
}

/** Parses .gltf JSON text; malformed input is a GltfImportError, like every other unreadable file. */
export function parseGltfJsonText(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new GltfImportError(`not a GLB and not valid .gltf JSON (${error instanceof Error ? error.message : String(error)})`);
  }
}

function parseDocument(input: Uint8Array | string | Record<string, unknown>): Doc {
  let root: unknown;
  if (input instanceof Uint8Array) {
    root = isGlb(input) ? readGlb(input).json : parseGltfJsonText(new TextDecoder().decode(input));
  } else if (typeof input === "string") {
    root = parseGltfJsonText(input);
  } else {
    root = input;
  }
  if (!isRecord(root)) throw new GltfImportError("glTF JSON must be an object");
  const asset = isRecord(root.asset) ? root.asset : undefined;
  if (asset === undefined || typeof asset.version !== "string" || !asset.version.startsWith("2.")) throw new GltfImportError("only glTF 2.x is supported (asset.version)");
  return { root, nodes: arrayOfRecords(root.nodes) };
}

/** Imports a .glb / .gltf (bytes, JSON text or parsed JSON) into a validated HyperStage scene. */
export function importGltf(input: Uint8Array | string | Record<string, unknown>, options: GltfImportOptions = {}): GltfImportResult {
  const doc = parseDocument(input);
  const { world } = worldTransforms(doc);
  const rootHs = hsExtras(doc.root);
  const sourceName = options.sourceName ?? "model.glb";
  const taken = new Set<string>();
  const warnings: string[] = [];

  if (rootHs === undefined || rootHs.format !== "hyperstage-gltf" || !isRecord(rootHs.scene)) {
    const builder = new GenericBuilder(doc, world, taken, sourceName);
    for (const index of [...world.keys()].sort((a, b) => a - b)) builder.convert(index);
    if (Array.isArray(doc.root.animations) && doc.root.animations.length > 0) builder.warnings.push("animations are not imported");
    const scenes = arrayOfRecords(doc.root.scenes);
    const sceneName = options.name ?? (typeof scenes[0]?.name === "string" && scenes[0].name !== "" ? scenes[0].name : sourceName.replace(/\.(glb|gltf)$/i, ""));
    const scene = parseScene({ name: sceneName.slice(0, 200) || "Imported glTF", gravity: [0, -9.81, 0], skyColor: "#08090A", nodes: builder.nodes });
    return {
      scene,
      report: {
        mode: "generic",
        nodes: scene.nodes.length,
        meshes: builder.meshes,
        lights: builder.lights,
        cameras: builder.cameras,
        bodies: builder.bodies,
        edited: [],
        added: scene.nodes.map((n) => n.id),
        warnings: builder.warnings,
      },
    };
  }

  const meta = rootHs.scene;
  const sceneNodes: { order: number; node: SceneNode }[] = [];
  const entities: { order: number; entity: GameEntitySpec }[] = [];
  const joints: { order: number; joint: JointSpec }[] = [];
  const edited: string[] = [];
  const foreign: number[] = [];
  const { parent } = worldTransforms(doc);

  doc.nodes.forEach((node, index) => {
    const hs = hsExtras(node);
    const trs = world.get(index);
    if (hs === undefined) {
      // A node added in a DCC tool: import it when its parent is not a HyperStage node (or it is a root).
      const p = parent.get(index);
      if (trs !== undefined && (p === undefined || hsExtras(doc.nodes[p]) === undefined || hsExtras(doc.nodes[p])?.role === "node")) foreign.push(index);
      return;
    }
    const order = typeof hs.order === "number" ? hs.order : index;
    const pose = poseOf(hs);
    const changed = trs !== undefined && pose !== undefined && (!vecEqual(pose.t, trs.t, 1e-6) || !quatEqual(pose.r, trs.r, 1e-9));
    switch (hs.role) {
      case "node": {
        if (!isRecord(hs.source)) return;
        let source = cloneJson<SceneNode>(hs.source);
        if (changed && trs !== undefined && pose !== undefined) {
          source = applyPose(source, pose, trs);
          edited.push(source.id);
        }
        sceneNodes.push({ order, node: source });
        return;
      }
      case "entity": {
        if (!isRecord(hs.source)) return;
        const entity = cloneJson<GameEntitySpec>(hs.source);
        if (changed && trs !== undefined && entity.kind !== "door" && pose !== undefined && !vecEqual(pose.t, trs.t, 1e-6)) {
          entity.position = roundV3(trs.t);
          edited.push(entity.id);
        }
        entities.push({ order, entity });
        return;
      }
      case "joint":
        if (isRecord(hs.source)) joints.push({ order, joint: cloneJson<JointSpec>(hs.source) });
        return;
      case "instanceChild":
        if (changed) warnings.push(`prefab child "${String(hs.id)}" was edited in the file; edit the prefab or the instance instead (change ignored)`);
        return;
      default:
        return;
    }
  });

  for (const { node } of sceneNodes) {
    taken.add(node.id);
    if (node.kind === "instance") for (const c of (isRecord(meta.prefabs) ? arrayOfRecords(meta.prefabs[node.prefab]) : [])) taken.add(`${node.id}.${String(c.id)}`);
  }
  for (const { entity } of entities) taken.add(entity.id);
  for (const { joint } of joints) taken.add(joint.id);
  const builder = new GenericBuilder(doc, world, taken, sourceName);
  const added: string[] = [];
  for (const index of foreign) added.push(...builder.convert(index));

  sceneNodes.sort((a, b) => a.order - b.order);
  entities.sort((a, b) => a.order - b.order);
  joints.sort((a, b) => a.order - b.order);
  const present = Array.isArray(rootHs.present) ? rootHs.present.filter((p): p is string => typeof p === "string") : [];

  const raw: SceneAST = {
    name: options.name ?? (typeof meta.name === "string" ? meta.name : "Imported scene"),
    gravity: vec3Of(meta.gravity) ?? [0, -9.81, 0],
    skyColor: typeof meta.skyColor === "string" ? meta.skyColor : "#08090A",
    nodes: [...sceneNodes.map((n) => n.node), ...builder.nodes],
  };
  if (joints.length > 0 || present.includes("joints")) raw.joints = joints.map((j) => j.joint);
  if (meta.triggers !== undefined) raw.triggers = cloneJson<TriggerSpec[]>(meta.triggers);
  if (meta.prefabs !== undefined) raw.prefabs = cloneJson<Record<string, SceneNode[]>>(meta.prefabs);
  if (meta.player !== undefined) raw.player = cloneJson<PlayerSpec>(meta.player);
  if (entities.length > 0 || present.includes("entities")) raw.entities = entities.map((e) => e.entity);
  const scene = parseScene(raw);
  const geometryCount = scene.nodes.filter((n) => isGeometryKind(n.kind)).length;
  return {
    scene,
    report: {
      mode: "hyperstage",
      nodes: scene.nodes.length,
      meshes: geometryCount,
      lights: scene.nodes.filter((n) => n.kind === "light").length,
      cameras: scene.nodes.filter((n) => n.kind === "camera").length,
      bodies: scene.nodes.filter((n) => isGeometryKind(n.kind) && "physics" in n && n.physics !== undefined && n.physics.body !== "static").length,
      edited,
      added,
      warnings: [...warnings, ...builder.warnings],
    },
  };
}
