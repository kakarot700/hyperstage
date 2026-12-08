import { useMemo, useState } from "react";
import type { ResolvedScene, SceneAST } from "@hyperstage/core";
import { DELIVER_FORMATS, deliverFileName, formatBytes } from "../lib/deliver";
import type { DeliverFormat, RenderJob } from "../lib/deliver";
import { sceneThumbnail } from "../lib/scopes";
import { Icon } from "./Icons";

export interface DeliverPageProps {
  scene: SceneAST | null;
  resolved: ResolvedScene | null;
  queue: RenderJob[];
  /** Renders immediately (Quick Export): downloads the file and records a finished job. */
  onQuickExport: (format: DeliverFormat, playable: boolean) => void;
  onAddJob: (format: DeliverFormat, playable: boolean) => void;
  onRenderAll: () => void;
  onRemoveJob: (id: number) => void;
  onClearDone: () => void;
}

const PREVIEW_W = 480;
const PREVIEW_H = 270;

/** Deliver page: render settings, a preview of what goes out, Quick Export and a render queue. */
export function DeliverPage({ scene, resolved, queue, onQuickExport, onAddJob, onRenderAll, onRemoveJob, onClearDone }: DeliverPageProps) {
  const [format, setFormat] = useState<DeliverFormat>("html");
  const [playable, setPlayable] = useState(true);
  const isGame = scene?.player !== undefined;
  const effectivePlayable = format === "html" && isGame && playable;
  const rects = useMemo(() => (resolved === null ? [] : sceneThumbnail(resolved, PREVIEW_W, PREVIEW_H, 18)), [resolved]);
  const info = DELIVER_FORMATS.find((f) => f.id === format);
  const pending = queue.filter((j) => j.status === "queued").length;
  const disabled = scene === null;

  return (
    <div className="hs-page hs-deliver" data-testid="deliver-page">
      <aside className="hs-pane hs-render-settings" aria-label="Render settings">
        <div className="hs-pane-head">Render Settings</div>
        <div className="hs-inspector-body">
          <div className="hs-section-head">Format</div>
          <div className="hs-segment hs-format-tabs" role="group" aria-label="Format">
            {DELIVER_FORMATS.map((f) => (
              <button key={f.id} type="button" aria-pressed={f.id === format} onClick={() => setFormat(f.id)} data-testid={`format-${f.id}`}>
                .{f.id}
              </button>
            ))}
          </div>
          <p className="hs-meta-desc">{info?.description}</p>
          <div className="hs-section-head">File</div>
          <div className="hs-prop">
            <span className="hs-prop-label">Name</span>
            <span className="hs-prop-value" data-testid="deliver-filename">
              {scene === null ? "—" : deliverFileName(scene.name, format, effectivePlayable, isGame)}
            </span>
          </div>
          <div className="hs-prop">
            <span className="hs-prop-label">Type</span>
            <span className="hs-prop-value">{info?.label}</span>
          </div>
          <div className="hs-prop">
            <span className="hs-prop-label">Solids</span>
            <span className="hs-prop-value">{resolved?.geometry.length ?? "—"}</span>
          </div>
          <div className="hs-section-head">Options</div>
          <label className="hs-check-row" data-disabled={format !== "html" || !isGame}>
            <input
              type="checkbox"
              checked={effectivePlayable}
              disabled={format !== "html" || !isGame}
              onChange={(e) => setPlayable(e.target.checked)}
              data-testid="deliver-playable"
            />
            Playable game
            <span className="hs-tl-meta">{isGame ? (format === "html" ? "HUD, combat, audio" : "html only") : "no player in scene"}</span>
          </label>
          <button type="button" className="hs-btn hs-btn-wide" disabled={disabled} onClick={() => onAddJob(format, playable)} data-testid="deliver-add">
            Add to Render Queue
          </button>
          <div className="hs-section-head">Quick Export</div>
          <div className="hs-quick">
            <button type="button" className="hs-btn" onClick={() => onQuickExport("html", playable)} disabled={disabled} data-testid="export">
              <Icon name="render" size={14} /> .html
            </button>
            <button type="button" className="hs-btn" onClick={() => onQuickExport("glb", playable)} disabled={disabled} data-testid="export-glb">
              <Icon name="render" size={14} /> .glb
            </button>
            <button type="button" className="hs-btn" onClick={() => onQuickExport("stl", playable)} disabled={disabled} data-testid="export-stl">
              <Icon name="render" size={14} /> .stl
            </button>
          </div>
        </div>
      </aside>
      <section className="hs-pane hs-deliver-preview" aria-label="Output preview">
        <div className="hs-pane-head">
          {scene?.name ?? "No scene"}
          <span className="hs-spacer" />
          <span className="hs-tl-meta">front elevation · {format}</span>
        </div>
        <div className="hs-deliver-stage">
          <svg viewBox={`0 0 ${PREVIEW_W} ${PREVIEW_H}`} aria-label="Output preview">
            <rect width={PREVIEW_W} height={PREVIEW_H} fill={scene?.skyColor ?? "#000"} opacity="0.5" />
            {rects.map((r, i) => (
              <rect key={i} x={r.x} y={r.y} width={r.w} height={r.h} fill={r.color} stroke="#0d0d0f" strokeWidth="0.6" />
            ))}
          </svg>
        </div>
      </section>
      <aside className="hs-pane hs-queue" aria-label="Render queue" data-testid="render-queue">
        <div className="hs-pane-head">
          Render Queue
          <span className="hs-spacer" />
          <button type="button" className="hs-btn hs-btn-sm hs-btn-ghost" onClick={onClearDone} disabled={!queue.some((j) => j.status === "done")}>
            Clear done
          </button>
        </div>
        <div className="hs-queue-body">
          {queue.length === 0 && <div className="hs-note">No jobs. Add one from Render Settings, or use Quick Export.</div>}
          {queue.map((job) => (
            <div key={job.id} className="hs-job" data-status={job.status} data-testid="render-job">
              <span className="hs-job-id">Job {job.id}</span>
              <span className="hs-job-name">{job.fileName}</span>
              <span className="hs-job-detail">
                {job.sceneName} · {job.detail}
              </span>
              <span className="hs-job-status">{job.status === "done" && job.bytes !== null ? `✓ ${formatBytes(job.bytes)}` : job.status}</span>
              <button type="button" className="hs-icon-btn" onClick={() => onRemoveJob(job.id)} aria-label={`Remove job ${job.id}`} disabled={job.status === "rendering"}>
                <Icon name="trash" size={13} />
              </button>
            </div>
          ))}
        </div>
        <div className="hs-queue-foot">
          <button type="button" className="hs-btn hs-btn-primary hs-btn-wide" onClick={onRenderAll} disabled={pending === 0} data-testid="deliver-render-all">
            Render All{pending > 0 ? ` (${pending})` : ""}
          </button>
        </div>
      </aside>
    </div>
  );
}
