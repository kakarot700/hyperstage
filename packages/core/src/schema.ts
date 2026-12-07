import { z } from "zod";
import { MATERIAL_PRESET_NAMES } from "./materials.js";
import type { MaterialInput, MaterialPresetName } from "./materials.js";

export type { MaterialInput, MaterialPresetName } from "./materials.js";

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];
export type AnchorFace = "top" | "bottom" | "north" | "south" | "east" | "west";
export type BodyKind = "static" | "dynamic" | "kinematic";

export interface SnapRule {
  target: string;
  face: AnchorFace;
  align?: "center" | "min" | "max";
  offset?: Vec3;
}

export interface MaterialSpec {
  color: string;
  metalness?: number;
  roughness?: number;
  opacity?: number;
  /** Emissive colour (#rgb / #rrggbb). */
  emissive?: string;
  /** Emissive strength multiplier (>= 0); defaults to 1 when `emissive` is set. */
  emissiveIntensity?: number;
}

export interface PhysicsSpec {
  body: BodyKind;
  mass?: number;
  restitution?: number;
  friction?: number;
  allowTip?: boolean;
}

export interface SceneNodeBase {
  id: string;
  position?: Vec3;
  rotationDeg?: Vec3;
  snapTo?: SnapRule;
  /** Preset name (e.g. "brushed-metal") or a custom PBR object. */
  material?: MaterialInput;
  physics?: PhysicsSpec;
}

export type BoxShape = { kind: "box"; size: Vec3 };
export type SphereShape = { kind: "sphere"; radius: number };
export type CylinderShape = { kind: "cylinder"; radiusTop: number; radiusBottom: number; height: number };
export type RampShape = { kind: "ramp"; size: Vec3; angleDeg: number };
/** Capsule along local Y. `height` is the total tip-to-tip extent and must be >= 2 * radius. */
export type CapsuleShape = { kind: "capsule"; radius: number; height: number };
/** Torus lying in the local XZ plane (axis = local Y). `radius` is ring centre radius, `tube` the tube radius (< radius). */
export type TorusShape = { kind: "torus"; radius: number; tube: number };
/** External glTF model. Bounds always come from `fallbackSize * scale`; nothing is fetched. */
export type GltfShape = { kind: "gltf"; url: string; scale?: Vec3; fallbackSize: Vec3 };
export type CsgOperation = "union" | "subtract" | "intersect";
/** Constructive solid geometry: `base` (op) `tool`, both placed in the CSG node's local frame. */
export type CsgShape = { kind: "csg"; operation: CsgOperation; base: GeometrySpec; tool: GeometrySpec };

/**
 * v3 procedural heightmap. `size` = [width (X), maxHeight (Y), depth (Z)]; the node position is the
 * centre of its bounding box. Heights come from seeded value-noise fBm (`roughness` in [0, 1] is the
 * octave persistence). `resolution` is the number of grid cells per side (4..128, default 32).
 */
export type TerrainShape = { kind: "terrain"; size: Vec3; seed: number; roughness: number; resolution?: number };

export type ShapeSpec = BoxShape | SphereShape | CylinderShape | RampShape | CapsuleShape | TorusShape | GltfShape | CsgShape | TerrainShape;

/** Local placement of a CSG operand inside its parent CSG frame. */
export interface PlacementSpec {
  position?: Vec3;
  rotationDeg?: Vec3;
}

/** A solid shape (any geometry kind) with optional local placement; used for CSG operands. */
export type GeometrySpec = ShapeSpec & PlacementSpec;

export type BoxNode = SceneNodeBase & BoxShape;
export type SphereNode = SceneNodeBase & SphereShape;
export type CylinderNode = SceneNodeBase & CylinderShape;
export type RampNode = SceneNodeBase & RampShape;
export type CapsuleNode = SceneNodeBase & CapsuleShape;
export type TorusNode = SceneNodeBase & TorusShape;
export type GltfNode = SceneNodeBase & GltfShape;
export type CsgNode = SceneNodeBase & CsgShape;
export type TerrainNode = SceneNodeBase & TerrainShape;
export type CameraNode = {
  kind: "camera";
  id: string;
  position: Vec3;
  target: Vec3;
  fov?: number;
  isHero?: boolean;
};
export type LightNode = {
  kind: "light";
  id: string;
  position: Vec3;
  intensity: number;
  color?: string;
  castShadow?: boolean;
};
export type SpawnNode = { kind: "spawn"; id: string; position: Vec3 };
export type GoalNode = {
  kind: "goal";
  id: string;
  position: Vec3;
  radius: number;
  /** v3: number of key pickups the player must hold before the goal completes the level. */
  requiredKeys?: number;
};

export type GeometryNode =
  | BoxNode
  | SphereNode
  | CylinderNode
  | RampNode
  | CapsuleNode
  | TorusNode
  | GltfNode
  | CsgNode
  | TerrainNode;

