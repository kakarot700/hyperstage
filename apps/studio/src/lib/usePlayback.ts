import { useEffect, useRef } from "react";
import { stepPlayback } from "./timeline";

/**
 * Drives the 60 Hz rollout playhead with requestAnimationFrame: `direction` 1 plays forward, -1 in
 * reverse. At either end playback stops, or wraps around when `loop` is on.
 */
export function usePlayback(options: {
  playing: boolean;
  direction: 1 | -1;
  speed: number;
  loop: boolean;
  frameCount: number;
  frame: number;
  onFrame: (frame: number) => void;
  onPlayingChange: (playing: boolean) => void;
}): void {
  const { playing, direction, speed, loop, frameCount, frame, onFrame, onPlayingChange } = options;
  const frameRef = useRef(frame);
  frameRef.current = frame;

  useEffect(() => {
    if (!playing || frameCount === 0) return;
    let raf = 0;
    let last = performance.now();
    let acc = 0;
    const tick = (now: number) => {
      const step = stepPlayback(acc, (now - last) / 1000, speed);
      acc = step.accumulator;
      last = now;
      if (step.steps > 0) {
        const next = frameRef.current + step.steps * direction;
        if (next >= frameCount || next < 0) {
          if (loop) {
            const wrapped = ((next % frameCount) + frameCount) % frameCount;
            frameRef.current = wrapped;
            onFrame(wrapped);
          } else {
            onFrame(next < 0 ? 0 : frameCount - 1);
            onPlayingChange(false);
            return;
          }
        } else {
          frameRef.current = next;
          onFrame(next);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, direction, frameCount, speed, loop, onFrame, onPlayingChange]);
}
