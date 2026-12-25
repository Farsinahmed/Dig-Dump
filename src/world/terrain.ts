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
import { PALETTE } from '../core/palette';

export type CellResolution = 1.5 | 1.0;
export const DEFAULT_CELL_SIZE: CellResolution = 1.5;

export interface CircleFootprint {
  kind: 'circle';
  x: number;
  z: number;
  radius: number;
}

export interface ObbFootprint {
  kind: 'obb';
  x: number;
  z: number;
  halfWidth: number;
  halfLength: number;
  yawRad: number;
}

export type ProtectedFootprint = CircleFootprint | ObbFootprint;

export interface TerrainConfig {
  worldSize?: number;
  cellSize?: CellResolution;
  chunkCountPerSide?: number;
  maxDigDepth?: number;
  maxPileHeight?: number;
  angleOfReposeSlope?: number;
}

export interface RaycastHit {
  hit: boolean;
  x: number;
  y: number;
  z: number;
  normal: Vec3;
}

export interface TerrainStats {
  cellSize: CellResolution;
  cellsPerSide: number;
  totalTriangles: number;
  chunkCount: number;
  lastRebuildMs: number;
  lastDirtyChunks: number;
}

const NEIGHBOR_DX = [-1, 1, 0, 0, -1, 1, -1, 1] as const;
const NEIGHBOR_DZ = [0, 0, -1, 1, -1, -1, 1, 1] as const;
const NEIGHBOR_DIST = [1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2] as const;

const COLOR_SAND = new Color().fromString(PALETTE.sand);
const COLOR_MESA = new Color().fromString(PALETTE.canyonMesa);
const COLOR_DUG = new Color().fromString(PALETTE.shadedRock);
const COLOR_LOOSE = new Color().fromString('#E06D1F');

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
    if (isPointInFootprint(x, z, footprints[i])) {
      return true;
    }
  }
  return false;
}

interface TerrainChunk {
  cx: number;
  cz: number;
  startIx: number;
  startIz: number;
  mesh: Mesh;
  entity: Entity | null;
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  colors: Uint8Array;
  indices: Uint16Array;
  dirty: boolean;
}

/**
 * Two-layer deformable chunked desert heightfield (`baseHeight` + `looseDepth`).
 * Supports exact m^3 volume conservation across dig/relax/dump, loose-only slope
 * relaxation, protected vehicle footprints, and seam-free dirty chunk mesh rebuilds.
 */
export class TerrainField {
  readonly worldSize: number;
  readonly halfSize: number;
  readonly cellSize: CellResolution;
  readonly cellArea: number;
  readonly chunkCountPerSide: number;
  readonly cellsPerSide: number;
  readonly chunkCells: number;
  readonly vertsPerSide: number;
  readonly maxDigDepth: number;
  readonly maxPileHeight: number;
  readonly angleOfReposeSlope: number;

  readonly baseHeight: Float32Array;
  readonly looseDepth: Float32Array;
  readonly initialBaseHeight: Float32Array;
  readonly minBaseHeight: Float32Array;
  readonly maxSurfaceHeight: Float32Array;
  readonly diggable: Uint8Array;

  private readonly masterNormals: Float32Array;
  private readonly chunks: TerrainChunk[] = [];
  private readonly rootEntity: Entity | null;
  private readonly device: GraphicsDevice | null;
  private lastRebuildMs = 0;
  private lastDirtyChunks = 0;

  // Scratch buffers for brush & relaxation (zero per-frame allocations)
  private readonly candIdx: Int32Array;
  private readonly candWeight: Float32Array;
  private readonly candAvail: Float32Array;
  private readonly relaxDelta: Float32Array;
  private readonly relaxExcesses = new Float64Array(8);
  private readonly relaxNeighborIds = new Int32Array(8);
  private readonly relaxNeighborCaps = new Float64Array(8);

  constructor(
    config: TerrainConfig = {},
    device: GraphicsDevice | null = null,
    material: StandardMaterial | null = null,
  ) {
    this.worldSize = config.worldSize ?? 120;
    this.halfSize = this.worldSize * 0.5;
    this.cellSize = config.cellSize ?? 1.5;
    this.cellArea = this.cellSize * this.cellSize;
    this.chunkCountPerSide = config.chunkCountPerSide ?? 4;
    this.cellsPerSide = Math.round(this.worldSize / this.cellSize);
    this.chunkCells = Math.round(this.cellsPerSide / this.chunkCountPerSide);
    this.vertsPerSide = this.cellsPerSide + 1;
    this.maxDigDepth = config.maxDigDepth ?? 4.5;
    this.maxPileHeight = config.maxPileHeight ?? 6.5;
    this.angleOfReposeSlope = config.angleOfReposeSlope ?? 0.72;

    const totalVerts = this.vertsPerSide * this.vertsPerSide;
    this.baseHeight = new Float32Array(totalVerts);
    this.looseDepth = new Float32Array(totalVerts);
    this.initialBaseHeight = new Float32Array(totalVerts);
    this.minBaseHeight = new Float32Array(totalVerts);
    this.maxSurfaceHeight = new Float32Array(totalVerts);
    this.diggable = new Uint8Array(totalVerts);
    this.masterNormals = new Float32Array(totalVerts * 3);

    this.candIdx = new Int32Array(totalVerts);
    this.candWeight = new Float32Array(totalVerts);
    this.candAvail = new Float32Array(totalVerts);
    this.relaxDelta = new Float32Array(totalVerts);

    this.device = device;
    this.rootEntity = device ? new Entity('TerrainRoot') : null;

    this.sculptDesertBasin();

    if (device && material && this.rootEntity) {
      this.initChunks(device, material);
      this.rebuildDirtyChunks();
    } else {
      this.recomputeMasterNormals(0, this.cellsPerSide, 0, this.cellsPerSide);
    }
  }

