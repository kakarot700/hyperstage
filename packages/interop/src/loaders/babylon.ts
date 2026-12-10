/**
 * Babylon.js loader: builds TransformNodes / Meshes / PBR materials / lights / cameras from a
 * HyperStage scene / GLB (or any glTF 2.0) into a Babylon `Scene`, with physics metadata on every
 * node (`node.metadata.hyperstage`) and ready-made Physics V2 aggregate parameters.
 *
 * Handedness follows Babylon's own glTF loader: unless the scene uses a right-handed system, the
 * content hangs under a `__root__` node rotated 180° about Y and mirrored on Z, which maps glTF
 * (x, y, z) to Babylon (-x, y, z).
 *
 *   const result = loadHyperStageBabylon(scene, glbBytes);
 *   for (const b of result.bodies) new PhysicsAggregate(b.node, b.aggregate.type, b.aggregate.parameters, scene);
 *
 * Runs headless in node with `NullEngine`.
 */
import {
  Color3,
  Color4,
  DirectionalLight,
  FreeCamera,
  Light,
  Mesh,
  PBRMaterial,
  PhysicsMotionType,
  PhysicsShapeType,
  PointLight,
  Quaternion,
  SpotLight,
  TransformNode,
  Vector3,
  VertexData,
} from "@babylonjs/core";
import type { Camera, PhysicsAggregateParameters, Scene } from "@babylonjs/core";
import { computeVertexNormals, nodeMetadata, physicsBodies, readHyperStageScene } from "./scene-graph.js";
import type { HyperStageSceneGraph, LoaderJoint, LoaderMaterial, LoaderNode, LoaderPhysics, PhysicsBodyDescriptor, ReadSceneGraphOptions, SceneGraphInput } from "./scene-graph.js";

/** Engine-free description of a Babylon Physics V2 shape + body (plain arrays; see `toAggregate`). */
export interface BabylonPhysicsDescriptor {
  shapeType: PhysicsShapeType;
  motionType: PhysicsMotionType;
  /** 0 for static bodies (Babylon's convention for immovable aggregates). */
  mass: number;
  friction: number;
  restitution: number;
  /** BOX full extents. */
  extents?: [number, number, number];
  /** SPHERE / CAPSULE / CYLINDER radius. */
  radius?: number;
  /** CAPSULE / CYLINDER segment end points (local space, along Y). */
  pointA?: [number, number, number];
  pointB?: [number, number, number];
}

/** Maps HyperStage / KHR physics onto Babylon Physics V2 shape and motion types. Pure (no engine objects). */
export function babylonPhysicsDescriptor(physics: LoaderPhysics): BabylonPhysicsDescriptor {
  const motionType = physics.body === "dynamic" ? PhysicsMotionType.DYNAMIC : physics.body === "kinematic" ? PhysicsMotionType.ANIMATED : PhysicsMotionType.STATIC;
  const base = { motionType, mass: physics.body === "static" ? 0 : (physics.mass ?? 1), friction: physics.friction, restitution: physics.restitution };
  const s = physics.shape;
  switch (s.type) {
    case "box":
      return { ...base, shapeType: PhysicsShapeType.BOX, extents: [s.size[0], s.size[1], s.size[2]] };
    case "sphere":
      return { ...base, shapeType: PhysicsShapeType.SPHERE, radius: s.radius };
    case "capsule": {
      // KHR capsule height excludes the caps; Babylon takes the segment between the cap centres.
      const h = s.height / 2;
      return { ...base, shapeType: PhysicsShapeType.CAPSULE, radius: Math.max(s.radiusTop, s.radiusBottom), pointA: [0, -h, 0], pointB: [0, h, 0] };
    }
    case "cylinder": {
      const h = s.height / 2;
      return { ...base, shapeType: PhysicsShapeType.CYLINDER, radius: Math.max(s.radiusTop, s.radiusBottom), pointA: [0, -h, 0], pointB: [0, h, 0] };
    }
    case "mesh":
      return { ...base, shapeType: s.convexHull ? PhysicsShapeType.CONVEX_HULL : PhysicsShapeType.MESH };
  }
}

/** Converts a descriptor into `new PhysicsAggregate(node, type, parameters, scene)` arguments. */
export function toAggregate(d: BabylonPhysicsDescriptor, mesh: Mesh | undefined): { type: PhysicsShapeType; parameters: PhysicsAggregateParameters } {
  const parameters: PhysicsAggregateParameters = { mass: d.mass, friction: d.friction, restitution: d.restitution };
  if (d.extents !== undefined) parameters.extents = new Vector3(...d.extents);
  if (d.radius !== undefined) parameters.radius = d.radius;
  if (d.pointA !== undefined) parameters.pointA = new Vector3(...d.pointA);
  if (d.pointB !== undefined) parameters.pointB = new Vector3(...d.pointB);
  if ((d.shapeType === PhysicsShapeType.MESH || d.shapeType === PhysicsShapeType.CONVEX_HULL) && mesh !== undefined) parameters.mesh = mesh;
  return { type: d.shapeType, parameters };
}