/** Per-child overrides applied when a prefab is instantiated (keyed by prefab child id). */
export interface InstanceOverride {
  material?: MaterialInput;
  physics?: PhysicsSpec;
}

/**
 * v3 prefab instance. Expanded by `expandPrefabs` / `resolveScene` into the prefab's nodes with ids
 * `<instanceId>.<childId>`, transformed by the instance `position` / `rotationDeg`. An instance-level
 * `snapTo` snaps the prefab's first geometry node; the remaining children keep their relative layout.
 */
export type InstanceNode = {
  kind: "instance";
  id: string;
  prefab: string;
  position?: Vec3;
  rotationDeg?: Vec3;
  snapTo?: SnapRule;
  overrides?: Record<string, InstanceOverride>;
};

export type SceneNode = GeometryNode | CameraNode | LightNode | SpawnNode | GoalNode | InstanceNode;

export type JointType = "fixed" | "revolute" | "prismatic" | "spherical";

interface JointBase {
  id: string;
  bodyA: string;
  bodyB: string;
  /** Anchor in bodyA's local frame (metres). */
  anchorA: Vec3;
  /** Anchor in bodyB's local frame (metres). */
  anchorB: Vec3;
}

export type FixedJoint = JointBase & { type: "fixed" };
export type RevoluteJoint = JointBase & {
  type: "revolute";
  /** Hinge axis in bodyA's local frame (non-zero). */
  axis: Vec3;
  limitsDeg?: [number, number];
  /** Target angular velocity (rad/s) of the motor. */
  motorVelocity?: number;
  motorMaxForce?: number;
};
export type PrismaticJoint = JointBase & {
  type: "prismatic";
  /** Slide axis in bodyA's local frame (non-zero). */
  axis: Vec3;
  /** Translation limits in metres. */
  limits?: [number, number];
  /** Target linear velocity (m/s) of the motor. */
  motorVelocity?: number;
  motorMaxForce?: number;
};
export type SphericalJoint = JointBase & { type: "spherical" };
export type JointSpec = FixedJoint | RevoluteJoint | PrismaticJoint | SphericalJoint;

export type TriggerAction = "enable_motor" | "unlock_goal" | "impulse";

export interface TriggerSpec {
  id: string;
  /** Geometry or goal node whose volume fires the trigger when a dynamic body enters it. */
  onEnterNodeId: string;
  action: TriggerAction;
  /** enable_motor: a revolute/prismatic joint id; unlock_goal: a goal node id; impulse: a dynamic geometry node id. */
  targetId: string;
  /** enable_motor: motor velocity override (number); impulse: impulse vector in N*s (Vec3); unlock_goal: unused. */
  value?: number | Vec3;
}

export type CameraMode = "third-person" | "first-person" | "isometric";

export interface WeaponSpec {
  cooldownMs: number;
  damage: number;
  projectileSpeed: number;
}

/** v3 player controller config. */
export interface PlayerSpec {
  /** Id of the spawn node the player starts at. */
  spawnId: string;
  /** Ground speed in m/s. */
  speed: number;
  /** Upward velocity change (m/s) applied on jump. */
  jumpImpulse: number;
  maxHp: number;
  cameraMode: CameraMode;
  weapon?: WeaponSpec;
  /** Character capsule radius (default 0.35 m). */
  radius?: number;
  /** Character capsule total height (default 1.7 m). */
  height?: number;
}

export type EnemyBehavior = "patrol" | "chase" | "turret";
export type PickupItem = "health" | "coin" | "key";

/** Autonomous enemy agent. `position` is the centre of its body sphere. */
export interface EnemyEntity {
  kind: "enemy";
  id: string;
  position: Vec3;
  behavior: EnemyBehavior;
  patrolRadius: number;
  aggroRadius: number;
  speed: number;
  maxHp: number;
  /** Damage per contact hit (patrol/chase) or per projectile (turret). */
  damage: number;
  /** Pickup entity id revealed at the enemy's position when it is defeated. */
  dropItemId?: string;
  /** Body sphere radius (default 0.5 m). */
  radius?: number;
}

export interface PickupEntity {
  kind: "pickup";
  id: string;
  position: Vec3;
  item: PickupItem;
  /** health: HP restored, coin: score, key: keys granted (default 1 for key, 25 health, 10 coin). */
  value?: number;
  /** Collection radius (default 0.6 m). */
  radius?: number;
}

export interface CheckpointEntity {
  kind: "checkpoint";
  id: string;
  position: Vec3;
  radius: number;
}

/** Axis-aligned damage volume (lava, spikes) centred on `position`. */
export interface HazardEntity {
  kind: "hazard";
  id: string;
  position: Vec3;
  size: Vec3;
  damagePerSecond: number;
}