  getRootEntity(): Entity | null {
    return this.rootEntity;
  }

  getStats(): TerrainStats {
    const totalTriangles = this.cellsPerSide * this.cellsPerSide * 2;
    return {
      cellSize: this.cellSize,
      cellsPerSide: this.cellsPerSide,
      totalTriangles,
      chunkCount: this.chunkCountPerSide * this.chunkCountPerSide,
      lastRebuildMs: this.lastRebuildMs,
      lastDirtyChunks: this.lastDirtyChunks,
    };
  }

  /**
   * Resets all terrain heights back to the initial desert canyon basin layout.
   */
  reset(): void {
    this.sculptDesertBasin();
    for (const chunk of this.chunks) {
      chunk.dirty = true;
    }
    if (this.device) {
      this.rebuildDirtyChunks();
    } else {
      this.recomputeMasterNormals(0, this.cellsPerSide, 0, this.cellsPerSide);
    }
  }

  /**
   * Exports per-chunk Float32Arrays for `baseHeight` and `looseDepth`.
   */
  exportChunks(): { baseChunks: Float32Array[]; looseChunks: Float32Array[] } {
    const chunkVerts = this.chunkCells + 1;
    const len = chunkVerts * chunkVerts;
    const baseChunks: Float32Array[] = [];
    const looseChunks: Float32Array[] = [];

    for (let cz = 0; cz < this.chunkCountPerSide; cz++) {
      for (let cx = 0; cx < this.chunkCountPerSide; cx++) {
        const startIx = cx * this.chunkCells;
        const startIz = cz * this.chunkCells;
        const bArr = new Float32Array(len);
        const lArr = new Float32Array(len);
        let k = 0;
        for (let lz = 0; lz < chunkVerts; lz++) {
          for (let lx = 0; lx < chunkVerts; lx++) {
            const gIdx = this.gridIndex(startIx + lx, startIz + lz);
            bArr[k] = this.baseHeight[gIdx];
            lArr[k] = this.looseDepth[gIdx];
            k++;
          }
        }
        baseChunks.push(bArr);
        looseChunks.push(lArr);
      }
    }
    return { baseChunks, looseChunks };
  }

  /**
   * Restores per-chunk Float32Arrays if valid; returns false if data is corrupt or mismatched.
   */
  importChunks(baseChunks: readonly Float32Array[], looseChunks: readonly Float32Array[]): boolean {
    const expectedCount = this.chunkCountPerSide * this.chunkCountPerSide;
    const chunkVerts = this.chunkCells + 1;
    const expectedLen = chunkVerts * chunkVerts;

    if (
      !Array.isArray(baseChunks) ||
      !Array.isArray(looseChunks) ||
      baseChunks.length !== expectedCount ||
      looseChunks.length !== expectedCount
    ) {
      return false;
    }

    for (let c = 0; c < expectedCount; c++) {
      const b = baseChunks[c];
      const l = looseChunks[c];
      if (!(b instanceof Float32Array) || !(l instanceof Float32Array)) return false;
      if (b.length !== expectedLen || l.length !== expectedLen) return false;
      for (let i = 0; i < expectedLen; i++) {
        if (!Number.isFinite(b[i]) || !Number.isFinite(l[i]) || l[i] < 0) {
          return false;
        }
      }
    }

    let cIdx = 0;
    for (let cz = 0; cz < this.chunkCountPerSide; cz++) {
      for (let cx = 0; cx < this.chunkCountPerSide; cx++) {
        const startIx = cx * this.chunkCells;
        const startIz = cz * this.chunkCells;
        const b = baseChunks[cIdx];
        const l = looseChunks[cIdx];
        let k = 0;
        for (let lz = 0; lz < chunkVerts; lz++) {
          for (let lx = 0; lx < chunkVerts; lx++) {
            const gIdx = this.gridIndex(startIx + lx, startIz + lz);
            this.baseHeight[gIdx] = b[k];
            this.looseDepth[gIdx] = l[k];
            k++;
          }
        }
        cIdx++;
      }
    }

    for (const chunk of this.chunks) {
      chunk.dirty = true;
    }
    if (this.device) {
      this.rebuildDirtyChunks();
    } else {
      this.recomputeMasterNormals(0, this.cellsPerSide, 0, this.cellsPerSide);
    }
    return true;
  }

  /**
   * Returns total conserved soil volume across the entire grid in cubic meters.
   */
  getTotalVolumeM3(): number {
    let sumH = 0;
    for (let i = 0; i < this.baseHeight.length; i++) {
      sumH += this.baseHeight[i] + this.looseDepth[i];
    }
    return sumH * this.cellArea;
  }

