/**
 * HyperStage live-link bridge server: protocol v1 (docs/bridge-protocol.md) over WebSocket.
 *
 * One authoritative scene with a monotonically increasing revision. Clients (Blender, Godot, Unity,
 * Unreal, a browser) handshake with `hello`, receive a snapshot, send patches / whole scenes, and get
 * every change broadcast back together with the spatial-linter diagnostics for the new revision.
 * `play` runs the deterministic Rapier rollout and streams world transforms; `stop` ends it.
 * Node only (uses `ws`); import it from `@hyperstage/interop/bridge`.
 */
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import type { RawData, WebSocket } from "ws";
import { SceneValidationError, parseScene } from "@hyperstage/core";
import type { SceneAST } from "@hyperstage/core";
import { lintScene, simulateScene } from "@hyperstage/spatial-linter";
import {
  BRIDGE_CAPABILITIES,
  BRIDGE_DEFAULT_PORT,
  BRIDGE_PROTOCOL,
  BRIDGE_PROTOCOL_VERSION,
  ClientMessageSchema,
  PatchError,
  applyPatch,
} from "./bridge-protocol.js";
import type { BridgeDiagnostic, BridgeErrorCode, ClientMessage, ServerMessage, SnapshotFormat } from "./bridge-protocol.js";
import { exportGltf } from "./gltf-export.js";
import { GltfImportError, importGltf } from "./gltf-import.js";
import { INTEROP_VERSION, fromBase64, toBase64 } from "./util.js";

export * from "./bridge-protocol.js";

/** WebSocket close codes used by the bridge (4000-4999 is the application range). */
export const BRIDGE_CLOSE_CODES = {
  /** First message was not `hello`. */
  notHello: 4001,
  /** `hello.version` is not a supported protocol version. */
  versionMismatch: 4002,
  /** No `hello` within `helloTimeoutMs`. */
  helloTimeout: 4003,
  /** Server shutting down. */
  shutdown: 1001,
} as const;

export type SceneChangeOrigin = "patch" | "set_scene" | "server";

export interface BridgeServerOptions {
  /** Initial authoritative scene (validated with parseScene). */
  scene: SceneAST;
  /** TCP port; 0 picks a free one (default 7781). */
  port?: number;
  /** Interface to bind (default 127.0.0.1: the bridge is a local tool and has no authentication). */
  host?: string;
  /** Push lint results after every change and to new clients (default true). */
  lint?: boolean;
  /** Ticks simulated for `play` at 60 Hz (default 600 = 10 s, max 3600). */
  playTicks?: number;
  /** Close a connection that has not said hello after this many ms (default 10000). */
  helloTimeoutMs?: number;
  /** Largest accepted frame in bytes (default 64 MiB). */
  maxPayloadBytes?: number;
  /** Called after every accepted change with the new scene and revision. */
  onSceneChange?: (scene: SceneAST, revision: number, origin: SceneChangeOrigin, client: string) => void;
  /** Diagnostic log sink (default: silent). */
  log?: (message: string) => void;
}

interface ClientState {
  socket: WebSocket;
  id: string;
  name: string;
  kind: string | undefined;
  ready: boolean;
  snapshot: SnapshotFormat | "none";
  helloTimer: ReturnType<typeof setTimeout> | undefined;
}

interface LintSnapshot {
  revision: number;
  valid: boolean;
  elapsedMs: number;
  diagnostics: BridgeDiagnostic[];
}

interface PlaySession {
  timer: ReturnType<typeof setInterval>;
  revision: number;
}

function rawToText(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  return data.toString("utf8");
}

function zodIssues(error: { issues: readonly { path: readonly PropertyKey[]; message: string }[] }): string {
  return error.issues
    .slice(0, 6)
    .map((issue) => `${issue.path.map((p) => String(p)).join(".") || "<root>"}: ${issue.message}`)
    .join("; ");
}

