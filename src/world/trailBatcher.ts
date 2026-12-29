import {
  BUFFER_DYNAMIC,
  BoundingBox,
  Entity,
  GraphicsDevice,
  Mat4,
  Mesh,
  MeshInstance,
  PlaneGeometry,
  Quat,
  Vec2,
  Vec3,
  VertexBuffer,
  VertexFormat,
} from 'playcanvas';
import { ToonMaterialFactory } from '../core/toonMaterial';
import type { TerrainSurface } from './terrainTypes';

interface TrailDecal {
  x: number;
  y: number;
  z: number;
  yawDeg: number;
  width: number;
  length: number;
  age: number;
  maxAge: number;
  kind: 'dirt' | 'wet' | 'wake';
}

const MAX_TRAIL_DECALS = 180;
const MAX_WET_DECALS = 120;
const MAX_WAKE_DECALS = 96;

/**
 * Hardware-instanced fading tyre/track marks, wet tracks leaving water,
 * and expanding water wakes/ripples inside river crossings (0 shadow draw calls).
 */
export class TrailBatcher {
  readonly entity: Entity;
  private readonly tracks: TrailDecal[] = [];
  private cursor = 0;
  private readonly matrices = new Float32Array(MAX_TRAIL_DECALS * 16);
  private readonly wetMatrices = new Float32Array(MAX_WET_DECALS * 16);
  private readonly wakeMatrices = new Float32Array(MAX_WAKE_DECALS * 16);
  private readonly vb: VertexBuffer;
  private readonly wetVb: VertexBuffer;
  private readonly wakeVb: VertexBuffer;
  private readonly mi: MeshInstance;
  private readonly wetMi: MeshInstance;
  private readonly wakeMi: MeshInstance;

  private readonly scratchMat = new Mat4();
  private readonly scratchPos = new Vec3();
  private readonly scratchRot = new Quat();
  private readonly scratchScl = new Vec3();
  private readonly scratchNormal = new Vec3(0, 1, 0);

  constructor(device: GraphicsDevice, materials: ToonMaterialFactory) {
    this.entity = new Entity('InstancedWheelTrails');

    const geo = new PlaneGeometry({ halfExtents: new Vec2(0.5, 0.5) });
    const mesh = Mesh.fromGeometry(device, geo);
    const mat = materials.getToonMaterial({
      color: '#4B321F',
      opacity: 0.56,
      depthWrite: false,
      keyTag: 'wheel-trail-decal',
    });

    const wetMat = materials.getToonMaterial({
      color: '#25170D',
      opacity: 0.72,
      depthWrite: false,
      keyTag: 'wheel-trail-wet',
    });
    const wakeMat = materials.getToonMaterial({
      color: '#E5FAFF',
      emissive: '#B5F3FF',
      emissiveIntensity: 0.35,
      opacity: 0.68,
      depthWrite: false,
      keyTag: 'water-wake-ripple',
    });

    const format = VertexFormat.getDefaultInstancingFormat(device);
    this.vb = new VertexBuffer(device, format, MAX_TRAIL_DECALS, {
      data: this.matrices.buffer as ArrayBuffer,
      usage: BUFFER_DYNAMIC,
    });
    this.wetVb = new VertexBuffer(device, format, MAX_WET_DECALS, {
      data: this.wetMatrices.buffer as ArrayBuffer,
      usage: BUFFER_DYNAMIC,
    });
    this.wakeVb = new VertexBuffer(device, format, MAX_WAKE_DECALS, {
      data: this.wakeMatrices.buffer as ArrayBuffer,
      usage: BUFFER_DYNAMIC,
    });

    this.mi = new MeshInstance(mesh, mat);
    this.mi.setInstancing(this.vb, true);
    this.mi.instancingCount = 0;

    this.wetMi = new MeshInstance(mesh, wetMat);
    this.wetMi.setInstancing(this.wetVb, true);
    this.wetMi.instancingCount = 0;

    this.wakeMi = new MeshInstance(mesh, wakeMat);
    this.wakeMi.setInstancing(this.wakeVb, true);
    this.wakeMi.instancingCount = 0;

    this.entity.addComponent('render', {
      meshInstances: [this.mi, this.wetMi, this.wakeMi],
      castShadows: false,
      receiveShadows: true,
    });
    if (this.entity.render) {
      this.entity.render.customAabb = new BoundingBox(new Vec3(0, 2, 0), new Vec3(40, 12, 40));
    }
    this.entity.enabled = false;
  }

