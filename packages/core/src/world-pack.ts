/**
 * v3.2 packed game worlds. `GameWorldData.staticTriangles` is a world-space triangle soup (9 numbers
 * per triangle), which for a 2,000-solid level is ~9 MB of JSON. A packed world instead stores each
 * distinct collision shape once (box sizes, terrain height samples or a float64 raw mesh) plus one
 * placement (shape, centre, quaternion) per body, in a compact binary; `unpackGameWorld` rebuilds the
 * soup through `meshKernel`, the same arithmetic core uses, so the result equals `buildGameWorld`
 * exactly. `unpackGameWorld` is self-contained so exporters inline it with `toString()`.
 */
import { buildGameWorld } from "./game-world.js";
import type { BuildGameWorldOptions } from "./game-world.js";
import type { GameDoorData, GameWorldData } from "./game-sim.js";
import { meshKernel } from "./mesh-kernel.js";
import type { MeshKernel } from "./mesh-kernel.js";
import { shapeMeshSource } from "./mesh.js";
import { resolveScene } from "./resolver.js";
import type { ResolvedScene } from "./resolver.js";
import { bodyKindOf } from "./schema.js";
import type { SceneAST } from "./schema.js";

/** A typed-array section of a packed binary (byte offset is 8-byte aligned). */
export interface PackedRange {
  byteOffset: number;
  /** Element count. */
  length: number;
}

export type PackedShape =
  | { type: "box"; size: [number, number, number] }
  /** heights: float64 section, (resolution + 1)^2 samples. */
  | { type: "terrain"; resolution: number; width: number; depth: number; maxHeight: number; heights: PackedRange }
  /** positions: float64 section; indices: uint16 (`wide` false) or uint32 section. */
  | { type: "mesh"; positions: PackedRange; indices: PackedRange; wide: boolean };

export interface PackedPlacement {
  shape: number;
  center: [number, number, number];
  quaternion: [number, number, number, number];
}

export type PackedDoor = Omit<GameDoorData, "triangles"> & { placement: PackedPlacement };

/** `GameWorldData` with the triangle soups replaced by shape placements. */
export interface PackedGameWorld extends Omit<GameWorldData, "staticTriangles" | "doors"> {
  shapes: PackedShape[];
  /** Static / kinematic non-door bodies, in scene order (the order of `staticTriangles`). */
  statics: PackedPlacement[];
  doors: PackedDoor[];
}

export interface GameWorldPack {
  world: PackedGameWorld;
  binary: Uint8Array;
}

/** Growable little-endian section writer with 8-byte aligned sections. */
export class PackWriter {
  private buffer = new ArrayBuffer(1 << 16);
  private view = new DataView(this.buffer);
  private size = 0;

  private reserve(bytes: number): number {
    const start = (this.size + 7) & ~7;
    const end = start + bytes;
    if (end > this.buffer.byteLength) {
      let capacity = this.buffer.byteLength;
      while (capacity < end) capacity *= 2;
      const grown = new ArrayBuffer(capacity);
      new Uint8Array(grown).set(new Uint8Array(this.buffer, 0, this.size));
      this.buffer = grown;
      this.view = new DataView(grown);
    }
    this.size = end;
    return start;
  }

  float64(values: ArrayLike<number>): PackedRange {
    const at = this.reserve(values.length * 8);
    for (let i = 0; i < values.length; i++) this.view.setFloat64(at + i * 8, values[i] ?? 0, true);
    return { byteOffset: at, length: values.length };
  }

  float32(values: ArrayLike<number>): PackedRange {
    const at = this.reserve(values.length * 4);
    for (let i = 0; i < values.length; i++) this.view.setFloat32(at + i * 4, values[i] ?? 0, true);
    return { byteOffset: at, length: values.length };
  }

  uint16(values: ArrayLike<number>): PackedRange {
    const at = this.reserve(values.length * 2);
    for (let i = 0; i < values.length; i++) this.view.setUint16(at + i * 2, values[i] ?? 0, true);
    return { byteOffset: at, length: values.length };
  }

