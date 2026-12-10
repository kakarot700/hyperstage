/**
 * HyperStage live-link bridge protocol, version 1 (documented in docs/bridge-protocol.md).
 * JSON text frames over WebSocket. Pure data + validation + the patch engine; no I/O here.
 */
import { z } from "zod";
import { GameEntitySpecSchema, MaterialInputSchema, PhysicsSpecSchema, SceneNodeSchema, Vec3Schema, cloneScene, isGeometryNode, parseScene } from "@hyperstage/core";
import type { GameEntitySpec, MaterialInput, PhysicsSpec, SceneAST, SceneNode, Vec3 } from "@hyperstage/core";

export const BRIDGE_PROTOCOL = "hyperstage-bridge";
export const BRIDGE_PROTOCOL_VERSION = 1;
export const BRIDGE_DEFAULT_PORT = 7781;
export const BRIDGE_CAPABILITIES = ["snapshot.json", "snapshot.glb", "patch", "lint.push", "play", "set_scene"] as const;

export type PatchOp =
  | { op: "set_transform"; id: string; position?: Vec3; rotationDeg?: Vec3 }
  | { op: "set_material"; id: string; material: MaterialInput }
  | { op: "set_physics"; id: string; physics: PhysicsSpec | null }
  | { op: "add_node"; node: SceneNode; index?: number }
  | { op: "remove_node"; id: string }
  | { op: "set_entity"; entity: GameEntitySpec }
  | { op: "remove_entity"; id: string };

const idSchema = z.string().min(1).max(128);
const requestId = z.string().min(1).max(128).optional();

export const PatchOpSchema: z.ZodType<PatchOp> = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("set_transform"), id: idSchema, position: Vec3Schema.optional(), rotationDeg: Vec3Schema.optional() }),
  z.strictObject({ op: z.literal("set_material"), id: idSchema, material: MaterialInputSchema }),
  z.strictObject({ op: z.literal("set_physics"), id: idSchema, physics: PhysicsSpecSchema.nullable() }),
  z.strictObject({ op: z.literal("add_node"), node: SceneNodeSchema, index: z.number().int().min(0).optional() }),
  z.strictObject({ op: z.literal("remove_node"), id: idSchema }),
  z.strictObject({ op: z.literal("set_entity"), entity: GameEntitySpecSchema }),
  z.strictObject({ op: z.literal("remove_entity"), id: idSchema }),
]);

export type SnapshotFormat = "json" | "glb";

export type ClientMessage =
  | { type: "hello"; protocol: typeof BRIDGE_PROTOCOL; version: number; client: { name: string; kind?: string; version?: string }; snapshot?: SnapshotFormat | "none" }
  | { type: "get_scene"; requestId?: string; format?: SnapshotFormat }
  | { type: "patch"; requestId?: string; baseRevision?: number; ops: PatchOp[] }
  | { type: "set_scene"; requestId?: string; baseRevision?: number; scene?: unknown; glbBase64?: string }
  | { type: "lint"; requestId?: string }
  | { type: "play"; requestId?: string; fps?: number }
  | { type: "stop"; requestId?: string }
  | { type: "ping"; requestId?: string; t?: number };

export const ClientMessageSchema: z.ZodType<ClientMessage> = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("hello"),
    protocol: z.literal(BRIDGE_PROTOCOL),
    version: z.number().int(),
    client: z.strictObject({ name: z.string().min(1).max(128), kind: z.string().max(64).optional(), version: z.string().max(64).optional() }),
    snapshot: z.enum(["json", "glb", "none"]).optional(),
  }),
  z.strictObject({ type: z.literal("get_scene"), requestId, format: z.enum(["json", "glb"]).optional() }),
  z.strictObject({ type: z.literal("patch"), requestId, baseRevision: z.number().int().min(0).optional(), ops: z.array(PatchOpSchema).min(1).max(5000) }),
  z.strictObject({ type: z.literal("set_scene"), requestId, baseRevision: z.number().int().min(0).optional(), scene: z.unknown().optional(), glbBase64: z.string().optional() }),
  z.strictObject({ type: z.literal("lint"), requestId }),
  z.strictObject({ type: z.literal("play"), requestId, fps: z.number().min(1).max(60).optional() }),
  z.strictObject({ type: z.literal("stop"), requestId }),
  z.strictObject({ type: z.literal("ping"), requestId, t: z.number().optional() }),
]);

export interface BridgeDiagnostic {
  code: string;
  severity: "error" | "warning";
  nodeId: string;
  relatedNodeId?: string;
  message: string;
}

export type BridgeErrorCode =
  | "bad_json"
  | "bad_message"
  | "not_hello"
  | "version_mismatch"
  | "stale_revision"
  | "invalid_patch"
  | "invalid_scene"
  | "internal";

export type ServerMessage =
  | {
      type: "welcome";
      protocol: typeof BRIDGE_PROTOCOL;
      version: number;
      server: { name: "hyperstage"; version: string };
      sessionId: string;
      revision: number;
      capabilities: string[];
    }
  | { type: "scene"; requestId?: string; revision: number; format: SnapshotFormat; scene?: SceneAST; glbBase64?: string }
  | { type: "patched"; requestId?: string; revision: number; origin: string; ops: PatchOp[]; removed: string[] }
  | { type: "scene_replaced"; requestId?: string; revision: number; origin: string }
  | { type: "lint"; requestId?: string; revision: number; valid: boolean; elapsedMs: number; diagnostics: BridgeDiagnostic[] }
  | { type: "play_state"; requestId?: string; revision: number; playing: boolean; reason: "started" | "stopped" | "ended" | "scene_changed"; frames?: number }
  | { type: "frame"; revision: number; tick: number; time: number; transforms: Record<string, { position: Vec3; quaternion: [number, number, number, number] }> }
  | { type: "pong"; requestId?: string; t?: number; serverTime: number }
  | { type: "error"; requestId?: string; code: BridgeErrorCode; message: string };