/** Hinge motion of an opening door: rotate about `axis` through world `pivot` by `angleDeg`. */
export interface DoorHinge {
  pivot: Vec3;
  axis: Vec3;
  angleDeg: number;
}

/**
 * Locked door bound to a static geometry node. The node's authored pose is the closed pose; once the
 * player holds `requiredKeys` keys the door moves to its open pose (hinge rotation then `slide`)
 * over `openSeconds`.
 */
export interface DoorEntity {
  kind: "door";
  id: string;
  nodeId: string;
  requiredKeys: number;
  hinge?: DoorHinge;
  slide?: Vec3;
  openSeconds?: number;
}

export type GameEntitySpec = EnemyEntity | PickupEntity | CheckpointEntity | HazardEntity | DoorEntity;

export interface SceneAST {
  name: string;
  gravity: Vec3;
  skyColor: string;
  nodes: SceneNode[];
  joints?: JointSpec[];
  triggers?: TriggerSpec[];
  /** v3: reusable node groups instantiated by `instance` nodes. */
  prefabs?: Record<string, SceneNode[]>;
  /** v3: playable character config. */
  player?: PlayerSpec;
  /** v3: enemies, pickups, checkpoints, hazards and doors. */
  entities?: GameEntitySpec[];
}

export const GEOMETRY_KINDS = ["box", "sphere", "cylinder", "ramp", "capsule", "torus", "gltf", "csg", "terrain"] as const;
export type GeometryKind = (typeof GEOMETRY_KINDS)[number];
const GEOMETRY_KINDS_LIST: readonly string[] = ["box", "sphere", "cylinder", "ramp", "capsule", "torus", "gltf", "csg", "terrain"];

const finite = z.number().finite();
const positive = z.number().finite().positive();
const nodeId = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_.:-]+$/, "node ids may only contain letters, digits, '_', '.', ':' and '-'");
const colorString = z
  .string()
  .regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, "colors must be #rgb or #rrggbb hex strings");

export const Vec3Schema: z.ZodType<Vec3> = z.tuple([finite, finite, finite]);
export const AnchorFaceSchema: z.ZodType<AnchorFace> = z.enum([
  "top",
  "bottom",
  "north",
  "south",
  "east",
  "west",
]);
export const BodyKindSchema: z.ZodType<BodyKind> = z.enum(["static", "dynamic", "kinematic"]);

export const SnapRuleSchema: z.ZodType<SnapRule> = z.strictObject({
  target: nodeId,
  face: AnchorFaceSchema,
  align: z.enum(["center", "min", "max"]).optional(),
  offset: Vec3Schema.optional(),
});

export const MaterialSpecSchema: z.ZodType<MaterialSpec> = z.strictObject({
  color: colorString,
  metalness: z.number().min(0).max(1).optional(),
  roughness: z.number().min(0).max(1).optional(),
  opacity: z.number().min(0).max(1).optional(),
  emissive: colorString.optional(),
  emissiveIntensity: z.number().finite().min(0).max(100).optional(),
});

export const MaterialPresetNameSchema: z.ZodType<MaterialPresetName> = z.enum(MATERIAL_PRESET_NAMES);
export const MaterialInputSchema: z.ZodType<MaterialInput> = z.union([MaterialPresetNameSchema, MaterialSpecSchema]);

export const PhysicsSpecSchema: z.ZodType<PhysicsSpec> = z.strictObject({
  body: BodyKindSchema,
  mass: positive.optional(),
  restitution: z.number().min(0).max(2).optional(),
  friction: z.number().min(0).max(10).optional(),
  allowTip: z.boolean().optional(),
});

const baseShape = {
  id: nodeId,
  position: Vec3Schema.optional(),
  rotationDeg: Vec3Schema.optional(),
  snapTo: SnapRuleSchema.optional(),
  material: MaterialInputSchema.optional(),
  physics: PhysicsSpecSchema.optional(),
};

const positiveVec3 = z.tuple([positive, positive, positive]);
const boxFields = { kind: z.literal("box"), size: positiveVec3 };
const sphereFields = { kind: z.literal("sphere"), radius: positive };
const cylinderFields = { kind: z.literal("cylinder"), radiusTop: positive, radiusBottom: positive, height: positive };
const rampFields = { kind: z.literal("ramp"), size: positiveVec3, angleDeg: z.number().min(-89).max(89) };
const capsuleFields = { kind: z.literal("capsule"), radius: positive, height: positive };
const torusFields = { kind: z.literal("torus"), radius: positive, tube: positive };
const gltfFields = {
  kind: z.literal("gltf"),
  url: z.string().min(1).max(2048),
  scale: positiveVec3.optional(),
  fallbackSize: positiveVec3,
};
const terrainFields = {
  kind: z.literal("terrain"),
  size: positiveVec3,
  seed: z.number().int().min(0).max(2147483647),
  roughness: z.number().min(0).max(1),
  resolution: z.number().int().min(4).max(128).optional(),
};
export const CsgOperationSchema: z.ZodType<CsgOperation> = z.enum(["union", "subtract", "intersect"]);
const placementShape = { position: Vec3Schema.optional(), rotationDeg: Vec3Schema.optional() };

