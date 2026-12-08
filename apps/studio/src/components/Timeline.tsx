import { useMemo, useRef } from "react";
import type { FrameSnapshot, TriggerEvent } from "@hyperstage/spatial-linter";
import { awakeSeries, sparkline } from "../lib/scopes";
import { PLAYBACK_SPEEDS, formatTimecode, rulerMarks, timelineTicks } from "../lib/timeline";
import type { CollisionEvent, PlaybackSpeed } from "../lib/timeline";

export interface TimelineProps {
  frames: FrameSnapshot[];
  frame: number;
  /** Impact markers detected in the rollout. */
  events: CollisionEvent[];
  /** Trigger firings of the rollout (scenes with triggers). */
  triggers: TriggerEvent[];
  speed: PlaybackSpeed;
  onSpeed: (speed: PlaybackSpeed) => void;
  onFrame: (frame: number) => void;
  onPlayingChange: (playing: boolean) => void;
}

/** Bar heights of the little waveform drawn in each SFX clip. */
const WAVE = [3, 7, 5, 9, 4, 6, 2];
const MARKER_COLORS = ["#e64b3c", "#e8a33d", "#4ea5e8", "#5fc06a", "#c26ad6"];

/**
 * Resolve-style timeline: timecode ruler with a red playhead and handle, V1 "Physics rollout" clip
 * (with the awake-bodies curve as its thumbnail strip), A1 "SFX" event clips (impacts and trigger
 * firings, the events the game runtime voices) and a markers track (collision markers).
 */
export function Timeline({ frames, frame, events, triggers, speed, onSpeed, onFrame, onPlayingChange }: TimelineProps) {
  const frameCount = frames.length;
  const max = Math.max(0, frameCount - 1);
  const current = Math.min(frame, max);
  const at = (f: number) => (max === 0 ? 0 : (f / max) * 100);
  /** SFX clip width in %, and its left edge clamped so a late clip stays inside the lane. */
  const sfxWidth = Math.max(0.6, (5 / Math.max(1, frameCount)) * 100);
  const sfxLeft = (f: number) => Math.min(at(f), 100 - sfxWidth);
  const ticks = useMemo(() => timelineTicks(frameCount), [frameCount]);
  const marks = useMemo(() => rulerMarks(frameCount), [frameCount]);
  const awake = useMemo(() => awakeSeries(frames), [frames]);
  const curve = useMemo(() => sparkline(awake, 1000, 26), [awake]);
  const lanesRef = useRef<HTMLDivElement | null>(null);

  const seekFromPointer = (clientX: number) => {
    const box = lanesRef.current?.getBoundingClientRect();
    if (box === undefined || box.width === 0 || frameCount === 0) return;
    const f = Math.round(Math.min(1, Math.max(0, (clientX - box.left) / box.width)) * max);
    onPlayingChange(false);
    onFrame(f);
  };

  return (
    <footer className="hs-timeline" aria-label="Physics timeline" data-testid="timeline">
      <div className="hs-tl-toolbar">
        <span className="hs-tl-tc">{formatTimecode(current)}</span>
        <span className="hs-tl-name">Timeline 1 · Physics rollout · 60 fps</span>
        <span className="hs-spacer" />
        <span className="hs-tl-meta">{frameCount} frames</span>
        <div className="hs-speed" role="group" aria-label="Playback speed">
          {PLAYBACK_SPEEDS.map((s) => (
            <button key={s} type="button" aria-pressed={s === speed} onClick={() => onSpeed(s)} data-testid={`speed-${s}`}>
              {s}x
            </button>
          ))}
        </div>
      </div>
      <div className="hs-tl-body">
        <div className="hs-tl-heads">
          <div className="hs-tl-head hs-tl-head-ruler" />
          <div className="hs-tl-head" data-track="video">
            <b>V1</b>
            <span>Physics rollout</span>
          </div>
          <div className="hs-tl-head" data-track="audio">
            <b>A1</b>
            <span>SFX</span>
          </div>
          <div className="hs-tl-head" data-track="markers">
            <b>M</b>
            <span>Markers</span>
          </div>
        </div>
        <div className="hs-tl-lanes" ref={lanesRef}>
          <div className="hs-tl-ruler">
            {ticks.map((t) => (
              <span key={t.frame} className="hs-tl-tick" data-major={t.major} style={{ left: `${t.at * 100}%` }} />
            ))}
            {marks.map((m) => (
              <span key={m.frame} className="hs-tl-mark" style={{ left: `${m.at * 100}%` }}>
                {m.label}
              </span>
            ))}
            <input
              className="hs-scrubber"
              type="range"
              min={0}
              max={max}
              step={1}
              value={current}
              onChange={(event) => {
                onPlayingChange(false);
                onFrame(Number(event.target.value));
              }}
              aria-label="Timeline scrubber"
              data-testid="scrubber"
            />
          </div>
          <div className="hs-tl-lane" data-track="video" onPointerDown={(e) => seekFromPointer(e.clientX)}>
            {frameCount > 0 && (
              <div className="hs-tl-clip" data-kind="video">
                <span className="hs-tl-clip-name">Physics rollout</span>
                <svg className="hs-tl-clip-curve" viewBox="0 0 1000 26" preserveAspectRatio="none" aria-hidden="true">
                  <polyline points={curve} />
                </svg>
              </div>
            )}
          </div>
          <div className="hs-tl-lane" data-track="audio" onPointerDown={(e) => seekFromPointer(e.clientX)}>
            {max > 0 &&
              events.map((e) => (
                <span
                  key={`c${e.frame}`}
                  className="hs-tl-sfx"
                  style={{ left: `${sfxLeft(e.frame)}%`, width: `${sfxWidth}%` }}
                  title={`impact · tick ${e.frame + 1} · Δv ${e.impulse.toFixed(2)} m/s`}
                  data-testid="sfx-event"
                >
                  <svg viewBox="0 0 12 20" preserveAspectRatio="none" aria-hidden="true">
                    {WAVE.map((h, i) => {
                      const amp = h * Math.min(1, 0.35 + e.impulse / 8);
                      return <rect key={i} x={i * 1.7} y={10 - amp} width="1" height={2 * amp} />;
                    })}
                  </svg>
                </span>
              ))}
            {max > 0 &&
              triggers.map((t, i) => (
                <span key={`t${i}`} className="hs-tl-sfx" data-kind="trigger" style={{ left: `${sfxLeft(Math.min(max, t.tick))}%`, width: `${sfxWidth}%` }} title={`trigger ${t.triggerId} → ${t.action} ${t.targetId}`} data-testid="sfx-event" />
              ))}
          </div>
          <div className="hs-tl-lane" data-track="markers">
            {max > 0 &&
              events.map((e, i) => (
                <button
                  key={e.frame}
                  type="button"
                  className="hs-track-event"
                  style={{ left: `${at(e.frame)}%`, color: MARKER_COLORS[i % MARKER_COLORS.length] }}
                  title={`${formatTimecode(e.frame)} · impact Δv ${e.impulse.toFixed(2)} m/s · ${e.ids.join(", ")}`}
                  aria-label={`Collision at tick ${e.frame + 1}`}
                  onClick={() => {
                    onPlayingChange(false);
                    onFrame(e.frame);
                  }}
                  data-testid="collision-dot"
                />
              ))}
          </div>
          {frameCount > 0 && (
            <div className="hs-playhead" style={{ left: `${at(current)}%` }} data-testid="playhead" aria-hidden="true">
              <span className="hs-playhead-handle" />
            </div>
          )}
        </div>
      </div>
    </footer>
  );
}
