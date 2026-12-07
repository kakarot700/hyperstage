/** Pure-JS offline renderer: turns a SoundSpec into PCM samples (deterministic, no WebAudio needed). */
import { MAX_SOUND_SECONDS, SOUND_LIBRARY } from "./sounds.js";
import type { FilterSpec, SoundLayer, SoundName, SoundSpec } from "./sounds.js";

export const DEFAULT_SAMPLE_RATE = 44100;
/** Peak ceiling of a rendered sound (leaves headroom when several overlap). */
export const PEAK_CEILING = 0.9;

/** Total length of a sound in seconds (clamped to MAX_SOUND_SECONDS). */
export function soundDuration(spec: SoundSpec): number {
  let end = 0;
  for (const layer of spec.layers) end = Math.max(end, (layer.start ?? 0) + layer.duration);
  return Math.min(MAX_SOUND_SECONDS, Math.max(0, end));
}

interface Biquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/** RBJ audio-EQ-cookbook biquad coefficients. */
function biquad(filter: FilterSpec, sampleRate: number): Biquad {
  const f = Math.min(sampleRate * 0.45, Math.max(10, filter.frequency));
  const q = Math.max(0.05, filter.q ?? Math.SQRT1_2);
  const w = (2 * Math.PI * f) / sampleRate;
  const cos = Math.cos(w);
  const alpha = Math.sin(w) / (2 * q);
  let b0: number;
  let b1: number;
  let b2: number;
  switch (filter.type) {
    case "lowpass":
      b0 = (1 - cos) / 2;
      b1 = 1 - cos;
      b2 = (1 - cos) / 2;
      break;
    case "highpass":
      b0 = (1 + cos) / 2;
      b1 = -(1 + cos);
      b2 = (1 + cos) / 2;
      break;
    case "bandpass":
      b0 = alpha;
      b1 = 0;
      b2 = -alpha;
      break;
  }
  const a0 = 1 + alpha;
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: (-2 * cos) / a0, a2: (1 - alpha) / a0 };
}

function oscillator(wave: SoundLayer["wave"], phase: number): number {
  const p = phase - Math.floor(phase);
  switch (wave) {
    case "sine":
      return Math.sin(2 * Math.PI * p);
    case "square":
      return p < 0.5 ? 1 : -1;
    case "triangle":
      return 1 - 4 * Math.abs(p - 0.5);
    case "sawtooth":
      return 2 * p - 1;
    case "noise":
      return 0;
  }
}

function renderLayer(layer: SoundLayer, out: Float32Array, sampleRate: number, seed: number): void {
  const start = Math.max(0, Math.round((layer.start ?? 0) * sampleRate));
  const length = Math.max(0, Math.min(out.length - start, Math.round(layer.duration * sampleRate)));
  if (length <= 0) return;
  const attack = Math.max(1, Math.round(Math.max(0, layer.attack) * sampleRate));
  const curve = Math.max(1, layer.decayCurve ?? 1.5);
  const f0 = Math.max(1, layer.freqStart);
  const f1 = Math.max(1, layer.freqEnd ?? layer.freqStart);
  const glide = layer.glide ?? "exp";
  const coeffs = layer.filter === undefined ? null : biquad(layer.filter, sampleRate);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  let phase = 0;
  let noise = seed >>> 0 || 1;
  for (let i = 0; i < length; i++) {
    const t = i / length;
    let sample: number;
    if (layer.wave === "noise") {
      noise ^= noise << 13;
      noise ^= noise >>> 17;
      noise ^= noise << 5;
      sample = ((noise >>> 0) / 4294967295) * 2 - 1;
    } else {
      const freq = glide === "linear" ? f0 + (f1 - f0) * t : f0 * Math.pow(f1 / f0, t);
      sample = oscillator(layer.wave, phase);
      phase += freq / sampleRate;
    }
    if (coeffs !== null) {
      const y = coeffs.b0 * sample + coeffs.b1 * x1 + coeffs.b2 * x2 - coeffs.a1 * y1 - coeffs.a2 * y2;
      x2 = x1;
      x1 = sample;
      y2 = y1;
      y1 = y;
      sample = y;
    }
    const env = i < attack ? i / attack : Math.pow(1 - (i - attack) / Math.max(1, length - attack), curve);
    const index = start + i;
    out[index] = (out[index] ?? 0) + sample * env * layer.gain;
  }
}

/**
 * Renders a sound to mono PCM in [-PEAK_CEILING, PEAK_CEILING]. Output length is
 * ceil(duration * sampleRate) and never exceeds MAX_SOUND_SECONDS * sampleRate.
 */
export function renderSoundSpec(spec: SoundSpec, sampleRate: number = DEFAULT_SAMPLE_RATE): Float32Array {
  const rate = Math.min(192000, Math.max(8000, Math.round(sampleRate)));
  const out = new Float32Array(Math.ceil(soundDuration(spec) * rate));
  spec.layers.forEach((layer, index) => renderLayer(layer, out, rate, 0x9e3779b9 + index * 7919));
  let peak = 0;
  for (let i = 0; i < out.length; i++) {
    const s = (out[i] ?? 0) * spec.gain;
    out[i] = s;
    peak = Math.max(peak, Math.abs(s));
  }
  if (peak > PEAK_CEILING) {
    const k = PEAK_CEILING / peak;
    for (let i = 0; i < out.length; i++) out[i] = (out[i] ?? 0) * k;
  }
  return out;
}

/** Renders one of the nine library sounds. */
export function renderSound(name: SoundName, sampleRate: number = DEFAULT_SAMPLE_RATE): Float32Array {
  return renderSoundSpec(SOUND_LIBRARY[name], sampleRate);
}

export interface SignalStats {
  peak: number;
  rms: number;
  samples: number;
  seconds: number;
}

export function signalStats(samples: Float32Array, sampleRate: number = DEFAULT_SAMPLE_RATE): SignalStats {
  let peak = 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i] ?? 0;
    peak = Math.max(peak, Math.abs(s));
    sum += s * s;
  }
  return { peak, rms: samples.length === 0 ? 0 : Math.sqrt(sum / samples.length), samples: samples.length, seconds: samples.length / sampleRate };
}
