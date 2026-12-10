import { NullEngine, PhysicsMotionType, PhysicsShapeType, Scene, Mesh as BabylonMesh, Vector3 as BabylonVector3 } from "@babylonjs/core";
import * as pc from "playcanvas";
import * as THREE from "three";
import { afterAll, describe, expect, it } from "vitest";
import { getPreset, parseScene, resolveScene } from "@hyperstage/core";
import type { SceneAST } from "@hyperstage/core";
import { exportGltf, gltfJsonText } from "../src/index.js";
import { physicsBodies, readHyperStageScene, worldTransforms } from "../src/loaders/index.js";
import { applyThreeTransforms, loadHyperStageThree } from "../src/loaders/three.js";
import { babylonPhysicsDescriptor, loadHyperStageBabylon } from "../src/loaders/babylon.js";
import { loadHyperStagePlayCanvas, playcanvasPhysicsData } from "../src/loaders/playcanvas.js";
import { khronos } from "./helpers.js";

function preset(id: number): SceneAST {
  const p = getPreset(id);
  if (p === undefined) throw new Error(`no preset ${id}`);
  return parseScene(p.scene);
}

describe("engine-neutral scene graph", () => {
  it("reads a HyperStage scene with physics, joints, lights and cameras", () => {
    const scene = preset(2);
    const graph = readHyperStageScene(scene);
    expect(graph.hyperstage).toBe(true);
    expect(graph.name).toBe(scene.name);
    expect(graph.gravity).toEqual([0, -9.81, 0]);
    const chassis = graph.nodes.find((n) => n.id === "chassis");
    expect(chassis?.physics).toMatchObject({ body: "dynamic", mass: 6, shape: { type: "box", size: [1, 0.3, 1.4] } });
    const wheel = graph.nodes.find((n) => n.id === "wheel-left");
    expect(wheel?.physics).toMatchObject({ body: "dynamic", mass: 1, friction: 1.2, shape: { type: "cylinder", height: 0.15 } });
    expect(graph.joints.map((j) => j.id).sort()).toEqual(["axle-left", "axle-right", "bridge-hinge", "caster-mount", "mast-mount"]);
    expect(graph.joints.find((j) => j.id === "axle-left")?.drives[0]).toMatchObject({ type: "angular", velocityTarget: -5 });
    expect(graph.nodes.find((n) => n.id === "sun")?.light).toMatchObject({ type: "point", intensity: 2.4, castShadow: true });
    expect(graph.nodes.find((n) => n.id === "hero-cam")?.camera?.yfov).toBeCloseTo((50 * Math.PI) / 180, 5);
    expect(graph.triggers).toHaveLength(1);
  });

  it("puts every collider at its resolved world position", () => {
    const scene = preset(1);
    const resolved = resolveScene(scene);
    const bodies = physicsBodies(readHyperStageScene(scene));
    for (const g of resolved.geometry) {
      const body = bodies.find((b) => b.id === g.id);
      expect(body, g.id).toBeDefined();
      if (body === undefined) continue;
      for (let k = 0; k < 3; k++) expect(body.position[k]).toBeCloseTo(g.center[k] ?? 0, 4);
    }
  });

  it("reads GLB bytes, ArrayBuffers and .gltf text identically", () => {
    const scene = preset(3);
    const exported = exportGltf(scene);
    const a = readHyperStageScene(exported.glb);
    const b = readHyperStageScene(exported.glb.slice().buffer);
    const c = readHyperStageScene(gltfJsonText(exported));
    expect(b.nodes.map((n) => n.id)).toEqual(a.nodes.map((n) => n.id));
    expect(c.nodes.map((n) => n.id)).toEqual(a.nodes.map((n) => n.id));
    expect([...(c.meshes[0]?.primitives[0]?.positions ?? [])]).toEqual([...(a.meshes[0]?.primitives[0]?.positions ?? [])]);
  });

  it("reads generic Khronos glTF (milk truck hierarchy, lamp lights)", () => {
    const truck = readHyperStageScene(khronos("CesiumMilkTruck"));
    expect(truck.hyperstage).toBe(false);
    expect(truck.meshes.reduce((s, m) => s + m.primitives.length, 0)).toBeGreaterThanOrEqual(2);
    expect(truck.nodes.some((n) => n.parent >= 0)).toBe(true);
    expect(truck.warnings.some((w) => w.includes("textures"))).toBe(true);
    expect(truck.animations.length).toBeGreaterThan(0);
    const lamp = readHyperStageScene(khronos("LightsPunctualLamp"));
    expect(lamp.nodes.filter((n) => n.light !== undefined).length).toBeGreaterThan(0);
    const box = readHyperStageScene(khronos("Box"));
    const prim = box.meshes[0]?.primitives[0];
    expect(prim?.positions.length).toBe(24 * 3);
    expect(prim?.indices?.length).toBe(36);
    const world = worldTransforms(box);
    expect(world).toHaveLength(box.nodes.length);
  });
});

