import {
  BUFFER_DYNAMIC,
  BoundingBox,
  BoxGeometry,
  ConeGeometry,
  CylinderGeometry,
  Entity,
  GraphicsDevice,
  Mat4,
  Mesh,
  MeshInstance,
  Quat,
  RoundedBoxGeometry,
  SphereGeometry,
  Vec3,
  VertexBuffer,
  VertexFormat,
} from 'playcanvas';
import { ToonMaterialFactory } from '../core/toonMaterial';
import { mergeGeometries, trsMatrix, type GeometryPart } from '../core/geometryBuilder';
import type { ParticlePool } from '../core/particlePool';
import type { ProceduralAudio } from '../core/audio';
import type { TerrainSurface } from '../world/terrainTypes';

export type AnimalSpecies = 'rabbit' | 'squirrel' | 'hedgehog' | 'frog' | 'duck' | 'tortoise';

export const ALL_ANIMAL_SPECIES: readonly AnimalSpecies[] = [
  'rabbit',
  'squirrel',
  'hedgehog',
  'frog',
  'duck',
  'tortoise',
] as const;

export interface SpeciesSpec {
  readonly id: AnimalSpecies;
  readonly wanderSpeed: number;
  readonly fleeSpeed: number;
  readonly waterHabitat: boolean;
  readonly hitRadius: number;
}

export const SPECIES_SPECS: Record<AnimalSpecies, SpeciesSpec> = {
  rabbit: { id: 'rabbit', wanderSpeed: 2.2, fleeSpeed: 9.4, waterHabitat: false, hitRadius: 0.36 },
  squirrel: { id: 'squirrel', wanderSpeed: 2.6, fleeSpeed: 10.2, waterHabitat: false, hitRadius: 0.32 },
  hedgehog: { id: 'hedgehog', wanderSpeed: 1.1, fleeSpeed: 3.6, waterHabitat: false, hitRadius: 0.3 },
  frog: { id: 'frog', wanderSpeed: 1.6, fleeSpeed: 6.2, waterHabitat: true, hitRadius: 0.28 },
  duck: { id: 'duck', wanderSpeed: 1.7, fleeSpeed: 5.8, waterHabitat: true, hitRadius: 0.38 },
  tortoise: { id: 'tortoise', wanderSpeed: 0.65, fleeSpeed: 1.85, waterHabitat: false, hitRadius: 0.42 },
};

const ANIMALS_PER_SPECIES = 4; // Cap = 24 pooled animals total across the 6 small species
const HIT_LETHAL_SPEED_MS = 4.6;
const DEATH_FALL_SEC = 0.85;
const DEATH_FADE_SEC = 1.15;

export type AnimalBehaviorState = 'wander' | 'graze' | 'flee' | 'dying' | 'respawnWait';

export interface AnimalInstanceState {
  species: AnimalSpecies;
  state: AnimalBehaviorState;
  x: number;
  y: number;
  z: number;
  yawDeg: number;
  targetX: number;
  targetZ: number;
  stateTimer: number;
  gaitPhase: number;
  deathTimer: number;
  rollDeg: number;
  pitchDeg: number;
  scale: number;
  knockVx: number;
  knockVz: number;
}

