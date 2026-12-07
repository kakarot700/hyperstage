/** Sound effects described as pure data: layered oscillators / noise with envelopes and filters. */

export const SOUND_NAMES = ["jump", "land", "shoot", "hit", "enemyDefeat", "pickup", "doorUnlock", "victory", "gameOver"] as const;
export type SoundName = (typeof SOUND_NAMES)[number];

export type Waveform = "sine" | "square" | "triangle" | "sawtooth" | "noise";
export type FilterType = "lowpass" | "highpass" | "bandpass";

export interface FilterSpec {
  type: FilterType;
  /** Cutoff / centre frequency in Hz. */
  frequency: number;
  /** Resonance (Q), default 0.707. */
  q?: number;
}

export interface SoundLayer {
  wave: Waveform;
  /** Start frequency in Hz (ignored by noise). */
  freqStart: number;
  /** End frequency in Hz (defaults to freqStart). */
  freqEnd?: number;
  /** Frequency glide curve (default "exp"). */
  glide?: "linear" | "exp";
  /** Layer start offset inside the sound, seconds. */
  start?: number;
  /** Layer length, seconds. */
  duration: number;
  /** Linear attack time, seconds. */
  attack: number;
  /** Release curve exponent (>= 1; larger = snappier decay). */
  decayCurve?: number;
  /** Layer gain (0..1). */
  gain: number;
  filter?: FilterSpec;
}

export interface SoundSpec {
  /** Master gain applied to the mix (0..1). */
  gain: number;
  layers: SoundLayer[];
}

/** Hard ceiling on any sound's length; the renderer never allocates more than this. */
export const MAX_SOUND_SECONDS = 2;

/** The nine HyperStage game sounds: short, soft-edged and non-fatiguing. */
export const SOUND_LIBRARY: Record<SoundName, SoundSpec> = {
  jump: {
    gain: 0.55,
    layers: [
      { wave: "triangle", freqStart: 240, freqEnd: 560, duration: 0.16, attack: 0.005, decayCurve: 1.6, gain: 0.8 },
      { wave: "sine", freqStart: 480, freqEnd: 1100, duration: 0.12, attack: 0.004, decayCurve: 2, gain: 0.25 },
    ],
  },
  land: {
    gain: 0.6,
    layers: [
      { wave: "sine", freqStart: 120, freqEnd: 50, duration: 0.14, attack: 0.002, decayCurve: 2.2, gain: 0.9 },
      { wave: "noise", freqStart: 0, duration: 0.09, attack: 0.001, decayCurve: 3, gain: 0.35, filter: { type: "lowpass", frequency: 700 } },
    ],
  },
  shoot: {
    gain: 0.45,
    layers: [
      { wave: "square", freqStart: 1100, freqEnd: 180, duration: 0.13, attack: 0.002, decayCurve: 1.8, gain: 0.5, filter: { type: "lowpass", frequency: 3200 } },
      { wave: "noise", freqStart: 0, duration: 0.06, attack: 0.001, decayCurve: 3, gain: 0.3, filter: { type: "highpass", frequency: 2000 } },
    ],
  },
  hit: {
    gain: 0.55,
    layers: [
      { wave: "sawtooth", freqStart: 320, freqEnd: 90, duration: 0.2, attack: 0.002, decayCurve: 2, gain: 0.55, filter: { type: "lowpass", frequency: 1800 } },
      { wave: "noise", freqStart: 0, duration: 0.12, attack: 0.001, decayCurve: 2.5, gain: 0.4, filter: { type: "bandpass", frequency: 900, q: 1.2 } },
    ],
  },
  enemyDefeat: {
    gain: 0.55,
    layers: [
      { wave: "square", freqStart: 420, freqEnd: 55, duration: 0.5, attack: 0.004, decayCurve: 1.5, gain: 0.4, filter: { type: "lowpass", frequency: 1500 } },
      { wave: "noise", freqStart: 0, duration: 0.45, attack: 0.003, decayCurve: 2, gain: 0.45, filter: { type: "lowpass", frequency: 1100 } },
      { wave: "sine", freqStart: 880, freqEnd: 1320, start: 0.08, duration: 0.18, attack: 0.005, decayCurve: 2, gain: 0.2 },
    ],
  },
  pickup: {
    gain: 0.5,
    layers: [
      { wave: "sine", freqStart: 880, duration: 0.1, attack: 0.003, decayCurve: 1.5, gain: 0.7 },
      { wave: "sine", freqStart: 1320, start: 0.07, duration: 0.18, attack: 0.003, decayCurve: 1.5, gain: 0.7 },
      { wave: "triangle", freqStart: 2640, start: 0.07, duration: 0.12, attack: 0.002, decayCurve: 2.5, gain: 0.15 },
    ],
  },
  doorUnlock: {
    gain: 0.5,
    layers: [
      { wave: "sawtooth", freqStart: 55, freqEnd: 48, duration: 0.9, attack: 0.05, decayCurve: 1.3, gain: 0.35, filter: { type: "lowpass", frequency: 260 } },
      { wave: "triangle", freqStart: 392, duration: 0.7, attack: 0.01, decayCurve: 1.4, gain: 0.35 },
      { wave: "triangle", freqStart: 523.25, start: 0.1, duration: 0.65, attack: 0.01, decayCurve: 1.4, gain: 0.3 },
      { wave: "triangle", freqStart: 659.25, start: 0.2, duration: 0.6, attack: 0.01, decayCurve: 1.4, gain: 0.3 },
    ],
  },
  victory: {
    gain: 0.5,
    layers: [
      { wave: "triangle", freqStart: 523.25, start: 0, duration: 0.3, attack: 0.01, decayCurve: 1.3, gain: 0.45 },
      { wave: "triangle", freqStart: 659.25, start: 0.13, duration: 0.3, attack: 0.01, decayCurve: 1.3, gain: 0.45 },
      { wave: "triangle", freqStart: 783.99, start: 0.26, duration: 0.3, attack: 0.01, decayCurve: 1.3, gain: 0.45 },
      { wave: "triangle", freqStart: 1046.5, start: 0.39, duration: 0.95, attack: 0.01, decayCurve: 1.2, gain: 0.5 },
      { wave: "sine", freqStart: 523.25, start: 0.39, duration: 0.95, attack: 0.02, decayCurve: 1.2, gain: 0.25 },
    ],
  },
  gameOver: {
    gain: 0.5,
    layers: [
      { wave: "sawtooth", freqStart: 330, freqEnd: 110, glide: "linear", duration: 1.2, attack: 0.01, decayCurve: 1.2, gain: 0.35, filter: { type: "lowpass", frequency: 1200 } },
      { wave: "triangle", freqStart: 220, freqEnd: 73.4, start: 0.15, duration: 1.4, attack: 0.02, decayCurve: 1.3, gain: 0.45 },
    ],
  },
};
