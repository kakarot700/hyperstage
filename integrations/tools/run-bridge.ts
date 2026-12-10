/**
 * Starts the real HyperStage live-link bridge (@hyperstage/interop BridgeServer) for plugin tests.
 *   pnpm exec tsx integrations/tools/run-bridge.ts <scene.hyperstage.json> [port] [playTicks]
 * Prints `READY ws://127.0.0.1:<port>` once listening; exits when stdin closes or on SIGTERM.
 */
import { readFileSync } from "node:fs";
import { BridgeServer } from "../../packages/interop/src/bridge-server.js";
import { parseScene } from "../../packages/core/src/index.js";

const [file, portArg, ticksArg] = process.argv.slice(2);
if (file === undefined) {
  console.error("usage: run-bridge.ts <scene.json> [port] [playTicks]");
  process.exit(2);
}
const scene = parseScene(JSON.parse(readFileSync(file, "utf8")));
const server = await BridgeServer.start({
  scene,
  port: portArg === undefined ? 0 : Number(portArg),
  playTicks: ticksArg === undefined ? 120 : Number(ticksArg),
  log: (m) => process.stderr.write(`[bridge] ${m}\n`),
});
process.stdout.write(`READY ${server.url}\n`);
const stop = async (): Promise<void> => {
  await server.close();
  process.exit(0);
};
process.on("SIGTERM", () => void stop());
process.on("SIGINT", () => void stop());
process.stdin.on("end", () => void stop());
process.stdin.resume();
