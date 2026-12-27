import {
  BUFFER_DYNAMIC,
  BoundingBox,
  Entity,
  GraphicsDevice,
  Mat4,
  MeshInstance,
  Quat,
  Vec3,
  VertexBuffer,
  VertexFormat,
  type Material,
} from 'playcanvas';
import { mergeGeometries, trsMatrix, type GeometryPart } from '../core/geometryBuilder';
import type { ParticlePool } from '../core/particlePool';
import { setSlopeRotationQuat } from '../vehicles/groundSuspension';
import { CollisionWorld, type StaticObbObstacle } from './collisionWorld';
import {
  buildFracturedRockGeometry,
  type RockColliderProfile,
  type RockShapeKind,
} from './rockGenerator';
import type { TerrainSurface } from './terrainTypes';

export interface BreakableRockPlacement {
  id: string;
  x: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  yaw: number;
  kind: RockShapeKind;
  crack: number;
  volumeM3?: number;
}

export interface BreakableRockEntry {
  spec: BreakableRockPlacement;
  y: number;
  hp: number;
  maxHp: number;
  broken: boolean;
  crackTier: number;
  volumeM3: number;
  radius: number;
  height: number;
  profile: RockColliderProfile;
  obstacleId: string;
}

export interface BrokenRockChunk {
  id: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
  scale: number;
  volumeM3: number;
  remainingM3: number;
  seed: number;
}

export interface BreakableRocksSaveData {
  brokenIds: string[];
  damagedHp?: Record<string, number>;
  chunks: Array<{
    id: string;
    x: number;
    y: number;
    z: number;
    yaw: number;
    pitch: number;
    roll: number;
    scale: number;
    volumeM3: number;
    remainingM3: number;
    seed: number;
  }>;
}

const MAX_BROKEN_CHUNKS = 96;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * Default quarry breakable boulders — marked with bright gold-quartz mineral veins
 * so players immediately tell them apart from unbreakable cliffs and river bedrock.
 */
export const DEFAULT_BREAKABLE_QUARRY_BOULDERS: readonly BreakableRockPlacement[] = [
  { id: 'qb-0', x: -31.8, z: -7.5, sx: 1.7, sy: 1.45, sz: 1.5, yaw: 28, kind: 'blockyBoulder', crack: 0.94, volumeM3: 5.4 },
  { id: 'qb-1', x: -30.2, z: -3.2, sx: 1.25, sy: 1.15, sz: 1.15, yaw: 112, kind: 'sharpChunk', crack: 0.98, volumeM3: 4.2 },
  { id: 'qb-2', x: -31.0, z: 16.5, sx: 1.65, sy: 1.35, sz: 1.45, yaw: 52, kind: 'weatheredBoulder', crack: 0.88, volumeM3: 5.2 },
  { id: 'qb-3', x: -29.0, z: 19.8, sx: 1.2, sy: 1.25, sz: 1.1, yaw: 195, kind: 'sharpChunk', crack: 0.92, volumeM3: 4.0 },
  { id: 'qb-4', x: -11.5, z: 28.4, sx: 1.7, sy: 1.05, sz: 1.35, yaw: 80, kind: 'flatSlab', crack: 0.85, volumeM3: 4.6 },
  { id: 'qb-5', x: -7.5, z: 29.0, sx: 1.28, sy: 1.55, sz: 1.15, yaw: 140, kind: 'tallColumn', crack: 0.96, volumeM3: 4.8 },
  { id: 'qb-6', x: 18.0, z: 25.4, sx: 1.7, sy: 1.38, sz: 1.48, yaw: 35, kind: 'blockyBoulder', crack: 0.9, volumeM3: 5.4 },
  { id: 'qb-7', x: 20.6, z: 22.8, sx: 1.18, sy: 0.95, sz: 1.1, yaw: 210, kind: 'sharpChunk', crack: 0.94, volumeM3: 3.8 },
  { id: 'qb-8', x: 20.8, z: -21.2, sx: 1.52, sy: 1.25, sz: 1.4, yaw: 68, kind: 'wideOutcrop', crack: 0.84, volumeM3: 4.9 },
  { id: 'qb-9', x: 18.2, z: -23.6, sx: 1.18, sy: 1.32, sz: 1.12, yaw: 160, kind: 'blockyBoulder', crack: 0.95, volumeM3: 4.2 },
  { id: 'qb-10', x: -17.0, z: -28.4, sx: 1.45, sy: 1.2, sz: 1.3, yaw: 245, kind: 'weatheredBoulder', crack: 0.88, volumeM3: 4.5 },
  { id: 'qb-11', x: -32.2, z: -20.2, sx: 1.4, sy: 1.3, sz: 1.25, yaw: 44, kind: 'sharpChunk', crack: 0.95, volumeM3: 4.6 },
  { id: 'qb-12', x: -28.5, z: 11.2, sx: 1.32, sy: 1.18, sz: 1.22, yaw: 132, kind: 'blockyBoulder', crack: 0.92, volumeM3: 4.4 },
  { id: 'qb-13', x: 4.5, z: -27.6, sx: 1.45, sy: 1.1, sz: 1.28, yaw: 302, kind: 'flatSlab', crack: 0.88, volumeM3: 4.5 },
  // Conveniently reachable mineralized ore boulders near the excavator dig zone
  { id: 'qb-14', x: -10.2, z: 18.5, sx: 1.35, sy: 1.22, sz: 1.25, yaw: 74, kind: 'blockyBoulder', crack: 0.96, volumeM3: 5.0 },
  { id: 'qb-15', x: -20.5, z: 14.5, sx: 1.22, sy: 1.12, sz: 1.16, yaw: 215, kind: 'sharpChunk', crack: 0.95, volumeM3: 4.5 },
];

