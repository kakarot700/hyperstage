/**
 * three.js loader: builds a THREE.Group from a HyperStage scene / GLB (or any glTF 2.0) with
 * physics metadata on every object (`object.userData.hyperstage`) and a flat list of physics bodies
 * ready to hand to Rapier / cannon-es. Works headless in node (no WebGL needed to build the graph).
 *
 *   import { loadHyperStageThree } from "@hyperstage/interop/three";
 *   const { scene, bodies, gravity } = loadHyperStageThree(glbBytes);
 */
import * as THREE from "three";
import { computeVertexNormals, nodeMetadata, physicsBodies, readHyperStageScene } from "./scene-graph.js";
import type { HyperStageSceneGraph, LoaderJoint, LoaderMaterial, LoaderNode, PhysicsBodyDescriptor, ReadSceneGraphOptions, SceneGraphInput } from "./scene-graph.js";

export interface ThreePhysicsBody extends PhysicsBodyDescriptor {
  object: THREE.Object3D;
}

export interface HyperStageThreeResult {
  /** Root group (add it to your THREE.Scene). Its name is the scene name. */
  scene: THREE.Group;
  graph: HyperStageSceneGraph;
  /** Every built object by node id. */
  objects: Map<string, THREE.Object3D>;
  bodies: ThreePhysicsBody[];
  joints: LoaderJoint[];
  lights: THREE.Light[];
  cameras: THREE.Camera[];
  /** The hero camera (HyperStage `isHero`), else the first camera. */
  heroCamera: THREE.Camera | undefined;
  gravity: THREE.Vector3;
  /** Scene sky colour (assign to `threeScene.background`). */
  background: THREE.Color;
  /** Disposes every geometry and material created by the loader. */
  dispose: () => void;
}

export interface ThreeLoadOptions extends ReadSceneGraphOptions {
  /** Shadow flags on meshes (default true for meshes, lights follow the file). */
  shadows?: boolean;
}

function makeMaterial(m: LoaderMaterial | undefined): THREE.MeshStandardMaterial {
  if (m === undefined) return new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: 1, name: "default" });
  const material = new THREE.MeshStandardMaterial({
    name: m.name,
    metalness: m.metallic,
    roughness: m.roughness,
    transparent: m.alphaMode === "BLEND",
    opacity: m.baseColor[3],
    side: m.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
  });
  // glTF factors are linear; three's working colour space is linear sRGB.
  material.color.setRGB(m.baseColor[0], m.baseColor[1], m.baseColor[2], THREE.LinearSRGBColorSpace);
  material.emissive.setRGB(m.emissive[0], m.emissive[1], m.emissive[2], THREE.LinearSRGBColorSpace);
  if (m.alphaMode === "MASK") material.alphaTest = m.alphaCutoff;
  return material;
}

function applyTrs(object: THREE.Object3D, node: LoaderNode): void {
  object.position.set(node.translation[0], node.translation[1], node.translation[2]);
  object.quaternion.set(node.rotation[0], node.rotation[1], node.rotation[2], node.rotation[3]);
  object.scale.set(node.scale[0], node.scale[1], node.scale[2]);
}

