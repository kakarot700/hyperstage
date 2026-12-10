/** glTF 2.0 JSON shapes written by the HyperStage exporter (the subset it emits). */
import type { Quat, Vec3 } from "@hyperstage/core";

export const HS_EXTRAS_KEY = "HS_hyperstage";
export const HS_FORMAT_VERSION = "1.0";

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export interface GltfAccessorOut {
  bufferView: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: "SCALAR" | "VEC3" | "VEC4";
  min?: number[];
  max?: number[];
}

export interface GltfBufferViewOut {
  buffer: number;
  byteOffset: number;
  byteLength: number;
  target?: number;
}

export interface GltfMaterialOut {
  name: string;
  pbrMetallicRoughness: { baseColorFactor: [number, number, number, number]; metallicFactor: number; roughnessFactor: number };
  emissiveFactor?: [number, number, number];
  alphaMode?: "BLEND";
  extensions?: { KHR_materials_emissive_strength: { emissiveStrength: number } };
}

export interface GltfPrimitiveOut {
  attributes: { POSITION: number; NORMAL: number };
  indices: number;
  material: number;
  mode: 4;
}

export interface GltfMeshOut {
  name: string;
  primitives: GltfPrimitiveOut[];
}

/** KHR_implicit_shapes shape. */
export type KhrShape =
  | { type: "box"; box: { size: Vec3 } }
  | { type: "sphere"; sphere: { radius: number } }
  | { type: "capsule"; capsule: { height: number; radiusTop: number; radiusBottom: number } }
  | { type: "cylinder"; cylinder: { height: number; radiusTop: number; radiusBottom: number } };

export interface KhrPhysicsMaterial {
  staticFriction: number;
  dynamicFriction: number;
  restitution: number;
}

export interface KhrJointLimit {
  linearAxes?: number[];
  angularAxes?: number[];
  min?: number;
  max?: number;
}

export interface KhrJointDrive {
  type: "linear" | "angular";
  mode: "force";
  axis: number;
  maxForce?: number;
  velocityTarget: number;
  damping: number;
}

export interface KhrPhysicsJoint {
  limits: KhrJointLimit[];
  drives?: KhrJointDrive[];
}

export interface KhrGeometryRef {
  shape?: number;
  node?: number;
  convexHull?: boolean;
}

export interface KhrNodePhysics {
  motion?: { isKinematic?: boolean; mass?: number };
  collider?: { geometry: KhrGeometryRef; physicsMaterial?: number };
  trigger?: { geometry: KhrGeometryRef };
  joint?: { connectedNode: number; joint: number; enableCollision: boolean };
}

export interface GltfNodeOut {
  name: string;
  mesh?: number;
  camera?: number;
  children?: number[];
  translation?: Vec3;
  rotation?: Quat;
  extensions?: { KHR_lights_punctual?: { light: number }; KHR_physics_rigid_bodies?: KhrNodePhysics };
  extras: { [HS_EXTRAS_KEY]: HsNodeExtras };
}

export interface GltfCameraOut {
  name: string;
  type: "perspective";
  perspective: { yfov: number; znear: number; zfar: number };
}

export interface KhrLight {
  name: string;
  type: "point";
  color: [number, number, number];
  intensity: number;
}

export interface GltfAnimationOut {
  name: string;
  channels: { sampler: number; target: { node: number; path: "translation" | "rotation" } }[];
  samplers: { input: number; output: number; interpolation: "LINEAR" | "STEP" }[];
}

/** `extras.HS_hyperstage` on a node. */
export interface HsNodeExtras {
  role: "node" | "instanceChild" | "entity" | "joint" | "jointAnchor";
  id: string;
  kind: string;
  order: number;
  /** World pose as exported; the importer compares against it to pick up DCC edits. */
  pose: { t: Vec3; r: Quat };
  /** Authored SceneNode / GameEntitySpec / JointSpec (JSON), for lossless round-trips. */
  source?: JsonValue;
  prefabChild?: string;
  /** Gameplay-only physics flags with no KHR equivalent. */
  allowTip?: boolean;
  castShadow?: boolean;
  isHero?: boolean;
}

/** `extras.HS_hyperstage` on the glTF root. */
export interface HsRootExtras {
  format: "hyperstage-gltf";
  version: string;
  generator: string;
  /** Optional collections present in the source scene (kept even when empty). */
  present?: string[];
  scene: {
    name: string;
    gravity: Vec3;
    skyColor: string;
    triggers?: JsonValue;
    prefabs?: JsonValue;
    player?: JsonValue;
  };
}

export interface GltfDocumentOut {
  asset: { version: "2.0"; generator: string; copyright?: string };
  extensionsUsed?: string[];
  extensions?: {
    KHR_lights_punctual?: { lights: KhrLight[] };
    KHR_implicit_shapes?: { shapes: KhrShape[] };
    KHR_physics_rigid_bodies?: { physicsMaterials?: KhrPhysicsMaterial[]; physicsJoints?: KhrPhysicsJoint[] };
  };
  scene: 0;
  scenes: { name: string; nodes: number[] }[];
  nodes: GltfNodeOut[];
  meshes?: GltfMeshOut[];
  materials?: GltfMaterialOut[];
  cameras?: GltfCameraOut[];
  animations?: GltfAnimationOut[];
  accessors?: GltfAccessorOut[];
  bufferViews?: GltfBufferViewOut[];
  buffers?: { byteLength: number; uri?: string }[];
  extras: { [HS_EXTRAS_KEY]: HsRootExtras };
}
