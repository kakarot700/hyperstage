/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import type * as ThreeNs from "three";
import type { GameEvent, GameInput, GameSimulation, GameSimulationOptions, GameState, GameWorldData } from "@hyperstage/core";
import type { SfxEngine, SfxEngineOptions } from "@hyperstage/audio";
import type { GameCameraMode, GameViewHelpers, HelperVec3, HudModel } from "./helpers.js";

/** One renderable triangle mesh in its local frame plus its resolved world transform and PBR material. */
export interface GameViewMesh {
  id: string;
  /** "static" | "dynamic" | "kinematic" */
  body: string;
  positions: Float32Array;
  normals: Float32Array;
  /** v3.2: uint16 when the geometry has at most 65,535 vertices. Meshes sharing one geometry may share these arrays. */
  indices: Uint16Array | Uint32Array;
  position: HelperVec3;
  quaternion: [number, number, number, number];
  color: string;
  metalness: number;
  roughness: number;
  opacity: number;
  emissive: string;
  emissiveIntensity: number;
  transparent: boolean;
}

export interface GameViewLight {
  position: HelperVec3;
  intensity: number;
  color?: string;
  castShadow?: boolean;
}

/** Everything `mountGameView` needs; all dependencies are injected so it can be inlined in exported HTML. */
export interface GameViewRuntime {
  THREE: typeof ThreeNs;
  createSimulation: (world: GameWorldData, options?: GameSimulationOptions) => GameSimulation;
  /** Audio engine factory (`@hyperstage/audio` createSfxEngine), or null for a silent view. */
  createSfxEngine: ((options?: SfxEngineOptions) => SfxEngine) | null;
  helpers: GameViewHelpers;
  container: HTMLElement;
  world: GameWorldData;
  meshes: GameViewMesh[];
  lights: GameViewLight[];
  skyColor: string;
  title: string;
  /** Overrides `world.player.cameraMode`. */
  cameraMode?: GameCameraMode;
  muted?: boolean;
  /** Publish `window.__hyperstageGame` (default true). */
  exposeDebugHook?: boolean;
  /** Simulation seed (default 1). */
  seed?: number;
  /** v3.1: renderer pixel ratio (default min(devicePixelRatio, 2)); 1 renders a proxy-resolution preview. */
  pixelRatio?: number;
}

export interface GameViewDebugInfo {
  running: boolean;
  frames: number;
  ticks: number;
  cameraMode: GameCameraMode;
  muted: boolean;
  audioReady: boolean;
  pointerLocked: boolean;
  status: GameState["status"];
  hud: HudModel;
  eventCounts: Record<string, number>;
  meshes: number;
  drawCalls: number;
  triangles: number;
}

export interface GameViewHandle {
  readonly canvas: HTMLCanvasElement;
  readonly simulation: GameSimulation;
  getState(): GameState;
  getDebugInfo(): GameViewDebugInfo;
  getCameraMode(): GameCameraMode;
  setCameraMode(mode: GameCameraMode): void;
  /** Held-input override for automated play (merged over keyboard/mouse each tick); null clears it. */
  setInputOverride(input: Partial<GameInput> | null): void;
  respawn(): void;
  toggleMute(): boolean;
  pause(): void;
  resume(): void;
  resize(): void;
  dispose(): void;
}

/** Debug hook published on `window.__hyperstageGame`. */
export interface GameDebugHook {
  getState(): GameState;
  getInfo(): GameViewDebugInfo;
  setCameraMode(mode: GameCameraMode): void;
  setInput(input: Partial<GameInput> | null): void;
  respawn(): void;
  toggleMute(): boolean;
}

/**
 * Mounts a playable three.js game view into `container`: renders the resolved scene meshes and
 * every game entity, drives the deterministic simulation at its fixed step, maps input
 * (WASD, Space, Left-Click/E, R, M, C) and events (SFX, HUD) and returns a handle with `dispose()`.
 * Self-contained (only uses its arguments and browser globals) so the HTML exporter can inline it.
 */