export class PatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PatchError";
  }
}

export interface PatchResult {
  scene: SceneAST;
  /** Joints, triggers and door entities removed because they referenced a removed node. */
  removed: string[];
}

function replaceNode(scene: SceneAST, id: string, update: (node: SceneNode) => SceneNode): boolean {
  const index = scene.nodes.findIndex((n) => n.id === id);
  const node = scene.nodes[index];
  if (node === undefined) return false;
  scene.nodes[index] = update(node);
  return true;
}

/**
 * Applies patch ops to a copy of `scene` and validates the result with `parseScene`.
 * Throws PatchError (unknown ids, wrong node kinds) or SceneValidationError (invalid result).
 */
export function applyPatch(input: SceneAST, ops: readonly PatchOp[]): PatchResult {
  const scene = cloneScene(input);
  const removed: string[] = [];
  for (const op of ops) {
    switch (op.op) {
      case "set_transform": {
        const ok = replaceNode(scene, op.id, (node) => {
          if (node.kind === "camera") {
            if (op.position === undefined) return node;
            const d: Vec3 = [op.position[0] - node.position[0], op.position[1] - node.position[1], op.position[2] - node.position[2]];
            return { ...node, position: op.position, target: [node.target[0] + d[0], node.target[1] + d[1], node.target[2] + d[2]] };
          }
          if (node.kind === "light" || node.kind === "spawn" || node.kind === "goal") {
            if (op.rotationDeg !== undefined) throw new PatchError(`${node.kind} "${node.id}" has no rotation`);
            return op.position === undefined ? node : { ...node, position: op.position };
          }
          const out = { ...node };
          if (op.position !== undefined) {
            out.position = op.position;
            delete out.snapTo;
          }
          if (op.rotationDeg !== undefined) out.rotationDeg = op.rotationDeg;
          return out;
        });
        if (!ok) {
          const entities = scene.entities ?? [];
          const e = entities.findIndex((x) => x.id === op.id);
          const entity = entities[e];
          if (entity === undefined) throw new PatchError(`set_transform: unknown node or entity "${op.id}"`);
          if (entity.kind === "door") throw new PatchError(`set_transform: door "${op.id}" moves with its node "${entity.nodeId}"`);
          if (op.position !== undefined) entities[e] = { ...entity, position: op.position };
        }
        break;
      }
      case "set_material":
      case "set_physics": {
        const ok = replaceNode(scene, op.id, (node) => {
          if (!isGeometryNode(node)) throw new PatchError(`${op.op}: "${op.id}" is a ${node.kind} node, not geometry`);
          if (op.op === "set_material") return { ...node, material: op.material };
          const out = { ...node };
          if (op.physics === null) delete out.physics;
          else out.physics = op.physics;
          return out;
        });
        if (!ok) throw new PatchError(`${op.op}: unknown node "${op.id}"`);
        break;
      }
      case "add_node": {
        if (scene.nodes.some((n) => n.id === op.node.id)) throw new PatchError(`add_node: id "${op.node.id}" already exists`);
        const index = Math.min(op.index ?? scene.nodes.length, scene.nodes.length);
        scene.nodes.splice(index, 0, op.node);
        break;
      }
      case "remove_node": {
        const index = scene.nodes.findIndex((n) => n.id === op.id);
        if (index < 0) throw new PatchError(`remove_node: unknown node "${op.id}"`);
        scene.nodes.splice(index, 1);
        const gone = (id: string): boolean => id === op.id || id.startsWith(`${op.id}.`);
        if (scene.joints !== undefined) {
          scene.joints = scene.joints.filter((j) => {
            const drop = gone(j.bodyA) || gone(j.bodyB);
            if (drop) removed.push(j.id);
            return !drop;
          });
        }
        if (scene.entities !== undefined) {
          scene.entities = scene.entities.filter((e) => {
            const drop = e.kind === "door" && gone(e.nodeId);
            if (drop) removed.push(e.id);
            return !drop;
          });
        }
        if (scene.triggers !== undefined) {
          const joints = new Set((scene.joints ?? []).map((j) => j.id));
          scene.triggers = scene.triggers.filter((t) => {
            const drop = gone(t.onEnterNodeId) || gone(t.targetId) || (t.action === "enable_motor" && !joints.has(t.targetId));
            if (drop) removed.push(t.id);
            return !drop;
          });
        }
        for (const node of scene.nodes) {
          if (isGeometryNode(node) && node.snapTo !== undefined && gone(node.snapTo.target)) {
            throw new PatchError(`remove_node: "${node.id}" snaps to "${op.id}"; move it first (set_transform)`);
          }
        }
        break;
      }
      case "set_entity": {
        const entities = scene.entities ?? [];
        const index = entities.findIndex((e) => e.id === op.entity.id);
        if (index >= 0) entities[index] = op.entity;
        else entities.push(op.entity);
        scene.entities = entities;
        break;
      }
      case "remove_entity": {
        const entities = scene.entities ?? [];
        const index = entities.findIndex((e) => e.id === op.id);
        if (index < 0) throw new PatchError(`remove_entity: unknown entity "${op.id}"`);
        entities.splice(index, 1);
        break;
      }
    }
  }
  return { scene: parseScene(scene), removed };
}