export interface AnimalThreatEntity {
  x: number;
  y: number;
  z: number;
  speedMs: number;
  vx: number;
  vz: number;
  radius: number;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function wrapAngleDeg(a: number): number {
  return ((((a % 360) + 540) % 360) - 180);
}

function moveTowardAngleDeg(cur: number, target: number, maxDelta: number): number {
  const diff = wrapAngleDeg(target - cur);
  if (Math.abs(diff) <= maxDelta) return cur + diff;
  return cur + Math.sign(diff) * maxDelta;
}

function buildSpeciesMesh(device: GraphicsDevice, species: AnimalSpecies): Mesh {
  const parts: GeometryPart[] = [];
  if (species === 'rabbit') {
    parts.push(
      { geometry: new SphereGeometry({ radius: 0.17, latitudeBands: 6, longitudeBands: 8 }), transform: trsMatrix(0, 0.16, -0.02, 0, 0, 0, 0.9, 0.92, 1.32), colorHex: '#EFEAE0' },
      { geometry: new SphereGeometry({ radius: 0.12, latitudeBands: 6, longitudeBands: 8 }), transform: trsMatrix(0, 0.28, 0.17), colorHex: '#F4EFE5' },
      { geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.03, 0.14, 0.025), radius: 0.01 }), transform: trsMatrix(-0.055, 0.44, 0.14, -12, 0, 10), colorHex: '#EFEAE0' },
      { geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.03, 0.14, 0.025), radius: 0.01 }), transform: trsMatrix(0.055, 0.44, 0.14, -12, 0, -10), colorHex: '#EFEAE0' },
      { geometry: new SphereGeometry({ radius: 0.06, latitudeBands: 5, longitudeBands: 6 }), transform: trsMatrix(0, 0.18, -0.24), colorHex: '#FFFFFF' },
      { geometry: new SphereGeometry({ radius: 0.025, latitudeBands: 4, longitudeBands: 5 }), transform: trsMatrix(0, 0.27, 0.28), colorHex: '#F2989D' },
    );
  } else if (species === 'squirrel') {
    parts.push(
      { geometry: new SphereGeometry({ radius: 0.13, latitudeBands: 6, longitudeBands: 8 }), transform: trsMatrix(0, 0.14, 0.02, 0, 0, 0, 0.85, 0.95, 1.35), colorHex: '#C86D2D' },
      { geometry: new SphereGeometry({ radius: 0.1, latitudeBands: 5, longitudeBands: 7 }), transform: trsMatrix(0, 0.24, 0.18), colorHex: '#D17634' },
      { geometry: new SphereGeometry({ radius: 0.09, latitudeBands: 5, longitudeBands: 7 }), transform: trsMatrix(0, 0.11, 0.05, 0, 0, 0, 0.72, 0.65, 1.0), colorHex: '#F5E6D3' },
      // Fluffy curled bushy tail
      { geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.07, 0.18, 0.09), radius: 0.05 }), transform: trsMatrix(0, 0.28, -0.18, -28, 0, 0), colorHex: '#B65E24' },
      { geometry: new SphereGeometry({ radius: 0.095, latitudeBands: 5, longitudeBands: 7 }), transform: trsMatrix(0, 0.42, -0.12), colorHex: '#CC6F2E' },
    );
  } else if (species === 'hedgehog') {
    parts.push(
      { geometry: new SphereGeometry({ radius: 0.16, latitudeBands: 6, longitudeBands: 8 }), transform: trsMatrix(0, 0.12, -0.02, 0, 0, 0, 1.05, 0.82, 1.25), colorHex: '#43362F' },
      { geometry: new ConeGeometry({ baseRadius: 0.11, height: 0.18, capSegments: 6 }), transform: trsMatrix(0, 0.1, 0.2, 82, 0, 0), colorHex: '#B59B84' },
      { geometry: new ConeGeometry({ baseRadius: 0.06, height: 0.1, capSegments: 5 }), transform: trsMatrix(0, 0.24, -0.03, -24, 0, 0), colorHex: '#2F2620' },
      { geometry: new ConeGeometry({ baseRadius: 0.05, height: 0.09, capSegments: 5 }), transform: trsMatrix(-0.07, 0.2, -0.09, -20, 0, 22), colorHex: '#2F2620' },
      { geometry: new ConeGeometry({ baseRadius: 0.05, height: 0.09, capSegments: 5 }), transform: trsMatrix(0.07, 0.2, -0.09, -20, 0, -22), colorHex: '#2F2620' },
    );
  } else if (species === 'frog') {
    parts.push(
      { geometry: new SphereGeometry({ radius: 0.14, latitudeBands: 5, longitudeBands: 7 }), transform: trsMatrix(0, 0.1, 0, 0, 0, 0, 1.15, 0.72, 1.18), colorHex: '#5CC43C' },
      { geometry: new SphereGeometry({ radius: 0.045, latitudeBands: 4, longitudeBands: 6 }), transform: trsMatrix(-0.07, 0.19, 0.1), colorHex: '#DDF58C' },
      { geometry: new SphereGeometry({ radius: 0.045, latitudeBands: 4, longitudeBands: 6 }), transform: trsMatrix(0.07, 0.19, 0.1), colorHex: '#DDF58C' },
      { geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.045, 0.04, 0.1), radius: 0.02 }), transform: trsMatrix(-0.14, 0.06, -0.07, 0, 24, 0), colorHex: '#4AA82E' },
      { geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.045, 0.04, 0.1), radius: 0.02 }), transform: trsMatrix(0.14, 0.06, -0.07, 0, -24, 0), colorHex: '#4AA82E' },
    );
  } else if (species === 'duck') {
    parts.push(
      { geometry: new SphereGeometry({ radius: 0.17, latitudeBands: 6, longitudeBands: 8 }), transform: trsMatrix(0, 0.14, -0.02, 0, 0, 0, 0.92, 0.84, 1.38), colorHex: '#F4F1EA' },
      { geometry: new SphereGeometry({ radius: 0.1, latitudeBands: 6, longitudeBands: 8 }), transform: trsMatrix(0, 0.31, 0.16), colorHex: '#2E7D54' },
      { geometry: new CylinderGeometry({ radius: 0.05, height: 0.14, capSegments: 6 }), transform: trsMatrix(0, 0.23, 0.14, 14, 0, 0), colorHex: '#F4F1EA' },
      { geometry: new BoxGeometry({ halfExtents: new Vec3(0.055, 0.022, 0.085) }), transform: trsMatrix(0, 0.29, 0.29, 6, 0, 0), colorHex: '#FFA726' },
      { geometry: new BoxGeometry({ halfExtents: new Vec3(0.04, 0.015, 0.07) }), transform: trsMatrix(-0.07, 0.02, 0.02), colorHex: '#FFA726' },
      { geometry: new BoxGeometry({ halfExtents: new Vec3(0.04, 0.015, 0.07) }), transform: trsMatrix(0.07, 0.02, 0.02), colorHex: '#FFA726' },
    );
  } else {
    // Tortoise: domed scute carapace + textured scaly legs + head
    parts.push(
      { geometry: new SphereGeometry({ radius: 0.24, latitudeBands: 6, longitudeBands: 8 }), transform: trsMatrix(0, 0.13, -0.02, 0, 0, 0, 1.05, 0.72, 1.24), colorHex: '#6A7A42' },
      { geometry: new SphereGeometry({ radius: 0.17, latitudeBands: 5, longitudeBands: 7 }), transform: trsMatrix(0, 0.22, -0.02, 0, 0, 0, 0.9, 0.65, 1.05), colorHex: '#4F5D30' },
      { geometry: new CylinderGeometry({ radius: 0.055, height: 0.22, capSegments: 6 }), transform: trsMatrix(0, 0.14, 0.27, 72, 0, 0), colorHex: '#8C9A5E' },
      { geometry: new SphereGeometry({ radius: 0.07, latitudeBands: 5, longitudeBands: 6 }), transform: trsMatrix(0, 0.16, 0.36), colorHex: '#8C9A5E' },
      { geometry: new CylinderGeometry({ radius: 0.045, height: 0.12, capSegments: 6 }), transform: trsMatrix(-0.18, 0.06, 0.14), colorHex: '#8C9A5E' },
      { geometry: new CylinderGeometry({ radius: 0.045, height: 0.12, capSegments: 6 }), transform: trsMatrix(0.18, 0.06, 0.14), colorHex: '#8C9A5E' },
      { geometry: new CylinderGeometry({ radius: 0.045, height: 0.12, capSegments: 6 }), transform: trsMatrix(-0.18, 0.06, -0.16), colorHex: '#8C9A5E' },
      { geometry: new CylinderGeometry({ radius: 0.045, height: 0.12, capSegments: 6 }), transform: trsMatrix(0.18, 0.06, -0.16), colorHex: '#8C9A5E' },
    );
  }
  return mergeGeometries(device, parts, true);
}