  /**
   * Returns only the loose dirt layer volume across the grid in cubic meters.
   */
  getTotalLooseVolumeM3(): number {
    let sumL = 0;
    for (let i = 0; i < this.looseDepth.length; i++) {
      sumL += this.looseDepth[i];
    }
    return sumL * this.cellArea;
  }

  gridIndex(ix: number, iz: number): number {
    return iz * this.vertsPerSide + ix;
  }

  gridToWorldX(ix: number): number {
    return -this.halfSize + ix * this.cellSize;
  }

  gridToWorldZ(iz: number): number {
    return -this.halfSize + iz * this.cellSize;
  }

  surfaceHeightAtIndex(idx: number): number {
    return this.baseHeight[idx] + this.looseDepth[idx];
  }

  /**
   * Bilinearly samples total surface height (`baseHeight + looseDepth`) at world (x, z).
   */
  sampleHeight(x: number, z: number): number {
    const gx = clamp((x + this.halfSize) / this.cellSize, 0, this.cellsPerSide);
    const gz = clamp((z + this.halfSize) / this.cellSize, 0, this.cellsPerSide);

    const ix0 = Math.min(Math.floor(gx), this.cellsPerSide - 1);
    const iz0 = Math.min(Math.floor(gz), this.cellsPerSide - 1);
    const ix1 = ix0 + 1;
    const iz1 = iz0 + 1;

    const fx = gx - ix0;
    const fz = gz - iz0;

    const h00 = this.surfaceHeightAtIndex(this.gridIndex(ix0, iz0));
    const h10 = this.surfaceHeightAtIndex(this.gridIndex(ix1, iz0));
    const h01 = this.surfaceHeightAtIndex(this.gridIndex(ix0, iz1));
    const h11 = this.surfaceHeightAtIndex(this.gridIndex(ix1, iz1));

    const h0 = h00 + (h10 - h00) * fx;
    const h1 = h01 + (h11 - h01) * fx;
    return h0 + (h1 - h0) * fz;
  }

  /**
   * Samples smooth surface normal at world (x, z) using central finite differences.
   */
  sampleNormal(x: number, z: number, out = new Vec3()): Vec3 {
    const eps = this.cellSize * 0.5;
    const hL = this.sampleHeight(x - eps, z);
    const hR = this.sampleHeight(x + eps, z);
    const hD = this.sampleHeight(x, z - eps);
    const hU = this.sampleHeight(x, z + eps);
    out.set(hL - hR, 2 * eps, hD - hU).normalize();
    return out;
  }

  /**
   * Samples whether world (x, z) rests on loose dirt (`looseDepth > 0.05`) or solid substrate.
   */
  sampleLooseDepth(x: number, z: number): number {
    const gx = clamp((x + this.halfSize) / this.cellSize, 0, this.cellsPerSide);
    const gz = clamp((z + this.halfSize) / this.cellSize, 0, this.cellsPerSide);
    const ix = Math.round(gx);
    const iz = Math.round(gz);
    return this.looseDepth[this.gridIndex(ix, iz)];
  }

  /**
   * Raymarches a ray against the bilinear heightfield with binary refinement.
   */
  raycast(origin: Vec3, direction: Vec3, maxDist = 220, outHit?: RaycastHit): RaycastHit {
    const result: RaycastHit = outHit ?? {
      hit: false,
      x: 0,
      y: 0,
      z: 0,
      normal: new Vec3(0, 1, 0),
    };
    result.hit = false;

    const step = this.cellSize * 0.55;
    let prevT = 0;
    let prevDiff = origin.y - this.sampleHeight(origin.x, origin.z);

    for (let t = step; t <= maxDist; t += step) {
      const px = origin.x + direction.x * t;
      const py = origin.y + direction.y * t;
      const pz = origin.z + direction.z * t;

      const insideX = px >= -this.halfSize && px <= this.halfSize;
      const insideZ = pz >= -this.halfSize && pz <= this.halfSize;
      if (!insideX || !insideZ) {
        if (t > 12 && Math.abs(px) > this.halfSize + 15 && Math.abs(pz) > this.halfSize + 15) {
          break;
        }
        prevT = t;
        continue;
      }

      const terrainY = this.sampleHeight(px, pz);
      const diff = py - terrainY;
      if (diff <= 0 && prevDiff >= 0) {
        let lo = prevT;
        let hi = t;
        for (let iter = 0; iter < 6; iter++) {
          const mid = (lo + hi) * 0.5;
          const mx = origin.x + direction.x * mid;
          const my = origin.y + direction.y * mid;
          const mz = origin.z + direction.z * mid;
          if (my - this.sampleHeight(mx, mz) > 0) {
            lo = mid;
          } else {
            hi = mid;
          }
        }
        const hitT = (lo + hi) * 0.5;
        const hx = clamp(origin.x + direction.x * hitT, -this.halfSize, this.halfSize);
        const hz = clamp(origin.z + direction.z * hitT, -this.halfSize, this.halfSize);
        const hy = this.sampleHeight(hx, hz);
        result.hit = true;
        result.x = hx;
        result.y = hy;
        result.z = hz;
        this.sampleNormal(hx, hz, result.normal);
        return result;
      }
      prevT = t;
      prevDiff = diff;
    }

    return result;
  }

