import { beforeAll, describe, expect, it } from "vitest";
import { PRESETS, generateBigLevel } from "@hyperstage/core";
import { getRapier, lintScene } from "@hyperstage/spatial-linter";

beforeAll(async () => {
  await getRapier();
});

describe("v3.2 big levels lint VALID", () => {
  it.each([1, 3, 10])("generateBigLevel scale %i (seed 1) is VALID", async (scale) => {
    const report = await lintScene(generateBigLevel({ seed: 1, scale }));
    expect(report.diagnostics).toEqual([]);
    expect(report.valid).toBe(true);
    expect(report.gameplay?.keysAvailable).toBeGreaterThanOrEqual(report.gameplay?.keysRequired ?? 0);
  }, 120000);

  it("other seeds at small scales are VALID too (hero camera framing, gates, keys)", async () => {
    for (const [seed, scale] of [
      [2, 3],
      [3, 3],
      [8, 1],
      [5, 2],
    ] as const) {
      const report = await lintScene(generateBigLevel({ seed, scale }));
      expect(report.diagnostics, `seed ${seed} scale ${scale}`).toEqual([]);
    }
  }, 120000);

  it("preset 8 (Sky Archipelago, seed 8) is VALID with every gate opened and every key reachable", async () => {
    const preset = PRESETS[7];
    expect(preset?.id).toBe("sky-archipelago");
    const report = await lintScene(preset?.scene);
    expect(report.diagnostics).toEqual([]);
    expect(report.valid).toBe(true);
    expect(report.gameplay?.unreachableKeys).toEqual([]);
    expect(report.gameplay?.openedDoors.length).toBe(12);
    expect(report.navPath.length).toBeGreaterThan(2);
  }, 120000);
});