interface PoolBatch {
  vb: VertexBuffer;
  mi: MeshInstance;
  matrices: Float32Array;
}

/**
 * Pooled, habitat-aware ambient wildlife manager for 6 small forest/river species:
 * rabbit, squirrel, hedgehog, frog, duck, tortoise (6 instanced batches, 0 shadows).
 */
export class AnimalManager {
  readonly root: Entity | null;
  private readonly animals: AnimalInstanceState[] = [];
  private readonly batches = new Map<AnimalSpecies, PoolBatch>();
  private bloodEnabled = true;

  private readonly scratchMat = new Mat4();
  private readonly scratchPos = new Vec3();
  private readonly scratchQuat = new Quat();
  private readonly scratchScl = new Vec3();

  constructor(
    device: GraphicsDevice | null,
    materials: ToonMaterialFactory | null,
    terrain: TerrainSurface,
  ) {
    this.root = device ? new Entity('SmallAnimalsRoot') : null;

    if (device && materials && this.root) {
      const mat = materials.getToonMaterial({
        color: '#FFFFFF',
        flatShading: true,
        vertexColors: true,
        keyTag: 'animals-vertex-color',
      });
      const vbFormat = VertexFormat.getDefaultInstancingFormat(device);

      for (const sp of ALL_ANIMAL_SPECIES) {
        const mesh = buildSpeciesMesh(device, sp);
        const matrices = new Float32Array(ANIMALS_PER_SPECIES * 16);
        const vb = new VertexBuffer(device, vbFormat, ANIMALS_PER_SPECIES, {
          data: matrices.buffer as ArrayBuffer,
          usage: BUFFER_DYNAMIC,
        });
        const mi = new MeshInstance(mesh, mat);
        mi.setInstancing(vb, true);
        mi.instancingCount = 0;

        const ent = new Entity(`AnimalPool_${sp}`);
        ent.addComponent('render', {
          meshInstances: [mi],
          castShadows: false,
          receiveShadows: true,
        });
        if (ent.render) {
          ent.render.customAabb = new BoundingBox(new Vec3(0, 8, 0), new Vec3(120, 40, 120));
        }
        this.root.addChild(ent);
        this.batches.set(sp, { vb, mi, matrices });
      }
    }

    for (const sp of ALL_ANIMAL_SPECIES) {
      for (let i = 0; i < ANIMALS_PER_SPECIES; i++) {
        const spot = this.findHabitatSpawn(sp, 0, 0, 0, 1, terrain, false);
        this.animals.push({
          species: sp,
          state: 'wander',
          x: spot.x,
          y: spot.y,
          z: spot.z,
          yawDeg: Math.random() * 360,
          targetX: spot.x,
          targetZ: spot.z,
          stateTimer: 1 + Math.random() * 3,
          gaitPhase: Math.random() * 10,
          deathTimer: 0,
          rollDeg: 0,
          pitchDeg: 0,
          scale: 1,
          knockVx: 0,
          knockVz: 0,
        });
      }
    }
    this.flushInstances();
  }

