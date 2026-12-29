import {
  BUFFER_DYNAMIC,
  BoundingBox,
  ConeGeometry,
  CylinderGeometry,
  Entity,
  GraphicsDevice,
  Mat4,
  Mesh,
  MeshInstance,
  Quat,
  Vec3,
  VertexBuffer,
  VertexFormat,
} from 'playcanvas';
import { PALETTE } from '../core/palette';
import { ToonMaterialFactory } from '../core/toonMaterial';
import type { TerrainSurface, ProtectedFootprint, CircleFootprint, ObbFootprint } from './terrainTypes';
import type { RockColliderProfile } from './rockGenerator';
import { syncEntityBoundsFromMatrices } from './viewCulling';

export interface RockInstanceSurface {
  originX: number;
  originY: number;
  originZ: number;
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  profile: RockColliderProfile;
}

export interface GroundQueryHit {
  height: number;
  normal: Vec3;
  kind: 'terrain' | 'bridge' | 'rock' | 'platform';
}

export interface StaticPlatform {
  id: string;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  /** Entities strictly below this Y (e.g. driving underneath a roof) ignore this deck. */
  ignoreBelowY: number;
  /** Top walkable/driveable surface Y at `minZ` (and uniform height if `topYAtMaxZ` is omitted). */
  topY: number;
  /** Optional ramp target height at `maxZ` for linear ramp slope along Z. */
  topYAtMaxZ?: number;
}

export interface AuditedRockEntry {
  id: string;
  source: string;
  x: number;
  y: number;
  z: number;
  height: number;
}

export interface MeshSurfacePatch {
  id: string;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  positions: Float32Array;
  indices: Uint16Array | Uint32Array;
  cellSize: number;
  buckets: Map<number, number[]>;
}

export interface StaticCircleObstacle extends CircleFootprint {
  id: string;
  minY?: number;
  maxY?: number;
  climbable?: boolean;
  topY?: number;
  rockSurface?: RockInstanceSurface;
}

export interface StaticObbObstacle extends ObbFootprint {
  id: string;
  minY?: number;
  maxY?: number;
  climbable?: boolean;
  topY?: number;
  rockSurface?: RockInstanceSurface;
}

export type StaticObstacle = StaticCircleObstacle | StaticObbObstacle;

export interface ClimbAllowance {
  vehicleY: number;
  maxStepM: number;
}

export type KnockOverKind = 'cone' | 'barrel' | 'log';

export interface KnockOverProp {
  kind: KnockOverKind;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  yaw: number;
  tipAngle: number;
  tipVel: number;
  tipDirX: number;
  tipDirZ: number;
  radius: number;
  height: number;
  homeX: number;
  homeZ: number;
}

export interface DynamicVehicleCollider {
  id: string;
  footprint: ProtectedFootprint;
  minY?: number;
  maxY?: number;
  tag?: string;
}

export interface CollisionResolution {
  x: number;
  z: number;
  collided: boolean;
  normalX: number;
  normalZ: number;
  hitTag?: string;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function overlapsY(
  aMinY: number,
  aMaxY: number,
  bMinY?: number,
  bMaxY?: number,
): boolean {
  if (bMinY !== undefined && aMaxY < bMinY) return false;
  if (bMaxY !== undefined && aMinY > bMaxY) return false;
  return true;
}

interface GridObstacleEntry {
  obs: StaticObstacle;
  stamp: number;
}

const OBSTACLE_GRID_CELL = 16;

function obstacleExtentXZ(obs: StaticObstacle): number {
  return obs.kind === 'circle' ? obs.radius : Math.hypot(obs.halfWidth, obs.halfLength);
}

/**
 * Custom zero-WASM collision world using spatial-hashed height-bounded circles,
 * OBBs, and swept substeps to prevent high-speed tunneling against walls, obstacles,
 * vehicles, animated excavator arm segments, tilting truck beds, and knock-over props.
 */
export class CollisionWorld {
  readonly basinLimit: number;
  private readonly staticObstacles: StaticObstacle[] = [];
  private readonly staticObstacleIds = new Set<string>();
  private streamedObstacles: readonly StaticObstacle[] = [];
  private readonly streamedObstacleIds = new Set<string>();
  private readonly visualRocks = new Map<string, AuditedRockEntry>();
  private readonly surfacePatches: MeshSurfacePatch[] = [];
  private readonly staticPlatforms: StaticPlatform[] = [];
  private readonly staticGrid = new Map<number, GridObstacleEntry[]>();
  private readonly streamedGrid = new Map<number, GridObstacleEntry[]>();
  private readonly globalEntries: GridObstacleEntry[] = [];
  private readonly candScratch: StaticObstacle[] = [];
  private queryStamp = 0;
  private readonly knockProps: KnockOverProp[] = [];
  private readonly cones: KnockOverProp[] = [];
  private readonly barrels: KnockOverProp[] = [];
  private readonly logs: KnockOverProp[] = [];

  private coneBuffer: VertexBuffer | null = null;
  private coneMatrices: Float32Array | null = null;
  private coneMeshInst: MeshInstance | null = null;
  private barrelBuffer: VertexBuffer | null = null;
  private barrelMatrices: Float32Array | null = null;
  private barrelMeshInst: MeshInstance | null = null;
  private logBuffer: VertexBuffer | null = null;
  private logMatrices: Float32Array | null = null;
  private logMeshInst: MeshInstance | null = null;
  private readonly rootEntity: Entity | null;

  private readonly scratchMat = new Mat4();
  private readonly scratchPos = new Vec3();
  private readonly scratchQuat = new Quat();
  private readonly scratchTilt = new Quat();
  private readonly scratchAxis = new Vec3();
  private readonly scratchScale = new Vec3(1, 1, 1);

  constructor(
    basinLimit = 56.5,
    device: GraphicsDevice | null = null,
    materials: ToonMaterialFactory | null = null,
    skipDefaultProps = false,
  ) {
    this.basinLimit = basinLimit;
    this.rootEntity = device ? new Entity('KnockOverPropsRoot') : null;

    if (device && materials && !skipDefaultProps) {
      this.setupDefaultProps();
      this.initInstancedRendering(device, materials);
    }
  }

  getRootEntity(): Entity | null {
    return this.rootEntity;
  }

  addStaticObstacle(obstacle: StaticObstacle): void {
    this.staticObstacles.push(obstacle);
    this.staticObstacleIds.add(obstacle.id);
    this.insertIntoGrid(this.staticGrid, obstacle, true);
  }

  removeStaticObstacle(id: string): boolean {
    const idx = this.staticObstacles.findIndex((o) => o.id === id);
    if (idx < 0) return false;
    this.staticObstacles.splice(idx, 1);
    this.staticObstacleIds.delete(id);
    for (const bucket of this.staticGrid.values()) {
      for (let i = bucket.length - 1; i >= 0; i--) {
        if (bucket[i].obs.id === id) {
          bucket.splice(i, 1);
        }
      }
    }
    for (let i = this.globalEntries.length - 1; i >= 0; i--) {
      if (this.globalEntries[i].obs.id === id) {
        this.globalEntries.splice(i, 1);
      }
    }
    return true;
  }

  setStreamedObstacles(obstacles: readonly StaticObstacle[]): void {
    this.streamedObstacles = obstacles;
    this.streamedObstacleIds.clear();
    for (const [id, entry] of this.visualRocks) {
      if (entry.source === 'forest-chunk') {
        this.visualRocks.delete(id);
      }
    }
    for (const bucket of this.streamedGrid.values()) {
      bucket.length = 0;
    }
    for (let i = 0; i < obstacles.length; i++) {
      this.streamedObstacleIds.add(obstacles[i].id);
      this.insertIntoGrid(this.streamedGrid, obstacles[i], false);
    }
  }

  /** Registers a placed visual rock for full-map collider auditing. */
  registerVisualRock(entry: AuditedRockEntry): void {
    this.visualRocks.set(entry.id, entry);
  }