/** Builds three.js objects from an engine-neutral scene graph. */
export function buildThreeScene(graph: HyperStageSceneGraph, options: ThreeLoadOptions = {}): HyperStageThreeResult {
  const shadows = options.shadows ?? true;
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const materialCache = new Map<number, THREE.MeshStandardMaterial>();
  const material = (index: number): THREE.MeshStandardMaterial => {
    const cached = materialCache.get(index);
    if (cached !== undefined) return cached;
    const made = makeMaterial(graph.materials[index]);
    materialCache.set(index, made);
    materials.push(made);
    return made;
  };
  // Shared geometry per mesh primitive (HyperStage dedupes identical shapes into one glTF mesh).
  const geometryCache = new Map<string, THREE.BufferGeometry>();
  const geometry = (meshIndex: number, primIndex: number): THREE.BufferGeometry | undefined => {
    const key = `${meshIndex}:${primIndex}`;
    const cached = geometryCache.get(key);
    if (cached !== undefined) return cached;
    const prim = graph.meshes[meshIndex]?.primitives[primIndex];
    if (prim === undefined) return undefined;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(prim.positions, 3));
    g.setAttribute("normal", new THREE.BufferAttribute(prim.normals ?? computeVertexNormals(prim.positions, prim.indices), 3));
    if (prim.indices !== undefined) g.setIndex(new THREE.BufferAttribute(prim.indices, 1));
    g.boundingBox = new THREE.Box3(new THREE.Vector3(...prim.min), new THREE.Vector3(...prim.max));
    g.computeBoundingSphere();
    geometryCache.set(key, g);
    geometries.push(g);
    return g;
  };

  const root = new THREE.Group();
  root.name = graph.name;
  root.userData.hyperstage = { scene: graph.name, gravity: graph.gravity, skyColor: graph.skyColor, hyperstage: graph.hyperstage, triggers: graph.triggers, player: graph.player };
  const objects = new Map<string, THREE.Object3D>();
  const built: THREE.Object3D[] = new Array(graph.nodes.length);
  const lights: THREE.Light[] = [];
  const cameras: THREE.Camera[] = [];
  let heroCamera: THREE.Camera | undefined;

  graph.nodes.forEach((node, i) => {
    let object: THREE.Object3D;
    const mesh = node.mesh === undefined ? undefined : graph.meshes[node.mesh];
    if (mesh !== undefined && node.mesh !== undefined && mesh.primitives.length === 1) {
      const g = geometry(node.mesh, 0);
      object = g === undefined ? new THREE.Group() : new THREE.Mesh(g, material(mesh.primitives[0]?.material ?? -1));
    } else {
      object = new THREE.Group();
      if (mesh !== undefined && node.mesh !== undefined) {
        const meshIndex = node.mesh;
        mesh.primitives.forEach((p, pi) => {
          const g = geometry(meshIndex, pi);
          if (g === undefined) return;
          const part = new THREE.Mesh(g, material(p.material));
          part.name = `${node.id}#${pi}`;
          object.add(part);
        });
      }
    }
    object.name = node.id;
    applyTrs(object, node);
    object.userData.hyperstage = nodeMetadata(node);
    object.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.castShadow = shadows && node.hs?.castShadow !== false;
        o.receiveShadow = shadows;
      }
    });
    if (node.light !== undefined) {
      const l = node.light;
      let light: THREE.Light;
      if (l.type === "directional") {
        const d = new THREE.DirectionalLight(0xffffff, l.intensity);
        d.position.set(0, 0, 0);
        d.target.position.set(0, 0, -1);
        d.add(d.target);
        light = d;
      } else if (l.type === "spot") {
        const outer = l.outerConeAngle ?? Math.PI / 4;
        const s = new THREE.SpotLight(0xffffff, l.intensity, l.range ?? 0, outer, outer > 0 ? 1 - (l.innerConeAngle ?? 0) / outer : 0, 2);
        s.position.set(0, 0, 0);
        s.target.position.set(0, 0, -1);
        s.add(s.target);
        light = s;
      } else {
        light = new THREE.PointLight(0xffffff, l.intensity, l.range ?? 0, 2);
      }
      light.color.setRGB(l.color[0], l.color[1], l.color[2], THREE.LinearSRGBColorSpace);
      light.castShadow = shadows && l.castShadow === true;
      light.name = `${node.id}:light`;
      object.add(light);
      lights.push(light);
    }
    if (node.camera !== undefined) {
      const c = node.camera;
      const camera =
        c.type === "orthographic"
          ? new THREE.OrthographicCamera(-(c.xmag ?? 1), c.xmag ?? 1, c.ymag ?? 1, -(c.ymag ?? 1), c.znear, c.zfar)
          : new THREE.PerspectiveCamera(THREE.MathUtils.radToDeg(c.yfov), c.aspectRatio ?? 16 / 9, c.znear, c.zfar);
      camera.name = `${node.id}:camera`;
      object.add(camera);
      cameras.push(camera);
      if (heroCamera === undefined && node.hs?.isHero === true) heroCamera = camera;
    }
    built[i] = object;
    objects.set(node.id, object);
  });
  graph.nodes.forEach((node, i) => {
    const object = built[i];
    if (object === undefined) return;
    const parent = node.parent >= 0 ? built[node.parent] : undefined;
    (parent ?? root).add(object);
  });
  // Keep scene order for roots.
  root.children.sort((a, b) => graph.roots.indexOf(built.indexOf(a)) - graph.roots.indexOf(built.indexOf(b)));
  root.updateMatrixWorld(true);

  const bodies: ThreePhysicsBody[] = [];
  for (const d of physicsBodies(graph)) {
    const object = built[d.node];
    if (object !== undefined) bodies.push({ ...d, object });
  }
  const background = new THREE.Color(graph.skyColor);
  return {
    scene: root,
    graph,
    objects,
    bodies,
    joints: graph.joints,
    lights,
    cameras,
    heroCamera: heroCamera ?? cameras[0],
    gravity: new THREE.Vector3(graph.gravity[0], graph.gravity[1], graph.gravity[2]),
    background,
    dispose: () => {
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
    },
  };
}

/** Reads `input` (SceneAST, .glb bytes, .gltf text/JSON) and builds the three.js scene. */
export function loadHyperStageThree(input: SceneGraphInput, options: ThreeLoadOptions = {}): HyperStageThreeResult {
  return buildThreeScene(readHyperStageScene(input, options), options);
}

/**
 * Applies world-space transforms (a bridge `frame` message or a simulation frame, keyed by node id)
 * to the loaded objects, converting to parent-local space. Returns how many objects moved.
 */
export function applyThreeTransforms(
  result: Pick<HyperStageThreeResult, "objects" | "scene">,
  transforms: Record<string, { position: readonly number[]; quaternion: readonly number[] }>,
): number {
  let moved = 0;
  const world = new THREE.Matrix4();
  const parentInverse = new THREE.Matrix4();
  const p = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  result.scene.updateMatrixWorld(true);
  for (const [id, tr] of Object.entries(transforms)) {
    const object = result.objects.get(id);
    if (object === undefined) continue;
    p.set(tr.position[0] ?? 0, tr.position[1] ?? 0, tr.position[2] ?? 0);
    q.set(tr.quaternion[0] ?? 0, tr.quaternion[1] ?? 0, tr.quaternion[2] ?? 0, tr.quaternion[3] ?? 1);
    world.compose(p, q, object.getWorldScale(s));
    if (object.parent !== null) {
      parentInverse.copy(object.parent.matrixWorld).invert();
      world.premultiply(parentInverse);
    }
    world.decompose(object.position, object.quaternion, object.scale);
    object.updateMatrixWorld(true);
    moved++;
  }
  return moved;
}
