import { useMemo, useRef, useState } from "react";
import { PRESETS, resolveScene } from "@hyperstage/core";
import type { ResolvedScene } from "@hyperstage/core";
import { presetLabel, presetTabs } from "../lib/presetTabs";
import { sceneSummary, sceneThumbnail } from "../lib/scopes";
import { Icon } from "./Icons";

export interface MediaPageProps {
  presetIndex: number;
  sceneName: string | null;
  onLoadPreset: (index: number) => void;
  /** Loads imported JSON text into the DSL editor. */
  onImport: (text: string, fileName: string) => void;
  /** Opens the .glb / .gltf import picker. */
  onImportModel: () => void;
}

type Bin = "all" | "game" | "robotics" | "architecture" | "cad" | "other";

const THUMB_W = 192;
const THUMB_H = 108;

/** Media page: the presets as thumbnail clips in bins (Resolve's Media Pool), plus a JSON import. */
export function MediaPage({ presetIndex, sceneName, onLoadPreset, onImport, onImportModel }: MediaPageProps) {
  const [bin, setBin] = useState<Bin>("all");
  const [selected, setSelected] = useState(presetIndex);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const clips = useMemo(
    () =>
      presetTabs().map((tab) => {
        let resolved: ResolvedScene | null = null;
        try {
          resolved = resolveScene(tab.preset.scene);
        } catch {
          resolved = null;
        }
        return {
          tab,
          rects: resolved === null ? [] : sceneThumbnail(resolved, THUMB_W, THUMB_H),
          summary: resolved === null ? null : sceneSummary(tab.preset.scene, resolved),
          bin: (tab.preset.category ?? "other") as Bin,
        };
      }),
    [],
  );
  const bins: { id: Bin; label: string; count: number }[] = [
    { id: "all", label: "Master", count: clips.length },
    ...(["game", "robotics", "architecture", "cad", "other"] as const)
      .map((id) => ({ id, label: id === "cad" ? "CAD" : id === "other" ? "Compiler" : id[0]?.toUpperCase() + id.slice(1), count: clips.filter((c) => c.bin === id).length }))
      .filter((b) => b.count > 0),
  ];
  const shown = clips.filter((c) => bin === "all" || c.bin === bin);
  const info = clips[selected] ?? clips[0];

  return (
    <div className="hs-page hs-media" data-testid="media-page">
      <aside className="hs-pane hs-bins" aria-label="Bins">
        <div className="hs-pane-head">Bins</div>
        <div className="hs-bins-body">
          {bins.map((b) => (
            <button key={b.id} type="button" className="hs-bin" aria-pressed={bin === b.id} onClick={() => setBin(b.id)} data-depth={b.id === "all" ? 0 : 1} data-testid={`bin-${b.id}`}>
              <Icon name="folder" size={14} />
              <span>{b.label}</span>
              <span className="hs-bin-count">{b.count}</span>
            </button>
          ))}
        </div>
      </aside>
      <section className="hs-pane hs-pool" aria-label="Media pool">
        <div className="hs-pane-head">
          Media Pool
          <span className="hs-tl-meta">{bins.find((b) => b.id === bin)?.label}</span>
          <span className="hs-spacer" />
          <button type="button" className="hs-btn hs-btn-sm" onClick={() => fileRef.current?.click()} data-testid="import-json">
            <Icon name="import" size={14} /> Import JSON…
          </button>
          <button type="button" className="hs-btn hs-btn-sm" onClick={onImportModel} data-testid="import-gltf">
            <Icon name="import" size={14} /> Import .glb/.gltf…
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            hidden
            data-testid="import-file"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file === undefined) return;
              void file.text().then((text) => onImport(text, file.name));
              e.target.value = "";
            }}
          />
        </div>
        <div className="hs-pool-grid">
          {shown.map(({ tab, rects, summary }) => {
            const position = PRESETS.indexOf(tab.preset);
            return (
              <button
                key={tab.preset.id}
                type="button"
                className="hs-clip"
                aria-pressed={position === presetIndex}
                data-selected={position === selected}
                data-category={tab.preset.category}
                data-testid={tab.testId}
                title={`${tab.preset.description} (${tab.index})`}
                onMouseEnter={() => setSelected(position)}
                onFocus={() => setSelected(position)}
                onClick={() => onLoadPreset(position)}
              >
                <span className="hs-clip-thumb">
                  <svg viewBox={`0 0 ${THUMB_W} ${THUMB_H}`} aria-hidden="true">
                    <rect width={THUMB_W} height={THUMB_H} fill={tab.preset.scene.skyColor} opacity="0.55" />
                    {rects.map((r, i) => (
                      <rect key={i} x={r.x} y={r.y} width={r.w} height={r.h} fill={r.color} stroke="#0d0d0f" strokeWidth="0.4" opacity="0.92" />
                    ))}
                  </svg>
                  <span className="hs-clip-index">{tab.index}</span>
                  {summary?.game === true && <span className="hs-clip-flag">GAME</span>}
                </span>
                <span className="hs-clip-label">{tab.label}</span>
              </button>
            );
          })}
          <button type="button" className="hs-clip hs-clip-import" onClick={() => fileRef.current?.click()} title="Import a SceneAST .json file">
            <span className="hs-clip-thumb">
              <Icon name="import" size={28} />
            </span>
            <span className="hs-clip-label">Import JSON</span>
          </button>
        </div>
      </section>
      <aside className="hs-pane hs-metadata" aria-label="Metadata">
        <div className="hs-pane-head">Metadata</div>
        {info !== undefined && (
          <div className="hs-inspector-body">
            <div className="hs-section-head">Clip</div>
            <Row label="Name" value={presetLabel(info.tab.preset.title)} />
            <Row label="Preset" value={String(info.tab.index)} />
            <Row label="Bin" value={info.tab.preset.category ?? "compiler"} />
            <Row label="Playable" value={info.tab.preset.playable ? "yes" : "no"} />
            {info.summary !== null && (
              <>
                <div className="hs-section-head">Scene</div>
                <Row label="Nodes" value={String(info.summary.nodes)} />
                <Row label="Solids" value={String(info.summary.solids)} />
                <Row label="Joints" value={String(info.summary.joints)} />
                <Row label="Entities" value={String(info.summary.entities)} />
                <Row label="Game" value={info.summary.game ? "player + HUD" : "—"} />
              </>
            )}
            <div className="hs-section-head">Description</div>
            <p className="hs-meta-desc">{info.tab.preset.description}</p>
            <div className="hs-section-head">Timeline</div>
            <Row label="Loaded" value={sceneName ?? "—"} />
          </div>
        )}
      </aside>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="hs-prop">
      <span className="hs-prop-label">{label}</span>
      <span className="hs-prop-value">{value}</span>
    </div>
  );
}
