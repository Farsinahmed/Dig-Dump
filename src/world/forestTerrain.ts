import {
  BoundingBox,
  Color,
  Entity,
  GraphicsDevice,
  Mesh,
  MeshInstance,
  PRIMITIVE_TRIANGLES,
  StandardMaterial,
  Vec3,
} from 'playcanvas';
import type {
  ModifiedTerrainChunkRecord,
  ProtectedFootprint,
  RaycastHit,
  TerrainStats,
  TerrainSurface,
} from './terrainTypes';

export const FOREST_WORLD_SIZE = 2400;
export const FOREST_HALF_SIZE = 1200;
export const FOREST_CELL_SIZE = 2.0;
export const FOREST_CHUNK_CELLS = 24; // 48m x 48m chunks
export const FOREST_CHUNK_WORLD = FOREST_CELL_SIZE * FOREST_CHUNK_CELLS; // 48m
export const FOREST_CHUNKS_PER_SIDE = Math.round(FOREST_WORLD_SIZE / FOREST_CHUNK_WORLD); // 50
export const FOREST_STREAM_RADIUS = 2; // 5x5 = 25 active streamed chunks (240m x 240m)
export const FOREST_WATER_LEVEL = -0.35;

export interface BridgeBounds {
  x: number;
  z: number;
  halfX: number;
  halfZ: number;
  deckY: number;
}

export const FOREST_BRIDGE: BridgeBounds = {
  x: 76,
  z: 0,
  halfX: 16.5,
  halfZ: 3.6,
  deckY: 2.35,
};

export const FOREST_FORD_CENTER = { x: 0, z: -72 }; // X evaluated via getRiverCenterX(-72)

const NEIGHBOR_DX = [-1, 1, 0, 0, -1, 1, -1, 1] as const;
const NEIGHBOR_DZ = [0, 0, -1, 1, -1, -1, 1, 1] as const;
const NEIGHBOR_DIST = [1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2] as const;

// Rich sunlit forest colors (grass greens, clearing dirt, terracotta dug soil, mossy boulders)
const COLOR_GRASS_LUSH = new Color().fromString('#55A645');
const COLOR_GRASS_HIGH = new Color().fromString('#70B54B');
const COLOR_CLEARING = new Color().fromString('#DF964A');
const COLOR_BANK_GRAVEL = new Color().fromString('#C78446');
const COLOR_DUG = new Color().fromString('#9E3F18');
const COLOR_LOOSE = new Color().fromString('#CC6B28');
const COLOR_ROCK = new Color().fromString('#8A7A6E');

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function lerpColorBytes(
  a: Color,
  b: Color,
  t: number,
  out: Uint8Array,
  offset: number,
): void {
  const k = clamp(t, 0, 1);
  out[offset] = Math.round((a.r + (b.r - a.r) * k) * 255);
  out[offset + 1] = Math.round((a.g + (b.g - a.g) * k) * 255);
  out[offset + 2] = Math.round((a.b + (b.b - a.b) * k) * 255);
  out[offset + 3] = 255;
}

function isPointInFootprint(x: number, z: number, fp: ProtectedFootprint): boolean {
  if (fp.kind === 'circle') {
    const dx = x - fp.x;
    const dz = z - fp.z;
    return dx * dx + dz * dz <= fp.radius * fp.radius;
  }
  const dx = x - fp.x;
  const dz = z - fp.z;
  const cos = Math.cos(-fp.yawRad);
  const sin = Math.sin(-fp.yawRad);
  const lx = dx * cos - dz * sin;
  const lz = dx * sin + dz * cos;
  return Math.abs(lx) <= fp.halfWidth && Math.abs(lz) <= fp.halfLength;
}

function isCellProtected(x: number, z: number, footprints: readonly ProtectedFootprint[]): boolean {
  for (let i = 0; i < footprints.length; i++) {
    if (isPointInFootprint(x, z, footprints[i])) return true;
  }
  return false;
}

export function getRiverCenterX(z: number): number {
  return 76 + Math.sin(z * 0.0065) * 85 + (Math.cos(z * 0.017) - 1) * 24;
}

export interface ProceduralSample {
  base: number;
  loose: number;
  diggable: boolean;
  clearingFactor: number;
  riverDist: number;
  meadowFactor: number;
}

/**
 * Deterministic 2.4 km x 2.4 km forest landscape height/biome sampler.
 * Generates rolling hills, meadow clearings, the construction base clearing at (0, 0),
 * winding river channel at x = getRiverCenterX(z), shallow ford crossing at z = -72,
 * and smooth bridge approaches at (76, 0).
 */