  setBloodEffects(enabled: boolean): void {
    this.bloodEnabled = enabled;
  }

  isBloodEffectsEnabled(): boolean {
    return this.bloodEnabled;
  }

  getAnimals(): readonly AnimalInstanceState[] {
    return this.animals;
  }

  getMaxPoolSize(): number {
    return ALL_ANIMAL_SPECIES.length * ANIMALS_PER_SPECIES;
  }

  private findHabitatSpawn(
    species: AnimalSpecies,
    anchorX: number,
    anchorZ: number,
    camFwdX: number,
    camFwdZ: number,
    terrain: TerrainSurface,
    requireOutOfView: boolean,
  ): { x: number; y: number; z: number } {
    const spec = SPECIES_SPECS[species];
    const b = terrain.halfSize - 25;

    for (let attempt = 0; attempt < 26; attempt++) {
      let wx: number;
      let wz: number;
      if (spec.waterHabitat && attempt < 18) {
        // Place frogs & ducks along river corridor near player streaming bubble (or bridge/ford)
        const baseAz = requireOutOfView
          ? Math.atan2(-camFwdZ, -camFwdX) + (Math.random() - 0.5) * 1.8
          : Math.random() * Math.PI * 2;
        const dist = (requireOutOfView ? 62 : 28) + Math.random() * 52;
        wx = clamp(anchorX + Math.cos(baseAz) * dist, -b, b);
        wz = clamp(anchorZ + Math.sin(baseAz) * dist, -b, b);
        // Bias toward river corridor east of base when near base
        if (Math.hypot(anchorX, anchorZ) < 60) {
          const zSpan = (Math.random() - 0.5) * 140;
          wx = 74 + (Math.random() - 0.5) * 28;
          wz = zSpan;
          if (Math.abs(wz) < 10) wz = wz >= 0 ? 18 : -18;
        }
      } else {
        const ang = requireOutOfView
          ? Math.atan2(-camFwdZ, -camFwdX) + (Math.random() - 0.5) * 1.9
          : Math.random() * Math.PI * 2;
        const dist = (requireOutOfView ? 68 : 26) + Math.random() * 50;
        wx = clamp(anchorX + Math.cos(ang) * dist, -b, b);
        wz = clamp(anchorZ + Math.sin(ang) * dist, -b, b);
      }

      // Avoid center quarry bays
      if (Math.hypot(wx, wz) < 22) continue;

      if (requireOutOfView) {
        const dx = wx - anchorX;
        const dz = wz - anchorZ;
        const d = Math.hypot(dx, dz) || 1;
        if (d < 56 || (dx / d) * camFwdX + (dz / d) * camFwdZ > 0.25) continue;
      }

      const ws = terrain.sampleWaterState?.(wx, wz);
      const gy = terrain.sampleHeight(wx, wz);
      const depth = ws?.depth ?? 0;

      if (spec.waterHabitat) {
        if (ws && ws.distToRiver < 28 && (species === 'duck' || depth < 0.7)) {
          const y = species === 'duck' && depth > 0.05 ? ws.surfaceY - 0.06 : gy;
          return { x: wx, y, z: wz };
        }
      } else if (depth <= 0.05) {
        return { x: wx, y: gy, z: wz };
      }
    }

    // Fallback safe point behind anchor
    const fx = clamp(anchorX - camFwdX * (requireOutOfView ? 74 : 40), -b, b);
    const fz = clamp(anchorZ - camFwdZ * (requireOutOfView ? 74 : 40), -b, b);
    const ws = terrain.sampleWaterState?.(fx, fz);
    const gy = terrain.sampleHeight(fx, fz);
    return {
      x: fx,
      y: spec.waterHabitat && ws && ws.depth > 0.05 ? ws.surfaceY - 0.06 : gy,
      z: fz,
    };
  }