export class BridgeServer {
  private readonly wss: WebSocketServer;
  private readonly clients = new Set<ClientState>();
  private readonly options: Required<Pick<BridgeServerOptions, "lint" | "playTicks" | "helloTimeoutMs">> & BridgeServerOptions;
  private current: SceneAST;
  private rev = 0;
  private lastLint: LintSnapshot | null = null;
  private lintSeq = 0;
  private lintRunning: Promise<void> = Promise.resolve();
  private play: PlaySession | null = null;
  private playSeq = 0;
  private closed = false;
  readonly sessionId = randomUUID();

  private constructor(wss: WebSocketServer, options: BridgeServerOptions) {
    this.wss = wss;
    this.options = { lint: true, playTicks: 600, helloTimeoutMs: 10000, ...options };
    this.current = parseScene(options.scene);
    wss.on("connection", (socket) => this.accept(socket));
  }

  /** Starts listening; resolves once the port is bound. */
  static start(options: BridgeServerOptions): Promise<BridgeServer> {
    const scene = parseScene(options.scene);
    return new Promise((resolve, reject) => {
      const wss = new WebSocketServer({
        port: options.port ?? BRIDGE_DEFAULT_PORT,
        host: options.host ?? "127.0.0.1",
        maxPayload: options.maxPayloadBytes ?? 64 * 1024 * 1024,
      });
      const onError = (error: Error): void => reject(error);
      wss.once("error", onError);
      wss.once("listening", () => {
        wss.off("error", onError);
        const server = new BridgeServer(wss, { ...options, scene });
        wss.on("error", (error) => server.log(`server error: ${error.message}`));
        if (server.options.lint) server.scheduleLint();
        resolve(server);
      });
    });
  }

  get port(): number {
    return (this.wss.address() as AddressInfo).port;
  }

  get host(): string {
    return (this.wss.address() as AddressInfo).address;
  }

  get url(): string {
    const host = this.host.includes(":") ? `[${this.host}]` : this.host;
    return `ws://${host}:${this.port}`;
  }

  get revision(): number {
    return this.rev;
  }

  get scene(): SceneAST {
    return this.current;
  }

  /** Handshaken clients. */
  get clientCount(): number {
    let n = 0;
    for (const c of this.clients) if (c.ready) n++;
    return n;
  }

  get playing(): boolean {
    return this.play !== null;
  }

  /** The lint result for the current revision, once it has finished. */
  get lint(): LintSnapshot | null {
    return this.lastLint !== null && this.lastLint.revision === this.rev ? this.lastLint : null;
  }

  /** Resolves when every lint scheduled so far has finished (and been pushed). */
  async idle(): Promise<void> {
    let pending: Promise<void>;
    do {
      pending = this.lintRunning;
      await pending;
    } while (pending !== this.lintRunning);
  }

  /** Replaces the scene from the host side (e.g. the file changed on disk) and notifies every client. */
  setScene(scene: SceneAST): number {
    this.current = parseScene(scene);
    this.rev++;
    this.afterChange("server", "server", undefined, undefined);
    return this.rev;
  }

