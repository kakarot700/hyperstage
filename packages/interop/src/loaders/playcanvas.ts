/**
 * PlayCanvas loader: builds an Entity tree (render / light / camera components, StandardMaterials)
 * from a HyperStage scene / GLB (or any glTF 2.0), and adds `collision` + `rigidbody` components for
 * KHR physics colliders when the app registers those systems (they simulate once ammo.js is loaded,
 * as usual in PlayCanvas). Per-entity HyperStage metadata is returned in `metadata` and tagged on the
 * entity (`hs:<role>`, `hs-body:<motion>`).
 *
 * PlayCanvas is right-handed, Y-up, metres, like glTF: no axis conversion. Runs headless in node with
 * PlayCanvas' own `NullGraphicsDevice`.
 */
import {
  BLEND_NONE,
  BLEND_NORMAL,
  CULLFACE_BACK,
  CULLFACE_NONE,
  Color,
  Entity,
  Mesh,
  MeshInstance,
  PROJECTION_ORTHOGRAPHIC,
  PROJECTION_PERSPECTIVE,
  Quat,
  StandardMaterial,
  Vec3,
} from "playcanvas";
import type { AppBase } from "playcanvas";
import { computeVertexNormals, linearToSrgbChannel, nodeMetadata, physicsBodies, readHyperStageScene } from "./scene-graph.js";
import type {
  HyperStageNodeMetadata,
  HyperStageSceneGraph,
  LoaderJoint,
  LoaderMaterial,
  LoaderNode,
  LoaderPhysics,
  PhysicsBodyDescriptor,
  ReadSceneGraphOptions,
  SceneGraphInput,
} from "./scene-graph.js";

/** Plain-data PlayCanvas `collision` + `rigidbody` component settings for one collider. */
export interface PlayCanvasPhysicsData {
  collision: {
    type: "box" | "sphere" | "capsule" | "cylinder" | "mesh";
    halfExtents?: [number, number, number];
    radius?: number;
    /** Capsule / cylinder total height (PlayCanvas capsules include the caps). */
    height?: number;
    /** 1 = Y. */
    axis?: number;
    convexHull?: boolean;
  };
  rigidbody: { type: "static" | "dynamic" | "kinematic"; mass: number; friction: number; restitution: number };
}

/** Maps HyperStage / KHR physics onto PlayCanvas component data. Pure (no engine objects). */
export function playcanvasPhysicsData(physics: LoaderPhysics): PlayCanvasPhysicsData {
  const rigidbody: PlayCanvasPhysicsData["rigidbody"] = {
    type: physics.body,
    mass: physics.body === "static" ? 0 : (physics.mass ?? 1),
    friction: physics.friction,
    restitution: physics.restitution,
  };
  const s = physics.shape;
  switch (s.type) {
    case "box":
      return { collision: { type: "box", halfExtents: [s.size[0] / 2, s.size[1] / 2, s.size[2] / 2] }, rigidbody };
    case "sphere":
      return { collision: { type: "sphere", radius: s.radius }, rigidbody };
    case "capsule": {
      const radius = Math.max(s.radiusTop, s.radiusBottom);
      return { collision: { type: "capsule", radius, height: s.height + 2 * radius, axis: 1 }, rigidbody };
    }
    case "cylinder":
      return { collision: { type: "cylinder", radius: Math.max(s.radiusTop, s.radiusBottom), height: s.height, axis: 1 }, rigidbody };
    case "mesh":
      return { collision: { type: "mesh", convexHull: s.convexHull }, rigidbody };
  }
}

export interface PlayCanvasPhysicsBody extends PhysicsBodyDescriptor {
  entity: Entity;
  data: PlayCanvasPhysicsData;
  /** True when collision + rigidbody components were added to the entity. */
  components: boolean;
}

export interface HyperStagePlayCanvasResult {
  root: Entity;
  graph: HyperStageSceneGraph;
  entities: Map<string, Entity>;
  metadata: Map<Entity, HyperStageNodeMetadata>;
  bodies: PlayCanvasPhysicsBody[];
  joints: LoaderJoint[];
  lights: Entity[];
  cameras: Entity[];
  heroCamera: Entity | undefined;
  gravity: Vec3;
  /** Sky colour (gamma space) for `camera.clearColor`. */
  clearColor: Color;
  /** Destroys the entity tree, meshes and materials created by the loader. */
  dispose: () => void;
}