export const GeometrySpecSchema: z.ZodType<GeometrySpec> = z.lazy(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({ ...placementShape, ...boxFields }),
    z.strictObject({ ...placementShape, ...sphereFields }),
    z.strictObject({ ...placementShape, ...cylinderFields }),
    z.strictObject({ ...placementShape, ...rampFields }),
    z.strictObject({ ...placementShape, ...capsuleFields }),
    z.strictObject({ ...placementShape, ...torusFields }),
    z.strictObject({ ...placementShape, ...gltfFields }),
    z.strictObject({
      ...placementShape,
      kind: z.literal("csg"),
      operation: CsgOperationSchema,
      base: GeometrySpecSchema,
      tool: GeometrySpecSchema,
    }),
  ]),
);

export const BoxNodeSchema = z.strictObject({ ...baseShape, ...boxFields });
export const SphereNodeSchema = z.strictObject({ ...baseShape, ...sphereFields });
export const CylinderNodeSchema = z.strictObject({ ...baseShape, ...cylinderFields });
export const RampNodeSchema = z.strictObject({ ...baseShape, ...rampFields });
export const CapsuleNodeSchema = z.strictObject({ ...baseShape, ...capsuleFields });
export const TorusNodeSchema = z.strictObject({ ...baseShape, ...torusFields });
export const GltfNodeSchema = z.strictObject({ ...baseShape, ...gltfFields });
export const CsgNodeSchema = z.strictObject({
  ...baseShape,
  kind: z.literal("csg"),
  operation: CsgOperationSchema,
  base: GeometrySpecSchema,
  tool: GeometrySpecSchema,
});
export const TerrainNodeSchema = z.strictObject({ ...baseShape, ...terrainFields });
export const CameraNodeSchema = z.strictObject({
  kind: z.literal("camera"),
  id: nodeId,
  position: Vec3Schema,
  target: Vec3Schema,
  fov: z.number().min(5).max(170).optional(),
  isHero: z.boolean().optional(),
});
export const LightNodeSchema = z.strictObject({
  kind: z.literal("light"),
  id: nodeId,
  position: Vec3Schema,
  intensity: z.number().min(0),
  color: colorString.optional(),
  castShadow: z.boolean().optional(),
});
export const SpawnNodeSchema = z.strictObject({
  kind: z.literal("spawn"),
  id: nodeId,
  position: Vec3Schema,
});
export const GoalNodeSchema = z.strictObject({
  kind: z.literal("goal"),
  id: nodeId,
  position: Vec3Schema,
  radius: positive,
  requiredKeys: z.number().int().min(0).max(1000).optional(),
});
export const InstanceOverrideSchema: z.ZodType<InstanceOverride> = z.strictObject({
  material: MaterialInputSchema.optional(),
  physics: PhysicsSpecSchema.optional(),
});
export const InstanceNodeSchema = z.strictObject({
  kind: z.literal("instance"),
  id: nodeId,
  prefab: z.string().min(1).max(128),
  position: Vec3Schema.optional(),
  rotationDeg: Vec3Schema.optional(),
  snapTo: SnapRuleSchema.optional(),
  overrides: z.record(nodeId, InstanceOverrideSchema).optional(),
});

export const SceneNodeSchema: z.ZodType<SceneNode> = z.discriminatedUnion("kind", [
  BoxNodeSchema,
  SphereNodeSchema,
  CylinderNodeSchema,
  RampNodeSchema,
  CapsuleNodeSchema,
  TorusNodeSchema,
  GltfNodeSchema,
  CsgNodeSchema,
  CameraNodeSchema,
  LightNodeSchema,
  SpawnNodeSchema,
  GoalNodeSchema,
  TerrainNodeSchema,
  InstanceNodeSchema,
]);

