# HyperStage

[![CI](https://github.com/kakarot700/hyperstage/actions/workflows/ci.yml/badge.svg)](https://github.com/kakarot700/hyperstage/actions/workflows/ci.yml)
[![Version](https://img.shields.io/badge/version-3.2.0-e64b3c.svg)](package.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-6366f1.svg)](LICENSE)
[![MCP Compatible](https://img.shields.io/badge/MCP-7%20tools-22d3ee.svg)](https://modelcontextprotocol.io)
[![Rapier3D WASM](https://img.shields.io/badge/physics-Rapier3D%20WASM-f59e0b.svg)](https://rapier.rs)
[![Benchmark](https://img.shields.io/badge/spatial%20benchmark-10%2F10-10b981.svg)](benchmarks/BENCHMARK.md)

**v3.2 — a deterministic 3D game engine, physics, robotics and CAD compiler built for AI coding agents, with a DaVinci Resolve-style Studio.**

Agents describe worlds as a typed **SceneAST** (JSON or zero-DOM TSX) and place objects **relationally** with `snapTo` instead of guessing coordinates. HyperStage resolves the anchors, carves CSG solids, simulates joints and motors for 180 ticks in Rapier3D, and returns a **spatial lint report** with a machine-applicable fix for every problem. Clean scenes export to binary glTF (`.glb`), watertight binary STL (`.stl`) for 3D printing, or a standalone playable `.html`.

**New in v3.0:** HyperStage compiles complete, playable 3D action games from one SceneAST. Reusable **prefabs**, seeded **terrain** heightfields, a **player** controller with a blaster, **entities** (patrolling / chasing / turret enemies, health / coin / key pickups, checkpoints, hazards and key-locked doors), a glass **HUD**, procedural **WebAudio** SFX (`@hyperstage/audio`, zero dependencies, no audio files) and a sixth compiler pass, **E06_BROKEN_GAMEPLAY_LOOP**, that proves every enemy stands on real ground and every required key is reachable before the level ships.

**New in v3.1:** the Studio is redesigned as a DaVinci Resolve-style workspace: charcoal panels, a red playhead, and a bottom page bar with **Media · Edit · Nodes · Physics · Deliver** pages (see [Studio](#studio)).

**New in v3.2: big levels.** `generateBigLevel({ seed, scale })` builds deterministic, lint-clean worlds up to 480 m across, and **Preset 8 · Sky Archipelago** is a 400 m level with about 2,000 solids built from it. To handle that size, the linter uses a uniform-grid **broadphase** with allocation-free nav flood and A* (full E01–E06 lint 2.0 s → 1.1 s). The game sim uses an allocation-free **spatial-hash** sphere resolve. The Studio renders static bodies as **instanced** batches, and the exporter ships a **packed world** with deduped geometry and materials (HTML 16.4 MB → 2.1 MB, 2,533 → 99 draw calls). See [Big levels](#big-levels-v32).

![HyperStage Studio Edit page](verification/studio.png)

## Preset 7 · Chrono Citadel — a complete 3D action adventure

| | |
| --- | --- |
| ![Chrono Citadel in Play Mode](verification/preset7-game.png) | ![Chrono Citadel in the editor](verification/preset7-edit.png) |
| **Play Mode** — third-person blaster, objective / score / keys / integrity HUD | **Edit mode** — terrain, CSG temple ruins and prefab instances expanded in the scene tree |

A 100 × 100 m seeded terrain valley, a CSG-carved gate wall and temple shrine on a citadel plateau, 5 `ruined-pillar` and 4 `temple-torch` prefab instances (with their own point lights), 3 patrolling sentinels (one drops a key when defeated), 3 energy keys that unlock a motorized drawbridge over a lava moat, health orbs, chrono coins and a checkpoint. The goal (`citadel-heart`) needs all 3 keys. It lints with 0 diagnostics: E06 confirms the drawbridge opens and 3/3 keys are reachable with the door closed. Open it in Studio (tab 7), or `hyperstage init citadel.scene.json --preset 7 && hyperstage export citadel.scene.json -o citadel.html` for a single-file playable game.

**Controls:** `WASD` move · `Space` jump · `Click` / `E` fire · `R` respawn at the last checkpoint · `M` mute · `C` cycle camera (third-person → first-person → isometric). Audio unlocks on the first input, as browsers require.

## Preset 8 · Sky Archipelago — a 400 m big level

| | |
| --- | --- |
| ![Sky Archipelago exported as a playable game](verification/preset8-game.png) | ![Sky Archipelago in the Studio editor](verification/preset8-edit.png) |
| **Exported game**: the single-file `.html` from the Deliver page, played in a browser | **Edit mode**: 100 districts of plaza isles, colonnades, ruins, towers and key gates, drawn as instanced batches |

A 400 × 400 m highland split into 10 × 10 districts and generated deterministically (`generateBigLevel({ seed: 8, scale: 10 })`). It has terraced plaza isles with stairs and dynamic crates, `ruined-pillar` colonnades, wall ruins and towers, and 12 key gates with sliding doors. In total that is about 2,000 resolved solids and about 300 entities: sentinels, keys, health orbs, coins, checkpoints and hazards. It lints VALID: E06 proves the 10 keys and 12 gates form a solvable progression. Open it in Studio (tab 8), or `hyperstage init sky.scene.json --preset 8 && hyperstage export sky.scene.json -o sky.html` for a playable game of about 2 MB.

## Showcase

| | |
| --- | --- |
| ![Broken tower before auto-fix](verification/preset1-before.png) | ![Castle after auto-fix](verification/preset1-after.png) |
| **1 · Broken Tower** — 2× E01 interpenetration + 1× E02 unstable block | **→ Auto-Fixed Castle** — repaired in 2 passes, 0 errors |
| ![Motorized rover and drawbridge](verification/preset2-rover.png) | ![Playable parkour arena](verification/preset3-parkour.png) |
| **2 · Motorized Rover & Drawbridge** — revolute axles, a pressure-plate trigger lowers the bridge | **3 · Playable Parkour Arena** — voxel A* nav path, WASD + Space |
| ![CSG villa](verification/preset4-villa.png) | ![3D-printable planetary gearset](verification/preset6-gearset.png) |
| **4 · CSG Villa** — doorway and windows carved with `subtract`, walkable | **6 · 3D-Printable Planetary Gearset** — mm-scale CSG, exports a watertight STL |

All screenshots are captured by `node verification/verify-studio.mjs` (headless Chromium, 1440×900 @2x) with zero console or page errors. Preset 5 is a Rube Goldberg Marble Cascade; Preset 7 is shown above.

## Benchmark

Ten spatial authoring tasks, each written once with absolute coordinates (**baseline**) and once with `snapTo` + `autoFixScene` (**HyperStage**). Full table: [benchmarks/BENCHMARK.md](benchmarks/BENCHMARK.md).

| Metric | Baseline | HyperStage |
| --- | --- | --- |
| Pass rate | 0% | **100%** |
| Median worst-contact error | 75 mm | **0 mm** |
| Median compile (parse + snapTo solve) | n/a | **0.202 ms** (budget < 20 ms) |
| Median full lint (6 passes, 180-tick Rapier rollout) | n/a | 2.79 ms |

The baselines are hand-authored to reproduce mistakes agents commonly make with absolute coordinates (forgotten half-extents, sign errors, misaligned joint anchors, occluded cameras, unreachable goals). They are not measured from a live model. Reproduce with `node benchmarks/run-benchmark.mjs`, which writes `benchmarks/results.json` and `benchmarks/BENCHMARK.md`.

## Big levels (v3.2)

Measured with `node benchmarks/big-level.mjs --scale 10 --seed 1 --headless --studio` on a generated 400 m level (2007 solids, 307 entities, 12 key gates). **baseline** is v3.1.0 and **after** is v3.2.0. Raw numbers are in [benchmarks/big-level-results.json](benchmarks/big-level-results.json), and the full table is in [BENCHMARK.md](benchmarks/BENCHMARK.md#big-levels-v32).

| Metric | baseline (v3.1.0) | after (v3.2.0) |
| --- | --- | --- |
| Full lint, E01–E06 | 2040 ms | **1132 ms** |
| E06 gameplay pass | 1441 ms | **516 ms** |
| Autofix (10 diagnostics, 2 passes) | 4935 ms | **2470 ms** |
| Game sim mean / p95 / max per tick | 0.80 / 1.69 / 11.95 ms | **0.78 / 1.33 / 5.97 ms** |
| HTML export size | 16.36 MB | **2.14 MB** |
| Exported game draw calls / triangles | 2533 / 252.7k | **99 / 77.7k** |
| Exported game fps / first tick (headless) | 2.24 fps / 1556 ms | **4.62 fps / 38 ms** |
| Studio Play Mode draw calls / fps (headless) | 1846 / 3.87 fps | **105 / 6.99 fps** |
| Studio edit draw calls / fps (headless) | 1497 / 4.39 fps | 479 / 3.99 fps (fps unchanged within noise) |
| Console errors | 0 | **0** |

FPS comes from headless Chromium on SwiftShader, a CPU rasteriser, in a single run, so it is noisy and not representative of a real GPU.

**Honest limits:**
- **No chunk streaming.** The whole level stays in memory and is inlined in the export.
- **No multi-scene levels.** One SceneAST is one level.
- **Studio edit fps is unchanged** at about 4 fps headless. Draw calls fell 68 %, but SwiftShader is limited by fill rate and bloom.
- **Breaking change** for code that reads `ExportedMesh`: per-mesh buffer ranges and material fields became `geometry` / `material` indices into `BakedMeshes.geometries` / `BakedMeshes.materials`.

## Quick start

Requires Node 22 (≥ 20 works) and pnpm 10 (`corepack enable` picks up the pinned version).

```bash
git clone https://github.com/kakarot700/hyperstage.git && cd hyperstage
pnpm install
pnpm typecheck && pnpm test && pnpm build

# CLI (after build)
node packages/cli/bin/hyperstage.js init castle.scene.json --preset 1
node packages/cli/bin/hyperstage.js lint castle.scene.json            # exit 1: 2x E01 + 1x E02
node packages/cli/bin/hyperstage.js lint castle.scene.json --fix       # repairs in 2 passes, exit 0
node packages/cli/bin/hyperstage.js sim castle.scene.json --ticks 180
node packages/cli/bin/hyperstage.js export castle.scene.json -o castle.html
node packages/cli/bin/hyperstage.js init gears.scene.json --preset 6
node packages/cli/bin/hyperstage.js export gears.scene.json -o gears.stl   # format inferred, or --format stl
node packages/cli/bin/hyperstage.js export gears.scene.json --format glb -o gears.glb
node packages/cli/bin/hyperstage.js init citadel.scene.json --preset 7
node packages/cli/bin/hyperstage.js lint citadel.scene.json             # E01–E06, exit 0
node packages/cli/bin/hyperstage.js export citadel.scene.json -o citadel.html  # playable game + inlined audio
node packages/cli/bin/hyperstage.js init sky.scene.json --preset 8         # Sky Archipelago, 400 m big level
node packages/cli/bin/hyperstage.js lint sky.scene.json                    # ~2,000 solids, E01–E06 in about 1 s
node packages/cli/bin/hyperstage.js export sky.scene.json -o sky.html      # packed world, about 2 MB
node packages/cli/bin/hyperstage.js lint rover.scene.tsx --fix         # TSX works; writes rover.scene.fixed.json
node packages/cli/bin/hyperstage.js skills install --target .

# Studio
pnpm --filter @hyperstage/studio dev        # http://localhost:5173
pnpm --filter @hyperstage/studio build && pnpm --filter @hyperstage/studio preview   # http://localhost:4173
```

## Architecture

```mermaid
flowchart LR
  A["Agent<br/>(Claude Code · OpenHands · Cursor)"] -->|SceneAST JSON / TSX| M["@hyperstage/mcp-server<br/>7 MCP tools"]
  A -->|files| C["@hyperstage/cli<br/>init · lint · sim · export"]
  M --> CORE
  C --> CORE
  S["apps/studio<br/>Resolve-style IDE + Play Mode"] --> CORE
  subgraph CORE["@hyperstage/core"]
    P["Zod v4 schema<br/>+ JSX runtime"] --> PF["prefab expansion"]
    PF --> R["Kahn snapTo resolver"]
    R --> G["shapes · mesh · CSG · terrain<br/>PBR material presets"]
    G --> X["exporters<br/>.glb · .stl"]
    G --> GS["game world + deterministic<br/>game sim (1/60 s)"]
  end
  CORE --> L
  subgraph L["@hyperstage/spatial-linter"]
    L1["E01 SAT / mesh / terrain overlap"] --> L2["E02 + E05 Rapier rollout<br/>joints · motors · triggers · heightfield"]
    L2 --> L3["E03 camera rays"] --> L4["E04 voxel A* navmesh<br/>+ door/key progression"]
    L4 --> L6["E06 gameplay loop"]
    L6 --> F["auto-fixer (≤ 5 passes)"]
  end
  M --> H["HTML exporter<br/>player · playable game"]
  M --> GV["game view<br/>three.js entities · HUD · input"]
  AU["@hyperstage/audio<br/>procedural WebAudio SFX"] --> GV
  GV --> H
  GV --> S
```

```
hyperstage/
├── packages/core            SceneAST schema (Zod v4), JSX runtime, prefabs, terrain, snapTo resolver, CSG, materials, game sim, .glb/.stl exporters, 7 presets
├── packages/spatial-linter  E01–E06 passes, 180-tick Rapier rollout (joints, triggers, terrain heightfield), door/key progression, auto-fixer
├── packages/mcp-server      stdio MCP server (7 tools), HTML player / playable-game exporter, shared game view
├── packages/audio           zero-dependency procedural WebAudio SFX engine + offline renderer
├── packages/cli             `hyperstage` CLI: init · lint · sim · export · skills install
├── packages/skills          3 SKILL.md packs for agents
├── apps/studio              Vite + React + three.js studio with Play Mode
├── benchmarks/              10-task spatial benchmark
└── verification/            headless Studio verification + screenshots
```

## SceneAST

```ts
type SceneNode =
  | { kind: "box"; id; size: Vec3; position?; rotationDeg?; snapTo?; material?; physics? }
  | { kind: "sphere"; id; radius; ... }
  | { kind: "cylinder"; id; radiusTop; radiusBottom; height; ... }
  | { kind: "ramp"; id; size: [length, thickness, width]; angleDeg; ... }
  | { kind: "capsule"; id; radius; height; ... }                          // v2
  | { kind: "torus"; id; radius; tube; ... }                              // v2
  | { kind: "gltf"; id; url; scale?; fallbackSize: Vec3; ... }            // v2: bounds only, never fetched
  | { kind: "csg"; id; operation: "union" | "subtract" | "intersect"; base: GeometrySpec; tool: GeometrySpec; ... } // v2
  | { kind: "terrain"; id; size: [width, maxHeight, depth]; seed; roughness: 0..1; resolution?: 4..128; position; physics: static } // v3
  | { kind: "instance"; id; prefab; position?; rotationDeg?; snapTo?; overrides?: Record<childId, { material?; physics? }> } // v3
  | { kind: "camera"; id; position; target; fov?; isHero? }
  | { kind: "light"; id; position; intensity; color?; castShadow? }
  | { kind: "spawn"; id; position }
  | { kind: "goal"; id; position; radius; requiredKeys? };              // requiredKeys: v3

interface SceneAST {
  name; gravity; skyColor; nodes: SceneNode[];
  joints?: JointSpec[];     // v2: fixed | revolute | prismatic | spherical
  triggers?: TriggerSpec[]; // v2: enable_motor | unlock_goal | impulse
  prefabs?: Record<string, SceneNode[]>; // v3: geometry + light children
  player?: PlayerSpec;                   // v3
  entities?: GameEntitySpec[];           // v3
}
```

`snapTo: { target, face, align?, offset? }` places a node flush against a face of its target (top +Y, bottom −Y, north −Z, south +Z, east +X, west −X) at exactly 0.000 m contact. The resolver topologically sorts anchors with Kahn's algorithm and throws `AnchorCycleError` with the exact path (`A -> B -> A`).

**Materials** take a preset name (`brushed-metal`, `anodized-dark`, `frosted-glass`, `matte-concrete`, `warm-oak`, `emissive-cyan`, `emissive-amber`, `ceramic-white`) or a custom `{ color, roughness, metalness, opacity, emissive, emissiveIntensity }` object.

**Joints** connect two geometry nodes with body-local anchors `anchorA` / `anchorB`, which must coincide in the rest pose. Revolute and prismatic joints take an `axis` (bodyA frame), limits (`limitsDeg` / `limits`) and an optional motor (`motorVelocity`, `motorMaxForce`). **Triggers** fire once when a dynamic body enters `onEnterNodeId`.

```json
{
  "joints": [
    { "id": "bridge-hinge", "type": "revolute", "bodyA": "far-bank", "bodyB": "drawbridge",
      "anchorA": [0, 0.25, 3], "anchorB": [0, -1.501, 0.1], "axis": [1, 0, 0], "limitsDeg": [0, 90],
      "motorVelocity": 1.6, "motorMaxForce": 400 }
  ],
  "triggers": [
    { "id": "plate-lowers-bridge", "onEnterNodeId": "pressure-plate", "action": "enable_motor", "targetId": "bridge-hinge" }
  ]
}
```

TSX works too (`"jsxImportSource": "@hyperstage/core"`):

```tsx
const scene = compileJsx(
  <scene name="crates">
    <box id="ground" size={[10, 0.5, 10]} position={[0, -0.25, 0]} material="matte-concrete" />
    <box id="crate" size={[1, 1, 1]} snapTo={{ target: "ground", face: "top" }} material="warm-oak" physics={{ body: "dynamic" }} />
  </scene>,
);
```

### Gameplay (v3)

- **Prefabs + instances.** `prefabs` holds reusable node groups; an `instance` node stamps one out at its `position` / `rotationDeg` (or `snapTo`, which snaps the prefab's first geometry child). Expanded ids are `<instanceId>.<childId>` and are valid targets for `snapTo`, joints, triggers and doors. `overrides` swaps a child's material or physics.
- **Terrain.** `kind: "terrain"` is a deterministic seeded fBm heightfield (`size: [width, maxHeight, depth]`, `seed`, `roughness`, `resolution` cells per side, default 32). It meshes as a closed solid, collides as a Rapier heightfield and is walkable by the navigator. `position` is the bounding-box centre; it must be static and unrotated.
- **Player.** `player: { spawnId, speed, jumpImpulse, maxHp, cameraMode: "third-person" | "first-person" | "isometric", weapon?: { cooldownMs, damage, projectileSpeed }, radius?, height? }`.
- **Entities.** `enemy` (`behavior: "patrol" | "chase" | "turret"`, `patrolRadius`, `aggroRadius`, `speed`, `maxHp`, `damage`, `dropItemId?`, `radius?`), `pickup` (`item: "health" | "coin" | "key"`, `value?`), `checkpoint` (`radius`), `hazard` (`size`, `damagePerSecond`) and `door` (`nodeId` of a static node whose authored pose is closed, `requiredKeys`, `hinge?: { pivot, axis, angleDeg }`, `slide?`, `openSeconds?`).
- **requiredKeys.** Doors and goals can demand a number of keys. The schema rejects a level whose key pickups can't cover the largest requirement, and E06 checks that enough of them are actually reachable.
- The game runs on a fixed 1/60 s deterministic simulation (sphere-vs-triangle character controller, enemy AI, projectiles) shared by Studio Play Mode and the exported `.html`.

```json
{
  "name": "Key Vault",
  "gravity": [0, -9.81, 0],
  "skyColor": "#0b0d12",
  "prefabs": {
    "torch": [
      { "id": "post", "kind": "cylinder", "radiusTop": 0.12, "radiusBottom": 0.15, "height": 1.6, "position": [0, 0.8, 0], "material": "warm-oak", "physics": { "body": "static" } },
      { "id": "glow", "kind": "light", "position": [0, 2, 0], "intensity": 1.5, "color": "#ffb347" }
    ]
  },
  "nodes": [
    { "id": "hills", "kind": "terrain", "size": [40, 1.5, 40], "seed": 7, "roughness": 0.35, "position": [0, 0, 0], "physics": { "body": "static" } },
    { "id": "torch-a", "kind": "instance", "prefab": "torch", "snapTo": { "target": "hills", "face": "top", "offset": [4, 0, 4] } },
    { "id": "spawn", "kind": "spawn", "position": [0, 1, 12] },
    { "id": "vault", "kind": "goal", "position": [0, 1, -12], "radius": 1.5, "requiredKeys": 1 },
    { "id": "sun", "kind": "light", "position": [10, 20, 10], "intensity": 2.5, "castShadow": true },
    { "id": "cam", "kind": "camera", "position": [0, 14, 26], "target": [0, 1, 0], "isHero": true }
  ],
  "player": { "spawnId": "spawn", "speed": 6, "jumpImpulse": 6.5, "maxHp": 100, "cameraMode": "third-person",
              "weapon": { "cooldownMs": 250, "damage": 25, "projectileSpeed": 30 } },
  "entities": [
    { "kind": "enemy", "id": "sentinel", "position": [6, 1.5, 0], "behavior": "patrol", "patrolRadius": 4,
      "aggroRadius": 9, "speed": 2.5, "maxHp": 50, "damage": 10, "dropItemId": "vault-key" },
    { "kind": "pickup", "id": "vault-key", "item": "key", "position": [6, 1.5, 0] },
    { "kind": "pickup", "id": "medkit", "item": "health", "position": [-5, 1, 4] }
  ]
}
```

This scene lints `valid: true` with no diagnostics: the sentinel drops `vault-key`, E06 counts it reachable, and the key-gated goal is open to navigation.

**Backward compatibility:** every v1.0 and v2.0 SceneAST JSON and TSX scene parses, lints and renders unchanged; scenes with no prefabs come out of the resolver as the same object, and the gameplay fields are all optional. The v1 presets remain available via `getPreset` (marble cascade, arch interior, cradle and dominoes).

## Spatial linter

| Code | Pass | Method | Rule | Auto-fix |
| --- | --- | --- | --- | --- |
| `E01_INTERPENETRATION` | `passOverlap` | OBB SAT, then triangle-mesh tests for capsules, tori and CSG | penetration > 2 mm | translate the dynamic/child body along the MTV (keeps `snapTo`) |
| `E02_UNSTABLE_PHYSICS` | `passPhysics` | Rapier3D, dt 1/60, 180 ticks, joints, motors and per-frame triggers | y < −15, drift > 0.5 m, tilt > 45° without `allowTip` (articulated bodies excluded) | `snapTo` the nearest surface beneath |
| `E03_CAMERA_OCCLUSION` | `passCamera` | 5×5 ray grid against meshes | > 40% of rays blocked | elevate the camera |
| `E04_UNREACHABLE_GOAL` | `passNavmesh` | 0.25 m voxels over real CSG openings, 1.5 m clearance, A* with 0.5 m steps and 2.0 m jumps | no path, or goal still locked by a trigger | move the goal to the closest reachable point |
| `E05_BROKEN_JOINT` | `passJoints` | world-space anchor separation, rest pose and rollout | > 0.15 m | `suggestedJointFix` with aligned anchors |
| `E06_BROKEN_GAMEPLAY_LOOP` | `passGameplay` | door/key progression floods on the nav grid (doors start closed, open when enough keys are reachable), enemy sphere contact tests, ground ray | player `maxHp` ≤ 0, enemy embedded > 1 cm, no ground within 4 m, enemies overlapping, too few keys for a door or goal, unreachable key | `suggestedEntityFix`: lift / move the enemy, push overlapping enemies apart, move the key next to a reachable cell |

The six passes run in this order, and `autoFixScene` repairs in priority order E01 → E05 → E02 → E06 → E03 → E04. With E01 there are two v3 rules: static or kinematic bodies resting on terrain are exempt, and dynamic bodies are measured against the real terrain surface.

`lintScene` returns `{ valid, elapsedMs, diagnostics, frames (180 FrameSnapshots), navPath, telemetry, notes, gameplay? }`; `gameplay` (`openedDoors`, `reachableKeys`, `unreachableKeys`, `keysAvailable`, `keysRequired`) is present when the scene has a player or entities. `elapsedMs` excludes the one-time Rapier WASM init.

## MCP server

`node packages/mcp-server/bin/hyperstage-mcp.js` (stdio, server version 3.2.0). Tools:

1. `hyperstage_compile_and_lint({ sceneJson })` — E01–E06 report (plus the `gameplay` summary for game scenes)
2. `hyperstage_inspect_bounds({ sceneJson })`
3. `hyperstage_simulate_physics({ sceneJson, ticks })`
4. `hyperstage_test_playability({ sceneJson })`
5. `hyperstage_export_html({ sceneJson, title? })` — interactive player (timeline playback, WASD + Space, camera presets); scenes with a `player` export as a single-file playable game with HUD and inlined audio
6. `hyperstage_export_cad({ sceneJson, format: "glb" | "stl" })` — base64 binary glTF 2.0 or watertight binary STL
7. `hyperstage_get_examples({ category?: "game" | "robotics" | "architecture" | "cad" })` — verified, lint-clean starter scenes, including every preset (1–8)

Example: `hyperstage_get_examples({ category: "game" })` returns Chrono Citadel (preset 7) and Sky Archipelago (preset 8, id `sky-archipelago`) with the other game scenes. Pass the Sky Archipelago `sceneJson` to `hyperstage_compile_and_lint` (VALID, 12 gates / 10 keys in the `gameplay` summary), then to `hyperstage_export_html` for a playable big level of about 2 MB.

Every result comes back as `content[0].text` (JSON) and `structuredContent`; domain errors (invalid JSON, schema issues, anchor cycles) come back as `isError: true`. Only JSON-RPC frames go to stdout; logs go to stderr.

Build first (`pnpm build`), then point your agent at the stdio entry point. Replace `/abs/path/hyperstage` with your clone's absolute path.

**Claude Code**

```bash
claude mcp add hyperstage -- node /abs/path/hyperstage/packages/mcp-server/bin/hyperstage-mcp.js
```

or commit a project-scoped `.mcp.json`:

```json
{
  "mcpServers": {
    "hyperstage": {
      "command": "node",
      "args": ["/abs/path/hyperstage/packages/mcp-server/bin/hyperstage-mcp.js"]
    }
  }
}
```

**OpenHands** — `config.toml`:

```toml
[mcp]
stdio_servers = [
  { name = "hyperstage", command = "node", args = ["/abs/path/hyperstage/packages/mcp-server/bin/hyperstage-mcp.js"] }
]
```

**Cursor** — `.cursor/mcp.json` in the project (or `~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "hyperstage": {
      "command": "node",
      "args": ["/abs/path/hyperstage/packages/mcp-server/bin/hyperstage-mcp.js"]
    }
  }
}
```

## Studio

A DaVinci Resolve-style workspace built on three.js (procedural room-environment lighting, fog, UnrealBloom → ACES filmic tone mapping, PCF shadows and PBR material presets). It follows Resolve's look and layout: charcoal panels (`#1f1f22` / `#28282b` / `#313135`) with thin `#0d0d0f` separators, muted grey 11–12 px text, uppercase panel headers, 2 px controls and a single orange-red accent (`#e64b3c`) for the playhead and active states. It uses no Blackmagic logos, icons or assets: every icon is an inline SVG drawn for HyperStage.

- **Top bar:** panel toggles on the left (Scene Tree, DSL, Nodes, Inspector, Diagnostics), the project name `HyperStage — <scene>` in the center, and **AI Generate** and **Commands** (`Ctrl K`) on the right.
- **Page bar** at the bottom: centered icon and label tabs, the HyperStage 3.2 mark on the left, and home and settings on the right. `Shift+2/4/5/6/8` switch pages, matching Resolve's shortcuts.

| | |
| --- | --- |
| ![Media page](verification/resolve-media.png) | ![Edit page](verification/resolve-edit.png) |
| **Media**: the 8 presets as thumbnail clips in bins (front-elevation silhouettes drawn from the resolved geometry), with clip metadata and a **JSON import**. Clicking a clip loads it and opens Edit. | **Edit**: scene tree and the syntax-highlighted Scene DSL on the left, the viewer in the center, the Inspector and Diagnostics on the right, and the timeline below. |
| ![Nodes page](verification/resolve-nodes.png) | ![Physics page](verification/resolve-physics.png) |
| **Nodes**: a read-only, Fusion-style SVG node graph of the scene. It draws solids, CSG with its base/tool operands, terrain, prefabs → instances, entities and the player, with wires for snapTo, CSG operands, joints, triggers, doors, drops and the spawn. Drag to pan, scroll to zoom, click a node to select it. | **Physics** (the Color page analogue): the E01–E06 checks, the diagnostics list with one-click **Auto-Fix**, and four SVG scopes: per-pass ms, awake bodies over the rollout (with the playhead), body counts and diagnostics per code. |
| ![Deliver page](verification/resolve-deliver.png) | |
| **Deliver**: render settings (`.html` / `.glb` / `.stl`, file name, the **Playable game** flag for scenes with a player), a front-elevation output preview, **Quick Export**, and a render queue with per-job status and output size. **Render All** renders the queued jobs. | |

**Viewer.** The header shows the scene name, the viewer zoom against a 1920×1080 timeline, a **Proxy** toggle (Play Mode renders at 0.75× pixel ratio), the X-Ray / Trails / NavPath overlays and lint stats. Under it is the transport (⏮ ◀ ■ ▶ ⏭ loop), a Resolve-style timecode (`00:00:02:14`, 60 fps) and the Play Mode toggle.

**Timeline.** A time ruler and a red playhead line with its handle sit above three tracks:
- **V1** "Physics rollout": the 180-frame clip, with the awake-bodies curve as its thumbnail strip.
- **A1** "SFX": impact and trigger events from the rollout.
- **M**: clickable collision markers.

Speeds run 0.25× to 2×.

**Inspector.** Rows are dense: label on the left, value on the right, and X/Y/Z cells for vectors. The frame field is drag-to-scrub.

Presets: 1 Broken Tower → Auto-Fixed Castle · 2 Motorized Rover & Drawbridge · 3 Playable Parkour Arena · 4 CSG Villa · 5 Rube Goldberg Marble Cascade · 6 3D-Printable Planetary Gearset · 7 Chrono Citadel · 8 Sky Archipelago (400 m big level). Digits `1`–`8` load them from any page.

**Play Mode.** For a scene with a `player`, **PLAY GAME** (in the transport bar) mounts the same game view the HTML exporter ships (entities, HUD, input, audio) over the viewer. `Esc` or **EXIT PLAY** returns to the editor. Scenes with only a `spawn` keep the v2 walk-through. Prefab instances appear in the scene tree with their expanded children one level deeper. The BYOK Gemini/Mistral generator (**AI Generate**, or the gear icon) runs Generate → Lint → Auto-Repair and keeps the key in `localStorage`.

## Audio

`@hyperstage/audio` is a zero-dependency procedural SFX engine. Each sound (`jump`, `land`, `shoot`, `hit`, `enemyDefeat`, `pickup`, `doorUnlock`, `victory`, `gameOver`) is data: oscillator / noise layers with pitch sweeps, envelopes and filters, synthesized live by WebAudio, so there are no audio files. `createSfxEngine()` unlocks on the first user input and `M` toggles mute. A pure-JS offline renderer (`renderSound`) produces the same signal in Node, which is how the tests check duration, peak level and silence without a browser.

## Agent skills

`hyperstage skills install` copies three packs (world builder, spatial debug, physics sim) to `.hark/skills/`, `.openhands/skills/`, `.claude/skills/` and `.cursor/rules/*.mdc` (already installed in this repo).

## Verification

```bash
node verification/verify-studio.mjs
```

The script builds the studio, serves `vite preview` on port 4173 and drives it with headless Chromium at 1440×900 @2x: the Resolve shell (title, page tabs, panel toggles, timecode), the Physics page on the broken Preset 1, Preset 1 before and after Auto-Fix, timeline scrub and play, the Media page, presets 2–7 loaded from Media and each linting VALID, the Edit page (tracks, red playhead, transport, inspector) and the Nodes page (CSG operand wires, click-to-select), then Preset 7 in Play Mode (sim ticks, W walks, E fires, HUD visible, zero console errors, clean exit), and the Deliver page: the playable `.html` export, `.glb` / `.stl` downloads and a Render All queue. Last, Preset 8 (Sky Archipelago) loads from Media, lints VALID and renders a non-blank edit view (`preset8-edit.png`). Its Deliver `.html` export is checked to be under 6 MB, then opened standalone, where the sim must tick and the canvas must be non-blank with zero console errors (`preset8-game.png`). It writes the screenshots above plus `verification/verification-log.txt`, and exits non-zero on any console error, page error or failed check.

Full green gate (the same steps CI runs on Node 22):

```bash
pnpm install && pnpm typecheck && pnpm test && pnpm build && node benchmarks/run-benchmark.mjs && node verification/verify-studio.mjs
```

## License

MIT