  /**
   * Digs up to `maxVolumeM3` from unprotected diggable cells within `radius`.
   * Removes `looseDepth` first, then packed `baseHeight` down to `minBaseHeight`.
   * Applies loose-only slope relaxation and rebuilds dirty chunks.
   * Returns exact volume removed in cubic meters.
   */
  digBrush(
    worldX: number,
    worldZ: number,
    radius: number,
    maxVolumeM3: number,
    protectedFootprints: readonly ProtectedFootprint[] = [],
  ): number {
    if (maxVolumeM3 <= 0 || radius <= 0) return 0;

    const minIx = clamp(Math.floor((worldX - radius + this.halfSize) / this.cellSize), 0, this.cellsPerSide);
    const maxIx = clamp(Math.ceil((worldX + radius + this.halfSize) / this.cellSize), 0, this.cellsPerSide);
    const minIz = clamp(Math.floor((worldZ - radius + this.halfSize) / this.cellSize), 0, this.cellsPerSide);
    const maxIz = clamp(Math.ceil((worldZ + radius + this.halfSize) / this.cellSize), 0, this.cellsPerSide);

    const rSq = radius * radius;
    let candCount = 0;

    for (let iz = minIz; iz <= maxIz; iz++) {
      const cz = this.gridToWorldZ(iz);
      const dz = cz - worldZ;
      for (let ix = minIx; ix <= maxIx; ix++) {
        const cx = this.gridToWorldX(ix);
        const dx = cx - worldX;
        const dSq = dx * dx + dz * dz;
        if (dSq >= rSq) continue;

        const idx = this.gridIndex(ix, iz);
        if (this.diggable[idx] === 0 && this.looseDepth[idx] <= 1e-6) continue;
        if (isCellProtected(cx, cz, protectedFootprints)) continue;

        const availH =
          this.looseDepth[idx] +
          (this.diggable[idx] ? Math.max(0, this.baseHeight[idx] - this.minBaseHeight[idx]) : 0);
        if (availH <= 1e-6) continue;

        const t = Math.sqrt(dSq) / radius;
        const weight = (1 - t * t) * (1 - t * t);
        if (weight <= 1e-5) continue;

        this.candIdx[candCount] = idx;
        this.candWeight[candCount] = weight;
        this.candAvail[candCount] = availH;
        candCount++;
      }
    }

    if (candCount === 0) return 0;

    let remainingVol = maxVolumeM3;
    let removedVol = 0;

    for (let pass = 0; pass < 3 && remainingVol > 1e-6; pass++) {
      let weightSum = 0;
      for (let c = 0; c < candCount; c++) {
        if (this.candAvail[c] > 1e-6) {
          weightSum += this.candWeight[c];
        }
      }
      if (weightSum <= 1e-6) break;

      const targetH = remainingVol / this.cellArea;
      let passRemoved = 0;

      for (let c = 0; c < candCount; c++) {
        const avail = this.candAvail[c];
        if (avail <= 1e-6) continue;

        const wantDh = targetH * (this.candWeight[c] / weightSum);
        const dh = wantDh < avail ? wantDh : avail;
        const idx = this.candIdx[c];

        const fromLoose = Math.min(this.looseDepth[idx], dh);
        this.looseDepth[idx] -= fromLoose;
        const fromBase = dh - fromLoose;
        if (fromBase > 0) {
          this.baseHeight[idx] -= fromBase;
        }

        this.candAvail[c] -= dh;
        const dVol = dh * this.cellArea;
        passRemoved += dVol;
        removedVol += dVol;
      }

      remainingVol -= passRemoved;
      if (passRemoved <= 1e-7) break;
    }

    if (removedVol > 0) {
      const relaxPad = 3;
      const rMinIx = Math.max(0, minIx - relaxPad);
      const rMaxIx = Math.min(this.cellsPerSide, maxIx + relaxPad);
      const rMinIz = Math.max(0, minIz - relaxPad);
      const rMaxIz = Math.min(this.cellsPerSide, maxIz + relaxPad);

      this.relaxLooseDirt(rMinIx, rMaxIx, rMinIz, rMaxIz, protectedFootprints, 4);
      this.markDirtyRegion(rMinIx, rMaxIx, rMinIz, rMaxIz);
      this.flushMeshUpdates(rMinIx, rMaxIx, rMinIz, rMaxIz);
    }

    return removedVol;
  }