  /** Stops playback, closes every connection (1001) and the listening socket. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.stopPlay("stopped", undefined);
    for (const c of this.clients) {
      if (c.helloTimer !== undefined) clearTimeout(c.helloTimer);
      c.socket.close(BRIDGE_CLOSE_CODES.shutdown, "server shutting down");
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        for (const c of this.clients) c.socket.terminate();
      }, 1000);
      this.wss.close(() => {
        clearTimeout(timer);
        resolve();
      });
    });
    await this.idle();
  }

  private log(message: string): void {
    this.options.log?.(message);
  }

  private accept(socket: WebSocket): void {
    const client: ClientState = { socket, id: randomUUID().slice(0, 8), name: "unknown", kind: undefined, ready: false, snapshot: "json", helloTimer: undefined };
    client.helloTimer = setTimeout(() => {
      if (!client.ready) {
        this.sendError(client, "not_hello", `no hello within ${this.options.helloTimeoutMs} ms`, undefined);
        socket.close(BRIDGE_CLOSE_CODES.helloTimeout, "hello timeout");
      }
    }, this.options.helloTimeoutMs);
    this.clients.add(client);
    socket.on("message", (data, isBinary) => {
      if (isBinary) {
        this.sendError(client, "bad_message", "binary frames are not part of protocol v1; send JSON text", undefined);
        return;
      }
      void this.receive(client, rawToText(data));
    });
    socket.on("close", () => {
      if (client.helloTimer !== undefined) clearTimeout(client.helloTimer);
      this.clients.delete(client);
      this.log(`client ${client.name} (${client.id}) disconnected`);
    });
    socket.on("error", (error) => this.log(`client ${client.id} socket error: ${error.message}`));
  }

  private send(client: ClientState, message: ServerMessage): void {
    if (client.socket.readyState === client.socket.OPEN) client.socket.send(JSON.stringify(message));
  }

  private broadcast(message: ServerMessage, except?: ClientState): void {
    const text = JSON.stringify(message);
    for (const c of this.clients) if (c.ready && c !== except && c.socket.readyState === c.socket.OPEN) c.socket.send(text);
  }

  private sendError(client: ClientState, code: BridgeErrorCode, message: string, requestId: string | undefined): void {
    const out: ServerMessage = { type: "error", code, message };
    if (requestId !== undefined) out.requestId = requestId;
    this.send(client, out);
  }

  private snapshot(format: SnapshotFormat, requestId: string | undefined): ServerMessage {
    const out: ServerMessage =
      format === "glb"
        ? { type: "scene", revision: this.rev, format, glbBase64: toBase64(exportGltf(this.current).glb) }
        : { type: "scene", revision: this.rev, format, scene: this.current };
    if (requestId !== undefined) out.requestId = requestId;
    return out;
  }

  private async receive(client: ClientState, text: string): Promise<void> {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      this.sendError(client, "bad_json", "frame is not valid JSON", undefined);
      return;
    }
    const parsed = ClientMessageSchema.safeParse(raw);
    const requestId =
      typeof raw === "object" && raw !== null && "requestId" in raw && typeof raw.requestId === "string" ? raw.requestId : undefined;
    if (!client.ready) {
      const isHello = typeof raw === "object" && raw !== null && "type" in raw && raw.type === "hello";
      if (!isHello) {
        this.sendError(client, "not_hello", "the first message must be hello", requestId);
        client.socket.close(BRIDGE_CLOSE_CODES.notHello, "expected hello");
        return;
      }
      if (typeof raw === "object" && raw !== null && "version" in raw && raw.version !== BRIDGE_PROTOCOL_VERSION) {
        this.sendError(client, "version_mismatch", `server speaks ${BRIDGE_PROTOCOL} v${BRIDGE_PROTOCOL_VERSION}, client sent v${String(raw.version)}`, requestId);
        client.socket.close(BRIDGE_CLOSE_CODES.versionMismatch, "version mismatch");
        return;
      }
    }
    if (!parsed.success) {
      this.sendError(client, "bad_message", zodIssues(parsed.error), requestId);
      if (!client.ready) client.socket.close(BRIDGE_CLOSE_CODES.notHello, "bad hello");
      return;
    }
    try {
      await this.handle(client, parsed.data);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log(`internal error handling ${parsed.data.type}: ${message}`);
      this.sendError(client, "internal", message, requestId);
    }
  }

  private async handle(client: ClientState, message: ClientMessage): Promise<void> {
    switch (message.type) {
      case "hello": {
        if (client.ready) {
          this.sendError(client, "bad_message", "hello was already received on this connection", undefined);
          return;
        }
        if (client.helloTimer !== undefined) clearTimeout(client.helloTimer);
        client.ready = true;
        client.name = message.client.name;
        client.kind = message.client.kind;
        client.snapshot = message.snapshot ?? "json";
        this.log(`client ${client.name}${client.kind === undefined ? "" : ` [${client.kind}]`} (${client.id}) connected`);
        this.send(client, {
          type: "welcome",
          protocol: BRIDGE_PROTOCOL,
          version: BRIDGE_PROTOCOL_VERSION,
          server: { name: "hyperstage", version: INTEROP_VERSION },
          sessionId: this.sessionId,
          revision: this.rev,
          capabilities: [...BRIDGE_CAPABILITIES],
        });
        if (client.snapshot !== "none") this.send(client, this.snapshot(client.snapshot, undefined));
        const lint = this.lint;
        if (lint !== null && this.options.lint) this.send(client, { type: "lint", ...lint });
        if (this.play !== null) this.send(client, { type: "play_state", revision: this.rev, playing: true, reason: "started" });
        return;
      }
      case "get_scene":
        this.send(client, this.snapshot(message.format ?? (client.snapshot === "glb" ? "glb" : "json"), message.requestId));
        return;
      case "patch": {
        if (message.baseRevision !== undefined && message.baseRevision !== this.rev) {
          this.sendError(client, "stale_revision", `baseRevision ${message.baseRevision} is not the current revision ${this.rev}; fetch the scene (get_scene) and retry`, message.requestId);
          return;
        }
        let result: ReturnType<typeof applyPatch>;
        try {
          result = applyPatch(this.current, message.ops);
        } catch (error) {
          if (error instanceof PatchError || error instanceof SceneValidationError) {
            this.sendError(client, "invalid_patch", error.message, message.requestId);
            return;
          }
          throw error;
        }
        this.current = result.scene;
        this.rev++;
        const patched: ServerMessage = { type: "patched", revision: this.rev, origin: client.name, ops: message.ops, removed: result.removed };
        this.broadcast(patched, client);
        this.send(client, message.requestId === undefined ? patched : { ...patched, requestId: message.requestId });
        this.afterChange("patch", client.name, undefined, undefined);
        return;
      }
      case "set_scene": {
        if (message.baseRevision !== undefined && message.baseRevision !== this.rev) {
          this.sendError(client, "stale_revision", `baseRevision ${message.baseRevision} is not the current revision ${this.rev}`, message.requestId);
          return;
        }
        const hasScene = message.scene !== undefined;
        const hasGlb = message.glbBase64 !== undefined;
        if (hasScene === hasGlb) {
          this.sendError(client, "bad_message", "set_scene needs exactly one of scene or glbBase64", message.requestId);
          return;
        }
        let next: SceneAST;
        try {
          next = hasGlb ? importGltf(fromBase64(message.glbBase64 ?? ""), { sourceName: `${client.name}.glb` }).scene : parseScene(message.scene);
        } catch (error) {
          if (error instanceof SceneValidationError || error instanceof GltfImportError || error instanceof SyntaxError || (error instanceof Error && /base64/.test(error.message))) {
            this.sendError(client, "invalid_scene", error.message, message.requestId);
            return;
          }
          throw error;
        }
        this.current = next;
        this.rev++;
        this.afterChange("set_scene", client.name, client, message.requestId);
        return;
      }
      case "lint": {
        const lint = await this.runLint(this.rev);
        const out: ServerMessage = { type: "lint", ...lint };
        this.send(client, message.requestId === undefined ? out : { ...out, requestId: message.requestId });
        return;
      }
      case "play":
        await this.startPlay(client, message.fps ?? 30, message.requestId);
        return;
      case "stop":
        if (this.play === null) {
          const out: ServerMessage = { type: "play_state", revision: this.rev, playing: false, reason: "stopped", frames: 0 };
          this.send(client, message.requestId === undefined ? out : { ...out, requestId: message.requestId });
          return;
        }
        this.stopPlay("stopped", message.requestId === undefined ? undefined : { client, requestId: message.requestId });
        return;
      case "ping": {
        const out: ServerMessage = { type: "pong", serverTime: Date.now() };
        if (message.requestId !== undefined) out.requestId = message.requestId;
        if (message.t !== undefined) out.t = message.t;
        this.send(client, out);
        return;
      }
    }
  }

  /** Shared tail of every accepted change: stop playback, announce whole-scene replacements, re-lint, notify the host. */
  private afterChange(origin: SceneChangeOrigin, by: string, requester: ClientState | undefined, requestId: string | undefined): void {
    if (this.play !== null) this.stopPlay("scene_changed", undefined);
    if (origin !== "patch") {
      for (const c of this.clients) {
        if (!c.ready) continue;
        const replaced: ServerMessage = { type: "scene_replaced", revision: this.rev, origin: by };
        this.send(c, c === requester && requestId !== undefined ? { ...replaced, requestId } : replaced);
        if (c.snapshot !== "none") this.send(c, this.snapshot(c.snapshot, undefined));
      }
    }
    this.options.onSceneChange?.(this.current, this.rev, origin, by);
    if (this.options.lint) this.scheduleLint();
  }

