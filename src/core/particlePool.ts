import {
  BUFFER_DYNAMIC,
  BoundingBox,
  Entity,
  GraphicsDevice,
  Mat4,
  Mesh,
  MeshInstance,
  Quat,
  SphereGeometry,
  Vec3,
  VertexBuffer,
  VertexFormat,
} from 'playcanvas';
import { PALETTE } from './palette';
import { ToonMaterialFactory } from './toonMaterial';
import type { TerrainSurface } from '../world/terrainTypes';
import { getGraphicsProfile, type LegacyQualityPreset } from './graphicsConfig';
import { syncEntityBoundsFromMatrices } from '../world/viewCulling';

interface DustParticle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  startScale: number;
  maxScale: number;
}

interface DirtParticle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  vrx: number;
  vry: number;
  age: number;
  life: number;
  scale: number;
}

const MAX_DUST = 96;
const MAX_DIRT = 64;
const MAX_SPLASH = 64;
const MAX_BLOOD = 36;

/**
 * Hardware-instanced particle pool for cotton-puff dust (#FFC078) and
 * tumbling excavated dirt chunks (#9E3F18). Uses 1 draw call per pool.
 */
export class ParticlePool {
  readonly root: Entity;

  private readonly dustList: DustParticle[] = [];
  private readonly dirtList: DirtParticle[] = [];
  private readonly splashList: DustParticle[] = [];
  private readonly bloodList: DustParticle[] = [];

  private readonly dustMatrices = new Float32Array(MAX_DUST * 16);
  private readonly dirtMatrices = new Float32Array(MAX_DIRT * 16);
  private readonly splashMatrices = new Float32Array(MAX_SPLASH * 16);
  private readonly bloodMatrices = new Float32Array(MAX_BLOOD * 16);
  private readonly dustVb: VertexBuffer;
  private readonly dirtVb: VertexBuffer;
  private readonly splashVb: VertexBuffer;
  private readonly bloodVb: VertexBuffer;
  private readonly dustMi: MeshInstance;
  private readonly dirtMi: MeshInstance;
  private readonly splashMi: MeshInstance;
  private readonly bloodMi: MeshInstance;

  private maxActiveDust = MAX_DUST;
  private maxActiveDirt = MAX_DIRT;
  private maxActiveSplash = MAX_SPLASH;
  private maxActiveBlood = MAX_BLOOD;

  private readonly scratchMat = new Mat4();
  private readonly scratchPos = new Vec3();
  private readonly scratchQuat = new Quat();
  private readonly scratchScale = new Vec3();
  private readonly dustEntity: Entity;
  private readonly dirtEntity: Entity;
  private readonly splashEntity: Entity;
  private readonly bloodEntity: Entity;
  private readonly dustBounds = new BoundingBox();
  private readonly dirtBounds = new BoundingBox();
  private readonly splashBounds = new BoundingBox();
  private readonly bloodBounds = new BoundingBox();

