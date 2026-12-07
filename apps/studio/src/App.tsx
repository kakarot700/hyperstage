import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnchorCycleError, AnchorTargetError, PRESETS, SceneValidationError, exportGlb, exportStl, parseScene, resolveScene } from "@hyperstage/core";
import type { ResolvedScene, SceneAST } from "@hyperstage/core";
import { autoFixScene, lintScene } from "@hyperstage/spatial-linter";
import type { AppliedFix, AutoFixResult, LintReport, SpatialDiagnostic } from "@hyperstage/spatial-linter";
import { exportSceneHtml } from "@hyperstage/mcp-server/html-exporter";
import { ByokModal } from "./components/ByokModal";
import { CodeEditorPane } from "./components/CodeEditorPane";
import type { EditorMarker } from "./components/CodeEditorPane";
import { CommandPalette, Keycaps } from "./components/CommandPalette";
import { DiagnosticsPane } from "./components/DiagnosticsPane";
import { GameViewport } from "./components/GameViewport";
import { SceneTree } from "./components/SceneTree";
import { TimelineBar } from "./components/TimelineBar";
import { Viewport3D } from "./components/Viewport3D";
import type { CameraCommand } from "./components/Viewport3D";
import { isMacPlatform, isTypingTarget } from "./lib/commands";
import type { Command } from "./lib/commands";
import { applySuggestedFix, computeFixGhost } from "./lib/fixPreview";
import { playButtonLabel, playHint, playModeOf } from "./lib/playMode";
import { presetLabel, presetPositionForKey, presetTabs } from "./lib/presetTabs";
import { formatScene, lineOfNode, lineOfOffset } from "./lib/sceneText";
import { detectCollisionEvents } from "./lib/timeline";

export { formatScene };

export const STUDIO_VERSION = "3.0.0";

interface Compiled {
  scene: SceneAST;
  resolved: ResolvedScene;
  report: LintReport;
}

/** three.js sources for the standalone export, plus the built audio engine that game exports inline. */
async function loadThreeSources() {
  const [core, module, orbit, audio] = await Promise.all([
    import("three-root/build/three.core.min.js?raw"),
    import("three-root/build/three.module.min.js?raw"),
    import("three-root/examples/jsm/controls/OrbitControls.js?raw"),
    import("@hyperstage/audio/dist/index.js?raw"),
  ]);
  return { core: core.default, module: module.default, orbitControls: orbit.default, audioEngine: audio.default };
}