export function sampleProceduralForest(x: number, z: number): ProceduralSample {
  const rx = getRiverCenterX(z);
  const riverDist = Math.abs(x - rx);

  // Rolling forest hills (up to ~22m outside river valley & clearings)
  const hillMacro =
    Math.sin(x * 0.0072 + 0.4) * Math.cos(z * 0.0068 - 0.2) * 11.5 +
    Math.cos(x * 0.0041 - z * 0.0049) * 8.5;
  const hillMid =
    Math.sin(x * 0.022 + z * 0.019) * 3.4 +
    Math.cos(x * 0.038 - z * 0.031) * 1.4;
  let hill = Math.max(0, hillMacro + hillMid + 4.0);

  // Construction clearing centered near (0, 0) + approach lane to bridge at (76, 0)
  const baseDist = Math.hypot(x, z);
  const clearingFactor = 1 - smoothstep(26, 46, baseDist);

  // Secondary scattered clearings across the 2.4 km world
  const mCell = Math.sin(x * 0.014) * Math.cos(z * 0.014);
  const meadowFactor = clamp(smoothstep(0.62, 0.9, mCell) * (1 - clearingFactor), 0, 1);

  // Bridge East & West approach ramps at z = 0
  const laneDistZ = Math.abs(z);
  const inBridgeLaneZ = 1 - smoothstep(3.0, 7.5, laneDistZ);
  const westRamp =
    inBridgeLaneZ * (1 - smoothstep(22, 54, Math.abs(x - 34)));
  const eastRamp =
    inBridgeLaneZ * (1 - smoothstep(6, 22, Math.abs(x - 102)));

  // Flatten river valley & blend banks smoothly
  const valleyMask = 1 - smoothstep(14, 48, riverDist);
  hill *= 1 - Math.max(clearingFactor, valleyMask * 0.92, meadowFactor * 0.7);

  let base = 0.25 + hill;

  // Carve winding riverbed & shallow gravel ford crossing at z = -72
  const fordFactor = 1 - smoothstep(7, 16, Math.abs(z - FOREST_FORD_CENTER.z));
  const riverCarve = 1 - smoothstep(5.5, 16.5, riverDist);
  const bedDepth = -2.35 * (1 - fordFactor) + -0.68 * fordFactor;
  base = base * (1 - riverCarve) + bedDepth * riverCarve;

  // Construction yard flat leveling (y = 0.25)
  base = base * (1 - clearingFactor) + 0.25 * clearingFactor;

  // Ramp approaches right up to timber bridge edges (x = 59.5 & x = 92.5)
  const westRampFactor = clamp(
    inBridgeLaneZ * smoothstep(42, 59.5, x) * (1 - smoothstep(59.6, 62, x)),
    0,
    1,
  );
  const eastRampFactor = clamp(
    inBridgeLaneZ * (1 - smoothstep(92.5, 110, x)) * smoothstep(90, 92.4, x),
    0,
    1,
  );
  const rampSum = westRampFactor + eastRampFactor;
  if (rampSum > 0.001) {
    base = Math.max(base, rampSum * FOREST_BRIDGE.deckY);
  }
  if (westRamp > 0.2 && x >= 30 && x <= 59.5 && riverDist > 16.5) {
    const rT = clamp((x - 38) / (59.5 - 38), 0, 1);
    const desiredR = 0.25 + rT * (FOREST_BRIDGE.deckY - 0.25);
    base = base * (1 - inBridgeLaneZ * 0.85) + desiredR * (inBridgeLaneZ * 0.85);
  }
  if (eastRamp > 0.2 && x >= 92.5 && x <= 114 && riverDist > 16.5) {
    const rT = clamp((114 - x) / (114 - 92.5), 0, 1);
    const desiredR = 0.25 + rT * (FOREST_BRIDGE.deckY - 0.25);
    base = base * (1 - inBridgeLaneZ * 0.85) + desiredR * (inBridgeLaneZ * 0.85);
  }

  // Pre-placed loose topsoil stockpile mound near edge of clearing (-14, 14) for immediate digging
  const moundDist = Math.hypot(x + 14, z - 14);
  const loose = moundDist < 9.5 ? (1 - smoothstep(2.5, 9.5, moundDist)) * 1.65 : 0;

  // Keep bridge abutments solid (non-diggable directly under bridge piers)
  const nearBridgeAbutment =
    Math.abs(z) < 7 && (Math.abs(x - 59.5) < 4.5 || Math.abs(x - 92.5) < 4.5);

  return {
    base,
    loose,
    diggable: !nearBridgeAbutment && riverDist > 13,
    clearingFactor,
    riverDist,
    meadowFactor,
  };
}

interface SparseChunkData {
  cx: number;
  cz: number;
  key: string;
  base: Float32Array;
  loose: Float32Array;
  initialBase: Float32Array;
  diggable: Uint8Array;
  dirtyMesh: boolean;
}

interface PooledChunkMesh {
  assignedKey: string | null;
  cx: number;
  cz: number;
  mesh: Mesh;
  entity: Entity;
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  colors: Uint8Array;
}

/**
 * Streamed 2.4 km x 2.4 km (~6 km²) deformable forest terrain with sparse chunk storage,
 * two-layer volume conservation, rolling hills, clearings, river, ford, bridge deck,
 * and distant low-draw-call horizon skirt.
 */
export class ForestTerrain implements TerrainSurface {
  readonly worldSize = FOREST_WORLD_SIZE;
  readonly halfSize = FOREST_HALF_SIZE;
  readonly cellSize = FOREST_CELL_SIZE;
  readonly cellArea = FOREST_CELL_SIZE * FOREST_CELL_SIZE;
  readonly chunkCells = FOREST_CHUNK_CELLS;
  readonly vertsPerChunkSide = FOREST_CHUNK_CELLS + 1;
  readonly chunkCountPerSide = FOREST_CHUNKS_PER_SIDE;
  readonly angleOfReposeSlope = 0.72;
  readonly maxDigDepth = 5.0;
  readonly maxPileHeight = 7.0;

  private readonly modifiedChunks = new Map<string, SparseChunkData>();
  private readonly chunkPool: PooledChunkMesh[] = [];
  private readonly rootEntity: Entity | null;
  private readonly horizonEntity: Entity | null = null;
  private readonly device: GraphicsDevice | null;

  private streamCenterCx = Math.floor(FOREST_HALF_SIZE / FOREST_CHUNK_WORLD);
  private streamCenterCz = Math.floor(FOREST_HALF_SIZE / FOREST_CHUNK_WORLD);
  private lastRebuildMs = 0;
  private lastDirtyChunks = 0;

  private readonly normalScratch = new Vec3();
  private readonly relaxExcesses = new Float64Array(8);
  private readonly relaxNeighborIds: Array<{ key: string; ix: number; iz: number } | null> =
    new Array(8).fill(null);
  private readonly relaxNeighborCaps = new Float64Array(8);

