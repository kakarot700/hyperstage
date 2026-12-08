import type { GeometrySpec, SceneAST, SceneNode } from "@hyperstage/core";

/** What a node in the Fusion-style graph stands for. */
export type GraphNodeKind =
  | "solid"
  | "csg"
  | "operand"
  | "terrain"
  | "prefab"
  | "instance"
  | "entity"
  | "player"
  | "camera"
  | "light"
  | "spawn"
  | "goal";

/** Why two graph nodes are connected. */
export type GraphEdgeKind = "operand" | "prefab" | "snap" | "joint" | "trigger" | "door" | "drop" | "spawn";

export interface GraphNode {
  /** Graph id: the scene id for scene nodes, `prefab:<name>`, `entity:<id>`, `<csg>:base` / `<csg>:tool`, `player`. */
  id: string;
  /** The scene node / entity id a click selects, or null for nodes with no scene counterpart. */
  sceneId: string | null;
  kind: GraphNodeKind;
  label: string;
  /** Second line: the shape, CSG operation, entity kind, … */
  detail: string;
  /** Column (left-to-right data flow) and row within the column. */
  column: number;
  row: number;
  x: number;
  y: number;
}

export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  kind: GraphEdgeKind;
  label: string;
}

export interface NodeGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  width: number;
  height: number;
}

export const GRAPH_NODE_W = 150;
export const GRAPH_NODE_H = 36;
export const GRAPH_COL_GAP = 70;
export const GRAPH_ROW_GAP = 16;

/** Edge kinds that order the columns (inputs feed the nodes to their right). Joints and triggers are cross links. */
const LAYERING: ReadonlySet<GraphEdgeKind> = new Set<GraphEdgeKind>(["operand", "prefab", "snap", "door", "drop", "spawn"]);

const shapeDetail = (spec: GeometrySpec | SceneNode): string => {
  switch (spec.kind) {
    case "csg":
      return `csg · ${spec.operation}`;
    case "instance":
      return `instance of ${spec.prefab}`;
    case "terrain":
      return `terrain · seed ${spec.seed}`;
    default:
      return spec.kind;
  }
};

const kindOf = (node: SceneNode): GraphNodeKind => {
  switch (node.kind) {
    case "csg":
      return "csg";
    case "terrain":
      return "terrain";
    case "instance":
      return "instance";
    case "camera":
    case "light":
    case "spawn":
    case "goal":
      return node.kind;
    default:
      return "solid";
  }
};

/**
 * Builds the read-only node graph of a scene (pure: same SceneAST in, same graph out):
 * - one node per authored scene node (solids, CSG, terrain, instances, cameras, lights, spawns, goals);
 * - CSG operands as `base` / `tool` input nodes (recursively for nested CSG) with `operand` edges;
 * - one node per prefab with `prefab` edges to each of its instances;
 * - `snap` edges from a snapTo target to the node snapped onto it (the scene's parent relation);
 * - joints (`bodyA` → `bodyB`), triggers (`onEnterNodeId` → `targetId`), game entities with
 *   door → node and enemy → dropped pickup edges, and the player → its spawn.
 * Columns follow the longest input chain, so data flows left to right as in Fusion; a column with more
 * than `maxRowsPerColumn` nodes wraps into extra columns.
 */
