import {
  BUFFER_DYNAMIC,
  BoundingBox,
  CylinderGeometry,
  Entity,
  GraphicsDevice,
  Mat4,
  Mesh,
  MeshInstance,
  Quat,
  StandardMaterial,
  Vec3,
  VertexBuffer,
  VertexFormat,
} from 'playcanvas';
import { ToonMaterialFactory } from '../core/toonMaterial';
import type { TerrainSurface } from './terrainTypes';
import type { WindState } from './windSystem';
import { syncEntityBoundsFromMatrices } from './viewCulling';

export type RainGrade = 'clear' | 'drizzle' | 'normal' | 'heavy';

const MAX_RAIN_DROPS = 150;
const MAX_SPLASH_RINGS = 60;
const MAX_PUDDLES = 16;
const MAX_WIND_LEAVES = 36;

import { isPointInsideWorkshopRoof } from './workshopBay';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function gradeToTargetIntensity(grade: RainGrade): number {
  switch (grade) {
    case 'drizzle':
      return 0.35;
    case 'normal':
      return 0.68;
    case 'heavy':
      return 1.0;
    default:
      return 0;
  }
}

export function isInsideWorkstationRoof(x: number, z: number): boolean {
  return isPointInsideWorkshopRoof(x, z);
}

interface DropParticle {
  ox: number;
  y: number;
  oz: number;
  speed: number;
}

interface RingParticle {
  x: number;
  y: number;
  z: number;
  age: number;
  life: number;
}

interface WindLeafParticle {
  x: number;
  y: number;
  z: number;
  spin: number;
  phase: number;
  scale: number;
  speedMul: number;
}

/**
 * Random weather system cycling smoothly between Clear, Drizzle, Normal, and Heavy rain.
 * Uses hardware instancing for raindrops, ground splash rings, and flat puddle sheen
 * (only 3 main draw calls, 0 shadows) + shields inside the Quarry Workstation.
 */
export class WeatherSystem {
  readonly root: Entity;

  private phase: RainGrade = 'clear';
  private overrideMode: 'auto' | RainGrade = 'auto';
  private phaseTimer = 65; // First rain begins randomly ~1 minute after startup
  private intensity = 0;
  private wetness = 0;
  private lowQuality = false;

  private readonly drops: DropParticle[] = [];
  private readonly rings: RingParticle[] = [];
  private readonly leaves: WindLeafParticle[] = [];
  private readonly puddleSpots: Array<[number, number, number]> = [
    [-16, -10, 2.6],
    [-12, -2, 3.1],
    [-4, -10, 2.8],
    [4, -8, 2.5],
    [10, 2, 2.9],
    [-10, 6, 3.2],
    [-19, -15, 2.2],
    [2, 12, 2.7],
    [14, -10, 2.4],
    [-6, -20, 2.6],
    [24, 2, 2.3],
    [34, -2, 2.4],
    [-22, 14, 2.5],
    [6, 18, 2.2],
    [-2, 24, 2.6],
    [16, 16, 2.3],
  ];

  private readonly dropMatrices = new Float32Array(MAX_RAIN_DROPS * 16);
  private readonly ringMatrices = new Float32Array(MAX_SPLASH_RINGS * 16);
  private readonly puddleMatrices = new Float32Array(MAX_PUDDLES * 16);
  private readonly leafMatrices = new Float32Array(MAX_WIND_LEAVES * 16);

  private readonly dropVb: VertexBuffer;
  private readonly ringVb: VertexBuffer;
  private readonly puddleVb: VertexBuffer;
  private readonly leafVb: VertexBuffer;
  private readonly dropMi: MeshInstance;
  private readonly ringMi: MeshInstance;
  private readonly puddleMi: MeshInstance;
  private readonly leafMi: MeshInstance;
  private readonly dropMat: StandardMaterial;
  private readonly ringMat: StandardMaterial;
  private readonly puddleMat: StandardMaterial;
  private readonly leafMat: StandardMaterial;

