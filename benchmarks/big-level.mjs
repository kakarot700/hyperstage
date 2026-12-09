#!/usr/bin/env node
/**
 * HyperStage big-level benchmark (v3.2).
 *
 * Generates a deterministic big level (`generateBigLevel({ seed, scale })`, scale 10 = 400 m world,
 * ~2,000 solids, ~300 entities, 128-cell terrain) and measures every stage an agent or a player
 * touches: parse + resolve, mesh bake, each lint pass (E01-E06), autofix of a broken variant,
 * game-sim ms per tick (against preset 7 as the reference), HTML export size and time and, with
 * --headless, the exported game's FPS / sim ticks / draw calls in headless Chromium (SwiftShader)
 * plus the Studio edit view and Play Mode (needs a built Studio: `apps/studio/dist`).
 *
 * Usage (after `pnpm build`):
 *   node benchmarks/big-level.mjs [--scale 10] [--seed 1] [--label after] [--headless] [--studio]
 * Results are merged into benchmarks/big-level-results.json under `--label` (default "current").
 * Headless runs need the Playwright Chromium env (PLAYWRIGHT_BROWSERS_PATH, LD_LIBRARY_PATH).
 */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = (pkg, file = "index.js") => pathToFileURL(join(root, "packages", pkg, "dist", file)).href;
const core = await import(dist("core"));
const linter = await import(dist("spatial-linter"));
const exporter = await import(dist("mcp-server", "html-exporter.js"));
const { loadThreeSources } = await import(dist("mcp-server", "three-sources.js"));

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
};
const scale = Number(option("scale", "10"));
const seed = Number(option("seed", "1"));
const label = option("label", "current");
const RUNS = Number(option("runs", "3"));

const now = () => performance.now();
const r3 = (v) => Number(v.toFixed(3));
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};
const time = (fn) => {
  const t0 = now();
  const value = fn();
  return { value, ms: now() - t0 };
};

await linter.getRapier();
const results = { scale, seed, generatedAt: new Date().toISOString(), node: process.version };

// ---------- generate + parse/resolve ----------
const genRuns = [];
const resolveRuns = [];
let scene = null;
let resolved = null;
for (let i = 0; i < RUNS; i++) {
  const g = time(() => core.generateBigLevel({ seed, scale }));
  genRuns.push(g.ms);
  scene = g.value;
  const r = time(() => core.resolveScene(core.parseScene(scene)));
  resolveRuns.push(r.ms);
  resolved = r.value;
}
const dynamicBodies = resolved.geometry.filter((g) => core.bodyKindOf(g.node) === "dynamic").length;
const kinematicBodies = resolved.geometry.filter((g) => core.bodyKindOf(g.node) === "kinematic").length;
const entities = scene.entities ?? [];
results.level = {
  worldMeters: core.BIG_LEVEL_DISTRICT_M * scale,
  authoredNodes: scene.nodes.length,
  instances: scene.nodes.filter((n) => n.kind === "instance").length,
  resolvedSolids: resolved.geometry.length,
  physicsBodies: resolved.geometry.length,
  dynamicBodies,
  kinematicBodies,
  entities: entities.length,
  enemies: entities.filter((e) => e.kind === "enemy").length,
  pickups: entities.filter((e) => e.kind === "pickup").length,
  doors: entities.filter((e) => e.kind === "door").length,
  terrainResolution: scene.nodes.find((n) => n.kind === "terrain")?.resolution ?? null,
};
results.generateMs = r3(median(genRuns));
results.parseResolveMs = r3(median(resolveRuns));

// ---------- mesh bake ----------
const bakeRuns = [];
let baked = null;
for (let i = 0; i < RUNS; i++) {
  const b = time(() => exporter.bakeMeshData(resolved));
  bakeRuns.push(b.ms);
  baked = b.value;
}
results.meshBakeMs = r3(median(bakeRuns));
results.meshBakeBytes = baked.binary.byteLength;
results.meshCount = baked.meshes.length;

// ---------- lint ----------
const lintRuns = [];
let report = null;
for (let i = 0; i < RUNS; i++) {
  const t0 = now();
  report = await linter.lintScene(scene);
  lintRuns.push({ wall: now() - t0, telemetry: report.telemetry.passMs, elapsed: report.elapsedMs });
}
const pick = (key) => r3(median(lintRuns.map((l) => l.telemetry[key])));
results.lint = {
  valid: report.valid,
  diagnostics: report.diagnostics.length,
  fullMs: r3(median(lintRuns.map((l) => l.elapsed))),
  wallMs: r3(median(lintRuns.map((l) => l.wall))),
  passMs: {
    resolve: pick("resolve"),
    "E01 overlap": pick("overlap"),
    "E02+E05 physics": pick("physics"),
    "E03 camera": pick("camera"),
    "E04 navmesh": pick("navmesh"),
    "E06 gameplay": pick("gameplay"),
  },
  navCells: report.telemetry.navCells,
};