  /** Audits every registered visual rock against active static & streamed colliders. */
  auditRocksWithoutColliders(): {
    totalVisualRocks: number;
    missingColliders: AuditedRockEntry[];
  } {
    const missingColliders: AuditedRockEntry[] = [];
    for (const rock of this.visualRocks.values()) {
      if (!this.staticObstacleIds.has(rock.id) && !this.streamedObstacleIds.has(rock.id)) {
        missingColliders.push(rock);
      }
    }
    return {
      totalVisualRocks: this.visualRocks.size,
      missingColliders,
    };
  }

  /** Registers a displaced triangle-mesh collision surface (e.g., the waterfall cliff & upper lip). */
  registerSurfacePatch(
    id: string,
    positions: Float32Array,
    indices: Uint16Array | Uint32Array,
    cellSize = 5.0,
  ): void {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    const buckets = new Map<number, number[]>();

    for (let tri = 0; tri < indices.length; tri += 3) {
      const i0 = indices[tri] * 3;
      const i1 = indices[tri + 1] * 3;
      const i2 = indices[tri + 2] * 3;
      const x0 = positions[i0];
      const z0 = positions[i0 + 2];
      const x1 = positions[i1];
      const z1 = positions[i1 + 2];
      const x2 = positions[i2];
      const z2 = positions[i2 + 2];

      // Skip degenerate vertical-only slivers in XZ projection
      const area2 = Math.abs((x1 - x0) * (z2 - z0) - (x2 - x0) * (z1 - z0));
      if (area2 < 1e-4) continue;

      const tMinX = Math.min(x0, x1, x2);
      const tMaxX = Math.max(x0, x1, x2);
      const tMinZ = Math.min(z0, z1, z2);
      const tMaxZ = Math.max(z0, z1, z2);
      if (tMinX < minX) minX = tMinX;
      if (tMaxX > maxX) maxX = tMaxX;
      if (tMinZ < minZ) minZ = tMinZ;
      if (tMaxZ > maxZ) maxZ = tMaxZ;

      const cMinX = Math.floor(tMinX / cellSize);
      const cMaxX = Math.floor(tMaxX / cellSize);
      const cMinZ = Math.floor(tMinZ / cellSize);
      const cMaxZ = Math.floor(tMaxZ / cellSize);
      for (let cz = cMinZ; cz <= cMaxZ; cz++) {
        for (let cx = cMinX; cx <= cMaxX; cx++) {
          const k = this.gridKey(cx, cz);
          let arr = buckets.get(k);
          if (!arr) {
            arr = [];
            buckets.set(k, arr);
          }
          arr.push(tri);
        }
      }
    }

    const patch: MeshSurfacePatch = { id, minX, maxX, minZ, maxZ, positions, indices, cellSize, buckets };
    const existingIdx = this.surfacePatches.findIndex((p) => p.id === id);
    if (existingIdx >= 0) {
      this.surfacePatches[existingIdx] = patch;
    } else {
      this.surfacePatches.push(patch);
    }
  }

  getSurfacePatches(): readonly MeshSurfacePatch[] {
    return this.surfacePatches;
  }

  /** Registers a solid horizontal deck or Z-ramp platform (e.g. garage floor, solid roof, access ramp). */
  addStaticPlatform(platform: StaticPlatform): void {
    const idx = this.staticPlatforms.findIndex((p) => p.id === platform.id);
    if (idx >= 0) {
      this.staticPlatforms[idx] = platform;
    } else {
      this.staticPlatforms.push(platform);
    }
  }

  getStaticPlatforms(): readonly StaticPlatform[] {
    return this.staticPlatforms;
  }

  private samplePlatformsAt(
    x: number,
    z: number,
    refY: number,
    maxStepM: number,
    outNormal?: Vec3,
  ): number {
    let bestY = -Infinity;
    for (let i = 0; i < this.staticPlatforms.length; i++) {
      const p = this.staticPlatforms[i];
      if (x < p.minX || x > p.maxX || z < p.minZ || z > p.maxZ) continue;
      if (refY < p.ignoreBelowY) continue;
      let platY = p.topY;
      let nx = 0;
      let ny = 1;
      let nz = 0;
      if (p.topYAtMaxZ !== undefined) {
        const spanZ = Math.max(0.01, p.maxZ - p.minZ);
        const t = clamp((z - p.minZ) / spanZ, 0, 1);
        platY = p.topY + (p.topYAtMaxZ - p.topY) * t;
        const dy = p.topYAtMaxZ - p.topY;
        const inv = 1 / Math.hypot(spanZ, dy);
        ny = spanZ * inv;
        nz = -dy * inv;
      }
      if (platY > bestY && platY - refY <= maxStepM + 0.55) {
        bestY = platY;
        if (outNormal) outNormal.set(nx, ny, nz);
      }
    }
    return bestY;
  }

  private sampleSurfacePatchesAt(
    x: number,
    z: number,
    outNormal?: Vec3,
  ): number {
    let bestY = -Infinity;
    for (let pIdx = 0; pIdx < this.surfacePatches.length; pIdx++) {
      const patch = this.surfacePatches[pIdx];
      if (x < patch.minX || x > patch.maxX || z < patch.minZ || z > patch.maxZ) continue;
      const cx = Math.floor(x / patch.cellSize);
      const cz = Math.floor(z / patch.cellSize);
      const tris = patch.buckets.get(this.gridKey(cx, cz));
      if (!tris) continue;
      const pos = patch.positions;
      const idx = patch.indices;
      for (let k = 0; k < tris.length; k++) {
        const tri = tris[k];
        const i0 = idx[tri] * 3;
        const i1 = idx[tri + 1] * 3;
        const i2 = idx[tri + 2] * 3;
        const ax = pos[i0];
        const az = pos[i0 + 2];
        const bx = pos[i1];
        const bz = pos[i1 + 2];
        const cxp = pos[i2];
        const czp = pos[i2 + 2];

        const v0x = cxp - ax;
        const v0z = czp - az;
        const v1x = bx - ax;
        const v1z = bz - az;
        const v2x = x - ax;
        const v2z = z - az;

        const d00 = v0x * v0x + v0z * v0z;
        const d01 = v0x * v1x + v0z * v1z;
        const d02 = v0x * v2x + v0z * v2z;
        const d11 = v1x * v1x + v1z * v1z;
        const d12 = v1x * v2x + v1z * v2z;
        const denom = d00 * d11 - d01 * d01;
        if (Math.abs(denom) < 1e-7) continue;
        const invDenom = 1 / denom;
        const u = (d11 * d02 - d01 * d12) * invDenom;
        const v = (d00 * d12 - d01 * d02) * invDenom;
        if (u < -0.02 || v < -0.02 || u + v > 1.02) continue;

        const w = 1 - u - v;
        const ay = pos[i0 + 1];
        const by = pos[i1 + 1];
        const cy = pos[i2 + 1];
        const hy = w * ay + v * by + u * cy;
        if (hy > bestY) {
          bestY = hy;
          if (outNormal) {
            const e1x = bx - ax;
            const e1y = by - ay;
            const e1z = bz - az;
            const e2x = cxp - ax;
            const e2y = cy - ay;
            const e2z = czp - az;
            let nx = e1y * e2z - e1z * e2y;
            let ny = e1z * e2x - e1x * e2z;
            let nz = e1x * e2y - e1y * e2x;
            if (ny < 0) {
              nx = -nx;
              ny = -ny;
              nz = -nz;
            }
            const nl = Math.hypot(nx, ny, nz) || 1;
            outNormal.set(nx / nl, ny / nl, nz / nl);
          }
        }
      }
    }
    return bestY;
  }

  private gridKey(cx: number, cz: number): number {
    return ((cx + 512) << 12) | ((cz + 512) & 0xfff);
  }