  private readonly scratchMat = new Mat4();
  private readonly scratchPos = new Vec3();
  private readonly scratchRot = new Quat();
  private readonly scratchScl = new Vec3();

  constructor(
    device: GraphicsDevice,
    materials: ToonMaterialFactory,
    private readonly terrainMat: StandardMaterial,
    terrain: TerrainSurface,
  ) {
    this.root = new Entity('WeatherSystemRoot');
    const vbFormat = VertexFormat.getDefaultInstancingFormat(device);

    for (let i = 0; i < MAX_RAIN_DROPS; i++) {
      this.drops.push({
        ox: (Math.random() - 0.5) * 40,
        y: Math.random() * 20,
        oz: (Math.random() - 0.5) * 40,
        speed: 19 + Math.random() * 7,
      });
    }
    for (let i = 0; i < MAX_SPLASH_RINGS; i++) {
      this.rings.push({ x: 0, y: 0, z: 0, age: 1, life: 0.45 });
    }
    for (let i = 0; i < MAX_WIND_LEAVES; i++) {
      this.leaves.push({
        x: (Math.random() - 0.5) * 44,
        y: 1.5 + Math.random() * 9,
        z: (Math.random() - 0.5) * 44,
        spin: Math.random() * Math.PI * 2,
        phase: Math.random() * Math.PI * 2,
        scale: 0.75 + Math.random() * 0.6,
        speedMul: 0.75 + Math.random() * 0.55,
      });
    }

    // 1. Slanted rain streak instancing pool
    const dropMesh = Mesh.fromGeometry(
      device,
      new CylinderGeometry({ radius: 0.04, height: 1.35, capSegments: 4 }),
    );
    this.dropMat = materials.getToonMaterial({
      color: '#D8F2FF',
      emissive: '#B6E8FF',
      emissiveIntensity: 0.35,
      opacity: 0.58,
      depthWrite: false,
      keyTag: 'rain-drops-pool',
    });
    this.dropVb = new VertexBuffer(device, vbFormat, MAX_RAIN_DROPS, {
      data: this.dropMatrices.buffer as ArrayBuffer,
      usage: BUFFER_DYNAMIC,
    });
    this.dropMi = new MeshInstance(dropMesh, this.dropMat);
    this.dropMi.setInstancing(this.dropVb, true);
    this.dropMi.instancingCount = 0;
    const dropEntity = new Entity('RainDropPool');
    dropEntity.addComponent('render', {
      meshInstances: [this.dropMi],
      castShadows: false,
      receiveShadows: false,
    });
    if (dropEntity.render) {
      dropEntity.render.customAabb = new BoundingBox(new Vec3(0, 10, 0), new Vec3(36, 22, 36));
    }
    this.root.addChild(dropEntity);

    // 2. Rain splash ripple discs on ground/water
    const ringMesh = Mesh.fromGeometry(
      device,
      new CylinderGeometry({ radius: 0.5, height: 0.03, capSegments: 8 }),
    );
    this.ringMat = materials.getToonMaterial({
      color: '#E6FAFF',
      emissive: '#C2F3FF',
      emissiveIntensity: 0.3,
      opacity: 0.5,
      depthWrite: false,
      keyTag: 'rain-splash-rings',
    });
    this.ringVb = new VertexBuffer(device, vbFormat, MAX_SPLASH_RINGS, {
      data: this.ringMatrices.buffer as ArrayBuffer,
      usage: BUFFER_DYNAMIC,
    });
    this.ringMi = new MeshInstance(ringMesh, this.ringMat);
    this.ringMi.setInstancing(this.ringVb, true);
    this.ringMi.instancingCount = 0;
    const ringEntity = new Entity('RainSplashRings');
    ringEntity.addComponent('render', {
      meshInstances: [this.ringMi],
      castShadows: false,
      receiveShadows: false,
    });
    if (ringEntity.render) {
      ringEntity.render.customAabb = new BoundingBox(new Vec3(0, 6, 0), new Vec3(36, 16, 36));
    }
    this.root.addChild(ringEntity);

    // 3. Flat glossy quarry puddles that grow in during wet weather
    const puddleMesh = Mesh.fromGeometry(
      device,
      new CylinderGeometry({ radius: 1.0, height: 0.025, capSegments: 14 }),
    );
    this.puddleMat = materials.getToonMaterial({
      color: '#5CA5C4',
      gloss: 0.94,
      opacity: 0,
      depthWrite: false,
      keyTag: 'rain-puddle-pool',
    });
    this.puddleVb = new VertexBuffer(device, vbFormat, MAX_PUDDLES, {
      data: this.puddleMatrices.buffer as ArrayBuffer,
      usage: BUFFER_DYNAMIC,
    });
    this.puddleMi = new MeshInstance(puddleMesh, this.puddleMat);
    this.puddleMi.setInstancing(this.puddleVb, true);
    this.puddleMi.instancingCount = 0;
    const puddleEntity = new Entity('RainPuddles');
    puddleEntity.addComponent('render', {
      meshInstances: [this.puddleMi],
      castShadows: false,
      receiveShadows: true,
    });
    if (puddleEntity.render) {
      puddleEntity.render.customAabb = new BoundingBox(new Vec3(0, 4, 0), new Vec3(80, 20, 80));
    }
    this.root.addChild(puddleEntity);

    // 4. Windblown flying leaves (instanced, spawns lightly in breeze & swarms in storm gusts)
    const leafGeo = new CylinderGeometry({ radius: 0.12, height: 0.015, capSegments: 5 });
    const leafMesh = Mesh.fromGeometry(device, leafGeo);
    this.leafMat = materials.getToonMaterial({
      color: '#73A641',
      keyTag: 'wind-leaf-particles',
    });
    this.leafVb = new VertexBuffer(device, vbFormat, MAX_WIND_LEAVES, {
      data: this.leafMatrices.buffer as ArrayBuffer,
      usage: BUFFER_DYNAMIC,
    });
    this.leafMi = new MeshInstance(leafMesh, this.leafMat);
    this.leafMi.setInstancing(this.leafVb, true);
    this.leafMi.instancingCount = 0;
    const leafEntity = new Entity('WindLeavesPool');
    leafEntity.addComponent('render', {
      meshInstances: [this.leafMi],
      castShadows: false,
      receiveShadows: false,
    });
    if (leafEntity.render) {
      leafEntity.render.customAabb = new BoundingBox(new Vec3(0, 12, 0), new Vec3(40, 24, 40));
    }
    this.root.addChild(leafEntity);

    // Prime initial transforms
    this.syncPuddles(terrain, 0);
  }