  constructor(device: GraphicsDevice | null = null, material: StandardMaterial | null = null) {
    this.device = device;
    this.rootEntity = device ? new Entity('ForestTerrainRoot') : null;

    if (device && material && this.rootEntity) {
      this.initChunkPool(device, material);
      this.horizonEntity = this.buildHorizonSkirt(device, material);
      this.rootEntity.addChild(this.horizonEntity);
      this.rebuildVisiblePool();
    }
  }

  getRootEntity(): Entity | null {
    return this.rootEntity;
  }

  getStats(): TerrainStats {
    const activeChunks = (FOREST_STREAM_RADIUS * 2 + 1) ** 2;
    return {
      cellSize: this.cellSize,
      cellsPerSide: Math.round(this.worldSize / this.cellSize),
      totalTriangles: activeChunks * FOREST_CHUNK_CELLS * FOREST_CHUNK_CELLS * 2,
      chunkCount: activeChunks,
      lastRebuildMs: this.lastRebuildMs,
      lastDirtyChunks: this.lastDirtyChunks,
    };
  }

  private chunkKey(cx: number, cz: number): string {
    return `${cx},${cz}`;
  }

  private worldToChunkCoord(w: number): number {
    return clamp(Math.floor((w + this.halfSize) / FOREST_CHUNK_WORLD), 0, this.chunkCountPerSide - 1);
  }

  private getOrCreateSparseChunk(cx: number, cz: number): SparseChunkData {
    const key = this.chunkKey(cx, cz);
    const existing = this.modifiedChunks.get(key);
    if (existing) return existing;

    const side = this.vertsPerChunkSide;
    const count = side * side;
    const base = new Float32Array(count);
    const loose = new Float32Array(count);
    const initialBase = new Float32Array(count);
    const diggable = new Uint8Array(count);

    const originX = -this.halfSize + cx * FOREST_CHUNK_WORLD;
    const originZ = -this.halfSize + cz * FOREST_CHUNK_WORLD;

    for (let lz = 0; lz < side; lz++) {
      const wz = originZ + lz * this.cellSize;
      for (let lx = 0; lx < side; lx++) {
        const wx = originX + lx * this.cellSize;
        const s = sampleProceduralForest(wx, wz);
        const i = lz * side + lx;
        base[i] = s.base;
        initialBase[i] = s.base;
        loose[i] = s.loose;
        diggable[i] = s.diggable ? 1 : 0;
      }
    }

    const chunk: SparseChunkData = {
      cx,
      cz,
      key,
      base,
      loose,
      initialBase,
      diggable,
      dirtyMesh: true,
    };
    this.modifiedChunks.set(key, chunk);
    return chunk;
  }

  private sampleVertexAtGrid(gx: number, gz: number): { base: number; loose: number; diggable: boolean; dugDepth: number } {
    const cx = clamp(Math.floor(gx / this.chunkCells), 0, this.chunkCountPerSide - 1);
    const cz = clamp(Math.floor(gz / this.chunkCells), 0, this.chunkCountPerSide - 1);
    const lx = gx - cx * this.chunkCells;
    const lz = gz - cz * this.chunkCells;
    const sparse = this.modifiedChunks.get(this.chunkKey(cx, cz));
    if (sparse) {
      const idx = lz * this.vertsPerChunkSide + lx;
      return {
        base: sparse.base[idx],
        loose: sparse.loose[idx],
        diggable: sparse.diggable[idx] === 1,
        dugDepth: Math.max(0, sparse.initialBase[idx] - sparse.base[idx]),
      };
    }
    const wx = -this.halfSize + gx * this.cellSize;
    const wz = -this.halfSize + gz * this.cellSize;
    const s = sampleProceduralForest(wx, wz);
    return { base: s.base, loose: s.loose, diggable: s.diggable, dugDepth: 0 };
  }

  private setVertexAtGrid(gx: number, gz: number, baseVal: number, looseVal: number): void {
    const baseCx = clamp(Math.floor(gx / this.chunkCells), 0, this.chunkCountPerSide - 1);
    const baseCz = clamp(Math.floor(gz / this.chunkCells), 0, this.chunkCountPerSide - 1);

    // Sync seam vertices across touching chunks
    const candidates: Array<[number, number, number, number]> = [
      [baseCx, baseCz, gx - baseCx * this.chunkCells, gz - baseCz * this.chunkCells],
    ];
    if (gx % this.chunkCells === 0 && baseCx > 0) {
      candidates.push([baseCx - 1, baseCz, this.chunkCells, gz - baseCz * this.chunkCells]);
    }
    if (gz % this.chunkCells === 0 && baseCz > 0) {
      candidates.push([baseCx, baseCz - 1, gx - baseCx * this.chunkCells, this.chunkCells]);
    }
    if (gx % this.chunkCells === 0 && gz % this.chunkCells === 0 && baseCx > 0 && baseCz > 0) {
      candidates.push([baseCx - 1, baseCz - 1, this.chunkCells, this.chunkCells]);
    }

    for (const [cx, cz, lx, lz] of candidates) {
      const ch = this.getOrCreateSparseChunk(cx, cz);
      const idx = lz * this.vertsPerChunkSide + lx;
      ch.base[idx] = baseVal;
      ch.loose[idx] = looseVal;
      ch.dirtyMesh = true;
    }
  }