  /**
   * Deposits up to `volumeM3` of loose dirt onto unprotected cells within `radius`
   * up to `maxSurfaceHeight`, relaxes loose slopes, and returns exact volume added.
   */
  dumpBrush(
    worldX: number,
    worldZ: number,
    radius: number,
    volumeM3: number,
    protectedFootprints: readonly ProtectedFootprint[] = [],
  ): number {
    if (volumeM3 <= 0 || radius <= 0) return 0;

    const minIx = clamp(Math.floor((worldX - radius + this.halfSize) / this.cellSize), 0, this.cellsPerSide);
    const maxIx = clamp(Math.ceil((worldX + radius + this.halfSize) / this.cellSize), 0, this.cellsPerSide);
    const minIz = clamp(Math.floor((worldZ - radius + this.halfSize) / this.cellSize), 0, this.cellsPerSide);
    const maxIz = clamp(Math.ceil((worldZ + radius + this.halfSize) / this.cellSize), 0, this.cellsPerSide);

    const rSq = radius * radius;
    let candCount = 0;

    for (let iz = minIz; iz <= maxIz; iz++) {
      const cz = this.gridToWorldZ(iz);
      const dz = cz - worldZ;
      for (let ix = minIx; ix <= maxIx; ix++) {
        const cx = this.gridToWorldX(ix);
        const dx = cx - worldX;
        const dSq = dx * dx + dz * dz;
        if (dSq >= rSq) continue;
        if (isCellProtected(cx, cz, protectedFootprints)) continue;

        const idx = this.gridIndex(ix, iz);
        const headroom = Math.max(0, this.maxSurfaceHeight[idx] - this.surfaceHeightAtIndex(idx));
        if (headroom <= 1e-6) continue;

        const t = Math.sqrt(dSq) / radius;
        const weight = (1 - t * t) * (1 - t * t);
        if (weight <= 1e-5) continue;

        this.candIdx[candCount] = idx;
        this.candWeight[candCount] = weight;
        this.candAvail[candCount] = headroom;
        candCount++;
      }
    }

    if (candCount === 0) return 0;

    let remainingVol = volumeM3;
    let addedVol = 0;

    for (let pass = 0; pass < 3 && remainingVol > 1e-6; pass++) {
      let weightSum = 0;
      for (let c = 0; c < candCount; c++) {
        if (this.candAvail[c] > 1e-6) {
          weightSum += this.candWeight[c];
        }
      }
      if (weightSum <= 1e-6) break;

      const targetH = remainingVol / this.cellArea;
      let passAdded = 0;

      for (let c = 0; c < candCount; c++) {
        const headroom = this.candAvail[c];
        if (headroom <= 1e-6) continue;

        const wantDh = targetH * (this.candWeight[c] / weightSum);
        const dh = wantDh < headroom ? wantDh : headroom;
        const idx = this.candIdx[c];

        this.looseDepth[idx] += dh;
        this.candAvail[c] -= dh;

        const dVol = dh * this.cellArea;
        passAdded += dVol;
        addedVol += dVol;
      }

      remainingVol -= passAdded;
      if (passAdded <= 1e-7) break;
    }

    if (addedVol > 0) {
      const relaxPad = 4;
      const rMinIx = Math.max(0, minIx - relaxPad);
      const rMaxIx = Math.min(this.cellsPerSide, maxIx + relaxPad);
      const rMinIz = Math.max(0, minIz - relaxPad);
      const rMaxIz = Math.min(this.cellsPerSide, maxIz + relaxPad);

      this.relaxLooseDirt(rMinIx, rMaxIx, rMinIz, rMaxIz, protectedFootprints, 5);
      this.markDirtyRegion(rMinIx, rMaxIx, rMinIz, rMaxIz);
      this.flushMeshUpdates(rMinIx, rMaxIx, rMinIz, rMaxIz);
    }

    return addedVol;
  }

  /**
   * Relaxes ONLY `looseDepth` within `[minIx..maxIx, minIz..maxIz]` so steep piles and
   * pit edges slump naturally toward the angle of repose without changing `baseHeight`
   * or leaking volume across protected cells or map edges.
   */
  relaxLooseDirt(
    minIx: number,
    maxIx: number,
    minIz: number,
    maxIz: number,
    protectedFootprints: readonly ProtectedFootprint[] = [],
    iterations = 4,
  ): void {
    const startIx = Math.max(0, minIx);
    const endIx = Math.min(this.cellsPerSide, maxIx);
    const startIz = Math.max(0, minIz);
    const endIz = Math.min(this.cellsPerSide, maxIz);

    for (let iter = 0; iter < iterations; iter++) {
      // Zero deltas in working window
      for (let iz = startIz; iz <= endIz; iz++) {
        const row = iz * this.vertsPerSide;
        for (let ix = startIx; ix <= endIx; ix++) {
          this.relaxDelta[row + ix] = 0;
        }
      }

      for (let iz = startIz; iz <= endIz; iz++) {
        const cz = this.gridToWorldZ(iz);
        for (let ix = startIx; ix <= endIx; ix++) {
          const idx = this.gridIndex(ix, iz);
          const loose = this.looseDepth[idx];
          if (loose <= 1e-5) continue;

          const cx = this.gridToWorldX(ix);
          if (isCellProtected(cx, cz, protectedFootprints)) continue;

          const hSelf = this.baseHeight[idx] + loose;
          let maxExcess = 0;
          let totalExcess = 0;

          const excesses = this.relaxExcesses;
          const neighborIds = this.relaxNeighborIds;
          const neighborCaps = this.relaxNeighborCaps;
          excesses.fill(0);
          neighborIds.fill(-1);
          neighborCaps.fill(0);

          for (let n = 0; n < 8; n++) {
            const nx = ix + NEIGHBOR_DX[n];
            const nz = iz + NEIGHBOR_DZ[n];
            if (nx < 0 || nx > this.cellsPerSide || nz < 0 || nz > this.cellsPerSide) continue;

            const nwx = this.gridToWorldX(nx);
            const nwz = this.gridToWorldZ(nz);
            if (isCellProtected(nwx, nwz, protectedFootprints)) continue;

            const nIdx = this.gridIndex(nx, nz);
            const hN = this.surfaceHeightAtIndex(nIdx);
            const capN = Math.max(0, this.maxSurfaceHeight[nIdx] - hN);
            if (capN <= 1e-6) continue;

            const maxAllowedDrop = this.angleOfReposeSlope * NEIGHBOR_DIST[n] * this.cellSize;
            const excess = hSelf - hN - maxAllowedDrop;
            if (excess > 1e-4) {
              excesses[n] = excess;
              neighborIds[n] = nIdx;
              neighborCaps[n] = capN;
              totalExcess += excess;
              if (excess > maxExcess) maxExcess = excess;
            }
          }

          if (totalExcess <= 0) continue;

          const transferBudget = Math.min(loose, maxExcess * 0.42);
          if (transferBudget <= 1e-6) continue;

          for (let n = 0; n < 8; n++) {
            if (excesses[n] <= 0 || neighborIds[n] < 0) continue;
            const share = transferBudget * (excesses[n] / totalExcess);
            const amount = Math.min(share, neighborCaps[n]);
            if (amount > 0) {
              this.relaxDelta[idx] -= amount;
              this.relaxDelta[neighborIds[n]] += amount;
            }
          }
        }
      }

      // Apply exact net-zero deltas
      for (let iz = startIz; iz <= endIz; iz++) {
        const row = iz * this.vertsPerSide;
        for (let ix = startIx; ix <= endIx; ix++) {
          const i = row + ix;
          const d = this.relaxDelta[i];
          if (d !== 0) {
            this.looseDepth[i] = Math.max(0, this.looseDepth[i] + d);
          }
        }
      }
    }
  }

