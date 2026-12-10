#!/usr/bin/env node
// HyperStage Studio end-to-end verification.
// Builds the studio, serves `vite preview` on :4173, drives it with headless Chromium
// (SwiftShader WebGL), captures screenshots and fails on any console or page error.
// Usage (from the repo root): node verification/verify-studio.mjs
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";

const OUT = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(OUT);
const STUDIO = join(ROOT, "apps", "studio");
const VITE = join(STUDIO, "node_modules", ".bin", process.platform === "win32" ? "vite.cmd" : "vite");
const PORT = 4173;
const URL = `http://localhost:${PORT}/`;

const log = [];
const note = (line) => {
  log.push(line);
  console.log(line);
};
const consoleErrors = [];
const pageErrors = [];
const failedRequests = [];
const failures = [];
const check = (ok, label) => {
  note(`${ok ? "PASS" : "FAIL"} ${label}`);
  if (!ok) failures.push(label);
};

let server = null;
let browser = null;

function stopServer() {
  if (server === null || server.exitCode !== null) return;
  try {
    // Negative pid kills the whole process group (vite spawns esbuild children).
    process.kill(-server.pid, "SIGTERM");
  } catch {
    server.kill("SIGTERM");
  }
}

async function waitForServer(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (server !== null && server.exitCode !== null) throw new Error(`vite preview exited with code ${server.exitCode}`);
    try {
      const res = await fetch(URL);
      if (res.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`vite preview did not answer on ${URL} within ${timeoutMs} ms`);
}

// Pixel statistics of a canvas, from a screenshot of the element decoded in the page itself
// (WebGL canvases without preserveDrawingBuffer cannot be read back directly).
async function canvasStats(page, locator) {
  const png = await locator.screenshot();
  return page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const c = document.createElement("canvas");
    c.width = bitmap.width;
    c.height = bitmap.height;
    const ctx = c.getContext("2d");
    ctx.drawImage(bitmap, 0, 0);
    const data = ctx.getImageData(0, 0, c.width, c.height).data;
    const colors = new Set();
    let sum = 0;
    let sumSq = 0;
    let n = 0;
    for (let i = 0; i < data.length; i += 4 * 7) {
      const lum = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      sum += lum;
      sumSq += lum * lum;
      n += 1;
      colors.add(((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3));
    }
    const mean = sum / n;
    return { width: c.width, height: c.height, meanLum: Number(mean.toFixed(1)), stdLum: Number(Math.sqrt(Math.max(0, sumSq / n - mean * mean)).toFixed(1)), colors: colors.size };
  }, png.toString("base64"));
}
const isNonBlank = (s) => s.width > 0 && s.stdLum > 8 && s.colors > 64 && s.meanLum > 12 && s.meanLum < 245;

