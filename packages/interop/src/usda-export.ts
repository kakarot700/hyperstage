/**
 * USD text (.usda) writer: Y-up, metres. Geometry as UsdGeom.Mesh prims (shared shapes are internal
 * references to prototypes under a `class` prim), UsdPreviewSurface materials, UsdPhysics
 * (PhysicsScene, RigidBodyAPI, MassAPI, CollisionAPI / MeshCollisionAPI, PhysicsMaterialAPI, fixed /
 * revolute / prismatic / spherical joints with limits and DriveAPI motors), UsdLux SphereLights and
 * UsdGeom cameras. Gameplay data rides along as `hyperstage:*` custom attributes, and the authored
 * scene is stored on /World as `hyperstage:sceneJson`.
 */
import { hexToLinearRgb } from "@hyperstage/core";
import type { Quat, ResolvedMaterial, SceneAST, TriangleMesh } from "@hyperstage/core";
import { buildInteropModel } from "./model.js";
import type { ImplicitShape, ModelNode, ModelOptions } from "./model.js";
import { INTEROP_VERSION, degToRad, quatNormalize } from "./util.js";

export interface UsdaExportStats {
  prims: number;
  meshes: number;
  prototypes: number;
  rigidBodies: number;
  colliders: number;
  joints: number;
  lights: number;
  cameras: number;
}

export interface UsdaExportResult {
  text: string;
  stats: UsdaExportStats;
}

const VERTICAL_APERTURE_MM = 15.2908;

function num(v: number): string {
  if (!Number.isFinite(v)) return "0";
  const r = Math.round(v * 1e7) / 1e7;
  return Object.is(r, -0) ? "0" : String(r);
}

function tuple(values: readonly number[]): string {
  return `(${values.map(num).join(", ")})`;
}

/** USD quaternions are written (real, i, j, k). */
function quat(q: Quat): string {
  const n = quatNormalize(q);
  return tuple([n[3], n[0], n[1], n[2]]);
}

function str(s: string): string {
  return JSON.stringify(s);
}

function primName(raw: string, taken: Set<string>): string {
  let base = raw.replace(/[^A-Za-z0-9_]/g, "_");
  if (!/^[A-Za-z_]/.test(base)) base = `_${base}`;
  let name = base;
  let i = 2;
  while (taken.has(name)) name = `${base}_${i++}`;
  taken.add(name);
  return name;
}

class Writer {
  private readonly lines: string[] = [];
  private depth = 0;
  line(text: string): void {
    this.lines.push(`${"    ".repeat(this.depth)}${text}`);
  }
  open(header: string, metadata: string[] = []): void {
    if (metadata.length === 0) this.line(header);
    else {
      this.line(`${header} (`);
      this.depth++;
      for (const m of metadata) this.line(m);
      this.depth--;
      this.line(")");
    }
    this.line("{");
    this.depth++;
  }
  close(): void {
    this.depth--;
    this.line("}");
  }
  text(): string {
    return `${this.lines.join("\n")}\n`;
  }
}

function meshBody(w: Writer, mesh: TriangleMesh): void {
  const triangles = mesh.indices.length / 3;
  w.line(`int[] faceVertexCounts = [${new Array<string>(triangles).fill("3").join(", ")}]`);
  w.line(`int[] faceVertexIndices = [${Array.from(mesh.indices).join(", ")}]`);
  const points: string[] = [];
  const normals: string[] = [];
  for (let i = 0; i < mesh.positions.length; i += 3) {
    points.push(tuple([mesh.positions[i] ?? 0, mesh.positions[i + 1] ?? 0, mesh.positions[i + 2] ?? 0]));
    normals.push(tuple([mesh.normals[i] ?? 0, mesh.normals[i + 1] ?? 0, mesh.normals[i + 2] ?? 0]));
  }
  w.line(`point3f[] points = [${points.join(", ")}]`);
  w.line(`normal3f[] normals = [${normals.join(", ")}] (`);
  w.line(`    interpolation = "vertex"`);
  w.line(")");
  w.line(`uniform token subdivisionScheme = "none"`);
  w.line(`uniform token orientation = "rightHanded"`);
}

function approximationOf(shape: ImplicitShape | "mesh", convexHull: boolean): string {
  if (shape === "mesh") return convexHull ? "convexHull" : "none";
  switch (shape.type) {
    case "box":
      return "boundingCube";
    case "sphere":
      return "boundingSphere";
    default:
      return "convexHull";
  }
}