const nonNegative = z.number().finite().min(0);
export const CameraModeSchema: z.ZodType<CameraMode> = z.enum(["third-person", "first-person", "isometric"]);
export const WeaponSpecSchema: z.ZodType<WeaponSpec> = z.strictObject({
  cooldownMs: z.number().finite().min(16).max(60000),
  damage: positive,
  projectileSpeed: positive,
});
export const PlayerSpecSchema: z.ZodType<PlayerSpec> = z.strictObject({
  spawnId: nodeId,
  speed: positive,
  jumpImpulse: nonNegative,
  maxHp: positive,
  cameraMode: CameraModeSchema,
  weapon: WeaponSpecSchema.optional(),
  radius: positive.optional(),
  height: positive.optional(),
});
export const GameEntitySpecSchema: z.ZodType<GameEntitySpec> = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("enemy"),
    id: nodeId,
    position: Vec3Schema,
    behavior: z.enum(["patrol", "chase", "turret"]),
    patrolRadius: nonNegative,
    aggroRadius: nonNegative,
    speed: nonNegative,
    maxHp: positive,
    damage: nonNegative,
    dropItemId: nodeId.optional(),
    radius: positive.optional(),
  }),
  z.strictObject({
    kind: z.literal("pickup"),
    id: nodeId,
    position: Vec3Schema,
    item: z.enum(["health", "coin", "key"]),
    value: positive.optional(),
    radius: positive.optional(),
  }),
  z.strictObject({ kind: z.literal("checkpoint"), id: nodeId, position: Vec3Schema, radius: positive }),
  z.strictObject({ kind: z.literal("hazard"), id: nodeId, position: Vec3Schema, size: positiveVec3, damagePerSecond: nonNegative }),
  z.strictObject({
    kind: z.literal("door"),
    id: nodeId,
    nodeId,
    requiredKeys: z.number().int().min(0).max(1000),
    hinge: z.strictObject({ pivot: Vec3Schema, axis: Vec3Schema, angleDeg: z.number().min(-360).max(360) }).optional(),
    slide: Vec3Schema.optional(),
    openSeconds: positive.optional(),
  }),
]);

const jointBaseShape = { id: nodeId, bodyA: nodeId, bodyB: nodeId, anchorA: Vec3Schema, anchorB: Vec3Schema };
const range = z.tuple([finite, finite]);
const motorShape = { motorVelocity: finite.optional(), motorMaxForce: z.number().finite().min(0).optional() };

export const JointSpecSchema: z.ZodType<JointSpec> = z.discriminatedUnion("type", [
  z.strictObject({ ...jointBaseShape, type: z.literal("fixed") }),
  z.strictObject({
    ...jointBaseShape,
    type: z.literal("revolute"),
    axis: Vec3Schema,
    limitsDeg: z.tuple([z.number().min(-360).max(360), z.number().min(-360).max(360)]).optional(),
    ...motorShape,
  }),
  z.strictObject({ ...jointBaseShape, type: z.literal("prismatic"), axis: Vec3Schema, limits: range.optional(), ...motorShape }),
  z.strictObject({ ...jointBaseShape, type: z.literal("spherical") }),
]);

export const TriggerSpecSchema: z.ZodType<TriggerSpec> = z.strictObject({
  id: nodeId,
  onEnterNodeId: nodeId,
  action: z.enum(["enable_motor", "unlock_goal", "impulse"]),
  targetId: nodeId,
  value: z.union([finite, Vec3Schema]).optional(),
});

/** Maximum nesting depth of CSG operands (keeps mesh builds bounded). */
export const MAX_CSG_DEPTH = 6;

type IssueSink = (path: (string | number)[], message: string) => void;

function checkShape(spec: ShapeSpec, path: (string | number)[], depth: number, report: IssueSink): void {
  switch (spec.kind) {
    case "capsule":
      if (spec.height < 2 * spec.radius) {
        report([...path, "height"], `capsule height ${spec.height} must be >= 2 * radius (${2 * spec.radius})`);
      }
      return;
    case "torus":
      if (spec.tube >= spec.radius) {
        report([...path, "tube"], `torus tube ${spec.tube} must be smaller than radius ${spec.radius}`);
      }
      return;
    case "csg":
      if (depth >= MAX_CSG_DEPTH) {
        report(path, `csg nesting deeper than ${MAX_CSG_DEPTH} levels`);
        return;
      }
      checkShape(spec.base, [...path, "base"], depth + 1, report);
      checkShape(spec.tool, [...path, "tool"], depth + 1, report);
      return;
    default:
      return;
  }
}

function checkTerrain(node: TerrainNode, path: (string | number)[], report: IssueSink): void {
  if (node.rotationDeg !== undefined && node.rotationDeg.some((v) => v !== 0)) {
    report([...path, "rotationDeg"], `terrain "${node.id}" cannot be rotated (heightfields are always Y-up and axis-aligned)`);
  }
  if (node.physics !== undefined && node.physics.body !== "static") {
    report([...path, "physics", "body"], `terrain "${node.id}" must be a static body`);
  }
}

const PREFAB_CHILD_KINDS: ReadonlySet<string> = new Set<string>([...GEOMETRY_KINDS_LIST, "light"]);