async function main() {
  note(`HyperStage Studio verification · ${new Date().toISOString()}`);

  note("vite build …");
  const build = spawnSync(VITE, ["build"], { cwd: STUDIO, encoding: "utf8", env: { ...process.env, NODE_ENV: "production" } });
  if (build.status !== 0) {
    note(build.stdout ?? "");
    note(build.stderr ?? "");
    throw new Error(`vite build failed with status ${build.status}`);
  }
  note("vite build ok");

  server = spawn(VITE, ["preview", "--port", String(PORT), "--strictPort", "--host", "localhost"], {
    cwd: STUDIO,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverOutput = "";
  server.stdout.on("data", (d) => (serverOutput += d));
  server.stderr.on("data", (d) => (serverOutput += d));
  await waitForServer(30000);
  note(`vite preview listening on ${URL}`);

  browser = await chromium.launch({
    args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("requestfailed", (r) => failedRequests.push(`${r.url()} ${r.failure()?.errorText ?? ""}`));

  const status = () => page.locator('[data-testid="lint-status"]').textContent();
  const frameLabel = () => page.getByTestId("frame-label").textContent();
  const goToPage = async (id) => {
    await page.getByTestId(`page-${id}`).click();
    await page.waitForFunction((tid) => document.querySelector(`[data-testid="${tid}"]`)?.getAttribute("aria-selected") === "true", `page-${id}`, { timeout: 10000 });
  };
  // v3.1: presets are thumbnail clips on the Media page; clicking one loads it and opens the Edit page.
  const loadPresetFromMedia = async (index) => {
    await goToPage("media");
    await page.getByTestId(`preset-${index}`).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="page-edit"]')?.getAttribute("aria-selected") === "true", null, { timeout: 10000 });
  };

  // Preset 1: broken tower.
  await page.goto(URL, { waitUntil: "load" });
  await page.waitForSelector('canvas[data-testid="viewport-canvas"]', { timeout: 60000 });
  await page.waitForSelector('[data-testid="lint-status"]', { timeout: 60000 });
  await page.waitForTimeout(1500);
  const before = (await status())?.trim() ?? "";
  note(`preset1 initial status: ${before}`);
  check(before !== "VALID" && /ERROR/i.test(before), "preset 1 loads with spatial errors");
  await page.screenshot({ path: join(OUT, "preset1-before.png") });

  // v3.1 Resolve-style shell: top bar panel toggles, centered project title, bottom page bar.
  const shell = await page.evaluate(() => ({
    title: document.querySelector('[data-testid="project-title"]')?.textContent ?? "",
    tabs: [...document.querySelectorAll('.hs-pagebar [role="tab"]')].map((t) => t.textContent?.trim()),
    toggles: [...document.querySelectorAll(".hs-panel-toggle")].map((t) => t.textContent?.trim()),
    version: document.querySelector('[data-testid="version"]')?.textContent ?? "",
  }));
  note(`shell: ${JSON.stringify(shell)}`);
  check(
    shell.title.startsWith("HyperStage — ") &&
      JSON.stringify(shell.tabs) === JSON.stringify(["Media", "Edit", "Nodes", "Physics", "Deliver"]) &&
      shell.toggles.length === 5 &&
      shell.version === "v3.2.0",
    "Resolve shell: project title, 5 page tabs, 5 panel toggles, v3.2.0",
  );
  check(/^\d{2}:\d{2}:\d{2}:\d{2}$/.test(((await frameLabel()) ?? "").trim()), "viewer timecode reads HH:MM:SS:FF");

  // Physics page (Color-page analogue) on the broken preset: E01–E06 checks, diagnostics list, 4 scopes.
  await goToPage("physics");
  await page.waitForSelector('[data-testid="physics-page"] [data-testid="scope-passes"] rect', { timeout: 15000 });
  const physics = await page.evaluate(() => ({
    checks: document.querySelectorAll('[data-testid^="check-E0"]').length,
    e01: document.querySelector('[data-testid="check-E01"]')?.getAttribute("data-state"),
    scopes: document.querySelectorAll('[data-testid="scopes"] figure').length,
    cards: document.querySelectorAll('[data-testid="physics-page"] [data-testid="diagnostic-card"]').length,
    passBars: document.querySelectorAll('[data-testid="scope-passes"] .hs-scope-bar').length,
  }));
  note(`physics page: ${JSON.stringify(physics)}`);
  check(physics.checks === 6 && physics.e01 === "err" && physics.scopes === 4 && physics.cards > 0 && physics.passBars === 6, "Physics page renders E01–E06 checks, diagnostics and 4 scopes");
  await page.screenshot({ path: join(OUT, "resolve-physics.png") });
  await page.keyboard.press("Shift+Digit4");
  await page.waitForFunction(() => document.querySelector('[data-testid="page-edit"]')?.getAttribute("aria-selected") === "true", null, { timeout: 10000 });
  check(await page.getByTestId("viewport-canvas").isVisible(), "Shift+4 returns to the Edit page with the viewer");

  // Apply the auto-fix.
  await page.getByTestId("autofix").click();
  await page.waitForFunction(() => document.querySelector('[data-testid="lint-status"]')?.textContent?.trim() === "VALID", null, { timeout: 60000 });
  await page.waitForTimeout(1600);
  note(`preset1 after auto-fix status: ${(await status())?.trim()}`);
  const fixLog = await page.locator('[data-testid="autofix-log"]').textContent().catch(() => null);
  if (fixLog !== null) note(`auto-fix log: ${fixLog.replace(/\s*\n\s*/g, " | ")}`);
  check(((await status())?.trim() ?? "") === "VALID", "auto-fix makes preset 1 VALID");
  await page.screenshot({ path: join(OUT, "preset1-after.png") });

  // Scrub and play the physics timeline.
  const scrubber = page.getByTestId("scrubber");
  await scrubber.focus();
  await page.keyboard.press("End");
  await page.waitForTimeout(250);
  const atEnd = (await frameLabel())?.trim() ?? "";
  note(`scrub End -> ${atEnd}`);
  for (let i = 0; i < 30; i++) await page.keyboard.press("ArrowLeft");
  await page.waitForTimeout(250);
  const back = (await frameLabel())?.trim() ?? "";
  note(`scrub -30 -> ${back}`);
  check(atEnd !== "" && back !== "" && atEnd !== back, "scrubber moves the frame label");
  await page.keyboard.press("Home");
  await page.waitForTimeout(150);
  const home = (await frameLabel())?.trim() ?? "";
  await page.getByTestId("play").click();
  await page.waitForTimeout(1200);
  const played = (await frameLabel())?.trim() ?? "";
  await page.getByTestId("play").click();
  note(`play 1.2s: ${home} -> ${played}`);
  check(played !== home, "play advances the timeline");

  // Presets 2-6: each must load, lint VALID and render. Screenshots for the v2 showcase.
  const showcase = [
    { index: 2, title: "Motorized Rover & Drawbridge", shot: "preset2-rover.png", scrub: 0.75 },
    { index: 3, title: "Playable Parkour Arena", shot: "preset3-parkour.png", scrub: null },
    { index: 4, title: "CSG Villa", shot: "preset4-villa.png", scrub: null },
    { index: 5, title: "Rube Goldberg Marble Cascade", shot: null, scrub: null },
    { index: 6, title: "3D-Printable Planetary Gearset", shot: "preset6-gearset.png", scrub: null },
  ];
  // Media page: the 8 presets as thumbnail clips plus a JSON import tile.
  await goToPage("media");
  const media = await page.evaluate(() => ({
    clips: document.querySelectorAll('[data-testid="media-page"] [data-testid^="preset-"]').length,
    thumbs: document.querySelectorAll('[data-testid="media-page"] .hs-clip-thumb svg rect').length,
    importTile: document.querySelector('[data-testid="import-json"]') !== null,
    p7: document.querySelector('[data-testid="preset-7"]')?.textContent ?? "",
    p8: document.querySelector('[data-testid="preset-8"]')?.textContent ?? "",
  }));
  note(`media page: ${JSON.stringify({ ...media, thumbs: media.thumbs })}`);
  check(media.clips === 8 && media.thumbs > 8 * 3 && media.importTile, "Media page renders 8 preset thumbnails and a JSON import");
  check(media.p8.includes("Sky Archipelago"), "Media page lists preset 8 (Sky Archipelago)");
  await page.screenshot({ path: join(OUT, "resolve-media.png") });
  await goToPage("edit");

  for (const preset of showcase) {
    await loadPresetFromMedia(preset.index);
    await page.waitForFunction(
      (title) => {
        const editor = document.querySelector('[data-testid="scene-editor"]');
        const value = editor instanceof HTMLTextAreaElement ? editor.value : (editor?.textContent ?? "");
        return value.includes(title) && document.querySelector('[data-testid="lint-status"]') !== null;
      },
      preset.title,
      { timeout: 60000 },
    );
    await page.waitForFunction(() => document.querySelector('[data-testid="lint-status"]')?.textContent?.trim() === "VALID", null, { timeout: 60000 });
    if (preset.scrub !== null) {
      const box = await page.getByTestId("scrubber").boundingBox();
      if (box !== null) await page.mouse.click(box.x + box.width * preset.scrub, box.y + box.height / 2);
    }
    await page.waitForTimeout(1800);
    note(`preset${preset.index} status: ${(await status())?.trim()}`);
    check(((await status())?.trim() ?? "") === "VALID", `preset ${preset.index} (${preset.title}) lints VALID`);
    if (preset.shot !== null) await page.screenshot({ path: join(OUT, preset.shot) });
    if (preset.index === 2) {
      // Edit page: viewer, transport, inspector and the pro timeline with V1/A1/markers and a red playhead.
      await page.locator('[data-testid="scene-tree"] [role="treeitem"]').nth(1).click();
      // Re-scrub: the preset's compile can land after the first scrub and reset the playhead.
      const rulerBox = await page.getByTestId("scrubber").boundingBox();
      if (rulerBox !== null) await page.mouse.click(rulerBox.x + rulerBox.width * 0.75, rulerBox.y + rulerBox.height / 2);
      await page.waitForTimeout(800);
      const edit = await page.evaluate(() => ({
        tracks: [...document.querySelectorAll(".hs-tl-head b")].map((b) => b.textContent),
        clip: document.querySelector('.hs-tl-clip[data-kind="video"]') !== null,
        playhead: (() => {
          const el = document.querySelector('[data-testid="playhead"]');
          return el instanceof HTMLElement ? getComputedStyle(el).backgroundColor : "";
        })(),
        sfx: document.querySelectorAll('[data-testid="sfx-event"]').length,
        markers: document.querySelectorAll('[data-testid="collision-dot"]').length,
        transport: ["transport-first", "transport-reverse", "transport-stop", "play", "transport-last", "transport-loop"].every((t) => document.querySelector(`[data-testid="${t}"]`) !== null),
        zoom: document.querySelector('[data-testid="viewer-zoom"]')?.textContent ?? "",
        inspectorRows: document.querySelectorAll('[data-testid="inspector"] .hs-prop').length,
        frame: document.querySelector('[data-testid="frame-label"]')?.textContent ?? "",
      }));
      note(`edit page: ${JSON.stringify(edit)}`);
      check(
        JSON.stringify(edit.tracks) === JSON.stringify(["V1", "A1", "M"]) &&
          edit.clip &&
          edit.playhead === "rgb(230, 75, 60)" &&
          edit.sfx >= edit.markers &&
          edit.transport &&
          /^\d+%$/.test(edit.zoom) &&
          edit.inspectorRows >= 8 &&
          edit.frame !== "00:00:00:00",
        "Edit page renders viewer, transport, inspector and V1/A1/M timeline with a red playhead",
      );
      await page.screenshot({ path: join(OUT, "resolve-edit.png") });
      await page.screenshot({ path: join(OUT, "studio.png") });
    }
    if (preset.index === 4) {
      // Nodes page: Fusion-style graph with CSG operand wires; clicking a node selects it.
      await goToPage("nodes");
      await page.waitForSelector('[data-testid="node-graph"] [data-graph-node]', { timeout: 15000 });
      const graph = await page.evaluate(() => ({
        nodes: document.querySelectorAll('[data-testid="node-graph"] [data-graph-node]').length,
        operands: document.querySelectorAll('[data-testid="node-graph"] .hs-graph-edge[data-kind="operand"]').length,
        edges: document.querySelectorAll('[data-testid="node-graph"] .hs-graph-edge').length,
      }));
      const csgNode = page.locator('[data-testid="node-graph"] [data-graph-node][data-kind="csg"]').first();
      await csgNode.click();
      await page.waitForTimeout(300);
      const selected = await csgNode.getAttribute("aria-selected");
      note(`nodes page: ${JSON.stringify(graph)} selected=${selected}`);
      check(graph.nodes > 10 && graph.operands >= 2 && graph.edges > graph.operands && selected === "true", "Nodes page renders the scene graph with CSG operand edges and click-to-select");
      await page.screenshot({ path: join(OUT, "resolve-nodes.png") });
      await goToPage("edit");
    }
  }

  // Preset 7 (v3): Chrono Citadel loads as a tab, renders terrain + prefab instances in edit mode,
  // and Play Mode mounts the full game view (HUD, sim ticks, input) with zero console errors.
  await goToPage("media");
  check(((await page.getByTestId("preset-7").textContent()) ?? "").includes("Chrono Citadel"), "preset 7 tab is labelled Chrono Citadel");
  await page.getByTestId("preset-7").click();
  await page.waitForFunction(
    () => {
      const editor = document.querySelector('[data-testid="scene-editor"]');
      const value = editor instanceof HTMLTextAreaElement ? editor.value : (editor?.textContent ?? "");
      return value.includes("Chrono Citadel");
    },
    null,
    { timeout: 60000 },
  );
  // The previous preset's VALID status lingers until the (slower) game-scene lint lands; the tree
  // switches to preset 7's nodes only once its compile has finished.
  await page.waitForSelector('[data-testid="scene-tree"] [data-kind="terrain"]', { timeout: 90000 });
  await page.waitForFunction(() => document.querySelector('[data-testid="lint-status"]')?.textContent?.trim() === "VALID", null, { timeout: 90000 });
  check(((await status())?.trim() ?? "") === "VALID", "preset 7 (Chrono Citadel) lints VALID");
  check((await page.locator('[data-testid="scene-tree"] [data-kind="terrain"]').count()) === 1, "scene tree lists the terrain");
  const instanceRows = await page.locator('[data-testid="scene-tree"] [data-kind="instance"]').count();
  const expandedRows = await page.locator('[data-testid="scene-tree"] [data-instance-of]').count();
  note(`preset7 scene tree: ${instanceRows} instances, ${expandedRows} expanded children`);
  check(instanceRows > 0 && expandedRows > instanceRows, "scene tree lists prefab instances with their expanded nodes");
  await page.waitForTimeout(2500);
  await page.screenshot({ path: join(OUT, "preset7-edit.png") });

  const errorsBeforePlay = consoleErrors.length + pageErrors.length;
  await page.getByTestId("walk-mode").click();
  await page.waitForSelector('[data-testid="game-view"] canvas', { timeout: 30000 });
  await page.waitForFunction(() => window.__hyperstageGame !== undefined, null, { timeout: 30000 });
  // W begins the run (dismisses the start card); swiftshader stalls a few seconds on first frames.
  await page.keyboard.down("KeyW");
  await page.waitForFunction(() => (window.__hyperstageGame?.getState().tick ?? 0) > 0, null, { timeout: 90000 });
  const startState = await page.evaluate(() => {
    const s = window.__hyperstageGame.getState();
    return { tick: s.tick, z: s.player.position[2] };
  });
  // Hold W for at least 3.5 s and until 60 sim ticks have run: under SwiftShader Play Mode renders
  // ~3-6 fps and the sim's per-frame catch-up is capped, so a fixed 3.5 s window lands at 58-112 ticks.
  const heldFrom = Date.now();
  const ticked = await page
    .waitForFunction((t) => (window.__hyperstageGame?.getState().tick ?? 0) >= t + 60, startState.tick, { timeout: 20000 })
    .then(() => true)
    .catch(() => false);
  const heldMs = Date.now() - heldFrom;
  if (heldMs < 3500) await page.waitForTimeout(3500 - heldMs);
  await page.keyboard.up("KeyW");
  const walked = await page.evaluate(() => {
    const s = window.__hyperstageGame.getState();
    return { tick: s.tick, z: s.player.position[2] };
  });
  note(`preset7 W: tick ${startState.tick} -> ${walked.tick} (60 ticks after ${(heldMs / 1000).toFixed(1)} s), player z ${startState.z.toFixed(2)} -> ${walked.z.toFixed(2)}`);
  check(ticked && walked.tick - startState.tick >= 60, "game sim ticks while playing (>= 60 ticks with W held, 20 s budget)");
  check(walked.z < startState.z - 1, "holding W walks the player toward the citadel");
  await page.keyboard.down("KeyE");
  await page.waitForTimeout(1500);
  await page.keyboard.up("KeyE");
  await page.waitForTimeout(1000);
  const gameState = await page.evaluate(() => {
    const g = window.__hyperstageGame;
    const s = g.getState();
    const i = g.getInfo();
    return { tick: s.tick, status: s.status, hp: s.player.hp, events: i.eventCounts, camera: i.cameraMode, frames: i.frames, drawCalls: i.drawCalls, triangles: i.triangles, objective: i.hud.objective };
  });
  note(`preset7 play: ${JSON.stringify(gameState)}`);
  check((gameState.events.shoot ?? 0) > 0, "fire (E) shoots in Play Mode");
  check(gameState.camera === "third-person", "Play Mode opens in third-person");
  const hud = await page.evaluate(() => {
    const visible = (sel) => {
      const el = document.querySelector(sel);
      if (!(el instanceof HTMLElement)) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && cs.display !== "none" && cs.visibility !== "hidden" && Number(cs.opacity) > 0;
    };
    return {
      objective: visible('[data-hsg="objective"]') && (document.querySelector('[data-hsg="objective"]')?.textContent ?? "").trim().length > 0,
      score: visible('[data-hsg="score"]'),
      vitals: visible(".hsg-vitals"),
      crosshair: visible(".hsg-crosshair"),
      startHidden: document.querySelector('[data-hsg="start"]')?.getAttribute("data-show") === "false",
    };
  });
  note(`preset7 HUD: ${JSON.stringify(hud)}`);
  check(hud.objective && hud.score && hud.vitals && hud.crosshair && hud.startHidden, "game HUD is visible (objective, score, vitals, crosshair; start card dismissed)");
  await page.screenshot({ path: join(OUT, "preset7-game.png") });
  check(consoleErrors.length + pageErrors.length === errorsBeforePlay, "zero console errors during Play Mode");

  // Exit disposes the game view and restores the edit viewport.
  await page.getByTestId("walk-mode").click();
  await page.waitForFunction(() => document.querySelector('[data-testid="game-view"]') === null && window.__hyperstageGame === undefined, null, { timeout: 15000 });
  check((await page.locator(".hsg-root").count()) === 0, "exiting Play Mode disposes the game view");
  check(await page.getByTestId("viewport-canvas").isVisible(), "edit viewport is back after Play Mode");

  // Deliver page: render settings, preview and render queue. Quick Export renders and queues each job.
  await goToPage("deliver");
  check(
    (await page.getByTestId("deliver-filename").textContent()) === "chrono-citadel.html" && (await page.getByTestId("deliver-playable").isChecked()),
    "Deliver page offers the playable-game .html for preset 7",
  );
  // In-browser HTML export of the game scene inlines the game runtime and the audio engine.
  {
    const [download] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), page.getByTestId("export").click()]);
    const path = await download.path();
    const html = path === null ? "" : readFileSync(path, "utf8");
    note(`preset7 export: ${download.suggestedFilename()} ${(html.length / 1024).toFixed(0)} KiB`);
    check(
      html.includes('name="hyperstage-mode" content="game"') && html.includes('id="hs-game-runtime"') && html.includes('id="hs-audio"'),
      "preset 7 .html export is a playable game with the audio engine inlined",
    );
  }

  // v2 + v3.3 exports: every model format button produces a real file of that format.
  let citadelGlbPath = null;
  for (const [testId, ext] of [["export-glb", ".glb"], ["export-gltf", ".gltf"], ["export-usda", ".usda"], ["export-obj", ".obj"], ["export-stl", ".stl"]]) {
    const downloads = [];
    const onDownload = (d) => downloads.push(d);
    page.on("download", onDownload);
    await Promise.all([page.waitForEvent("download", { timeout: 30000 }), page.getByTestId(testId).click()]);
    if (ext === ".obj") await page.waitForFunction(() => true, null, { timeout: 1000 }).then(() => page.waitForTimeout(500));
    page.off("download", onDownload);
    const first = downloads[0];
    const path = first === undefined ? null : await first.path();
    const bytes = path === null ? Buffer.alloc(0) : readFileSync(path);
    check(first !== undefined && first.suggestedFilename().endsWith(ext), `${testId} downloads a ${ext} file`);
    if (ext === ".glb") {
      const jsonLength = bytes.length >= 20 ? bytes.readUInt32LE(12) : 0;
      const doc = jsonLength > 0 ? JSON.parse(bytes.subarray(20, 20 + jsonLength).toString("utf8")) : {};
      check(bytes.readUInt32LE(0) === 0x46546c67 && (doc.extensionsUsed ?? []).includes("KHR_physics_rigid_bodies") && doc.extras?.HS_hyperstage?.format === "hyperstage-gltf", "Studio .glb carries KHR physics and the HS_hyperstage extension");
      citadelGlbPath = join(tmpdir(), `hs-verify-${process.pid}-citadel.glb`);
      writeFileSync(citadelGlbPath, bytes);
    } else if (ext === ".gltf") {
      const doc = JSON.parse(bytes.toString("utf8"));
      check(doc.asset?.version === "2.0" && String(doc.buffers?.[0]?.uri ?? "").startsWith("data:application/octet-stream;base64,"), "Studio .gltf is glTF 2.0 JSON with an embedded buffer");
    } else if (ext === ".usda") {
      const text = bytes.toString("utf8");
      check(text.startsWith("#usda 1.0") && text.includes('def PhysicsScene "physicsScene"') && text.includes("SphereLight"), "Studio .usda has the UsdPhysics scene and UsdLux lights");
    } else if (ext === ".obj") {
      const names = downloads.map((d) => d.suggestedFilename());
      check(bytes.toString("utf8").includes("mtllib chrono-citadel.mtl") && names.includes("chrono-citadel.mtl"), `Studio .obj downloads with its .mtl (${names.join(", ")})`);
    }
  }
  // Queue an extra .stl job, then Render All.
  await page.getByTestId("format-stl").click();
  await page.getByTestId("deliver-add").click();
  const [queued] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), page.getByTestId("deliver-render-all").click()]);
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="render-job"]')].every((j) => j.getAttribute("data-status") === "done"), null, { timeout: 30000 });
  const jobs = await page.locator('[data-testid="render-job"]').count();
  note(`render queue: ${jobs} jobs, last ${queued.suggestedFilename()}`);
  check(jobs === 7 && queued.suggestedFilename() === "chrono-citadel.stl", "Deliver render queue lists 7 finished jobs (6 quick exports + Render All)");
  await page.getByTestId("format-html").click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(OUT, "resolve-deliver.png") });

  // v3.3 Import .glb/.gltf: a generic Khronos model becomes placeholders; our own .glb comes back lossless.
  {
    const editorText = () =>
      page.evaluate(() => {
        const editor = document.querySelector('[data-testid="scene-editor"]');
        return editor instanceof HTMLTextAreaElement ? editor.value : (editor?.textContent ?? "");
      });
    check((await page.getByTestId("import-model").isVisible()) && (await page.getByTestId("import-model-file").getAttribute("accept")) === ".glb,.gltf,model/gltf-binary,model/gltf+json", "top bar has an Import .glb/.gltf button");
    const boxPath = join(ROOT, "packages", "interop", "test", "fixtures", "khronos", "Box.glb");
    await page.getByTestId("import-model-file").setInputFiles(boxPath);
    await page.waitForFunction(() => (document.querySelector('[data-testid="toast"]')?.textContent ?? "").includes("Imported Box.glb"), null, { timeout: 30000 });
    await page.waitForFunction(() => (document.querySelector('[data-testid="project-title"]')?.textContent ?? "").includes("Box"), null, { timeout: 30000 });
    check((await editorText()).includes("Box.glb#node"), "importing the Khronos Box.glb loads a generic scene with a gltf placeholder");
    if (citadelGlbPath !== null) {
      await page.getByTestId("import-model-file").setInputFiles(citadelGlbPath);
      await page.waitForFunction(() => (document.querySelector('[data-testid="project-title"]')?.textContent ?? "").includes("Chrono Citadel"), null, { timeout: 60000 });
      await page.waitForFunction(() => /VALID|ERROR|WARN/i.test(document.querySelector('[data-testid="lint-status"]')?.textContent ?? ""), null, { timeout: 120000 });
      const toastText = (await page.getByTestId("toast").textContent()) ?? "";
      check(toastText.includes("lossless") && ((await status())?.trim() ?? "") === "VALID", "re-importing the exported .glb restores Chrono Citadel losslessly and it lints VALID");
      rmSync(citadelGlbPath, { force: true });
    }
    await goToPage("media");
    check(await page.getByTestId("import-gltf").isVisible(), "Media page has an Import .glb/.gltf button");
  }

  // Preset 8 (v3.2): Sky Archipelago, the generated big level. Edit view renders the instanced
  // world; the Deliver page's in-browser .html export plays standalone. Both canvases must be non-blank.
  const errorsBeforeP8 = consoleErrors.length + pageErrors.length;
  await goToPage("media");
  await page.getByTestId("preset-8").click();
  await page.waitForFunction(() => document.querySelector('[data-testid="page-edit"]')?.getAttribute("aria-selected") === "true", null, { timeout: 10000 });
  await page.waitForFunction(
    () => {
      const editor = document.querySelector('[data-testid="scene-editor"]');
      const value = editor instanceof HTMLTextAreaElement ? editor.value : (editor?.textContent ?? "");
      return value.includes("Sky Archipelago");
    },
    null,
    { timeout: 60000 },
  );
  // Preset 8 compiles to ~2000 solids: wait until the viewport holds them, then for its own lint verdict.
  await page.waitForFunction(() => (window.__hyperstageStudio?.renderInfo().meshes ?? 0) > 300, null, { timeout: 180000 });
  await page.waitForFunction(() => document.querySelector('[data-testid="lint-status"]')?.textContent?.trim() === "VALID", null, { timeout: 180000 });
  await page.waitForTimeout(3000);
  check(((await status())?.trim() ?? "") === "VALID", "preset 8 (Sky Archipelago) lints VALID");
  const p8Info = await page.evaluate(() => window.__hyperstageStudio.renderInfo());
  note(`preset8 edit render: ${JSON.stringify(p8Info)}`);
  const p8EditCanvas = await canvasStats(page, page.getByTestId("viewport-canvas"));
  note(`preset8 edit canvas: ${JSON.stringify(p8EditCanvas)}`);
  check(isNonBlank(p8EditCanvas), "preset 8 edit viewport canvas is non-blank");
  await page.screenshot({ path: join(OUT, "preset8-edit.png") });
  check(consoleErrors.length + pageErrors.length === errorsBeforeP8, "zero console errors loading preset 8 in the Studio");

  await goToPage("deliver");
  await page.getByTestId("format-html").click();
  const p8Name = (await page.getByTestId("deliver-filename").textContent()) ?? "";
  check(p8Name === "sky-archipelago.html" && (await page.getByTestId("deliver-playable").isChecked()), "Deliver page offers the playable-game .html for preset 8");
  const p8Html = join(tmpdir(), `hyperstage-verify-${process.pid}-sky-archipelago.html`);
  {
    const [download] = await Promise.all([page.waitForEvent("download", { timeout: 120000 }), page.getByTestId("export").click()]);
    await download.saveAs(p8Html);
    const bytes = statSync(p8Html).size;
    note(`preset8 export: ${download.suggestedFilename()} ${(bytes / 1048576).toFixed(2)} MB`);
    check(bytes < 6 * 1048576 && readFileSync(p8Html, "utf8").includes('id="hs-world-bin"'), "preset 8 .html export is under 6 MB with the packed world inlined");
  }
  {
    const gameErrors = [];
    const gamePage = await context.newPage();
    gamePage.on("console", (m) => {
      if (m.type() === "error") gameErrors.push(m.text());
    });
    gamePage.on("pageerror", (e) => gameErrors.push(String(e)));
    await gamePage.goto(pathToFileURL(p8Html).href);
    await gamePage.waitForFunction(() => document.body.dataset.ready === "true", null, { timeout: 120000 });
    await gamePage.waitForFunction(() => window.__hyperstageGame !== undefined, null, { timeout: 60000 });
    await gamePage.keyboard.down("KeyW");
    await gamePage.waitForFunction(() => (window.__hyperstageGame?.getState().tick ?? 0) > 30, null, { timeout: 120000 });
    await gamePage.waitForTimeout(2500);
    await gamePage.keyboard.up("KeyW");
    await gamePage.waitForTimeout(1500);
    const p8Game = await gamePage.evaluate(() => {
      const g = window.__hyperstageGame;
      const s = g.getState();
      const i = g.getInfo();
      return { tick: s.tick, status: s.status, drawCalls: i.drawCalls, triangles: i.triangles, frames: i.frames, objective: i.hud.objective };
    });
    note(`preset8 exported game: ${JSON.stringify(p8Game)}`);
    check(p8Game.tick > 30 && p8Game.status !== "lost", "preset 8 exported game runs its sim");
    const gameCanvas = await canvasStats(gamePage, gamePage.locator("canvas").first());
    note(`preset8 game canvas: ${JSON.stringify(gameCanvas)}`);
    check(isNonBlank(gameCanvas), "preset 8 exported game canvas is non-blank");
    await gamePage.screenshot({ path: join(OUT, "preset8-game.png") });
    note(`preset8 game console errors (${gameErrors.length}): ${JSON.stringify(gameErrors)}`);
    check(gameErrors.length === 0, "zero console errors in the preset 8 exported game");
    await gamePage.close();
    rmSync(p8Html, { force: true });
  }

  await browser.close();
  browser = null;
  if (failures.length > 0 && serverOutput.trim() !== "") note(`vite preview output:\n${serverOutput.trim()}`);
}

function reportErrors() {
  note(`console errors (${consoleErrors.length}): ${JSON.stringify(consoleErrors)}`);
  note(`page errors (${pageErrors.length}): ${JSON.stringify(pageErrors)}`);
  note(`failed requests (${failedRequests.length}): ${JSON.stringify(failedRequests)}`);
  check(consoleErrors.length === 0, "zero console errors");
  check(pageErrors.length === 0, "zero page errors");
}

let exitCode = 0;
try {
  await main();
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error));
  note(`FATAL ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
} finally {
  if (browser !== null) await browser.close().catch(() => undefined);
  stopServer();
}
reportErrors();
if (failures.length > 0) {
  note(`RESULT: FAILED (${failures.length}): ${failures.join("; ")}`);
  exitCode = 1;
} else note("RESULT: PASSED");
writeFileSync(join(OUT, "verification-log.txt"), `${log.join("\n")}\n`);
process.exit(exitCode);