  /**
   * Samples raw terrain ground surface (without bridge deck override).
   */
  sampleRawGroundHeight(worldX: number, worldZ: number): number {
    const maxG = this.chunkCountPerSide * this.chunkCells;
    const gx = clamp((worldX + this.halfSize) / this.cellSize, 0, maxG);
    const gz = clamp((worldZ + this.halfSize) / this.cellSize, 0, maxG);

    const ix0 = Math.floor(gx);
    const iz0 = Math.floor(gz);
    const ix1 = Math.min(ix0 + 1, maxG);
    const iz1 = Math.min(iz0 + 1, maxG);

    const tx = gx - ix0;
    const tz = gz - iz0;

    const v00 = this.sampleVertexAtGrid(ix0, iz0);
    const v10 = this.sampleVertexAtGrid(ix1, iz0);
    const v01 = this.sampleVertexAtGrid(ix0, iz1);
    const v11 = this.sampleVertexAtGrid(ix1, iz1);

    const h0 = (v00.base + v00.loose) * (1 - tx) + (v10.base + v10.loose) * tx;
    const h1 = (v01.base + v01.loose) * (1 - tx) + (v11.base + v11.loose) * tx;
    return h0 * (1 - tz) + h1 * tz;
  }

  /**
   * Samples surface height including the drivable timber river bridge deck.
   */
  sampleHeight(worldX: number, worldZ: number): number {
    const ground = this.sampleRawGroundHeight(worldX, worldZ);
    if (
      Math.abs(worldX - FOREST_BRIDGE.x) <= FOREST_BRIDGE.halfX &&
      Math.abs(worldZ - FOREST_BRIDGE.z) <= FOREST_BRIDGE.halfZ
    ) {
      return Math.max(ground, FOREST_BRIDGE.deckY);
    }
    return ground;
  }

  sampleNormal(worldX: number, worldZ: number, out = new Vec3()): Vec3 {
    const eps = this.cellSize * 0.5;
    const hL = this.sampleHeight(worldX - eps, worldZ);
    const hR = this.sampleHeight(worldX + eps, worldZ);
    const hD = this.sampleHeight(worldX, worldZ - eps);
    const hU = this.sampleHeight(worldX, worldZ + eps);
    out.set(hL - hR, eps * 2, hD - hU).normalize();
    return out;
  }

  sampleLooseDepth(worldX: number, worldZ: number): number {
    const maxG = this.chunkCountPerSide * this.chunkCells;
    const ix = clamp(Math.round((worldX + this.halfSize) / this.cellSize), 0, maxG);
    const iz = clamp(Math.round((worldZ + this.halfSize) / this.cellSize), 0, maxG);
    return this.sampleVertexAtGrid(ix, iz).loose;
  }

  /**
   * Samples river/stream water depth at `(worldX, worldZ)` (0 on dry ground or atop bridge deck).
   */
  sampleWaterDepth(worldX: number, worldZ: number): number {
    if (
      Math.abs(worldX - FOREST_BRIDGE.x) <= FOREST_BRIDGE.halfX &&
      Math.abs(worldZ - FOREST_BRIDGE.z) <= FOREST_BRIDGE.halfZ
    ) {
      return 0;
    }
    const ground = this.sampleRawGroundHeight(worldX, worldZ);
    return ground < FOREST_WATER_LEVEL ? FOREST_WATER_LEVEL - ground : 0;
  }

  raycast(origin: Vec3, direction: Vec3, maxDist = 220, outHit?: RaycastHit): RaycastHit {
    const result: RaycastHit = outHit ?? {
      hit: false,
      x: 0,
      y: 0,
      z: 0,
      normal: new Vec3(0, 1, 0),
    };
    result.hit = false;

    const step = this.cellSize * 0.65;
    let prevT = 0;
    let prevDiff = origin.y - this.sampleRawGroundHeight(origin.x, origin.z);

    for (let t = step; t <= maxDist; t += step) {
      const px = origin.x + direction.x * t;
      const py = origin.y + direction.y * t;
      const pz = origin.z + direction.z * t;
      if (Math.abs(px) > this.halfSize || Math.abs(pz) > this.halfSize) break;

      const hy = this.sampleRawGroundHeight(px, pz);
      const diff = py - hy;
      if (diff <= 0 && prevDiff >= 0) {
        let lo = prevT;
        let hi = t;
        for (let iter = 0; iter < 6; iter++) {
          const mid = (lo + hi) * 0.5;
          const mx = origin.x + direction.x * mid;
          const my = origin.y + direction.y * mid;
          const mz = origin.z + direction.z * mid;
          if (my - this.sampleRawGroundHeight(mx, mz) > 0) lo = mid;
          else hi = mid;
        }
        const hitT = (lo + hi) * 0.5;
        const hx = clamp(origin.x + direction.x * hitT, -this.halfSize, this.halfSize);
        const hz = clamp(origin.z + direction.z * hitT, -this.halfSize, this.halfSize);
        result.hit = true;
        result.x = hx;
        result.y = this.sampleRawGroundHeight(hx, hz);
        result.z = hz;
        this.sampleNormal(hx, hz, result.normal);
        return result;
      }
      prevT = t;
      prevDiff = diff;
    }
    return result;
  }

