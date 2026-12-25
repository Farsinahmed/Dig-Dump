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
  muddy: boolean;
}

const MAX_TRAIL_DECALS = 220;

/**
 * Hardware-instanced fading tyre & track marks stamped dynamically where players drive
 * across grass, dirt clearings, and muddy riverbanks (1 draw call total, zero shadows).
 */
export class TrailBatcher {
  readonly entity: Entity;
  private readonly tracks: TrailDecal[] = [];
  private cursor = 0;
  private readonly matrices = new Float32Array(MAX_TRAIL_DECALS * 16);
  private readonly vb: VertexBuffer;
  private readonly mi: MeshInstance;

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

    const format = VertexFormat.getDefaultInstancingFormat(device);
    this.vb = new VertexBuffer(device, format, MAX_TRAIL_DECALS, {
      data: this.matrices.buffer as ArrayBuffer,
      usage: BUFFER_DYNAMIC,
    });
    this.mi = new MeshInstance(mesh, mat);
    this.mi.setInstancing(this.vb, true);
    this.mi.instancingCount = 0;

    this.entity.addComponent('render', {
      meshInstances: [this.mi],
      castShadows: false,
      receiveShadows: true,
    });
    if (this.entity.render) {
      this.entity.render.customAabb = new BoundingBox(new Vec3(0, 5, 0), new Vec3(1250, 60, 1250));
    }
  }

  stamp(
    x: number,
    z: number,
    yawDeg: number,
    width: number,
    length: number,
    terrain: TerrainSurface,
    muddy = false,
  ): void {
    const y = terrain.sampleHeight(x, z) + 0.04;
    terrain.sampleNormal(x, z, this.scratchNormal);

    const decal: TrailDecal = {
      x,
      y,
      z,
      yawDeg,
      width,
      length,
      age: 0,
      maxAge: muddy ? 40 : 30,
      muddy,
    };

    if (this.tracks.length < MAX_TRAIL_DECALS) {
      this.tracks.push(decal);
    } else {
      this.tracks[this.cursor] = decal;
      this.cursor = (this.cursor + 1) % MAX_TRAIL_DECALS;
    }
  }

  stepAndFlush(dt: number): void {
    let active = 0;
    for (let i = 0; i < this.tracks.length; i++) {
      const tr = this.tracks[i];
      tr.age += dt;
      if (tr.age >= tr.maxAge) continue;

      const fade = 1 - tr.age / tr.maxAge;
      const sclF = Math.min(1, fade * 2.2);
      this.scratchPos.set(tr.x, tr.y, tr.z);
      this.scratchRot.setFromEulerAngles(0, tr.yawDeg, 0);
      this.scratchScl.set(tr.width * sclF, 1, tr.length * sclF);
      this.scratchMat.setTRS(this.scratchPos, this.scratchRot, this.scratchScl);
      this.matrices.set(this.scratchMat.data, active * 16);
      active++;
    }

    this.mi.instancingCount = active;
    if (active > 0) {
      const locked = this.vb.lock() as ArrayBuffer;
      new Float32Array(locked).set(this.matrices.subarray(0, active * 16));
      this.vb.unlock();
    }
  }

  clear(): void {
    this.tracks.length = 0;
    this.cursor = 0;
    this.mi.instancingCount = 0;
  }

  destroy(): void {
    this.vb.destroy();
    this.entity.destroy();
  }
}