export interface BabylonPhysicsBody extends PhysicsBodyDescriptor {
  node: number;
  /** The Babylon node carrying the collider. */
  target: TransformNode;
  descriptor: BabylonPhysicsDescriptor;
  aggregate: { type: PhysicsShapeType; parameters: PhysicsAggregateParameters };
}

export interface HyperStageBabylonResult {
  /** `__root__` (handedness conversion) or a plain root node in right-handed scenes. */
  root: TransformNode;
  graph: HyperStageSceneGraph;
  nodes: Map<string, TransformNode>;
  bodies: BabylonPhysicsBody[];
  joints: LoaderJoint[];
  lights: Light[];
  cameras: Camera[];
  heroCamera: Camera | undefined;
  gravity: Vector3;
  clearColor: Color4;
  /** Disposes every node, mesh and material created by the loader. */
  dispose: () => void;
}

export interface BabylonLoadOptions extends ReadSceneGraphOptions {
  /** Also set `scene.clearColor` from the sky colour (default true). */
  applyClearColor?: boolean;
}

function makeMaterial(scene: Scene, m: LoaderMaterial | undefined, name: string): PBRMaterial {
  const material = new PBRMaterial(m?.name ?? name, scene);
  if (m === undefined) {
    material.albedoColor = new Color3(1, 1, 1);
    material.metallic = 1;
    material.roughness = 1;
    return material;
  }
  material.albedoColor = new Color3(m.baseColor[0], m.baseColor[1], m.baseColor[2]);
  material.alpha = m.baseColor[3];
  material.metallic = m.metallic;
  material.roughness = m.roughness;
  material.emissiveColor = new Color3(m.emissive[0], m.emissive[1], m.emissive[2]);
  material.backFaceCulling = !m.doubleSided;
  if (m.alphaMode === "BLEND") material.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
  else if (m.alphaMode === "MASK") {
    material.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
    material.alphaCutOff = m.alphaCutoff;
  } else material.transparencyMode = PBRMaterial.PBRMATERIAL_OPAQUE;
  return material;
}

function applyTrs(target: TransformNode, node: LoaderNode): void {
  target.position = new Vector3(node.translation[0], node.translation[1], node.translation[2]);
  target.rotationQuaternion = new Quaternion(node.rotation[0], node.rotation[1], node.rotation[2], node.rotation[3]);
  target.scaling = new Vector3(node.scale[0], node.scale[1], node.scale[2]);
}

