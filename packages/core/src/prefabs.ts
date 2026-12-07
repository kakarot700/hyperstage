/**
 * v3 prefab instancing. `expandPrefabs` flattens every `instance` node into the prefab's nodes so
 * every downstream consumer (resolver, linter, exporters) sees a plain v2-style scene.
 */
import { IDENTITY_QUAT, add, eulerDegFromQuat, orientedHalfExtents, quatFromEulerDeg, quatMultiply, rotateVec, round6, sub } from "./math.js";
import type { GeometryNode, InstanceNode, LightNode, Quat, SceneAST, SceneNode, Vec3 } from "./schema.js";
import { shapeHalfSize, shapeQuaternion } from "./shapes.js";

const GEOMETRY: ReadonlySet<string> = new Set(["box", "sphere", "cylinder", "ramp", "capsule", "torus", "gltf", "csg", "terrain"]);

function isGeometry(node: SceneNode): node is GeometryNode {
  return GEOMETRY.has(node.kind);
}

/** A light that rides on an instance's snapped root: its final position is root centre + offset. */
export interface PrefabFollower {
  nodeId: string;
  anchorId: string;
  offset: Vec3;
}

export interface PrefabExpansion {
  /** Flat scene: no `instance` nodes and no `prefabs` table. Same object as the input when nothing needed expanding. */
  scene: SceneAST;
  /** Lights inside snapped instances, positioned after snap resolution. */
  followers: PrefabFollower[];
  /** Instance id -> expanded node ids, in prefab order. */
  instances: Map<string, string[]>;
}

export class PrefabError extends Error {
  readonly instanceId: string;
  constructor(instanceId: string, message: string) {
    super(message);
    this.name = "PrefabError";
    this.instanceId = instanceId;
  }
}

/** World AABB half extents of a geometry node, identical to the resolver's computation. */
function worldHalf(node: GeometryNode): Vec3 {
  const local = shapeHalfSize(node);
  if (node.kind === "sphere") return local;
  return orientedHalfExtents(shapeQuaternion(node), local);
}

function roundV(v: Vec3): Vec3 {
  return [round6(v[0]), round6(v[1]), round6(v[2])];
}

function composeRotation(instanceQ: Quat, child: Vec3 | undefined, hasInstanceRotation: boolean): Vec3 | undefined {
  if (!hasInstanceRotation) return child;
  const q = child === undefined ? instanceQ : quatMultiply(instanceQ, quatFromEulerDeg(child));
  return roundV(eulerDegFromQuat(q));
}

function expandInstance(instance: InstanceNode, children: SceneNode[], followers: PrefabFollower[]): SceneNode[] {
  const prefix = `${instance.id}.`;
  const origin = instance.position ?? [0, 0, 0];
  const hasRotation = instance.rotationDeg !== undefined && instance.rotationDeg.some((v) => v !== 0);
  const q = hasRotation && instance.rotationDeg !== undefined ? quatFromEulerDeg(instance.rotationDeg) : IDENTITY_QUAT;
  const local = new Set(children.map((c) => c.id));
  const root = children.find((c): c is GeometryNode => isGeometry(c) && c.snapTo === undefined);
  if (instance.snapTo !== undefined && root === undefined) {
    throw new PrefabError(instance.id, `instance "${instance.id}" uses snapTo but prefab "${instance.prefab}" has no unsnapped geometry node to anchor`);
  }
  const rootLocal: Vec3 = root?.position ?? [0, 0, 0];
  const rootId = root === undefined ? "" : prefix + root.id;
  const out: SceneNode[] = [];
  let rootHalf: Vec3 = [0, 0, 0];

  // First pass: place every geometry node (root first so its half extents are known).
  const placed = new Map<string, SceneNode>();
  const ordered = root === undefined ? children : [root, ...children.filter((c) => c !== root)];
  for (const child of ordered) {
    const id = prefix + child.id;
    if (isGeometry(child)) {
      const override = instance.overrides?.[child.id];
      const rotationDeg = composeRotation(q, child.rotationDeg, hasRotation);
      const base: GeometryNode = { ...child, id };
      if (rotationDeg === undefined) delete base.rotationDeg;
      else base.rotationDeg = rotationDeg;
      if (override?.material !== undefined) base.material = override.material;
      if (override?.physics !== undefined) base.physics = override.physics;
      const snap = child.snapTo;
      if (snap !== undefined && local.has(snap.target)) {
        base.snapTo = { ...snap, target: prefix + snap.target, ...(snap.offset === undefined ? {} : { offset: roundV(rotateVec(q, snap.offset)) }) };
        delete base.position;
      } else if (instance.snapTo !== undefined && child === root) {
        base.snapTo = { ...instance.snapTo };
        delete base.position;
        rootHalf = worldHalf(base);
      } else if (instance.snapTo !== undefined) {
        const rel = rotateVec(q, sub(child.position ?? [0, 0, 0], rootLocal));
        const half = worldHalf(base);
        base.snapTo = { target: rootId, face: "top", offset: roundV([rel[0], rel[1] - rootHalf[1] - half[1], rel[2]]) };
        delete base.position;
      } else {
        base.position = roundV(add(origin, rotateVec(q, child.position ?? [0, 0, 0])));
      }
      placed.set(child.id, base);
    } else if (child.kind === "light") {
      if (instance.snapTo !== undefined) {
        followers.push({ nodeId: id, anchorId: rootId, offset: roundV(rotateVec(q, sub(child.position, rootLocal))) });
        placed.set(child.id, { ...child, id });
      } else {
        const light: LightNode = { ...child, id, position: roundV(add(origin, rotateVec(q, child.position))) };
        placed.set(child.id, light);
      }
    } else {
      throw new PrefabError(instance.id, `prefab "${instance.prefab}" child "${child.id}" is a ${child.kind} node; prefabs may only contain geometry and light nodes`);
    }
  }
  // Emit in the prefab's declaration order.
  for (const child of children) {
    const node = placed.get(child.id);
    if (node !== undefined) out.push(node);
  }
  return out;
}

/** Flattens prefab instances. Scenes without instances or prefabs are returned unchanged (same object). */
export function expandPrefabs(scene: SceneAST): PrefabExpansion {
  const instances = new Map<string, string[]>();
  const followers: PrefabFollower[] = [];
  const hasInstances = scene.nodes.some((n) => n.kind === "instance");
  if (!hasInstances && scene.prefabs === undefined) return { scene, followers, instances };
  const prefabs = scene.prefabs ?? {};
  const nodes: SceneNode[] = [];
  for (const node of scene.nodes) {
    if (node.kind !== "instance") {
      nodes.push(node);
      continue;
    }
    const children = prefabs[node.prefab];
    if (children === undefined) throw new PrefabError(node.id, `instance "${node.id}" references unknown prefab "${node.prefab}"`);
    const expanded = expandInstance(node, children, followers);
    instances.set(node.id, expanded.map((n) => n.id));
    nodes.push(...expanded);
  }
  const { prefabs: _prefabs, ...rest } = scene;
  return { scene: { ...rest, nodes }, followers, instances };
}