// ---------- autofix (broken variant: 8 crates sunk 0.3 m into their decks, 2 enemies embedded) ----------
const broken = structuredClone(scene);
let sunk = 0;
for (const node of broken.nodes) {
  if (sunk >= 8) break;
  if (node.kind === "box" && node.physics?.body === "dynamic" && node.position !== undefined) {
    node.position = [node.position[0], node.position[1] - 0.3, node.position[2]];
    sunk += 1;
  }
}
let embedded = 0;
for (const entity of broken.entities ?? []) {
  if (embedded >= 2) break;
  if (entity.kind === "enemy") {
    entity.position = [entity.position[0], entity.position[1] - 1.6, entity.position[2]];
    embedded += 1;
  }
}
const t0fix = now();
const fixed = await linter.autoFixScene(broken);
results.autofix = {
  ms: r3(now() - t0fix),
  initialDiagnostics: fixed.initialReport.diagnostics.length,
  applied: fixed.applied.length,
  passes: fixed.passes,
  finalValid: fixed.report.valid,
};

// ---------- game sim ----------
function simBench(sceneAst, ticks) {
  const built = time(() => core.buildGameWorld(sceneAst));
  const sim = core.createGameSimulation(built.value);
  const per = [];
  for (let t = 0; t < ticks; t++) {
    const phase = Math.floor(t / 120) % 4;
    const input = {
      moveX: phase === 1 ? 1 : phase === 3 ? -1 : 0,
      moveZ: phase === 0 ? -1 : phase === 2 ? 1 : 0,
      jump: t % 90 === 0,
      fire: t % 15 === 0,
      aimYaw: (t / 240) * Math.PI,
      aimPitch: 0,
    };
    const s = now();
    sim.step(input);
    per.push(now() - s);
  }
  per.sort((a, b) => a - b);
  const mean = per.reduce((a, b) => a + b, 0) / per.length;
  return {
    buildWorldMs: r3(built.ms),
    staticTriangles: built.value.staticTriangles.length / 9,
    ticks,
    meanMsPerTick: r3(mean),
    p95MsPerTick: r3(per[Math.floor(per.length * 0.95)]),
    maxMsPerTick: r3(per[per.length - 1]),
  };
}
results.sim = simBench(scene, 1200);
results.simPreset7 = simBench(core.getPreset(7).scene, 1200);

// ---------- HTML export ----------
const three = loadThreeSources();
const exportRun = time(() => exporter.exportGameHtml({ scene, frames: [], navPath: [], three }));
const html = exportRun.value;
results.htmlExport = { ms: r3(exportRun.ms), bytes: Buffer.byteLength(html), megabytes: Number((Buffer.byteLength(html) / 1048576).toFixed(2)) };
const workDir = mkdtempSync(join(tmpdir(), "hs-big-"));
const bigHtml = join(workDir, "big-level.html");
writeFileSync(bigHtml, html);
const p7Html = join(workDir, "preset7.html");
writeFileSync(p7Html, exporter.exportGameHtml({ scene: core.getPreset(7).scene, frames: [], navPath: [], three }));

// ---------- headless ----------
const CHROME_ARGS = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"];

async function measureGame(page, seconds) {
  await page.waitForFunction(() => window.__hyperstageGame !== undefined, null, { timeout: 120000 });
  // An input override starts the simulation without a click (the start card waits for one).
  await page.evaluate(() => window.__hyperstageGame.setInput({ moveZ: 0 }));
  const t0 = now();
  try {
    await page.waitForFunction(() => (window.__hyperstageGame?.getState().tick ?? 0) > 0, null, { timeout: 180000 });
  } catch {
    const info = await page.evaluate(() => window.__hyperstageGame.getInfo());
    return { error: "no simulation tick within 180 s", frames: info.frames, drawCalls: info.drawCalls, meshes: info.meshes };
  }
  const firstTickMs = now() - t0;
  await page.waitForTimeout(1500);
  await page.evaluate(() => window.__hyperstageGame.setInput({ moveZ: -1, fire: true }));
  const a = await page.evaluate(() => ({ info: window.__hyperstageGame.getInfo(), t: performance.now() }));
  await page.waitForTimeout(seconds * 1000);
  const b = await page.evaluate(() => ({ info: window.__hyperstageGame.getInfo(), t: performance.now() }));
  await page.evaluate(() => window.__hyperstageGame.setInput(null));
  const wall = (b.t - a.t) / 1000;
  return {
    firstTickMs: r3(firstTickMs),
    fps: Number(((b.info.frames - a.info.frames) / wall).toFixed(2)),
    ticksPerSecond: Number(((b.info.ticks - a.info.ticks) / wall).toFixed(1)),
    realTimeRatio: Number(((b.info.ticks - a.info.ticks) / wall / 60).toFixed(3)),
    drawCalls: b.info.drawCalls,
    triangles: b.info.triangles,
    meshes: b.info.meshes,
  };
}

