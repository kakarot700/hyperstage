import { useEffect, useRef } from "react";
import type { ResolvedScene } from "@hyperstage/core";
import { createGameView } from "@hyperstage/mcp-server/game-view";
import type { GameViewHandle } from "@hyperstage/mcp-server/game-view";
import { gameCameraModeOf } from "../lib/playMode";

export interface GameViewportProps {
  /** The compiled scene (prefab instances already expanded); it must have a `player`. */
  resolved: ResolvedScene;
  /** Renderer pixel ratio: 1 for the proxy-resolution preview, undefined for full resolution. */
  pixelRatio?: number;
  onExit: () => void;
}

/**
 * Play Mode for game scenes: mounts the shared `createGameView` (third-person by default, HUD,
 * combat, procedural SFX, R respawn, M mute, C camera) over the viewport and disposes it on exit.
 */
export function GameViewport({ resolved, pixelRatio, onExit }: GameViewportProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const exitRef = useRef(onExit);
  exitRef.current = onExit;

  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return;
    const view: GameViewHandle = createGameView({
      container: host,
      scene: resolved,
      cameraMode: gameCameraModeOf(resolved.sourceScene),
      title: resolved.sourceScene.name,
      ...(pixelRatio === undefined ? {} : { pixelRatio }),
    });
    view.canvas.dataset.testid = "game-canvas";
    view.canvas.tabIndex = 0;
    view.canvas.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      // Escape releases pointer lock first; a second Escape (no lock held) leaves Play Mode.
      if (event.key === "Escape" && document.pointerLockElement === null) exitRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (document.pointerLockElement !== null) document.exitPointerLock();
      view.dispose();
    };
  }, [resolved, pixelRatio]);

  return <div ref={hostRef} className="hs-game-host" data-testid="game-view" />;
}