describe("three.js loader (real three, node)", () => {
  it("builds meshes, lights, cameras and physics metadata from a HyperStage GLB", () => {
    const scene = preset(2);
    const exported = exportGltf(scene);
    const result = loadHyperStageThree(exported.glb);
    expect(result.scene).toBeInstanceOf(THREE.Group);
    expect(result.scene.name).toBe(scene.name);
    let meshes = 0;
    let triangles = 0;
    result.scene.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        meshes++;
        const g = o.geometry as THREE.BufferGeometry;
        triangles += (g.index?.count ?? 0) / 3;
        expect(o.material).toBeInstanceOf(THREE.MeshStandardMaterial);
      }
    });
    expect(triangles).toBe(exported.stats.triangles);
    expect(meshes).toBeGreaterThan(0);
    expect(result.lights.filter((l) => l instanceof THREE.PointLight)).toHaveLength(1);
    expect(result.heroCamera).toBeInstanceOf(THREE.PerspectiveCamera);
    expect((result.heroCamera as THREE.PerspectiveCamera).fov).toBeCloseTo(50, 4);
    expect(result.gravity.y).toBeCloseTo(-9.81);
    const chassis = result.objects.get("chassis");
    expect(chassis?.userData.hyperstage).toMatchObject({ id: "chassis", role: "node", kind: "box", physics: { body: "dynamic", mass: 6 } });
    const world = new THREE.Vector3();
    chassis?.getWorldPosition(world);
    expect(world.toArray()).toEqual([0, 0.5, 1.5].map((v) => expect.closeTo(v, 5)));
    const dynamicIds = result.bodies.filter((b) => b.body === "dynamic").map((b) => b.id).sort();
    expect(dynamicIds).toEqual(["caster", "chassis", "drawbridge", "mast", "wheel-left", "wheel-right"]);
    for (const b of result.bodies) {
      const p = new THREE.Vector3();
      b.object.getWorldPosition(p);
      expect(p.distanceTo(new THREE.Vector3(...b.position))).toBeLessThan(1e-5);
    }
    result.dispose();
  });

  it("maps gameplay entities and applies bridge frames in parent-local space", () => {
    const scene = preset(7);
    const result = loadHyperStageThree(scene);
    const entities = [...result.objects.values()].filter((o) => (o.userData.hyperstage as { role: string }).role === "entity");
    expect(entities.length).toBe(scene.entities?.length ?? 0);
    const id = result.bodies.find((b) => b.object.parent !== result.scene)?.id ?? result.bodies[0]?.id ?? "";
    const object = result.objects.get(id);
    expect(object).toBeDefined();
    expect(applyThreeTransforms(result, { [id]: { position: [1, 2, 3], quaternion: [0, 0, 0, 1] }, ghost: { position: [0, 0, 0], quaternion: [0, 0, 0, 1] } })).toBe(1);
    const p = new THREE.Vector3();
    object?.getWorldPosition(p);
    expect(p.toArray().map((v) => Math.round(v * 1e5) / 1e5)).toEqual([1, 2, 3]);
  });

  it("loads generic Khronos files", () => {
    const truck = loadHyperStageThree(khronos("CesiumMilkTruck"));
    let meshes = 0;
    truck.scene.traverse((o) => {
      if (o instanceof THREE.Mesh) meshes++;
    });
    expect(meshes).toBeGreaterThanOrEqual(2);
    const lamp = loadHyperStageThree(khronos("LightsPunctualLamp"));
    expect(lamp.lights.length).toBeGreaterThan(0);
  });
});

