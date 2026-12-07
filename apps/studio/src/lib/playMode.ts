import type { SceneAST } from "@hyperstage/core";
import type { GameCameraMode } from "@hyperstage/mcp-server/game-view";

/** Which Play Mode a scene gets: the full game view, the v2 WASD walk-through, or none. */
export type PlayKind = "game" | "walk" | "none";

/** The Studio's default game camera when a scene does not pick one. */
export const DEFAULT_GAME_CAMERA: GameCameraMode = "third-person";

/**
 * A scene with a `player` plays in the game view (HUD, combat, audio); a scene with only a spawn
 * node keeps the v2 walk-through; anything else has no Play Mode.
 */
export function playModeOf(scene: SceneAST | null): PlayKind {
  if (scene === null) return "none";
  if (scene.player !== undefined) return "game";
  return scene.nodes.some((n) => n.kind === "spawn") ? "walk" : "none";
}

/** Camera the game view opens with: the player's authored mode, third-person otherwise. */
export function gameCameraModeOf(scene: SceneAST): GameCameraMode {
  return scene.player?.cameraMode ?? DEFAULT_GAME_CAMERA;
}

/** Label of the Play Mode toggle for a play kind. */
export function playButtonLabel(kind: PlayKind, active: boolean): string {
  if (active) return "■ EXIT PLAY";
  return kind === "game" ? "▶ PLAY GAME" : "▶ PLAY · WASD + SPACE";
}

/** Hint shown under the viewport while playing. */
export function playHint(kind: PlayKind): string {
  return kind === "game"
    ? "WASD move · Space jump · Click/E fire · R respawn · C camera · M mute"
    : "WASD move · SPACE jump · drag to orbit";
}