  digBrush(
    worldX: number,
    worldZ: number,
    radius: number,
    maxVolumeM3: number,
    protectedFootprints: readonly ProtectedFootprint[] = [],
  ): number {
    if (maxVolumeM3 <= 0 || radius <= 0) return 0;

    const maxG = this.chunkCountPerSide * this.chunkCells;
    const minIx = clamp(Math.floor((worldX - radius + this.halfSize) / this.cellSize), 0, maxG);
    const maxIx = clamp(Math.ceil((worldX + radius + this.halfSize) / this.cellSize), 0, maxG);
    const minIz = clamp(Math.floor((worldZ - radius + this.halfSize) / this.cellSize), 0, maxG);
    const maxIz = clamp(Math.ceil((worldZ + radius + this.halfSize) / this.cellSize), 0, maxG);

    const rSq = radius * radius;
    const cands: Array<{ gx: number; gz: number; weight: number; avail: number; base: number; loose: number }> = [];

    for (let gz = minIz; gz <= maxIz; gz++) {
      const cz = -this.halfSize + gz * this.cellSize;
      const dz = cz - worldZ;
      for (let gx = minIx; gx <= maxIx; gx++) {
        const cx = -this.halfSize + gx * this.cellSize;
        const dx = cx - worldX;
        const dSq = dx * dx + dz * dz;
        if (dSq >= rSq) continue;
        if (isCellProtected(cx, cz, protectedFootprints)) continue;

        const v = this.sampleVertexAtGrid(gx, gz);
        if (!v.diggable) continue;
        const baseMin = sampleProceduralForest(cx, cz).base - this.maxDigDepth;
        const avail = Math.max(0, v.base - baseMin) + v.loose;
        if (avail <= 1e-6) continue;

        const t = Math.sqrt(dSq) / radius;
        const weight = (1 - t * t) * (1 - t * t);
        if (weight <= 1e-5) continue;

        cands.push({ gx, gz, weight, avail, base: v.base, loose: v.loose });
      }
    }

    if (cands.length === 0) return 0;

    let remainingVol = maxVolumeM3;
    let removedVol = 0;

    for (let pass = 0; pass < 3 && remainingVol > 1e-6; pass++) {
      let weightSum = 0;
      for (const c of cands) {
        if (c.avail > 1e-6) weightSum += c.weight;
      }
      if (weightSum <= 1e-6) break;

      const targetH = remainingVol / this.cellArea;
      let passRemoved = 0;
      for (const c of cands) {
        if (c.avail <= 1e-6) continue;
        const wantDh = targetH * (c.weight / weightSum);
        const dh = Math.min(wantDh, c.avail);
        const fromLoose = Math.min(c.loose, dh);
        c.loose -= fromLoose;
        const fromBase = dh - fromLoose;
        if (fromBase > 0) c.base -= fromBase;
        c.avail -= dh;

        this.setVertexAtGrid(c.gx, c.gz, c.base, c.loose);
        const dVol = dh * this.cellArea;
        passRemoved += dVol;
        removedVol += dVol;
      }
      remainingVol -= passRemoved;
      if (passRemoved <= 1e-7) break;
    }

    if (removedVol > 0) {
      this.relaxLocalLoose(minIx - 3, maxIx + 3, minIz - 3, maxIz + 3, protectedFootprints, 3);
      this.flushDirtyPooledMeshes();
    }
    return removedVol;
  }

  dumpBrush(
    worldX: number,
    worldZ: number,
    radius: number,
    volumeM3: number,
    protectedFootprints: readonly ProtectedFootprint[] = [],
  ): number {
    if (volumeM3 <= 0 || radius <= 0) return 0;

    const maxG = this.chunkCountPerSide * this.chunkCells;
    const minIx = clamp(Math.floor((worldX - radius + this.halfSize) / this.cellSize), 0, maxG);
    const maxIx = clamp(Math.ceil((worldX + radius + this.halfSize) / this.cellSize), 0, maxG);
    const minIz = clamp(Math.floor((worldZ - radius + this.halfSize) / this.cellSize), 0, maxG);
    const maxIz = clamp(Math.ceil((worldZ + radius + this.halfSize) / this.cellSize), 0, maxG);

    const rSq = radius * radius;
    const cands: Array<{ gx: number; gz: number; weight: number; headroom: number; base: number; loose: number }> = [];

    for (let gz = minIz; gz <= maxIz; gz++) {
      const cz = -this.halfSize + gz * this.cellSize;
      const dz = cz - worldZ;
      for (let gx = minIx; gx <= maxIx; gx++) {
        const cx = -this.halfSize + gx * this.cellSize;
        const dx = cx - worldX;
        const dSq = dx * dx + dz * dz;
        if (dSq >= rSq) continue;
        if (isCellProtected(cx, cz, protectedFootprints)) continue;

        const v = this.sampleVertexAtGrid(gx, gz);
        const proc = sampleProceduralForest(cx, cz);
        const maxH = proc.base + proc.loose + this.maxPileHeight;
        const headroom = Math.max(0, maxH - (v.base + v.loose));
        if (headroom <= 1e-6) continue;

        const t = Math.sqrt(dSq) / radius;
        const weight = (1 - t * t) * (1 - t * t);
        if (weight <= 1e-5) continue;

        cands.push({ gx, gz, weight, headroom, base: v.base, loose: v.loose });
      }
    }

    if (cands.length === 0) return 0;

    let remainingVol = volumeM3;
    let addedVol = 0;

    for (let pass = 0; pass < 3 && remainingVol > 1e-6; pass++) {
      let weightSum = 0;
      for (const c of cands) {
        if (c.headroom > 1e-6) weightSum += c.weight;
      }
      if (weightSum <= 1e-6) break;

      const targetH = remainingVol / this.cellArea;
      let passAdded = 0;
      for (const c of cands) {
        if (c.headroom <= 1e-6) continue;
        const wantDh = targetH * (c.weight / weightSum);
        const dh = Math.min(wantDh, c.headroom);
        c.loose += dh;
        c.headroom -= dh;

        this.setVertexAtGrid(c.gx, c.gz, c.base, c.loose);
        const dVol = dh * this.cellArea;
        passAdded += dVol;
        addedVol += dVol;
      }
      remainingVol -= passAdded;
      if (passAdded <= 1e-7) break;
    }

    if (addedVol > 0) {
      this.relaxLocalLoose(minIx - 3, maxIx + 3, minIz - 3, maxIz + 3, protectedFootprints, 4);
      this.flushDirtyPooledMeshes();
    }
    return addedVol;
  }