  private sculptDesertBasin(): void {
    for (let iz = 0; iz < this.vertsPerSide; iz++) {
      const z = this.gridToWorldZ(iz);
      for (let ix = 0; ix < this.vertsPerSide; ix++) {
        const x = this.gridToWorldX(ix);
        const idx = this.gridIndex(ix, iz);

        let base = 0;
        let loose = 0.08;
        let canDig = 1;

        // Subtle rolling desert dunes outside staging/pads
        const dune = Math.sin(x * 0.09) * Math.cos(z * 0.085) * 0.22;
        base += dune;

        // 1. Flat Staging Yard: x in [-26, 4], z in [-28, -6]
        const stageFactor =
          (1 - smoothstep(12, 17, Math.abs(x + 11))) *
          (1 - smoothstep(8, 12, Math.abs(z + 17)));
        base *= 1 - stageFactor;
        loose = loose * (1 - stageFactor) + 0.04 * stageFactor;

        // 2. Dig Pit: center (-24, +14), radius ~12
        const pitDist = Math.hypot(x + 24, z - 14);
        if (pitDist < 14) {
          const pitBowl = 1 - smoothstep(5, 13.5, pitDist);
          base -= pitBowl * 2.1;
          // Pre-placed loose soil mounds in and beside pit
          const moundA = Math.exp(-((x + 21) ** 2 + (z - 12) ** 2) / 14) * 1.45;
          const moundB = Math.exp(-((x + 27) ** 2 + (z - 17) ** 2) / 12) * 1.2;
          loose += moundA + moundB + pitBowl * 0.35;
        }

        // 3. Stepped Dirt Terraces: center (+22, -20)
        const tx = x - 22;
        const tz = z + 20;
        const terraceDist = Math.max(Math.abs(tx), Math.abs(tz));
        if (terraceDist < 16) {
          const step1 = 1 - smoothstep(12.5, 15.0, terraceDist);
          const step2 = 1 - smoothstep(8.2, 10.2, terraceDist);
          const step3 = 1 - smoothstep(4.0, 5.8, terraceDist);
          base = Math.max(base, step1 * 1.1 + step2 * 1.15 + step3 * 1.15);
          loose = 0.06;
        }

        // 4. Climbable Rocky Slope (solid non-diggable substrate): (+30, +20)
        const rx = x - 31;
        const rz = z - 20;
        const rockDist = Math.hypot(rx * 0.85, rz);
        if (rockDist < 16) {
          const ridge = 1 - smoothstep(2.5, 15.5, rockDist);
          const crag = Math.sin(x * 0.35) * Math.cos(z * 0.35) * 0.16;
          base = Math.max(base, ridge * 5.1 + crag * ridge);
          if (ridge > 0.25) {
            loose = 0;
            canDig = 0;
          }
        }

        // 5. Jump Ramps (solid non-diggable baseHeight)
        // Ramp A: (+10, +4), oriented along +Z
        if (x >= 7 && x <= 13 && z >= -2 && z <= 9) {
          const rampT = clamp((z + 2) / 9, 0, 1);
          if (z <= 7) {
            base = Math.max(base, rampT * 2.1);
            loose = 0;
            canDig = 0;
          } else {
            const dropOff = 1 - smoothstep(7, 9, z);
            base = Math.max(base, dropOff * 2.1);
            loose = 0;
            canDig = 0;
          }
        }
        // Ramp B: (+24, +2), oriented along +Z
        if (x >= 21 && x <= 27 && z >= -4 && z <= 7) {
          const rampT = clamp((z + 4) / 9, 0, 1);
          if (z <= 5) {
            base = Math.max(base, rampT * 2.6);
            loose = 0;
            canDig = 0;
          } else {
            const dropOff = 1 - smoothstep(5, 7, z);
            base = Math.max(base, dropOff * 2.6);
            loose = 0;
            canDig = 0;
          }
        }

        // 6. Marked Drop-Off Zone pad: center (-4, +32)
        if (Math.abs(x + 4) <= 7 && Math.abs(z - 32) <= 7) {
          base = 0.04;
          loose = 0;
          canDig = 0;
        }

        // 7. Outer Basin Sandy Rim (r > 51 m)
        const edgeDist = Math.max(Math.abs(x), Math.abs(z));
        if (edgeDist > 51) {
          const rim = smoothstep(51, 60, edgeDist);
          base += rim * 1.65;
          loose += rim * 0.25;
        }

        this.baseHeight[idx] = base;
        this.initialBaseHeight[idx] = base;
        this.looseDepth[idx] = loose;
        this.diggable[idx] = canDig;
        this.minBaseHeight[idx] = canDig ? base - this.maxDigDepth : base;
        this.maxSurfaceHeight[idx] = base + loose + this.maxPileHeight;
      }
    }
  }

