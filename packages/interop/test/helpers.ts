import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const KHRONOS_MODELS = ["Box", "BoxAnimated", "CesiumMilkTruck", "LightsPunctualLamp"] as const;
export type KhronosModel = (typeof KHRONOS_MODELS)[number];

/** Bytes of a CC-BY Khronos sample model from test/fixtures/khronos (see ATTRIBUTION.md there). */
export function khronos(model: KhronosModel): Uint8Array {
  return new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/khronos/${model}.glb`, import.meta.url))));
}

/** JSON round trip, the way a scene travels through a file or a socket. */
export function plain<T>(value: T): unknown {
  return JSON.parse(JSON.stringify(value));
}