export function buildNodeGraph(scene: SceneAST, maxRowsPerColumn = 12): NodeGraph {
  const nodes: Omit<GraphNode, "column" | "row" | "x" | "y">[] = [];
  const edges: GraphEdge[] = [];
  const known = new Set<string>();
  const add = (node: Omit<GraphNode, "column" | "row" | "x" | "y">) => {
    if (known.has(node.id)) return;
    known.add(node.id);
    nodes.push(node);
  };
  const link = (from: string, to: string, kind: GraphEdgeKind, label: string) => {
    edges.push({ id: `${kind}:${from}->${to}:${edges.length}`, from, to, kind, label });
  };

  const addOperands = (ownerId: string, sceneId: string, spec: GeometrySpec & { kind: "csg" }) => {
    for (const role of ["base", "tool"] as const) {
      const operand = spec[role];
      const id = `${ownerId}:${role}`;
      add({ id, sceneId, kind: operand.kind === "csg" ? "csg" : "operand", label: `${ownerId.split(":")[0] ?? ownerId} · ${role}`, detail: shapeDetail(operand) });
      link(id, ownerId, "operand", role);
      if (operand.kind === "csg") addOperands(id, sceneId, operand);
    }
  };

  for (const [name] of Object.entries(scene.prefabs ?? {})) {
    add({ id: `prefab:${name}`, sceneId: null, kind: "prefab", label: name, detail: `prefab · ${scene.prefabs?.[name]?.length ?? 0} nodes` });
  }
  for (const node of scene.nodes) {
    add({ id: node.id, sceneId: node.id, kind: kindOf(node), label: node.id, detail: shapeDetail(node) });
    if (node.kind === "csg") addOperands(node.id, node.id, node);
    if (node.kind === "instance" && known.has(`prefab:${node.prefab}`)) link(`prefab:${node.prefab}`, node.id, "prefab", "instance");
  }
  for (const node of scene.nodes) {
    const snap = "snapTo" in node ? node.snapTo : undefined;
    if (snap !== undefined && known.has(snap.target)) link(snap.target, node.id, "snap", snap.face);
  }
  for (const joint of scene.joints ?? []) {
    if (known.has(joint.bodyA) && known.has(joint.bodyB)) link(joint.bodyA, joint.bodyB, "joint", `${joint.type} ${joint.id}`);
  }
  for (const trigger of scene.triggers ?? []) {
    if (known.has(trigger.onEnterNodeId) && known.has(trigger.targetId)) link(trigger.onEnterNodeId, trigger.targetId, "trigger", trigger.action);
  }
  for (const entity of scene.entities ?? []) {
    const detail = entity.kind === "enemy" ? `enemy · ${entity.behavior}` : entity.kind === "pickup" ? `pickup · ${entity.item}` : entity.kind;
    add({ id: `entity:${entity.id}`, sceneId: entity.id, kind: "entity", label: entity.id, detail });
  }
  for (const entity of scene.entities ?? []) {
    if (entity.kind === "door" && known.has(entity.nodeId)) link(entity.nodeId, `entity:${entity.id}`, "door", `${entity.requiredKeys} key${entity.requiredKeys === 1 ? "" : "s"}`);
    if (entity.kind === "enemy" && entity.dropItemId !== undefined && known.has(`entity:${entity.dropItemId}`)) {
      link(`entity:${entity.id}`, `entity:${entity.dropItemId}`, "drop", "drops");
    }
  }
  if (scene.player !== undefined) {
    add({ id: "player", sceneId: null, kind: "player", label: "player", detail: `player · ${scene.player.cameraMode}` });
    if (known.has(scene.player.spawnId)) link(scene.player.spawnId, "player", "spawn", "spawn");
  }

  // Longest-path columns over the layering edges (bounded relaxation, so a cycle cannot loop forever).
  const column = new Map<string, number>(nodes.map((n) => [n.id, 0]));
  const layering = edges.filter((e) => LAYERING.has(e.kind) && e.from !== e.to);
  for (let pass = 0; pass < nodes.length; pass++) {
    let changed = false;
    for (const e of layering) {
      const want = (column.get(e.from) ?? 0) + 1;
      if (want > (column.get(e.to) ?? 0) && want <= nodes.length) {
        column.set(e.to, want);
        changed = true;
      }
    }
    if (!changed) break;
  }

  // Each logical column is wrapped into visual columns of at most `maxRows` nodes, so a scene with
  // many independent nodes stays roughly as wide as it is tall instead of one very tall column.
  const byColumn = new Map<number, typeof nodes>();
  for (const n of nodes) {
    const c = column.get(n.id) ?? 0;
    byColumn.set(c, [...(byColumn.get(c) ?? []), n]);
  }
  const placed: GraphNode[] = [];
  let visual = 0;
  let maxRows = 0;
  for (const c of [...byColumn.keys()].sort((a, b) => a - b)) {
    const list = byColumn.get(c) ?? [];
    list.forEach((n, i) => {
      const wrap = Math.floor(i / maxRowsPerColumn);
      const row = i % maxRowsPerColumn;
      maxRows = Math.max(maxRows, row + 1);
      placed.push({ ...n, column: c, row, x: (visual + wrap) * (GRAPH_NODE_W + GRAPH_COL_GAP), y: row * (GRAPH_NODE_H + GRAPH_ROW_GAP) });
    });
    visual += Math.ceil(list.length / maxRowsPerColumn);
  }
  // Keep the authored order (prefabs, scene nodes, entities, player) in the output list.
  const order = new Map(nodes.map((n, i) => [n.id, i]));
  placed.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  return {
    nodes: placed,
    edges,
    width: visual === 0 ? 0 : visual * GRAPH_NODE_W + (visual - 1) * GRAPH_COL_GAP,
    height: maxRows === 0 ? 0 : maxRows * GRAPH_NODE_H + (maxRows - 1) * GRAPH_ROW_GAP,
  };
}

/** Cubic edge path from the right side of `a` to the left side of `b` (Fusion-style wires). */
export function edgePath(a: Pick<GraphNode, "x" | "y">, b: Pick<GraphNode, "x" | "y">): string {
  const x1 = a.x + GRAPH_NODE_W;
  const y1 = a.y + GRAPH_NODE_H / 2;
  const x2 = b.x;
  const y2 = b.y + GRAPH_NODE_H / 2;
  const dx = Math.max(30, Math.abs(x2 - x1) / 2);
  return `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`;
}

/** Zoom about a point: returns the new view transform clamped to [minScale, maxScale]. */
export function zoomAt(
  view: { x: number; y: number; scale: number },
  point: { x: number; y: number },
  factor: number,
  minScale = 0.2,
  maxScale = 3,
): { x: number; y: number; scale: number } {
  const scale = Math.min(maxScale, Math.max(minScale, view.scale * factor));
  const k = scale / view.scale;
  return { scale, x: point.x - (point.x - view.x) * k, y: point.y - (point.y - view.y) * k };
}

/** The transform that fits a `width` × `height` graph into a viewport with `pad` px of margin. */
export function fitView(graph: Pick<NodeGraph, "width" | "height">, viewW: number, viewH: number, pad = 32): { x: number; y: number; scale: number } {
  if (graph.width === 0 || graph.height === 0 || viewW <= 0 || viewH <= 0) return { x: pad, y: pad, scale: 1 };
  const scale = Math.min(1.25, Math.max(0.2, Math.min((viewW - pad * 2) / graph.width, (viewH - pad * 2) / graph.height)));
  return { scale, x: (viewW - graph.width * scale) / 2, y: (viewH - graph.height * scale) / 2 };
}