/**
 * Manages mineralized breakable quarry boulders and the scoopable rock chunks
 * produced when shattered by the excavator's hydraulic breaker attachment.
 * Uses 1 merged mesh for intact boulders + 1 hardware-instanced mesh for broken chunks.
 */
export class BreakableRockSystem {
  readonly root: Entity;
  private readonly device: GraphicsDevice | null;
  private readonly rockMat: Material | null;
  private readonly rocks: BreakableRockEntry[] = [];
  private readonly chunks: BrokenRockChunk[] = [];
  private readonly terrain: TerrainSurface;
  private readonly collision: CollisionWorld;
  private readonly specs: readonly BreakableRockPlacement[];

  private unbrokenEntity: Entity | null = null;
  private unbrokenMi: MeshInstance | null = null;
  private chunkEntity: Entity | null = null;
  private chunkVb: VertexBuffer | null = null;
  private chunkMi: MeshInstance | null = null;
  private readonly chunkMatrices = new Float32Array(MAX_BROKEN_CHUNKS * 16);

  private readonly scratchMat = new Mat4();
  private readonly scratchPos = new Vec3();
  private readonly scratchQuat = new Quat();
  private readonly scratchScale = new Vec3();
  private chunkSeq = 1;
  private lowDetail = false;

  constructor(
    terrain: TerrainSurface,
    collision: CollisionWorld,
    device: GraphicsDevice | null = null,
    rockMat: Material | null = null,
    specs: readonly BreakableRockPlacement[] = DEFAULT_BREAKABLE_QUARRY_BOULDERS,
  ) {
    this.root = new Entity('BreakableRocksRoot');
    this.device = device;
    this.rockMat = rockMat;
    this.terrain = terrain;
    this.collision = collision;
    this.specs = specs;

    this.initEntities();
    this.initRocks(false);
  }