  private pickWanderTarget(a: AnimalInstanceState, terrain: TerrainSurface): void {
    const spec = SPECIES_SPECS[a.species];
    const b = terrain.halfSize - 16;
    const ang = (a.yawDeg * Math.PI) / 180 + (Math.random() - 0.5) * 2.2;
    const dist = 6 + Math.random() * 14;
    let tx = clamp(a.x + Math.sin(ang) * dist, -b, b);
    let tz = clamp(a.z + Math.cos(ang) * dist, -b, b);

    if (!spec.waterHabitat) {
      const ws = terrain.sampleWaterState?.(tx, tz);
      if (ws && ws.depth > 0.15) {
        tx = a.x - Math.sin(ang) * 6;
        tz = a.z - Math.cos(ang) * 6;
      }
    }
    a.targetX = clamp(tx, -b, b);
    a.targetZ = clamp(tz, -b, b);
  }

  /** Directly triggers vehicle impact (also exposed cleanly for deterministic tests). */
  triggerVehicleHit(
    a: AnimalInstanceState,
    impactVx: number,
    impactVz: number,
    particles?: ParticlePool,
    audio?: ProceduralAudio,
  ): void {
    if (a.state === 'dying' || a.state === 'respawnWait') return;
    a.state = 'dying';
    a.deathTimer = 0;
    const spd = Math.hypot(impactVx, impactVz) || 1;
    a.knockVx = (impactVx / spd) * Math.min(4.5, spd * 0.4);
    a.knockVz = (impactVz / spd) * Math.min(4.5, spd * 0.4);

    if (this.bloodEnabled) {
      particles?.emitBloodSplash(a.x, a.y + 0.22, a.z, impactVx, impactVz);
    }
    audio?.playImpact(0.28, a.x, a.y + 0.2, a.z);
  }

