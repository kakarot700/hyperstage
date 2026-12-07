/**
 * Zero-dependency SFX engine. Sounds are rendered once by the pure-JS renderer, cached as
 * AudioBuffers and played through the browser AudioContext. Without an AudioContext (Node,
 * old browsers) every call is a safe no-op that returns false.
 */
import { DEFAULT_SAMPLE_RATE, renderSoundSpec } from "./render.js";
import { SOUND_LIBRARY, SOUND_NAMES } from "./sounds.js";
import type { SoundName, SoundSpec } from "./sounds.js";

/** The subset of WebAudio the engine uses (structural, so no DOM typings are required). */
export interface AudioParamLike {
  value: number;
}
export interface AudioNodeLike {
  connect(destination: AudioNodeLike): unknown;
}
export interface GainNodeLike extends AudioNodeLike {
  gain: AudioParamLike;
}
export interface AudioBufferLike {
  getChannelData(channel: number): Float32Array;
}
export interface AudioBufferSourceLike extends AudioNodeLike {
  buffer: AudioBufferLike | null;
  start(when?: number): void;
}
export interface AudioContextLike {
  readonly state: string;
  readonly sampleRate: number;
  readonly currentTime: number;
  readonly destination: AudioNodeLike;
  resume(): Promise<void>;
  createBuffer(channels: number, length: number, sampleRate: number): AudioBufferLike;
  createBufferSource(): AudioBufferSourceLike;
  createGain(): GainNodeLike;
}

/** Minimal event target (window, document, a canvas element, or Node's EventTarget). */
export interface EventTargetLike {
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
}

export interface SfxEngineOptions {
  /** Context factory; defaults to `new AudioContext()` (or webkitAudioContext) when available. */
  createContext?: () => AudioContextLike | null;
  /** Master volume 0..1 (default 0.8). */
  volume?: number;
  muted?: boolean;
  /** Sound definitions (defaults to SOUND_LIBRARY). */
  sounds?: Partial<Record<SoundName, SoundSpec>>;
  /** Minimum seconds between two plays of the same sound (default 0.03) to avoid stacking. */
  minInterval?: number;
}

export interface SfxEngine {
  /** True once a user gesture (or `unlock()`) happened. */
  readonly unlocked: boolean;
  /** True when an AudioContext exists and is running. */
  readonly ready: boolean;
  readonly muted: boolean;
  readonly volume: number;
  /** Creates / resumes the AudioContext. Call from a user gesture. */
  unlock(): Promise<boolean>;
  /** Unlocks on the first pointerdown / keydown / touchstart on `target`; returns a detach function. */
  attachUnlock(target: EventTargetLike): () => void;
  /** Toggles mute when `key` (default "m"/"M") is pressed on `target`; returns a detach function. */
  bindMuteKey(target: EventTargetLike, key?: string): () => void;
  /** Plays a sound; returns true when it was scheduled. */
  play(name: SoundName): boolean;
  setMuted(muted: boolean): void;
  toggleMute(): boolean;
  setVolume(volume: number): void;
  /** Subscribes to mute changes; returns an unsubscribe function. */
  onMuteChange(listener: (muted: boolean) => void): () => void;
}

const UNLOCK_EVENTS = ["pointerdown", "keydown", "touchstart", "mousedown"] as const;

type ContextConstructor = new () => AudioContextLike;