  setLowQuality(low: boolean): void {
    this.lowQuality = low;
  }

  setOverride(mode: 'auto' | RainGrade): void {
    this.overrideMode = mode;
    if (mode !== 'auto') {
      this.phase = mode;
      this.intensity = gradeToTargetIntensity(mode);
      this.wetness = Math.max(this.wetness, this.intensity * 0.65);
    }
  }

  getOverride(): 'auto' | RainGrade {
    return this.overrideMode;
  }

  getSnapshot(): {
    phase: RainGrade;
    overrideMode: 'auto' | RainGrade;
    phaseTimer: number;
    intensity: number;
    wetness: number;
  } {
    return {
      phase: this.phase,
      overrideMode: this.overrideMode,
      phaseTimer: this.phaseTimer,
      intensity: this.intensity,
      wetness: this.wetness,
    };
  }

  restoreSnapshot(snap: {
    phase: RainGrade;
    overrideMode: 'auto' | RainGrade;
    phaseTimer: number;
    intensity: number;
    wetness: number;
  }): void {
    this.phase = snap.phase;
    this.overrideMode = snap.overrideMode;
    this.phaseTimer = snap.phaseTimer;
    this.intensity = snap.intensity;
    this.wetness = snap.wetness;
    if (this.intensity < 0.02) {
      this.dropMi.instancingCount = 0;
      this.ringMi.instancingCount = 0;
    }
  }

