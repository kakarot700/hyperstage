import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnchorCycleError, AnchorTargetError, PRESETS, SceneValidationError, parseScene, resolveScene } from "@hyperstage/core";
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
import { DeliverPage } from "./components/DeliverPage";
import { Icon } from "./components/Icons";
import type { IconName } from "./components/Icons";
import { Inspector } from "./components/Inspector";
import { MediaPage } from "./components/MediaPage";
import { NodeGraphView } from "./components/NodeGraphView";
import { PhysicsPage } from "./components/PhysicsPage";
import { SceneTree } from "./components/SceneTree";
import { Timeline } from "./components/Timeline";
import { Viewport3D } from "./components/Viewport3D";
import type { CameraCommand } from "./components/Viewport3D";
import { isMacPlatform, isTypingTarget } from "./lib/commands";
import type { Command } from "./lib/commands";
import { applySuggestedFix, computeFixGhost } from "./lib/fixPreview";
import { playButtonLabel, playHint, playModeOf } from "./lib/playMode";
import { MODEL_IMPORT_ACCEPT, enqueueJob, formatBytes, importModelFile, renderModelFiles, sceneForHtml, updateJob } from "./lib/deliver";
import type { DeliverFile, DeliverFormat, RenderJob } from "./lib/deliver";
import { DEFAULT_PAGE, DEFAULT_PANELS, PAGES, PANEL_TOGGLES, editColumns, pageForShortcut } from "./lib/pages";
import type { PanelId, PanelState, StudioPage } from "./lib/pages";
import { presetLabel, presetPositionForKey } from "./lib/presetTabs";
import { formatScene, lineOfNode, lineOfOffset } from "./lib/sceneText";
import { detectCollisionEvents, formatTimecode, stepFrame } from "./lib/timeline";
import type { PlaybackSpeed } from "./lib/timeline";
import { usePlayback } from "./lib/usePlayback";

export { formatScene };

export const STUDIO_VERSION = "3.2.0";

/** Viewer zoom is reported against a 1920×1080 timeline, as Resolve does. */
const TIMELINE_RES: [number, number] = [1920, 1080];

/** Proxy playback renders Play Mode at 0.75 device px per css px (Resolve-style optimized media). */
const PROXY_PIXEL_RATIO = 0.75;