  constructor(device: GraphicsDevice, materials: ToonMaterialFactory) {
    this.root = new Entity('ParticlePoolRoot');
    const vbFormat = VertexFormat.getDefaultInstancingFormat(device);

    // 1. Dust puffs (#FFC078, unlit/soft toon, castShadows: false)
    const dustMesh = Mesh.fromGeometry(
      device,
      new SphereGeometry({ radius: 0.45, latitudeBands: 7, longitudeBands: 8 }),
    );
    const dustMat = materials.getToonMaterial({
      color: PALETTE.dust,
      emissive: PALETTE.dust,
      emissiveIntensity: 0.25,
    });
    this.dustVb = new VertexBuffer(device, vbFormat, MAX_DUST, {
      data: this.dustMatrices.buffer as ArrayBuffer,
      usage: BUFFER_DYNAMIC,
    });
    this.dustMi = new MeshInstance(dustMesh, dustMat);
    this.dustMi.setInstancing(this.dustVb, true);
    this.dustMi.instancingCount = 0;

    const dustEntity = new Entity('DustInstancePool');
    this.dustEntity = dustEntity;
    dustEntity.addComponent('render', {
      meshInstances: [this.dustMi],
      castShadows: false,
      receiveShadows: false,
    });
    if (dustEntity.render) {
      dustEntity.render.customAabb = new BoundingBox(new Vec3(0, 8, 0), new Vec3(40, 20, 40));
    }
    dustEntity.enabled = false;
    this.root.addChild(dustEntity);

    // 2. Tumbling dirt chunks (#9E3F18, castShadows: false)
    const dirtMesh = Mesh.fromGeometry(
      device,
      new SphereGeometry({ radius: 0.22, latitudeBands: 4, longitudeBands: 5 }),
    );
    const dirtMat = materials.getToonMaterial({
      color: PALETTE.shadedRock,
      flatShading: true,
    });
    this.dirtVb = new VertexBuffer(device, vbFormat, MAX_DIRT, {
      data: this.dirtMatrices.buffer as ArrayBuffer,
      usage: BUFFER_DYNAMIC,
    });
    this.dirtMi = new MeshInstance(dirtMesh, dirtMat);
    this.dirtMi.setInstancing(this.dirtVb, true);
    this.dirtMi.instancingCount = 0;

    const dirtEntity = new Entity('DirtInstancePool');
    this.dirtEntity = dirtEntity;
    dirtEntity.addComponent('render', {
      meshInstances: [this.dirtMi],
      castShadows: false,
      receiveShadows: true,
    });
    if (dirtEntity.render) {
      dirtEntity.render.customAabb = new BoundingBox(new Vec3(0, 8, 0), new Vec3(40, 20, 40));
    }
    dirtEntity.enabled = false;
    this.root.addChild(dirtEntity);

    // 3. White-aqua water splashes, waterfall mist & rapid rock foam (castShadows: false)
    const splashMat = materials.getToonMaterial({
      color: '#DDF8FF',
      emissive: '#B8F2FF',
      emissiveIntensity: 0.45,
      opacity: 0.85,
      depthWrite: false,
    });
    this.splashVb = new VertexBuffer(device, vbFormat, MAX_SPLASH, {
      data: this.splashMatrices.buffer as ArrayBuffer,
      usage: BUFFER_DYNAMIC,
    });
    this.splashMi = new MeshInstance(dustMesh, splashMat);
    this.splashMi.setInstancing(this.splashVb, true);
    this.splashMi.instancingCount = 0;

    const splashEntity = new Entity('SplashInstancePool');
    this.splashEntity = splashEntity;
    splashEntity.addComponent('render', {
      meshInstances: [this.splashMi],
      castShadows: false,
      receiveShadows: false,
    });
    if (splashEntity.render) {
      splashEntity.render.customAabb = new BoundingBox(new Vec3(0, 8, 0), new Vec3(40, 20, 40));
    }
    splashEntity.enabled = false;
    this.root.addChild(splashEntity);

    // 4. Stylized crimson droplets for small-animal vehicle impact (0 draw calls unless active)
    const bloodMesh = Mesh.fromGeometry(
      device,
      new SphereGeometry({ radius: 0.14, latitudeBands: 4, longitudeBands: 5 }),
    );
    const bloodMat = materials.getToonMaterial({
      color: '#B81D24',
      emissive: '#6E0D12',
      emissiveIntensity: 0.18,
    });
    this.bloodVb = new VertexBuffer(device, vbFormat, MAX_BLOOD, {
      data: this.bloodMatrices.buffer as ArrayBuffer,
      usage: BUFFER_DYNAMIC,
    });
    this.bloodMi = new MeshInstance(bloodMesh, bloodMat);
    this.bloodMi.setInstancing(this.bloodVb, true);
    this.bloodMi.instancingCount = 0;

    const bloodEntity = new Entity('BloodSplashInstancePool');
    this.bloodEntity = bloodEntity;
    bloodEntity.addComponent('render', {
      meshInstances: [this.bloodMi],
      castShadows: false,
      receiveShadows: false,
    });
    if (bloodEntity.render) {
      bloodEntity.render.customAabb = new BoundingBox(new Vec3(0, 8, 0), new Vec3(40, 20, 40));
    }
    bloodEntity.enabled = false;
    this.root.addChild(bloodEntity);
  }

  setQualityPreset(preset: LegacyQualityPreset): void {
    const scale = getGraphicsProfile(preset).maxParticleScale;
    this.maxActiveDust = Math.max(16, Math.round(MAX_DUST * scale));
    this.maxActiveDirt = Math.max(12, Math.round(MAX_DIRT * scale));
    this.maxActiveSplash = Math.max(8, Math.round(MAX_SPLASH * scale));
    this.maxActiveBlood = Math.max(6, Math.round(MAX_BLOOD * scale));
  }

  setEcoMode(eco: boolean): void {
    this.setQualityPreset(eco ? 'low' : 'high');
  }