/** Exports a scene as a USD text layer. */
export function exportUsda(scene: SceneAST, options: ModelOptions = {}): UsdaExportResult {
  const model = buildInteropModel(scene, options);
  const stats: UsdaExportStats = { prims: 0, meshes: 0, prototypes: 0, rigidBodies: 0, colliders: 0, joints: 0, lights: 0, cameras: 0 };
  const w = new Writer();
  w.line("#usda 1.0");
  w.line("(");
  w.line(`    defaultPrim = "World"`);
  w.line(`    doc = ${str(`HyperStage ${INTEROP_VERSION} export of ${scene.name}`)}`);
  w.line("    metersPerUnit = 1");
  w.line(`    upAxis = "Y"`);
  w.line(")");
  w.line("");

  // Materials (render + physics) are deduplicated.
  const looks = new Map<string, { name: string; material: ResolvedMaterial }>();
  const physicsMats = new Map<string, { name: string; friction: number; restitution: number }>();
  const lookNames = new Set<string>();
  for (const n of model.nodes) {
    const g = n.geometry;
    if (g === undefined) continue;
    const key = JSON.stringify(g.material);
    if (!looks.has(key)) looks.set(key, { name: primName(`M_${g.material.name}`, lookNames), material: g.material });
    if (g.body.friction !== undefined || g.body.restitution !== undefined) {
      const friction = g.body.friction ?? 0.5;
      const restitution = g.body.restitution ?? 0;
      const pk = `${friction}:${restitution}`;
      if (!physicsMats.has(pk)) physicsMats.set(pk, { name: `PM_${physicsMats.size}`, friction, restitution });
    }
  }

  w.open(`def Xform "World"`, [`kind = "assembly"`]);
  stats.prims++;
  w.line(`custom string hyperstage:sceneJson = ${str(JSON.stringify(scene))}`);
  w.line(`custom string hyperstage:skyColor = ${str(scene.skyColor)}`);

  const g = scene.gravity;
  const magnitude = Math.hypot(g[0], g[1], g[2]);
  w.open(`def PhysicsScene "physicsScene"`);
  stats.prims++;
  w.line(`vector3f physics:gravityDirection = ${tuple(magnitude > 0 ? [g[0] / magnitude, g[1] / magnitude, g[2] / magnitude] : [0, -1, 0])}`);
  w.line(`float physics:gravityMagnitude = ${num(magnitude)}`);
  w.close();

  w.open(`def Scope "Looks"`);
  stats.prims++;
  for (const { name, material } of looks.values()) {
    w.open(`def Material ${str(name)}`);
    w.line(`token outputs:surface.connect = </World/Looks/${name}/PreviewSurface.outputs:surface>`);
    w.open(`def Shader "PreviewSurface"`);
    w.line(`uniform token info:id = "UsdPreviewSurface"`);
    w.line(`color3f inputs:diffuseColor = ${tuple(hexToLinearRgb(material.color))}`);
    w.line(`float inputs:metallic = ${num(material.metalness)}`);
    w.line(`float inputs:roughness = ${num(material.roughness)}`);
    w.line(`float inputs:opacity = ${num(material.opacity)}`);
    if (material.emissiveIntensity > 0 && material.emissive !== "#000000") {
      const [r, gg, b] = hexToLinearRgb(material.emissive);
      w.line(`color3f inputs:emissiveColor = ${tuple([r * material.emissiveIntensity, gg * material.emissiveIntensity, b * material.emissiveIntensity])}`);
    }
    w.line("token outputs:surface");
    w.close();
    w.close();
    stats.prims += 2;
  }
  for (const pm of physicsMats.values()) {
    w.open(`def Material ${str(pm.name)}`, [`prepend apiSchemas = ["PhysicsMaterialAPI"]`]);
    w.line(`float physics:staticFriction = ${num(pm.friction)}`);
    w.line(`float physics:dynamicFriction = ${num(pm.friction)}`);
    w.line(`float physics:restitution = ${num(pm.restitution)}`);
    w.close();
    stats.prims++;
  }
  w.close();

  // Shared geometry prototypes (never rendered: `class` prims), referenced by every mesh prim.
  const used = new Set(model.nodes.filter((n) => n.geometry !== undefined).map((n) => n.geometry?.mesh ?? -1));
  w.open(`class Scope "_prototypes"`);
  stats.prims++;
  for (const index of [...used].sort((a, b) => a - b)) {
    const mesh = model.meshes[index];
    if (mesh === undefined) continue;
    w.open(`def Mesh "G${index}"`);
    meshBody(w, mesh.mesh);
    w.close();
    stats.prototypes++;
    stats.prims++;
  }
  w.close();

  // Prim paths for nodes (joints are written separately under /World/Joints).
  const paths = new Map<number, string>();
  const siblingNames = new Map<number, Set<string>>();
  const nameFor = (index: number, n: ModelNode): string => {
    const set = siblingNames.get(n.parent) ?? new Set<string>(["physicsScene", "Looks", "_prototypes", "Joints"]);
    siblingNames.set(n.parent, set);
    return primName(n.role === "instanceChild" && n.prefabChild !== undefined ? n.prefabChild : n.id, set);
  };

  const writeNode = (index: number, parentPath: string): void => {
    const n = model.nodes[index];
    if (n === undefined || n.role === "joint" || n.role === "jointAnchor") return;
    const name = nameFor(index, n);
    const path = `${parentPath}/${name}`;
    paths.set(index, path);
    const geo = n.geometry;
    const apis: string[] = [];
    if (geo !== undefined && geo.body.body !== "static") {
      apis.push("PhysicsRigidBodyAPI");
      if (geo.body.mass !== undefined) apis.push("PhysicsMassAPI");
    }
    const metadata = apis.length > 0 ? [`prepend apiSchemas = [${apis.map(str).join(", ")}]`] : [];
    let type = "Xform";
    if (n.light !== undefined) type = "SphereLight";
    else if (n.camera !== undefined) type = "Camera";
    w.open(`def ${type} ${str(name)}`, metadata);
    stats.prims++;
    const ops: string[] = [];
    if (n.localT[0] !== 0 || n.localT[1] !== 0 || n.localT[2] !== 0) {
      w.line(`double3 xformOp:translate = ${tuple(n.localT)}`);
      ops.push("xformOp:translate");
    }
    const r = quatNormalize(n.localR);
    if (!(r[0] === 0 && r[1] === 0 && r[2] === 0 && r[3] === 1)) {
      w.line(`quatd xformOp:orient = ${quat(r)}`);
      ops.push("xformOp:orient");
    }
    if (ops.length > 0) w.line(`uniform token[] xformOpOrder = [${ops.map(str).join(", ")}]`);
    w.line(`custom string hyperstage:id = ${str(n.id)}`);
    w.line(`custom string hyperstage:kind = ${str(n.kind)}`);
    if (n.source !== undefined && n.role === "entity") w.line(`custom string hyperstage:entityJson = ${str(JSON.stringify(n.source))}`);
    if (n.trigger !== undefined) w.line(`custom string hyperstage:triggerVolume = ${str(JSON.stringify(n.trigger))}`);

    if (geo !== undefined) {
      if (geo.body.body === "kinematic") w.line("bool physics:kinematicEnabled = 1");
      if (geo.body.mass !== undefined) w.line(`float physics:mass = ${num(geo.body.mass)}`);
      if (geo.body.body !== "static") stats.rigidBodies++;
      const look = looks.get(JSON.stringify(geo.material));
      const meshApis = ["PhysicsCollisionAPI", "PhysicsMeshCollisionAPI", "MaterialBindingAPI"];
      w.open(`def Mesh "geom"`, [`prepend apiSchemas = [${meshApis.map(str).join(", ")}]`, `prepend references = </World/_prototypes/G${geo.mesh}>`]);
      stats.prims++;
      stats.meshes++;
      stats.colliders++;
      w.line(`uniform token physics:approximation = ${str(approximationOf(geo.collider.shape, geo.collider.convexHull))}`);
      if (look !== undefined) w.line(`rel material:binding = </World/Looks/${look.name}>`);
      if (geo.body.friction !== undefined || geo.body.restitution !== undefined) {
        const pm = physicsMats.get(`${geo.body.friction ?? 0.5}:${geo.body.restitution ?? 0}`);
        if (pm !== undefined) w.line(`rel material:binding:physics = </World/Looks/${pm.name}>`);
      }
      w.close();
    }
    if (n.light !== undefined) {
      const [lr, lg, lb] = hexToLinearRgb(n.light.color ?? "#ffffff");
      w.line(`float inputs:intensity = ${num(n.light.intensity)}`);
      w.line(`color3f inputs:color = ${tuple([lr, lg, lb])}`);
      w.line("float inputs:radius = 0.05");
      w.line("bool treatAsPoint = 1");
      if (n.light.castShadow !== undefined) w.line(`custom bool hyperstage:castShadow = ${n.light.castShadow ? 1 : 0}`);
      stats.lights++;
    }
    if (n.camera !== undefined) {
      const fov = degToRad(n.camera.fov ?? 50);
      w.line(`float focalLength = ${num(VERTICAL_APERTURE_MM / 2 / Math.tan(fov / 2))}`);
      w.line(`float verticalAperture = ${num(VERTICAL_APERTURE_MM)}`);
      w.line(`float horizontalAperture = ${num(VERTICAL_APERTURE_MM * (16 / 9))}`);
      w.line("float2 clippingRange = (0.05, 5000)");
      w.line(`token projection = "perspective"`);
      if (n.camera.isHero === true) w.line("custom bool hyperstage:isHero = 1");
      stats.cameras++;
    }
    for (const child of n.children) writeNode(child, path);
    w.close();
  };

  model.nodes.forEach((n, i) => {
    if (n.parent < 0) writeNode(i, "/World");
  });

  const joints = model.nodes.map((n, i) => ({ n, i })).filter(({ n }) => n.role === "joint");
  if (joints.length > 0) {
    w.open(`def Scope "Joints"`);
    stats.prims++;
    const jointNames = new Set<string>();
    for (const { n } of joints) {
      const spec = n.source;
      const anchor = n.connected === undefined ? undefined : model.nodes[n.connected];
      if (spec === undefined || !("bodyA" in spec) || anchor === undefined) continue;
      const body0 = paths.get(n.parent);
      const body1 = paths.get(anchor.parent);
      if (body0 === undefined || body1 === undefined) continue;
      const type = { fixed: "PhysicsFixedJoint", revolute: "PhysicsRevoluteJoint", prismatic: "PhysicsPrismaticJoint", spherical: "PhysicsSphericalJoint" }[spec.type];
      const drive = (spec.type === "revolute" || spec.type === "prismatic") && spec.motorVelocity !== undefined ? (spec.type === "revolute" ? "angular" : "linear") : undefined;
      w.open(`def ${type} ${str(primName(spec.id, jointNames))}`, drive === undefined ? [] : [`prepend apiSchemas = ["PhysicsDriveAPI:${drive}"]`]);
      stats.prims++;
      stats.joints++;
      w.line(`rel physics:body0 = <${body0}>`);
      w.line(`rel physics:body1 = <${body1}>`);
      w.line(`point3f physics:localPos0 = ${tuple(n.localT)}`);
      w.line(`quatf physics:localRot0 = ${quat(n.localR)}`);
      w.line(`point3f physics:localPos1 = ${tuple(anchor.localT)}`);
      w.line(`quatf physics:localRot1 = ${quat(anchor.localR)}`);
      w.line(`custom string hyperstage:id = ${str(spec.id)}`);
      if (spec.type === "revolute") {
        w.line(`uniform token physics:axis = "X"`);
        if (spec.limitsDeg !== undefined) {
          w.line(`float physics:lowerLimit = ${num(spec.limitsDeg[0])}`);
          w.line(`float physics:upperLimit = ${num(spec.limitsDeg[1])}`);
        }
      } else if (spec.type === "prismatic") {
        w.line(`uniform token physics:axis = "X"`);
        if (spec.limits !== undefined) {
          w.line(`float physics:lowerLimit = ${num(spec.limits[0])}`);
          w.line(`float physics:upperLimit = ${num(spec.limits[1])}`);
        }
      }
      if (drive !== undefined && (spec.type === "revolute" || spec.type === "prismatic") && spec.motorVelocity !== undefined) {
        // UsdPhysics angular drives take degrees per second.
        const velocity = drive === "angular" ? (spec.motorVelocity * 180) / Math.PI : spec.motorVelocity;
        w.line(`uniform token drive:${drive}:physics:type = "force"`);
        w.line(`float drive:${drive}:physics:targetVelocity = ${num(velocity)}`);
        w.line(`float drive:${drive}:physics:damping = 1`);
        if (spec.motorMaxForce !== undefined) w.line(`float drive:${drive}:physics:maxForce = ${num(spec.motorMaxForce)}`);
      }
      w.close();
    }
    w.close();
  }
  w.close();
  return { text: w.text(), stats };
}
