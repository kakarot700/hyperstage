import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";

const entry = fileURLToPath(new URL("../src/index.ts", import.meta.url));
const work = mkdtempSync(join(tmpdir(), "hyperstage-cli-"));
const p = (file: string): string => join(work, file);

function cli(...args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, ["--conditions=source", "--import", "tsx", entry, ...args], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    encoding: "utf8",
    timeout: 90000,
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

describe("hyperstage CLI", () => {
  it("init writes a preset scene", () => {
    const r = cli("init", p("castle.scene.json"), "--preset", "1");
    expect(r.status).toBe(0);
    const scene = JSON.parse(readFileSync(join(work, "castle.scene.json"), "utf8")) as { name: string };
    expect(scene.name).toContain("Broken Tower");
    expect(cli("init", p("castle.scene.json")).status).toBe(2);
  });

  it("lint exits 1 on the broken tower and reports E01/E02 with timings", () => {
    const r = cli("lint", p("castle.scene.json"));
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("E01_INTERPENETRATION");
    expect(r.stdout).toContain("E02_UNSTABLE_PHYSICS");
    expect(r.stdout).toMatch(/passes: resolve [\d.]+/);
    const json = cli("lint", p("castle.scene.json"), "--json");
    const report = JSON.parse(json.stdout) as { valid: boolean; diagnostics: unknown[]; frames?: unknown };
    expect(report.valid).toBe(false);
    expect(report.diagnostics).toHaveLength(3);
    expect(report.frames).toBeUndefined();
  });

  it("lint --fix repairs the scene and exits 0", () => {
    const r = cli("lint", p("castle.scene.json"), "--fix", p("fixed.scene.json"));
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("auto-fix:");
    expect(cli("lint", p("fixed.scene.json")).status).toBe(0);
  });

  it("sim runs the rollout and prints final transforms", () => {
    const r = cli("sim", p("castle.scene.json"), "--ticks", "120", "--json");
    expect(r.status).toBe(0);
    const sim = JSON.parse(r.stdout) as { ticks: number; finalTransforms: Record<string, unknown> };
    expect(sim.ticks).toBe(120);
    expect(sim.finalTransforms["block-1"]).toBeDefined();
    expect(cli("sim", p("castle.scene.json"), "--ticks", "0").status).not.toBe(0);
  });

  it("export writes a self-contained HTML player", () => {
    expect(cli("init", p("arena.scene.json"), "--preset", "3").status).toBe(0);
    const r = cli("export", p("arena.scene.json"), "-o", p("arena.html"), "--title", "Arena");
    expect(r.status).toBe(0);
    const html = readFileSync(join(work, "arena.html"), "utf8");
    expect(html).toContain("<title>Arena</title>");
    expect(html).toContain('id="hs-data"');
    expect(html.length).toBeGreaterThan(500_000);
  });

  it("init lists all presets and exports preset 7 as a playable game", () => {
    const help = cli("init", "--help");
    expect(help.stdout).toContain("8 built-in presets");
    expect(help.stdout).toContain("8:sky-archipelago");
    expect(help.stdout).toContain("7:chrono-citadel");
    expect(cli("init", p("bad.scene.json"), "--preset", "99").stderr).toContain("7:chrono-citadel");
    const init = cli("init", p("citadel.scene.json"), "--preset", "7");
    expect(init.status).toBe(0);
    expect(init.stdout).toContain("playable game");
    const r = cli("export", p("citadel.scene.json"), "-o", p("citadel.html"));
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("playable game");
    const html = readFileSync(join(work, "citadel.html"), "utf8");
    expect(html).toContain('<meta name="hyperstage-mode" content="game" />');
    expect(html).toContain('id="hs-game-runtime"');
  });

  it("export picks .glb and .stl from the output extension", () => {
    const glb = cli("export", p("arena.scene.json"), "-o", p("arena.glb"));
    expect(glb.status).toBe(0);
    expect(glb.stdout).toContain("glb");
    const glbBytes = readFileSync(join(work, "arena.glb"));
    expect(glbBytes.readUInt32LE(0)).toBe(0x46546c67);
    expect(glbBytes.readUInt32LE(4)).toBe(2);
    expect(glbBytes.readUInt32LE(8)).toBe(glbBytes.length);

    const stl = cli("export", p("arena.scene.json"), "-o", p("arena.stl"));
    expect(stl.status).toBe(0);
    const stlBytes = readFileSync(join(work, "arena.stl"));
    const triangles = stlBytes.readUInt32LE(80);
    expect(triangles).toBeGreaterThan(0);
    expect(stlBytes.length).toBe(84 + 50 * triangles);

    expect(cli("export", p("arena.scene.json"), "-o", p("arena.fbx")).stderr).toContain("FBX is proprietary");
    expect(cli("export", p("arena.scene.json"), "-o", p("arena.xyz")).status).toBe(2);
    expect(cli("export", p("arena.scene.json"), "--format", "stl").status).toBe(0);
    expect(existsSync(join(work, "arena.stl"))).toBe(true);
  });

  it("lint and export accept a .tsx scene compiled with esbuild", () => {
    writeFileSync(
      p("hinge.scene.tsx"),
      [
        "const joints = [{ id: \"hinge\", type: \"revolute\" as const, bodyA: \"post\", bodyB: \"door\", anchorA: [0.1, 0, 0] as [number, number, number], anchorB: [-0.8, 0, 0] as [number, number, number], axis: [0, 1, 0] as [number, number, number] }];",
        "export default (",
        "  <scene name=\"TSX Hinge\" joints={joints}>",
        "    <box id=\"ground\" size={[20, 0.5, 20]} position={[0, -0.25, 0]} />",
        "    <box id=\"post\" size={[0.2, 2, 0.2]} position={[0, 1, 0]} />",
        "    <box id=\"door\" size={[1, 1.8, 0.1]} position={[0.6, 1, 0]} physics={{ body: \"dynamic\", mass: 5 }} />",
        "  </scene>",
        ");",
        "",
      ].join("\n"),
    );
    const lint = cli("lint", p("hinge.scene.tsx"));
    expect(lint.status).toBe(1);
    expect(lint.stdout).toContain("TSX Hinge");
    expect(lint.stdout).toContain("E05_BROKEN_JOINT");
    const fix = cli("lint", p("hinge.scene.tsx"), "--fix");
    expect(fix.status).toBe(0);
    const fixed = JSON.parse(readFileSync(join(work, "hinge.fixed.json"), "utf8")) as { joints: { anchorB: number[] }[] };
    expect(fixed.joints[0]?.anchorB).toEqual([-0.5, 0, 0]);
    const glb = cli("export", p("hinge.scene.tsx"), "-o", p("hinge.glb"));
    expect(glb.status).toBe(0);
  });

  it("skills install populates .hark, .openhands, .claude and .cursor", () => {
    const r = cli("skills", "install", "--target", work);
    expect(r.status).toBe(0);
    for (const name of ["hyperstage-world-builder", "hyperstage-physics-sim", "hyperstage-spatial-debug"]) {
      for (const agent of ["hark", "openhands", "claude"]) {
        const path = join(work, `.${agent}`, "skills", name, "SKILL.md");
        expect(existsSync(path)).toBe(true);
        expect(readFileSync(path, "utf8")).toMatch(new RegExp(`^---\\nname: ${name}\\ndescription: .+\\n---`));
      }
      const rule = readFileSync(join(work, ".cursor", "rules", `${name}.mdc`), "utf8");
      expect(rule).toMatch(/^---\ndescription: ".+"\nglobs: .+\nalwaysApply: false\n---/);
    }
    expect(cli("skills", "install", "--agents", "vim").status).toBe(2);
  });

  it("export writes glTF / USDA / OBJ with physics and the .glb validates through import", () => {
    expect(cli("init", p("rover.scene.json"), "--preset", "2").status).toBe(0);
    const glb = cli("export", p("rover.scene.json"), "--format", "glb", "-o", p("rover.glb"));
    expect(glb.status).toBe(0);
    expect(glb.stdout).toMatch(/6 rigid bodies/);
    expect(glb.stdout).toMatch(/5 joint\(s\)/);
    const gltf = cli("export", p("rover.scene.json"), "--format", "gltf", "-o", p("rover.gltf"), "--rollout", "30");
    expect(gltf.status).toBe(0);
    expect(gltf.stdout).toMatch(/[1-9]\d* animation\(s\)/);
    const doc = JSON.parse(readFileSync(p("rover.gltf"), "utf8")) as { asset: { version: string }; extensionsUsed: string[]; animations: { name: string }[] };
    expect(doc.asset.version).toBe("2.0");
    expect(doc.extensionsUsed).toContain("KHR_physics_rigid_bodies");
    expect(doc.animations.some((a) => a.name === "rollout")).toBe(true);
    const usda = cli("export", p("rover.scene.json"), "-o", p("rover.usda"));
    expect(usda.status).toBe(0);
    const usdText = readFileSync(p("rover.usda"), "utf8");
    expect(usdText.startsWith("#usda 1.0")).toBe(true);
    expect(usdText).toContain("PhysicsRevoluteJoint");
    expect(cli("export", p("rover.scene.json"), "--format", "usd").status).toBe(0);
    expect(existsSync(p("rover.usda"))).toBe(true);
    const obj = cli("export", p("rover.scene.json"), "--format", "obj", "-o", p("rover.obj"));
    expect(obj.status).toBe(0);
    expect(readFileSync(p("rover.obj"), "utf8")).toContain("mtllib rover.mtl");
    expect(readFileSync(p("rover.mtl"), "utf8")).toContain("newmtl ");
  });

  it("import turns a .glb back into the same scene and refuses to overwrite", () => {
    const r = cli("import", p("rover.glb"), "-o", p("rover-back.scene.json"), "--json");
    expect(r.status).toBe(0);
    const report = JSON.parse(r.stdout) as { out: string; report: { mode: string; edited: string[] } };
    expect(report.report.mode).toBe("hyperstage");
    expect(report.report.edited).toEqual([]);
    expect(JSON.parse(readFileSync(p("rover-back.scene.json"), "utf8"))).toEqual(JSON.parse(readFileSync(p("rover.scene.json"), "utf8")));
    expect(cli("import", p("rover.glb"), "-o", p("rover-back.scene.json")).status).toBe(2);
    const text = cli("import", p("rover.gltf"), "-o", p("rover-gltf.scene.json"), "--lint");
    expect(text.stdout).toContain("imported");
    expect(text.stdout).toMatch(/passes: resolve/);
    expect(cli("import", p("rover.usda")).stderr).toContain(".glb or .gltf");
    const khronos = fileURLToPath(new URL("../../interop/test/fixtures/khronos/Box.glb", import.meta.url));
    const box = cli("import", khronos, "-o", p("box.scene.json"));
    expect(box.status).toBe(0);
    expect(box.stdout).toContain("generic");
  });

  it("bridge serves the scene over WebSocket, applies a patch and saves it to the file", async () => {
    expect(cli("init", p("live.scene.json"), "--preset", "1").status).toBe(0);
    const child = spawn(process.execPath, ["--conditions=source", "--import", "tsx", entry, "bridge", p("live.scene.json"), "--port", "0", "--no-lint"], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    const exited = new Promise<number | null>((resolveExit) => child.on("exit", (code) => resolveExit(code)));
    try {
      const url = await new Promise<string>((resolveUrl, reject) => {
        const timer = setTimeout(() => reject(new Error(`bridge did not start: ${stdout}`)), 60000);
        const check = (): void => {
          const m = /listening on (ws:\/\/[^\s]+)/.exec(stdout);
          if (m?.[1] !== undefined) {
            clearTimeout(timer);
            resolveUrl(m[1]);
          } else setTimeout(check, 50);
        };
        check();
      });
      const socket = new WebSocket(url);
      const messages: { type: string; revision?: number; requestId?: string; scene?: { name: string } }[] = [];
      socket.on("message", (data) => messages.push(JSON.parse(String(data)) as (typeof messages)[number]));
      await new Promise<void>((resolveOpen, reject) => {
        socket.once("open", () => resolveOpen());
        socket.once("error", reject);
      });
      const waitFor = (pred: (m: (typeof messages)[number]) => boolean): Promise<(typeof messages)[number]> =>
        new Promise((resolveMsg, reject) => {
          const timer = setTimeout(() => reject(new Error(`timeout; got ${JSON.stringify(messages.map((m) => m.type))}`)), 20000);
          const poll = (): void => {
            const found = messages.find(pred);
            if (found !== undefined) {
              clearTimeout(timer);
              resolveMsg(found);
            } else setTimeout(poll, 20);
          };
          poll();
        });
      socket.send(JSON.stringify({ type: "hello", protocol: "hyperstage-bridge", version: 1, client: { name: "cli-test" } }));
      expect(await waitFor((m) => m.type === "welcome")).toMatchObject({ revision: 0 });
      expect((await waitFor((m) => m.type === "scene")).scene?.name).toContain("Broken Tower");
      socket.send(JSON.stringify({ type: "patch", requestId: "move", baseRevision: 0, ops: [{ op: "set_transform", id: "block-1", position: [0, 5, 0] }] }));
      expect(await waitFor((m) => m.type === "patched" && m.requestId === "move")).toMatchObject({ revision: 1 });
      await new Promise((r) => setTimeout(r, 200));
      const saved = JSON.parse(readFileSync(p("live.scene.json"), "utf8")) as { nodes: { id: string; position?: number[] }[] };
      expect(saved.nodes.find((n) => n.id === "block-1")?.position).toEqual([0, 5, 0]);
      expect(stdout).toContain("revision 1: patch by cli-test");
      socket.close();
    } finally {
      child.kill("SIGTERM");
    }
    expect(await exited).toBe(0);
    expect(stdout).toContain("bridge stopped");
  }, 90000);
});