  emitBloodSplash(x: number, y: number, z: number, impactVx = 0, impactVz = 0): void {
    const count = 9;
    for (let i = 0; i < count; i++) {
      if (this.bloodList.length >= this.maxActiveBlood) {
        this.bloodList.shift();
      }
      const ang = Math.random() * Math.PI * 2;
      const spd = 1.4 + Math.random() * 2.8;
      this.bloodList.push({
        x,
        y,
        z,
        vx: Math.cos(ang) * spd + impactVx * 0.28,
        vy: 1.6 + Math.random() * 2.4,
        vz: Math.sin(ang) * spd + impactVz * 0.28,
        age: 0,
        life: 0.45 + Math.random() * 0.22,
        startScale: 0.55 + Math.random() * 0.45,
        maxScale: 0.9 + Math.random() * 0.55,
      });
    }
  }

  emitSplash(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    startScale = 0.45,
    maxScale = 1.4,
    life = 0.65,
  ): void {
    if (this.splashList.length >= this.maxActiveSplash) {
      this.splashList.shift();
    }
    this.splashList.push({
      x,
      y,
      z,
      vx,
      vy,
      vz,
      age: 0,
      life,
      startScale,
      maxScale,
    });
  }

  emitDust(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    startScale = 0.5,
    maxScale = 1.35,
    life = 0.75,
  ): void {
    if (this.dustList.length >= this.maxActiveDust) {
      this.dustList.shift();
    }
    this.dustList.push({
      x,
      y,
      z,
      vx,
      vy,
      vz,
      age: 0,
      life,
      startScale,
      maxScale,
    });
  }

  emitDirtChunk(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    scale = 1.0,
    life = 1.05,
  ): void {
    if (this.dirtList.length >= this.maxActiveDirt) {
      this.dirtList.shift();
    }
    this.dirtList.push({
      x,
      y,
      z,
      vx,
      vy,
      vz,
      rx: Math.random() * 180,
      ry: Math.random() * 180,
      rz: Math.random() * 180,
      vrx: (Math.random() - 0.5) * 420,
      vry: (Math.random() - 0.5) * 420,
      age: 0,
      life,
      scale,
    });
  }

  step(dt: number, terrain: TerrainSurface): void {
    // Update dust puffs
    for (let i = this.dustList.length - 1; i >= 0; i--) {
      const p = this.dustList[i];
      p.age += dt;
      if (p.age >= p.life) {
        this.dustList.splice(i, 1);
        continue;
      }
      const drag = Math.exp(-3.0 * dt);
      p.vx *= drag;
      p.vz *= drag;
      p.vy += 0.65 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
    }

    // Update tumbling dirt chunks
    for (let i = this.dirtList.length - 1; i >= 0; i--) {
      const c = this.dirtList[i];
      c.age += dt;
      if (c.age >= c.life) {
        this.dirtList.splice(i, 1);
        continue;
      }
      c.vy -= 21 * dt;
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      c.z += c.vz * dt;
      c.rx += c.vrx * dt;
      c.ry += c.vry * dt;

      const gy = terrain.sampleHeight(c.x, c.z) + 0.14 * c.scale;
      if (c.y < gy) {
        c.y = gy;
        c.vy = Math.abs(c.vy) * 0.25;
        c.vx *= 0.55;
        c.vz *= 0.55;
      }
    }

    // Update water spray / splashes / rapid foam
    for (let i = this.splashList.length - 1; i >= 0; i--) {
      const s = this.splashList[i];
      s.age += dt;
      if (s.age >= s.life) {
        this.splashList.splice(i, 1);
        continue;
      }
      s.vy -= 9.5 * dt;
      s.vx *= Math.exp(-2.2 * dt);
      s.vz *= Math.exp(-2.2 * dt);
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.z += s.vz * dt;
    }

    // Update stylized crimson droplets
    for (let i = this.bloodList.length - 1; i >= 0; i--) {
      const b = this.bloodList[i];
      b.age += dt;
      if (b.age >= b.life) {
        this.bloodList.splice(i, 1);
        continue;
      }
      b.vy -= 14 * dt;
      b.vx *= Math.exp(-3.4 * dt);
      b.vz *= Math.exp(-3.4 * dt);
      b.x += b.vx * dt;
      b.y = Math.max(terrain.sampleHeight(b.x, b.z) + 0.04, b.y + b.vy * dt);
      b.z += b.vz * dt;
    }

    this.flushBuffers();
  }