describe("Babylon.js loader (real @babylonjs/core NullEngine, node)", () => {
  const engine = new NullEngine();
  afterAll(() => engine.dispose());

  it("builds a left-handed scene under __root__ with PBR meshes, lights and Physics V2 parameters", () => {
    const scene = new Scene(engine);
    const source = preset(2);
    const exported = exportGltf(source);
    const result = loadHyperStageBabylon(scene, exported.glb);
    expect(result.root.name).toBe("__root__");
    expect(result.root.scaling.z).toBe(-1);
    const meshes = scene.meshes.filter((m) => m.getTotalIndices() > 0);
    expect(meshes.reduce((s, m) => s + m.getTotalIndices() / 3, 0)).toBe(exported.stats.triangles);
    expect(result.lights).toHaveLength(1);
    expect(result.heroCamera?.fov).toBeCloseTo((50 * Math.PI) / 180, 5);
    const chassis = result.nodes.get("chassis");
    expect(chassis?.metadata).toMatchObject({ hyperstage: { id: "chassis", physics: { body: "dynamic" } } });
    // __root__ maps glTF (x, y, z) to Babylon (-x, y, z), like Babylon's own glTF loader.
    const p = result.nodes.get("wheel-left")?.getAbsolutePosition() ?? BabylonVector3.Zero();
    expect([p.x, p.y, p.z].map((v) => Math.round(v * 1e5) / 1e5)).toEqual([0.6, 0.35, 1.5]);
    const wheel = result.bodies.find((b) => b.id === "wheel-left");
    expect(wheel?.aggregate.type).toBe(PhysicsShapeType.CYLINDER);
    expect(wheel?.aggregate.parameters.mass).toBe(1);
    expect(wheel?.descriptor.motionType).toBe(PhysicsMotionType.DYNAMIC);
    const ground = result.bodies.find((b) => b.id === "near-bank");
    expect(ground?.aggregate.parameters.mass).toBe(0);
    expect(ground?.aggregate.parameters.extents?.asArray()).toEqual([8, 0.5, 10]);
    result.dispose();
    expect(scene.meshes).toHaveLength(0);
    scene.dispose();
  });

  it("keeps glTF coordinates in a right-handed Babylon scene and loads Khronos files", () => {
    const scene = new Scene(engine);
    scene.useRightHandedSystem = true;
    const result = loadHyperStageBabylon(scene, preset(1));
    const p = result.nodes.get("block-1")?.getAbsolutePosition();
    const expected = resolveScene(preset(1)).geometry.find((g) => g.id === "block-1")?.center;
    expect(p?.z).toBeCloseTo(expected?.[2] ?? NaN, 5);
    const truck = loadHyperStageBabylon(scene, khronos("CesiumMilkTruck"));
    expect([...truck.nodes.values()].some((n) => n instanceof BabylonMesh)).toBe(true);
    scene.dispose();
  });
});