function checkPrefabs(scene: SceneAST, report: IssueSink): void {
  const prefabs = scene.prefabs ?? {};
  for (const [name, children] of Object.entries(prefabs)) {
    const ids = new Set<string>();
    let geometry = 0;
    children.forEach((child, index) => {
      const path = ["prefabs", name, index];
      if (!PREFAB_CHILD_KINDS.has(child.kind)) {
        report([...path, "kind"], `prefab "${name}" child "${child.id}" is a ${child.kind} node; prefabs may only contain geometry and light nodes`);
      }
      if (ids.has(child.id)) report([...path, "id"], `duplicate id "${child.id}" in prefab "${name}"`);
      ids.add(child.id);
      if (isGeometryNode(child)) {
        geometry++;
        const target = child.snapTo?.target;
        if (target !== undefined && !children.some((c) => c.id === target && isGeometryNode(c))) {
          report([...path, "snapTo", "target"], `prefab "${name}" child "${child.id}" snaps to "${target}", which is not a geometry node in the prefab`);
        }
        if (child.kind === "terrain") report([...path, "kind"], `prefab "${name}" cannot contain terrain`);
        else checkShape(child, path, 0, report);
      }
    });
    if (geometry === 0) report(["prefabs", name], `prefab "${name}" has no geometry nodes`);
  }
  scene.nodes.forEach((node, index) => {
    if (node.kind !== "instance") return;
    const children = prefabs[node.prefab];
    if (children === undefined) {
      report(["nodes", index, "prefab"], `instance "${node.id}" references unknown prefab "${node.prefab}"`);
      return;
    }
    for (const key of Object.keys(node.overrides ?? {})) {
      if (!children.some((c) => c.id === key)) report(["nodes", index, "overrides", key], `instance "${node.id}" overrides unknown prefab child "${key}"`);
    }
  });
}

/** Nodes produced by instance expansion (ids `<instanceId>.<childId>`); used for id validation only. */
function expandedPrefabNodes(scene: SceneAST): SceneNode[] {
  const out: SceneNode[] = [];
  for (const node of scene.nodes) {
    if (node.kind !== "instance") continue;
    for (const child of scene.prefabs?.[node.prefab] ?? []) out.push({ ...child, id: `${node.id}.${child.id}` } as SceneNode);
  }
  return out;
}

function checkGameplay(scene: SceneAST, nodesById: Map<string, SceneNode>, seen: Set<string>, report: IssueSink): void {
  const entities = scene.entities ?? [];
  const pickups = new Map<string, PickupEntity>();
  let keyTotal = 0;
  for (const entity of entities) {
    if (entity.kind === "pickup") {
      pickups.set(entity.id, entity);
      if (entity.item === "key") keyTotal += Math.round(entity.value ?? 1);
    }
  }
  const dropTargets = new Set<string>();
  let maxRequired = 0;
  entities.forEach((entity, index) => {
    const path = ["entities", index];
    if (seen.has(entity.id)) report([...path, "id"], `duplicate id "${entity.id}" (entity ids share the node/joint/trigger id namespace)`);
    seen.add(entity.id);
    switch (entity.kind) {
      case "enemy":
        if (entity.dropItemId !== undefined) {
          if (!pickups.has(entity.dropItemId)) report([...path, "dropItemId"], `enemy "${entity.id}" dropItemId "${entity.dropItemId}" is not a pickup entity`);
          else if (dropTargets.has(entity.dropItemId)) report([...path, "dropItemId"], `pickup "${entity.dropItemId}" is dropped by more than one enemy`);
          dropTargets.add(entity.dropItemId);
        }
        if (entity.behavior !== "turret" && entity.speed <= 0) report([...path, "speed"], `${entity.behavior} enemy "${entity.id}" needs speed > 0`);
        break;
      case "door": {
        const node = nodesById.get(entity.nodeId);
        if (node === undefined || !isGeometryNode(node)) report([...path, "nodeId"], `door "${entity.id}" nodeId "${entity.nodeId}" is not a geometry node`);
        else if (node.kind === "terrain") report([...path, "nodeId"], `door "${entity.id}" cannot be bound to terrain`);
        else if (bodyKindOf(node) === "dynamic") report([...path, "nodeId"], `door "${entity.id}" node "${entity.nodeId}" must not be a dynamic body`);
        if (entity.hinge !== undefined && isZeroVec(entity.hinge.axis)) report([...path, "hinge", "axis"], `door "${entity.id}" hinge axis must be non-zero`);
        if (entity.hinge === undefined && entity.slide === undefined) report(path, `door "${entity.id}" needs a hinge or a slide to open`);
        maxRequired = Math.max(maxRequired, entity.requiredKeys);
        break;
      }
      default:
        break;
    }
  });
  for (const node of scene.nodes) if (node.kind === "goal") maxRequired = Math.max(maxRequired, node.requiredKeys ?? 0);
  if (maxRequired > keyTotal) {
    report(["entities"], `a door or goal requires ${maxRequired} keys but the level only contains ${keyTotal} key pickups`);
  }
  if (scene.player !== undefined) {
    const spawn = nodesById.get(scene.player.spawnId);
    if (spawn === undefined || spawn.kind !== "spawn") report(["player", "spawnId"], `player spawnId "${scene.player.spawnId}" is not a spawn node`);
    const radius = scene.player.radius ?? 0.35;
    const height = scene.player.height ?? 1.7;
    if (height < 2 * radius) report(["player", "height"], `player height ${height} must be >= 2 * radius (${2 * radius})`);
  }
}

