import {
  BoundingBox,
  Color,
  CULLFACE_NONE,
  Entity,
  GraphicsDevice,
  Mesh,
  MeshInstance,
  PRIMITIVE_TRIANGLES,
  StandardMaterial,
  Vec3,
} from 'playcanvas';
import type { ProceduralTextureBank } from '../core/textureAtlas';
import { ToonMaterialFactory } from '../core/toonMaterial';
import type { WaterSample } from './terrainTypes';

export interface DugWaterSaveCell {
  gx: number;
  gz: number;
  surfaceY: number;
  wetness: number;
}

export interface DugWaterSaveData {
  cells: DugWaterSaveCell[];
}

export interface DugWaterTerrainBridge {
  readonly halfSize: number;
  readonly cellSize: number;
  readonly chunkCells: number;
  readonly chunkCountPerSide: number;
  getModifiedChunkCoords(): Array<{ cx: number; cz: number }>;
  sampleGridCellForWater(
    gx: number,
    gz: number,
  ): { groundY: number; dugDepth: number; diggable: boolean };
  sampleProceduralRiverForWater(
    worldX: number,
    worldZ: number,
  ): { dist: number; halfWidth: number; surfaceY: number; dirX: number; dirZ: number; flowSpeed: number; t: number };
  markChunkDirtyAtGrid(gx: number, gz: number): void;
}

interface ActiveFloodCell {
  gx: number;
  gz: number;
  key: number;
  surfaceY: number;
  sourceCapY: number; // Max hydraulic head from river/lake source (prevents uphill overfill)
  wetness: number;
  lastWetBucket: number;
  lastGroundY: number;
  flowX: number;
  flowZ: number;
  flowSpeed: number;
  fromRiver: boolean;
}

const GRID_STRIDE = 2048;
const DIR_DX = [-1, 1, 0, 0, -1, 1, -1, 1] as const;
const DIR_DZ = [0, 0, -1, 1, -1, -1, 1, 1] as const;
const DIR_WT = [1, 1, 1, 1, 0.7071, 0.7071, 0.7071, 0.7071] as const;

const MAX_RENDER_QUADS = 2400;
const MAX_VERTS = MAX_RENDER_QUADS * 4;
const MAX_INDICES = MAX_RENDER_QUADS * 6;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function cellKey(gx: number, gz: number): number {
  return gx * GRID_STRIDE + gz;
}

/**
 * Lightweight active-area hydraulic flood simulation for dug trenches & pits.
 * - Only simulates cells around modified terrain chunks & wet frontier (zero cost on untouched map).
 * - Water flows gradually downhill/level from river/lake connections, with visible advancing front.
 * - Water never flows uphill; unconnected pits stay dry except for shallow rain puddles.
 * - Dumping soil inside a flooded cell displaces water volume outward to lower neighbors.
 * - Renders flooded cells in 1 single dynamic mesh draw call + updates soil wetness darkening.
 */
export class DugWaterFlowSystem {
  private readonly cells = new Map<number, ActiveFloodCell>();
  private readonly activeWorkSet = new Set<number>();
  private simAccumSec = 0;
  private animTimeSec = 0;
  private lastVisualCellCount = -1;
  private visualDirty = true;
  private activeVersion = 0;

  private readonly entity: Entity | null = null;
  private readonly mesh: Mesh | null = null;
  private readonly waterMat: StandardMaterial | null = null;
  private readonly uvOffset = new Vec3();
  private readonly positions: Float32Array | null = null;
  private readonly normals: Float32Array | null = null;
  private readonly uvs: Float32Array | null = null;
  private readonly colors: Uint8Array | null = null;
  private readonly indices: Uint16Array | null = null;

  private readonly shallowCol = new Color().fromString('#4DA889');
  private readonly deepCol = new Color().fromString('#1F6B88');