/** Builds Babylon nodes for an engine-neutral scene graph inside `scene`. */
export function buildBabylonScene(scene: Scene, graph: HyperStageSceneGraph, options: BabylonLoadOptions = {}): HyperStageBabylonResult {
  const created: { dispose: () => void }[] = [];
  const root = new TransformNode(scene.useRightHandedSystem ? graph.name : "__root__", scene);
  created.push(root);
  if (!scene.useRightHandedSystem) {
    root.rotationQuaternion = new Quaternion(0, 1, 0, 0);
    root.scaling = new Vector3(1, 1, -1);
  }
  root.metadata = { hyperstage: { scene: graph.name, gravity: graph.gravity, skyColor: graph.skyColor, hyperstage: graph.hyperstage, triggers: graph.triggers, player: graph.player } };

  const materialCache = new Map<number, PBRMaterial>();
  const material = (index: number): PBRMaterial => {
    const cached = materialCache.get(index);
    if (cached !== undefined) return cached;
    const made = makeMaterial(scene, graph.materials[index], `material${index}`);
    materialCache.set(index, made);
    created.push(made);
    return made;
  };
  // One template mesh per (mesh, primitive); later users clone it, sharing the vertex buffers.
  const templates = new Map<string, Mesh>();
  const primitiveMesh = (meshIndex: number, primIndex: number, name: string): Mesh | undefined => {
    const key = `${meshIndex}:${primIndex}`;
    const template = templates.get(key);
    if (template !== undefined) {
      const clone = template.clone(name, null, true);
      created.push(clone);
      return clone;
    }
    const prim = graph.meshes[meshIndex]?.primitives[primIndex];
    if (prim === undefined) return undefined;
    const mesh = new Mesh(name, scene);
    const data = new VertexData();
    data.positions = prim.positions;
    data.normals = prim.normals ?? computeVertexNormals(prim.positions, prim.indices);
    if (prim.indices !== undefined) data.indices = prim.indices;
    data.applyToMesh(mesh, false);
    mesh.material = material(prim.material);
    templates.set(key, mesh);
    created.push(mesh);
    return mesh;
  };

  const nodes = new Map<string, TransformNode>();
  const built: TransformNode[] = new Array(graph.nodes.length);
  const meshOf = new Map<number, Mesh>();
  const lights: Light[] = [];
  const cameras: Camera[] = [];
  let heroCamera: Camera | undefined;

  graph.nodes.forEach((node, i) => {
    const mesh = node.mesh === undefined ? undefined : graph.meshes[node.mesh];
    let target: TransformNode;
    if (mesh !== undefined && node.mesh !== undefined && mesh.primitives.length === 1) {
      const m = primitiveMesh(node.mesh, 0, node.id);
      target = m ?? new TransformNode(node.id, scene);
      if (m !== undefined) meshOf.set(i, m);
      else created.push(target);
    } else {
      target = new TransformNode(node.id, scene);
      created.push(target);
      if (mesh !== undefined && node.mesh !== undefined) {
        const meshIndex = node.mesh;
        mesh.primitives.forEach((_, pi) => {
          const part = primitiveMesh(meshIndex, pi, `${node.id}#${pi}`);
          if (part !== undefined) part.parent = target;
        });
      }
    }
    applyTrs(target, node);
    target.metadata = { hyperstage: nodeMetadata(node) };
    if (node.light !== undefined) {
      const l = node.light;
      let light: Light;
      if (l.type === "directional") light = new DirectionalLight(`${node.id}:light`, new Vector3(0, 0, -1), scene);
      else if (l.type === "spot") light = new SpotLight(`${node.id}:light`, Vector3.Zero(), new Vector3(0, 0, -1), (l.outerConeAngle ?? Math.PI / 4) * 2, 1, scene);
      else light = new PointLight(`${node.id}:light`, Vector3.Zero(), scene);
      light.diffuse = new Color3(l.color[0], l.color[1], l.color[2]);
      light.intensity = l.intensity;
      light.falloffType = Light.FALLOFF_GLTF;
      if (l.range !== undefined) light.range = l.range;
      light.parent = target;
      lights.push(light);
      created.push(light);
    }
    if (node.camera !== undefined) {
      const c = node.camera;
      const camera = new FreeCamera(`${node.id}:camera`, Vector3.Zero(), scene, false);
      // Babylon cameras look down +Z; glTF cameras look down -Z.
      camera.rotation = new Vector3(0, Math.PI, 0);
      camera.minZ = c.znear;
      camera.maxZ = c.zfar;
      if (c.type === "orthographic") {
        camera.mode = FreeCamera.ORTHOGRAPHIC_CAMERA;
        camera.orthoLeft = -(c.xmag ?? 1);
        camera.orthoRight = c.xmag ?? 1;
        camera.orthoTop = c.ymag ?? 1;
        camera.orthoBottom = -(c.ymag ?? 1);
      } else camera.fov = c.yfov;
      camera.parent = target;
      cameras.push(camera);
      created.push(camera);
      if (heroCamera === undefined && node.hs?.isHero === true) heroCamera = camera;
    }
    built[i] = target;
    nodes.set(node.id, target);
  });
  graph.nodes.forEach((node, i) => {
    const target = built[i];
    if (target === undefined) return;
    target.parent = (node.parent >= 0 ? built[node.parent] : undefined) ?? root;
  });
  root.computeWorldMatrix(true);
  for (const t of built) t.computeWorldMatrix(true);

  const bodies: BabylonPhysicsBody[] = [];
  for (const d of physicsBodies(graph)) {
    const target = built[d.node];
    const physics = graph.nodes[d.node]?.physics;
    if (target === undefined || physics === undefined) continue;
    const descriptor = babylonPhysicsDescriptor(physics);
    bodies.push({ ...d, target, descriptor, aggregate: toAggregate(descriptor, meshOf.get(d.node)) });
  }
  const sky = Color3.FromHexString(graph.skyColor.length === 7 ? graph.skyColor : "#08090A").toLinearSpace();
  const clearColor = new Color4(sky.r, sky.g, sky.b, 1);
  if (options.applyClearColor ?? true) scene.clearColor = clearColor;
  // __root__ (Y 180° with Z mirrored) maps glTF (x, y, z) to Babylon (-x, y, z); gravity follows.
  const gravity = new Vector3(scene.useRightHandedSystem ? graph.gravity[0] : -graph.gravity[0], graph.gravity[1], graph.gravity[2]);
  return {
    root,
    graph,
    nodes,
    bodies,
    joints: graph.joints,
    lights,
    cameras,
    heroCamera: heroCamera ?? cameras[0],
    gravity,
    clearColor,
    dispose: () => {
      for (const c of created.reverse()) c.dispose();
    },
  };
}

/** Reads `input` (SceneAST, .glb bytes, .gltf text/JSON) and builds it into the Babylon scene. */
export function loadHyperStageBabylon(scene: Scene, input: SceneGraphInput, options: BabylonLoadOptions = {}): HyperStageBabylonResult {
  return buildBabylonScene(scene, readHyperStageScene(input, options), options);
}
