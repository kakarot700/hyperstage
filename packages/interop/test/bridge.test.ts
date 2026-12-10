import { afterEach, describe, expect, it } from "vitest";
import { getPreset, parseScene } from "@hyperstage/core";
import type { SceneAST } from "@hyperstage/core";
import { BRIDGE_CLOSE_CODES, BRIDGE_PROTOCOL, BRIDGE_PROTOCOL_VERSION, BridgeServer } from "../src/bridge-server.js";
import { exportGltf, fromBase64, importGltf, toBase64 } from "../src/index.js";
import { applyPatch, PatchError } from "../src/bridge-protocol.js";
import { BridgeTestClient } from "./ws-client.js";
import { plain } from "./helpers.js";

function preset(id: number): SceneAST {
  const p = getPreset(id);
  if (p === undefined) throw new Error(`no preset ${id}`);
  return parseScene(p.scene);
}

const hello = (name: string, snapshot?: "json" | "glb" | "none"): Record<string, unknown> => ({
  type: "hello",
  protocol: BRIDGE_PROTOCOL,
  version: BRIDGE_PROTOCOL_VERSION,
  client: { name, kind: "test" },
  ...(snapshot === undefined ? {} : { snapshot }),
});

const servers: BridgeServer[] = [];
const clients: BridgeTestClient[] = [];

async function start(scene: SceneAST, extra: Partial<Parameters<typeof BridgeServer.start>[0]> = {}): Promise<BridgeServer> {
  const server = await BridgeServer.start({ scene, port: 0, ...extra });
  servers.push(server);
  return server;
}

async function connect(server: BridgeServer, name: string, snapshot?: "json" | "glb" | "none"): Promise<BridgeTestClient> {
  const client = await BridgeTestClient.connect(server.url);
  clients.push(client);
  client.send(hello(name, snapshot));
  return client;
}

afterEach(async () => {
  for (const c of clients.splice(0)) if (c.closeCode === null) await c.close();
  for (const s of servers.splice(0)) await s.close();
});

describe("bridge protocol: applyPatch", () => {
  it("moves, re-materials and removes nodes, cascading joints and triggers", () => {
    const scene = preset(2);
    const moved = applyPatch(scene, [{ op: "set_transform", id: "chassis", position: [0, 0.6, 1.5] }]);
    expect(moved.scene.nodes.find((n) => n.id === "chassis")).toMatchObject({ position: [0, 0.6, 1.5] });
    const removed = applyPatch(scene, [{ op: "remove_node", id: "drawbridge" }]);
    expect(removed.removed).toEqual(expect.arrayContaining(["bridge-hinge", "plate-lowers-bridge"]));
    expect(() => applyPatch(scene, [{ op: "set_material", id: "nope", material: "warm-oak" }])).toThrow(PatchError);
    expect(() => applyPatch(scene, [{ op: "set_transform", id: "sun", rotationDeg: [0, 1, 0] }])).toThrow(PatchError);
  });
});