const PAGE_ICON: Record<StudioPage, IconName> = { media: "media", edit: "edit", nodes: "nodes", physics: "physics", deliver: "deliver" };
const PANEL_ICON: Record<PanelId, IconName> = { tree: "tree", dsl: "dsl", nodes: "nodes", inspector: "inspector", diagnostics: "diagnostics" };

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
  const [page, setPage] = useState<StudioPage>(DEFAULT_PAGE);
  const [panels, setPanels] = useState<PanelState>(DEFAULT_PANELS);
  const [speed, setSpeed] = useState<PlaybackSpeed>(1);
  const [loop, setLoop] = useState(false);
  /** Resolve-style proxy playback: Play Mode renders at a reduced pixel ratio. */
  const [proxy, setProxy] = useState(true);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [queue, setQueue] = useState<RenderJob[]>([]);
  const [viewerSize, setViewerSize] = useState<[number, number]>([0, 0]);
  const viewerRef = useRef<HTMLElement | null>(null);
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
    setPage((p) => (p === "media" ? "edit" : p));
    setApplied([]);
    setPlaying(false);
    setWalkMode(false);
    setSelectedId(null);
    setPreviewing(null);
    setText(formatScene(preset.scene));
  }, []);

  const modelInput = useRef<HTMLInputElement | null>(null);
  /** Import .glb / .gltf: converts the file to a scene and loads it into the editor. */
  const importModel = useCallback(async (file: File) => {
    try {
      const { scene, summary, report } = importModelFile(file.name, new Uint8Array(await file.arrayBuffer()));
      setText(formatScene(scene));
      setApplied([]);
      setSelectedId(null);
      setPlaying(false);
      setWalkMode(false);
      setPreviewing(null);
      setPresetKey((k) => k + 1);
      setPage((p) => (p === "media" ? "edit" : p));
      setToast(`Imported ${summary}${report.warnings.length > 0 ? ` · ${report.warnings.length} warning(s)` : ""}`);
    } catch (e) {
      setToast(`Import failed — ${e instanceof Error ? e.message : String(e)}`);
    }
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

  /** Renders one deliverable, downloads it and returns its size. */
  const renderOutput = useCallback(
    async (format: DeliverFormat, playable: boolean, fileName: string): Promise<{ bytes: number; summary: string }> => {
      if (compiled === null) throw new Error("No compiled scene to render");
      let files: DeliverFile[];
      let summary: string;
      if (format === "html") {
        const three = await loadThreeSources();
        const scene = sceneForHtml(compiled.scene, playable);
        const html = exportSceneHtml({ scene, frames: compiled.report.frames, navPath: compiled.report.navPath, title: compiled.scene.name, three });
        files = [{ name: fileName, mime: "text/html", data: html }];
        summary = `${formatBytes(new Blob([html]).size)} standalone HTML`;
      } else {
        ({ files, summary } = renderModelFiles(compiled.scene, format, fileName));
      }
      let total = 0;
      for (const file of files) {
        let part: BlobPart;
        if (typeof file.data === "string") part = file.data;
        else {
          const copy = new Uint8Array(file.data.length);
          copy.set(file.data);
          part = copy.buffer;
        }
        const blob = new Blob([part], { type: file.mime });
        total += blob.size;
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = file.name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 2000);
      }
      return { bytes: total, summary };
    },
    [compiled],
  );

  /** Renders the jobs given (in order), updating each one's status in the queue. */
  const runJobs = useCallback(
    async (jobs: RenderJob[]) => {
      for (const job of jobs) {
        setQueue((q) => updateJob(q, job.id, { status: "rendering" }));
        try {
          const out = await renderOutput(job.format, job.playable, job.fileName);
          setQueue((q) => updateJob(q, job.id, { status: "done", bytes: out.bytes }));
          setToast(`Rendered ${job.fileName} · ${out.summary}`);
        } catch (e) {
          setQueue((q) => updateJob(q, job.id, { status: "failed", detail: e instanceof Error ? e.message : String(e) }));
        }
      }
    },
    [renderOutput],
  );

  /** Quick Export: queue a job and render it right away. */
  const onExport = useCallback(
    (format: DeliverFormat = "html", playable = true) => {
      if (compiled === null) return;
      const next = enqueueJob(queue, format, compiled.scene, playable);
      const job = next[next.length - 1];
      setQueue(next);
      if (job !== undefined) void runJobs([job]);
    },
    [compiled, queue, runJobs],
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
    if (!playing && frame >= count - 1 && !loop) setFrame(0);
    setDirection(1);
    setPlaying(!playing);
  }, [compiled, playing, frame, loop]);

  const togglePanel = useCallback((id: PanelId) => {
    setPage("edit");
    setPanels((p) => ({ ...p, [id]: !p[id] }));
  }, []);

  const goToPage = useCallback((next: StudioPage) => {
    if (next !== "edit") {
      setWalkMode(false);
      setPlaying(false);
    }
    setPage(next);
  }, []);

  usePlayback({ playing, direction, speed, loop, frameCount: compiled?.report.frames.length ?? 0, frame, onFrame: setFrame, onPlayingChange: setPlaying });

  useEffect(() => {
    const el = viewerRef.current;
    if (el === null) return;
    const observer = new ResizeObserver(() => setViewerSize([el.clientWidth, el.clientHeight]));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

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
      ...PANEL_TOGGLES.map((t) => ({
        id: `panel-${t.id}`,
        title: `${panels[t.id] ? "Hide" : "Show"} ${t.label} panel`,
        group: "View" as const,
        keys: [] as string[],
        run: () => togglePanel(t.id),
      })),
      ...PAGES.map((p) => ({ id: `page-${p.id}`, title: `Go to ${p.label} page`, group: "Pages" as const, keys: p.shortcut.split("+"), hint: p.hint, run: () => goToPage(p.id) })),
      { id: "proxy", title: proxy ? "Play Mode at full resolution" : "Play Mode at proxy resolution", group: "View", keys: [], run: () => setProxy((v) => !v) },
      { id: "loop", title: loop ? "Disable loop playback" : "Enable loop playback", group: "Spatial", keys: [], run: () => setLoop((v) => !v) },
      { id: "focus", title: selectedId !== null ? `Focus selection (${selectedId})` : "Focus hero camera", group: "Camera", keys: ["F"], disabled: walkMode, run: focusSelection },
      { id: "cam-hero", title: "Hero camera", group: "Camera", keys: [], disabled: walkMode, run: () => requestCamera("hero") },
      { id: "cam-top", title: "Top orthographic camera", group: "Camera", keys: [], disabled: walkMode, run: () => requestCamera("top") },
      { id: "cam-iso", title: "Isometric camera", group: "Camera", keys: [], disabled: walkMode, run: () => requestCamera("iso") },
      { id: "cam-reset", title: "Reset camera", group: "Camera", keys: ["R"], disabled: walkMode, run: () => requestCamera("reset") },
      { id: "export", title: "Export standalone .html", group: "File", keys: [], disabled: compiled === null, run: () => onExport("html") },
      { id: "export-glb", title: "Export binary glTF (.glb)", group: "File", keys: [], disabled: compiled === null, run: () => onExport("glb") },
      { id: "export-stl", title: "Export 3D-print .stl", group: "File", keys: [], disabled: compiled === null, run: () => onExport("stl") },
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
  }, [busy, report, fixable, playing, frameCount, walkMode, xray, trails, navmesh, panels, loop, proxy, selectedId, compiled, hasSpawn, playKind, loadPreset, onAutoFix, togglePlay, focusSelection, requestCamera, onExport, togglePanel, goToPage]);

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
      const target = pageForShortcut(event.code, event.shiftKey);
      if (target !== null) {
        event.preventDefault();
        goToPage(target);
        return;
      }
      if (event.shiftKey) return;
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
  }, [walkMode, byokOpen, paletteOpen, togglePlay, focusSelection, requestCamera, loadPreset, goToPage]);

  const status =
    error !== null
      ? `✖ ${error.message}`
      : compiled === null
        ? "compiling…"
        : `✓ ${compiled.scene.nodes.length} nodes · ${compiled.resolved.geometry.length} solids · topo-sorted · lint ${compiled.report.elapsedMs.toFixed(1)} ms`;

  const sceneName = compiled?.scene.name ?? null;
  const zoom = viewerSize[0] > 0 ? Math.round(Math.min(viewerSize[0] / TIMELINE_RES[0], viewerSize[1] / TIMELINE_RES[1]) * 100) : 0;
  const lastFrame = Math.max(0, frameCount - 1);
  const transport = (delta: "first" | "reverse" | "stop" | "play" | "last") => {
    if (frameCount === 0) return;
    if (delta === "first") {
      setPlaying(false);
      setFrame(0);
    } else if (delta === "last") {
      setPlaying(false);
      setFrame(lastFrame);
    } else if (delta === "stop") setPlaying(false);
    else if (delta === "reverse") {
      if (playing && direction === -1) setPlaying(false);
      else {
        if (frame === 0 && !loop) setFrame(lastFrame);
        setDirection(-1);
        setPlaying(true);
      }
    } else if (playing && direction === -1) setDirection(1);
    else togglePlay();
  };

  const diagnosticsPane = (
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
  );
  const leftColumn = panels.tree || panels.dsl;
  const rightColumn = panels.inspector || (panels.diagnostics && page !== "physics");

  return (
    <div className="hs-app" data-page={page}>
      <header className="hs-topbar">
        <div className="hs-panel-toggles" role="group" aria-label="Panels">
          {PANEL_TOGGLES.map((t) => (
            <button
              key={t.id}
              type="button"
              className="hs-panel-toggle"
              aria-pressed={page === "edit" && panels[t.id]}
              onClick={() => togglePanel(t.id)}
              data-testid={t.testId}
              title={`${panels[t.id] ? "Hide" : "Show"} ${t.label}`}
            >
              <Icon name={PANEL_ICON[t.id]} size={15} />
              <span>{t.label}</span>
            </button>
          ))}
        </div>
        <div className="hs-project-title" data-testid="project-title">
          HyperStage — {sceneName ?? "Untitled"}
          {busy && <span className="hs-busy-dot" title="Compiling" />}
        </div>
        <div className="hs-topbar-right">
          <button type="button" className="hs-btn hs-btn-ghost" onClick={() => modelInput.current?.click()} data-testid="import-model" title="Import a glTF 2.0 file (.glb / .gltf) as a scene">
            <Icon name="import" size={14} /> Import .glb/.gltf
          </button>
          <input
            ref={modelInput}
            type="file"
            accept={MODEL_IMPORT_ACCEPT}
            hidden
            data-testid="import-model-file"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file !== undefined) void importModel(file);
              e.target.value = "";
            }}
          />
          <button type="button" className="hs-btn hs-btn-ghost" onClick={() => setByokOpen(true)} data-testid="ai-generate">
            <Icon name="spark" size={14} /> AI Generate
          </button>
          <button type="button" className="hs-btn hs-btn-ghost hs-palette-trigger" onClick={() => setPaletteOpen(true)} data-testid="open-palette">
            <Icon name="command" size={14} /> Commands <Keycaps keys={[mod, "K"]} />
          </button>
        </div>
      </header>

      <main className="hs-workspace">
        <div className="hs-page hs-edit" data-active={page === "edit"} aria-hidden={page !== "edit"} style={{ gridTemplateColumns: editColumns(panels) }} data-testid="edit-page">
          {leftColumn && (
            <div className="hs-column hs-column-left" data-split={panels.tree && panels.dsl}>
              {panels.tree && (
                <SceneTree
                  scene={compiled?.scene ?? null}
                  resolved={compiled?.resolved ?? null}
                  report={report}
                  selectedId={selectedId}
                  onSelect={(id) => {
                    setSelectedId(id);
                    revealNode(id);
                  }}
                  onFocus={flyTo}
                />
              )}
              {panels.dsl && (
                <CodeEditorPane value={text} onChange={setText} markers={markers} status={status} statusIsError={error !== null} revealLine={revealLine} onNotice={setToast} />
              )}
            </div>
          )}

          <div className="hs-column hs-viewer-column">
            <div className="hs-pane hs-viewer" data-docked={panels.nodes}>
              <div className="hs-viewer-head">
                <span className="hs-viewer-name" data-testid="viewer-title">
                  {sceneName ?? "—"}
                </span>
                <span className="hs-viewer-zoom" data-testid="viewer-zoom" title="Viewer size against a 1920×1080 timeline">
                  {zoom}%
                </span>
                <button
                  type="button"
                  className="hs-toggle"
                  aria-pressed={proxy}
                  onClick={() => setProxy((v) => !v)}
                  data-testid="toggle-proxy"
                  title="Proxy playback: Play Mode renders at 0.75x pixel ratio for a smoother preview"
                >
                  Proxy
                </button>
                <span className="hs-spacer" />
                <div className="hs-hud" role="group" aria-label="Overlays" hidden={gameActive}>
                  <button type="button" className="hs-toggle" aria-pressed={xray} onClick={() => setXray((v) => !v)} data-testid="toggle-xray" title="X-Ray (X)">
                    X-Ray
                  </button>
                  <button type="button" className="hs-toggle" aria-pressed={trails} onClick={() => setTrails((v) => !v)} data-testid="toggle-trails" title="Trails (T)">
                    Trails
                  </button>
                  <button type="button" className="hs-toggle" aria-pressed={navmesh} onClick={() => setNavmesh((v) => !v)} data-testid="toggle-navpath" title="NavPath (N)">
                    NavPath
                  </button>
                </div>
                {report !== null && (
                  <span className="hs-hud-stats">
                    <span>{report.telemetry.geometryCount} solids</span>
                    <span>{report.navPath.length > 0 ? `nav ${report.navPath.length}` : "nav —"}</span>
                    <span data-tone={report.valid ? "ok" : "err"}>{report.elapsedMs.toFixed(1)} ms</span>
                  </span>
                )}
              </div>
              <section className="hs-viewport" aria-label="3D viewport" ref={viewerRef}>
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
                  suspended={gameActive || page !== "edit"}
                  selectedId={selectedId}
                  onSelect={selectNode}
                  focusRequest={focusRequest}
                  cameraRequest={cameraRequest}
                  ghost={ghost}
                  onGoalReached={() => setToast("🏁 Goal reached!")}
                />
                {gameActive && compiled !== null && <GameViewport resolved={compiled.resolved} pixelRatio={proxy ? PROXY_PIXEL_RATIO : undefined} onExit={() => setWalkMode(false)} />}
                {(toast !== null || (walkMode && !gameActive)) && (
                  <div className="hs-hint" data-testid="toast">
                    {toast ?? playHint(playKind)}
                  </div>
                )}
              </section>
              <div className="hs-transport" role="group" aria-label="Transport">
                <span className="hs-timecode" data-testid="frame-label" title={`tick ${Math.min(frame, lastFrame) + 1}/${frameCount} · 60 fps`}>
                  {formatTimecode(Math.min(frame, lastFrame))}
                </span>
                <span className="hs-spacer" />
                <button type="button" className="hs-tbtn" onClick={() => transport("first")} disabled={frameCount === 0} title="Jump to first frame (Home)" aria-label="First frame" data-testid="transport-first">
                  <Icon name="first" />
                </button>
                <button type="button" className="hs-tbtn" onClick={() => transport("reverse")} disabled={frameCount === 0} aria-pressed={playing && direction === -1} title="Play reverse" aria-label="Play reverse" data-testid="transport-reverse">
                  <Icon name="prev" />
                </button>
                <button type="button" className="hs-tbtn" onClick={() => transport("stop")} disabled={frameCount === 0} title="Stop" aria-label="Stop" data-testid="transport-stop">
                  <Icon name="stop" />
                </button>
                <button
                  type="button"
                  className="hs-tbtn hs-play"
                  onClick={() => transport("play")}
                  disabled={frameCount === 0 || walkMode}
                  aria-pressed={playing && direction === 1}
                  title="Play / pause (Space)"
                  aria-label={playing ? "Pause" : "Play"}
                  data-testid="play"
                >
                  <Icon name={playing && direction === 1 ? "pause" : "play"} />
                </button>
                <button type="button" className="hs-tbtn" onClick={() => transport("last")} disabled={frameCount === 0} title="Jump to last frame (End)" aria-label="Last frame" data-testid="transport-last">
                  <Icon name="last" />
                </button>
                <button type="button" className="hs-tbtn" onClick={() => setLoop((v) => !v)} aria-pressed={loop} title="Loop" aria-label="Loop" data-testid="transport-loop">
                  <Icon name="loop" />
                </button>
                <span className="hs-spacer" />
                {hasSpawn ? (
                  <button
                    type="button"
                    className="hs-toggle hs-playmode"
                    data-variant="play"
                    aria-pressed={walkMode}
                    onClick={() => setWalkMode((v) => !v)}
                    data-testid="walk-mode"
                    title="Play Mode"
                  >
                    <span className="hs-toggle-dot" />
                    {playButtonLabel(playKind, walkMode)}
                  </button>
                ) : (
                  <span className="hs-tl-meta">no spawn · Play Mode off</span>
                )}
              </div>
            </div>
            {panels.nodes && <NodeGraphView scene={compiled?.scene ?? null} report={report} selectedId={selectedId} onSelect={(id) => setSelectedId(id)} compact />}
          </div>

          {rightColumn && (
            <div className="hs-column hs-column-right" data-split={panels.inspector && panels.diagnostics && page !== "physics"}>
              {panels.inspector && (
                <Inspector
                  scene={compiled?.scene ?? null}
                  resolved={compiled?.resolved ?? null}
                  report={report}
                  selectedId={selectedId}
                  frameIndex={Math.min(frame, lastFrame)}
                  frameCount={frameCount}
                  onFrame={(f) => {
                    setPlaying(false);
                    setFrame(f);
                  }}
                  testId="inspector"
                />
              )}
              {panels.diagnostics && page !== "physics" && diagnosticsPane}
            </div>
          )}

          <Timeline
            frames={report?.frames ?? []}
            frame={frame}
            events={collisionEvents}
            triggers={report?.triggerEvents ?? []}
            speed={speed}
            onSpeed={setSpeed}
            onFrame={setFrame}
            onPlayingChange={setPlaying}
          />
        </div>

        {page === "media" && (
          <MediaPage
            presetIndex={presetIndex}
            sceneName={sceneName}
            onLoadPreset={loadPreset}
            onImportModel={() => modelInput.current?.click()}
            onImport={(json, fileName) => {
              setText(json);
              setApplied([]);
              setSelectedId(null);
              setPresetKey((k) => k + 1);
              setPage("edit");
              setToast(`Imported ${fileName}`);
            }}
          />
        )}
        {page === "nodes" && (
          <div className="hs-page hs-nodes-page" data-testid="nodes-page">
            <NodeGraphView scene={compiled?.scene ?? null} report={report} selectedId={selectedId} onSelect={(id) => setSelectedId(id)} testId="node-graph-page" />
            <Inspector
              scene={compiled?.scene ?? null}
              resolved={compiled?.resolved ?? null}
              report={report}
              selectedId={selectedId}
              frameIndex={Math.min(frame, lastFrame)}
              frameCount={frameCount}
              onFrame={setFrame}
            />
          </div>
        )}
        {page === "physics" && <PhysicsPage report={report} resolved={compiled?.resolved ?? null} frame={Math.min(frame, lastFrame)} diagnostics={diagnosticsPane} />}
        {page === "deliver" && (
          <DeliverPage
            scene={compiled?.scene ?? null}
            resolved={compiled?.resolved ?? null}
            queue={queue}
            onQuickExport={(format, playable) => onExport(format, playable)}
            onAddJob={(format, playable) => {
              if (compiled !== null) setQueue((q) => enqueueJob(q, format, compiled.scene, playable));
            }}
            onRenderAll={() => void runJobs(queue.filter((j) => j.status === "queued"))}
            onRemoveJob={(id) => setQueue((q) => q.filter((j) => j.id !== id))}
            onClearDone={() => setQueue((q) => q.filter((j) => j.status !== "done"))}
          />
        )}
      </main>

      <nav className="hs-pagebar" aria-label="Pages">
        <div className="hs-pagebar-mark">
          <span className="hs-mark-glyph" aria-hidden="true" />
          HyperStage <span title={`v${STUDIO_VERSION}`}>{STUDIO_VERSION.split(".").slice(0, 2).join(".")}</span>
          <small data-testid="version">v{STUDIO_VERSION}</small>
        </div>
        <div className="hs-pagebar-tabs" role="tablist">
          {PAGES.map((p) => (
            <button key={p.id} type="button" role="tab" className="hs-page-tab" aria-selected={page === p.id} onClick={() => goToPage(p.id)} data-testid={p.testId} title={`${p.hint} (${p.shortcut})`}>
              <Icon name={PAGE_ICON[p.id]} size={20} />
              <span>{p.label}</span>
            </button>
          ))}
        </div>
        <div className="hs-pagebar-right">
          <button type="button" className="hs-icon-btn" onClick={() => goToPage("media")} title="Home: Media page" aria-label="Home" data-testid="home">
            <Icon name="home" size={17} />
          </button>
          <button type="button" className="hs-icon-btn" onClick={() => setByokOpen(true)} title="Settings: AI provider keys" aria-label="Settings" data-testid="settings">
            <Icon name="gear" size={17} />
          </button>
        </div>
      </nav>

      <CommandPalette open={paletteOpen} commands={commands} onClose={() => setPaletteOpen(false)} />

      <ByokModal
        open={byokOpen}
        onClose={() => setByokOpen(false)}
        onAccept={(_scene, result) => {
          acceptFixed(result, false);
          setPresetKey((k) => k + 1);
          setSelectedId(null);
          setByokOpen(false);
          setPage("edit");
          setToast("Generated world loaded");
        }}
      />
    </div>
  );
}
