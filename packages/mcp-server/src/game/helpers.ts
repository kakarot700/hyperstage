import type { GameEvent, GameState, GameWorldData } from "@hyperstage/core";

/** Camera modes the game view supports (matches `PlayerSpec.cameraMode`). */
export type GameCameraMode = "third-person" | "first-person" | "isometric";

/** The nine procedural SFX names of `@hyperstage/audio`. */
export type GameSoundName = "jump" | "land" | "shoot" | "hit" | "enemyDefeat" | "pickup" | "doorUnlock" | "victory" | "gameOver";

export type HelperVec3 = [number, number, number];

export interface CameraPose {
  position: HelperVec3;
  lookAt: HelperVec3;
}

export interface MoveKeys {
  forward: boolean;
  back: boolean;
  left: boolean;
  right: boolean;
}

export interface HudModel {
  hp: number;
  maxHp: number;
  /** 0..1 */
  hpFraction: number;
  hpText: string;
  hpLevel: "ok" | "low" | "critical";
  scoreText: string;
  keysText: string;
  /** True when the player holds every key the level needs. */
  keysComplete: boolean;
  objective: string;
  status: GameState["status"];
  /** Full-screen banner title, or null while playing. */
  banner: { title: string; subtitle: string; tone: "victory" | "defeat" } | null;
}

export interface GameViewHelpers {
  readonly CAMERA_MODES: readonly GameCameraMode[];
  readonly ISO_YAW: number;
  readonly PITCH_LIMITS: Readonly<Record<GameCameraMode, readonly [number, number]>>;
  clampPitch(mode: GameCameraMode, pitch: number): number;
  nextCameraMode(mode: GameCameraMode): GameCameraMode;
  /** Horizontal unit forward vector [x, z] for a three.js yaw (0 = -Z). */
  forwardFromYaw(yaw: number): [number, number];
  /** World-space move input for held keys relative to a camera yaw (length 0 or 1). */
  moveFromKeys(keys: MoveKeys, cameraYaw: number): { moveX: number; moveZ: number };
  /** Yaw (three.js convention) that faces a world-space horizontal direction. */
  yawFromDirection(x: number, z: number): number;
  /** Orbit camera behind and above the player; `pitch` > 0 raises the camera. */
  thirdPersonPose(feet: HelperVec3, height: number, yaw: number, pitch: number, distance: number): CameraPose;
  /** Eye camera; `pitch` > 0 looks up. */
  firstPersonPose(feet: HelperVec3, height: number, yaw: number, pitch: number): CameraPose;
  /** Fixed 45° isometric camera looking at the player. */
  isometricPose(feet: HelperVec3, distance: number): CameraPose;
  /** Aim yaw/pitch sent to the simulation for the current camera. */
  aimFor(mode: GameCameraMode, cameraYaw: number, cameraPitch: number, isoAimYaw: number): { aimYaw: number; aimPitch: number };
  /** Isometric mouse aim: screen offset from the centre (px, +y down) to a world yaw. */
  isoAimYaw(cameraYaw: number, dx: number, dy: number): number;
  /** Rodrigues rotation of `point` about `pivot` around unit-normalised `axis`. */
  rotateAbout(point: HelperVec3, pivot: HelperVec3, axis: HelperVec3, angle: number): HelperVec3;
  objectiveFor(state: GameState, world: GameWorldData): string;
  formatHud(state: GameState, world: GameWorldData): HudModel;
  /** SFX for a simulation event (doorOpened, checkpoint and respawn are silent). */
  soundForEvent(event: GameEvent): GameSoundName | null;
  /** Short toast text for an event, or null. */
  toastForEvent(event: GameEvent): string | null;
}

/**
 * Pure game-view helpers (camera math, input mapping, HUD formatting, event -> SFX).
 * Self-contained so the HTML exporter can inline it with `toString()`.
 */