  uint32(values: ArrayLike<number>): PackedRange {
    const at = this.reserve(values.length * 4);
    for (let i = 0; i < values.length; i++) this.view.setUint32(at + i * 4, values[i] ?? 0, true);
    return { byteOffset: at, length: values.length };
  }

  /** Indices as uint16 when every value fits, else uint32. */
  indices(values: ArrayLike<number>): { range: PackedRange; wide: boolean } {
    let max = 0;
    for (let i = 0; i < values.length; i++) max = Math.max(max, values[i] ?? 0);
    return max <= 0xffff ? { range: this.uint16(values), wide: false } : { range: this.uint32(values), wide: true };
  }

  bytes(): Uint8Array {
    return new Uint8Array(this.buffer.slice(0, this.size));
  }
}

/** FNV-1a over the float64 bit patterns and indices of a raw mesh (dedupe key, verified on hit). */
export function rawMeshKey(positions: ArrayLike<number>, indices: ArrayLike<number>): string {
  const f = new Float64Array(1);
  const words = new Uint32Array(f.buffer);
  let h = 0x811c9dc5;
  for (let i = 0; i < positions.length; i++) {
    f[0] = positions[i] ?? 0;
    h = Math.imul(h ^ (words[0] ?? 0), 0x01000193);
    h = Math.imul(h ^ (words[1] ?? 0), 0x01000193);
  }
  for (let i = 0; i < indices.length; i++) h = Math.imul(h ^ (indices[i] ?? 0), 0x01000193);
  return `${positions.length}:${indices.length}:${(h >>> 0).toString(36)}`;
}

function sameValues(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
}

/**
 * Packs the game world of a scene: entity data as `buildGameWorld` builds it, collision geometry as
 * deduplicated shapes plus placements. `decodeGameWorld(pack)` equals `buildGameWorld(scene)`.
 */
export function packGameWorld(input: SceneAST | ResolvedScene, options?: BuildGameWorldOptions): GameWorldPack {
  const resolved = "geometry" in input ? input : resolveScene(input);
  const full = buildGameWorld(resolved, options);
  const segments = { segments: options?.segments ?? 12 };
  const writer = new PackWriter();
  const shapes: PackedShape[] = [];
  const byKey = new Map<string, { index: number; positions: ArrayLike<number>; indices: ArrayLike<number> }[]>();
  const shapeIndex = (g: ResolvedScene["geometry"][number]): number => {
    const source = shapeMeshSource(g.node, segments);
    if (source.type === "box") {
      const key = `box:${source.size.map((v) => (Object.is(v, -0) ? "-0" : String(v))).join(",")}`;
      const hit = byKey.get(key)?.[0];
      if (hit !== undefined) return hit.index;
      shapes.push({ type: "box", size: [source.size[0], source.size[1], source.size[2]] });
      byKey.set(key, [{ index: shapes.length - 1, positions: [], indices: [] }]);
      return shapes.length - 1;
    }
    if (source.type === "terrain") {
      shapes.push({
        type: "terrain",
        resolution: source.resolution,
        width: source.width,
        depth: source.depth,
        maxHeight: source.maxHeight,
        heights: writer.float64(source.heights),
      });
      return shapes.length - 1;
    }
    const { positions, indices } = source.raw;
    const key = rawMeshKey(positions, indices);
    const bucket = byKey.get(key) ?? [];
    for (const entry of bucket) if (sameValues(entry.positions, positions) && sameValues(entry.indices, indices)) return entry.index;
    const packedIndices = writer.indices(indices);
    shapes.push({ type: "mesh", positions: writer.float64(positions), indices: packedIndices.range, wide: packedIndices.wide });
    bucket.push({ index: shapes.length - 1, positions, indices });
    byKey.set(key, bucket);
    return shapes.length - 1;
  };
  const placementOf = (g: ResolvedScene["geometry"][number]): PackedPlacement => ({
    shape: shapeIndex(g),
    center: [g.center[0], g.center[1], g.center[2]],
    quaternion: [g.quaternion[0], g.quaternion[1], g.quaternion[2], g.quaternion[3]],
  });
  const doorNodes = new Set(full.doors.map((d) => d.nodeId));
  const statics: PackedPlacement[] = [];
  const doorPlacements = new Map<string, PackedPlacement>();
  for (const g of resolved.geometry) {
    if (bodyKindOf(g.node) === "dynamic") continue;
    if (doorNodes.has(g.id)) doorPlacements.set(g.id, placementOf(g));
    else statics.push(placementOf(g));
  }
  const doors: PackedDoor[] = full.doors.map((d) => {
    const placement = doorPlacements.get(d.nodeId);
    if (placement === undefined) throw new Error(`door "${d.id}" node "${d.nodeId}" has no collision body`);
    const { triangles: _triangles, ...rest } = d;
    return { ...rest, placement };
  });
  const { staticTriangles: _static, doors: _doors, ...entities } = full;
  return { world: { ...entities, shapes, statics, doors }, binary: writer.bytes() };
}