  stamp(
    x: number,
    z: number,
    yawDeg: number,
    width: number,
    length: number,
    terrain: TerrainSurface,
    wetOrKind: boolean | 'dirt' | 'wet' | 'wake' = false,
    surfaceY?: number,
  ): void {
    const kind: 'dirt' | 'wet' | 'wake' =
      typeof wetOrKind === 'string' ? wetOrKind : wetOrKind ? 'wet' : 'dirt';
    const y = kind === 'wake' && surfaceY !== undefined ? surfaceY + 0.05 : terrain.sampleHeight(x, z) + 0.04;
    terrain.sampleNormal(x, z, this.scratchNormal);

    const decal: TrailDecal = {
      x,
      y,
      z,
      yawDeg,
      width,
      length,
      age: 0,
      maxAge: kind === 'wake' ? 2.4 : kind === 'wet' ? 24 : 30,
      kind,
    };

    if (this.tracks.length < MAX_TRAIL_DECALS) {
      this.tracks.push(decal);
    } else {
      this.tracks[this.cursor] = decal;
      this.cursor = (this.cursor + 1) % MAX_TRAIL_DECALS;
    }
  }

  stepAndFlush(dt: number): void {
    let activeDirt = 0;
    let activeWet = 0;
    let activeWake = 0;

    for (let i = 0; i < this.tracks.length; i++) {
      const tr = this.tracks[i];
      tr.age += dt;
      if (tr.age >= tr.maxAge) continue;

      const t = tr.age / tr.maxAge;
      const fade = 1 - t;
      if (tr.kind === 'wake') {
        if (activeWake >= MAX_WAKE_DECALS) continue;
        // Expanding water ripple wake ring
        const expand = 1.0 + t * 1.65;
        const shrink = Math.min(1, fade * 1.8);
        this.scratchPos.set(tr.x, tr.y, tr.z);
        this.scratchRot.setFromEulerAngles(0, tr.yawDeg, 0);
        this.scratchScl.set(tr.width * expand, 1, tr.length * expand * shrink);
        this.scratchMat.setTRS(this.scratchPos, this.scratchRot, this.scratchScl);
        this.wakeMatrices.set(this.scratchMat.data, activeWake * 16);
        activeWake++;
      } else if (tr.kind === 'wet') {
        if (activeWet >= MAX_WET_DECALS) continue;
        const sclF = Math.min(1, fade * 2.2);
        this.scratchPos.set(tr.x, tr.y, tr.z);
        this.scratchRot.setFromEulerAngles(0, tr.yawDeg, 0);
        this.scratchScl.set(tr.width * sclF, 1, tr.length * sclF);
        this.scratchMat.setTRS(this.scratchPos, this.scratchRot, this.scratchScl);
        this.wetMatrices.set(this.scratchMat.data, activeWet * 16);
        activeWet++;
      } else {
        if (activeDirt >= MAX_TRAIL_DECALS) continue;
        const sclF = Math.min(1, fade * 2.2);
        this.scratchPos.set(tr.x, tr.y, tr.z);
        this.scratchRot.setFromEulerAngles(0, tr.yawDeg, 0);
        this.scratchScl.set(tr.width * sclF, 1, tr.length * sclF);
        this.scratchMat.setTRS(this.scratchPos, this.scratchRot, this.scratchScl);
        this.matrices.set(this.scratchMat.data, activeDirt * 16);
        activeDirt++;
      }
    }

    this.mi.instancingCount = activeDirt;
    this.wetMi.instancingCount = activeWet;
    this.wakeMi.instancingCount = activeWake;
    const totalDecals = activeDirt + activeWet + activeWake;
    this.entity.enabled = totalDecals > 0;
    if (totalDecals <= 0) return;

    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    const expandBox = (mats: Float32Array, cnt: number) => {
      for (let i = 0; i < cnt; i++) {
        const off = i * 16;
        const x = mats[off + 12];
        const y = mats[off + 13];
        const z = mats[off + 14];
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
    };

    if (activeDirt > 0) {
      const locked = this.vb.lock() as ArrayBuffer;
      new Float32Array(locked).set(this.matrices.subarray(0, activeDirt * 16));
      this.vb.unlock();
      expandBox(this.matrices, activeDirt);
    }
    if (activeWet > 0) {
      const locked = this.wetVb.lock() as ArrayBuffer;
      new Float32Array(locked).set(this.wetMatrices.subarray(0, activeWet * 16));
      this.wetVb.unlock();
      expandBox(this.wetMatrices, activeWet);
    }
    if (activeWake > 0) {
      const locked = this.wakeVb.lock() as ArrayBuffer;
      new Float32Array(locked).set(this.wakeMatrices.subarray(0, activeWake * 16));
      this.wakeVb.unlock();
      expandBox(this.wakeMatrices, activeWake);
    }
    if (this.entity.render) {
      const box = this.entity.render.customAabb ?? new BoundingBox();
      box.center.set((minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5);
      box.halfExtents.set(
        (maxX - minX) * 0.5 + 3,
        (maxY - minY) * 0.5 + 4,
        (maxZ - minZ) * 0.5 + 3,
      );
      this.entity.render.customAabb = box;
    }
  }

  clear(): void {
    this.tracks.length = 0;
    this.cursor = 0;
    this.mi.instancingCount = 0;
    this.wetMi.instancingCount = 0;
    this.wakeMi.instancingCount = 0;
    this.entity.enabled = false;
  }

  destroy(): void {
    this.vb.destroy();
    this.wetVb.destroy();
    this.wakeVb.destroy();
    this.entity.destroy();
  }
}