export function gameViewHelpers(): GameViewHelpers {
  const CAMERA_MODES: readonly GameCameraMode[] = ["third-person", "first-person", "isometric"];
  const ISO_YAW = Math.PI / 4;
  const PITCH_LIMITS: Readonly<Record<GameCameraMode, readonly [number, number]>> = {
    "third-person": [-0.35, 1.25],
    "first-person": [-1.4, 1.4],
    isometric: [0.6, 0.6],
  };
  const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
  const r4 = (v: number): number => Math.round(v * 1e4) / 1e4 + 0;

  function clampPitch(mode: GameCameraMode, pitch: number): number {
    const limits = PITCH_LIMITS[mode];
    return clamp(Number.isFinite(pitch) ? pitch : 0, limits[0], limits[1]);
  }

  function nextCameraMode(mode: GameCameraMode): GameCameraMode {
    const index = CAMERA_MODES.indexOf(mode);
    return CAMERA_MODES[(index + 1) % CAMERA_MODES.length] ?? "third-person";
  }

  function forwardFromYaw(yaw: number): [number, number] {
    return [-Math.sin(yaw), -Math.cos(yaw)];
  }

  function moveFromKeys(keys: MoveKeys, cameraYaw: number): { moveX: number; moveZ: number } {
    const f = (keys.forward ? 1 : 0) - (keys.back ? 1 : 0);
    const s = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
    if (f === 0 && s === 0) return { moveX: 0, moveZ: 0 };
    const [fx, fz] = forwardFromYaw(cameraYaw);
    // right = forward rotated -90° about +Y
    const rx = -fz;
    const rz = fx;
    const x = fx * f + rx * s;
    const z = fz * f + rz * s;
    const len = Math.hypot(x, z);
    return { moveX: r4(x / len), moveZ: r4(z / len) };
  }

  function yawFromDirection(x: number, z: number): number {
    return Math.atan2(-x, -z);
  }

  function thirdPersonPose(feet: HelperVec3, height: number, yaw: number, pitch: number, distance: number): CameraPose {
    const p = clampPitch("third-person", pitch);
    const pivot: HelperVec3 = [feet[0], feet[1] + height * 0.9, feet[2]];
    const horizontal = Math.cos(p) * distance;
    const position: HelperVec3 = [
      r4(pivot[0] + Math.sin(yaw) * horizontal),
      r4(pivot[1] + Math.sin(p) * distance),
      r4(pivot[2] + Math.cos(yaw) * horizontal),
    ];
    // look slightly ahead of the pivot so the crosshair sits above the character
    const [fx, fz] = forwardFromYaw(yaw);
    const lookAt: HelperVec3 = [r4(pivot[0] + fx * 2), r4(pivot[1] + 0.35), r4(pivot[2] + fz * 2)];
    return { position, lookAt };
  }

  function firstPersonPose(feet: HelperVec3, height: number, yaw: number, pitch: number): CameraPose {
    const p = clampPitch("first-person", pitch);
    const eye: HelperVec3 = [feet[0], feet[1] + height * 0.92, feet[2]];
    const c = Math.cos(p);
    const lookAt: HelperVec3 = [r4(eye[0] - Math.sin(yaw) * c), r4(eye[1] + Math.sin(p)), r4(eye[2] - Math.cos(yaw) * c)];
    return { position: [r4(eye[0]), r4(eye[1]), r4(eye[2])], lookAt };
  }

  function isometricPose(feet: HelperVec3, distance: number): CameraPose {
    const p = PITCH_LIMITS.isometric[0];
    const horizontal = Math.cos(p) * distance;
    const position: HelperVec3 = [
      r4(feet[0] + Math.sin(ISO_YAW) * horizontal),
      r4(feet[1] + Math.sin(p) * distance),
      r4(feet[2] + Math.cos(ISO_YAW) * horizontal),
    ];
    return { position, lookAt: [r4(feet[0]), r4(feet[1] + 0.8), r4(feet[2])] };
  }

  function aimFor(mode: GameCameraMode, cameraYaw: number, cameraPitch: number, isoAim: number): { aimYaw: number; aimPitch: number } {
    if (mode === "first-person") return { aimYaw: cameraYaw, aimPitch: clampPitch("first-person", cameraPitch) };
    if (mode === "isometric") return { aimYaw: isoAim, aimPitch: 0 };
    // Camera above the player looks down by `pitch`; aim mostly level, slightly following it.
    return { aimYaw: cameraYaw, aimPitch: r4(clamp(0.06 - clampPitch("third-person", cameraPitch) * 0.35, -0.5, 0.5)) };
  }

  function isoAimYaw(cameraYaw: number, dx: number, dy: number): number {
    if (dx === 0 && dy === 0) return cameraYaw;
    const [fx, fz] = forwardFromYaw(cameraYaw);
    const rx = -fz;
    const rz = fx;
    return yawFromDirection(fx * -dy + rx * dx, fz * -dy + rz * dx);
  }

  function rotateAbout(point: HelperVec3, pivot: HelperVec3, axis: HelperVec3, angle: number): HelperVec3 {
    const len = Math.hypot(axis[0], axis[1], axis[2]) || 1;
    const k: HelperVec3 = [axis[0] / len, axis[1] / len, axis[2] / len];
    const vx = point[0] - pivot[0];
    const vy = point[1] - pivot[1];
    const vz = point[2] - pivot[2];
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const cx = k[1] * vz - k[2] * vy;
    const cy = k[2] * vx - k[0] * vz;
    const cz = k[0] * vy - k[1] * vx;
    const kd = k[0] * vx + k[1] * vy + k[2] * vz;
    return [
      pivot[0] + vx * c + cx * s + k[0] * kd * (1 - c),
      pivot[1] + vy * c + cy * s + k[1] * kd * (1 - c),
      pivot[2] + vz * c + cz * s + k[2] * kd * (1 - c),
    ];
  }

  function objectiveFor(state: GameState, world: GameWorldData): string {
    if (state.status === "victory") return "Level complete";
    if (state.status === "dead") return "Press R to respawn";
    const keys = state.player.keys;
    const required = state.keysRequired;
    if (required > 0 && keys < required) {
      return `Collect energy keys ${Math.min(keys, required)}/${required}`;
    }
    const locked = state.doors.find((d) => !d.unlocked);
    if (locked !== undefined) return "Unlock the gate";
    const opening = state.doors.find((d) => d.progress < 1);
    if (opening !== undefined) return "Gate opening…";
    if (world.goals.length > 0) return "Reach the goal";
    const alive = state.enemies.filter((e) => e.mode !== "dead").length;
    if (alive > 0) return `Defeat enemies (${alive} left)`;
    return "Explore";
  }

  function formatHud(state: GameState, world: GameWorldData): HudModel {
    const maxHp = Math.max(1, state.player.maxHp);
    const hp = Math.max(0, Math.round(state.player.hp));
    const hpFraction = clamp(state.player.hp / maxHp, 0, 1);
    const required = state.keysRequired;
    const keys = state.player.keys;
    const banner: HudModel["banner"] =
      state.status === "victory"
        ? { title: "Victory", subtitle: `Score ${state.player.score} · ${formatTime(state.time)} · Press R to play again`, tone: "victory" }
        : state.status === "dead"
          ? { title: "Defeated", subtitle: "Press R to respawn at the last checkpoint", tone: "defeat" }
          : null;
    return {
      hp,
      maxHp: state.player.maxHp,
      hpFraction: r4(hpFraction),
      hpText: `${hp} / ${state.player.maxHp}`,
      hpLevel: hpFraction <= 0.25 ? "critical" : hpFraction <= 0.5 ? "low" : "ok",
      scoreText: String(state.player.score).padStart(5, "0"),
      keysText: required > 0 ? `${Math.min(keys, required)} / ${required}` : String(keys),
      keysComplete: required === 0 || keys >= required,
      objective: objectiveFor(state, world),
      status: state.status,
      banner,
    };
  }

  function formatTime(seconds: number): string {
    const total = Math.max(0, Math.floor(seconds));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  function soundForEvent(event: GameEvent): GameSoundName | null {
    switch (event.type) {
      case "jump":
      case "land":
      case "shoot":
      case "hit":
      case "enemyDefeat":
      case "pickup":
      case "doorUnlock":
      case "victory":
      case "gameOver":
        return event.type;
      case "doorOpened":
      case "checkpoint":
      case "respawn":
        return null;
    }
  }

  function toastForEvent(event: GameEvent): string | null {
    switch (event.type) {
      case "pickup":
        return event.item === "key" ? "Energy key acquired" : event.item === "health" ? `+${event.value} HP` : `+${event.value} score`;
      case "doorUnlock":
        return "Gate unlocked";
      case "checkpoint":
        return "Checkpoint reached";
      case "enemyDefeat":
        return "Sentinel destroyed +100";
      default:
        return null;
    }
  }

  return {
    CAMERA_MODES,
    ISO_YAW,
    PITCH_LIMITS,
    clampPitch,
    nextCameraMode,
    forwardFromYaw,
    moveFromKeys,
    yawFromDirection,
    thirdPersonPose,
    firstPersonPose,
    isometricPose,
    aimFor,
    isoAimYaw,
    rotateAbout,
    objectiveFor,
    formatHud,
    soundForEvent,
    toastForEvent,
  };
}