  private relaxLocalLoose(
    rMinIx: number,
    rMaxIx: number,
    rMinIz: number,
    rMaxIz: number,
    protectedFootprints: readonly ProtectedFootprint[],
    iterations: number,
  ): void {
    const maxG = this.chunkCountPerSide * this.chunkCells;
    const minIx = clamp(rMinIx, 0, maxG);
    const maxIx = clamp(rMaxIx, 0, maxG);
    const minIz = clamp(rMinIz, 0, maxG);
    const maxIz = clamp(rMaxIz, 0, maxG);

    for (let it = 0; it < iterations; it++) {
      const updates: Array<{ gx: number; gz: number; dLoose: number }> = [];

      for (let gz = minIz; gz <= maxIz; gz++) {
        const cz = -this.halfSize + gz * this.cellSize;
        for (let gx = minIx; gx <= maxIx; gx++) {
          const cx = -this.halfSize + gx * this.cellSize;
          const self = this.sampleVertexAtGrid(gx, gz);
          if (self.loose <= 1e-4) continue;
          if (isCellProtected(cx, cz, protectedFootprints)) continue;

          const hSelf = self.base + self.loose;
          let totalExcess = 0;
          let maxExcess = 0;

          for (let n = 0; n < 8; n++) {
            this.relaxExcesses[n] = 0;
            this.relaxNeighborIds[n] = null;
            const nx = gx + NEIGHBOR_DX[n];
            const nz = gz + NEIGHBOR_DZ[n];
            if (nx < 0 || nx > maxG || nz < 0 || nz > maxG) continue;

            const nwx = -this.halfSize + nx * this.cellSize;
            const nwz = -this.halfSize + nz * this.cellSize;
            if (isCellProtected(nwx, nwz, protectedFootprints)) continue;

            const nb = this.sampleVertexAtGrid(nx, nz);
            const hNb = nb.base + nb.loose;
            const maxDrop = this.angleOfReposeSlope * NEIGHBOR_DIST[n] * this.cellSize;
            const excess = hSelf - hNb - maxDrop;
            if (excess > 1e-4) {
              const procN = sampleProceduralForest(nwx, nwz);
              const capN = Math.max(0, procN.base + procN.loose + this.maxPileHeight - hNb);
              if (capN > 1e-6) {
                this.relaxExcesses[n] = excess;
                this.relaxNeighborIds[n] = { key: `${nx},${nz}`, ix: nx, iz: nz };
                this.relaxNeighborCaps[n] = capN;
                totalExcess += excess;
                if (excess > maxExcess) maxExcess = excess;
              }
            }
          }

          if (totalExcess <= 0) continue;
          const budget = Math.min(self.loose, maxExcess * 0.42);
          for (let n = 0; n < 8; n++) {
            const nbRef = this.relaxNeighborIds[n];
            if (!nbRef || this.relaxExcesses[n] <= 0) continue;
            const amt = Math.min(budget * (this.relaxExcesses[n] / totalExcess), this.relaxNeighborCaps[n]);
            if (amt > 0) {
              updates.push({ gx, gz, dLoose: -amt });
              updates.push({ gx: nbRef.ix, gz: nbRef.iz, dLoose: amt });
            }
          }
        }
      }

      if (updates.length === 0) break;
      const merged = new Map<string, { gx: number; gz: number; d: number }>();
      for (const u of updates) {
        const k = `${u.gx},${u.gz}`;
        const prev = merged.get(k);
        if (prev) prev.d += u.dLoose;
        else merged.set(k, { gx: u.gx, gz: u.gz, d: u.dLoose });
      }
      for (const m of merged.values()) {
        const cur = this.sampleVertexAtGrid(m.gx, m.gz);
        this.setVertexAtGrid(m.gx, m.gz, cur.base, Math.max(0, cur.loose + m.d));
      }
    }
  }

  /**
   * Streams 5x5 chunks smoothly around `(playerX, playerZ)`. Returns `true` when window shifted.
   */
  updateStreamingCenter(playerX: number, playerZ: number): boolean {
    const cx = clamp(
      this.worldToChunkCoord(playerX),
      FOREST_STREAM_RADIUS,
      this.chunkCountPerSide - 1 - FOREST_STREAM_RADIUS,
    );
    const cz = clamp(
      this.worldToChunkCoord(playerZ),
      FOREST_STREAM_RADIUS,
      this.chunkCountPerSide - 1 - FOREST_STREAM_RADIUS,
    );
    if (cx === this.streamCenterCx && cz === this.streamCenterCz) {
      return false;
    }
    this.streamCenterCx = cx;
    this.streamCenterCz = cz;
    this.rebuildVisiblePool();
    return true;
  }

  exportModifiedChunks(): ModifiedTerrainChunkRecord[] {
    const out: ModifiedTerrainChunkRecord[] = [];
    for (const ch of this.modifiedChunks.values()) {
      out.push({
        cx: ch.cx,
        cz: ch.cz,
        base: new Float32Array(ch.base),
        loose: new Float32Array(ch.loose),
      });
    }
    return out;
  }

  importModifiedChunks(records: readonly ModifiedTerrainChunkRecord[]): boolean {
    if (!Array.isArray(records)) return false;
    const expectedLen = this.vertsPerChunkSide * this.vertsPerChunkSide;
    this.modifiedChunks.clear();

    for (const rec of records) {
      if (
        !rec ||
        typeof rec.cx !== 'number' ||
        typeof rec.cz !== 'number' ||
        !(rec.base instanceof Float32Array) ||
        !(rec.loose instanceof Float32Array) ||
        rec.base.length !== expectedLen ||
        rec.loose.length !== expectedLen
      ) {
        this.modifiedChunks.clear();
        return false;
      }
      const baseRef = this.getOrCreateSparseChunk(rec.cx, rec.cz);
      baseRef.base.set(rec.base);
      baseRef.loose.set(rec.loose);
      baseRef.dirtyMesh = true;
    }
    this.rebuildVisiblePool(true);
    return true;
  }

  reset(): void {
    this.modifiedChunks.clear();
    this.rebuildVisiblePool(true);
  }