async function headlessExport(chromium) {
  const browser = await chromium.launch({ args: CHROME_ARGS });
  const out = {};
  const errors = [];
  try {
    for (const [name, file] of [["preset7", p7Html], ["bigLevel", bigHtml]]) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
      const page = await context.newPage();
      page.on("console", (m) => {
        if (m.type() === "error" && !m.text().includes("GPU stall due to ReadPixels")) errors.push(`${name}: ${m.text()}`);
      });
      page.on("pageerror", (e) => errors.push(`${name}: ${String(e)}`));
      const t0 = now();
      await page.goto(pathToFileURL(file).href);
      await page.waitForFunction(() => document.body.dataset.ready === "true", null, { timeout: 120000 });
      const loadMs = now() - t0;
      out[name] = { loadMs: r3(loadMs), ...(await measureGame(page, 8)) };
      await context.close();
    }
  } finally {
    await browser.close();
  }
  out.consoleErrors = errors;
  return out;
}

function serveStatic(dir) {
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".wasm": "application/wasm", ".json": "application/json" };
  const server = createServer((req, res) => {
    const path = decodeURIComponent((req.url ?? "/").split("?")[0]);
    let file = join(dir, path === "/" ? "index.html" : path);
    if (!existsSync(file)) file = join(dir, "index.html");
    res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
    res.end(readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

async function headlessStudio(chromium) {
  const studioDist = join(root, "apps", "studio", "dist");
  if (!existsSync(join(studioDist, "index.html"))) return { skipped: "apps/studio/dist missing (run vite build in apps/studio)" };
  const server = await serveStatic(studioDist);
  const url = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch({ args: CHROME_ARGS });
  const errors = [];
  const out = {};
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    page.on("console", (m) => {
      if (m.type() === "error" && !m.text().includes("GPU stall due to ReadPixels")) errors.push(m.text());
    });
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(url);
    await page.waitForSelector('canvas[data-testid="viewport-canvas"]', { timeout: 60000 });
    for (const index of [7, 8]) {
      const t0 = now();
      await page.keyboard.press(String(index));
      await page.waitForFunction(
        (n) => (window.__hyperstageStudio?.renderInfo().meshes ?? 0) > n,
        index === 8 ? 1500 : 30,
        { timeout: 120000 },
      );
      await page.waitForFunction(() => {
        const s = document.querySelector('[data-testid="lint-status"]')?.textContent?.trim();
        return s === "VALID" || s === "INVALID";
      }, null, { timeout: 180000 });
      // Lint status of the previous preset can linger: wait until it settles on this one.
      await page.waitForTimeout(2500);
      const loadMs = now() - t0;
      // Main-thread responsiveness: longest gap between 50 ms timers over 3 s while the view renders.
      const a = await page.evaluate(() => ({ info: window.__hyperstageStudio.renderInfo(), t: performance.now() }));
      const gap = await page.evaluate(
        () =>
          new Promise((resolve) => {
            let last = performance.now();
            let worst = 0;
            const id = setInterval(() => {
              const t = performance.now();
              worst = Math.max(worst, t - last);
              last = t;
            }, 50);
            setTimeout(() => {
              clearInterval(id);
              resolve(worst);
            }, 3000);
          }),
      );
      await page.waitForTimeout(2000);
      const b = await page.evaluate(() => ({ info: window.__hyperstageStudio.renderInfo(), t: performance.now() }));
      const status = await page.locator('[data-testid="lint-status"]').textContent();
      const edit = {
        loadMs: r3(loadMs),
        lintStatus: status?.trim(),
        fps: Number(((b.info.frames - a.info.frames) / ((b.t - a.t) / 1000)).toFixed(2)),
        worstMainThreadGapMs: r3(gap),
        drawCalls: b.info.drawCalls,
        triangles: b.info.triangles,
        meshes: b.info.meshes,
        objects: b.info.objects,
      };
      // Interaction latency: time for a camera-switch command to land in the next rendered frame.
      const t1 = now();
      await page.getByTestId("cam-top").click();
      await page.waitForFunction((f) => window.__hyperstageStudio.renderInfo().frames > f + 1, b.info.frames, { timeout: 30000 });
      edit.clickToFrameMs = r3(now() - t1);
      await page.getByTestId("cam-hero").click();
      await page.getByTestId("walk-mode").click();
      const play = await measureGame(page, 8);
      await page.getByTestId("walk-mode").click();
      await page.waitForFunction(() => window.__hyperstageGame === undefined, null, { timeout: 30000 });
      out[`preset${index}`] = { edit, play };
    }
    await context.close();
  } finally {
    await browser.close();
    server.close();
  }
  out.consoleErrors = errors;
  return out;
}

if (flag("headless") || flag("studio")) {
  const { chromium } = await import("playwright");
  if (flag("headless")) results.headlessExport = await headlessExport(chromium);
  if (flag("studio")) results.headlessStudio = await headlessStudio(chromium);
}

// ---------- write ----------
const outFile = join(root, "benchmarks", "big-level-results.json");
const all = existsSync(outFile) ? JSON.parse(readFileSync(outFile, "utf8")) : {};
all[label] = { ...(all[label] ?? {}), ...results };
writeFileSync(outFile, `${JSON.stringify(all, null, 2)}\n`);
console.log(JSON.stringify(results, null, 2));
console.log(`\nwrote ${outFile} [${label}]`);