function defaultContextFactory(): AudioContextLike | null {
  const scope = globalThis as { AudioContext?: ContextConstructor; webkitAudioContext?: ContextConstructor };
  const Ctor = scope.AudioContext ?? scope.webkitAudioContext;
  if (Ctor === undefined) return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

function eventKey(event: Event): string | null {
  const record = event as Event & { key?: unknown; repeat?: unknown; target?: unknown };
  if (record.repeat === true) return null;
  return typeof record.key === "string" ? record.key : null;
}

function isTypingTarget(event: Event): boolean {
  const target = (event as Event & { target?: unknown }).target as { tagName?: unknown; isContentEditable?: unknown } | null | undefined;
  if (target === null || target === undefined) return false;
  const tag = typeof target.tagName === "string" ? target.tagName.toUpperCase() : "";
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable === true;
}

export function createSfxEngine(options: SfxEngineOptions = {}): SfxEngine {
  const factory = options.createContext ?? defaultContextFactory;
  const sounds: Record<SoundName, SoundSpec> = { ...SOUND_LIBRARY, ...options.sounds };
  const minInterval = Math.max(0, options.minInterval ?? 0.03);
  let volume = Math.min(1, Math.max(0, options.volume ?? 0.8));
  let muted = options.muted ?? false;
  let unlocked = false;
  let context: AudioContextLike | null = null;
  let master: GainNodeLike | null = null;
  const buffers = new Map<SoundName, AudioBufferLike>();
  const lastPlayed = new Map<SoundName, number>();
  const muteListeners = new Set<(muted: boolean) => void>();

  function applyGain(): void {
    if (master !== null) master.gain.value = muted ? 0 : volume;
  }

  function ensureContext(): AudioContextLike | null {
    if (context !== null) return context;
    context = factory();
    if (context === null) return null;
    master = context.createGain();
    applyGain();
    master.connect(context.destination);
    return context;
  }

  function bufferFor(ctx: AudioContextLike, name: SoundName): AudioBufferLike {
    const cached = buffers.get(name);
    if (cached !== undefined) return cached;
    const rate = ctx.sampleRate > 0 ? ctx.sampleRate : DEFAULT_SAMPLE_RATE;
    const pcm = renderSoundSpec(sounds[name], rate);
    const buffer = ctx.createBuffer(1, Math.max(1, pcm.length), rate);
    buffer.getChannelData(0).set(pcm);
    buffers.set(name, buffer);
    return buffer;
  }

  async function unlock(): Promise<boolean> {
    unlocked = true;
    const ctx = ensureContext();
    if (ctx === null) return false;
    if (ctx.state !== "running") {
      try {
        await ctx.resume();
      } catch {
        return false;
      }
    }
    // Pre-render every sound so the first play has no hitch.
    for (const name of SOUND_NAMES) bufferFor(ctx, name);
    return ctx.state === "running";
  }

  function attachUnlock(target: EventTargetLike): () => void {
    const handler = (): void => {
      detach();
      void unlock();
    };
    const detach = (): void => {
      for (const type of UNLOCK_EVENTS) target.removeEventListener(type, handler);
    };
    for (const type of UNLOCK_EVENTS) target.addEventListener(type, handler);
    return detach;
  }

  function setMuted(next: boolean): void {
    if (next === muted) return;
    muted = next;
    applyGain();
    for (const listener of muteListeners) listener(muted);
  }

  function bindMuteKey(target: EventTargetLike, key = "m"): () => void {
    const wanted = key.toLowerCase();
    const handler = (event: Event): void => {
      const pressed = eventKey(event);
      if (pressed === null || pressed.toLowerCase() !== wanted || isTypingTarget(event)) return;
      setMuted(!muted);
    };
    target.addEventListener("keydown", handler);
    return () => target.removeEventListener("keydown", handler);
  }

  function play(name: SoundName): boolean {
    if (muted || !unlocked || context === null || master === null) return false;
    if (context.state !== "running") return false;
    const now = context.currentTime;
    const last = lastPlayed.get(name);
    if (last !== undefined && now - last < minInterval) return false;
    lastPlayed.set(name, now);
    const source = context.createBufferSource();
    source.buffer = bufferFor(context, name);
    source.connect(master);
    source.start(now);
    return true;
  }

  return {
    get unlocked() {
      return unlocked;
    },
    get ready() {
      return context !== null && context.state === "running";
    },
    get muted() {
      return muted;
    },
    get volume() {
      return volume;
    },
    unlock,
    attachUnlock,
    bindMuteKey,
    play,
    setMuted,
    toggleMute(): boolean {
      setMuted(!muted);
      return muted;
    },
    setVolume(next: number): void {
      volume = Math.min(1, Math.max(0, Number.isFinite(next) ? next : volume));
      applyGain();
    },
    onMuteChange(listener: (value: boolean) => void): () => void {
      muteListeners.add(listener);
      return () => {
        muteListeners.delete(listener);
      };
    },
  };
}