  private flushBuffers(): void {
    const dustCount = this.dustList.length;
    this.dustMi.instancingCount = dustCount;
    this.dustEntity.enabled = dustCount > 0;
    if (dustCount > 0) {
      for (let i = 0; i < dustCount; i++) {
        const p = this.dustList[i];
        const t = p.age / p.life;
        // Expand quickly over first 30%, then shrink cleanly to 0
        const s =
          t < 0.3
            ? p.startScale + (p.maxScale - p.startScale) * (t / 0.3)
            : p.maxScale * (1 - (t - 0.3) / 0.7);
        this.scratchPos.set(p.x, p.y, p.z);
        this.scratchQuat.set(0, 0, 0, 1);
        this.scratchScale.set(s, s * 0.85, s);
        this.scratchMat.setTRS(this.scratchPos, this.scratchQuat, this.scratchScale);
        this.dustMatrices.set(this.scratchMat.data, i * 16);
      }
      const locked = this.dustVb.lock() as ArrayBuffer;
      new Float32Array(locked).set(this.dustMatrices.subarray(0, dustCount * 16));
      this.dustVb.unlock();
      syncEntityBoundsFromMatrices(this.dustEntity, this.dustMatrices, dustCount, this.dustBounds, 3, 3);
    }

    const dirtCount = this.dirtList.length;
    this.dirtMi.instancingCount = dirtCount;
    this.dirtEntity.enabled = dirtCount > 0;
    if (dirtCount > 0) {
      for (let i = 0; i < dirtCount; i++) {
        const c = this.dirtList[i];
        const t = c.age / c.life;
        const s = c.scale * (t > 0.7 ? (1 - t) / 0.3 : 1);
        this.scratchPos.set(c.x, c.y, c.z);
        this.scratchQuat.setFromEulerAngles(c.rx, c.ry, c.rz);
        this.scratchScale.set(s, s * 0.8, s);
        this.scratchMat.setTRS(this.scratchPos, this.scratchQuat, this.scratchScale);
        this.dirtMatrices.set(this.scratchMat.data, i * 16);
      }
      const locked = this.dirtVb.lock() as ArrayBuffer;
      new Float32Array(locked).set(this.dirtMatrices.subarray(0, dirtCount * 16));
      this.dirtVb.unlock();
      syncEntityBoundsFromMatrices(this.dirtEntity, this.dirtMatrices, dirtCount, this.dirtBounds, 2, 2);
    }

    const splashCount = this.splashList.length;
    this.splashMi.instancingCount = splashCount;
    this.splashEntity.enabled = splashCount > 0;
    if (splashCount > 0) {
      for (let i = 0; i < splashCount; i++) {
        const sp = this.splashList[i];
        const t = sp.age / sp.life;
        const s =
          t < 0.25
            ? sp.startScale + (sp.maxScale - sp.startScale) * (t / 0.25)
            : sp.maxScale * (1 - (t - 0.25) / 0.75);
        this.scratchPos.set(sp.x, sp.y, sp.z);
        this.scratchQuat.set(0, 0, 0, 1);
        this.scratchScale.set(s, s * 0.75, s);
        this.scratchMat.setTRS(this.scratchPos, this.scratchQuat, this.scratchScale);
        this.splashMatrices.set(this.scratchMat.data, i * 16);
      }
      const locked = this.splashVb.lock() as ArrayBuffer;
      new Float32Array(locked).set(this.splashMatrices.subarray(0, splashCount * 16));
      this.splashVb.unlock();
      syncEntityBoundsFromMatrices(this.splashEntity, this.splashMatrices, splashCount, this.splashBounds, 3, 3);
    }

    const bloodCount = this.bloodList.length;
    this.bloodMi.instancingCount = bloodCount;
    this.bloodEntity.enabled = bloodCount > 0;
    if (bloodCount > 0) {
      for (let i = 0; i < bloodCount; i++) {
        const b = this.bloodList[i];
        const t = b.age / b.life;
        const s = b.maxScale * (1 - t * 0.78);
        this.scratchPos.set(b.x, b.y, b.z);
        this.scratchQuat.set(0, 0, 0, 1);
        this.scratchScale.set(s, s, s);
        this.scratchMat.setTRS(this.scratchPos, this.scratchQuat, this.scratchScale);
        this.bloodMatrices.set(this.scratchMat.data, i * 16);
      }
      const locked = this.bloodVb.lock() as ArrayBuffer;
      new Float32Array(locked).set(this.bloodMatrices.subarray(0, bloodCount * 16));
      this.bloodVb.unlock();
      syncEntityBoundsFromMatrices(this.bloodEntity, this.bloodMatrices, bloodCount, this.bloodBounds, 2, 2);
    }
  }

  destroy(): void {
    this.dustVb.destroy();
    this.dirtVb.destroy();
    this.splashVb.destroy();
    this.bloodVb.destroy();
    this.root.destroy();
  }
}
