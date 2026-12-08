import type { ReactNode } from "react";
import { useMemo } from "react";
import type { ResolvedScene } from "@hyperstage/core";
import type { LintReport } from "@hyperstage/spatial-linter";
import { SHORT_TITLE } from "../lib/diagnostics";
import { awakeSeries, bodyCounts, diagnosticCounts, passTimings, sparkline } from "../lib/scopes";
import { formatTimecode } from "../lib/timeline";

export interface PhysicsPageProps {
  report: LintReport | null;
  resolved: ResolvedScene | null;
  frame: number;
  /** The diagnostics list (E01–E06 cards with auto-fix), rendered on the left like Resolve's node pane. */
  diagnostics: ReactNode;
}

const SCOPE_W = 520;
const SCOPE_H = 190;

/** Physics page (Resolve's Color page analogue): the E01–E06 checks, the diagnostics list, and SVG scopes. */
export function PhysicsPage({ report, resolved, frame, diagnostics }: PhysicsPageProps) {
  const timings = useMemo(() => (report === null ? [] : passTimings(report)), [report]);
  const counts = useMemo(() => diagnosticCounts(report), [report]);
  const awake = useMemo(() => (report === null ? [] : awakeSeries(report.frames)), [report]);
  const bodies = useMemo(() => (resolved === null ? null : bodyCounts(resolved)), [resolved]);
  const maxMs = Math.max(1e-6, ...timings.map((t) => t.ms));
  const maxAwake = Math.max(1, ...awake);
  const maxCount = Math.max(1, ...counts.map((c) => c.errors + c.warnings));
  const playX = awake.length > 1 ? (Math.min(frame, awake.length - 1) / (awake.length - 1)) * SCOPE_W : 0;

  return (
    <div className="hs-page hs-physics" data-testid="physics-page">
      <div className="hs-physics-diag">{diagnostics}</div>
      <section className="hs-pane hs-physics-main" aria-label="Checks and scopes">
        <div className="hs-pane-head">
          Checks
          <span className="hs-spacer" />
          <span className="hs-tl-meta">{report === null ? "—" : `lint ${report.elapsedMs.toFixed(1)} ms · ${report.telemetry.ticks} ticks · ${report.telemetry.navCells} nav cells`}</span>
        </div>
        <div className="hs-checks" data-testid="checks">
          {counts.map((c) => {
            const n = c.errors + c.warnings;
            return (
              <div key={c.code} className="hs-check" data-state={n === 0 ? "ok" : c.errors > 0 ? "err" : "warn"} data-testid={`check-${c.code.slice(0, 3)}`}>
                <span className="hs-check-code">{c.code.slice(0, 3)}</span>
                <span className="hs-check-name">{SHORT_TITLE[c.code]}</span>
                <span className="hs-check-count">{n === 0 ? "pass" : `${c.errors} err · ${c.warnings} warn`}</span>
              </div>
            );
          })}
        </div>
        <div className="hs-pane-head hs-pane-subhead">
          Scopes
          <span className="hs-spacer" />
          <span className="hs-tl-meta">{formatTimecode(frame)}</span>
        </div>
        <div className="hs-scopes" data-testid="scopes">
          <Scope title="Pass timings" unit="ms" testId="scope-passes">
            {timings.map((t, i) => {
              const h = (t.ms / maxMs) * (SCOPE_H - 26);
              const w = SCOPE_W / timings.length;
              return (
                <g key={t.key} transform={`translate(${i * w} 0)`}>
                  <rect className="hs-scope-bar" x={w * 0.2} y={SCOPE_H - 14 - h} width={w * 0.6} height={Math.max(1, h)} />
                  <text className="hs-scope-val" textAnchor="middle" x={w / 2} y={SCOPE_H - 18 - h}>
                    {t.ms < 10 ? t.ms.toFixed(2) : t.ms.toFixed(0)}
                  </text>
                  <text className="hs-scope-axis" textAnchor="middle" x={w / 2} y={SCOPE_H - 3}>
                    {t.label}
                  </text>
                </g>
              );
            })}
          </Scope>
          <Scope title="Awake bodies" unit={`peak ${maxAwake}`} testId="scope-awake">
            <polyline className="hs-scope-line" points={sparkline(awake, SCOPE_W, SCOPE_H - 16, maxAwake)} transform="translate(0 4)" />
            <line className="hs-scope-playhead" x1={playX} x2={playX} y1="0" y2={SCOPE_H} />
          </Scope>
          <Scope title="Body counts" unit={bodies === null ? "" : `${bodies.total} solids`} testId="scope-bodies">
            {bodies !== null &&
              (["static", "dynamic", "kinematic"] as const).map((k, i) => {
                const w = bodies.total === 0 ? 0 : (bodies[k] / bodies.total) * (SCOPE_W - 90);
                return (
                  <g key={k} transform={`translate(0 ${14 + i * 34})`}>
                    <text className="hs-scope-axis" x="0" y="14" textAnchor="start">
                      {k}
                    </text>
                    <rect className="hs-scope-track" x="70" y="4" width={SCOPE_W - 90} height="14" />
                    <rect className="hs-scope-bar" data-kind={k} x="70" y="4" width={Math.max(bodies[k] > 0 ? 2 : 0, w)} height="14" />
                    <text className="hs-scope-val" x={SCOPE_W - 2} y="15" textAnchor="end">
                      {bodies[k]}
                    </text>
                  </g>
                );
              })}
          </Scope>
          <Scope title="Diagnostics E01–E06" unit={report === null ? "" : `${report.diagnostics.length} total`} testId="scope-diagnostics">
            {counts.map((c, i) => {
              const w = SCOPE_W / counts.length;
              const he = (c.errors / maxCount) * (SCOPE_H - 30);
              const hw = (c.warnings / maxCount) * (SCOPE_H - 30);
              return (
                <g key={c.code} transform={`translate(${i * w} 0)`}>
                  <rect className="hs-scope-track" x={w * 0.25} y="8" width={w * 0.5} height={SCOPE_H - 30} />
                  <rect className="hs-scope-bar" data-kind="error" x={w * 0.25} y={SCOPE_H - 22 - he} width={w * 0.5} height={he} />
                  <rect className="hs-scope-bar" data-kind="warning" x={w * 0.25} y={SCOPE_H - 22 - he - hw} width={w * 0.5} height={hw} />
                  <text className="hs-scope-axis" textAnchor="middle" x={w / 2} y={SCOPE_H - 6}>
                    {c.code.slice(0, 3)}
                  </text>
                </g>
              );
            })}
          </Scope>
        </div>
      </section>
    </div>
  );
}

function Scope({ title, unit, testId, children }: { title: string; unit: string; testId: string; children: ReactNode }) {
  return (
    <figure className="hs-scope" data-testid={testId}>
      <figcaption>
        <span>{title}</span>
        <span className="hs-tl-meta">{unit}</span>
      </figcaption>
      <svg viewBox={`0 0 ${SCOPE_W} ${SCOPE_H}`} role="img" aria-label={title}>
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} className="hs-scope-grid" x1="0" x2={SCOPE_W} y1={SCOPE_H * f} y2={SCOPE_H * f} />
        ))}
        {children}
      </svg>
    </figure>
  );
}