  getState(): {
    phase: RainGrade;
    intensity: number;
    wetness: number;
    label: string;
  } {
    const label =
      this.intensity < 0.08
        ? ''
        : this.intensity < 0.45
          ? 'Drizzle'
          : this.intensity < 0.78
            ? 'Rain'
            : 'Storm';
    return {
      phase: this.phase,
      intensity: this.intensity,
      wetness: this.wetness,
      label,
    };
  }

  step(
    dt: number,
    camX: number,
    camY: number,
    camZ: number,
    terrain: TerrainSurface,
    activeX: number,
    activeZ: number,
    wind?: WindState,
  ): void {
    if (this.overrideMode === 'auto') {
      this.phaseTimer -= dt;
      if (this.phaseTimer <= 0) {
        if (this.phase === 'clear') {
          const r = Math.random();
          this.phase = r < 0.36 ? 'drizzle' : r < 0.76 ? 'normal' : 'heavy';
          this.phaseTimer = 75 + Math.random() * 105; // Lasts 1.25 - 3.0 minutes
        } else {
          this.phase = 'clear';
          this.phaseTimer = 95 + Math.random() * 130;
        }
      }
    }

    const target = gradeToTargetIntensity(this.phase);
    const fadeRate = this.overrideMode === 'auto' ? 0.085 : 0.75;
    if (this.intensity < target) {
      this.intensity = Math.min(target, this.intensity + fadeRate * dt);
    } else if (this.intensity > target) {
      this.intensity = Math.max(target, this.intensity - fadeRate * dt);
    }

    if (this.intensity > 0.05) {
      this.wetness = Math.min(1, this.wetness + this.intensity * 0.14 * dt);
    } else {
      this.wetness = Math.max(0, this.wetness - 0.035 * dt);
    }

    // Wet shiny ground reflection response on terrain material
    const wetGloss = 0.06 + this.wetness * 0.56;
    if (Math.abs(this.terrainMat.gloss - wetGloss) > 0.02) {
      this.terrainMat.gloss = wetGloss;
      const spec = this.wetness * 0.24;
      this.terrainMat.specular.set(spec, spec, spec);
      this.terrainMat.update();
    }

    // Update ground puddles around Quarry Base / road
    this.syncPuddles(terrain, this.wetness);

    const wVx = wind ? wind.windVx : 2.1;
    const wVz = wind ? wind.windVz : 1.2;
    const wStrength = wind ? wind.strength : 0.28 + this.intensity * 0.9;
    this.syncWindLeaves(dt, activeX, activeZ, terrain, wVx, wVz, wStrength);

    if (this.intensity < 0.02) {
      this.dropMi.instancingCount = 0;
      this.ringMi.instancingCount = 0;
      if (this.dropMi.node) this.dropMi.node.enabled = false;
      if (this.ringMi.node) this.ringMi.node.enabled = false;
      return;
    }

    const maxDrops = this.lowQuality ? 55 : MAX_RAIN_DROPS;
    const dropBudget = Math.max(8, Math.round(maxDrops * this.intensity));
    let activeDrops = 0;
    const floorCamY = Math.max(camY, terrain.sampleHeight(camX, camZ) + 2);
    const slantPitchDeg = clamp((wVz / 21) * 48, -36, 36);
    const slantRollDeg = clamp((-wVx / 21) * 48, -36, 36);

    for (let i = 0; i < dropBudget; i++) {
      const d = this.drops[i];
      d.y -= (d.speed + wStrength * 3.5) * dt;
      d.ox += wVx * 0.65 * dt;
      d.oz += wVz * 0.65 * dt;
      if (d.y < -3 || Math.abs(d.ox) > 22 || Math.abs(d.oz) > 22) {
        d.ox = (Math.random() - 0.5) * 38 - wVx * 0.28;
        d.oz = (Math.random() - 0.5) * 38 - wVz * 0.28;
        d.y = 14 + Math.random() * 8;
      }

      const wx = camX + d.ox;
      const wz = camZ + d.oz;
      if (isInsideWorkstationRoof(wx, wz)) continue;

      const wy = floorCamY + d.y;
      const groundH = terrain.sampleHeight(wx, wz);
      if (wy < groundH + 0.35) {
        d.y = 15 + Math.random() * 6;
        continue;
      }

      this.scratchPos.set(wx, wy, wz);
      this.scratchRot.setFromEulerAngles(slantPitchDeg, 0, slantRollDeg);
      this.scratchScl.set(1, 0.75 + this.intensity * 0.55, 1);
      this.scratchMat.setTRS(this.scratchPos, this.scratchRot, this.scratchScl);
      this.dropMatrices.set(this.scratchMat.data, activeDrops * 16);
      activeDrops++;
    }

    this.dropMi.instancingCount = activeDrops;
    if (this.dropMi.node) this.dropMi.node.enabled = activeDrops > 0;
    if (activeDrops > 0) {
      this.dropMat.opacity = 0.28 + this.intensity * 0.36;
      const locked = this.dropVb.lock() as ArrayBuffer;
      new Float32Array(locked).set(this.dropMatrices.subarray(0, activeDrops * 16));
      this.dropVb.unlock();
      const dropEnt = this.dropMi.node as Entity | null;
      if (dropEnt?.render) {
        const box = dropEnt.render.customAabb ?? new BoundingBox();
        syncEntityBoundsFromMatrices(dropEnt, this.dropMatrices, activeDrops, box, 4, 6);
      }
    }

    // Splash rings around active player/vehicle
    const maxRings = this.lowQuality ? 20 : MAX_SPLASH_RINGS;
    const ringBudget = Math.max(4, Math.round(maxRings * this.intensity));
    let activeRings = 0;

    for (let i = 0; i < ringBudget; i++) {
      const r = this.rings[i];
      r.age += dt;
      if (r.age >= r.life) {
        const rx = activeX + (Math.random() - 0.5) * 32;
        const rz = activeZ + (Math.random() - 0.5) * 32;
        if (!isInsideWorkstationRoof(rx, rz)) {
          r.x = rx;
          r.z = rz;
          const ws = terrain.sampleWaterState?.(rx, rz);
          const gy = terrain.sampleHeight(rx, rz);
          r.y = ws && ws.depth > 0.02 ? ws.surfaceY + 0.04 : gy + 0.04;
          r.age = Math.random() * 0.1;
          r.life = 0.3 + Math.random() * 0.25;
        }
      }
      if (r.age >= r.life || isInsideWorkstationRoof(r.x, r.z)) continue;

      const t = r.age / r.life;
      const s = 0.25 + t * 0.85;
      this.scratchPos.set(r.x, r.y, r.z);
      this.scratchRot.set(0, 0, 0, 1);
      this.scratchScl.set(s, 1 - t * 0.6, s);
      this.scratchMat.setTRS(this.scratchPos, this.scratchRot, this.scratchScl);
      this.ringMatrices.set(this.scratchMat.data, activeRings * 16);
      activeRings++;
    }

    this.ringMi.instancingCount = activeRings;
    if (this.ringMi.node) this.ringMi.node.enabled = activeRings > 0;
    if (activeRings > 0) {
      const locked = this.ringVb.lock() as ArrayBuffer;
      new Float32Array(locked).set(this.ringMatrices.subarray(0, activeRings * 16));
      this.ringVb.unlock();
      const ringEnt = this.ringMi.node as Entity | null;
      if (ringEnt?.render) {
        const box = ringEnt.render.customAabb ?? new BoundingBox();
        syncEntityBoundsFromMatrices(ringEnt, this.ringMatrices, activeRings, box, 3, 2);
      }
    }
  }

