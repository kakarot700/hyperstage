import { describe, expect, it } from "vitest";
import {
  DEFAULT_SAMPLE_RATE,
  MAX_SOUND_SECONDS,
  PEAK_CEILING,
  SOUND_LIBRARY,
  SOUND_NAMES,
  createSfxEngine,
  renderSound,
  renderSoundSpec,
  signalStats,
  soundDuration,
} from "@hyperstage/audio";

class KeyEvent extends Event {
  readonly key: string;
  readonly repeat: boolean;
  constructor(key: string, repeat = false) {
    super("keydown");
    this.key = key;
    this.repeat = repeat;
  }
}

describe("sound library", () => {
  it("describes exactly the nine game sounds as data", () => {
    expect([...SOUND_NAMES]).toEqual(["jump", "land", "shoot", "hit", "enemyDefeat", "pickup", "doorUnlock", "victory", "gameOver"]);
    for (const name of SOUND_NAMES) {
      const spec = SOUND_LIBRARY[name];
      expect(spec.layers.length).toBeGreaterThan(0);
      expect(JSON.parse(JSON.stringify(spec))).toEqual(spec);
    }
  });
});

describe("offline renderer", () => {
  for (const name of SOUND_NAMES) {
    it(`${name} renders a bounded, non-silent, click-free buffer`, () => {
      const pcm = renderSound(name);
      const stats = signalStats(pcm);
      expect(pcm.length).toBe(Math.ceil(soundDuration(SOUND_LIBRARY[name]) * DEFAULT_SAMPLE_RATE));
      expect(pcm.length).toBeGreaterThan(0);
      expect(pcm.length).toBeLessThanOrEqual(MAX_SOUND_SECONDS * DEFAULT_SAMPLE_RATE);
      expect(stats.peak).toBeGreaterThan(0.05);
      expect(stats.peak).toBeLessThanOrEqual(PEAK_CEILING + 1e-6);
      expect(stats.rms).toBeGreaterThan(0.005);
      expect(pcm.every((s) => Number.isFinite(s))).toBe(true);
      expect(Math.abs(pcm[pcm.length - 1] ?? 1)).toBeLessThan(0.02);
    });
  }

  it("is deterministic and sample-rate aware", () => {
    for (const name of SOUND_NAMES) {
      expect(renderSound(name)).toEqual(renderSound(name));
      const low = renderSound(name, 22050);
      expect(low.length).toBe(Math.ceil(soundDuration(SOUND_LIBRARY[name]) * 22050));
    }
  });

  it("clamps over-long specs to MAX_SOUND_SECONDS", () => {
    const pcm = renderSoundSpec({ gain: 1, layers: [{ wave: "sine", freqStart: 440, duration: 10, attack: 0.01, gain: 1 }] }, 8000);
    expect(pcm.length).toBe(MAX_SOUND_SECONDS * 8000);
  });
});

describe("createSfxEngine", () => {
  it("unlocks on the first user input and degrades to a no-op without AudioContext", async () => {
    const target = new EventTarget();
    const engine = createSfxEngine();
    expect(engine.unlocked).toBe(false);
    expect(engine.play("jump")).toBe(false);
    engine.attachUnlock(target);
    target.dispatchEvent(new Event("pointerdown"));
    expect(engine.unlocked).toBe(true);
    expect(engine.ready).toBe(false);
    expect(await engine.unlock()).toBe(false);
    expect(engine.play("shoot")).toBe(false);
  });

  it("toggles mute with M (ignoring repeats and other keys) and notifies listeners", () => {
    const target = new EventTarget();
    const engine = createSfxEngine({ volume: 0.5 });
    const seen: boolean[] = [];
    const unsubscribe = engine.onMuteChange((muted) => seen.push(muted));
    const detach = engine.bindMuteKey(target);
    target.dispatchEvent(new KeyEvent("m"));
    expect(engine.muted).toBe(true);
    target.dispatchEvent(new KeyEvent("M", true));
    expect(engine.muted).toBe(true);
    target.dispatchEvent(new KeyEvent("x"));
    target.dispatchEvent(new KeyEvent("M"));
    expect(engine.muted).toBe(false);
    expect(engine.toggleMute()).toBe(true);
    unsubscribe();
    engine.setMuted(false);
    expect(seen).toEqual([true, false, true]);
    detach();
    target.dispatchEvent(new KeyEvent("m"));
    expect(engine.muted).toBe(false);
    engine.setVolume(2);
    expect(engine.volume).toBe(1);
  });
});