  step(
    dt: number,
    terrain: TerrainSurface,
    threats: readonly AnimalThreatEntity[],
    camPosX: number,
    camPosZ: number,
    camFwdX: number,
    camFwdZ: number,
    particles?: ParticlePool,
    audio?: ProceduralAudio,
  ): void {
    const playerThreat = threats[0];
    const anchorX = playerThreat?.x ?? camPosX;
    const anchorZ = playerThreat?.z ?? camPosZ;

    for (let i = 0; i < this.animals.length; i++) {
      const a = this.animals[i];
      const spec = SPECIES_SPECS[a.species];

      if (a.state === 'respawnWait') {
        a.stateTimer -= dt;
        if (a.stateTimer <= 0) {
          const spot = this.findHabitatSpawn(a.species, anchorX, anchorZ, camFwdX, camFwdZ, terrain, true);
          a.x = spot.x;
          a.y = spot.y;
          a.z = spot.z;
          a.state = 'wander';
          a.stateTimer = 2 + Math.random() * 4;
          a.rollDeg = 0;
          a.pitchDeg = 0;
          a.scale = 1;
          this.pickWanderTarget(a, terrain);
        }
        continue;
      }

      if (a.state === 'dying') {
        a.deathTimer += dt;
        if (a.deathTimer < DEATH_FALL_SEC) {
          const ft = a.deathTimer / DEATH_FALL_SEC;
          a.rollDeg = clamp(ft * 92, 0, 92);
          a.pitchDeg = -18 * Math.sin(ft * Math.PI);
          a.x += a.knockVx * dt * (1 - ft);
          a.z += a.knockVz * dt * (1 - ft);
          a.scale = 1;
        } else {
          const fadeT = (a.deathTimer - DEATH_FALL_SEC) / DEATH_FADE_SEC;
          a.rollDeg = 92;
          a.scale = clamp(1 - fadeT, 0.02, 1);
          if (fadeT >= 1) {
            a.state = 'respawnWait';
            a.stateTimer = 8 + Math.random() * 7;
            a.scale = 0;
          }
        }
        continue;
      }

      // Check proximity to moving vehicles (lethal hit vs flee scare) and on-foot player
      let nearestThreat: AnimalThreatEntity | null = null;
      let nearestDist = Infinity;
      let hitThisStep = false;

      for (let t = 0; t < threats.length; t++) {
        const th = threats[t];
        const dx = a.x - th.x;
        const dz = a.z - th.z;
        const dist = Math.hypot(dx, dz);
        if (
          th.speedMs >= HIT_LETHAL_SPEED_MS &&
          dist <= th.radius + spec.hitRadius + 0.35 &&
          Math.abs(a.y - th.y) < 1.85
        ) {
          this.triggerVehicleHit(a, th.vx, th.vz, particles, audio);
          hitThisStep = true;
          break;
        }
        const scareRad = th.speedMs > 1.5 ? 16.5 : 8.5;
        if (dist < scareRad && dist < nearestDist) {
          nearestDist = dist;
          nearestThreat = th;
        }
      }
      if (hitThisStep) continue;

      // Keep animals populated inside active player range by gently recycling very far (>145m) idle ones
      if (Math.hypot(a.x - anchorX, a.z - anchorZ) > 145) {
        const spot = this.findHabitatSpawn(a.species, anchorX, anchorZ, camFwdX, camFwdZ, terrain, true);
        a.x = spot.x;
        a.y = spot.y;
        a.z = spot.z;
        this.pickWanderTarget(a, terrain);
      }

      if (nearestThreat) {
        a.state = 'flee';
        a.stateTimer = 2.4 + Math.random() * 1.4;
        const awayX = a.x - nearestThreat.x;
        const awayZ = a.z - nearestThreat.z;
        const awayL = Math.hypot(awayX, awayZ) || 1;
        let tx = a.x + (awayX / awayL) * 24;
        let tz = a.z + (awayZ / awayL) * 24;
        if (spec.waterHabitat) {
          // Frogs & ducks flee toward water channel safety if closer
          const ws = terrain.sampleWaterState?.(a.x, a.z);
          if (ws && ws.distToRiver > 4) {
            tx = a.x + (awayX / awayL) * 14;
            tz = a.z + (awayZ / awayL) * 14;
          }
        }
        const b = terrain.halfSize - 12;
        a.targetX = clamp(tx, -b, b);
        a.targetZ = clamp(tz, -b, b);
      }

      a.stateTimer -= dt;
      if (a.state === 'graze') {
        a.gaitPhase += dt * 3.5;
        a.pitchDeg = Math.sin(a.gaitPhase * 1.4) * (a.species === 'tortoise' ? 9 : 16);
        a.rollDeg *= Math.exp(-8 * dt);
        if (a.stateTimer <= 0) {
          a.state = 'wander';
          a.stateTimer = 2.5 + Math.random() * 4.0;
          this.pickWanderTarget(a, terrain);
        }
      } else {
        const dx = a.targetX - a.x;
        const dz = a.targetZ - a.z;
        const distToTarget = Math.hypot(dx, dz);
        if (distToTarget < 1.1 || a.stateTimer <= 0) {
          if (a.state === 'flee' || Math.random() < 0.55) {
            a.state = 'graze';
            a.stateTimer = 1.8 + Math.random() * 3.0;
          } else {
            this.pickWanderTarget(a, terrain);
            a.stateTimer = 3 + Math.random() * 3.5;
          }
        } else {
          const desiredYaw = (Math.atan2(dx, dz) * 180) / Math.PI;
          const turnRate = a.state === 'flee' ? 420 : 210;
          a.yawDeg = moveTowardAngleDeg(a.yawDeg, desiredYaw, turnRate * dt);
          const yr = (a.yawDeg * Math.PI) / 180;
          const spd = a.state === 'flee' ? spec.fleeSpeed : spec.wanderSpeed;
          const stepX = a.x + Math.sin(yr) * spd * dt;
          const stepZ = a.z + Math.cos(yr) * spd * dt;

          const wsNext = terrain.sampleWaterState?.(stepX, stepZ);
          const nextDepth = wsNext?.depth ?? 0;
          if (!spec.waterHabitat && nextDepth > 0.25) {
            a.yawDeg = wrapAngleDeg(a.yawDeg + 145);
            this.pickWanderTarget(a, terrain);
          } else {
            a.x = stepX;
            a.z = stepZ;
          }

          a.gaitPhase += dt * (a.state === 'flee' ? 14 : 8.5);
        }
      }

      // Apply species locomotion bounce, waddle & surface floating
      const ws = terrain.sampleWaterState?.(a.x, a.z);
      const gy = terrain.sampleHeight(a.x, a.z);
      const depth = ws?.depth ?? 0;

      if (a.species === 'duck' && ws && depth > 0.06) {
        // Duck floats & drifts mildly with current
        a.x += ws.flowX * ws.flowSpeed * 0.25 * dt;
        a.z += ws.flowZ * ws.flowSpeed * 0.25 * dt;
        a.y = ws.surfaceY - 0.05 + Math.sin(a.gaitPhase * 0.6) * 0.015;
        a.rollDeg = Math.sin(a.gaitPhase) * (a.state === 'graze' ? 2 : 7);
        a.pitchDeg = a.state === 'graze' ? Math.sin(a.gaitPhase * 0.9) * 18 : 0;
      } else {
        let hopLift = 0;
        if (a.state === 'wander' || a.state === 'flee') {
          if (a.species === 'rabbit' || a.species === 'frog') {
            const hopWave = Math.max(0, Math.sin(a.gaitPhase));
            hopLift = hopWave * (a.species === 'rabbit' ? 0.32 : 0.28);
            a.pitchDeg = Math.cos(a.gaitPhase) * 20;
          } else if (a.species === 'squirrel') {
            hopLift = Math.abs(Math.sin(a.gaitPhase * 1.4)) * 0.16;
            a.pitchDeg = Math.sin(a.gaitPhase * 1.4) * 14;
          } else if (a.species === 'duck') {
            a.rollDeg = Math.sin(a.gaitPhase * 1.1) * 11;
            a.pitchDeg = 0;
          } else if (a.species === 'hedgehog' || a.species === 'tortoise') {
            a.rollDeg = Math.sin(a.gaitPhase * 0.7) * (a.species === 'tortoise' ? 4 : 6);
            a.pitchDeg = 0;
          }
        }
        a.y = gy + hopLift;
      }
    }

    this.flushInstances();
  }

