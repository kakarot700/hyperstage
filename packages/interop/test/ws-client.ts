import { WebSocket } from "ws";
import type { ServerMessage } from "../src/bridge-protocol.js";

/** A real `ws` WebSocket client that queues every server frame and waits for matching ones. */
export class BridgeTestClient {
  readonly socket: WebSocket;
  readonly received: ServerMessage[] = [];
  private cursor = 0;
  private waiters: { match: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void }[] = [];
  closeCode: number | null = null;
  private readonly closed: Promise<number>;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.on("message", (data) => {
      const message = JSON.parse(String(data)) as ServerMessage;
      this.received.push(message);
      this.flush();
    });
    this.closed = new Promise((resolve) => {
      socket.on("close", (code) => {
        this.closeCode = code;
        resolve(code);
      });
    });
  }

  static connect(url: string): Promise<BridgeTestClient> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.once("open", () => resolve(new BridgeTestClient(socket)));
      socket.once("error", reject);
    });
  }

  private flush(): void {
    for (const w of [...this.waiters]) {
      const index = this.received.findIndex((m, i) => i >= this.cursor && w.match(m));
      const found = this.received[index];
      if (found !== undefined) {
        this.received.splice(index, 1);
        this.waiters.splice(this.waiters.indexOf(w), 1);
        w.resolve(found);
      }
    }
  }

  send(message: unknown): void {
    this.socket.send(typeof message === "string" ? message : JSON.stringify(message));
  }

  /** Next queued (or future) message of `type` that satisfies `where`; consumed once returned. */
  next<T extends ServerMessage["type"]>(type: T, where: (m: Extract<ServerMessage, { type: T }>) => boolean = () => true, timeoutMs = 20000): Promise<Extract<ServerMessage, { type: T }>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${type}; received ${JSON.stringify(this.received.map((m) => m.type))}`)), timeoutMs);
      const match = (m: ServerMessage): boolean => m.type === type && where(m as Extract<ServerMessage, { type: T }>);
      this.waiters.push({
        match,
        resolve: (m) => {
          clearTimeout(timer);
          resolve(m as Extract<ServerMessage, { type: T }>);
        },
      });
      this.flush();
    });
  }

  /** Messages of `type` currently queued (not consumed). */
  pending(type: ServerMessage["type"]): ServerMessage[] {
    return this.received.filter((m) => m.type === type);
  }

  waitClose(): Promise<number> {
    return this.closed;
  }

  close(): Promise<number> {
    this.socket.close();
    return this.closed;
  }
}