  private initChunks(device: GraphicsDevice, material: StandardMaterial): void {
    const chunkVerts = this.chunkCells + 1;
    const vertCount = chunkVerts * chunkVerts;
    const triCount = this.chunkCells * this.chunkCells * 2;

    for (let cz = 0; cz < this.chunkCountPerSide; cz++) {
      for (let cx = 0; cx < this.chunkCountPerSide; cx++) {
        const startIx = cx * this.chunkCells;
        const startIz = cz * this.chunkCells;
        const positions = new Float32Array(vertCount * 3);
        const normals = new Float32Array(vertCount * 3);
        const uvs = new Float32Array(vertCount * 2);
        const colors = new Uint8Array(vertCount * 4);
        const indices = new Uint16Array(triCount * 3);

        let ii = 0;
        for (let lz = 0; lz < this.chunkCells; lz++) {
          const row0 = lz * chunkVerts;
          const row1 = (lz + 1) * chunkVerts;
          for (let lx = 0; lx < this.chunkCells; lx++) {
            const i0 = row0 + lx;
            const i1 = i0 + 1;
            const i2 = row1 + lx;
            const i3 = i2 + 1;
            indices[ii++] = i0;
            indices[ii++] = i2;
            indices[ii++] = i1;
            indices[ii++] = i1;
            indices[ii++] = i2;
            indices[ii++] = i3;
          }
        }

        const mesh = new Mesh(device);
        // Populate initial vertex streams before mesh.update()
        const chunk: TerrainChunk = {
          cx,
          cz,
          startIx,
          startIz,
          mesh,
          entity: null,
          positions,
          normals,
          uvs,
          colors,
          indices,
          dirty: true,
        };
        this.fillChunkBuffers(chunk, true);
        mesh.setPositions(positions);
        mesh.setNormals(normals);
        mesh.setUvs(0, uvs);
        mesh.setColors32(colors);
        mesh.setIndices(indices);
        mesh.update(PRIMITIVE_TRIANGLES);

        const meshInstance = new MeshInstance(mesh, material);
        const entity = new Entity(`TerrainChunk_${cx}_${cz}`);
        entity.addComponent('render', {
          meshInstances: [meshInstance],
          castShadows: false,
          receiveShadows: true,
        });
        const centerX = this.gridToWorldX(startIx + this.chunkCells * 0.5);
        const centerZ = this.gridToWorldZ(startIz + this.chunkCells * 0.5);
        const halfSpan = this.chunkCells * this.cellSize * 0.5;
        if (entity.render) {
          entity.render.customAabb = new BoundingBox(
            new Vec3(centerX, 1.5, centerZ),
            new Vec3(halfSpan + 0.5, 14, halfSpan + 0.5),
          );
        }

        chunk.entity = entity;
        this.rootEntity!.addChild(entity);
        this.chunks.push(chunk);
      }
    }
  }

  private markDirtyRegion(minIx: number, maxIx: number, minIz: number, maxIz: number): void {
    const minCx = clamp(Math.floor(minIx / this.chunkCells), 0, this.chunkCountPerSide - 1);
    const maxCx = clamp(Math.floor(maxIx / this.chunkCells), 0, this.chunkCountPerSide - 1);
    const minCz = clamp(Math.floor(minIz / this.chunkCells), 0, this.chunkCountPerSide - 1);
    const maxCz = clamp(Math.floor(maxIz / this.chunkCells), 0, this.chunkCountPerSide - 1);

    for (const chunk of this.chunks) {
      if (
        chunk.cx >= minCx &&
        chunk.cx <= maxCx &&
        chunk.cz >= minCz &&
        chunk.cz <= maxCz
      ) {
        chunk.dirty = true;
      }
    }
  }

  private flushMeshUpdates(minIx: number, maxIx: number, minIz: number, maxIz: number): void {
    const t0 = performance.now();
    this.recomputeMasterNormals(
      Math.max(0, minIx - 1),
      Math.min(this.cellsPerSide, maxIx + 1),
      Math.max(0, minIz - 1),
      Math.min(this.cellsPerSide, maxIz + 1),
    );
    let rebuilt = 0;
    for (const chunk of this.chunks) {
      if (!chunk.dirty) continue;
      this.fillChunkBuffers(chunk, false);
      chunk.mesh.setPositions(chunk.positions);
      chunk.mesh.setNormals(chunk.normals);
      chunk.mesh.setColors32(chunk.colors);
      chunk.mesh.update(PRIMITIVE_TRIANGLES, false);
      chunk.dirty = false;
      rebuilt++;
    }
    this.lastRebuildMs = performance.now() - t0;
    this.lastDirtyChunks = rebuilt;
  }