  private toDiagnostics(report: Awaited<ReturnType<typeof lintScene>>): BridgeDiagnostic[] {
    return report.diagnostics.map((d) => {
      const out: BridgeDiagnostic = { code: d.code, severity: d.severity, nodeId: d.nodeId, message: d.message };
      if (d.relatedNodeId !== undefined) out.relatedNodeId = d.relatedNodeId;
      return out;
    });
  }

  private async runLint(revision: number): Promise<LintSnapshot> {
    if (this.lastLint !== null && this.lastLint.revision === revision) return this.lastLint;
    const scene = this.current;
    const report = await lintScene(scene);
    const snap: LintSnapshot = { revision, valid: report.valid, elapsedMs: report.elapsedMs, diagnostics: this.toDiagnostics(report) };
    if (revision === this.rev) this.lastLint = snap;
    return snap;
  }

  /** Lints the newest revision after the running lint (if any) and pushes the result to every client. */
  private scheduleLint(): void {
    const seq = ++this.lintSeq;
    this.lintRunning = this.lintRunning.then(async () => {
      if (seq !== this.lintSeq || this.closed) return;
      const revision = this.rev;
      try {
        const lint = await this.runLint(revision);
        if (revision === this.rev && !this.closed) this.broadcast({ type: "lint", ...lint });
      } catch (error) {
        this.log(`lint failed at revision ${revision}: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  }

  private async startPlay(client: ClientState, fps: number, requestId: string | undefined): Promise<void> {
    if (this.play !== null) this.stopPlay("stopped", undefined);
    const seq = ++this.playSeq;
    const revision = this.rev;
    const sim = await simulateScene(this.current, Math.min(3600, Math.max(1, this.options.playTicks)));
    if (seq !== this.playSeq || revision !== this.rev || this.closed) return;
    const stride = Math.max(1, Math.round(60 / fps));
    const frames = sim.frames.filter((_, i) => i % stride === 0 || i === sim.frames.length - 1);
    const started: ServerMessage = { type: "play_state", revision, playing: true, reason: "started", frames: frames.length };
    this.broadcast(started, client);
    this.send(client, requestId === undefined ? started : { ...started, requestId });
    let i = 0;
    const tick = (): void => {
      const frame = frames[i++];
      if (frame === undefined) {
        this.stopPlay("ended", undefined);
        return;
      }
      this.broadcast({ type: "frame", revision, tick: frame.tick, time: frame.timeSec, transforms: frame.transforms });
    };
    this.play = { timer: setInterval(tick, 1000 / fps), revision };
    tick();
  }

  private stopPlay(reason: "stopped" | "ended" | "scene_changed", reply: { client: ClientState; requestId: string } | undefined): void {
    this.playSeq++;
    if (this.play === null) return;
    clearInterval(this.play.timer);
    this.play = null;
    const out: ServerMessage = { type: "play_state", revision: this.rev, playing: false, reason };
    if (reply === undefined) {
      this.broadcast(out);
      return;
    }
    this.broadcast(out, reply.client);
    this.send(reply.client, { ...out, requestId: reply.requestId });
  }
}

/** Convenience wrapper around BridgeServer.start. */
export function startBridgeServer(options: BridgeServerOptions): Promise<BridgeServer> {
  return BridgeServer.start(options);
}