  private initEntities(): void {
    if (!this.device || !this.rockMat) return;
    const vbFormat = VertexFormat.getDefaultInstancingFormat(this.device);

    this.unbrokenEntity = new Entity('QuarryBreakableBoulders');
    this.root.addChild(this.unbrokenEntity);

    const chunkBuilt = buildFracturedRockGeometry({
      kind: 'sharpChunk',
      seed: 9101,
      scaleX: 0.42,
      scaleY: 0.34,
      scaleZ: 0.4,
      mossAmount: 0,
      crackAmount: 0.92,
      breakableVein: 0.45,
      detailLevel: 'low',
    });
    const chunkMesh = mergeGeometries(this.device, [{ geometry: chunkBuilt.geometry }], true);
    this.chunkVb = new VertexBuffer(this.device, vbFormat, MAX_BROKEN_CHUNKS, {
      data: this.chunkMatrices.buffer as ArrayBuffer,
      usage: BUFFER_DYNAMIC,
    });
    this.chunkMi = new MeshInstance(chunkMesh, this.rockMat);
    this.chunkMi.setInstancing(this.chunkVb, true);
    this.chunkMi.instancingCount = 0;

    this.chunkEntity = new Entity('BrokenRockChunksInstanced');
    this.chunkEntity.addComponent('render', {
      meshInstances: [this.chunkMi],
      castShadows: false,
      receiveShadows: true,
    });
    if (this.chunkEntity.render) {
      this.chunkEntity.render.customAabb = new BoundingBox(new Vec3(0, 6, 0), new Vec3(70, 20, 70));
    }
    this.root.addChild(this.chunkEntity);
  }

  private initRocks(lowDetail: boolean): void {
    this.lowDetail = lowDetail;
    for (const r of this.rocks) {
      if (!r.broken) {
        this.collision.removeStaticObstacle(r.obstacleId);
      }
    }
    this.rocks.length = 0;

    for (let i = 0; i < this.specs.length; i++) {
      const b = this.specs[i];
      const rawTerrain = this.terrain as TerrainSurface & {
        sampleRawGroundHeight?: (x: number, z: number) => number;
      };
      const by = rawTerrain.sampleRawGroundHeight
        ? rawTerrain.sampleRawGroundHeight(b.x, b.z)
        : this.terrain.sampleHeight(b.x, b.z);
      const yBase = by - 0.28;
      const built = buildFracturedRockGeometry({
        kind: b.kind,
        seed: 3300 + i * 43,
        scaleX: b.sx,
        scaleY: b.sy,
        scaleZ: b.sz,
        mossAmount: 0,
        crackAmount: b.crack,
        breakableVein: 0.92,
        detailLevel: lowDetail ? 'low' : 'high',
      });
      const obsId = `breakable-rock-${b.id}`;
      const obs: StaticObbObstacle = CollisionWorld.createRockObbObstacle(
        obsId,
        b.x,
        yBase,
        b.z,
        b.yaw,
        0,
        0,
        1,
        1,
        1,
        built.profile,
      );
      this.collision.addStaticObstacle(obs);
      this.collision.registerVisualRock({
        id: obsId,
        source: 'breakable-quarry',
        x: b.x,
        y: yBase,
        z: b.z,
        height: built.height,
      });

      const estVol = b.volumeM3 ?? clamp(b.sx * b.sy * b.sz * 2.2, 3.2, 7.5);
      this.rocks.push({
        spec: b,
        y: yBase,
        hp: 1.0,
        maxHp: 1.0,
        broken: false,
        crackTier: 0,
        volumeM3: estVol,
        radius: Math.max(0.85, built.radius),
        height: Math.max(0.9, built.height),
        profile: built.profile,
        obstacleId: obsId,
      });
    }
    this.rebuildUnbrokenMesh();
    this.syncChunkInstances();
  }

  setDetailLow(low: boolean): void {
    if (this.lowDetail === low) return;
    this.lowDetail = low;
    this.rebuildUnbrokenMesh();
  }

  setActiveRange(playerX: number, playerZ: number): void {
    const dist = Math.hypot(playerX, playerZ);
    const show = dist < 240;
    if (this.unbrokenEntity) this.unbrokenEntity.enabled = show;
    if (this.chunkEntity) this.chunkEntity.enabled = show && this.chunks.length > 0;
  }