describe("bridge server over a real WebSocket", () => {
  it("handshakes, sends a JSON snapshot and pushes lint for revision 0", async () => {
    const scene = preset(1);
    const server = await start(scene);
    expect(server.url).toMatch(/^ws:\/\/127\.0\.0\.1:\d+$/);
    const client = await connect(server, "blender");
    const welcome = await client.next("welcome");
    expect(welcome).toMatchObject({ protocol: BRIDGE_PROTOCOL, version: 1, revision: 0, server: { name: "hyperstage" } });
    expect(welcome.capabilities).toEqual(expect.arrayContaining(["snapshot.json", "snapshot.glb", "patch", "lint.push", "play", "set_scene"]));
    const snapshot = await client.next("scene");
    expect(snapshot.format).toBe("json");
    expect(plain(snapshot.scene)).toEqual(plain(scene));
    const lint = await client.next("lint");
    expect(lint.revision).toBe(0);
    expect(lint.valid).toBe(false);
    expect(lint.diagnostics.map((d) => d.code)).toEqual(expect.arrayContaining(["E01_INTERPENETRATION"]));
    expect(server.clientCount).toBe(1);
  });

  it("sends a GLB snapshot that imports back to the same scene", async () => {
    const scene = preset(3);
    const server = await start(scene, { lint: false });
    const client = await connect(server, "godot", "glb");
    await client.next("welcome");
    const snapshot = await client.next("scene");
    expect(snapshot.format).toBe("glb");
    const back = importGltf(fromBase64(snapshot.glbBase64 ?? ""));
    expect(plain(back.scene)).toEqual(plain(scene));
    client.send({ type: "get_scene", requestId: "r1", format: "json" });
    const json = await client.next("scene", (m) => m.requestId === "r1");
    expect(json.format).toBe("json");
  });

  it("applies patches, broadcasts them to every client and re-lints the new revision", async () => {
    const changes: number[] = [];
    const server = await start(preset(1), { onSceneChange: (_s, rev) => changes.push(rev) });
    const a = await connect(server, "unity");
    const b = await connect(server, "unreal", "none");
    await a.next("welcome");
    await b.next("welcome");
    await a.next("lint", (m) => m.revision === 0);
    await b.next("lint", (m) => m.revision === 0);
    expect(b.pending("scene")).toHaveLength(0);

    a.send({ type: "patch", requestId: "p1", baseRevision: 0, ops: [{ op: "set_transform", id: "block-1", position: [0, 3, 0] }, { op: "set_material", id: "block-1", material: "warm-oak" }] });
    const ack = await a.next("patched", (m) => m.requestId === "p1");
    expect(ack.revision).toBe(1);
    expect(ack.origin).toBe("unity");
    const seen = await b.next("patched");
    expect(seen.requestId).toBeUndefined();
    expect(seen.ops).toHaveLength(2);
    expect(server.scene.nodes.find((n) => n.id === "block-1")).toMatchObject({ position: [0, 3, 0], material: "warm-oak" });
    expect(changes).toEqual([1]);
    const lintA = await a.next("lint", (m) => m.revision === 1);
    const lintB = await b.next("lint", (m) => m.revision === 1);
    expect(lintA.diagnostics).toEqual(lintB.diagnostics);
  });

  it("rejects stale revisions, invalid patches, bad JSON and unknown messages without dropping the connection", async () => {
    const server = await start(preset(1), { lint: false });
    const c = await connect(server, "tester");
    await c.next("welcome");
    c.send({ type: "patch", requestId: "s", baseRevision: 7, ops: [{ op: "remove_node", id: "block-1" }] });
    expect(await c.next("error", (m) => m.requestId === "s")).toMatchObject({ code: "stale_revision" });
    c.send({ type: "patch", requestId: "i", ops: [{ op: "remove_node", id: "ghost" }] });
    expect(await c.next("error", (m) => m.requestId === "i")).toMatchObject({ code: "invalid_patch" });
    c.send("{nope");
    expect(await c.next("error", (m) => m.code === "bad_json")).toBeDefined();
    c.send({ type: "teleport", requestId: "u" });
    expect(await c.next("error", (m) => m.requestId === "u")).toMatchObject({ code: "bad_message" });
    c.send({ type: "ping", requestId: "pp", t: 42 });
    expect(await c.next("pong", (m) => m.requestId === "pp")).toMatchObject({ t: 42 });
    expect(server.revision).toBe(0);
  });

  it("replaces the whole scene from a GLB and re-sends snapshots", async () => {
    const server = await start(preset(1), { lint: false });
    const a = await connect(server, "blender");
    const b = await connect(server, "web");
    await a.next("welcome");
    await b.next("welcome");
    await a.next("scene");
    await b.next("scene");
    const next = preset(4);
    a.send({ type: "set_scene", requestId: "g", glbBase64: toBase64(exportGltf(next).glb) });
    expect(await a.next("scene_replaced", (m) => m.requestId === "g")).toMatchObject({ revision: 1, origin: "blender" });
    expect(await b.next("scene_replaced")).toMatchObject({ revision: 1 });
    const snap = await b.next("scene", (m) => m.revision === 1);
    expect(plain(snap.scene)).toEqual(plain(next));
    a.send({ type: "set_scene", requestId: "bad", scene: { name: "x" } });
    expect(await a.next("error", (m) => m.requestId === "bad")).toMatchObject({ code: "invalid_scene" });
    a.send({ type: "set_scene", requestId: "both", scene: next, glbBase64: "AAAA" });
    expect(await a.next("error", (m) => m.requestId === "both")).toMatchObject({ code: "bad_message" });
  });

  it("answers lint requests and pushes host-side scene changes", async () => {
    const server = await start(preset(3));
    const c = await connect(server, "lint-client");
    await c.next("welcome");
    await c.next("lint", (m) => m.revision === 0 && m.requestId === undefined);
    c.send({ type: "lint", requestId: "L" });
    const answer = await c.next("lint", (m) => m.requestId === "L");
    expect(answer.revision).toBe(0);
    expect(server.setScene(preset(1))).toBe(1);
    expect(await c.next("scene_replaced")).toMatchObject({ revision: 1, origin: "server" });
    const pushed = await c.next("lint", (m) => m.revision === 1);
    expect(pushed.valid).toBe(false);
  });

  it("plays the deterministic rollout as frames and stops on request or scene change", async () => {
    const server = await start(preset(1), { lint: false, playTicks: 120 });
    const viewer = await connect(server, "viewer", "none");
    const driver = await connect(server, "driver", "none");
    await viewer.next("welcome");
    await driver.next("welcome");
    driver.send({ type: "play", requestId: "go", fps: 60 });
    const started = await driver.next("play_state", (m) => m.requestId === "go");
    expect(started).toMatchObject({ playing: true, reason: "started" });
    expect(await viewer.next("play_state")).toMatchObject({ playing: true });
    const first = await viewer.next("frame");
    expect(first.transforms["block-1"]?.position).toHaveLength(3);
    const ended = await viewer.next("play_state", (m) => !m.playing, 30000);
    expect(ended.reason).toBe("ended");
    expect(viewer.pending("frame").length + 1).toBeGreaterThanOrEqual(100);

    driver.send({ type: "play", fps: 10 });
    await driver.next("play_state", (m) => m.playing);
    driver.send({ type: "stop", requestId: "halt" });
    expect(await driver.next("play_state", (m) => m.requestId === "halt")).toMatchObject({ playing: false, reason: "stopped" });

    driver.send({ type: "play", fps: 10 });
    await driver.next("play_state", (m) => m.playing);
    driver.send({ type: "patch", ops: [{ op: "set_transform", id: "block-1", position: [0, 4, 0] }] });
    expect(await viewer.next("play_state", (m) => m.reason === "scene_changed")).toMatchObject({ playing: false });
    expect(server.playing).toBe(false);
  });

  it("closes connections that skip hello or speak another protocol version", async () => {
    const server = await start(preset(1), { lint: false, helloTimeoutMs: 300 });
    const rude = await BridgeTestClient.connect(server.url);
    clients.push(rude);
    rude.send({ type: "get_scene" });
    expect(await rude.next("error")).toMatchObject({ code: "not_hello" });
    expect(await rude.waitClose()).toBe(BRIDGE_CLOSE_CODES.notHello);

    const future = await BridgeTestClient.connect(server.url);
    clients.push(future);
    future.send({ ...hello("future"), version: 2 });
    expect(await future.next("error")).toMatchObject({ code: "version_mismatch" });
    expect(await future.waitClose()).toBe(BRIDGE_CLOSE_CODES.versionMismatch);

    const silent = await BridgeTestClient.connect(server.url);
    clients.push(silent);
    expect(await silent.waitClose()).toBe(BRIDGE_CLOSE_CODES.helloTimeout);
  });

  it("closes clients with 1001 on shutdown", async () => {
    const server = await start(preset(1), { lint: false });
    const c = await connect(server, "bye");
    await c.next("welcome");
    await server.close();
    servers.splice(servers.indexOf(server), 1);
    expect(await c.waitClose()).toBe(1001);
  });
});
