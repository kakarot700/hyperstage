import { PRESETS } from "@hyperstage/core";
import type { ScenePreset } from "@hyperstage/core";

/** Preset title without the v1 "-> Auto-Fixed Castle" suffix. */
export const presetLabel = (title: string): string => title.replace(" -> Auto-Fixed Castle", "");

/** Short tab label: the first two words ("Chrono Citadel"). */
export const presetTabLabel = (title: string): string => presetLabel(title).split(" ").slice(0, 2).join(" ");

export interface PresetTab {
  index: number;
  label: string;
  testId: string;
  preset: ScenePreset;
}

/** The Studio's preset tab bar: one tab per `PRESETS` entry (1..8). */
export function presetTabs(presets: readonly ScenePreset[] = PRESETS): PresetTab[] {
  return presets.map((preset) => ({ index: preset.index, label: presetTabLabel(preset.title), testId: `preset-${preset.index}`, preset }));
}

/** Position in `PRESETS` loaded by a digit shortcut ("1".."9"), or null when there is no such preset. */
export function presetPositionForKey(key: string, count: number = PRESETS.length): number | null {
  if (!/^[1-9]$/.test(key)) return null;
  const position = Number(key) - 1;
  return position < count ? position : null;
}