  constructor(
    private readonly terrain: DugWaterTerrainBridge,
    device: GraphicsDevice | null = null,
    materials: ToonMaterialFactory | null = null,
    textures?: ProceduralTextureBank,
  ) {
    if (device && materials) {
      this.positions = new Float32Array(MAX_VERTS * 3);
      this.normals = new Float32Array(MAX_VERTS * 3);
      this.uvs = new Float32Array(MAX_VERTS * 2);
      this.colors = new Uint8Array(MAX_VERTS * 4);
      this.indices = new Uint16Array(MAX_INDICES);

      for (let i = 0; i < MAX_VERTS; i++) {
        this.normals[i * 3 + 1] = 1;
      }
      for (let q = 0; q < MAX_RENDER_QUADS; q++) {
        const v0 = q * 4;
        const i0 = q * 6;
        this.indices[i0] = v0;
        this.indices[i0 + 1] = v0 + 1;
        this.indices[i0 + 2] = v0 + 2;
        this.indices[i0 + 3] = v0 + 1;
        this.indices[i0 + 4] = v0 + 3;
        this.indices[i0 + 5] = v0 + 2;
      }

      this.mesh = new Mesh(device);
      this.mesh.setPositions(this.positions);
      this.mesh.setNormals(this.normals);
      this.mesh.setUvs(0, this.uvs);
      this.mesh.setColors32(this.colors);
      this.mesh.setIndices(this.indices);
      this.mesh.update(PRIMITIVE_TRIANGLES, false);

      this.waterMat = materials.getToonMaterial({
        color: '#FFFFFF',
        vertexColors: true,
        diffuseMap: textures?.waterTex,
        tiling: [1.8, 1.8],
        gloss: 0.9,
        opacity: 0.82,
        depthWrite: false,
        keyTag: textures ? 'dug-water-tex-v1' : 'dug-water-v1',
      });
      this.waterMat.cull = CULLFACE_NONE;
      this.waterMat.update();

      const mi = new MeshInstance(this.mesh, this.waterMat);
      mi.visible = false;
      this.entity = new Entity('DugTrenchFloodWater');
      this.entity.addComponent('render', {
        meshInstances: [mi],
        castShadows: false,
        receiveShadows: true,
      });
      this.entity.enabled = false;
    }
  }

  getEntity(): Entity | null {
    return this.entity;
  }

  setLowQuality(low: boolean): void {
    if (!this.waterMat) return;
    this.waterMat.gloss = low ? 0.25 : 0.9;
    this.waterMat.opacity = low ? 0.92 : 0.82;
    this.waterMat.update();
  }

  private gridToWorld(gx: number, gz: number): [number, number] {
    return [
      -this.terrain.halfSize + gx * this.terrain.cellSize,
      -this.terrain.halfSize + gz * this.terrain.cellSize,
    ];
  }

  private getOrCreateCell(gx: number, gz: number, groundY: number): ActiveFloodCell {
    const k = cellKey(gx, gz);
    let c = this.cells.get(k);
    if (!c) {
      c = {
        gx,
        gz,
        key: k,
        surfaceY: groundY,
        sourceCapY: -Infinity,
        wetness: 0,
        lastWetBucket: 0,
        lastGroundY: groundY,
        flowX: 0,
        flowZ: 0,
        flowSpeed: 0,
        fromRiver: false,
      };
      this.cells.set(k, c);
    }
    this.activeWorkSet.add(k);
    return c;
  }

  getWetnessAtGrid(gx: number, gz: number): number {
    const c = this.cells.get(cellKey(gx, gz));
    return c ? c.wetness : 0;
  }

  getActiveCellCount(): number {
    let count = 0;
    for (const c of this.cells.values()) {
      if (c.surfaceY - c.lastGroundY > 0.012) count++;
    }
    return count;
  }