  private rebuildUnbrokenMesh(): void {
    if (!this.device || !this.rockMat || !this.unbrokenEntity) return;
    const parts: GeometryPart[] = [];
    for (let i = 0; i < this.rocks.length; i++) {
      const r = this.rocks[i];
      if (r.broken) continue;
      const dmg = clamp(1 - r.hp / r.maxHp, 0, 1);
      const built = buildFracturedRockGeometry({
        kind: r.spec.kind,
        seed: 3300 + i * 43,
        scaleX: r.spec.sx,
        scaleY: r.spec.sy,
        scaleZ: r.spec.sz,
        mossAmount: 0,
        crackAmount: r.spec.crack,
        breakableVein: 0.94,
        damageAmount: dmg,
        detailLevel: this.lowDetail ? 'low' : 'high',
      });
      parts.push({
        geometry: built.geometry,
        transform: trsMatrix(r.spec.x, r.y, r.spec.z, 0, r.spec.yaw, 0),
      });
    }

    if (parts.length === 0) {
      if (this.unbrokenEntity.render) {
        this.unbrokenEntity.removeComponent('render');
      }
      this.unbrokenMi?.mesh?.destroy();
      this.unbrokenMi = null;
      return;
    }

    const merged = mergeGeometries(this.device, parts, true);
    if (this.unbrokenMi) {
      const oldMesh = this.unbrokenMi.mesh;
      this.unbrokenMi.mesh = merged;
      oldMesh?.destroy();
      if (!this.unbrokenEntity.render) {
        this.unbrokenEntity.addComponent('render', {
          meshInstances: [this.unbrokenMi],
          castShadows: true,
          receiveShadows: true,
        });
      }
    } else {
      this.unbrokenMi = new MeshInstance(merged, this.rockMat);
      this.unbrokenEntity.addComponent('render', {
        meshInstances: [this.unbrokenMi],
        castShadows: true,
        receiveShadows: true,
      });
    }
  }

  private syncChunkInstances(): void {
    if (!this.chunkVb || !this.chunkMi || !this.chunkEntity) return;
    const count = Math.min(this.chunks.length, MAX_BROKEN_CHUNKS);
    this.chunkMi.instancingCount = count;
    this.chunkEntity.enabled = count > 0;
    if (count === 0) return;

    for (let i = 0; i < count; i++) {
      const c = this.chunks[i];
      const frac = clamp(c.remainingM3 / Math.max(0.05, c.volumeM3), 0, 1);
      const s = c.scale * (0.35 + 0.65 * Math.cbrt(frac));
      this.scratchPos.set(c.x, c.y + 0.08 * s, c.z);
      setSlopeRotationQuat(this.scratchQuat, c.yaw, c.pitch, c.roll);
      this.scratchScale.set(s, s * 0.88, s);
      this.scratchMat.setTRS(this.scratchPos, this.scratchQuat, this.scratchScale);
      this.chunkMatrices.set(this.scratchMat.data, i * 16);
    }
    this.chunkVb.unlock();
  }

  /**
   * Tests a world-space ray against unbroken breakable boulders.
   */
  raycast(
    origin: Vec3,
    dir: Vec3,
    maxDist = 64,
  ): { hit: boolean; rockId: string; x: number; y: number; z: number; distance: number } {
    let bestDist = Infinity;
    let bestRock: BreakableRockEntry | null = null;
    let hitX = 0;
    let hitY = 0;
    let hitZ = 0;

    for (let i = 0; i < this.rocks.length; i++) {
      const r = this.rocks[i];
      if (r.broken) continue;
      const cx = r.spec.x;
      const cy = r.y + r.height * 0.55;
      const cz = r.spec.z;
      const rad = Math.max(r.radius * 0.86, 1.05);

      const ocX = origin.x - cx;
      const ocY = origin.y - cy;
      const ocZ = origin.z - cz;
      const b = ocX * dir.x + ocY * dir.y + ocZ * dir.z;
      const c = ocX * ocX + ocY * ocY + ocZ * ocZ - rad * rad;
      const disc = b * b - c;
      if (disc < 0) continue;
      const t = -b - Math.sqrt(disc);
      const hitT = t >= 0 ? t : -b + Math.sqrt(disc);
      if (hitT < 0 || hitT > maxDist || hitT >= bestDist) continue;

      bestDist = hitT;
      bestRock = r;
      hitX = origin.x + dir.x * hitT;
      hitY = clamp(origin.y + dir.y * hitT, r.y + 0.2, r.y + r.height + 0.15);
      hitZ = origin.z + dir.z * hitT;
    }

    if (!bestRock) {
      return { hit: false, rockId: '', x: 0, y: 0, z: 0, distance: Infinity };
    }
    return {
      hit: true,
      rockId: bestRock.spec.id,
      x: hitX,
      y: hitY,
      z: hitZ,
      distance: bestDist,
    };
  }