function isZeroVec(v: Vec3): boolean {
  return Math.hypot(v[0], v[1], v[2]) < 1e-9;
}

export const SceneASTSchema: z.ZodType<SceneAST> = z
  .strictObject({
    name: z.string().min(1).max(200),
    gravity: Vec3Schema,
    skyColor: colorString,
    nodes: z.array(SceneNodeSchema).max(2000),
    joints: z.array(JointSpecSchema).max(500).optional(),
    triggers: z.array(TriggerSpecSchema).max(500).optional(),
    prefabs: z.record(z.string().min(1).max(128), z.array(SceneNodeSchema).min(1).max(500)).optional(),
    player: PlayerSpecSchema.optional(),
    entities: z.array(GameEntitySpecSchema).max(2000).optional(),
  })
  .superRefine((scene, ctx) => {
    const report: IssueSink = (path, message) => ctx.addIssue({ code: "custom", path, message });
    const seen = new Set<string>();
    const nodesById = new Map<string, SceneNode>();
    checkPrefabs(scene, report);
    // Ids produced by prefab expansion are addressable by snapTo, joints, triggers and doors.
    for (const node of expandedPrefabNodes(scene)) nodesById.set(node.id, node);
    for (const id of nodesById.keys()) seen.add(id);
    scene.nodes.forEach((node, index) => {
      if (seen.has(node.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["nodes", index, "id"],
          message: `duplicate node id "${node.id}"`,
        });
      }
      seen.add(node.id);
      nodesById.set(node.id, node);
    });
    scene.nodes.forEach((node, index) => {
      if (isGeometryNode(node) && node.snapTo !== undefined) {
        if (!seen.has(node.snapTo.target)) {
          ctx.addIssue({
            code: "custom",
            path: ["nodes", index, "snapTo", "target"],
            message: `snapTo target "${node.snapTo.target}" does not exist`,
          });
        } else if (node.snapTo.target === node.id) {
          ctx.addIssue({
            code: "custom",
            path: ["nodes", index, "snapTo", "target"],
            message: `node "${node.id}" cannot snap to itself`,
          });
        }
      }
      if (isGeometryNode(node)) checkShape(node, ["nodes", index], 0, report);
      if (node.kind === "terrain") checkTerrain(node, ["nodes", index], report);
      if (node.kind === "instance" && node.snapTo !== undefined) {
        if (!seen.has(node.snapTo.target)) report(["nodes", index, "snapTo", "target"], `snapTo target "${node.snapTo.target}" does not exist`);
        else if (node.snapTo.target === node.id || node.snapTo.target.startsWith(`${node.id}.`)) {
          report(["nodes", index, "snapTo", "target"], `instance "${node.id}" cannot snap to itself`);
        }
      }
    });

    const jointsById = new Map<string, JointSpec>();
    (scene.joints ?? []).forEach((joint, index) => {
      const path = ["joints", index];
      if (seen.has(joint.id)) report([...path, "id"], `duplicate id "${joint.id}" (joint ids share the node/trigger id namespace)`);
      seen.add(joint.id);
      jointsById.set(joint.id, joint);
      const bodies: ["bodyA" | "bodyB", string][] = [
        ["bodyA", joint.bodyA],
        ["bodyB", joint.bodyB],
      ];
      let validBodies = 0;
      for (const [key, ref] of bodies) {
        const body = nodesById.get(ref);
        if (body === undefined) {
          report([...path, key], `joint "${joint.id}" ${key} "${ref}" does not exist`);
        } else if (!isGeometryNode(body)) {
          report([...path, key], `joint "${joint.id}" ${key} "${ref}" is a ${body.kind} node, not a geometry body`);
        } else {
          validBodies++;
        }
      }
      if (joint.bodyA === joint.bodyB) {
        report([...path, "bodyB"], `joint "${joint.id}" cannot connect body "${joint.bodyA}" to itself`);
      } else if (validBodies === 2) {
        const a = nodesById.get(joint.bodyA);
        const b = nodesById.get(joint.bodyB);
        if (a !== undefined && b !== undefined && isGeometryNode(a) && isGeometryNode(b) && bodyKindOf(a) === "static" && bodyKindOf(b) === "static") {
          report(path, `joint "${joint.id}" connects two static bodies ("${joint.bodyA}", "${joint.bodyB}"); at least one must be dynamic or kinematic`);
        }
      }
      if (joint.type === "revolute" || joint.type === "prismatic") {
        if (isZeroVec(joint.axis)) report([...path, "axis"], `joint "${joint.id}" axis must be a non-zero vector`);
        const limits = joint.type === "revolute" ? joint.limitsDeg : joint.limits;
        if (limits !== undefined && limits[0] > limits[1]) {
          report([...path, joint.type === "revolute" ? "limitsDeg" : "limits"], `joint "${joint.id}" limits must be [min, max] with min <= max`);
        }
      }
    });

    (scene.triggers ?? []).forEach((trigger, index) => {
      const path = ["triggers", index];
      if (seen.has(trigger.id)) report([...path, "id"], `duplicate id "${trigger.id}" (trigger ids share the node/joint id namespace)`);
      seen.add(trigger.id);
      const zone = nodesById.get(trigger.onEnterNodeId);
      if (zone === undefined) {
        report([...path, "onEnterNodeId"], `trigger "${trigger.id}" onEnterNodeId "${trigger.onEnterNodeId}" does not exist`);
      } else if (!isGeometryNode(zone) && zone.kind !== "goal") {
        report([...path, "onEnterNodeId"], `trigger "${trigger.id}" onEnterNodeId "${trigger.onEnterNodeId}" is a ${zone.kind} node; expected a geometry or goal node`);
      }
      switch (trigger.action) {
        case "enable_motor": {
          const joint = jointsById.get(trigger.targetId);
          if (joint === undefined) {
            report([...path, "targetId"], `trigger "${trigger.id}" enable_motor target "${trigger.targetId}" is not a joint id`);
          } else if (joint.type !== "revolute" && joint.type !== "prismatic") {
            report([...path, "targetId"], `trigger "${trigger.id}" enable_motor target "${trigger.targetId}" is a ${joint.type} joint; only revolute and prismatic joints have motors`);
          } else if (trigger.value === undefined && joint.motorVelocity === undefined) {
            report([...path, "value"], `trigger "${trigger.id}" enable_motor needs a numeric value or joint "${joint.id}".motorVelocity`);
          }
          if (Array.isArray(trigger.value)) report([...path, "value"], `trigger "${trigger.id}" enable_motor value must be a number (motor velocity)`);
          break;
        }
        case "unlock_goal": {
          const goal = nodesById.get(trigger.targetId);
          if (goal === undefined || goal.kind !== "goal") {
            report([...path, "targetId"], `trigger "${trigger.id}" unlock_goal target "${trigger.targetId}" is not a goal node`);
          }
          break;
        }
        case "impulse": {
          const target = nodesById.get(trigger.targetId);
          if (target === undefined || !isGeometryNode(target)) {
            report([...path, "targetId"], `trigger "${trigger.id}" impulse target "${trigger.targetId}" is not a geometry node`);
          } else if (bodyKindOf(target) !== "dynamic") {
            report([...path, "targetId"], `trigger "${trigger.id}" impulse target "${trigger.targetId}" must have a dynamic physics body`);
          }
          if (!Array.isArray(trigger.value)) report([...path, "value"], `trigger "${trigger.id}" impulse value must be a Vec3 impulse [x, y, z] in N*s`);
          break;
        }
      }
    });

    checkGameplay(scene, nodesById, seen, report);
  });