  private initChunkPool(device: GraphicsDevice, material: StandardMaterial): void {
    const vSide = this.vertsPerChunkSide;
    const vertCount = vSide * vSide;
    const triCount = this.chunkCells * this.chunkCells * 2;
    const indices = new Uint16Array(triCount * 3);

    let ii = 0;
    for (let lz = 0; lz < this.chunkCells; lz++) {
      const r0 = lz * vSide;
      const r1 = (lz + 1) * vSide;
      for (let lx = 0; lx < this.chunkCells; lx++) {
        const i0 = r0 + lx;
        const i1 = i0 + 1;
        const i2 = r1 + lx;
        const i3 = i2 + 1;
        indices[ii++] = i0;
        indices[ii++] = i2;
        indices[ii++] = i1;
        indices[ii++] = i1;
        indices[ii++] = i2;
        indices[ii++] = i3;
      }
    }

    const poolSize = (FOREST_STREAM_RADIUS * 2 + 1) ** 2;
    for (let p = 0; p < poolSize; p++) {
      const positions = new Float32Array(vertCount * 3);
      const normals = new Float32Array(vertCount * 3);
      const uvs = new Float32Array(vertCount * 2);
      const colors = new Uint8Array(vertCount * 4);
      const mesh = new Mesh(device);
      mesh.setPositions(positions);
      mesh.setNormals(normals);
      mesh.setUvs(0, uvs);
      mesh.setColors32(colors);
      mesh.setIndices(indices);
      mesh.update(PRIMITIVE_TRIANGLES);

      const mi = new MeshInstance(mesh, material);
      const entity = new Entity(`ForestStreamChunk_${p}`);
      entity.addComponent('render', {
        meshInstances: [mi],
        castShadows: false,
        receiveShadows: true,
      });
      this.rootEntity!.addChild(entity);
      this.chunkPool.push({
        assignedKey: null,
        cx: -1,
        cz: -1,
        mesh,
        entity,
        positions,
        normals,
        uvs,
        colors,
      });
    }
  }

  private buildHorizonSkirt(device: GraphicsDevice, material: StandardMaterial): Entity {
    // Broad outer horizon skirt bridging smoothly beyond active 240m window out to 1300m in 1 draw call
    const segs = 36;
    const rings = [115, 220, 480, 900, 1280];
    const vertCount = segs * rings.length;
    const positions = new Float32Array(vertCount * 3);
    const normals = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);
    const colors = new Uint8Array(vertCount * 4);
    const triCount = (rings.length - 1) * segs * 2;
    const indices = new Uint16Array(triCount * 3);

    for (let rIdx = 0; rIdx < rings.length; rIdx++) {
      const rad = rings[rIdx];
      for (let s = 0; s < segs; s++) {
        const ang = (s / segs) * Math.PI * 2;
        const wx = Math.cos(ang) * rad;
        const wz = Math.sin(ang) * rad;
        const sample = sampleProceduralForest(wx, wz);
        const y = rIdx === 0 ? sample.base - 1.2 : Math.max(-1.0, sample.base);

        const idx = rIdx * segs + s;
        positions[idx * 3] = wx;
        positions[idx * 3 + 1] = y;
        positions[idx * 3 + 2] = wz;
        normals[idx * 3] = 0;
        normals[idx * 3 + 1] = 1;
        normals[idx * 3 + 2] = 0;
        uvs[idx * 2] = wx / 24;
        uvs[idx * 2 + 1] = wz / 24;
        lerpColorBytes(COLOR_GRASS_LUSH, COLOR_GRASS_HIGH, clamp(y / 14, 0, 1), colors, idx * 4);
      }
    }

    let ii = 0;
    for (let rIdx = 0; rIdx < rings.length - 1; rIdx++) {
      for (let s = 0; s < segs; s++) {
        const nextS = (s + 1) % segs;
        const a = rIdx * segs + s;
        const b = rIdx * segs + nextS;
        const c = (rIdx + 1) * segs + s;
        const d = (rIdx + 1) * segs + nextS;
        indices[ii++] = a;
        indices[ii++] = c;
        indices[ii++] = b;
        indices[ii++] = b;
        indices[ii++] = c;
        indices[ii++] = d;
      }
    }

    const mesh = new Mesh(device);
    mesh.setPositions(positions);
    mesh.setNormals(normals);
    mesh.setUvs(0, uvs);
    mesh.setColors32(colors);
    mesh.setIndices(indices);
    mesh.update(PRIMITIVE_TRIANGLES);