  /**
   * Samples flooded trench/pit water state with smooth bilinear depth interpolation.
   */
  sampleFloodWaterState(worldX: number, worldZ: number): WaterSample | null {
    if (this.cells.size === 0) return null;
    const maxG = this.terrain.chunkCountPerSide * this.terrain.chunkCells;
    const fGx = clamp((worldX + this.terrain.halfSize) / this.terrain.cellSize, 0, maxG);
    const fGz = clamp((worldZ + this.terrain.halfSize) / this.terrain.cellSize, 0, maxG);
    const gx0 = Math.floor(fGx);
    const gz0 = Math.floor(fGz);
    const gx1 = Math.min(maxG, gx0 + 1);
    const gz1 = Math.min(maxG, gz0 + 1);
    const tx = fGx - gx0;
    const tz = fGz - gz0;

    const c00 = this.cells.get(cellKey(gx0, gz0));
    const c10 = this.cells.get(cellKey(gx1, gz0));
    const c01 = this.cells.get(cellKey(gx0, gz1));
    const c11 = this.cells.get(cellKey(gx1, gz1));
    if (!c00 && !c10 && !c01 && !c11) return null;

    const depthOf = (c: ActiveFloodCell | undefined): number =>
      c ? Math.max(0, c.surfaceY - c.lastGroundY) : 0;

    const d00 = depthOf(c00);
    const d10 = depthOf(c10);
    const d01 = depthOf(c01);
    const d11 = depthOf(c11);
    const depth =
      (d00 * (1 - tx) + d10 * tx) * (1 - tz) + (d01 * (1 - tx) + d11 * tx) * tz;

    if (depth <= 0.01) return null;

    let surfSum = 0;
    let wSum = 0;
    let fxSum = 0;
    let fzSum = 0;
    let spdSum = 0;
    const pts: Array<[ActiveFloodCell | undefined, number, number]> = [
      [c00, d00, (1 - tx) * (1 - tz)],
      [c10, d10, tx * (1 - tz)],
      [c01, d01, (1 - tx) * tz],
      [c11, d11, tx * tz],
    ];
    for (const [c, d, w] of pts) {
      if (c && d > 0.005) {
        surfSum += c.surfaceY * w;
        fxSum += c.flowX * w;
        fzSum += c.flowZ * w;
        spdSum += c.flowSpeed * w;
        wSum += w;
      }
    }
    const surfaceY = wSum > 0 ? surfSum / wSum : 0;
    const fx = wSum > 0 ? fxSum / wSum : 0;
    const fz = wSum > 0 ? fzSum / wSum : 0;
    const fLen = Math.hypot(fx, fz);

    return {
      depth,
      flowX: fLen > 0.02 ? fx / fLen : 0,
      flowZ: fLen > 0.02 ? fz / fLen : 0,
      flowSpeed: wSum > 0 ? spdSum / wSum : 0,
      surfaceY,
      distToRiver: 0,
      tNorm: 0.5,
    };
  }