export function mountGameView(rt: GameViewRuntime): GameViewHandle {
  const THREE = rt.THREE;
  const H = rt.helpers;
  const world = rt.world;
  const pd = world.player;
  const container = rt.container;
  const doc = container.ownerDocument;
  const win = doc.defaultView ?? window;
  const disposers: (() => void)[] = [];
  const listen = <K extends keyof WindowEventMap>(target: Window, type: K, fn: (e: WindowEventMap[K]) => void): void => {
    target.addEventListener(type, fn);
    disposers.push(() => target.removeEventListener(type, fn));
  };
  const listenEl = <K extends keyof HTMLElementEventMap>(target: HTMLElement, type: K, fn: (e: HTMLElementEventMap[K]) => void): void => {
    target.addEventListener(type, fn);
    disposers.push(() => target.removeEventListener(type, fn));
  };

  // ---------- styles + HUD ----------
  const STYLE_ID = "hsg-style";
  if (doc.getElementById(STYLE_ID) === null) {
    const style = doc.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
.hsg-root{position:absolute;inset:0;overflow:hidden;container-type:size;background:#05060a;font:13px/1.4 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color:#e6e8ec;user-select:none}
.hsg-root canvas{display:block;width:100%;height:100%;outline:none}
.hsg-hud{position:absolute;inset:0;pointer-events:none}
.hsg-glass{background:linear-gradient(180deg,rgba(22,24,30,.72),rgba(10,11,14,.78));border:1px solid rgba(255,255,255,.09);box-shadow:0 8px 30px rgba(0,0,0,.45),inset 0 1px 0 rgba(255,255,255,.06);backdrop-filter:blur(12px) saturate(140%);-webkit-backdrop-filter:blur(12px) saturate(140%);border-radius:14px}
.hsg-vitals{position:absolute;left:18px;bottom:18px;width:280px;padding:12px 14px}
.hsg-label{font-size:10px;letter-spacing:.16em;text-transform:uppercase;color:#8b93a3}
.hsg-hpbar{position:relative;height:10px;margin-top:6px;border-radius:999px;background:rgba(255,255,255,.07);overflow:hidden}
.hsg-hpfill{position:absolute;inset:0 auto 0 0;border-radius:999px;background:linear-gradient(90deg,#22d3ee,#6366f1);transition:width .18s ease-out,background .3s}
.hsg-hpfill[data-level=low]{background:linear-gradient(90deg,#f59e0b,#f97316)}
.hsg-hpfill[data-level=critical]{background:linear-gradient(90deg,#ef4444,#f43f5e)}
.hsg-hptext{font:600 12px ui-monospace,SFMono-Regular,Menlo,monospace;color:#cbd2dc;float:right}
.hsg-stats{position:absolute;right:18px;top:18px;display:flex;gap:10px}
.hsg-stat{padding:9px 14px;min-width:86px}
.hsg-stat b{display:block;font:600 18px ui-monospace,SFMono-Regular,Menlo,monospace;color:#f4f5f7;margin-top:2px}
.hsg-stat b.hsg-done{color:#22d3ee;text-shadow:0 0 12px rgba(34,211,238,.6)}
.hsg-objective{position:absolute;left:18px;top:18px;padding:10px 14px;max-width:340px}
.hsg-objective b{display:block;font-weight:600;font-size:14px;margin-top:2px;color:#f4f5f7}
.hsg-crosshair{position:absolute;left:50%;top:50%;width:22px;height:22px;margin:-11px 0 0 -11px}
.hsg-crosshair:before,.hsg-crosshair:after{content:"";position:absolute;background:rgba(255,255,255,.85);box-shadow:0 0 6px rgba(34,211,238,.8)}
.hsg-crosshair:before{left:10px;top:2px;width:2px;height:18px}
.hsg-crosshair:after{top:10px;left:2px;height:2px;width:18px}
.hsg-crosshair i{position:absolute;left:8px;top:8px;width:6px;height:6px;border-radius:50%;background:#05060a}
.hsg-flash{position:absolute;inset:0;background:radial-gradient(ellipse at center,rgba(239,68,68,0) 40%,rgba(239,68,68,.55) 100%);opacity:0;transition:opacity .35s ease-out}
.hsg-toast{position:absolute;left:50%;top:22%;transform:translateX(-50%);padding:8px 16px;font-weight:600;letter-spacing:.04em;opacity:0;transition:opacity .25s}
.hsg-overlay{position:absolute;inset:0;display:none;align-items:center;justify-content:center;background:rgba(5,6,10,.55)}
.hsg-overlay[data-show=true]{display:flex}
.hsg-card{padding:28px 40px;text-align:center;min-width:320px}
.hsg-card h2{margin:0 0 6px;font-size:34px;letter-spacing:.08em;text-transform:uppercase}
.hsg-victory h2{color:#22d3ee;text-shadow:0 0 24px rgba(34,211,238,.55)}
.hsg-gameover h2{color:#f43f5e;text-shadow:0 0 24px rgba(244,63,94,.5)}
.hsg-card p{margin:0;color:#aab2c0}
.hsg-start{pointer-events:auto;cursor:pointer}
.hsg-keys{position:absolute;right:18px;bottom:18px;padding:8px 12px;font:11px ui-monospace,SFMono-Regular,Menlo,monospace;color:#8b93a3}
.hsg-mute{color:#f59e0b}
@container (max-width:760px){.hsg-keys{bottom:auto;top:100px;left:auto;max-width:calc(50% - 30px);text-align:right}.hsg-vitals{width:min(280px,calc(100% - 36px))}}
`;
    doc.head.appendChild(style);
  }

  const root = doc.createElement("div");
  root.className = "hsg-root";
  root.dataset.hsGame = "true";
  container.appendChild(root);
  disposers.push(() => root.remove());

  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(rt.pixelRatio !== undefined && rt.pixelRatio > 0 ? rt.pixelRatio : Math.min(win.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  const canvas = renderer.domElement;
  canvas.tabIndex = 0;
  root.appendChild(canvas);

  const hud = doc.createElement("div");
  hud.className = "hsg-hud";
  hud.dataset.hsHud = "true";
  hud.innerHTML = `
<div class="hsg-glass hsg-objective"><span class="hsg-label">Objective</span><b data-hsg="objective"></b></div>
<div class="hsg-stats">
  <div class="hsg-glass hsg-stat"><span class="hsg-label">Score</span><b data-hsg="score">00000</b></div>
  <div class="hsg-glass hsg-stat"><span class="hsg-label">Keys</span><b data-hsg="keys">0</b></div>
</div>
<div class="hsg-glass hsg-vitals"><span class="hsg-label">Integrity</span><span class="hsg-hptext" data-hsg="hptext"></span><div class="hsg-hpbar"><div class="hsg-hpfill" data-hsg="hpfill"></div></div></div>
<div class="hsg-crosshair" data-hsg="crosshair"><i></i></div>
<div class="hsg-flash" data-hsg="flash"></div>
<div class="hsg-glass hsg-toast" data-hsg="toast"></div>
<div class="hsg-glass hsg-keys" data-hsg="help">WASD move · Space jump · Click/E fire · R respawn · C camera · <span data-hsg="mute">M mute</span></div>
<div class="hsg-overlay hsg-victory" data-hsg="victory"><div class="hsg-glass hsg-card"><h2 data-hsg="victory-title">Victory</h2><p data-hsg="victory-sub"></p></div></div>
<div class="hsg-overlay hsg-gameover" data-hsg="gameover"><div class="hsg-glass hsg-card"><h2 data-hsg="gameover-title">Defeated</h2><p data-hsg="gameover-sub">Press R to respawn</p></div></div>
<div class="hsg-overlay" data-hsg="start" data-show="true"><div class="hsg-glass hsg-card hsg-start" data-hsg="start-card"><h2 style="font-size:22px;color:#f4f5f7"></h2><p>Click to play · WASD + Space · Click / E to fire · R respawn · M mute</p></div></div>`;
  root.appendChild(hud);
  const el = (name: string): HTMLElement => {
    const found = hud.querySelector<HTMLElement>(`[data-hsg="${name}"]`);
    if (found === null) throw new Error(`HUD element ${name} missing`);
    return found;
  };
  const hudEls = {
    objective: el("objective"),
    score: el("score"),
    keys: el("keys"),
    hpText: el("hptext"),
    hpFill: el("hpfill"),
    crosshair: el("crosshair"),
    flash: el("flash"),
    toast: el("toast"),
    mute: el("mute"),
    victory: el("victory"),
    victorySub: el("victory-sub"),
    gameover: el("gameover"),
    gameoverSub: el("gameover-sub"),
    start: el("start"),
    startCard: el("start-card"),
  };
  const startTitle = hudEls.startCard.querySelector("h2");
  if (startTitle !== null) startTitle.textContent = rt.title;

  // ---------- scene ----------
  const scene = new THREE.Scene();
  const sky = new THREE.Color(rt.skyColor);
  scene.background = sky;
  scene.fog = new THREE.Fog(sky, 55, 210);
  scene.add(new THREE.HemisphereLight(0xc7d6ff, 0x1a1410, 1.0));
  scene.add(new THREE.AmbientLight(0xffffff, 0.12));
  const camera = new THREE.PerspectiveCamera(62, 1, 0.05, 600);

  interface FollowLight {
    light: ThreeNs.DirectionalLight;
    offset: ThreeNs.Vector3;
  }
  const followLights: FollowLight[] = [];
  let shadowCaster = false;
  for (const l of rt.lights) {
    const color = new THREE.Color(l.color ?? "#ffffff");
    if (l.castShadow === true && !shadowCaster) {
      shadowCaster = true;
      const light = new THREE.DirectionalLight(color, l.intensity);
      light.castShadow = true;
      light.shadow.mapSize.set(2048, 2048);
      const s = 28;
      light.shadow.camera.left = -s;
      light.shadow.camera.right = s;
      light.shadow.camera.top = s;
      light.shadow.camera.bottom = -s;
      light.shadow.camera.near = 0.5;
      light.shadow.camera.far = 160;
      light.shadow.bias = -0.0004;
      const offset = new THREE.Vector3(l.position[0], l.position[1], l.position[2]);
      if (offset.lengthSq() < 1e-6) offset.set(10, 30, 10);
      offset.setLength(60);
      scene.add(light);
      scene.add(light.target);
      followLights.push({ light, offset });
    } else if (l.castShadow === true) {
      const light = new THREE.DirectionalLight(color, l.intensity);
      light.position.set(l.position[0], l.position[1], l.position[2]);
      scene.add(light);
    } else {
      const light = new THREE.PointLight(color, l.intensity * 4, 0, 0.9);
      light.position.set(l.position[0], l.position[1], l.position[2]);
      scene.add(light);
    }
  }
  if (!shadowCaster) {
    const light = new THREE.DirectionalLight(0xffffff, 1.6);
    light.castShadow = true;
    scene.add(light);
    scene.add(light.target);
    followLights.push({ light, offset: new THREE.Vector3(20, 40, 15).setLength(60) });
  }

  const geometries: ThreeNs.BufferGeometry[] = [];
  const materials: ThreeNs.Material[] = [];
  const track = <G extends ThreeNs.BufferGeometry>(g: G): G => {
    geometries.push(g);
    return g;
  };
  const trackMat = <M extends ThreeNs.Material>(m: M): M => {
    materials.push(m);
    return m;
  };

  interface DoorVisual {
    mesh: ThreeNs.Mesh;
    homePos: HelperVec3;
    homeQuat: ThreeNs.Quaternion;
    pivot: HelperVec3;
    axis: ThreeNs.Vector3;
  }
  // v3.2 rendering: shared BufferGeometry per distinct geometry arrays and one material per distinct
  // PBR material; every opaque non-door body (bodies never move in the game view; only doors do) is
  // merged per (material, 64 m tile) into one world-space mesh, so draw calls scale with materials x
  // tiles instead of bodies and far tiles are frustum / far-plane culled. Camera-collision rays hit
  // per-body proxies that are never rendered.
  const TILE_M = 64;
  const doorNodes = new Set(world.doors.map((d) => d.nodeId));
  const sharedGeometries = new Map<Float32Array, ThreeNs.BufferGeometry>();
  const geometryOf = (m: GameViewMesh): ThreeNs.BufferGeometry => {
    let geometry = sharedGeometries.get(m.positions);
    if (geometry === undefined) {
      geometry = track(new THREE.BufferGeometry());
      geometry.setAttribute("position", new THREE.BufferAttribute(m.positions, 3));
      geometry.setAttribute("normal", new THREE.BufferAttribute(m.normals, 3));
      geometry.setIndex(new THREE.BufferAttribute(m.indices, 1));
      geometry.computeBoundingSphere();
      sharedGeometries.set(m.positions, geometry);
    }
    return geometry;
  };
  const materialKey = (m: GameViewMesh): string =>
    `${m.color}|${m.metalness}|${m.roughness}|${m.opacity}|${m.emissive}|${m.emissiveIntensity}|${m.transparent ? 1 : 0}`;
  const sharedMaterials = new Map<string, ThreeNs.MeshStandardMaterial>();
  const materialOf = (m: GameViewMesh): ThreeNs.MeshStandardMaterial => {
    const key = materialKey(m);
    let material = sharedMaterials.get(key);
    if (material === undefined) {
      material = trackMat(
        new THREE.MeshStandardMaterial({
          color: m.color,
          metalness: m.metalness,
          roughness: m.roughness,
          emissive: m.emissive,
          emissiveIntensity: m.emissiveIntensity,
          transparent: m.transparent,
          opacity: m.opacity,
          depthWrite: !m.transparent,
        }),
      );
      sharedMaterials.set(key, material);
    }
    return material;
  };
  const meshById = new Map<string, ThreeNs.Mesh>();
  const solids: ThreeNs.Object3D[] = [];
  const worldMin = new THREE.Vector3(Infinity, Infinity, Infinity);
  const worldMax = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
  const batches = new Map<string, { material: ThreeNs.MeshStandardMaterial; meshes: { m: GameViewMesh; matrix: ThreeNs.Matrix4 }[] }>();
  const sphere = new THREE.Sphere();
  for (const m of rt.meshes) {
    const geometry = geometryOf(m);
    const material = materialOf(m);
    const matrix = new THREE.Matrix4().compose(
      new THREE.Vector3(m.position[0], m.position[1], m.position[2]),
      new THREE.Quaternion(m.quaternion[0], m.quaternion[1], m.quaternion[2], m.quaternion[3]),
      new THREE.Vector3(1, 1, 1),
    );
    if (geometry.boundingSphere !== null) {
      sphere.copy(geometry.boundingSphere).applyMatrix4(matrix);
      worldMin.min(new THREE.Vector3(sphere.center.x - sphere.radius, sphere.center.y - sphere.radius, sphere.center.z - sphere.radius));
      worldMax.max(new THREE.Vector3(sphere.center.x + sphere.radius, sphere.center.y + sphere.radius, sphere.center.z + sphere.radius));
    }
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = m.id;
    mesh.position.set(m.position[0], m.position[1], m.position[2]);
    mesh.quaternion.set(m.quaternion[0], m.quaternion[1], m.quaternion[2], m.quaternion[3]);
    mesh.castShadow = !m.transparent;
    mesh.receiveShadow = true;
    meshById.set(m.id, mesh);
    const merge = !m.transparent && !doorNodes.has(m.id) && (geometry.boundingSphere?.radius ?? 0) <= TILE_M;
    if (merge) {
      const key = `${materialKey(m)}#${Math.floor(m.position[0] / TILE_M)},${Math.floor(m.position[2] / TILE_M)}`;
      const batch = batches.get(key) ?? { material, meshes: [] };
      batch.meshes.push({ m, matrix });
      batches.set(key, batch);
      if (m.body !== "dynamic") {
        mesh.updateMatrixWorld(true);
        solids.push(mesh);
      }
    } else {
      scene.add(mesh);
      if (!m.transparent && m.body !== "dynamic") solids.push(mesh);
    }
  }
  const tmpV = new THREE.Vector3();
  const tmpQuat = new THREE.Quaternion();
  for (const batch of batches.values()) {
    const first = batch.meshes[0];
    if (first === undefined) continue;
    if (batch.meshes.length === 1) {
      const single = meshById.get(first.m.id);
      if (single !== undefined) scene.add(single);
      continue;
    }
    let vertexCount = 0;
    let indexCount = 0;
    for (const { m } of batch.meshes) {
      vertexCount += m.positions.length / 3;
      indexCount += m.indices.length;
    }
    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const indices = vertexCount > 65535 ? new Uint32Array(indexCount) : new Uint16Array(indexCount);
    let vBase = 0;
    let iBase = 0;
    for (const { m, matrix } of batch.meshes) {
      tmpQuat.set(m.quaternion[0], m.quaternion[1], m.quaternion[2], m.quaternion[3]);
      const n = m.positions.length / 3;
      for (let v = 0; v < n; v++) {
        tmpV.set(m.positions[v * 3] ?? 0, m.positions[v * 3 + 1] ?? 0, m.positions[v * 3 + 2] ?? 0).applyMatrix4(matrix);
        positions[(vBase + v) * 3] = tmpV.x;
        positions[(vBase + v) * 3 + 1] = tmpV.y;
        positions[(vBase + v) * 3 + 2] = tmpV.z;
        tmpV.set(m.normals[v * 3] ?? 0, m.normals[v * 3 + 1] ?? 0, m.normals[v * 3 + 2] ?? 0).applyQuaternion(tmpQuat);
        normals[(vBase + v) * 3] = tmpV.x;
        normals[(vBase + v) * 3 + 1] = tmpV.y;
        normals[(vBase + v) * 3 + 2] = tmpV.z;
      }
      for (let i = 0; i < m.indices.length; i++) indices[iBase + i] = (m.indices[i] ?? 0) + vBase;
      vBase += n;
      iBase += m.indices.length;
    }
    const merged = track(new THREE.BufferGeometry());
    merged.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    merged.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
    merged.setIndex(new THREE.BufferAttribute(indices, 1));
    merged.computeBoundingSphere();
    const mesh = new THREE.Mesh(merged, batch.material);
    mesh.name = `merged:${first.m.id}+${batch.meshes.length - 1}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
  }
  // Fit the far plane, fog and sun shadow to the world: the far plane ends just past the fog, so
  // tiles hidden by fog are culled instead of drawn.
  const worldSpan = Number.isFinite(worldMin.x) ? Math.max(worldMax.x - worldMin.x, worldMax.z - worldMin.z) : 60;
  const fogFar = Math.min(210, Math.max(160, worldSpan * 1.25));
  if (scene.fog instanceof THREE.Fog) {
    scene.fog.near = Math.min(55, fogFar * 0.3);
    scene.fog.far = fogFar;
  }
  camera.far = fogFar * 1.1;
  camera.updateProjectionMatrix();
  const worldHeight = Number.isFinite(worldMin.y) ? worldMax.y - worldMin.y : 20;
  for (const fl of followLights) {
    const cam = fl.light.shadow.camera;
    const s = Math.min(28, Math.max(10, worldSpan / 2));
    cam.left = -s;
    cam.right = s;
    cam.top = s;
    cam.bottom = -s;
    cam.far = Math.min(160, fl.offset.length() + worldHeight + s);
    cam.updateProjectionMatrix();
  }
  /** Entities (enemies, pickups) farther than this from the camera are not drawn. */
  const ENTITY_CULL_M = Math.min(fogFar, 90);
  const doorVisuals = new Map<string, DoorVisual>();
  for (const d of world.doors) {
    const mesh = meshById.get(d.nodeId);
    if (mesh === undefined) continue;
    const axis = d.hinge === null ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(d.hinge.axis[0], d.hinge.axis[1], d.hinge.axis[2]).normalize();
    doorVisuals.set(d.id, {
      mesh,
      homePos: [mesh.position.x, mesh.position.y, mesh.position.z],
      homeQuat: mesh.quaternion.clone(),
      pivot: d.hinge === null ? [0, 0, 0] : d.hinge.pivot,
      axis,
    });
  }

  // ---------- entity visuals ----------
  const std = (color: number, emissive: number, intensity: number, extra?: ThreeNs.MeshStandardMaterialParameters): ThreeNs.MeshStandardMaterial =>
    trackMat(new THREE.MeshStandardMaterial({ color, emissive, emissiveIntensity: intensity, roughness: 0.35, metalness: 0.4, ...extra }));

  const playerGroup = new THREE.Group();
  const bodyLen = Math.max(0.05, pd.height - pd.radius * 2);
  const playerBody = new THREE.Mesh(track(new THREE.CapsuleGeometry(pd.radius, bodyLen, 6, 16)), std(0xe8eaf0, 0x101826, 0.4, { metalness: 0.55, roughness: 0.3 }));
  playerBody.position.y = pd.height / 2;
  playerBody.castShadow = true;
  const visor = new THREE.Mesh(track(new THREE.BoxGeometry(pd.radius * 1.4, 0.12, 0.12)), std(0x22d3ee, 0x22d3ee, 2.2));
  visor.position.set(0, pd.height * 0.82, -pd.radius * 0.88);
  const blaster = new THREE.Mesh(track(new THREE.BoxGeometry(0.1, 0.1, 0.55)), std(0x2a2f3a, 0x6366f1, 0.8));
  blaster.position.set(pd.radius * 0.95, pd.height * 0.6, -0.3);
  playerGroup.add(playerBody, visor, blaster);
  scene.add(playerGroup);

  interface EnemyVisual {
    group: ThreeNs.Group;
    eye: ThreeNs.MeshStandardMaterial;
    hpFill: ThreeNs.Mesh;
    hpBar: ThreeNs.Group;
  }
  const enemyVisuals = new Map<string, EnemyVisual>();
  for (const e of world.enemies) {
    const group = new THREE.Group();
    const core = new THREE.Mesh(track(new THREE.IcosahedronGeometry(e.radius, 1)), std(0x1f2430, 0x200508, 0.6, { flatShading: true, metalness: 0.7, roughness: 0.35 }));
    core.castShadow = true;
    const eyeMat = std(0xff3355, 0xff2244, 2.4);
    const eye = new THREE.Mesh(track(new THREE.SphereGeometry(e.radius * 0.28, 16, 12)), eyeMat);
    eye.position.set(0, e.radius * 0.1, -e.radius * 0.85);
    const ring = new THREE.Mesh(track(new THREE.TorusGeometry(e.radius * 1.25, e.radius * 0.06, 8, 40)), std(0x6366f1, 0x6366f1, 1.6));
    ring.rotation.x = Math.PI / 2;
    const hpBar = new THREE.Group();
    const back = new THREE.Mesh(track(new THREE.PlaneGeometry(1, 0.1)), trackMat(new THREE.MeshBasicMaterial({ color: 0x111318, transparent: true, opacity: 0.7, depthWrite: false })));
    const hpFill = new THREE.Mesh(track(new THREE.PlaneGeometry(1, 0.1)), trackMat(new THREE.MeshBasicMaterial({ color: 0xf43f5e, depthWrite: false })));
    hpFill.position.z = 0.001;
    hpBar.add(back, hpFill);
    hpBar.position.y = e.radius + 0.45;
    group.add(core, eye, ring, hpBar);
    group.position.set(e.position[0], e.position[1], e.position[2]);
    scene.add(group);
    enemyVisuals.set(e.id, { group, eye: eyeMat, hpFill, hpBar });
  }

  const pickupVisuals = new Map<string, { group: ThreeNs.Group; base: HelperVec3; cull: boolean }>();
  for (const p of world.pickups) {
    const group = new THREE.Group();
    if (p.item === "key") {
      const gem = new THREE.Mesh(track(new THREE.OctahedronGeometry(0.32, 0)), std(0x67e8f9, 0x22d3ee, 2.6, { metalness: 0.2, roughness: 0.15 }));
      const halo = new THREE.Mesh(track(new THREE.TorusGeometry(0.48, 0.03, 8, 32)), std(0x22d3ee, 0x22d3ee, 2));
      halo.rotation.x = Math.PI / 2;
      group.add(gem, halo);
      const glow = new THREE.PointLight(0x22d3ee, 3, 6, 1.6);
      group.add(glow);
    } else if (p.item === "health") {
      const orb = new THREE.Mesh(track(new THREE.SphereGeometry(0.26, 20, 14)), std(0x4ade80, 0x22c55e, 1.8, { transparent: true, opacity: 0.9 }));
      const crossA = new THREE.Mesh(track(new THREE.BoxGeometry(0.34, 0.1, 0.1)), std(0xffffff, 0xffffff, 1.2));
      const crossB = new THREE.Mesh(track(new THREE.BoxGeometry(0.1, 0.34, 0.1)), std(0xffffff, 0xffffff, 1.2));
      group.add(orb, crossA, crossB);
    } else {
      const coin = new THREE.Mesh(track(new THREE.CylinderGeometry(0.24, 0.24, 0.06, 24)), std(0xfacc15, 0xb45309, 1.2, { metalness: 0.9, roughness: 0.25 }));
      coin.rotation.x = Math.PI / 2;
      group.add(coin);
    }
    group.position.set(p.position[0], p.position[1], p.position[2]);
    scene.add(group);
    // Keys carry a point light: hiding them by distance would change the light count and recompile shaders.
    pickupVisuals.set(p.id, { group, base: p.position, cull: p.item !== "key" });
  }

  const checkpointVisuals = new Map<string, ThreeNs.MeshStandardMaterial>();
  for (const c of world.checkpoints) {
    const mat = std(0x94a3b8, 0x334155, 1);
    const ring = new THREE.Mesh(track(new THREE.TorusGeometry(Math.max(0.4, c.radius * 0.8), 0.05, 8, 48)), mat);
    ring.rotation.x = Math.PI / 2;
    ring.position.set(c.position[0], c.position[1] + 0.06, c.position[2]);
    const pole = new THREE.Mesh(track(new THREE.CylinderGeometry(0.05, 0.05, 2, 8)), mat);
    pole.position.set(c.position[0], c.position[1] + 1, c.position[2]);
    scene.add(ring, pole);
    checkpointVisuals.set(c.id, mat);
  }

  const hazardMats: ThreeNs.MeshStandardMaterial[] = [];
  for (const h of world.hazards) {
    const size: HelperVec3 = [h.max[0] - h.min[0], h.max[1] - h.min[1], h.max[2] - h.min[2]];
    const mat = std(0xff5a1f, 0xff3d00, 1.6, { transparent: true, opacity: 0.38, depthWrite: false });
    const box = new THREE.Mesh(track(new THREE.BoxGeometry(Math.max(0.01, size[0]), Math.max(0.01, size[1]), Math.max(0.01, size[2]))), mat);
    box.position.set((h.min[0] + h.max[0]) / 2, (h.min[1] + h.max[1]) / 2, (h.min[2] + h.max[2]) / 2);
    scene.add(box);
    hazardMats.push(mat);
  }

  const goalVisuals: { mat: ThreeNs.MeshStandardMaterial; beam: ThreeNs.MeshStandardMaterial; requiredKeys: number; ring: ThreeNs.Mesh }[] = [];
  for (const g of world.goals) {
    const mat = std(0x6366f1, 0x6366f1, 2);
    const ring = new THREE.Mesh(track(new THREE.TorusGeometry(Math.max(0.3, g.radius), 0.06, 10, 64)), mat);
    ring.rotation.x = Math.PI / 2;
    ring.position.set(g.position[0], g.position[1], g.position[2]);
    const beamMat = std(0x6366f1, 0x6366f1, 1.4, { transparent: true, opacity: 0.18, depthWrite: false });
    const beam = new THREE.Mesh(track(new THREE.CylinderGeometry(Math.max(0.3, g.radius) * 0.9, Math.max(0.3, g.radius) * 0.9, 8, 32, 1, true)), beamMat);
    beam.position.set(g.position[0], g.position[1] + 4, g.position[2]);
    scene.add(ring, beam);
    goalVisuals.push({ mat, beam: beamMat, requiredKeys: g.requiredKeys, ring });
  }

  const projectileGeo = track(new THREE.SphereGeometry(0.11, 12, 8));
  const playerShotMat = std(0x67e8f9, 0x22d3ee, 4);
  const enemyShotMat = std(0xff6b81, 0xff2244, 4);
  const projectileMeshes = new Map<number, ThreeNs.Mesh>();

  // ---------- simulation, audio ----------
  const sim = rt.createSimulation(world, { seed: rt.seed ?? 1 });
  let mutedFallback = rt.muted === true;
  const sfx = rt.createSfxEngine === null ? null : rt.createSfxEngine({ muted: rt.muted === true });
  if (sfx !== null) {
    disposers.push(sfx.attachUnlock(win));
    disposers.push(sfx.attachUnlock(canvas));
    const off = sfx.onMuteChange((m) => {
      mutedFallback = m;
      updateMuteLabel();
    });
    disposers.push(off);
  }
  const isMuted = (): boolean => (sfx === null ? mutedFallback : sfx.muted);
  function updateMuteLabel(): void {
    hudEls.mute.textContent = isMuted() ? "M unmute (muted)" : "M mute";
    hudEls.mute.classList.toggle("hsg-mute", isMuted());
  }
  function toggleMute(): boolean {
    if (sfx === null) {
      mutedFallback = !mutedFallback;
      updateMuteLabel();
      return mutedFallback;
    }
    return sfx.toggleMute();
  }
  updateMuteLabel();

  // ---------- input ----------
  let cameraMode: GameCameraMode = rt.cameraMode ?? pd.cameraMode;
  const startState = sim.getState();
  let camYaw = 0;
  let camPitch = cameraMode === "first-person" ? 0 : 0.32;
  {
    // Face the nearest goal (or the first enemy) at start so the level reads immediately.
    const target = world.goals[0]?.position ?? world.enemies[0]?.position ?? null;
    if (target !== null) camYaw = H.yawFromDirection(target[0] - startState.player.position[0], target[2] - startState.player.position[2]);
  }
  let isoAim = camYaw;
  let pointerLocked = false;
  const held = new Set<string>();
  let mouseFire = false;
  let respawnQueued = false;
  let override: Partial<GameInput> | null = null;
  let started = false;
  let dragging = false;
  let skipNextMove = false;
  const MAX_MOUSE_DELTA = 200;

  const isTyping = (target: EventTarget | null): boolean => {
    const t = target as { tagName?: string; isContentEditable?: boolean } | null;
    if (t === null || typeof t.tagName !== "string") return false;
    const tag = t.tagName.toUpperCase();
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || t.isContentEditable === true;
  };
  const begin = (): void => {
    started = true;
    hudEls.start.dataset.show = "false";
  };
  const requestLock = (): void => {
    if (cameraMode === "isometric" || doc.pointerLockElement === canvas) return;
    try {
      const result: unknown = canvas.requestPointerLock();
      if (result instanceof Promise) result.catch(() => undefined);
    } catch {
      // Pointer lock unavailable (headless, iframe without permission): drag-to-look still works.
    }
  };
  listen(win, "keydown", (e) => {
    if (isTyping(e.target) || !root.isConnected) return;
    const code = e.code;
    if (code === "Space" || code.startsWith("Arrow")) e.preventDefault();
    if (!started) begin();
    if (e.repeat) return;
    held.add(code);
    if (code === "KeyR") respawnQueued = true;
    if (code === "KeyM" && sfx === null) toggleMute();
    if (code === "KeyC") setCameraMode(H.nextCameraMode(cameraMode));
  });
  listen(win, "keyup", (e) => {
    held.delete(e.code);
  });
  listen(win, "blur", () => {
    held.clear();
    mouseFire = false;
  });
  if (sfx !== null) disposers.push(sfx.bindMuteKey(win, "m"));
  listenEl(hudEls.startCard, "click", () => {
    begin();
    requestLock();
    canvas.focus();
  });
  listenEl(canvas, "mousedown", (e) => {
    if (!started) begin();
    if (e.button === 0) {
      mouseFire = true;
      requestLock();
    } else {
      dragging = true;
    }
  });
  listen(win, "mouseup", (e) => {
    if (e.button === 0) mouseFire = false;
    else dragging = false;
  });
  listenEl(canvas, "contextmenu", (e) => e.preventDefault());
  listen(win, "mousemove", (e) => {
    if (cameraMode === "isometric") {
      const rect = canvas.getBoundingClientRect();
      const dx = e.clientX - (rect.left + rect.width / 2);
      const dy = e.clientY - (rect.top + rect.height / 2);
      if (Math.hypot(dx, dy) > 8) isoAim = H.isoAimYaw(H.ISO_YAW, dx, dy);
      return;
    }
    if (!pointerLocked && !dragging) return;
    // Chromium reports the cursor re-centre as one huge movement right after pointer lock
    // (e.g. -640 px), which would spin the camera; skip that event and any implausible jump.
    if (skipNextMove) {
      skipNextMove = false;
      return;
    }
    if (Math.abs(e.movementX) > MAX_MOUSE_DELTA || Math.abs(e.movementY) > MAX_MOUSE_DELTA) return;
    const sens = 0.0024;
    camYaw -= e.movementX * sens;
    const pitchSign = cameraMode === "first-person" ? -1 : 1;
    camPitch = H.clampPitch(cameraMode, camPitch + e.movementY * sens * pitchSign);
  });
  const onLockChange = (): void => {
    pointerLocked = doc.pointerLockElement === canvas;
    skipNextMove = true;
  };
  doc.addEventListener("pointerlockchange", onLockChange);
  disposers.push(() => doc.removeEventListener("pointerlockchange", onLockChange));

  function setCameraMode(mode: GameCameraMode): void {
    cameraMode = mode;
    camPitch = H.clampPitch(mode, mode === "first-person" ? 0 : mode === "third-person" ? 0.32 : camPitch);
    if (mode === "isometric" && doc.pointerLockElement === canvas) doc.exitPointerLock();
    playerGroup.visible = mode !== "first-person";
    hudEls.crosshair.style.display = mode === "isometric" ? "none" : "block";
  }
  setCameraMode(cameraMode);

  function currentInput(): GameInput {
    const keys = {
      forward: held.has("KeyW") || held.has("ArrowUp"),
      back: held.has("KeyS") || held.has("ArrowDown"),
      left: held.has("KeyA") || held.has("ArrowLeft"),
      right: held.has("KeyD") || held.has("ArrowRight"),
    };
    const yawForMove = cameraMode === "isometric" ? H.ISO_YAW : camYaw;
    const move = H.moveFromKeys(keys, yawForMove);
    if (cameraMode === "isometric" && (move.moveX !== 0 || move.moveZ !== 0) && !mouseFire) {
      isoAim = H.yawFromDirection(move.moveX, move.moveZ);
    }
    const aim = H.aimFor(cameraMode, camYaw, camPitch, isoAim);
    const input: GameInput = {
      moveX: move.moveX,
      moveZ: move.moveZ,
      jump: held.has("Space"),
      fire: mouseFire || held.has("KeyE"),
      aimYaw: aim.aimYaw,
      aimPitch: aim.aimPitch,
      respawn: respawnQueued,
    };
    return override === null ? input : { ...input, ...override };
  }

  // ---------- HUD ----------
  let flashUntil = 0;
  let toastUntil = 0;
  let lastHudKey = "";
  function renderHud(state: GameState, now: number): HudModel {
    const model = H.formatHud(state, world);
    const key = `${model.hp}|${model.scoreText}|${model.keysText}|${model.objective}|${model.status}`;
    if (key !== lastHudKey) {
      lastHudKey = key;
      hudEls.objective.textContent = model.objective;
      hudEls.score.textContent = model.scoreText;
      hudEls.keys.textContent = model.keysText;
      hudEls.keys.classList.toggle("hsg-done", model.keysComplete && state.keysRequired > 0);
      hudEls.hpText.textContent = model.hpText;
      hudEls.hpFill.style.width = `${(model.hpFraction * 100).toFixed(1)}%`;
      hudEls.hpFill.dataset.level = model.hpLevel;
      hudEls.victory.dataset.show = String(model.banner?.tone === "victory");
      hudEls.gameover.dataset.show = String(model.banner?.tone === "defeat");
      if (model.banner !== null) {
        if (model.banner.tone === "victory") hudEls.victorySub.textContent = model.banner.subtitle;
        else hudEls.gameoverSub.textContent = model.banner.subtitle;
      }
    }
    hudEls.flash.style.opacity = now < flashUntil ? String(Math.min(1, (flashUntil - now) / 250)) : "0";
    hudEls.toast.style.opacity = now < toastUntil ? "1" : "0";
    return model;
  }
  function toast(text: string, now: number): void {
    hudEls.toast.textContent = text;
    toastUntil = now + 1800;
  }

  const eventCounts: Record<string, number> = {};
  function handleEvents(events: GameEvent[], now: number): void {
    for (const ev of events) {
      eventCounts[ev.type] = (eventCounts[ev.type] ?? 0) + 1;
      const sound = H.soundForEvent(ev);
      if (sound !== null && sfx !== null) sfx.play(sound);
      if (ev.type === "hit" && ev.targetId === "player") flashUntil = now + 420;
      const text = H.toastForEvent(ev);
      if (text !== null) toast(text, now);
    }
  }

  // ---------- frame ----------
  const tmpQ = new THREE.Quaternion();
  const ray = new THREE.Raycaster();
  let frames = 0;
  let running = true;
  let paused = false;
  let last = performance.now();
  let rafId = 0;
  let lastState: GameState = startState;
  let lastHud: HudModel = H.formatHud(startState, world);

  function resize(): void {
    const w = Math.max(1, container.clientWidth || win.innerWidth);
    const h = Math.max(1, container.clientHeight || win.innerHeight);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  resize();
  listen(win, "resize", resize);

  function placeCamera(state: GameState): void {
    const feet = state.player.position;
    if (cameraMode === "first-person") {
      const pose = H.firstPersonPose(feet, pd.height, camYaw, camPitch);
      camera.position.set(pose.position[0], pose.position[1], pose.position[2]);
      camera.lookAt(pose.lookAt[0], pose.lookAt[1], pose.lookAt[2]);
      return;
    }
    if (cameraMode === "isometric") {
      const pose = H.isometricPose(feet, 22);
      camera.position.set(pose.position[0], pose.position[1], pose.position[2]);
      camera.lookAt(pose.lookAt[0], pose.lookAt[1], pose.lookAt[2]);
      return;
    }
    const distance = 6.2;
    const pose = H.thirdPersonPose(feet, pd.height, camYaw, camPitch, distance);
    const pivot = new THREE.Vector3(feet[0], feet[1] + pd.height * 0.9, feet[2]);
    const desired = new THREE.Vector3(pose.position[0], pose.position[1], pose.position[2]);
    const dir = desired.clone().sub(pivot);
    const len = dir.length();
    if (len > 1e-6) {
      ray.set(pivot, dir.normalize());
      ray.far = len;
      const hit = ray.intersectObjects(solids, false)[0];
      if (hit !== undefined) desired.copy(pivot).addScaledVector(dir, Math.max(0.6, hit.distance - 0.3));
    }
    camera.position.copy(desired);
    camera.lookAt(pose.lookAt[0], pose.lookAt[1], pose.lookAt[2]);
  }

  function syncVisuals(state: GameState, t: number): void {
    const p = state.player.position;
    playerGroup.position.set(p[0], p[1], p[2]);
    const facing = cameraMode === "isometric" ? isoAim : camYaw;
    playerGroup.rotation.y = facing;
    playerGroup.visible = cameraMode !== "first-person" && state.status !== "dead";

    for (const fl of followLights) {
      fl.light.position.set(p[0] + fl.offset.x, p[1] + fl.offset.y, p[2] + fl.offset.z);
      fl.light.target.position.set(p[0], p[1], p[2]);
    }

    for (const e of state.enemies) {
      const v = enemyVisuals.get(e.id);
      if (v === undefined) continue;
      const ex = e.position[0] - camera.position.x;
      const ez = e.position[2] - camera.position.z;
      v.group.visible = e.mode !== "dead" && ex * ex + ez * ez <= ENTITY_CULL_M * ENTITY_CULL_M;
      if (!v.group.visible) continue;
      v.group.position.set(e.position[0], e.position[1] + Math.sin(t * 2.2 + e.position[0]) * 0.06, e.position[2]);
      v.group.rotation.y = e.yaw;
      v.eye.emissiveIntensity = e.mode === "chase" ? 4 + Math.sin(t * 14) * 1.2 : 2.2;
      const frac = Math.max(0, Math.min(1, e.hp / Math.max(1, e.maxHp)));
      v.hpFill.scale.x = Math.max(0.001, frac);
      v.hpFill.position.x = -(1 - frac) / 2;
      v.hpBar.visible = frac < 1;
      v.hpBar.quaternion.copy(v.group.quaternion).invert().multiply(camera.quaternion);
    }

    for (const pk of state.pickups) {
      const v = pickupVisuals.get(pk.id);
      if (v === undefined) continue;
      const px = pk.position[0] - camera.position.x;
      const pz = pk.position[2] - camera.position.z;
      v.group.visible = pk.active && !pk.collected && (!v.cull || px * px + pz * pz <= ENTITY_CULL_M * ENTITY_CULL_M);
      if (!v.group.visible) continue;
      v.group.position.set(pk.position[0], pk.position[1] + Math.sin(t * 2.4 + pk.position[2]) * 0.15, pk.position[2]);
      v.group.rotation.y = t * 1.6;
    }

    for (const [id, mat] of checkpointVisuals) {
      const active = state.player.checkpointId === id;
      mat.color.setHex(active ? 0x22d3ee : 0x94a3b8);
      mat.emissive.setHex(active ? 0x22d3ee : 0x334155);
    }
    for (const mat of hazardMats) mat.emissiveIntensity = 1.3 + Math.sin(t * 3) * 0.5;
    for (const g of goalVisuals) {
      const open = state.player.keys >= g.requiredKeys;
      const hex = state.status === "victory" ? 0x4ade80 : open ? 0x22d3ee : 0xf43f5e;
      g.mat.color.setHex(hex);
      g.mat.emissive.setHex(hex);
      g.beam.color.setHex(hex);
      g.beam.emissive.setHex(hex);
      g.ring.rotation.z = t * 0.8;
    }

    for (const d of state.doors) {
      const v = doorVisuals.get(d.id);
      if (v === undefined) continue;
      let pos: HelperVec3 = v.homePos;
      tmpQ.copy(v.homeQuat);
      if (d.angleRad !== 0) {
        pos = H.rotateAbout(v.homePos, v.pivot, [v.axis.x, v.axis.y, v.axis.z], d.angleRad);
        tmpQ.premultiply(new THREE.Quaternion().setFromAxisAngle(v.axis, d.angleRad));
      }
      v.mesh.position.set(pos[0] + d.offset[0], pos[1] + d.offset[1], pos[2] + d.offset[2]);
      v.mesh.quaternion.copy(tmpQ);
    }

    const seen = new Set<number>();
    for (const pr of state.projectiles) {
      seen.add(pr.id);
      let mesh = projectileMeshes.get(pr.id);
      if (mesh === undefined) {
        mesh = new THREE.Mesh(projectileGeo, pr.owner === "player" ? playerShotMat : enemyShotMat);
        scene.add(mesh);
        projectileMeshes.set(pr.id, mesh);
      }
      mesh.position.set(pr.position[0], pr.position[1], pr.position[2]);
    }
    for (const [id, mesh] of projectileMeshes) {
      if (seen.has(id)) continue;
      scene.remove(mesh);
      projectileMeshes.delete(id);
    }
  }

  function frame(now: number): void {
    if (!running) return;
    rafId = win.requestAnimationFrame(frame);
    const elapsed = Math.max(0, (now - last) / 1000);
    last = now;
    frames += 1;
    if (!paused && (started || override !== null)) {
      const before = sim.getState().tick;
      const events = sim.advance(elapsed, currentInput());
      const after = sim.getState();
      if (after.tick !== before) respawnQueued = false;
      handleEvents(events, now);
      lastState = after;
    } else {
      lastState = sim.getState();
    }
    placeCamera(lastState);
    syncVisuals(lastState, now / 1000);
    lastHud = renderHud(lastState, now);
    renderer.render(scene, camera);
  }
  placeCamera(lastState);
  syncVisuals(lastState, 0);
  lastHud = renderHud(lastState, performance.now());
  rafId = win.requestAnimationFrame(frame);

  function getDebugInfo(): GameViewDebugInfo {
    return {
      running,
      frames,
      ticks: lastState.tick,
      cameraMode,
      muted: isMuted(),
      audioReady: sfx !== null && sfx.ready,
      pointerLocked,
      status: lastState.status,
      hud: lastHud,
      eventCounts: { ...eventCounts },
      meshes: rt.meshes.length,
      drawCalls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
    };
  }

  const scope = win as Window & { __hyperstageGame?: GameDebugHook };
  const hook: GameDebugHook = {
    getState: () => sim.getState(),
    getInfo: getDebugInfo,
    setCameraMode,
    setInput: (input) => {
      override = input;
    },
    respawn: () => {
      respawnQueued = true;
    },
    toggleMute,
  };
  if (rt.exposeDebugHook !== false) scope.__hyperstageGame = hook;

  return {
    canvas,
    simulation: sim,
    getState: () => sim.getState(),
    getDebugInfo,
    getCameraMode: () => cameraMode,
    setCameraMode,
    setInputOverride: (input) => {
      override = input;
    },
    respawn: () => {
      respawnQueued = true;
    },
    toggleMute,
    pause: () => {
      paused = true;
    },
    resume: () => {
      paused = false;
      last = performance.now();
    },
    resize,
    dispose: () => {
      if (!running) return;
      running = false;
      win.cancelAnimationFrame(rafId);
      if (doc.pointerLockElement === canvas) doc.exitPointerLock();
      for (const d of disposers.splice(0).reverse()) d();
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
      renderer.dispose();
      if (scope.__hyperstageGame === hook) delete scope.__hyperstageGame;
    },
  };
}