    const ent = new Entity('ForestHorizonSkirt');
    ent.addComponent('render', {
      meshInstances: [new MeshInstance(mesh, material)],
      castShadows: false,
      receiveShadows: true,
    });
    if (ent.render) {
      ent.render.customAabb = new BoundingBox(new Vec3(0, 6, 0), new Vec3(1350, 48, 1350));
    }
    return ent;
  }

  private rebuildVisiblePool(forceAll = false): void {
    if (!this.device) return;
    const t0 = performance.now();
    const wanted: Array<{ cx: number; cz: number; key: string }> = [];

    for (let dz = -FOREST_STREAM_RADIUS; dz <= FOREST_STREAM_RADIUS; dz++) {
      for (let dx = -FOREST_STREAM_RADIUS; dx <= FOREST_STREAM_RADIUS; dx++) {
        const cx = this.streamCenterCx + dx;
        const cz = this.streamCenterCz + dz;
        wanted.push({ cx, cz, key: this.chunkKey(cx, cz) });
      }
    }

    const wantedSet = new Set(wanted.map((w) => w.key));
    const alreadyAssigned = new Set<string>();
    const freeSlots: PooledChunkMesh[] = [];

    for (const slot of this.chunkPool) {
      if (!forceAll && slot.assignedKey && wantedSet.has(slot.assignedKey)) {
        const sparse = this.modifiedChunks.get(slot.assignedKey);
        if (sparse && sparse.dirtyMesh) {
          this.populatePooledChunk(slot, slot.cx, slot.cz);
          sparse.dirtyMesh = false;
        }
        alreadyAssigned.add(slot.assignedKey);
      } else {
        slot.assignedKey = null;
        freeSlots.push(slot);
      }
    }

    let rebuilt = 0;
    for (const target of wanted) {
      if (alreadyAssigned.has(target.key)) continue;
      const slot = freeSlots.pop();
      if (!slot) break;
      this.populatePooledChunk(slot, target.cx, target.cz);
      const sparse = this.modifiedChunks.get(target.key);
      if (sparse) sparse.dirtyMesh = false;
      rebuilt++;
    }

    this.lastRebuildMs = performance.now() - t0;
    this.lastDirtyChunks = rebuilt;
  }

  private flushDirtyPooledMeshes(): void {
    if (!this.device) return;
    const t0 = performance.now();
    let rebuilt = 0;
    for (const slot of this.chunkPool) {
      if (!slot.assignedKey) continue;
      const sparse = this.modifiedChunks.get(slot.assignedKey);
      if (sparse && sparse.dirtyMesh) {
        this.populatePooledChunk(slot, slot.cx, slot.cz);
        sparse.dirtyMesh = false;
        rebuilt++;
      }
    }
    this.lastRebuildMs = performance.now() - t0;
    this.lastDirtyChunks = rebuilt;
  }

  private populatePooledChunk(slot: PooledChunkMesh, cx: number, cz: number): void {
    slot.cx = cx;
    slot.cz = cz;
    slot.assignedKey = this.chunkKey(cx, cz);

    const vSide = this.vertsPerChunkSide;
    const startGx = cx * this.chunkCells;
    const startGz = cz * this.chunkCells;
    const eps = this.cellSize;

    for (let lz = 0; lz < vSide; lz++) {
      const gz = startGz + lz;
      const wz = -this.halfSize + gz * this.cellSize;
      for (let lx = 0; lx < vSide; lx++) {
        const gx = startGx + lx;
        const wx = -this.halfSize + gx * this.cellSize;

        const v = this.sampleVertexAtGrid(gx, gz);
        const h = v.base + v.loose;
        const hL = this.sampleRawGroundHeight(wx - eps, wz);
        const hR = this.sampleRawGroundHeight(wx + eps, wz);
        const hD = this.sampleRawGroundHeight(wx, wz - eps);
        const hU = this.sampleRawGroundHeight(wx, wz + eps);
        this.normalScratch.set(hL - hR, eps * 2, hD - hU).normalize();

        const lIdx = lz * vSide + lx;
        const l2 = lIdx * 2;
        const l3 = lIdx * 3;
        const l4 = lIdx * 4;

        slot.positions[l3] = wx;
        slot.positions[l3 + 1] = h;
        slot.positions[l3 + 2] = wz;

        slot.normals[l3] = this.normalScratch.x;
        slot.normals[l3 + 1] = this.normalScratch.y;
        slot.normals[l3 + 2] = this.normalScratch.z;

        slot.uvs[l2] = (wx + this.halfSize) / 16;
        slot.uvs[l2 + 1] = (wz + this.halfSize) / 16;

        const slope = 1 - this.normalScratch.y;
        const proc = sampleProceduralForest(wx, wz);

        if (v.dugDepth > 0.14) {
          lerpColorBytes(COLOR_CLEARING, COLOR_DUG, smoothstep(0.1, 1.0, v.dugDepth), slot.colors, l4);
        } else if (v.loose > 0.2) {
          lerpColorBytes(COLOR_CLEARING, COLOR_LOOSE, smoothstep(0.15, 1.2, v.loose), slot.colors, l4);
        } else if (proc.riverDist < 14.5) {
          lerpColorBytes(COLOR_BANK_GRAVEL, COLOR_GRASS_LUSH, smoothstep(7, 14.5, proc.riverDist), slot.colors, l4);
        } else if (proc.clearingFactor > 0.35 || proc.meadowFactor > 0.6) {
          const factor = Math.max(proc.clearingFactor, proc.meadowFactor * 0.7);
          lerpColorBytes(COLOR_GRASS_LUSH, COLOR_CLEARING, smoothstep(0.3, 0.9, factor), slot.colors, l4);
        } else if (slope > 0.22) {
          lerpColorBytes(COLOR_GRASS_LUSH, COLOR_ROCK, smoothstep(0.2, 0.48, slope), slot.colors, l4);
        } else {
          lerpColorBytes(COLOR_GRASS_LUSH, COLOR_GRASS_HIGH, smoothstep(2.0, 16.0, h), slot.colors, l4);
        }
      }
    }

    slot.mesh.setPositions(slot.positions);
    slot.mesh.setNormals(slot.normals);
    slot.mesh.setUvs(0, slot.uvs);
    slot.mesh.setColors32(slot.colors);
    slot.mesh.update(PRIMITIVE_TRIANGLES, false);

    const centerX = -this.halfSize + (startGx + this.chunkCells * 0.5) * this.cellSize;
    const centerZ = -this.halfSize + (startGz + this.chunkCells * 0.5) * this.cellSize;
    if (slot.entity.render) {
      slot.entity.render.customAabb = new BoundingBox(
        new Vec3(centerX, 6, centerZ),
        new Vec3(FOREST_CHUNK_WORLD * 0.5 + 1, 36, FOREST_CHUNK_WORLD * 0.5 + 1),
      );
    }
  }

  destroy(): void {
    for (const slot of this.chunkPool) {
      slot.mesh.destroy();
    }
    this.chunkPool.length = 0;
    this.horizonEntity?.destroy();
    this.rootEntity?.destroy();
  }
}
