/**
 * Format-neutral interchange model of a HyperStage scene: one flat list of nodes with a parent index,
 * world + parent-local poses, deduplicated local meshes, resolved materials, physics colliders /
 * bodies / triggers and joint frames. The glTF, USD and OBJ writers all read this model, so every
 * format places things identically.
 */
import { buildSceneMeshes, quatFromEulerDeg, quatMultiply, rawMeshKey, resolveScene, rotateVec } from "@hyperstage/core";
import type {
  BodyKind,
  CameraNode,
  GameEntitySpec,
  GeometryNode,
  JointSpec,
  LightNode,
  Quat,
  ResolvedMaterial,
  ResolvedScene,
  SceneAST,
  SceneNode,
  TriangleMesh,
  Vec3,
} from "@hyperstage/core";
import { lookRotation, quatFromTo, quatNormalize, relativePose } from "./util.js";

export type ModelRole = "node" | "instanceChild" | "entity" | "joint" | "jointAnchor";

/** Analytic collision / trigger shape (KHR_implicit_shapes vocabulary; capsule height excludes the caps). */
export type ImplicitShape =
  | { type: "box"; size: Vec3 }
  | { type: "sphere"; radius: number }
  | { type: "capsule"; height: number; radiusTop: number; radiusBottom: number }
  | { type: "cylinder"; height: number; radiusTop: number; radiusBottom: number };

export interface ModelCollider {
  /** Analytic shape, or `mesh` to collide against the node's own render mesh. */
  shape: ImplicitShape | "mesh";
  /** Mesh colliders on moving bodies are convex hulls. */
  convexHull: boolean;
}

export interface ModelBody {
  body: BodyKind;
  mass?: number;
  friction?: number;
  restitution?: number;
  allowTip?: boolean;
}

export interface ModelGeometry {
  node: GeometryNode;
  mesh: number;
  material: ResolvedMaterial;
  collider: ModelCollider;
  body: ModelBody;
}

export interface ModelNode {
  /** HyperStage id (expanded ids for instance children, `<jointId>:anchorB` for joint anchors). */
  id: string;
  role: ModelRole;
  /** SceneNode kind, entity kind, or `joint`. */
  kind: string;
  /** Index into `nodes` of the parent, or -1 for a root. */
  parent: number;
  children: number[];
  worldT: Vec3;
  worldR: Quat;
  localT: Vec3;
  localR: Quat;
  /** Declaration index within its role (nodes / entities / joints). */
  order: number;
  geometry?: ModelGeometry;
  camera?: CameraNode;
  light?: LightNode;
  /** Authored data for lossless round-trips (SceneNode for `node`, entity for `entity`, joint for `joint`). */
  source?: SceneNode | GameEntitySpec | JointSpec;
  /** Volume that fires gameplay logic (goal, checkpoint, pickup, hazard). */
  trigger?: ImplicitShape;
  /** For `joint` nodes: model index of the connected anchor on bodyB. */
  connected?: number;
  /** For `instanceChild` nodes: the prefab child id. */
  prefabChild?: string;
}

export interface ModelMesh {
  key: string;
  mesh: TriangleMesh;
}

export interface InteropModel {
  scene: SceneAST;
  resolved: ResolvedScene;
  nodes: ModelNode[];
  meshes: ModelMesh[];
}

export interface ModelOptions {
  /** Radial tessellation for round shapes (8..128, default 32). */
  segments?: number;
}

const ZERO: Vec3 = [0, 0, 0];
const IDENTITY: Quat = [0, 0, 0, 1];

function colliderOf(node: GeometryNode): ModelCollider {
  const moving = (node.physics?.body ?? "static") !== "static";
  switch (node.kind) {
    case "box":
    case "ramp":
      return { shape: { type: "box", size: [node.size[0], node.size[1], node.size[2]] }, convexHull: false };
    case "sphere":
      return { shape: { type: "sphere", radius: node.radius }, convexHull: false };
    case "cylinder":
      return { shape: { type: "cylinder", height: node.height, radiusTop: node.radiusTop, radiusBottom: node.radiusBottom }, convexHull: false };
    case "capsule":
      return { shape: { type: "capsule", height: Math.max(0, node.height - 2 * node.radius), radiusTop: node.radius, radiusBottom: node.radius }, convexHull: false };
    case "gltf": {
      const s = node.scale ?? [1, 1, 1];
      return { shape: { type: "box", size: [node.fallbackSize[0] * s[0], node.fallbackSize[1] * s[1], node.fallbackSize[2] * s[2]] }, convexHull: false };
    }
    case "torus":
    case "csg":
    case "terrain":
      return { shape: "mesh", convexHull: moving };
  }
}