/**
 * Rebuilds `GameWorldData` from a packed world (self-contained: only its arguments and JS
 * built-ins, so exported runtimes inline it). Pass `meshKernel()` as `kernel`.
 */
export function unpackGameWorld(packed: PackedGameWorld, binary: Uint8Array, kernel: MeshKernel): GameWorldData {
  const copy = (range: PackedRange, bytesPer: number): ArrayBuffer =>
    binary.slice(range.byteOffset, range.byteOffset + range.length * bytesPer).buffer;
  const raws: ({ positions: ArrayLike<number>; indices: ArrayLike<number> } | undefined)[] = [];
  const rawOf = (index: number): { positions: ArrayLike<number>; indices: ArrayLike<number> } => {
    const cached = raws[index];
    if (cached !== undefined) return cached;
    const shape = packed.shapes[index];
    let raw: { positions: ArrayLike<number>; indices: ArrayLike<number> };
    if (shape === undefined) raw = { positions: [], indices: [] };
    else if (shape.type === "box") raw = kernel.boxRaw(shape.size);
    else if (shape.type === "terrain") {
      raw = kernel.terrainRaw(new Float64Array(copy(shape.heights, 8)), shape.resolution, shape.width, shape.depth, shape.maxHeight);
    } else {
      raw = {
        positions: new Float64Array(copy(shape.positions, 8)),
        indices: shape.wide ? new Uint32Array(copy(shape.indices, 4)) : new Uint16Array(copy(shape.indices, 2)),
      };
    }
    raws[index] = raw;
    return raw;
  };
  // World vertices are float32 in core (`TriangleMesh`), so every coordinate goes through fround.
  const soup = (placement: PackedPlacement, out: number[]): void => {
    const raw = rawOf(placement.shape);
    const world = kernel.transformPositions(raw.positions, placement.quaternion, placement.center);
    const indices = raw.indices;
    for (let i = 0; i + 2 < indices.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const v = (indices[i + k] ?? 0) * 3;
        out.push(Math.fround(world[v] ?? 0), Math.fround(world[v + 1] ?? 0), Math.fround(world[v + 2] ?? 0));
      }
    }
  };
  const staticTriangles: number[] = [];
  for (const placement of packed.statics) soup(placement, staticTriangles);
  const doors = packed.doors.map((d) => {
    const triangles: number[] = [];
    soup(d.placement, triangles);
    return {
      id: d.id,
      nodeId: d.nodeId,
      requiredKeys: d.requiredKeys,
      triangles,
      hinge: d.hinge,
      slide: d.slide,
      openSeconds: d.openSeconds,
    };
  });
  return {
    gravity: packed.gravity,
    staticTriangles,
    doors,
    player: packed.player,
    enemies: packed.enemies,
    pickups: packed.pickups,
    checkpoints: packed.checkpoints,
    hazards: packed.hazards,
    goals: packed.goals,
    killPlaneY: packed.killPlaneY,
  };
}

/** `unpackGameWorld` with the core kernel. */
export function decodeGameWorld(pack: GameWorldPack): GameWorldData {
  return unpackGameWorld(pack.world, pack.binary, meshKernel());
}
