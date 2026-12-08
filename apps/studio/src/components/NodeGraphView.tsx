import { useEffect, useMemo, useRef, useState } from "react";
import type { SceneAST } from "@hyperstage/core";
import type { LintReport } from "@hyperstage/spatial-linter";
import { GRAPH_NODE_H, GRAPH_NODE_W, buildNodeGraph, edgePath, fitView, zoomAt } from "../lib/nodeGraph";
import type { GraphEdgeKind, GraphNodeKind } from "../lib/nodeGraph";
import { Icon } from "./Icons";

export interface NodeGraphViewProps {
  scene: SceneAST | null;
  report: LintReport | null;
  selectedId: string | null;
  onSelect: (sceneId: string) => void;
  /** Compact docked variant (Edit page); the full page shows the legend. */
  compact?: boolean;
  testId?: string;
}

const KIND_LABEL: Record<GraphNodeKind, string> = {
  solid: "Solid",
  csg: "CSG",
  operand: "Operand",
  terrain: "Terrain",
  prefab: "Prefab",
  instance: "Instance",
  entity: "Entity",
  player: "Player",
  camera: "Camera",
  light: "Light",
  spawn: "Spawn",
  goal: "Goal",
};

const EDGE_LABEL: Record<GraphEdgeKind, string> = {
  operand: "CSG operand",
  prefab: "Prefab → instance",
  snap: "snapTo",
  joint: "Joint",
  trigger: "Trigger",
  door: "Door",
  drop: "Drop",
  spawn: "Spawn",
};

/** Fusion-style read-only node graph: pan by dragging the background, wheel to zoom, click a node to select. */
export function NodeGraphView({ scene, report, selectedId, onSelect, compact = false, testId }: NodeGraphViewProps) {
  const graph = useMemo(() => (scene === null ? null : buildNodeGraph(scene)), [scene]);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [view, setView] = useState({ x: 24, y: 24, scale: 1 });
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);
  const errorIds = useMemo(() => new Set(report?.diagnostics.flatMap((d) => [d.nodeId, d.entityId ?? ""]) ?? []), [report]);

  const fit = () => {
    const box = hostRef.current?.getBoundingClientRect();
    if (graph !== null && box !== undefined) setView(fitView(graph, box.width, box.height - (compact ? 0 : 48)));
  };
  useEffect(fit, [graph]);

  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const box = host.getBoundingClientRect();
      setView((v) => zoomAt(v, { x: event.clientX - box.left, y: event.clientY - box.top }, event.deltaY < 0 ? 1.12 : 1 / 1.12));
    };
    host.addEventListener("wheel", onWheel, { passive: false });
    return () => host.removeEventListener("wheel", onWheel);
  }, []);

  const byId = useMemo(() => new Map(graph?.nodes.map((n) => [n.id, n]) ?? []), [graph]);
  const kinds = useMemo(() => [...new Set(graph?.nodes.map((n) => n.kind) ?? [])], [graph]);
  const edgeKinds = useMemo(() => [...new Set(graph?.edges.map((e) => e.kind) ?? [])], [graph]);

  return (
    <section className="hs-pane hs-nodegraph" data-compact={compact} aria-label="Node graph" data-testid={testId}>
      <div className="hs-pane-head">
        Nodes
        <span className="hs-tl-meta">{graph === null ? "" : `${graph.nodes.length} nodes · ${graph.edges.length} links`}</span>
        <span className="hs-spacer" />
        <span className="hs-tl-meta">{Math.round(view.scale * 100)}%</span>
        <button type="button" className="hs-icon-btn" onClick={fit} title="Zoom to fit" aria-label="Zoom to fit" data-testid="graph-fit">
          <Icon name="fit" size={14} />
        </button>
      </div>
      <div
        className="hs-graph-host"
        ref={hostRef}
        onPointerDown={(e) => {
          if ((e.target as Element).closest("[data-graph-node]") !== null) return;
          drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (d !== null) setView((v) => ({ ...v, x: d.vx + e.clientX - d.x, y: d.vy + e.clientY - d.y }));
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
      >
        <svg className="hs-graph-svg" data-testid="node-graph">
          <defs>
            <pattern id="hs-graph-grid" width="24" height="24" patternUnits="userSpaceOnUse" patternTransform={`translate(${view.x} ${view.y}) scale(${view.scale})`}>
              <path d="M24 0H0V24" fill="none" stroke="#2a2a2e" strokeWidth="1" />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="url(#hs-graph-grid)" />
          <g transform={`translate(${view.x} ${view.y}) scale(${view.scale})`}>
            {graph?.edges.map((e) => {
              const a = byId.get(e.from);
              const b = byId.get(e.to);
              if (a === undefined || b === undefined) return null;
              return (
                <path key={e.id} className="hs-graph-edge" data-kind={e.kind} d={edgePath(a, b)} data-testid="graph-edge">
                  <title>{`${EDGE_LABEL[e.kind]}: ${e.from} → ${e.to} (${e.label})`}</title>
                </path>
              );
            })}
            {graph?.nodes.map((n) => {
              // CSG operand inputs share their owner's scene id; only the owner node shows the selection.
              const selected = n.sceneId !== null && n.sceneId === selectedId && !n.id.includes(":");
              return (
                <g
                  key={n.id}
                  data-graph-node={n.id}
                  data-kind={n.kind}
                  className="hs-graph-node"
                  aria-selected={selected}
                  transform={`translate(${n.x} ${n.y})`}
                  onClick={() => {
                    if (n.sceneId !== null) onSelect(n.sceneId);
                  }}
                  data-testid={`graph-node-${n.id}`}
                >
                  <title>{`${n.label} — ${n.detail}`}</title>
                  <rect className="hs-graph-body" width={GRAPH_NODE_W} height={GRAPH_NODE_H} rx="3" />
                  <rect className="hs-graph-stripe" width="4" height={GRAPH_NODE_H} rx="1" />
                  <circle className="hs-graph-port" cx="0" cy={GRAPH_NODE_H / 2} r="3.2" />
                  <circle className="hs-graph-port" data-out="true" cx={GRAPH_NODE_W} cy={GRAPH_NODE_H / 2} r="3.2" />
                  <text className="hs-graph-label" x="12" y="15">
                    {n.label.length > 20 ? `${n.label.slice(0, 19)}…` : n.label}
                  </text>
                  <text className="hs-graph-detail" x="12" y="28">
                    {n.detail.length > 24 ? `${n.detail.slice(0, 23)}…` : n.detail}
                  </text>
                  {n.sceneId !== null && errorIds.has(n.sceneId) && <circle className="hs-graph-err" cx={GRAPH_NODE_W - 9} cy="9" r="3.5" />}
                </g>
              );
            })}
          </g>
        </svg>
        {!compact && graph !== null && (
          <div className="hs-graph-legend" data-testid="graph-legend">
            {kinds.map((k) => (
              <span key={k} data-kind={k}>
                <i />
                {KIND_LABEL[k]}
              </span>
            ))}
            {edgeKinds.map((k) => (
              <span key={`e-${k}`} data-edge={k}>
                <b />
                {EDGE_LABEL[k]}
              </span>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