export interface PlayCanvasLoadOptions extends ReadSceneGraphOptions {
  /** Add collision + rigidbody components for analytic colliders (default true; needs the systems registered on the app). */
  physicsComponents?: boolean;
  /** Parent for the scene root (default `app.root`). */
  parent?: Entity;
}

function gamma(c: number): number {
  return Math.min(1, Math.max(0, linearToSrgbChannel(c)));
}

function makeMaterial(m: LoaderMaterial | undefined): StandardMaterial {
  const material = new StandardMaterial();
  material.useMetalness = true;
  if (m === undefined) {
    material.name = "default";
    material.diffuse = new Color(1, 1, 1);
    material.metalness = 1;
    material.gloss = 0;
    material.update();
    return material;
  }
  material.name = m.name;
  // StandardMaterial colours are gamma-space; glTF factors are linear.
  material.diffuse = new Color(gamma(m.baseColor[0]), gamma(m.baseColor[1]), gamma(m.baseColor[2]));
  material.metalness = m.metallic;
  material.gloss = 1 - m.roughness;
  const peak = Math.max(m.emissive[0], m.emissive[1], m.emissive[2]);
  if (peak > 0) {
    const k = peak > 1 ? peak : 1;
    material.emissive = new Color(gamma(m.emissive[0] / k), gamma(m.emissive[1] / k), gamma(m.emissive[2] / k));
    material.emissiveIntensity = k;
  }
  material.opacity = m.baseColor[3];
  material.blendType = m.alphaMode === "BLEND" ? BLEND_NORMAL : BLEND_NONE;
  if (m.alphaMode === "MASK") material.alphaTest = m.alphaCutoff;
  material.cull = m.doubleSided ? CULLFACE_NONE : CULLFACE_BACK;
  material.update();
  return material;
}

function applyTrs(entity: Entity, node: LoaderNode): void {
  entity.setLocalPosition(node.translation[0], node.translation[1], node.translation[2]);
  entity.setLocalRotation(new Quat(node.rotation[0], node.rotation[1], node.rotation[2], node.rotation[3]));
  entity.setLocalScale(node.scale[0], node.scale[1], node.scale[2]);
}

const RAD_TO_DEG = 180 / Math.PI;