  private rebuildDirtyChunks(): void {
    this.flushMeshUpdates(0, this.cellsPerSide, 0, this.cellsPerSide);
  }

  private recomputeMasterNormals(
    minIx: number,
    maxIx: number,
    minIz: number,
    maxIz: number,
  ): void {
    const twoStep = this.cellSize * 2;
    for (let iz = minIz; iz <= maxIz; iz++) {
      const izM = iz > 0 ? iz - 1 : 0;
      const izP = iz < this.cellsPerSide ? iz + 1 : this.cellsPerSide;
      const dzScale = izM === iz || izP === iz ? this.cellSize : twoStep;

      for (let ix = minIx; ix <= maxIx; ix++) {
        const ixM = ix > 0 ? ix - 1 : 0;
        const ixP = ix < this.cellsPerSide ? ix + 1 : this.cellsPerSide;
        const dxScale = ixM === ix || ixP === ix ? this.cellSize : twoStep;

        const hL = this.surfaceHeightAtIndex(this.gridIndex(ixM, iz));
        const hR = this.surfaceHeightAtIndex(this.gridIndex(ixP, iz));
        const hD = this.surfaceHeightAtIndex(this.gridIndex(ix, izM));
        const hU = this.surfaceHeightAtIndex(this.gridIndex(ix, izP));

        const nx = (hL - hR) / dxScale;
        const ny = 1;
        const nz = (hD - hU) / dzScale;
        const invLen = 1 / Math.hypot(nx, ny, nz);

        const n3 = this.gridIndex(ix, iz) * 3;
        this.masterNormals[n3] = nx * invLen;
        this.masterNormals[n3 + 1] = ny * invLen;
        this.masterNormals[n3 + 2] = nz * invLen;
      }
    }
  }

  private fillChunkBuffers(chunk: TerrainChunk, useMasterOnly: boolean): void {
    if (useMasterOnly) {
      this.recomputeMasterNormals(
        chunk.startIx,
        chunk.startIx + this.chunkCells,
        chunk.startIz,
        chunk.startIz + this.chunkCells,
      );
    }

    const chunkVerts = this.chunkCells + 1;
    for (let lz = 0; lz < chunkVerts; lz++) {
      const giz = chunk.startIz + lz;
      const wz = this.gridToWorldZ(giz);
      for (let lx = 0; lx < chunkVerts; lx++) {
        const gix = chunk.startIx + lx;
        const wx = this.gridToWorldX(gix);
        const gIdx = this.gridIndex(gix, giz);

        const h = this.surfaceHeightAtIndex(gIdx);
        const n3 = gIdx * 3;
        const nx = this.masterNormals[n3];
        const ny = this.masterNormals[n3 + 1];
        const nz = this.masterNormals[n3 + 2];

        const lIdx = lz * chunkVerts + lx;
        const l2 = lIdx * 2;
        const l3 = lIdx * 3;
        const l4 = lIdx * 4;

        chunk.positions[l3] = wx;
        chunk.positions[l3 + 1] = h;
        chunk.positions[l3 + 2] = wz;

        // World-continuous UVs avoid chunk boundary seams and break ground tiling
        chunk.uvs[l2] = (wx + this.halfSize) / 14;
        chunk.uvs[l2 + 1] = (wz + this.halfSize) / 14;

        chunk.normals[l3] = nx;
        chunk.normals[l3 + 1] = ny;
        chunk.normals[l3 + 2] = nz;

        // Vertex color driven by slope, substrate type, and dug/dumped state
        const slope = 1 - ny;
        const dugDepth = Math.max(0, this.initialBaseHeight[gIdx] - this.baseHeight[gIdx]);
        const loose = this.looseDepth[gIdx];
        const canDig = this.diggable[gIdx];

        if (!canDig && h > 1.0) {
          // Rocky climb ridge & solid ramps
          const rockMix = smoothstep(0.06, 0.25, slope) * 0.7 + 0.3;
          lerpColorBytes(COLOR_MESA, COLOR_DUG, rockMix, chunk.colors, l4);
        } else if (dugDepth > 0.12) {
          // Excavated pit wall/floor
          const dugMix = smoothstep(0.1, 0.9, dugDepth);
          lerpColorBytes(COLOR_MESA, COLOR_DUG, dugMix, chunk.colors, l4);
        } else if (slope > 0.14) {
          // Steep terrace face or pit lip
          const steepMix = smoothstep(0.12, 0.45, slope);
          lerpColorBytes(COLOR_SAND, COLOR_MESA, steepMix, chunk.colors, l4);
        } else if (loose > 0.25) {
          // Fresh loose dirt mound
          const pileMix = smoothstep(0.2, 1.3, loose);
          lerpColorBytes(COLOR_SAND, COLOR_LOOSE, pileMix, chunk.colors, l4);
        } else {
          lerpColorBytes(COLOR_SAND, COLOR_SAND, 0, chunk.colors, l4);
        }
      }
    }
  }

  destroy(): void {
    for (const chunk of this.chunks) {
      chunk.mesh.destroy();
    }
    this.chunks.length = 0;
    this.rootEntity?.destroy();
  }
}
