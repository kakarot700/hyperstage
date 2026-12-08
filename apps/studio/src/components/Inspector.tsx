import { useMemo, useRef } from "react";
import type { ResolvedScene, SceneAST, Vec3 } from "@hyperstage/core";
import type { LintReport } from "@hyperstage/spatial-linter";
import { inspectNode } from "../lib/sceneTree";
import { formatTimecode } from "../lib/timeline";

export interface InspectorProps {
  scene: SceneAST | null;
  resolved: ResolvedScene | null;
  report: LintReport | null;
  selectedId: string | null;
  frameIndex: number;
  frameCount: number;
  onFrame: (frame: number) => void;
  /** Only the Edit page's inspector carries the `inspector` test id. */
  testId?: string;
}

/**
 * Resolve-style Inspector: uppercase section headers and dense label/value rows. Vectors are
 * split into X/Y/Z cells; the timeline frame is a drag-to-scrub numeric field.
 */
export function Inspector({ scene, resolved, report, selectedId, frameIndex, frameCount, onFrame, testId }: InspectorProps) {
  const inspection = useMemo(() => {
    if (scene === null || resolved === null || selectedId === null) return null;
    try {
      return inspectNode(scene, resolved, report, selectedId, frameIndex);
    } catch {
      return null;
    }
  }, [scene, resolved, report, selectedId, frameIndex]);

  return (
    <aside className="hs-pane hs-inspector" aria-label="Inspector" data-testid={testId}>
      <div className="hs-pane-head">
        Inspector
        <span className="hs-spacer" />
        {inspection !== null && <span className="hs-badge">{inspection.kind}</span>}
      </div>
      <div className="hs-inspector-body">
        <div className="hs-section-head">Playhead</div>
        <div className="hs-prop">
          <span className="hs-prop-label">Frame</span>
          <ScrubField value={frameIndex} min={0} max={Math.max(0, frameCount - 1)} onChange={onFrame} testId="scrub-frame" disabled={frameCount === 0} />
        </div>
        <Prop label="Timecode" value={formatTimecode(frameIndex)} />
        {inspection === null ? (
          <>
            <div className="hs-section-head">Node</div>
            <div className="hs-note">{selectedId === null ? "Select a node in the tree, viewer or node graph." : `${selectedId} has no geometry to inspect.`}</div>
          </>
        ) : (
          <>
            <div className="hs-section-head">Transform</div>
            <Prop label="Name" value={inspection.id} />
            <VecRow label="Center" v={inspection.center} />
            <VecRow label="Size" v={inspection.size} />
            <VecRow label="Min" v={inspection.min} />
            <VecRow label="Max" v={inspection.max} />
            <Prop label="Snap to" value={inspection.snap ?? "—"} />
            <div className="hs-section-head">Physics</div>
            <Prop label="Body" value={inspection.body} />
            <Prop label="Mass" value={inspection.mass !== null ? `${inspection.mass.toFixed(2)} kg` : "—"} />
            {inspection.framePosition !== null && (
              <>
                <VecRow label="At frame" v={inspection.framePosition} />
                <Prop label="Δ rest" value={inspection.displacement !== null ? `${inspection.displacement.toFixed(3)} m` : "—"} />
                <Prop label="Speed" value={inspection.speed !== null ? `${inspection.speed.toFixed(3)} m/s` : "—"} />
              </>
            )}
            <div className="hs-section-head">Lint</div>
            <Prop label="Status" value={inspection.diagnostics.length > 0 ? inspection.diagnostics.join(", ") : "clean"} tone={inspection.diagnostics.length > 0 ? "err" : "ok"} />
          </>
        )}
      </div>
    </aside>
  );
}

function Prop({ label, value, tone }: { label: string; value: string; tone?: "ok" | "err" }) {
  return (
    <div className="hs-prop">
      <span className="hs-prop-label">{label}</span>
      <span className="hs-prop-value" data-tone={tone}>
        {value}
      </span>
    </div>
  );
}

function VecRow({ label, v }: { label: string; v: Vec3 | null }) {
  return (
    <div className="hs-prop">
      <span className="hs-prop-label">{label}</span>
      <span className="hs-vec">
        {(["X", "Y", "Z"] as const).map((axis, i) => (
          <span key={axis} className="hs-vec-cell">
            <i data-axis={axis}>{axis}</i>
            {v === null ? "—" : (v[i] ?? 0).toFixed(3)}
          </span>
        ))}
      </span>
    </div>
  );
}

/** Numeric field that scrubs its value by dragging horizontally (1 unit per 4 px), like Resolve's. */
export function ScrubField({ value, min, max, onChange, testId, disabled }: { value: number; min: number; max: number; onChange: (v: number) => void; testId?: string; disabled?: boolean }) {
  const drag = useRef<{ x: number; start: number } | null>(null);
  const clamp = (v: number) => Math.min(max, Math.max(min, Math.round(v)));
  return (
    <input
      className="hs-scrub"
      type="number"
      value={value}
      min={min}
      max={max}
      disabled={disabled}
      data-testid={testId}
      aria-label="Frame (drag to scrub)"
      onChange={(e) => {
        const n = Number(e.target.value);
        if (Number.isFinite(n)) onChange(clamp(n));
      }}
      onPointerDown={(e) => {
        if (disabled === true) return;
        drag.current = { x: e.clientX, start: value };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (drag.current === null) return;
        const next = clamp(drag.current.start + (e.clientX - drag.current.x) / 4);
        if (next !== value) onChange(next);
      }}
      onPointerUp={(e) => {
        drag.current = null;
        e.currentTarget.releasePointerCapture(e.pointerId);
      }}
    />
  );
}