  private flushInstances(): void {
    if (this.batches.size === 0) return;

    for (const sp of ALL_ANIMAL_SPECIES) {
      const batch = this.batches.get(sp);
      if (!batch) continue;
      let count = 0;
      for (let i = 0; i < this.animals.length; i++) {
        const a = this.animals[i];
        if (a.species !== sp || a.state === 'respawnWait' || a.scale <= 0.01) continue;
        this.scratchPos.set(a.x, a.y, a.z);
        this.scratchQuat.setFromEulerAngles(a.pitchDeg, a.yawDeg, a.rollDeg);
        this.scratchScl.set(a.scale, a.scale, a.scale);
        this.scratchMat.setTRS(this.scratchPos, this.scratchQuat, this.scratchScl);
        batch.matrices.set(this.scratchMat.data, count * 16);
        count++;
      }
      batch.mi.instancingCount = count;
      const entNode = batch.mi.node as Entity | null;
      if (entNode) entNode.enabled = count > 0;
      if (count > 0) {
        const locked = batch.vb.lock() as ArrayBuffer;
        new Float32Array(locked).set(batch.matrices.subarray(0, count * 16));
        batch.vb.unlock();
        if (entNode?.render) {
          let minX = Infinity;
          let minY = Infinity;
          let minZ = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          let maxZ = -Infinity;
          for (let j = 0; j < count; j++) {
            const off = j * 16;
            const x = batch.matrices[off + 12];
            const y = batch.matrices[off + 13];
            const z = batch.matrices[off + 14];
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (z < minZ) minZ = z;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
            if (z > maxZ) maxZ = z;
          }
          const box = entNode.render.customAabb ?? new BoundingBox();
          box.center.set((minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5);
          box.halfExtents.set(
            (maxX - minX) * 0.5 + 3,
            (maxY - minY) * 0.5 + 3,
            (maxZ - minZ) * 0.5 + 3,
          );
          entNode.render.customAabb = box;
        }
      }
    }
  }

  destroy(): void {
    for (const b of this.batches.values()) {
      b.vb.destroy();
    }
    this.batches.clear();
    this.root?.destroy();
  }
}
