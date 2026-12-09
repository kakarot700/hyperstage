import { generateBigLevel } from "./big-level.js";
import type { SceneAST } from "./schema.js";

/** Seed and scale of Preset 8 (the stress benchmark uses the same generator at the same scale). */
export const SKY_ARCHIPELAGO_SEED = 8;
export const SKY_ARCHIPELAGO_SCALE = 10;

/** 8. Sky Archipelago: the v3.2 big-level showcase (400 m world, 10 x 10 districts). */
export function skyArchipelago(): SceneAST {
  return generateBigLevel({ seed: SKY_ARCHIPELAGO_SEED, scale: SKY_ARCHIPELAGO_SCALE, name: "Sky Archipelago", skyColor: "#8fbfe8" });
}