  hasRockNear(worldX: number, worldZ: number, maxRadius = 2.4): BreakableRockEntry | null {
    let best: BreakableRockEntry | null = null;
    let bestDist = Infinity;
    for (let i = 0; i < this.rocks.length; i++) {
      const r = this.rocks[i];
      if (r.broken) continue;
      const d = Math.hypot(r.spec.x - worldX, r.spec.z - worldZ);
      if (d <= r.radius + maxRadius && d < bestDist) {
        best = r;
        bestDist = d;
      }
    }
    return best;
  }

  /**
   * Hammers the closest breakable boulder near `(worldX, worldZ)` and spawns
   * chip/dust bursts. When HP reaches 0, removes the rock collider and splits
   * its volume cleanly into loose scoopable chunks.
   */
  applyHammerDamage(
    worldX: number,
    worldZ: number,
    radius: number,
    damageDelta: number,
    particles?: ParticlePool,
  ): { hitRock: boolean; shattered: boolean; rockX: number; rockY: number; rockZ: number } {
    const rock = this.hasRockNear(worldX, worldZ, radius);
    if (!rock) {
      return { hitRock: false, shattered: false, rockX: worldX, rockY: 0, rockZ: worldZ };
    }

    rock.hp = Math.max(0, rock.hp - damageDelta);
    const dmg = clamp(1 - rock.hp / rock.maxHp, 0, 1);
    const newTier = rock.hp <= 0 ? 4 : Math.floor(dmg * 3.5);
    const strikeY = rock.y + rock.height * 0.65;

    if (particles) {
      for (let i = 0; i < 3; i++) {
        particles.emitDirtChunk(
          worldX + (Math.random() - 0.5) * 0.45,
          strikeY + 0.15,
          worldZ + (Math.random() - 0.5) * 0.45,
          (Math.random() - 0.5) * 5.2,
          2.6 + Math.random() * 2.8,
          (Math.random() - 0.5) * 5.2,
          0.45 + Math.random() * 0.25,
          0.48,
        );
      }
      particles.emitDust(
        worldX,
        strikeY,
        worldZ,
        (Math.random() - 0.5) * 1.4,
        1.1,
        (Math.random() - 0.5) * 1.4,
        0.38,
        1.1,
        0.55,
      );
    }

    if (rock.hp <= 0.001) {
      rock.broken = true;
      rock.hp = 0;
      this.collision.removeStaticObstacle(rock.obstacleId);
      this.spawnChunksForRock(rock, particles);
      this.rebuildUnbrokenMesh();
      this.syncChunkInstances();
      return { hitRock: true, shattered: true, rockX: rock.spec.x, rockY: strikeY, rockZ: rock.spec.z };
    }

    if (newTier !== rock.crackTier) {
      rock.crackTier = newTier;
      this.rebuildUnbrokenMesh();
    }
    return { hitRock: true, shattered: false, rockX: rock.spec.x, rockY: strikeY, rockZ: rock.spec.z };
  }

  private spawnChunksForRock(rock: BreakableRockEntry, particles?: ParticlePool): void {
    const count = 6;
    const perChunkVol = rock.volumeM3 / count;

    for (let i = 0; i < count; i++) {
      if (this.chunks.length >= MAX_BROKEN_CHUNKS) {
        // Merge oldest chunk into nearest or recycle oldest empty space while keeping pool cap strict
        this.chunks.shift();
      }
      const ang = (i / count) * Math.PI * 2 + (rock.spec.yaw * Math.PI) / 180 + (i % 2) * 0.3;
      const spread = 0.55 + (i % 3) * 0.42;
      const cx = rock.spec.x + Math.cos(ang) * spread;
      const cz = rock.spec.z + Math.sin(ang) * spread;
      const cy = this.terrain.sampleHeight(cx, cz);

      this.chunks.push({
        id: `chunk-${this.chunkSeq++}`,
        x: cx,
        y: cy,
        z: cz,
        yaw: (i * 67 + rock.spec.yaw) % 360,
        pitch: ((i % 3) - 1) * 14,
        roll: (((i + 1) % 3) - 1) * 12,
        scale: 0.92 + (i % 3) * 0.16,
        volumeM3: perChunkVol,
        remainingM3: perChunkVol,
        seed: 700 + i * 29,
      });
    }

    if (particles) {
      for (let i = 0; i < 8; i++) {
        particles.emitDirtChunk(
          rock.spec.x + (Math.random() - 0.5) * 1.1,
          rock.y + 0.7,
          rock.spec.z + (Math.random() - 0.5) * 1.1,
          (Math.random() - 0.5) * 6.5,
          3.4 + Math.random() * 2.5,
          (Math.random() - 0.5) * 6.5,
          0.65,
          0.7,
        );
      }
      particles.emitDust(
        rock.spec.x,
        rock.y + 0.9,
        rock.spec.z,
        0,
        1.5,
        0,
        1.1,
        2.6,
        0.95,
      );
    }
  }