describe("PlayCanvas loader (real playcanvas with its NullGraphicsDevice, node)", () => {
  function headlessApp(): pc.AppBase {
    const device = new pc.NullGraphicsDevice(undefined, {});
    const app = new pc.AppBase(device.canvas);
    const options = new pc.AppOptions();
    options.graphicsDevice = device;
    options.componentSystems = [pc.RenderComponentSystem, pc.LightComponentSystem, pc.CameraComponentSystem, pc.CollisionComponentSystem, pc.RigidBodyComponentSystem];
    options.resourceHandlers = [];
    app.init(options);
    return app;
  }

  it("builds entities with render, light, camera, collision and rigidbody components", () => {
    const app = headlessApp();
    const source = preset(2);
    const exported = exportGltf(source);
    const result = loadHyperStagePlayCanvas(app, exported.glb);
    expect(result.root.parent).toBe(app.root);
    const chassis = result.entities.get("chassis");
    expect(chassis?.render?.meshInstances).toHaveLength(1);
    expect(chassis?.rigidbody?.type).toBe("dynamic");
    expect(chassis?.rigidbody?.mass).toBe(6);
    expect(chassis?.collision?.type).toBe("box");
    expect(chassis?.collision?.halfExtents.toString()).toBe(new pc.Vec3(0.5, 0.15, 0.7).toString());
    expect(chassis?.tags.has("hs-body:dynamic")).toBe(true);
    expect(result.metadata.get(chassis ?? result.root)).toMatchObject({ id: "chassis", physics: { mass: 6 } });
    const p = chassis?.getPosition();
    expect([p?.x, p?.y, p?.z].map((v) => Math.round((v ?? NaN) * 1e5) / 1e5)).toEqual([0, 0.5, 1.5]);
    expect(result.lights[0]?.light?.type).toBe("omni");
    expect(result.heroCamera?.camera?.fov).toBeCloseTo(50, 4);
    let triangles = 0;
    for (const e of result.entities.values()) for (const mi of e.render?.meshInstances ?? []) triangles += (mi.mesh?.indexBuffer[0]?.numIndices ?? 0) / 3;
    expect(triangles).toBe(exported.stats.triangles);
    const bridge = result.bodies.find((b) => b.id === "wheel-left");
    expect(bridge?.data.collision).toMatchObject({ type: "cylinder", radius: 0.35, height: 0.15, axis: 1 });
    result.dispose();
    app.destroy();
  });

  it("loads Khronos files and skips physics components when the systems are absent", () => {
    const device = new pc.NullGraphicsDevice(undefined, {});
    const app = new pc.AppBase(device.canvas);
    const options = new pc.AppOptions();
    options.graphicsDevice = device;
    options.componentSystems = [pc.RenderComponentSystem, pc.LightComponentSystem, pc.CameraComponentSystem];
    options.resourceHandlers = [];
    app.init(options);
    const lamp = loadHyperStagePlayCanvas(app, khronos("LightsPunctualLamp"));
    expect(lamp.lights.length).toBeGreaterThan(0);
    const level = loadHyperStagePlayCanvas(app, preset(1));
    expect(level.bodies.length).toBeGreaterThan(0);
    expect(level.bodies.every((b) => !b.components)).toBe(true);
    app.destroy();
  });
});

describe("physics mapping (pure)", () => {
  const base = { bodyNode: 0, friction: 0.4, staticFriction: 0.4, restitution: 0.2 } as const;
  it("maps capsules with and without caps consistently", () => {
    const capsule = { ...base, body: "dynamic" as const, mass: 2, shape: { type: "capsule" as const, height: 1, radiusTop: 0.25, radiusBottom: 0.25 } };
    expect(babylonPhysicsDescriptor(capsule)).toMatchObject({ shapeType: PhysicsShapeType.CAPSULE, radius: 0.25, pointA: [0, -0.5, 0], pointB: [0, 0.5, 0], mass: 2 });
    expect(playcanvasPhysicsData(capsule).collision).toMatchObject({ type: "capsule", radius: 0.25, height: 1.5 });
  });
  it("maps kinematic and mesh colliders", () => {
    const kinematic = { ...base, body: "kinematic" as const, shape: { type: "mesh" as const, convexHull: true } };
    expect(babylonPhysicsDescriptor(kinematic)).toMatchObject({ shapeType: PhysicsShapeType.CONVEX_HULL, motionType: PhysicsMotionType.ANIMATED, mass: 1 });
    expect(playcanvasPhysicsData(kinematic)).toMatchObject({ collision: { type: "mesh", convexHull: true }, rigidbody: { type: "kinematic" } });
    const staticBox = { ...base, body: "static" as const, mass: 5, shape: { type: "box" as const, size: [2, 4, 6] as [number, number, number] } };
    expect(playcanvasPhysicsData(staticBox)).toMatchObject({ collision: { halfExtents: [1, 2, 3] }, rigidbody: { mass: 0 } });
    expect(babylonPhysicsDescriptor(staticBox)).toMatchObject({ mass: 0, extents: [2, 4, 6], motionType: PhysicsMotionType.STATIC });
  });
});