export class SceneValidationError extends Error {
  readonly issues: { path: string; message: string }[];
  constructor(issues: { path: string; message: string }[]) {
    super(
      `Invalid SceneAST: ${issues
        .slice(0, 8)
        .map((issue) => `${issue.path || "<root>"}: ${issue.message}`)
        .join("; ")}`,
    );
    this.name = "SceneValidationError";
    this.issues = issues;
  }
}

/** Validates an unknown value and returns a canonical SceneAST or throws SceneValidationError. */
export function parseScene(input: unknown): SceneAST {
  const result = SceneASTSchema.safeParse(input);
  if (!result.success) {
    throw new SceneValidationError(
      result.error.issues.map((issue) => ({
        path: issue.path.map((part) => String(part)).join("."),
        message: issue.message,
      })),
    );
  }
  return result.data;
}

/** Parses a JSON string into a validated SceneAST. */
export function parseSceneJson(json: string): SceneAST {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new SceneValidationError([{ path: "", message: `sceneJson is not valid JSON (${reason})` }]);
  }
  return parseScene(raw);
}

const GEOMETRY_KIND_SET: ReadonlySet<string> = new Set<string>(GEOMETRY_KINDS_LIST);

export function isGeometryNode(node: SceneNode): node is GeometryNode {
  return GEOMETRY_KIND_SET.has(node.kind);
}

export function bodyKindOf(node: GeometryNode): BodyKind {
  return node.physics?.body ?? "static";
}

/** Deep clones a scene through structured JSON (scenes are pure data). */
export function cloneScene(scene: SceneAST): SceneAST {
  return JSON.parse(JSON.stringify(scene)) as SceneAST;
}