  private insertIntoGrid(
    grid: Map<number, GridObstacleEntry[]>,
    obs: StaticObstacle,
    allowGlobal: boolean,
  ): void {
    const ext = obstacleExtentXZ(obs) + 0.35;
    const entry: GridObstacleEntry = { obs, stamp: 0 };
    if (allowGlobal && ext > OBSTACLE_GRID_CELL * 1.4) {
      this.globalEntries.push(entry);
      return;
    }
    const minCx = Math.floor((obs.x - ext) / OBSTACLE_GRID_CELL);
    const maxCx = Math.floor((obs.x + ext) / OBSTACLE_GRID_CELL);
    const minCz = Math.floor((obs.z - ext) / OBSTACLE_GRID_CELL);
    const maxCz = Math.floor((obs.z + ext) / OBSTACLE_GRID_CELL);
    for (let cz = minCz; cz <= maxCz; cz++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const key = this.gridKey(cx, cz);
        let bucket = grid.get(key);
        if (!bucket) {
          bucket = [];
          grid.set(key, bucket);
        }
        bucket.push(entry);
      }
    }
  }

  private queryNearbyObstacles(x: number, z: number, pad: number): StaticObstacle[] {
    const out = this.candScratch;
    out.length = 0;
    const stamp = ++this.queryStamp;

    const minCx = Math.floor((x - pad) / OBSTACLE_GRID_CELL);
    const maxCx = Math.floor((x + pad) / OBSTACLE_GRID_CELL);
    const minCz = Math.floor((z - pad) / OBSTACLE_GRID_CELL);
    const maxCz = Math.floor((z + pad) / OBSTACLE_GRID_CELL);

    for (let cz = minCz; cz <= maxCz; cz++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const key = this.gridKey(cx, cz);
        const sBucket = this.staticGrid.get(key);
        if (sBucket) {
          for (let i = 0; i < sBucket.length; i++) {
            const e = sBucket[i];
            if (e.stamp !== stamp) {
              e.stamp = stamp;
              out.push(e.obs);
            }
          }
        }
        const dBucket = this.streamedGrid.get(key);
        if (dBucket) {
          for (let i = 0; i < dBucket.length; i++) {
            const e = dBucket[i];
            if (e.stamp !== stamp) {
              e.stamp = stamp;
              out.push(e.obs);
            }
          }
        }
      }
    }
    for (let i = 0; i < this.globalEntries.length; i++) {
      const e = this.globalEntries[i];
      if (e.stamp !== stamp) {
        e.stamp = stamp;
        out.push(e.obs);
      }
    }
    return out;
  }

  getDebugStaticObstacles(): readonly StaticObstacle[] {
    if (this.streamedObstacles.length === 0) return this.staticObstacles;
    return [...this.staticObstacles, ...this.streamedObstacles];
  }

  getKnockProps(): readonly KnockOverProp[] {
    return this.knockProps;
  }

  addKnockOverProp(kind: KnockOverKind, x: number, z: number, terrain?: TerrainSurface): void {
    const prop: KnockOverProp = {
      kind,
      x,
      y: terrain ? terrain.sampleHeight(x, z) : 0,
      z,
      vx: 0,
      vz: 0,
      yaw: (x * 37 + z * 19) % 360,
      tipAngle: kind === 'log' ? 1.57 : 0,
      tipVel: 0,
      tipDirX: 1,
      tipDirZ: 0,
      radius: kind === 'cone' ? 0.36 : kind === 'log' ? 0.32 : 0.45,
      height: kind === 'cone' ? 0.78 : kind === 'log' ? 2.2 : 1.0,
      homeX: x,
      homeZ: z,
    };
    this.knockProps.push(prop);
    if (kind === 'cone') this.cones.push(prop);
    else if (kind === 'barrel') this.barrels.push(prop);
    else this.logs.push(prop);
  }

  /**
   * Initializes instanced meshes for floating barrels & logs (safe to call even when
   * default desert cones were skipped in the forest world).
   */
  initFloatingPropsRenderer(device: GraphicsDevice, materials: ToonMaterialFactory): void {
    if (!this.rootEntity) return;
    const vbFormat = VertexFormat.getDefaultInstancingFormat(device);

    if (this.barrels.length > 0 && !this.barrelBuffer) {
      const barrelGeo = new CylinderGeometry({ radius: 0.42, height: 0.98, capSegments: 10 });
      const barrelMesh = Mesh.fromGeometry(device, barrelGeo);
      const barrelMat = materials.getToonMaterial({ color: PALETTE.truckRed });
      this.barrelMatrices = new Float32Array(this.barrels.length * 16);
      this.barrelBuffer = new VertexBuffer(device, vbFormat, this.barrels.length, {
        data: this.barrelMatrices.buffer as ArrayBuffer,
        usage: BUFFER_DYNAMIC,
      });
      this.barrelMeshInst = new MeshInstance(barrelMesh, barrelMat);
      this.barrelMeshInst.setInstancing(this.barrelBuffer, true);
      this.barrelMeshInst.instancingCount = this.barrels.length;

      const barrelEntity = new Entity('InstancedFloatingBarrels');
      barrelEntity.addComponent('render', {
        meshInstances: [this.barrelMeshInst],
        castShadows: false,
        receiveShadows: true,
      });
      if (barrelEntity.render) {
        barrelEntity.render.customAabb = new BoundingBox(new Vec3(0, 6, 0), new Vec3(1300, 60, 1300));
      }
      this.rootEntity.addChild(barrelEntity);
    }

    if (this.logs.length > 0 && !this.logBuffer) {
      const logGeo = new CylinderGeometry({ radius: 0.28, height: 2.2, capSegments: 8 });
      const logMesh = Mesh.fromGeometry(device, logGeo);
      const logMat = materials.getToonMaterial({ color: '#7A5130' });
      this.logMatrices = new Float32Array(this.logs.length * 16);
      this.logBuffer = new VertexBuffer(device, vbFormat, this.logs.length, {
        data: this.logMatrices.buffer as ArrayBuffer,
        usage: BUFFER_DYNAMIC,
      });
      this.logMeshInst = new MeshInstance(logMesh, logMat);
      this.logMeshInst.setInstancing(this.logBuffer, true);
      this.logMeshInst.instancingCount = this.logs.length;

      const logEntity = new Entity('InstancedFloatingLogs');
      logEntity.addComponent('render', {
        meshInstances: [this.logMeshInst],
        castShadows: false,
        receiveShadows: true,
      });
      if (logEntity.render) {
        logEntity.render.customAabb = new BoundingBox(new Vec3(0, 6, 0), new Vec3(1300, 60, 1300));
      }
      this.rootEntity.addChild(logEntity);
    }

    this.syncInstanceBuffers();
  }

  resetProps(terrain: TerrainSurface): void {
    for (const p of this.knockProps) {
      p.x = p.homeX;
      p.z = p.homeZ;
      p.y = terrain.sampleHeight(p.x, p.z);
      p.vx = 0;
      p.vz = 0;
      p.tipAngle = 0;
      p.tipVel = 0;
    }
    this.syncInstanceBuffers();
  }

  private setupDefaultProps(): void {
    const coneCoords: [number, number][] = [
      [-10.5, -24],
      [-5.5, -24],
      [0.5, -24],
      [3.5, -18],
      [-11.5, 25],
      [3.5, 25],
      [-11.5, 39],
      [3.5, 39],
      [-13, 10],
      [-13, 18],
    ];
    for (const [x, z] of coneCoords) {
      this.addKnockOverProp('cone', x, z);
    }

    const barrelCoords: [number, number][] = [
      [-23, -22],
      [-21.8, -22.3],
      [-22.5, -20.9],
      [-14.5, -9.5],
      [-13.4, -9.2],
      [-34, 12],
      [-33.2, 13.3],
    ];
    for (const [x, z] of barrelCoords) {
      this.addKnockOverProp('barrel', x, z);
    }
  }

  private initInstancedRendering(device: GraphicsDevice, materials: ToonMaterialFactory): void {
    if (!this.rootEntity) return;
    const vbFormat = VertexFormat.getDefaultInstancingFormat(device);

    if (this.cones.length > 0) {
      const coneGeo = new ConeGeometry({ baseRadius: 0.34, height: 0.78, capSegments: 10 });
      const coneMesh = Mesh.fromGeometry(device, coneGeo);
      const coneMat = materials.getToonMaterial({ color: PALETTE.coneOrange });
      this.coneMatrices = new Float32Array(this.cones.length * 16);
      this.coneBuffer = new VertexBuffer(device, vbFormat, this.cones.length, {
        data: this.coneMatrices.buffer as ArrayBuffer,
        usage: BUFFER_DYNAMIC,
      });
      this.coneMeshInst = new MeshInstance(coneMesh, coneMat);
      this.coneMeshInst.setInstancing(this.coneBuffer, true);
      this.coneMeshInst.instancingCount = this.cones.length;

      const coneEntity = new Entity('InstancedCones');
      coneEntity.addComponent('render', {
        meshInstances: [this.coneMeshInst],
        castShadows: false,
        receiveShadows: true,
      });
      if (coneEntity.render) {
        coneEntity.render.customAabb = new BoundingBox(new Vec3(0, 2, 0), new Vec3(62, 14, 62));
      }
      this.rootEntity.addChild(coneEntity);
    }

    if (this.barrels.length > 0) {
      const barrelGeo = new CylinderGeometry({ radius: 0.42, height: 0.98, capSegments: 12 });
      const barrelMesh = Mesh.fromGeometry(device, barrelGeo);
      const barrelMat = materials.getToonMaterial({ color: PALETTE.truckRed });
      this.barrelMatrices = new Float32Array(this.barrels.length * 16);
      this.barrelBuffer = new VertexBuffer(device, vbFormat, this.barrels.length, {
        data: this.barrelMatrices.buffer as ArrayBuffer,
        usage: BUFFER_DYNAMIC,
      });
      this.barrelMeshInst = new MeshInstance(barrelMesh, barrelMat);
      this.barrelMeshInst.setInstancing(this.barrelBuffer, true);
      this.barrelMeshInst.instancingCount = this.barrels.length;

      const barrelEntity = new Entity('InstancedBarrels');
      barrelEntity.addComponent('render', {
        meshInstances: [this.barrelMeshInst],
        castShadows: false,
        receiveShadows: true,
      });
      if (barrelEntity.render) {
        barrelEntity.render.customAabb = new BoundingBox(new Vec3(0, 2, 0), new Vec3(62, 14, 62));
      }
      this.rootEntity.addChild(barrelEntity);
    }
  }

  /**
   * Tests whether a standing circle (e.g. exiting worker) is clear of walls,
   * static obstacles, and all height-overlapping dynamic colliders.
   */
  isSpotClear(
    x: number,
    z: number,
    radius: number,
    minY: number,
    maxY: number,
    dynamicColliders: readonly DynamicVehicleCollider[] = [],
  ): boolean {
    const maxCoord = this.basinLimit - radius;
    if (x < -maxCoord || x > maxCoord || z < -maxCoord || z > maxCoord) {
      return false;
    }
    const nearby = this.queryNearbyObstacles(x, z, radius + 1.0);
    for (let i = 0; i < nearby.length; i++) {
      const obs = nearby[i];
      if (!overlapsY(minY, maxY, obs.minY, obs.maxY)) continue;
      if (this.pushOutFromFootprint(x, z, radius, obs).hit) {
        return false;
      }
    }
    for (let i = 0; i < dynamicColliders.length; i++) {
      const col = dynamicColliders[i];
      if (!overlapsY(minY, maxY, col.minY, col.maxY)) continue;
      if (this.pushOutFromFootprint(x, z, radius, col.footprint).hit) {
        return false;
      }
    }
    return true;
  }

  /**
   * Builds an exact rotated OBB + displaced-mesh height collider from a `RockColliderProfile`
   * (matches final displaced, scaled, and rotated rock silhouette within ~8 cm).
   */
  static createRockObbObstacle(
    id: string,
    originX: number,
    originY: number,
    originZ: number,
    yawDeg: number,
    pitchDeg: number,
    rollDeg: number,
    scaleX: number,
    scaleY: number,
    scaleZ: number,
    profile: RockColliderProfile,
    climbableOverride?: boolean,
  ): StaticObbObstacle {
    const yawRad = (yawDeg * Math.PI) / 180;
    const c = Math.cos(yawRad);
    const s = Math.sin(yawRad);
    const cxLocal = (profile.minX + profile.maxX) * 0.5 * scaleX;
    const czLocal = (profile.minZ + profile.maxZ) * 0.5 * scaleZ;
    const worldX = originX + cxLocal * c + czLocal * s;
    const worldZ = originZ - cxLocal * s + czLocal * c;
    const maxHeightM = profile.maxY * scaleY;
    const climbable = climbableOverride ?? maxHeightM <= 1.38;

    return {
      id,
      kind: 'obb',
      x: worldX,
      z: worldZ,
      halfWidth: Math.max(0.18, (profile.maxX - profile.minX) * 0.5 * scaleX),
      halfLength: Math.max(0.18, (profile.maxZ - profile.minZ) * 0.5 * scaleZ),
      yawRad,
      minY: originY - 0.15,
      maxY: originY + maxHeightM + 0.08,
      climbable,
      topY: originY + maxHeightM,
      rockSurface: {
        originX,
        originY,
        originZ,
        yawDeg,
        pitchDeg,
        rollDeg,
        scaleX,
        scaleY,
        scaleZ,
        profile,
      },
    };
  }

  sampleRockSurfaceAt(surf: RockInstanceSurface, worldX: number, worldZ: number): number {
    const p = surf.profile;
    const yawRad = (surf.yawDeg * Math.PI) / 180;
    const cosY = Math.cos(yawRad);
    const sinY = Math.sin(yawRad);
    const dx = worldX - surf.originX;
    const dz = worldZ - surf.originZ;
    const lxWorld = dx * cosY - dz * sinY;
    const lzWorld = dx * sinY + dz * cosY;
    const sx = Math.max(0.05, surf.scaleX);
    const sy = Math.max(0.05, surf.scaleY);
    const sz = Math.max(0.05, surf.scaleZ);
    const lx = lxWorld / sx;
    const lz = lzWorld / sz;

    if (lx < p.minX - 0.04 || lx > p.maxX + 0.04 || lz < p.minZ - 0.04 || lz > p.maxZ + 0.04) {
      return -Infinity;
    }

    const spanX = Math.max(0.05, p.maxX - p.minX);
    const spanZ = Math.max(0.05, p.maxZ - p.minZ);
    const gx = clamp(((lx - p.minX) / spanX) * (p.gridRes - 1), 0, p.gridRes - 1);
    const gz = clamp(((lz - p.minZ) / spanZ) * (p.gridRes - 1), 0, p.gridRes - 1);

    const ix0 = Math.floor(gx);
    const iz0 = Math.floor(gz);
    const ix1 = Math.min(p.gridRes - 1, ix0 + 1);
    const iz1 = Math.min(p.gridRes - 1, iz0 + 1);
    const fx = gx - ix0;
    const fz = gz - iz0;

    const g = p.heightGrid;
    const n = p.gridRes;
    const h00 = g[iz0 * n + ix0];
    const h10 = g[iz0 * n + ix1];
    const h01 = g[iz1 * n + ix0];
    const h11 = g[iz1 * n + ix1];
    const w00 = h00 > -1e6 ? (1 - fx) * (1 - fz) : 0;
    const w10 = h10 > -1e6 ? fx * (1 - fz) : 0;
    const w01 = h01 > -1e6 ? (1 - fx) * fz : 0;
    const w11 = h11 > -1e6 ? fx * fz : 0;
    const wSum = w00 + w10 + w01 + w11;
    if (wSum <= 0.05) return -Infinity;

    const localY =
      ((w00 > 0 ? h00 * w00 : 0) +
        (w10 > 0 ? h10 * w10 : 0) +
        (w01 > 0 ? h01 * w01 : 0) +
        (w11 > 0 ? h11 * w11 : 0)) /
      wSum;

    const pitchRad = (surf.pitchDeg * Math.PI) / 180;
    const rollRad = (surf.rollDeg * Math.PI) / 180;
    const relY =
      localY * sy * Math.cos(pitchRad) * Math.cos(rollRad) -
      lzWorld * Math.sin(pitchRad) +
      lxWorld * Math.sin(rollRad);
    return surf.originY + relY;
  }

  /**
   * Unified single ground surface query across terrain, climbable rocks, ledges, and bridges.
   * Returns world surface elevation AND exact surface normal for all vehicles, bike, and player.
   */
  queryGroundSurface(
    terrain: TerrainSurface,
    x: number,
    z: number,
    refY?: number,
    maxStepM = 1.25,
    outNormal = new Vec3(0, 1, 0),
  ): GroundQueryHit {
    const baseY = terrain.sampleHeight(x, z);
    terrain.sampleNormal(x, z, outNormal);
    const curRefY = refY ?? baseY;
    let bestY = baseY;
    let bestRock: RockInstanceSurface | null = null;
    let hitKind: GroundQueryHit['kind'] =
      Math.abs(x - 76) <= 16.4 && Math.abs(z) <= 5.05 ? 'bridge' : 'terrain';

    if (this.surfacePatches.length > 0) {
      const patchNormal = new Vec3();
      const patchY = this.sampleSurfacePatchesAt(x, z, patchNormal);
      if (patchY > bestY && patchY - curRefY <= maxStepM + 0.45) {
        bestY = patchY;
        outNormal.copy(patchNormal);
        hitKind = 'rock';
      }
    }

    if (this.staticPlatforms.length > 0) {
      const platNormal = new Vec3(0, 1, 0);
      const platY = this.samplePlatformsAt(x, z, curRefY, maxStepM, platNormal);
      if (platY > bestY) {
        bestY = platY;
        outNormal.copy(platNormal);
        bestRock = null;
        hitKind = 'platform';
      }
    }

    const nearby = this.queryNearbyObstacles(x, z, 0.8);
    for (let i = 0; i < nearby.length; i++) {
      const obs = nearby[i];
      if (obs.rockSurface) {
        const boundR =
          obs.kind === 'circle'
            ? obs.radius + 0.2
            : Math.hypot(obs.halfWidth, obs.halfLength) + 0.25;
        if (Math.abs(x - obs.x) > boundR || Math.abs(z - obs.z) > boundR) continue;
        const ry = this.sampleRockSurfaceAt(obs.rockSurface, x, z);
        if (ry <= bestY) continue;
        if (obs.climbable || ry - curRefY <= maxStepM + 0.3) {
          bestY = ry;
          bestRock = obs.rockSurface;
          hitKind = 'rock';
        }
        continue;
      }

      if (!obs.climbable) continue;
      const baseObsY = obs.minY ?? baseY;
      const topY = obs.topY ?? obs.maxY ?? baseY;
      if (topY - curRefY > maxStepM + 0.25) continue;

      if (obs.kind === 'circle') {
        const dx = x - obs.x;
        const dz = z - obs.z;
        const r2 = obs.radius * obs.radius;
        const d2 = dx * dx + dz * dz;
        if (d2 >= r2) continue;
        const t = Math.sqrt(d2) / obs.radius;
        const dome = Math.sqrt(Math.max(0.05, 1 - 0.72 * t * t));
        const surfY = Math.max(baseY, baseObsY + Math.max(0, topY - baseObsY) * dome);
        if (surfY > bestY && surfY - curRefY <= maxStepM + 0.25) {
          bestY = surfY;
          bestRock = null;
          hitKind = 'rock';
          const slopeMag = (0.72 * (topY - baseObsY)) / Math.max(0.25, obs.radius * dome);
          const inv = 1 / Math.hypot(dx * slopeMag, obs.radius, dz * slopeMag);
          outNormal.set(dx * slopeMag * inv, obs.radius * inv, dz * slopeMag * inv).normalize();
        }
      } else {
        const dx = x - obs.x;
        const dz = z - obs.z;
        const cos = Math.cos(obs.yawRad);
        const sin = Math.sin(obs.yawRad);
        const lx = Math.abs(dx * cos - dz * sin);
        const lz = Math.abs(dx * sin + dz * cos);
        if (lx >= obs.halfWidth || lz >= obs.halfLength) continue;
        const edgeX = clamp((obs.halfWidth - lx) / 0.35, 0, 1);
        const edgeZ = clamp((obs.halfLength - lz) / 0.35, 0, 1);
        const ramp = Math.min(edgeX, edgeZ);
        const surfY = Math.max(baseY, baseY + Math.max(0, topY - baseY) * ramp);
        if (surfY > bestY && surfY - curRefY <= maxStepM + 0.25) {
          bestY = surfY;
          bestRock = null;
          hitKind = 'rock';
          outNormal.set(0, 1, 0);
        }
      }
    }

    if (bestRock) {
      const eps = 0.2;
      const hL = this.sampleRockSurfaceAt(bestRock, x - eps, z);
      const hR = this.sampleRockSurfaceAt(bestRock, x + eps, z);
      const hD = this.sampleRockSurfaceAt(bestRock, x, z - eps);
      const hU = this.sampleRockSurfaceAt(bestRock, x, z + eps);
      const sL = hL > -1e6 ? hL : bestY;
      const sR = hR > -1e6 ? hR : bestY;
      const sD = hD > -1e6 ? hD : bestY;
      const sU = hU > -1e6 ? hU : bestY;
      outNormal.set(sL - sR, eps * 2, sD - sU).normalize();
    }

    return { height: bestY, normal: outNormal, kind: hitKind };
  }

  /**
   * Samples driveable ground elevation including small & medium climbable rocks/ledges
   * so individual vehicle wheels follow stone contours and trigger suspension compression.
   */
  sampleDriveSurfaceHeight(
    x: number,
    z: number,
    baseGroundY: number,
    vehicleY = baseGroundY,
    maxStepM = 1.25,
  ): number {
    let bestY = baseGroundY;
    if (this.surfacePatches.length > 0) {
      const patchY = this.sampleSurfacePatchesAt(x, z);
      if (patchY > bestY && patchY - vehicleY <= maxStepM + 0.45) {
        bestY = patchY;
      }
    }
    if (this.staticPlatforms.length > 0) {
      const platY = this.samplePlatformsAt(x, z, vehicleY, maxStepM);
      if (platY > bestY) {
        bestY = platY;
      }
    }
    const nearby = this.queryNearbyObstacles(x, z, 0.8);
    for (let i = 0; i < nearby.length; i++) {
      const obs = nearby[i];
      if (obs.rockSurface) {
        const boundR =
          obs.kind === 'circle'
            ? obs.radius + 0.2
            : Math.hypot(obs.halfWidth, obs.halfLength) + 0.25;
        if (Math.abs(x - obs.x) > boundR || Math.abs(z - obs.z) > boundR) continue;
        const ry = this.sampleRockSurfaceAt(obs.rockSurface, x, z);
        if (ry > bestY && (obs.climbable || ry - vehicleY <= maxStepM + 0.3)) {
          bestY = ry;
        }
        continue;
      }
      if (!obs.climbable) continue;
      const baseY = obs.minY ?? baseGroundY;
      const topY = obs.topY ?? obs.maxY ?? baseGroundY;
      if (topY - vehicleY > maxStepM + 0.25) continue;

      if (obs.kind === 'circle') {
        const dx = x - obs.x;
        const dz = z - obs.z;
        const r2 = obs.radius * obs.radius;
        const d2 = dx * dx + dz * dz;
        if (d2 >= r2) continue;
        const t = Math.sqrt(d2) / obs.radius;
        const dome = Math.sqrt(Math.max(0.05, 1 - 0.72 * t * t));
        const surfY = Math.max(baseGroundY, baseY + Math.max(0, topY - baseY) * dome);
        if (surfY > bestY && surfY - vehicleY <= maxStepM + 0.25) {
          bestY = surfY;
        }
      } else {
        const dx = x - obs.x;
        const dz = z - obs.z;
        const cos = Math.cos(obs.yawRad);
        const sin = Math.sin(obs.yawRad);
        const lx = Math.abs(dx * cos - dz * sin);
        const lz = Math.abs(dx * sin + dz * cos);
        if (lx >= obs.halfWidth || lz >= obs.halfLength) continue;
        const edgeX = clamp((obs.halfWidth - lx) / 0.35, 0, 1);
        const edgeZ = clamp((obs.halfLength - lz) / 0.35, 0, 1);
        const ramp = Math.min(edgeX, edgeZ);
        const surfY = Math.max(baseGroundY, baseGroundY + Math.max(0, topY - baseGroundY) * ramp);
        if (surfY > bestY && surfY - vehicleY <= maxStepM + 0.25) {
          bestY = surfY;
        }
      }
    }
    return bestY;
  }

  /**
   * Single-step circle resolution with vertical overlap check.
   */
  resolveCircleMotion(
    x: number,
    z: number,
    radius: number,
    vx: number,
    vz: number,
    otherColliders: readonly DynamicVehicleCollider[] = [],
    selfId = '',
    minY = -10,
    maxY = 20,
    climbAllowance?: ClimbAllowance,
  ): CollisionResolution {
    let rx = x;
    let rz = z;
    let collided = false;
    let nxOut = 0;
    let nzOut = 0;
    let hitTag: string | undefined;

    const maxCoord = this.basinLimit - radius;
    if (rx < -maxCoord) {
      rx = -maxCoord;
      collided = true;
      nxOut = 1;
      hitTag = 'wall';
    } else if (rx > maxCoord) {
      rx = maxCoord;
      collided = true;
      nxOut = -1;
      hitTag = 'wall';
    }
    if (rz < -maxCoord) {
      rz = -maxCoord;
      collided = true;
      nzOut = 1;
      hitTag = 'wall';
    } else if (rz > maxCoord) {
      rz = maxCoord;
      collided = true;
      nzOut = -1;
      hitTag = 'wall';
    }

    const nearby = this.queryNearbyObstacles(rx, rz, radius + 1.0);
    for (let i = 0; i < nearby.length; i++) {
      const obs = nearby[i];
      if (!overlapsY(minY, maxY, obs.minY, obs.maxY)) continue;
      if (climbAllowance && obs.climbable && !obs.rockSurface) {
        const rockTop = obs.topY ?? obs.maxY ?? (climbAllowance.vehicleY + 1);
        if (rockTop - climbAllowance.vehicleY <= climbAllowance.maxStepM) {
          continue;
        }
      }
      const res = this.pushOutFromFootprint(rx, rz, radius, obs);
      if (res.hit) {
        if (obs.rockSurface) {
          // Sample displaced rock surface at contact & along probe depths so spires/pillars never leak
          const s0 = this.sampleRockSurfaceAt(obs.rockSurface, rx - res.nx * radius * 0.72, rz - res.nz * radius * 0.72);
          const s1 = this.sampleRockSurfaceAt(obs.rockSurface, rx - res.nx * radius * 0.35, rz - res.nz * radius * 0.35);
          const s2 = this.sampleRockSurfaceAt(obs.rockSurface, rx, rz);
          const s3 = this.sampleRockSurfaceAt(obs.rockSurface, rx + res.nx * radius * 0.15, rz + res.nz * radius * 0.15);
          const rockSurfY = Math.max(s0, s1, s2, s3);
          if (rockSurfY <= -1e6) {
            // Empty corner outside irregular displaced silhouette: still enforce tight inner core for tall rocks
            if (obs.climbable || this.pushOutFromFootprint(rx, rz, radius * 0.45, obs).hit === false) {
              continue;
            }
          } else if (climbAllowance) {
            const localBaseY = Math.max(climbAllowance.vehicleY, obs.rockSurface.originY);
            if (
              (obs.climbable && rockSurfY - localBaseY <= climbAllowance.maxStepM) ||
              (rockSurfY - climbAllowance.vehicleY <= climbAllowance.maxStepM &&
                rockSurfY <= minY + climbAllowance.maxStepM + 0.25)
            ) {
              continue;
            }
          }
        }
        rx = res.x;
        rz = res.z;
        collided = true;
        nxOut = res.nx;
        nzOut = res.nz;
        hitTag = obs.id;
      }
    }

    // Displaced waterfall cliff surface wall check: block horizontal penetration against steep rock faces
    if (this.surfacePatches.length > 0 && maxY > minY) {
      const cliffNorm = new Vec3();
      const stepAllowance = climbAllowance ? climbAllowance.maxStepM : 0.42;
      for (let angIdx = 0; angIdx < 6; angIdx++) {
        const ang = (angIdx / 6) * Math.PI * 2;
        const px = rx + Math.cos(ang) * radius * 0.85;
        const pz = rz + Math.sin(ang) * radius * 0.85;
        const patchY = this.sampleSurfacePatchesAt(px, pz, cliffNorm);
        if (patchY > minY + stepAllowance && cliffNorm.y < 0.62) {
          const xzLen = Math.hypot(cliffNorm.x, cliffNorm.z);
          if (xzLen > 0.05) {
            const push = Math.min(0.45, radius * 0.55);
            const pnx = cliffNorm.x / xzLen;
            const pnz = cliffNorm.z / xzLen;
            rx += pnx * push;
            rz += pnz * push;
            collided = true;
            nxOut = pnx;
            nzOut = pnz;
            hitTag = 'waterfall-cliff';
          }
        }
      }
    }

    for (let i = 0; i < otherColliders.length; i++) {
      const other = otherColliders[i];
      if (other.id === selfId) continue;
      if (!overlapsY(minY, maxY, other.minY, other.maxY)) continue;
      const res = this.pushOutFromFootprint(rx, rz, radius, other.footprint);
      if (res.hit) {
        rx = res.x;
        rz = res.z;
        collided = true;
        nxOut = res.nx;
        nzOut = res.nz;
        hitTag = other.tag ?? other.id;
      }
    }

    this.impulseKnockProps(rx, rz, radius, vx, vz, minY, maxY);

    return { x: rx, z: rz, collided, normalX: nxOut, normalZ: nzOut, hitTag };
  }

  /**
   * Swept substep circle collision to prevent high-speed tunneling past thin barriers,
   * flag poles, excavator boom/stick/bucket segments, and truck beds.
   */
  resolveSweptCircleMotion(
    startX: number,
    startZ: number,
    endX: number,
    endZ: number,
    radius: number,
    vx: number,
    vz: number,
    otherColliders: readonly DynamicVehicleCollider[] = [],
    selfId = '',
    minY = -10,
    maxY = 20,
    climbAllowance?: ClimbAllowance,
  ): CollisionResolution {
    const dx = endX - startX;
    const dz = endZ - startZ;
    const dist = Math.hypot(dx, dz);
    const maxStep = Math.max(0.14, Math.min(radius * 0.45, 0.24));
    const steps = Math.min(16, Math.max(1, Math.ceil(dist / maxStep)));

    let curX = startX;
    let curZ = startZ;
    const stepX = dx / steps;
    const stepZ = dz / steps;

    let anyCollided = false;
    let nxOut = 0;
    let nzOut = 0;
    let hitTag: string | undefined;

    for (let s = 0; s < steps; s++) {
      const res = this.resolveCircleMotion(
        curX + stepX,
        curZ + stepZ,
        radius,
        vx,
        vz,
        otherColliders,
        selfId,
        minY,
        maxY,
        climbAllowance,
      );
      curX = res.x;
      curZ = res.z;
      if (res.collided) {
        anyCollided = true;
        nxOut = res.normalX;
        nzOut = res.normalZ;
        hitTag = res.hitTag;
      }
    }

    return {
      x: curX,
      z: curZ,
      collided: anyCollided,
      normalX: nxOut,
      normalZ: nzOut,
      hitTag,
    };
  }

  /**
   * Swept substep OBB collision using 2 longitudinal envelope circles.
   */
  resolveSweptObbMotion(
    startX: number,
    startZ: number,
    endX: number,
    endZ: number,
    halfWidth: number,
    halfLength: number,
    yawRad: number,
    vx: number,
    vz: number,
    otherColliders: readonly DynamicVehicleCollider[] = [],
    selfId = '',
    minY = -10,
    maxY = 20,
    climbAllowance?: ClimbAllowance,
  ): CollisionResolution {
    const dx = endX - startX;
    const dz = endZ - startZ;
    const dist = Math.hypot(dx, dz);
    const maxStep = Math.max(0.18, Math.min(halfWidth * 0.4, 0.28));
    const steps = Math.min(12, Math.max(1, Math.ceil(dist / maxStep)));

    const fwdX = Math.sin(yawRad);
    const fwdZ = Math.cos(yawRad);
    const sampleRadius = halfWidth;
    const offset = Math.max(0, halfLength - halfWidth);

    let cx = startX;
    let cz = startZ;
    let stepX = dx / steps;
    let stepZ = dz / steps;

    let anyCollided = false;
    let nxOut = 0;
    let nzOut = 0;
    let hitTag: string | undefined;

    for (let s = 0; s < steps; s++) {
      cx += stepX;
      cz += stepZ;
      for (const sign of [-1, 0, 1]) {
        const sx = cx + fwdX * offset * sign;
        const sz = cz + fwdZ * offset * sign;
        const res = this.resolveCircleMotion(
          sx,
          sz,
          sampleRadius,
          vx,
          vz,
          otherColliders,
          selfId,
          minY,
          maxY,
          climbAllowance,
        );
        if (res.collided) {
          cx += res.x - sx;
          cz += res.z - sz;
          anyCollided = true;
          nxOut = res.normalX;
          nzOut = res.normalZ;
          hitTag = res.hitTag;

          // Slide remaining step vector tangentially along contact normal
          const vn = stepX * nxOut + stepZ * nzOut;
          if (vn < 0) {
            stepX -= vn * nxOut;
            stepZ -= vn * nzOut;
          }
        }
      }
    }

    return {
      x: cx,
      z: cz,
      collided: anyCollided,
      normalX: nxOut,
      normalZ: nzOut,
      hitTag,
    };
  }

  /**
   * Samples the highest solid barrier (rocks, quarry walls, other vehicles, or buildings)
   * overlapping the excavator bucket teeth so teeth ride surfaces and never clip through.
   */
  sampleArmTeethBarrier(
    x: number,
    z: number,
    radius: number,
    teethY: number,
    otherColliders: readonly DynamicVehicleCollider[] = [],
    selfId = '',
  ): { minClearY: number; blocked: boolean; hitRock: boolean; hitVehicle: boolean; hitTag?: string } {
    let minClearY = -Infinity;
    let blocked = false;
    let hitRock = false;
    let hitVehicle = false;
    let hitTag: string | undefined;

    const nearby = this.queryNearbyObstacles(x, z, radius + 1.0);
    for (let i = 0; i < nearby.length; i++) {
      const obs = nearby[i];
      const minY = obs.minY ?? -10;
      const maxY = obs.topY ?? obs.maxY ?? 20;
      if (teethY > maxY + 0.14 || teethY < minY - 0.6) continue;
      const res = this.pushOutFromFootprint(x, z, radius, obs);
      if (res.hit) {
        blocked = true;
        hitTag = obs.id;
        if (
          obs.id.includes('rock') ||
          obs.id.includes('quarry') ||
          obs.id.includes('cliff') ||
          obs.id.includes('boulder')
        ) {
          hitRock = true;
        }
        if (maxY + 0.04 > minClearY) {
          minClearY = maxY + 0.04;
        }
      }
    }

    for (let i = 0; i < otherColliders.length; i++) {
      const other = otherColliders[i];
      if (other.id === selfId) continue;
      const minY = other.minY ?? -10;
      const maxY = other.maxY ?? 20;
      if (teethY > maxY + 0.12 || teethY < minY - 0.5) continue;
      const res = this.pushOutFromFootprint(x, z, radius, other.footprint);
      if (res.hit) {
        blocked = true;
        hitVehicle = true;
        hitTag = other.tag ?? other.id;
        if (maxY + 0.05 > minClearY) {
          minClearY = maxY + 0.05;
        }
      }
    }

    return { minClearY, blocked, hitRock, hitVehicle, hitTag };
  }

  impulseKnockProps(
    x: number,
    z: number,
    radius: number,
    vx: number,
    vz: number,
    minY = -10,
    maxY = 20,
  ): void {
    const speed = Math.hypot(vx, vz);
    for (let i = 0; i < this.knockProps.length; i++) {
      const p = this.knockProps[i];
      if (!overlapsY(minY, maxY, p.y, p.y + p.height)) continue;
      const dx = p.x - x;
      const dz = p.z - z;
      const minDist = radius + p.radius;
      const dSq = dx * dx + dz * dz;
      if (dSq >= minDist * minDist) continue;

      const dist = Math.sqrt(dSq) || 0.01;
      const nx = dx / dist;
      const nz = dz / dist;
      const overlap = minDist - dist;
      p.x += nx * overlap * 0.9;
      p.z += nz * overlap * 0.9;

      const pushSpeed = Math.max(2.6, speed * 1.15);
      p.vx = nx * pushSpeed + vx * 0.35;
      p.vz = nz * pushSpeed + vz * 0.35;
      p.tipDirX = nx;
      p.tipDirZ = nz;
      p.tipVel = Math.max(p.tipVel, 5.5 + speed * 0.8);
    }
  }

  step(dt: number, terrain: TerrainSurface): void {
    let anyActive = false;

    for (let i = 0; i < this.knockProps.length; i++) {
      const p = this.knockProps[i];
      const water = terrain.sampleWaterState?.(p.x, p.z);
      const inWater = (water?.depth ?? 0) > 0.08;
      const moving =
        Math.abs(p.vx) > 0.01 || Math.abs(p.vz) > 0.01 || Math.abs(p.tipVel) > 0.01 || inWater;

      if (moving) {
        if (inWater && water && water.flowSpeed > 0.01) {
          // Buoyant logs & barrels align with current, bob softly, and drift downstream
          const pushFactor = clamp(water.depth * 1.15, 0.35, 1.0);
          p.vx += (water.flowX * water.flowSpeed - p.vx) * Math.min(1, 2.6 * dt) * pushFactor;
          p.vz += (water.flowZ * water.flowSpeed - p.vz) * Math.min(1, 2.6 * dt) * pushFactor;
          if (p.tipAngle < 1.35) {
            p.tipDirX = water.flowX || 1;
            p.tipDirZ = water.flowZ || 0;
            p.tipAngle = Math.min(1.42, p.tipAngle + 1.8 * dt);
          }
          anyActive = true;

          // Loop drifting river logs/barrels back to upstream home once they finish at the terminal lake
          if (water.tNorm >= 0.96 && (p.kind === 'log' || p.kind === 'barrel')) {
            p.x = p.homeX;
            p.z = p.homeZ;
            p.vx = 0;
            p.vz = 0;
          }
        }

        p.x = clamp(p.x + p.vx * dt, -this.basinLimit + p.radius, this.basinLimit - p.radius);
        p.z = clamp(p.z + p.vz * dt, -this.basinLimit + p.radius, this.basinLimit - p.radius);

        for (const list of [this.staticObstacles, this.streamedObstacles]) {
          for (let o = 0; o < list.length; o++) {
            const res = this.pushOutFromFootprint(p.x, p.z, p.radius, list[o]);
            if (res.hit) {
              p.x = res.x;
              p.z = res.z;
              p.vx *= -0.35;
              p.vz *= -0.35;
            }
          }
        }

        if (!inWater) {
          const damp = Math.exp(-3.8 * dt);
          p.vx *= damp;
          p.vz *= damp;
          if (Math.hypot(p.vx, p.vz) < 0.04) {
            p.vx = 0;
            p.vz = 0;
          }
        } else {
          anyActive = true;
        }

        p.tipAngle += p.tipVel * dt;
        if (p.tipAngle >= 1.5) {
          p.tipAngle = 1.5;
          p.tipVel = -p.tipVel * 0.25;
          if (Math.abs(p.tipVel) < 0.5) p.tipVel = 0;
        } else if (p.tipAngle > 0 && p.tipAngle < 1.5) {
          p.tipVel += 12 * dt;
        }
        if (Math.abs(p.vx) > 0.02 || Math.abs(p.vz) > 0.02) {
          anyActive = true;
        }
      }

      const groundY = terrain.sampleHeight(p.x, p.z);
      const floatY = inWater && water ? water.surfaceY - p.height * 0.22 : groundY;
      const targetY = Math.max(groundY, floatY);
      if (Math.abs(targetY - p.y) > 0.002) {
        p.y += (targetY - p.y) * (inWater ? Math.min(1, 6 * dt) : 1);
        anyActive = true;
      }
    }

    if (anyActive) {
      this.syncInstanceBuffers();
    }
  }

  syncInstanceBuffers(terrain?: TerrainSurface): void {
    if (terrain) {
      for (const p of this.knockProps) {
        p.y = terrain.sampleHeight(p.x, p.z);
      }
    }
    this.writePropInstances(this.cones, this.coneMatrices, this.coneBuffer, this.coneMeshInst);
    this.writePropInstances(this.barrels, this.barrelMatrices, this.barrelBuffer, this.barrelMeshInst);
    this.writePropInstances(this.logs, this.logMatrices, this.logBuffer, this.logMeshInst);
  }

  private writePropInstances(
    list: readonly KnockOverProp[],
    matrices: Float32Array | null,
    vb: VertexBuffer | null,
    mi: MeshInstance | null,
  ): void {
    if (!matrices || !vb || list.length === 0) return;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      const liftY = p.height * 0.5 * Math.cos(p.tipAngle) + p.radius * Math.sin(p.tipAngle);
      this.scratchPos.set(p.x, p.y + liftY, p.z);

      this.scratchQuat.setFromEulerAngles(0, p.yaw, 0);
      if (p.tipAngle > 0.001) {
        this.scratchAxis.set(-p.tipDirZ, 0, p.tipDirX);
        if (this.scratchAxis.lengthSq() < 1e-5) this.scratchAxis.set(1, 0, 0);
        this.scratchAxis.normalize();
        this.scratchTilt.setFromAxisAngle(this.scratchAxis, (p.tipAngle * 180) / Math.PI);
        this.scratchQuat.mul2(this.scratchTilt, this.scratchQuat);
      }

      this.scratchMat.setTRS(this.scratchPos, this.scratchQuat, this.scratchScale);
      matrices.set(this.scratchMat.data, i * 16);
    }
    const locked = vb.lock() as ArrayBuffer;
    new Float32Array(locked).set(matrices);
    vb.unlock();
    const propEnt = mi?.node as Entity | null;
    if (propEnt?.render) {
      const box = propEnt.render.customAabb ?? new BoundingBox();
      syncEntityBoundsFromMatrices(propEnt, matrices, list.length, box, 3, 2);
    }
  }

  pushOutFromFootprint(
    cx: number,
    cz: number,
    radius: number,
    fp: ProtectedFootprint,
  ): { hit: boolean; x: number; z: number; nx: number; nz: number } {
    if (fp.kind === 'circle') {
      const dx = cx - fp.x;
      const dz = cz - fp.z;
      const minDist = radius + fp.radius;
      const dSq = dx * dx + dz * dz;
      if (dSq >= minDist * minDist) {
        return { hit: false, x: cx, z: cz, nx: 0, nz: 0 };
      }
      const d = Math.sqrt(dSq) || 0.001;
      const nx = dx / d;
      const nz = dz / d;
      return {
        hit: true,
        x: fp.x + nx * minDist,
        z: fp.z + nz * minDist,
        nx,
        nz,
      };
    }

    const dx = cx - fp.x;
    const dz = cz - fp.z;
    const cos = Math.cos(fp.yawRad);
    const sin = Math.sin(fp.yawRad);
    const lx = dx * cos - dz * sin;
    const lz = dx * sin + dz * cos;

    const closestX = clamp(lx, -fp.halfWidth, fp.halfWidth);
    const closestZ = clamp(lz, -fp.halfLength, fp.halfLength);
    const ox = lx - closestX;
    const oz = lz - closestZ;
    const dSq = ox * ox + oz * oz;

    if (dSq >= radius * radius) {
      return { hit: false, x: cx, z: cz, nx: 0, nz: 0 };
    }

    let pushLx = 0;
    let pushLz = 0;
    let localNx = 0;
    let localNz = 0;

    if (dSq > 1e-6) {
      const d = Math.sqrt(dSq);
      localNx = ox / d;
      localNz = oz / d;
      const pen = radius - d;
      pushLx = localNx * pen;
      pushLz = localNz * pen;
    } else {
      const penX = fp.halfWidth - Math.abs(lx) + radius;
      const penZ = fp.halfLength - Math.abs(lz) + radius;
      if (penX < penZ) {
        localNx = lx >= 0 ? 1 : -1;
        pushLx = localNx * penX;
      } else {
        localNz = lz >= 0 ? 1 : -1;
        pushLz = localNz * penZ;
      }
    }

    const wCos = Math.cos(fp.yawRad);
    const wSin = Math.sin(fp.yawRad);
    const wx = pushLx * wCos + pushLz * wSin;
    const wz = -pushLx * wSin + pushLz * wCos;
    const wnx = localNx * wCos + localNz * wSin;
    const wnz = -localNx * wSin + localNz * wCos;

    return {
      hit: true,
      x: cx + wx,
      z: cz + wz,
      nx: wnx,
      nz: wnz,
    };
  }

  /**
   * Computes a normalized clipped distance factor `t in [0.24, 1.0]` along the camera
   * ray from `(startX, startY, startZ)` toward `(endX, endY, endZ)` so the camera never
   * clips through terrain ridges, canyon walls/trees (`staticObstacles`), or vehicles.
   */
  sampleCameraRayClearT(
    startX: number,
    startY: number,
    startZ: number,
    endX: number,
    endY: number,
    endZ: number,
    terrain: TerrainSurface,
    dynamicColliders: readonly DynamicVehicleCollider[] = [],
    selfId?: string,
  ): number {
    const steps = 14;
    const camRadius = 0.44;
    let bestT = 1.0;

    for (let i = 3; i <= steps; i++) {
      const t = i / steps;
      const px = startX + (endX - startX) * t;
      const py = startY + (endY - startY) * t;
      const pz = startZ + (endZ - startZ) * t;

      // Terrain ridge occlusion check
      const groundH = terrain.sampleHeight(px, pz);
      if (t < 0.94 && groundH + 0.65 > py && groundH > startY + 0.45) {
        bestT = Math.min(bestT, Math.max(0.24, (i - 1) / steps));
        break;
      }

      // Static & streamed obstacles (bridge rails, trees, boulders, logs)
      let hit = false;
      const nearby = this.queryNearbyObstacles(px, pz, camRadius + 1.0);
      for (let j = 0; j < nearby.length; j++) {
        const obs = nearby[j];
        const minY = obs.minY ?? -2;
        const maxY =
          obs.maxY ??
          (terrain.sampleHeight(obs.x, obs.z) +
            (obs.kind === 'circle' ? Math.max(2.0, obs.radius * 2.5) : 1.4));
        if (py + 0.3 < minY || py - 0.3 > maxY) continue;

        if (this.pushOutFromFootprint(px, pz, camRadius, obs).hit) {
          hit = true;
          break;
        }
      }

      // Other vehicles (plus excavator boom/stick/bucket & truck bed)
      if (!hit) {
        for (const dyn of dynamicColliders) {
          if (selfId && dyn.id === selfId) continue;
          if (!overlapsY(py - 0.3, py + 0.3, dyn.minY, dyn.maxY)) continue;
          if (this.pushOutFromFootprint(px, pz, camRadius, dyn.footprint).hit) {
            hit = true;
            break;
          }
        }
      }

      if (hit) {
        bestT = Math.min(bestT, Math.max(0.24, (i - 1) / steps));
        break;
      }
    }

    return bestT;
  }

  destroy(): void {
    this.coneBuffer?.destroy();
    this.barrelBuffer?.destroy();
    this.logBuffer?.destroy();
    this.rootEntity?.destroy();
  }
}