function bodyOf(node: GeometryNode): ModelBody {
  const p = node.physics;
  const body: ModelBody = { body: p?.body ?? "static" };
  if (p?.mass !== undefined) body.mass = p.mass;
  if (p?.friction !== undefined) body.friction = p.friction;
  if (p?.restitution !== undefined) body.restitution = p.restitution;
  if (p?.allowTip !== undefined) body.allowTip = p.allowTip;
  return body;
}

function sameArray(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Builds the interchange model (prefabs expanded under their instance node, entities and joints as nodes). */
export function buildInteropModel(scene: SceneAST, options: ModelOptions = {}): InteropModel {
  const resolved = resolveScene(scene);
  const meshes: ModelMesh[] = [];
  const meshIndex = new Map<string, number[]>();
  const sceneMeshes = new Map<string, { mesh: number; material: ResolvedMaterial }>();
  for (const m of buildSceneMeshes(resolved, options.segments === undefined ? {} : { segments: options.segments })) {
    const key = `${rawMeshKey(m.local.positions, m.local.indices)}:${rawMeshKey(m.local.normals, [])}`;
    const candidates = meshIndex.get(key) ?? [];
    let found = -1;
    for (const c of candidates) {
      const other = meshes[c]?.mesh;
      if (other !== undefined && sameArray(other.positions, m.local.positions) && sameArray(other.normals, m.local.normals) && sameArray(other.indices, m.local.indices)) {
        found = c;
        break;
      }
    }
    if (found < 0) {
      found = meshes.length;
      meshes.push({ key, mesh: m.local });
      candidates.push(found);
      meshIndex.set(key, candidates);
    }
    sceneMeshes.set(m.id, { mesh: found, material: m.material });
  }

  const flatById = new Map<string, SceneNode>();
  for (const n of resolved.scene.nodes) flatById.set(n.id, n);

  const nodes: ModelNode[] = [];
  const indexById = new Map<string, number>();

  const add = (partial: Omit<ModelNode, "children" | "localT" | "localR">): number => {
    const parent = partial.parent >= 0 ? nodes[partial.parent] : undefined;
    const local = parent === undefined ? { t: partial.worldT, r: partial.worldR } : relativePose(parent.worldT, parent.worldR, partial.worldT, partial.worldR);
    const index = nodes.length;
    nodes.push({ ...partial, children: [], localT: local.t, localR: local.r });
    if (parent !== undefined) parent.children.push(index);
    return index;
  };

  /** Model node for a flat (expanded) scene node. */
  const addFlat = (flat: SceneNode, role: ModelRole, parent: number, order: number, source: SceneNode | undefined, prefabChild?: string): number => {
    const extra: Partial<ModelNode> = {};
    let worldT: Vec3 = ZERO;
    let worldR: Quat = IDENTITY;
    switch (flat.kind) {
      case "camera":
        worldT = flat.position;
        worldR = lookRotation(flat.position, flat.target);
        extra.camera = flat;
        break;
      case "light":
        worldT = flat.position;
        extra.light = flat;
        break;
      case "spawn":
        worldT = flat.position;
        break;
      case "goal":
        worldT = flat.position;
        extra.trigger = { type: "sphere", radius: flat.radius };
        break;
      case "instance":
        break;
      default: {
        const g = resolved.byId.get(flat.id);
        const m = sceneMeshes.get(flat.id);
        if (g !== undefined) {
          worldT = g.center;
          worldR = g.quaternion;
        }
        if (m !== undefined) {
          extra.geometry = { node: flat, mesh: m.mesh, material: m.material, collider: colliderOf(flat), body: bodyOf(flat) };
        }
      }
    }
    const index = add({
      id: flat.id,
      role,
      kind: flat.kind,
      parent,
      worldT,
      worldR,
      order,
      ...extra,
      ...(source === undefined ? {} : { source }),
      ...(prefabChild === undefined ? {} : { prefabChild }),
    });
    indexById.set(flat.id, index);
    return index;
  };

  scene.nodes.forEach((node, order) => {
    if (node.kind !== "instance") {
      const flat = flatById.get(node.id) ?? node;
      addFlat(flat, "node", -1, order, node);
      return;
    }
    const expanded = resolved.instances.get(node.id) ?? [];
    const prefab = scene.prefabs?.[node.prefab] ?? [];
    const r = node.rotationDeg === undefined ? IDENTITY : quatFromEulerDeg(node.rotationDeg);
    let origin: Vec3 = node.position ?? ZERO;
    if (node.snapTo !== undefined) {
      const root = prefab.find((c) => c.kind !== "light" && c.kind !== "camera" && c.kind !== "spawn" && c.kind !== "goal" && c.kind !== "instance" && c.snapTo === undefined);
      const rootResolved = root === undefined ? undefined : resolved.byId.get(`${node.id}.${root.id}`);
      if (root !== undefined && rootResolved !== undefined) {
        const rel = rotateVec(r, root.position ?? ZERO);
        origin = [rootResolved.center[0] - rel[0], rootResolved.center[1] - rel[1], rootResolved.center[2] - rel[2]];
      }
    }
    const parent = add({ id: node.id, role: "node", kind: "instance", parent: -1, worldT: origin, worldR: r, order, source: node });
    indexById.set(node.id, parent);
    expanded.forEach((id, childOrder) => {
      const flat = flatById.get(id);
      if (flat === undefined) return;
      addFlat(flat, "instanceChild", parent, childOrder, undefined, id.slice(node.id.length + 1));
    });
  });

  (scene.entities ?? []).forEach((entity, order) => {
    if (entity.kind === "door") {
      const host = indexById.get(entity.nodeId) ?? -1;
      const hostNode = nodes[host];
      add({ id: entity.id, role: "entity", kind: "door", parent: host, worldT: hostNode?.worldT ?? ZERO, worldR: hostNode?.worldR ?? IDENTITY, order, source: entity });
      return;
    }
    let trigger: ImplicitShape | undefined;
    if (entity.kind === "checkpoint") trigger = { type: "sphere", radius: entity.radius };
    else if (entity.kind === "pickup") trigger = { type: "sphere", radius: entity.radius ?? 0.6 };
    else if (entity.kind === "hazard") trigger = { type: "box", size: [entity.size[0], entity.size[1], entity.size[2]] };
    add({
      id: entity.id,
      role: "entity",
      kind: entity.kind,
      parent: -1,
      worldT: entity.position,
      worldR: IDENTITY,
      order,
      source: entity,
      ...(trigger === undefined ? {} : { trigger }),
    });
  });

  (scene.joints ?? []).forEach((joint, order) => {
    const a = indexById.get(joint.bodyA);
    const b = indexById.get(joint.bodyB);
    const bodyA = a === undefined ? undefined : nodes[a];
    const bodyB = b === undefined ? undefined : nodes[b];
    if (a === undefined || b === undefined || bodyA === undefined || bodyB === undefined) return;
    const axisFrame = joint.type === "revolute" || joint.type === "prismatic" ? quatFromTo([1, 0, 0], joint.axis) : IDENTITY;
    const frame = quatNormalize(quatMultiply(bodyA.worldR, axisFrame));
    const pa = rotateVec(bodyA.worldR, joint.anchorA);
    const pb = rotateVec(bodyB.worldR, joint.anchorB);
    const jointIndex = add({
      id: joint.id,
      role: "joint",
      kind: "joint",
      parent: a,
      worldT: [bodyA.worldT[0] + pa[0], bodyA.worldT[1] + pa[1], bodyA.worldT[2] + pa[2]],
      worldR: frame,
      order,
      source: joint,
    });
    const anchor = add({
      id: `${joint.id}:anchorB`,
      role: "jointAnchor",
      kind: "joint",
      parent: b,
      worldT: [bodyB.worldT[0] + pb[0], bodyB.worldT[1] + pb[1], bodyB.worldT[2] + pb[2]],
      worldR: frame,
      order,
    });
    const jointNode = nodes[jointIndex];
    if (jointNode !== undefined) jointNode.connected = anchor;
  });

  return { scene, resolved, nodes, meshes };
}

/** Index of the model node carrying HyperStage id `id` (roles node / instanceChild / entity). */
export function modelIndexById(model: InteropModel): Map<string, number> {
  const out = new Map<string, number>();
  model.nodes.forEach((n, i) => {
    if (n.role === "node" || n.role === "instanceChild" || n.role === "entity") out.set(n.id, i);
  });
  return out;
}