  /**
   * Advances water inflow, soil-fill displacement, rain puddles, wetness & visual mesh
   * ONLY across modified terrain chunks and active wet frontier cells.
   */
  step(dt: number, rainIntensity = 0): void {
    this.animTimeSec += dt;
    if (this.waterMat && (this.entity?.enabled || rainIntensity > 0)) {
      this.uvOffset.x = Math.sin(this.animTimeSec * 0.45) * 0.12;
      this.uvOffset.y = -this.animTimeSec * 0.34;
      (this.waterMat.diffuseMapOffset as unknown as { set: (x: number, y: number) => void })?.set?.(
        this.uvOffset.x,
        this.uvOffset.y,
      );
    }

    const modChunks = this.terrain.getModifiedChunkCoords();
    if (modChunks.length === 0 && this.cells.size === 0) return;

    this.simAccumSec += dt;
    if (this.simAccumSec < 0.08 && dt > 0) {
      return;
    }
    const stepDt = clamp(Math.max(dt, this.simAccumSec), 0.05, 0.25);
    this.simAccumSec = 0;

    const maxG = this.terrain.chunkCountPerSide * this.terrain.chunkCells;
    const cCells = this.terrain.chunkCells;
    const rainRise = rainIntensity * 0.34;

    // 1. Discover modified cells + 1-cell border rim, handle soil-fill displacement, and inject river/lake boundary inflows
    const toProbe = new Set<number>(this.activeWorkSet);
    for (const ch of modChunks) {
      const gxStart = ch.cx * cCells;
      const gzStart = ch.cz * cCells;
      for (let lz = 0; lz <= cCells; lz++) {
        const gz = gzStart + lz;
        if (gz < 1 || gz >= maxG) continue;
        for (let lx = 0; lx <= cCells; lx++) {
          const gx = gxStart + lx;
          if (gx < 1 || gx >= maxG) continue;
          const info = this.terrain.sampleGridCellForWater(gx, gz);
          if (info.dugDepth > 0.06 || this.cells.has(cellKey(gx, gz))) {
            toProbe.add(cellKey(gx, gz));
            for (let n = 0; n < 8; n++) {
              const ngx = gx + DIR_DX[n];
              const ngz = gz + DIR_DZ[n];
              if (ngx >= 1 && ngx < maxG && ngz >= 1 && ngz < maxG) {
                toProbe.add(cellKey(ngx, ngz));
              }
            }
          }
        }
      }
    }

    // 2. Refresh ground elevations & displace water outward if soil was filled on top of flooded cells
    const activeList: ActiveFloodCell[] = [];
    for (const k of toProbe) {
      const gx = Math.floor(k / GRID_STRIDE);
      const gz = k - gx * GRID_STRIDE;
      const info = this.terrain.sampleGridCellForWater(gx, gz);
      const [wx, wz] = this.gridToWorld(gx, gz);
      const rv = this.terrain.sampleProceduralRiverForWater(wx, wz);
      const riverSurf = rv.surfaceY + rainRise;
      const touchesRiverEdge =
        rv.dist <= rv.halfWidth + 3.8 && info.groundY < riverSurf - 0.02 && info.diggable;

      const existing = this.cells.get(k);
      if (!existing && !touchesRiverEdge && info.dugDepth <= 0.08) {
        continue;
      }

      const cell = existing ?? this.getOrCreateCell(gx, gz, info.groundY);

      // Soil excavation: if dry ground drops underneath, water surface tracks down with ground (never creates phantom water!)
      const drop = cell.lastGroundY - info.groundY;
      if (drop > 0.005) {
        if (cell.surfaceY <= cell.lastGroundY + 0.015) {
          cell.surfaceY = info.groundY;
        } else {
          // Existing flooded water settles proportionally into the deepened pit, capped by hydraulic head
          cell.surfaceY = Math.max(info.groundY, Math.min(cell.surfaceY - drop * 0.35, Math.max(info.groundY, cell.sourceCapY)));
        }
      }

      // Soil fill displacement: rising ground squeezes old water outward into lower neighboring cells!
      const rise = info.groundY - cell.lastGroundY;
      if (rise > 0.01 && cell.surfaceY > cell.lastGroundY + 0.01) {
        const displaced = Math.min(cell.surfaceY - cell.lastGroundY, rise);
        const lowerNeighbors: ActiveFloodCell[] = [];
        for (let n = 0; n < 8; n++) {
          const ngx = gx + DIR_DX[n];
          const ngz = gz + DIR_DZ[n];
          if (ngx < 1 || ngx >= maxG || ngz < 1 || ngz >= maxG) continue;
          const nInfo = this.terrain.sampleGridCellForWater(ngx, ngz);
          if (nInfo.groundY < info.groundY + 0.4) {
            const nb = this.getOrCreateCell(ngx, ngz, nInfo.groundY);
            lowerNeighbors.push(nb);
          }
        }
        if (lowerNeighbors.length > 0 && displaced > 0) {
          const share = displaced / lowerNeighbors.length;
          for (const nb of lowerNeighbors) {
            nb.surfaceY = Math.min(Math.max(nb.surfaceY, nb.lastGroundY) + share, Math.max(cell.sourceCapY, nb.sourceCapY));
            nb.sourceCapY = Math.max(nb.sourceCapY, cell.sourceCapY);
            nb.fromRiver = nb.fromRiver || cell.fromRiver;
            nb.wetness = Math.max(nb.wetness, 0.85);
          }
        }
        if (cell.surfaceY < info.groundY) {
          cell.surfaceY = info.groundY;
        }
        this.visualDirty = true;
      }
      cell.lastGroundY = info.groundY;

      if (cell.surfaceY < info.groundY) {
        cell.surfaceY = info.groundY;
      }

      // Direct river/lake connection boundary: feed gradual inflow ONLY up to riverSurf (never uphill!)
      if (touchesRiverEdge && rv.dist > rv.halfWidth * 0.45 && info.dugDepth > 0.02) {
        cell.fromRiver = true;
        cell.sourceCapY = Math.max(cell.sourceCapY, riverSurf);
        const target = riverSurf;
        if (cell.surfaceY < target) {
          const fillStep = Math.min(target - cell.surfaceY, 2.6 * stepDt);
          cell.surfaceY += fillStep;
          this.visualDirty = true;
        }
      }

      // Rain puddle accumulation ONLY in concave dug depressions (shallow slow fill, drains/evaporates dry in clear weather)
      if (!cell.fromRiver && info.dugDepth > 0.14) {
        if (rainIntensity > 0.1) {
          const maxPuddleSurf = info.groundY + 0.26;
          if (cell.surfaceY < maxPuddleSurf) {
            cell.surfaceY = Math.min(maxPuddleSurf, cell.surfaceY + 0.048 * rainIntensity * stepDt);
            cell.sourceCapY = Math.max(cell.sourceCapY, cell.surfaceY);
            cell.wetness = Math.max(cell.wetness, 0.25);
            this.visualDirty = true;
          }
        } else if (cell.surfaceY > info.groundY) {
          cell.surfaceY = Math.max(info.groundY, cell.surfaceY - 0.015 * stepDt);
          this.visualDirty = true;
        }
      }

      activeList.push(cell);
    }

    // 3. Gradual hydraulic flow pass: water flows strictly from higher surfaceY to lower surfaceY / lower ground
    const deltas = new Map<number, { dH: number; fx: number; fz: number; capY: number; river: boolean }>();
    const addDelta = (k: number, dH: number, fx: number, fz: number, capY: number, river: boolean) => {
      let d = deltas.get(k);
      if (!d) {
        d = { dH: 0, fx: 0, fz: 0, capY: -Infinity, river: false };
        deltas.set(k, d);
      }
      d.dH += dH;
      d.fx += fx;
      d.fz += fz;
      if (capY > d.capY) d.capY = capY;
      if (river) d.river = true;
    };

    const maxPipeSpeed = clamp(7.5 * stepDt, 0.14, 1.15);
    for (let i = 0; i < activeList.length; i++) {
      const a = activeList[i];
      const depthA = a.surfaceY - a.lastGroundY;
      if (depthA <= 0.012) continue;

      let totalWant = 0;
      const outFlows: Array<{ cell: ActiveFloodCell; diff: number; dx: number; dz: number }> = [];

      for (let n = 0; n < 8; n++) {
        const ngx = a.gx + DIR_DX[n];
        const ngz = a.gz + DIR_DZ[n];
        if (ngx < 1 || ngx >= maxG || ngz < 1 || ngz >= maxG) continue;

        const bInfo = this.terrain.sampleGridCellForWater(ngx, ngz);
        if (!bInfo.diggable) continue;

        // Check river/lake channel directly or dug/disturbed cells (never spill across untouched flat dry land outside bank)
        const existingB = this.cells.get(cellKey(ngx, ngz));
        if (!existingB && bInfo.groundY >= a.surfaceY - 0.015) continue;
        // Stop spilling wildly onto untouched flat forest ground unless truly lower inside a dug trench/basin
        if (!existingB && bInfo.dugDepth <= 0.02 && bInfo.groundY >= a.surfaceY - 0.04) continue;

        const b = existingB ?? this.getOrCreateCell(ngx, ngz, bInfo.groundY);
        const effB = Math.max(b.lastGroundY, b.surfaceY);
        const diff = (a.surfaceY - effB) * DIR_WT[n];
        // Strictly NEVER flow uphill: water in A only moves to B if water surface A > max(ground B, water B)
        if (diff > 0.012) {
          outFlows.push({ cell: b, diff, dx: DIR_DX[n], dz: DIR_DZ[n] });
          totalWant += diff;
        }
      }

      if (outFlows.length === 0 || totalWant <= 0) continue;

      // Also check if river source feeds A continuously during outflow
      const budget = Math.min(depthA * 0.72, maxPipeSpeed);
      let spent = 0;
      for (const f of outFlows) {
        const frac = f.diff / totalWant;
        const move = Math.min(budget * frac, f.diff * 0.46);
        if (move <= 1e-4) continue;
        spent += move;
        const flowCap = Math.max(f.cell.sourceCapY, Math.min(a.sourceCapY, a.surfaceY));
        addDelta(f.cell.key, move, f.dx * move, f.dz * move, flowCap, a.fromRiver);
      }
      if (spent > 0) {
        const [wx, wz] = this.gridToWorld(a.gx, a.gz);
        const rv = this.terrain.sampleProceduralRiverForWater(wx, wz);
        const atRiverEdge =
          a.fromRiver && rv.dist <= rv.halfWidth + 3.8 && a.lastGroundY < rv.surfaceY + rainRise - 0.02;
        if (!atRiverEdge) {
          addDelta(a.key, -spent, 0, 0, a.sourceCapY, a.fromRiver);
        }
      }
    }

    // 4. Apply hydraulic deltas, update capillary wetness & prune completely dry untouched cells
    for (const [k, d] of deltas.entries()) {
      const c = this.cells.get(k);
      if (!c) continue;
      if (d.river) c.fromRiver = true;
      if (d.capY > c.sourceCapY) c.sourceCapY = d.capY;
      const capMax = c.fromRiver ? Math.max(c.lastGroundY, c.sourceCapY) : c.lastGroundY + 0.28;
      c.surfaceY = clamp(c.surfaceY + d.dH, c.lastGroundY, capMax);
      if (d.dH > 0.001) {
        const fLen = Math.hypot(d.fx, d.fz);
        if (fLen > 1e-5) {
          c.flowX = c.flowX * 0.5 + (d.fx / fLen) * 0.5;
          c.flowZ = c.flowZ * 0.5 + (d.fz / fLen) * 0.5;
          c.flowSpeed = clamp(fLen / Math.max(0.05, stepDt) * 1.8, 0.35, 3.2);
        }
        this.visualDirty = true;
      } else if (d.dH < -0.001) {
        this.visualDirty = true;
      }
    }

    this.activeWorkSet.clear();
    for (const [k, c] of this.cells.entries()) {
      const depth = c.surfaceY - c.lastGroundY;
      const targetWet = depth > 0.012 ? 1.0 : 0.0;
      if (targetWet > c.wetness) {
        c.wetness = Math.min(1, c.wetness + stepDt * 3.0);
        // Capillary dark damp margin 1 cell outward from standing water
        if (depth > 0.025) {
          for (let n = 0; n < 4; n++) {
            const ngx = c.gx + DIR_DX[n];
            const ngz = c.gz + DIR_DZ[n];
            if (ngx < 1 || ngx >= maxG || ngz < 1 || ngz >= maxG) continue;
            const nb = this.cells.get(cellKey(ngx, ngz));
            if (nb && nb.wetness < 0.58) {
              nb.wetness = Math.min(0.58, nb.wetness + stepDt * 1.6);
            }
          }
        }
      } else if (c.wetness > targetWet) {
        c.wetness = Math.max(0, c.wetness - stepDt * 0.06);
      }

      const wetBucket = Math.round(c.wetness * 4);
      if (wetBucket !== c.lastWetBucket) {
        c.lastWetBucket = wetBucket;
        this.activeVersion++;
        this.terrain.markChunkDirtyAtGrid(c.gx, c.gz);
      }

      if (depth > 0.0005 || c.wetness > 0.015) {
        this.activeWorkSet.add(k);
        if (depth <= 0.012) {
          c.flowSpeed *= 0.85;
        }
      } else {
        this.activeVersion++;
        this.cells.delete(k);
      }
    }

    if (this.visualDirty || this.lastVisualCellCount !== this.activeWorkSet.size) {
      this.activeVersion++;
      this.rebuildMeshIfAvailable();
      this.visualDirty = false;
      this.lastVisualCellCount = this.activeWorkSet.size;
    }
  }