  private syncPuddles(terrain: TerrainSurface, wetness: number): void {
    if (wetness < 0.06) {
      this.puddleMi.instancingCount = 0;
      return;
    }
    const grow = smoothstep(0.06, 0.72, wetness);
    let count = 0;
    for (let i = 0; i < this.puddleSpots.length; i++) {
      const [px, pz, rad] = this.puddleSpots[i];
      const py = terrain.sampleHeight(px, pz) + 0.045;
      this.scratchPos.set(px, py, pz);
      this.scratchRot.set(0, 0, 0, 1);
      this.scratchScl.set(rad * grow, 1, rad * grow * 0.78);
      this.scratchMat.setTRS(this.scratchPos, this.scratchRot, this.scratchScl);
      this.puddleMatrices.set(this.scratchMat.data, count * 16);
      count++;
    }
    this.puddleMi.instancingCount = count;
    this.puddleMat.opacity = 0.42 * grow;
    const locked = this.puddleVb.lock() as ArrayBuffer;
    new Float32Array(locked).set(this.puddleMatrices.subarray(0, count * 16));
    this.puddleVb.unlock();
  }

  private syncWindLeaves(
    dt: number,
    activeX: number,
    activeZ: number,
    terrain: TerrainSurface,
    wVx: number,
    wVz: number,
    wStrength: number,
  ): void {
    const cap = this.lowQuality ? 14 : MAX_WIND_LEAVES;
    const count = clamp(Math.round(4 + wStrength * (this.lowQuality ? 6 : 16)), 4, cap);
    const radius = 26;
    const wMag = Math.max(0.5, Math.hypot(wVx, wVz));
    for (let i = 0; i < count; i++) {
      const l = this.leaves[i];
      l.phase += dt * (2.6 + wStrength * 3.2);
      l.spin += dt * (110 + wStrength * 220);
      l.x += wVx * l.speedMul * dt;
      l.z += wVz * l.speedMul * dt;
      l.y += (Math.sin(l.phase) * 1.15 - 0.45) * dt;

      const dx = l.x - activeX;
      const dz = l.z - activeZ;
      if (dx * dx + dz * dz > radius * radius || l.y < terrain.sampleHeight(l.x, l.z) + 0.25) {
        l.x = activeX - (wVx / wMag) * (12 + Math.random() * 12) + (Math.random() - 0.5) * 28;
        l.z = activeZ - (wVz / wMag) * (12 + Math.random() * 12) + (Math.random() - 0.5) * 28;
        l.y = terrain.sampleHeight(l.x, l.z) + 2.2 + Math.random() * 7.5;
      }

      this.scratchPos.set(l.x, l.y, l.z);
      this.scratchRot.setFromEulerAngles(
        Math.sin(l.phase) * 35,
        l.spin,
        Math.cos(l.phase * 1.3) * 42,
      );
      this.scratchScl.set(l.scale, l.scale, l.scale * 1.55);
      this.scratchMat.setTRS(this.scratchPos, this.scratchRot, this.scratchScl);
      this.leafMatrices.set(this.scratchMat.data, i * 16);
    }
    this.leafMi.instancingCount = count;
    const locked = this.leafVb.lock() as ArrayBuffer;
    new Float32Array(locked).set(this.leafMatrices.subarray(0, count * 16));
    this.leafVb.unlock();
    const leafEnt = this.leafMi.node as Entity | null;
    if (leafEnt?.render) {
      const box = leafEnt.render.customAabb ?? new BoundingBox();
      syncEntityBoundsFromMatrices(leafEnt, this.leafMatrices, count, box, 4, 4);
    }
  }

  destroy(): void {
    this.dropVb.destroy();
    this.ringVb.destroy();
    this.puddleVb.destroy();
    this.leafVb.destroy();
    this.root.destroy();
  }
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}