  /**
   * Scoops up to `maxTakeM3` of loose broken rock chunks within `radius` of
   * the bucket lip. Solid unbroken rocks are never touched or scoopable.
   */
  scoopChunks(worldX: number, worldZ: number, radius: number, maxTakeM3: number): number {
    if (maxTakeM3 <= 1e-6 || this.chunks.length === 0) return 0;
    let taken = 0;
    let modified = false;

    for (let i = this.chunks.length - 1; i >= 0 && taken < maxTakeM3 - 1e-5; i--) {
      const c = this.chunks[i];
      const dist = Math.hypot(c.x - worldX, c.z - worldZ);
      if (dist > radius + 0.55) continue;
      const room = maxTakeM3 - taken;
      const take = Math.min(c.remainingM3, room);
      if (take <= 0) continue;
      c.remainingM3 -= take;
      taken += take;
      modified = true;
      if (c.remainingM3 <= 0.015) {
        taken += c.remainingM3;
        this.chunks.splice(i, 1);
      }
    }

    if (modified) {
      this.syncChunkInstances();
    }
    return taken;
  }

  getIntactCount(): number {
    let n = 0;
    for (const r of this.rocks) if (!r.broken) n++;
    return n;
  }

  getChunkCount(): number {
    return this.chunks.length;
  }

  getTotalBrokenChunkVolumeM3(): number {
    let sum = 0;
    for (const c of this.chunks) sum += c.remainingM3;
    return sum;
  }

  getRocks(): readonly BreakableRockEntry[] {
    return this.rocks;
  }

  getChunks(): readonly BrokenRockChunk[] {
    return this.chunks;
  }

  serialize(): BreakableRocksSaveData {
    const brokenIds: string[] = [];
    const damagedHp: Record<string, number> = {};
    for (const r of this.rocks) {
      if (r.broken) {
        brokenIds.push(r.spec.id);
      } else if (r.hp < r.maxHp - 0.01) {
        damagedHp[r.spec.id] = r.hp;
      }
    }
    return {
      brokenIds,
      damagedHp,
      chunks: this.chunks.map((c) => ({ ...c })),
    };
  }

  restore(data: BreakableRocksSaveData | undefined): void {
    this.chunks.length = 0;
    this.initRocks(this.lowDetail);
    if (!data) return;

    const brokenSet = new Set(data.brokenIds);
    for (const r of this.rocks) {
      if (brokenSet.has(r.spec.id)) {
        r.broken = true;
        r.hp = 0;
        this.collision.removeStaticObstacle(r.obstacleId);
      } else if (data.damagedHp && typeof data.damagedHp[r.spec.id] === 'number') {
        r.hp = clamp(data.damagedHp[r.spec.id], 0.05, r.maxHp);
        r.crackTier = Math.floor((1 - r.hp / r.maxHp) * 3.5);
      }
    }
    for (const ch of data.chunks ?? []) {
      if (this.chunks.length >= MAX_BROKEN_CHUNKS) break;
      this.chunks.push({ ...ch });
    }
    this.rebuildUnbrokenMesh();
    this.syncChunkInstances();
  }

  reset(): void {
    this.chunks.length = 0;
    this.initRocks(this.lowDetail);
  }

  destroy(): void {
    this.chunkVb?.destroy();
    this.unbrokenMi?.mesh?.destroy();
    this.root.destroy();
  }
}