  getActiveVersion(): number {
    return this.activeVersion;
  }

  private rebuildMeshIfAvailable(): void {
    if (!this.mesh || !this.positions || !this.uvs || !this.colors || !this.entity) return;
    let qCount = 0;
    const cs = this.terrain.cellSize;
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;

    for (const c of this.cells.values()) {
      if (qCount >= MAX_RENDER_QUADS) break;
      const depth = c.surfaceY - c.lastGroundY;
      if (depth <= 0.014) continue;

      const [cx, cz] = this.gridToWorld(c.gx, c.gz);
      const rv = this.terrain.sampleProceduralRiverForWater(cx, cz);
      // Avoid double-drawing water quads deep inside existing center river/lake channel
      if (rv.dist < rv.halfWidth * 0.65 && c.surfaceY <= rv.surfaceY + 0.36) continue;
      const half = cs * 0.5;
      minX = Math.min(minX, cx - half);
      minY = Math.min(minY, c.lastGroundY);
      minZ = Math.min(minZ, cz - half);
      maxX = Math.max(maxX, cx + half);
      maxY = Math.max(maxY, c.surfaceY + 0.2);
      maxZ = Math.max(maxZ, cz + half);

      const cornerCoords: Array<[number, number, number, number]> = [
        [cx - half, cz - half, -1, -1],
        [cx + half, cz - half, 1, -1],
        [cx - half, cz + half, -1, 1],
        [cx + half, cz + half, 1, 1],
      ];

      const vBase = qCount * 4;
      for (let ci = 0; ci < 4; ci++) {
        const [vx, vz, sx, sz] = cornerCoords[ci];
        const vIdx = vBase + ci;
        const nbX = this.cells.get(cellKey(c.gx + sx, c.gz));
        const nbZ = this.cells.get(cellKey(c.gx, c.gz + sz));
        const nbXZ = this.cells.get(cellKey(c.gx + sx, c.gz + sz));

        const depthOfCell = (cell: ActiveFloodCell | undefined): number =>
          cell ? Math.max(0, cell.surfaceY - cell.lastGroundY) : 0;
        const dX = depthOfCell(nbX);
        const dZ = depthOfCell(nbZ);
        const dXZ = depthOfCell(nbXZ);

        let ySum = c.surfaceY;
        let dSum = depth;
        let cnt = 1;
        if (nbX && dX > 0.012) {
          ySum += nbX.surfaceY;
          dSum += dX;
          cnt++;
        }
        if (nbZ && dZ > 0.012) {
          ySum += nbZ.surfaceY;
          dSum += dZ;
          cnt++;
        }
        if (nbXZ && dXZ > 0.012) {
          ySum += nbXZ.surfaceY;
          dSum += dXZ;
          cnt++;
        }
        const dryNeighbors = (dX <= 0.012 ? 1 : 0) + (dZ <= 0.012 ? 1 : 0) + (dXZ <= 0.012 ? 1 : 0);
        const avgSurf = ySum / cnt;
        const avgDepth = dSum / cnt;
        const isEdge = dryNeighbors >= 2;
        const cornerY = isEdge ? avgSurf - 0.03 : avgSurf + 0.02;

        const cDepthCol = clamp(avgDepth / 1.1, 0, 1);
        const rByte = Math.round((this.shallowCol.r + (this.deepCol.r - this.shallowCol.r) * cDepthCol) * 255);
        const gByte = Math.round((this.shallowCol.g + (this.deepCol.g - this.shallowCol.g) * cDepthCol) * 255);
        const bByte = Math.round((this.shallowCol.b + (this.deepCol.b - this.shallowCol.b) * cDepthCol) * 255);
        const cornerAlpha = isEdge
          ? Math.round(clamp(avgDepth * 140, 20, 72))
          : dryNeighbors === 1
            ? Math.round(clamp(avgDepth * 300, 75, 165))
            : Math.round(clamp(avgDepth * 420, 110, 218));

        this.positions[vIdx * 3] = vx;
        this.positions[vIdx * 3 + 1] = cornerY;
        this.positions[vIdx * 3 + 2] = vz;
        this.uvs[vIdx * 2] = vx * 0.14;
        this.uvs[vIdx * 2 + 1] = vz * 0.14;
        this.colors[vIdx * 4] = rByte;
        this.colors[vIdx * 4 + 1] = gByte;
        this.colors[vIdx * 4 + 2] = bByte;
        this.colors[vIdx * 4 + 3] = cornerAlpha;
      }
      qCount++;
    }

    const mi = this.entity.render?.meshInstances[0];
    if (qCount === 0) {
      this.entity.enabled = false;
      if (mi) mi.visible = false;
      return;
    }

    this.mesh.setPositions(this.positions);
    this.mesh.setUvs(0, this.uvs);
    this.mesh.setColors32(this.colors);
    this.mesh.update(PRIMITIVE_TRIANGLES, false);
    if (mi) {
      mi.visible = true;
      if (mi.mesh?.primitive?.[0]) {
        mi.mesh.primitive[0].count = qCount * 6;
      }
    }
    if (this.entity.render) {
      this.entity.render.customAabb = new BoundingBox(
        new Vec3((minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5),
        new Vec3((maxX - minX) * 0.5 + 2, (maxY - minY) * 0.5 + 2, (maxZ - minZ) * 0.5 + 2),
      );
    }
    this.entity.enabled = true;
  }

  exportSaveData(): DugWaterSaveData | undefined {
    if (this.cells.size === 0) return undefined;
    const saved: DugWaterSaveCell[] = [];
    for (const c of this.cells.values()) {
      if (c.surfaceY - c.lastGroundY > 0.012 || c.wetness > 0.05) {
        saved.push({
          gx: c.gx,
          gz: c.gz,
          surfaceY: Number(c.surfaceY.toFixed(3)),
          wetness: Number(c.wetness.toFixed(2)),
        });
      }
    }
    return saved.length > 0 ? { cells: saved } : undefined;
  }

  restoreSaveData(data: DugWaterSaveData | undefined): void {
    this.reset();
    if (!data || !Array.isArray(data.cells)) return;
    const maxG = this.terrain.chunkCountPerSide * this.terrain.chunkCells;
    for (const sc of data.cells) {
      if (
        !sc ||
        !Number.isInteger(sc.gx) ||
        !Number.isInteger(sc.gz) ||
        sc.gx < 1 ||
        sc.gx >= maxG ||
        sc.gz < 1 ||
        sc.gz >= maxG ||
        !Number.isFinite(sc.surfaceY)
      ) {
        continue;
      }
      const info = this.terrain.sampleGridCellForWater(sc.gx, sc.gz);
      const cell = this.getOrCreateCell(sc.gx, sc.gz, info.groundY);
      cell.surfaceY = Math.max(info.groundY, sc.surfaceY);
      cell.sourceCapY = cell.surfaceY;
      cell.wetness = clamp(Number.isFinite(sc.wetness) ? sc.wetness : 0.8, 0, 1);
      cell.lastWetBucket = Math.round(cell.wetness * 4);
      cell.fromRiver = cell.surfaceY > info.groundY + 0.02;
      this.terrain.markChunkDirtyAtGrid(sc.gx, sc.gz);
    }
    this.visualDirty = true;
    this.rebuildMeshIfAvailable();
  }

  reset(): void {
    for (const c of this.cells.values()) {
      this.terrain.markChunkDirtyAtGrid(c.gx, c.gz);
    }
    this.cells.clear();
    this.activeWorkSet.clear();
    this.simAccumSec = 0;
    this.visualDirty = true;
    this.lastVisualCellCount = 0;
    if (this.entity) {
      this.entity.enabled = false;
      const mi = this.entity.render?.meshInstances[0];
      if (mi) mi.visible = false;
    }
  }

  destroy(): void {
    this.mesh?.destroy();
    this.entity?.destroy();
  }
}