export function App() {
  const [presetIndex, setPresetIndex] = useState(0);
  const [presetKey, setPresetKey] = useState(0);
  const [text, setText] = useState(() => formatScene(PRESETS[0]?.scene ?? { name: "empty", gravity: [0, -9.81, 0], skyColor: "#08090A", nodes: [] }));
  const [compiled, setCompiled] = useState<Compiled | null>(null);
  const [error, setError] = useState<{ message: string; line: number | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [xray, setXray] = useState(false);
  const [trails, setTrails] = useState(true);
  const [navmesh, setNavmesh] = useState(true);
  const [walkMode, setWalkMode] = useState(false);
  const [applied, setApplied] = useState<AppliedFix[]>([]);
  const [transitionKey, setTransitionKey] = useState(0);
  const [byokOpen, setByokOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [treeCollapsed, setTreeCollapsed] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<{ nodeId: string; nonce: number } | null>(null);
  const [cameraRequest, setCameraRequest] = useState<{ command: CameraCommand; nonce: number } | null>(null);
  const [revealLine, setRevealLine] = useState<{ line: number; nonce: number } | null>(null);
  const [previewing, setPreviewing] = useState<SpatialDiagnostic | null>(null);
  const sequence = useRef(0);
  const nonce = useRef(0);
  const skipNextCompile = useRef(false);

  const compile = useCallback(async (source: string): Promise<void> => {
    const id = ++sequence.current;
    let raw: unknown;
    try {
      raw = JSON.parse(source);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const pos = /position (\d+)/.exec(message);
      setError({ message: `JSON: ${message}`, line: pos?.[1] !== undefined ? lineOfOffset(source, Number(pos[1])) : null });
      return;
    }
    try {
      const scene = parseScene(raw);
      const resolved = resolveScene(scene);
      setBusy(true);
      const report = await lintScene(scene);
      if (id !== sequence.current) return;
      setCompiled({ scene, resolved, report });
      setError(null);
      setFrame(0);
    } catch (e) {
      if (id !== sequence.current) return;
      if (e instanceof SceneValidationError) {
        const first = e.issues[0];
        const nodeIndex = first !== undefined ? /^nodes\.(\d+)/.exec(first.path)?.[1] : undefined;
        const nodes = (raw as { nodes?: { id?: unknown }[] }).nodes;
        const nodeId = nodeIndex !== undefined ? nodes?.[Number(nodeIndex)]?.id : undefined;
        setError({ message: e.message, line: typeof nodeId === "string" ? lineOfNode(source, nodeId) : null });
      } else if (e instanceof AnchorCycleError) {
        setError({ message: e.message, line: lineOfNode(source, e.cycle[0] ?? "") });
      } else if (e instanceof AnchorTargetError) {
        setError({ message: e.message, line: lineOfNode(source, e.nodeId) });
      } else {
        setError({ message: e instanceof Error ? e.message : String(e), line: null });
      }
    } finally {
      if (id === sequence.current) setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (skipNextCompile.current) {
      skipNextCompile.current = false;
      return;
    }
    const timer = window.setTimeout(() => void compile(text), 280);
    return () => window.clearTimeout(timer);
  }, [text, compile]);

  useEffect(() => {
    if (toast === null) return;
    const timer = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // A selection or preview that no longer exists in the recompiled scene is dropped.
  useEffect(() => {
    setPreviewing(null);
    // Expanded prefab children (`<instance>.<child>`) live in the resolved scene.
    if (compiled !== null && selectedId !== null && !compiled.scene.nodes.some((n) => n.id === selectedId) && !compiled.resolved.scene.nodes.some((n) => n.id === selectedId)) {
      setSelectedId(null);
    }
  }, [compiled]);

  const loadPreset = useCallback((index: number) => {
    const preset = PRESETS[index];
    if (preset === undefined) return;
    setPresetIndex(index);
    setPresetKey((k) => k + 1);
    setApplied([]);
    setPlaying(false);
    setWalkMode(false);
    setSelectedId(null);
    setPreviewing(null);
    setText(formatScene(preset.scene));
  }, []);

  const acceptFixed = useCallback((result: AutoFixResult, animate: boolean) => {
    const resolved = resolveScene(result.scene);
    skipNextCompile.current = true;
    sequence.current++;
    setText(formatScene(result.scene));
    setCompiled({ scene: result.scene, resolved, report: result.report });
    setApplied(result.applied);
    setError(null);
    setFrame(0);
    if (animate) setTransitionKey((k) => k + 1);
  }, []);

  const onAutoFix = useCallback(async () => {
    if (compiled === null) return;
    setBusy(true);
    setPlaying(false);
    setPreviewing(null);
    try {
      const result = await autoFixScene(compiled.scene);
      acceptFixed(result, true);
      setToast(
        result.report.valid
          ? `Auto-fix applied ${result.applied.length} patch(es) in ${result.passes} pass(es) — scene valid`
          : `Auto-fix applied ${result.applied.length} patch(es); ${result.report.diagnostics.length} diagnostic(s) remain`,
      );
    } finally {
      setBusy(false);
    }
  }, [compiled, acceptFixed]);

  const onApplyFix = useCallback(
    async (diagnostic: SpatialDiagnostic) => {
      if (compiled === null) return;
      let next: SceneAST | null;
      try {
        next = applySuggestedFix(compiled.scene, diagnostic);
      } catch (e) {
        setToast(`Fix could not be applied — ${e instanceof Error ? e.message : String(e)}`);
        return;
      }
      if (next === null) return;
      setPreviewing(null);
      setPlaying(false);
      setBusy(true);
      const id = ++sequence.current;
      try {
        const resolved = resolveScene(next);
        const report = await lintScene(next);
        if (id !== sequence.current) return;
        skipNextCompile.current = true;
        setText(formatScene(next));
        setCompiled({ scene: next, resolved, report });
        setError(null);
        setFrame(0);
        setTransitionKey((k) => k + 1);
        setToast(`Applied ${diagnostic.code.slice(0, 3)} fix to ${diagnostic.suggestedFix?.nodeId ?? diagnostic.suggestedJointFix?.jointId ?? diagnostic.nodeId}`);
      } catch (e) {
        setToast(`Fix could not be applied — ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        if (id === sequence.current) setBusy(false);
      }
    },
    [compiled],
  );

  const onExport = useCallback(
    async (format: "html" | "glb" | "stl" = "html") => {
      if (compiled === null) return;
      const slug = compiled.scene.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "scene";
      let blob: Blob;
      let summary: string;
      if (format === "html") {
        const three = await loadThreeSources();
        const html = exportSceneHtml({ scene: compiled.scene, frames: compiled.report.frames, navPath: compiled.report.navPath, title: compiled.scene.name, three });
        blob = new Blob([html], { type: "text/html" });
        summary = `${(html.length / 1024).toFixed(0)} KiB standalone HTML`;
      } else {
        const result = format === "glb" ? exportGlb(compiled.scene) : exportStl(compiled.scene);
        const bytes = new Uint8Array(result.bytes.length);
        bytes.set(result.bytes);
        blob = new Blob([bytes.buffer], { type: format === "glb" ? "model/gltf-binary" : "model/stl" });
        summary = `${(result.bytes.length / 1024).toFixed(0)} KiB .${format} (${result.stats.triangles} triangles)`;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${slug}.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
      setToast(`Exported ${summary}`);
    },
    [compiled],
  );

  const requestCamera = useCallback((command: CameraCommand) => {
    setCameraRequest({ command, nonce: ++nonce.current });
  }, []);

  const flyTo = useCallback((nodeId: string) => {
    setSelectedId(nodeId);
    setFocusRequest({ nodeId, nonce: ++nonce.current });
  }, []);

  const revealNode = useCallback(
    (nodeId: string) => {
      const line = lineOfNode(text, nodeId);
      if (line !== null) setRevealLine({ line, nonce: ++nonce.current });
    },
    [text],
  );

  const selectNode = useCallback((nodeId: string | null) => {
    setSelectedId(nodeId);
  }, []);

  /** F: fly to the selection, or back to the hero camera when nothing is selected. */
  const focusSelection = useCallback(() => {
    if (selectedId !== null) flyTo(selectedId);
    else requestCamera("hero");
  }, [selectedId, flyTo, requestCamera]);

  const togglePlay = useCallback(() => {
    const count = compiled?.report.frames.length ?? 0;
    if (count === 0) return;
    if (!playing && frame >= count - 1) setFrame(0);
    setPlaying(!playing);
  }, [compiled, playing, frame]);

  const ghost = useMemo(() => {
    if (previewing === null || compiled === null) return null;
    return computeFixGhost(compiled.scene, previewing);
  }, [previewing, compiled]);

  const collisionEvents = useMemo(
    () => (compiled === null ? [] : detectCollisionEvents(compiled.report.frames, compiled.scene.gravity)),
    [compiled],
  );

  const markers: EditorMarker[] = useMemo(() => {
    const list: EditorMarker[] = [];
    if (error !== null && error.line !== null) list.push({ line: error.line, message: error.message });
    if (error === null && compiled !== null) {
      for (const d of compiled.report.diagnostics) {
        const line = lineOfNode(text, d.nodeId);
        if (line !== null) list.push({ line, message: `${d.code}: ${d.message}`, code: d.code.slice(0, 3) });
      }
    }
    return list;
  }, [error, compiled, text]);

  const report = compiled?.report ?? null;
  const playKind = playModeOf(compiled?.scene ?? null);
  const hasSpawn = playKind !== "none";
  const gameActive = walkMode && playKind === "game" && compiled !== null;
  const frameCount = report?.frames.length ?? 0;
  const fixable = report?.diagnostics.some((d) => d.suggestedFix !== undefined || d.suggestedJointFix !== undefined) ?? false;
  const mod = isMacPlatform() ? "⌘" : "Ctrl";

  const commands: Command[] = useMemo(() => {
    const list: Command[] = PRESETS.map((preset, i) => ({
      id: `preset-${preset.index}`,
      title: `Load preset: ${presetLabel(preset.title)}`,
      group: "Presets",
      keys: [String(preset.index)],
      hint: preset.description,
      run: () => loadPreset(i),
    }));
    list.push(
      { id: "autofix", title: "Run Spatial Auto-Fix", group: "Spatial", keys: [], hint: "repair E01–E04", disabled: busy || report === null || report.valid || !fixable, run: () => void onAutoFix() },
      { id: "play", title: playing ? "Pause physics playback" : "Play physics playback", group: "Spatial", keys: ["Space"], disabled: frameCount === 0 || walkMode, run: togglePlay },
      { id: "xray", title: xray ? "Disable X-Ray" : "Enable X-Ray", group: "View", keys: ["X"], run: () => setXray((v) => !v) },
      { id: "trails", title: trails ? "Hide Trails" : "Show Trails", group: "View", keys: ["T"], run: () => setTrails((v) => !v) },
      { id: "navpath", title: navmesh ? "Hide NavPath" : "Show NavPath", group: "View", keys: ["N"], run: () => setNavmesh((v) => !v) },
      { id: "tree", title: treeCollapsed ? "Show Scene Tree" : "Hide Scene Tree", group: "View", keys: [], run: () => setTreeCollapsed((v) => !v) },
      { id: "focus", title: selectedId !== null ? `Focus selection (${selectedId})` : "Focus hero camera", group: "Camera", keys: ["F"], disabled: walkMode, run: focusSelection },
      { id: "cam-hero", title: "Hero camera", group: "Camera", keys: [], disabled: walkMode, run: () => requestCamera("hero") },
      { id: "cam-top", title: "Top orthographic camera", group: "Camera", keys: [], disabled: walkMode, run: () => requestCamera("top") },
      { id: "cam-iso", title: "Isometric camera", group: "Camera", keys: [], disabled: walkMode, run: () => requestCamera("iso") },
      { id: "cam-reset", title: "Reset camera", group: "Camera", keys: ["R"], disabled: walkMode, run: () => requestCamera("reset") },
      { id: "export", title: "Export standalone .html", group: "File", keys: [], disabled: compiled === null, run: () => void onExport("html") },
      { id: "export-glb", title: "Export binary glTF (.glb)", group: "File", keys: [], disabled: compiled === null, run: () => void onExport("glb") },
      { id: "export-stl", title: "Export 3D-print .stl", group: "File", keys: [], disabled: compiled === null, run: () => void onExport("stl") },
      { id: "ai", title: "AI Generate scene (BYOK)", group: "File", keys: [], run: () => setByokOpen(true) },
    );
    if (hasSpawn) {
      list.push({
        id: "walk",
        title: walkMode ? "Exit play mode" : playKind === "game" ? "Play game (WASD, click to fire)" : "Enter play mode (WASD)",
        group: "Spatial",
        keys: [],
        run: () => setWalkMode((v) => !v),
      });
    }
    return list;
  }, [busy, report, fixable, playing, frameCount, walkMode, xray, trails, navmesh, treeCollapsed, selectedId, compiled, hasSpawn, playKind, loadPreset, onAutoFix, togglePlay, focusSelection, requestCamera, onExport]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (walkMode || byokOpen) return;
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if (paletteOpen || event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
      if (isTypingTarget(event.target)) return;
      const key = event.key.toLowerCase();
      if (event.key === " ") {
        event.preventDefault();
        togglePlay();
      } else if (key === "f") focusSelection();
      else if (key === "r") requestCamera("reset");
      else if (key === "x") setXray((v) => !v);
      else if (key === "t") setTrails((v) => !v);
      else if (key === "n") setNavmesh((v) => !v);
      else if (key === "escape") setSelectedId(null);
      else {
        const position = presetPositionForKey(key);
        if (position !== null) loadPreset(position);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [walkMode, byokOpen, paletteOpen, togglePlay, focusSelection, requestCamera, loadPreset]);

  const status =
    error !== null
      ? `✖ ${error.message}`
      : compiled === null
        ? "compiling…"
        : `✓ ${compiled.scene.nodes.length} nodes · ${compiled.resolved.geometry.length} solids · topo-sorted · lint ${compiled.report.elapsedMs.toFixed(1)} ms`;

  return (
    <div className="hs-app">
      <header className="hs-topbar">
        <div className="hs-brand">
          <span className="hs-brand-mark" />
          HyperStage <small data-testid="version">v{STUDIO_VERSION}</small>
        </div>
        <nav className="hs-presets" aria-label="Presets">
          {presetTabs().map((tab, i) => (
            <button
              key={tab.preset.id}
              type="button"
              className="hs-preset"
              aria-pressed={i === presetIndex}
              onClick={() => loadPreset(i)}
              title={`${tab.preset.description} (${tab.index})`}
              data-testid={tab.testId}
              data-category={tab.preset.category}
            >
              <span className="hs-preset-index">{tab.index}</span>
              {tab.label}
            </button>
          ))}
        </nav>
        <span className="hs-spacer" />
        <button type="button" className="hs-btn hs-btn-ghost hs-palette-trigger" onClick={() => setPaletteOpen(true)} data-testid="open-palette">
          Commands <Keycaps keys={[mod, "K"]} />
        </button>
        <div className="hs-export-group" role="group" aria-label="Export">
          <button type="button" className="hs-btn" onClick={() => void onExport("html")} disabled={compiled === null} data-testid="export">
            ⤓ .html
          </button>
          <button type="button" className="hs-btn" onClick={() => void onExport("glb")} disabled={compiled === null} data-testid="export-glb">
            .glb
          </button>
          <button type="button" className="hs-btn" onClick={() => void onExport("stl")} disabled={compiled === null} data-testid="export-stl">
            .stl
          </button>
        </div>
        <button type="button" className="hs-btn hs-btn-primary" onClick={() => setByokOpen(true)}>
          ✦ AI Generate
        </button>
      </header>

      <main className="hs-main">
        <SceneTree
          scene={compiled?.scene ?? null}
          resolved={compiled?.resolved ?? null}
          report={report}
          frameIndex={frame}
          selectedId={selectedId}
          collapsed={treeCollapsed}
          onCollapsedChange={setTreeCollapsed}
          onSelect={(id) => {
            setSelectedId(id);
            revealNode(id);
          }}
          onFocus={flyTo}
        />

        <CodeEditorPane
          value={text}
          onChange={setText}
          markers={markers}
          status={status}
          statusIsError={error !== null}
          revealLine={revealLine}
          onNotice={setToast}
        />

        <section className="hs-viewport" aria-label="3D viewport">
          <Viewport3D
            scene={compiled?.scene ?? null}
            resolved={compiled?.resolved ?? null}
            report={report}
            frameIndex={frame}
            transitionKey={transitionKey}
            presetKey={presetKey}
            xray={xray}
            trails={trails}
            navmesh={navmesh}
            walkMode={walkMode && playKind === "walk"}
            suspended={gameActive}
            selectedId={selectedId}
            onSelect={selectNode}
            focusRequest={focusRequest}
            cameraRequest={cameraRequest}
            ghost={ghost}
            onGoalReached={() => setToast("🏁 Goal reached!")}
          />
          {gameActive && compiled !== null && <GameViewport resolved={compiled.resolved} onExit={() => setWalkMode(false)} />}
          {gameActive && (
            <div className="hs-pill hs-game-exit">
              <button type="button" className="hs-toggle" data-variant="play" aria-pressed={true} onClick={() => setWalkMode(false)} data-testid="walk-mode">
                <span className="hs-toggle-dot" />
                {playButtonLabel(playKind, true)}
              </button>
            </div>
          )}
          <div className="hs-hud" hidden={gameActive}>
            <div className="hs-pill" role="group" aria-label="Overlays">
              <button type="button" className="hs-toggle" aria-pressed={xray} onClick={() => setXray((v) => !v)} data-testid="toggle-xray" title="X-Ray (X)">
                <span className="hs-toggle-dot" />
                X-Ray
                <kbd className="hs-kbd hs-kbd-sm">X</kbd>
              </button>
              <button type="button" className="hs-toggle" aria-pressed={trails} onClick={() => setTrails((v) => !v)} data-testid="toggle-trails" title="Trails (T)">
                <span className="hs-toggle-dot" />
                Trails
                <kbd className="hs-kbd hs-kbd-sm">T</kbd>
              </button>
              <button type="button" className="hs-toggle" aria-pressed={navmesh} onClick={() => setNavmesh((v) => !v)} data-testid="toggle-navpath" title="NavPath (N)">
                <span className="hs-toggle-dot" />
                NavPath
                <kbd className="hs-kbd hs-kbd-sm">N</kbd>
              </button>
            </div>
            {hasSpawn && !gameActive && (
              <div className="hs-pill">
                <button
                  type="button"
                  className="hs-toggle"
                  data-variant="play"
                  aria-pressed={walkMode}
                  onClick={() => setWalkMode((v) => !v)}
                  data-testid="walk-mode"
                >
                  <span className="hs-toggle-dot" />
                  {playButtonLabel(playKind, walkMode)}
                </button>
              </div>
            )}
            <span className="hs-hud-right" />
            {report !== null && (
              <div className="hs-pill hs-hud-stats">
                <span className="hs-badge">{report.telemetry.geometryCount} solids</span>
                <span className="hs-badge">{report.navPath.length > 0 ? `nav ${report.navPath.length} pts` : "nav —"}</span>
                <span className={`hs-badge ${report.valid ? "hs-badge-ok" : "hs-badge-err"}`}>{report.elapsedMs.toFixed(1)} ms</span>
              </div>
            )}
          </div>
          {(toast !== null || (walkMode && !gameActive)) && (
            <div className="hs-hint" data-testid="toast">
              {toast ?? playHint(playKind)}
            </div>
          )}
        </section>

        <DiagnosticsPane
          report={report}
          busy={busy}
          applied={applied}
          selectedId={selectedId}
          previewing={previewing}
          onAutoFix={() => void onAutoFix()}
          onFlyTo={(id) => {
            flyTo(id);
            revealNode(id);
          }}
          onPreviewFix={setPreviewing}
          onApplyFix={(d) => void onApplyFix(d)}
        />
      </main>

      <TimelineBar frameCount={frameCount} frame={frame} playing={playing} events={collisionEvents} onFrame={setFrame} onPlayingChange={setPlaying} />

      <CommandPalette open={paletteOpen} commands={commands} onClose={() => setPaletteOpen(false)} />

      <ByokModal
        open={byokOpen}
        onClose={() => setByokOpen(false)}
        onAccept={(_scene, result) => {
          acceptFixed(result, false);
          setPresetKey((k) => k + 1);
          setSelectedId(null);
          setByokOpen(false);
          setToast("Generated world loaded");
        }}
      />
    </div>
  );
}