/** Builds PlayCanvas entities for an engine-neutral scene graph. */
export function buildPlayCanvasScene(app: AppBase, graph: HyperStageSceneGraph, options: PlayCanvasLoadOptions = {}): HyperStagePlayCanvasResult {
  const device = app.graphicsDevice;
  const meshes: Mesh[] = [];
  const materials: StandardMaterial[] = [];
  const materialCache = new Map<number, StandardMaterial>();
  const material = (index: number): StandardMaterial => {
    const cached = materialCache.get(index);
    if (cached !== undefined) return cached;
    const made = makeMaterial(graph.materials[index]);
    materialCache.set(index, made);
    materials.push(made);
    return made;
  };
  const meshCache = new Map<string, Mesh>();
  const mesh = (meshIndex: number, primIndex: number): { mesh: Mesh; material: StandardMaterial } | undefined => {
    const prim = graph.meshes[meshIndex]?.primitives[primIndex];
    if (prim === undefined) return undefined;
    const key = `${meshIndex}:${primIndex}`;
    let m = meshCache.get(key);
    if (m === undefined) {
      m = new Mesh(device);
      m.setPositions(prim.positions);
      m.setNormals(prim.normals ?? computeVertexNormals(prim.positions, prim.indices));
      if (prim.indices !== undefined) m.setIndices(prim.indices);
      m.update();
      meshCache.set(key, m);
      meshes.push(m);
    }
    return { mesh: m, material: material(prim.material) };
  };

  const root = new Entity(graph.name, app);
  (options.parent ?? app.root).addChild(root);
  const entities = new Map<string, Entity>();
  const metadata = new Map<Entity, HyperStageNodeMetadata>();
  const built: Entity[] = new Array(graph.nodes.length);
  const lights: Entity[] = [];
  const cameras: Entity[] = [];
  let heroCamera: Entity | undefined;
  const physicsOn = (options.physicsComponents ?? true) && app.systems.collision !== undefined && app.systems.rigidbody !== undefined;

  graph.nodes.forEach((node, i) => {
    const entity = new Entity(node.id, app);
    applyTrs(entity, node);
    const meta = nodeMetadata(node);
    metadata.set(entity, meta);
    entity.tags.add(`hs:${meta.role}`);
    if (node.physics !== undefined) entity.tags.add(`hs-body:${node.physics.body}`);
    if (node.trigger !== undefined) entity.tags.add("hs:trigger");
    const meshDef = node.mesh === undefined ? undefined : graph.meshes[node.mesh];
    if (meshDef !== undefined && node.mesh !== undefined) {
      const meshIndex = node.mesh;
      const instances: MeshInstance[] = [];
      meshDef.primitives.forEach((_, pi) => {
        const m = mesh(meshIndex, pi);
        if (m !== undefined) instances.push(new MeshInstance(m.mesh, m.material));
      });
      if (instances.length > 0) entity.addComponent("render", { meshInstances: instances, castShadows: node.hs?.castShadow !== false, receiveShadows: true });
    }
    if (node.light !== undefined) {
      const l = node.light;
      const holder = new Entity(`${node.id}:light`, app);
      // PlayCanvas lights shine down local -Y; glTF lights down -Z.
      if (l.type !== "point") holder.setLocalEulerAngles(90, 0, 0);
      const data: Record<string, unknown> = {
        type: l.type === "point" ? "omni" : l.type,
        color: new Color(gamma(l.color[0]), gamma(l.color[1]), gamma(l.color[2])),
        intensity: l.intensity,
        castShadows: l.castShadow === true,
      };
      if (l.range !== undefined) data.range = l.range;
      if (l.type === "spot") {
        data.innerConeAngle = (l.innerConeAngle ?? 0) * RAD_TO_DEG;
        data.outerConeAngle = (l.outerConeAngle ?? Math.PI / 4) * RAD_TO_DEG;
      }
      holder.addComponent("light", data);
      entity.addChild(holder);
      lights.push(holder);
    }
    if (node.camera !== undefined) {
      const c = node.camera;
      const data: Record<string, unknown> = { nearClip: c.znear, farClip: c.zfar, enabled: false };
      if (c.type === "orthographic") {
        data.projection = PROJECTION_ORTHOGRAPHIC;
        data.orthoHeight = c.ymag ?? 1;
      } else {
        data.projection = PROJECTION_PERSPECTIVE;
        data.fov = c.yfov * RAD_TO_DEG;
      }
      entity.addComponent("camera", data);
      cameras.push(entity);
      if (heroCamera === undefined && node.hs?.isHero === true) heroCamera = entity;
    }
    built[i] = entity;
    entities.set(node.id, entity);
  });
  graph.nodes.forEach((node, i) => {
    const entity = built[i];
    if (entity === undefined) return;
    ((node.parent >= 0 ? built[node.parent] : undefined) ?? root).addChild(entity);
  });

  const bodies: PlayCanvasPhysicsBody[] = [];
  for (const d of physicsBodies(graph)) {
    const entity = built[d.node];
    const physics = graph.nodes[d.node]?.physics;
    if (entity === undefined || physics === undefined) continue;
    const data = playcanvasPhysicsData(physics);
    const analytic = data.collision.type !== "mesh";
    if (physicsOn && analytic) {
      const collision: Record<string, unknown> = { type: data.collision.type };
      if (data.collision.halfExtents !== undefined) collision.halfExtents = new Vec3(...data.collision.halfExtents);
      if (data.collision.radius !== undefined) collision.radius = data.collision.radius;
      if (data.collision.height !== undefined) collision.height = data.collision.height;
      if (data.collision.axis !== undefined) collision.axis = data.collision.axis;
      entity.addComponent("collision", collision);
      entity.addComponent("rigidbody", { ...data.rigidbody });
    }
    bodies.push({ ...d, entity, data, components: physicsOn && analytic });
  }
  return {
    root,
    graph,
    entities,
    metadata,
    bodies,
    joints: graph.joints,
    lights,
    cameras,
    heroCamera: heroCamera ?? cameras[0],
    gravity: new Vec3(graph.gravity[0], graph.gravity[1], graph.gravity[2]),
    clearColor: new Color().fromString(graph.skyColor.length === 7 ? graph.skyColor : "#08090A"),
    dispose: () => {
      root.destroy();
      for (const m of meshes) m.destroy();
      for (const m of materials) m.destroy();
    },
  };
}

/** Reads `input` (SceneAST, .glb bytes, .gltf text/JSON) and builds it into the PlayCanvas app. */
export function loadHyperStagePlayCanvas(app: AppBase, input: SceneGraphInput, options: PlayCanvasLoadOptions = {}): HyperStagePlayCanvasResult {
  return buildPlayCanvasScene(app, readHyperStageScene(input, options), options);
}
