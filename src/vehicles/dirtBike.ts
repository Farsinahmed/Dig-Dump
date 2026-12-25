import {
  CapsuleGeometry,
  CylinderGeometry,
  Entity,
  GraphicsDevice,
  MeshInstance,
  Quat,
  RoundedBoxGeometry,
  SphereGeometry,
  StandardMaterial,
  Vec3,
} from 'playcanvas';
import { PALETTE, hexColor } from '../core/palette';
import { ToonMaterialFactory } from '../core/toonMaterial';
import { mergeGeometries, trsMatrix, type GeometryPart } from '../core/geometryBuilder';
import type { ParticlePool } from '../core/particlePool';
import type { TerrainField, ProtectedFootprint } from '../world/terrain';
import type { CollisionWorld, DynamicVehicleCollider } from '../world/collisionWorld';
import type { WheelBatcher } from './wheelBatcher';
import {
  BIKE_CONFIGS,
  getBikeConfigById,
  type BikeConfig,
  type BikeVariantId,
} from './bikeConfigs';
import type {
  CameraTargetConfig,
  ControlInput,
  IVehicle,
  VehicleHudState,
  VehicleSaveData,
} from './types';

const WHEEL_RADIUS = 0.42;
const WHEEL_WIDTH = 0.24;
const WHEEL_BASE_HALF = 0.85;
const GRAVITY = -21;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function moveToward(current: number, target: number, maxDelta: number): number {
  const diff = target - current;
  if (Math.abs(diff) <= maxDelta) return target;
  return current + Math.sign(diff) * maxDelta;
}

/**
 * Shared Dirt Bike controller parameterized by `BikeConfig` (`Scrambler`, `Trail`, `Motocross`).
 * Features 2-wheel heightfield sampling, turn lean, wheelie, Space hop, ramp launches,
 * mid-air pitch control, speed-scaled dust trail, and crash upright recovery.
 */
export class DirtBike implements IVehicle {
  readonly id = 'dirtBike' as const;
  readonly label = 'Dirt Bike';

  readonly entity: Entity;
  private readonly bikePivot: Entity;
  private readonly frameMat: StandardMaterial;
  private readonly riderEntity: Entity;

  private readonly wheelSlots: [number, number];
  private wheelSpinDeg = 0;
  private steerVisualDeg = 0;

  private configIndex = 0;
  private config: BikeConfig = BIKE_CONFIGS[0];

  private readonly pos = new Vec3(-18, 0, -13.2);
  private yawDeg = 90;
  private speed = 0;
  private verticalVel = 0;
  private grounded = true;
  private pitchDeg = 0;
  private airPitchOffsetDeg = 0;
  private wheelieDeg = 0;
  private leanDeg = 0;

  private crashedTimer = 0;
  private crashRollDeg = 0;
  private dustTimer = 0;
  private nearStand = false;

  private readonly standPos: Vec3;
  private readonly camTarget = new Vec3();
  private readonly normalScratch = new Vec3();
  private readonly scratchWheelPos = new Vec3();
  private readonly scratchWheelQuat = new Quat();
  private readonly particles: ParticlePool;
  private readonly wheelBatcher: WheelBatcher;

  constructor(
    device: GraphicsDevice,
    materials: ToonMaterialFactory,
    terrain: TerrainField,
    particles: ParticlePool,
    wheelBatcher: WheelBatcher,
    bikeStandPos: Vec3,
  ) {
    this.particles = particles;
    this.wheelBatcher = wheelBatcher;
    this.standPos = bikeStandPos.clone();

    this.entity = new Entity('DirtBikeRoot');
    this.bikePivot = new Entity('DirtBikePivot');
    this.entity.addChild(this.bikePivot);

    // Paintable bike plastics material (instant color swap for Scrambler / Trail / Motocross)
    this.frameMat = new StandardMaterial();
    const baseToon = materials.getToonMaterial({ color: this.config.colorHex });
    this.frameMat.copy(baseToon);
    this.frameMat.diffuse = hexColor(this.config.colorHex);
    this.frameMat.update();

    const frameParts: GeometryPart[] = [
      // Tank & body fairing
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.22, 0.2, 0.56), radius: 0.08 }),
        transform: trsMatrix(0, 0.88, 0.12),
      },
      // Front fender
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.14, 0.06, 0.34), radius: 0.03 }),
        transform: trsMatrix(0, 0.86, 0.82, -16, 0, 0),
      },
      // Rear tail fender
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.15, 0.06, 0.38), radius: 0.03 }),
        transform: trsMatrix(0, 0.96, -0.68, 16, 0, 0),
      },
    ];
    const frameEntity = new Entity('DirtBikeFairing');
    frameEntity.addComponent('render', {
      meshInstances: [new MeshInstance(mergeGeometries(device, frameParts, false), this.frameMat)],
      castShadows: true,
      receiveShadows: true,
    });
    this.bikePivot.addChild(frameEntity);

    // Engine, fork, handlebars, seat, exhaust + stylized rider (merged dark/white)
    const vertexMat = materials.getToonMaterial({ color: '#FFFFFF', vertexColors: true });
    const trimParts: GeometryPart[] = [
      // Engine block
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.19, 0.22, 0.32), radius: 0.06 }),
        transform: trsMatrix(0, 0.58, 0),
        colorHex: PALETTE.tyreRubber,
      },
      // Seat
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.17, 0.09, 0.42), radius: 0.04 }),
        transform: trsMatrix(0, 1.02, -0.18),
        colorHex: PALETTE.tyreRubber,
      },
      // Front forks + handlebars
      {
        geometry: new CylinderGeometry({ radius: 0.05, height: 0.9, capSegments: 8 }),
        transform: trsMatrix(-0.12, 0.82, 0.68, -22, 0, 0),
        colorHex: PALETTE.creamWhite,
      },
      {
        geometry: new CylinderGeometry({ radius: 0.05, height: 0.9, capSegments: 8 }),
        transform: trsMatrix(0.12, 0.82, 0.68, -22, 0, 0),
        colorHex: PALETTE.creamWhite,
      },
      {
        geometry: new CylinderGeometry({ radius: 0.045, height: 0.72, capSegments: 8 }),
        transform: trsMatrix(0, 1.24, 0.52, 0, 0, 90),
        colorHex: PALETTE.tyreRubber,
      },
      // Exhaust pipe
      {
        geometry: new CylinderGeometry({ radius: 0.055, height: 0.72, capSegments: 8 }),
        transform: trsMatrix(0.18, 0.66, -0.58, 76, 0, 0),
        colorHex: PALETTE.creamWhite,
      },
    ];
    const trimEntity = new Entity('DirtBikeHardware');
    trimEntity.addComponent('render', {
      meshInstances: [new MeshInstance(mergeGeometries(device, trimParts, true), vertexMat)],
      castShadows: true,
      receiveShadows: true,
    });
    this.bikePivot.addChild(trimEntity);

    // Rider entity (visible when active or parked ready)
    const riderParts: GeometryPart[] = [
      {
        geometry: new CapsuleGeometry({ radius: 0.22, height: 0.78, sides: 8 }),
        transform: trsMatrix(0, 1.38, -0.12, 18, 0, 0),
        colorHex: PALETTE.creamWhite,
      },
      {
        geometry: new SphereGeometry({ radius: 0.22, latitudeBands: 7, longitudeBands: 10 }),
        transform: trsMatrix(0, 1.85, -0.02),
        colorHex: PALETTE.tyreRubber,
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.16, 0.06, 0.14), radius: 0.02 }),
        transform: trsMatrix(0, 1.88, 0.18, 12, 0, 0),
        colorHex: PALETTE.truckRed,
      },
    ];
    this.riderEntity = new Entity('DirtBikeRider');
    this.riderEntity.addComponent('render', {
      meshInstances: [new MeshInstance(mergeGeometries(device, riderParts, true), vertexMat)],
      castShadows: true,
      receiveShadows: true,
    });
    this.riderEntity.enabled = false;
    this.bikePivot.addChild(this.riderEntity);

    // Register front & rear instanced wheels
    this.wheelSlots = [
      this.wheelBatcher.allocateSlot(WHEEL_RADIUS, WHEEL_WIDTH),
      this.wheelBatcher.allocateSlot(WHEEL_RADIUS, WHEEL_WIDTH),
    ];

    this.pos.y = terrain.sampleHeight(this.pos.x, this.pos.z);
    this.updateVisuals();
  }

  getVariantId(): BikeVariantId {
    return this.config.id;
  }

  getConfig(): BikeConfig {
    return this.config;
  }

  setVariant(id: BikeVariantId): void {
    const idx = BIKE_CONFIGS.findIndex((b) => b.id === id);
    this.configIndex = idx >= 0 ? idx : 0;
    this.config = getBikeConfigById(BIKE_CONFIGS[this.configIndex].id);
    this.frameMat.diffuse = hexColor(this.config.colorHex);
    this.frameMat.update();
  }

  cycleVariant(): BikeConfig {
    this.configIndex = (this.configIndex + 1) % BIKE_CONFIGS.length;
    this.setVariant(BIKE_CONFIGS[this.configIndex].id);
    return this.config;
  }

  isNearBikeStand(): boolean {
    return this.nearStand;
  }

  getCollider(): ProtectedFootprint {
    return {
      kind: 'circle',
      x: this.pos.x,
      z: this.pos.z,
      radius: 1.4,
    };
  }

  getDynamicCollider(): DynamicVehicleCollider {
    return {
      id: this.id,
      footprint: {
        kind: 'circle',
        x: this.pos.x,
        z: this.pos.z,
        radius: 0.95,
      },
    };
  }

  enter(): void {
    this.riderEntity.enabled = true;
  }

  exit(): void {
    this.riderEntity.enabled = false;
    this.speed *= 0.2;
    this.leanDeg = 0;
    this.wheelieDeg = 0;
  }

  resetUpright(terrain: TerrainField): void {
    this.pos.x = clamp(this.pos.x, -53, 53);
    this.pos.z = clamp(this.pos.z, -53, 53);
    this.pos.y = terrain.sampleHeight(this.pos.x, this.pos.z) + 0.15;
    this.speed = 0;
    this.verticalVel = 0;
    this.grounded = true;
    this.airPitchOffsetDeg = 0;
    this.wheelieDeg = 0;
    this.leanDeg = 0;
    this.crashedTimer = 0;
    this.crashRollDeg = 0;
    this.updateVisuals();
  }

  fixedUpdate(
    dt: number,
    input: ControlInput,
    terrain: TerrainField,
    collision: CollisionWorld,
    otherVehicles: readonly DynamicVehicleCollider[],
  ): void {
    this.nearStand =
      Math.hypot(this.pos.x - this.standPos.x, this.pos.z - this.standPos.z) <= 8.5;

    if (input.bikeVariantJustPressed && this.nearStand) {
      this.cycleVariant();
    }

    // Handle brief crash tumble -> upright respawn
    if (this.crashedTimer > 0) {
      this.crashedTimer -= dt;
      this.crashRollDeg = moveToward(this.crashRollDeg, 88, 280 * dt);
      this.speed = moveToward(this.speed, 0, 14 * dt);
      if (this.crashedTimer <= 0) {
        this.resetUpright(terrain);
      }
      return;
    }

    const cfg = this.config;
    const throttle = input.moveZ;
    const steer = input.moveX;
    this.steerVisualDeg += (-steer * 26 - this.steerVisualDeg) * (1 - Math.exp(-14 * dt));

    // Steering & lean
    if (this.grounded) {
      if (Math.abs(throttle) > 0.05) {
        const slopeFactor =
          this.pitchDeg < -8
            ? clamp(1 - (Math.abs(this.pitchDeg) - 8) / 55 * (1 - cfg.slopeSpeedRetention), 0.45, 1.0)
            : 1.0;
        const targetSpeed =
          throttle > 0 ? throttle * cfg.topSpeed * slopeFactor : throttle * 6.5;
        this.speed = moveToward(this.speed, targetSpeed, cfg.accel * dt);
      } else {
        this.speed *= Math.exp(-2.8 * dt);
        if (Math.abs(this.speed) < 0.1) this.speed = 0;
      }

      if (Math.abs(this.speed) > 0.4 && Math.abs(steer) > 0.04) {
        const steerScale = clamp(Math.abs(this.speed) / 6.0, 0.35, 1.0);
        const dirSign = this.speed >= 0 ? 1 : -1;
        this.yawDeg -= steer * cfg.steerRateDeg * steerScale * dirSign * dt;
      }

      // Lean smoothly into turns
      const targetLean =
        -steer * cfg.maxLeanDeg * clamp(Math.abs(this.speed) / (cfg.topSpeed * 0.65), 0, 1);
      this.leanDeg += (targetLean - this.leanDeg) * (1 - Math.exp(-11 * dt));

      // Throttle wheelie on hard launch
      const wheelieTarget =
        throttle > 0.6 && this.speed > 2 && this.speed < cfg.topSpeed * 0.7 ? -cfg.wheelieDeg : 0;
      this.wheelieDeg += (wheelieTarget - this.wheelieDeg) * (1 - Math.exp(-8 * dt));
    } else {
      // Mid-air pitch control (W pitches nose down, S pulls nose up) + gentle yaw steer
      this.airPitchOffsetDeg = clamp(
        this.airPitchOffsetDeg + throttle * cfg.airPitchRateDeg * dt,
        -88,
        88,
      );
      this.yawDeg -= steer * 45 * dt;
      this.leanDeg += (-steer * 14 - this.leanDeg) * (1 - Math.exp(-6 * dt));
      this.wheelieDeg += (0 - this.wheelieDeg) * (1 - Math.exp(-6 * dt));
    }

    const yawRad = (this.yawDeg * Math.PI) / 180;
    const fwdX = Math.sin(yawRad);
    const fwdZ = Math.cos(yawRad);
    const vx = fwdX * this.speed;
    const vz = fwdZ * this.speed;

    // Steep rock slope limit (Trail bike climbs steepest!)
    const nextX = this.pos.x + vx * dt;
    const nextZ = this.pos.z + vz * dt;
    terrain.sampleNormal(nextX, nextZ, this.normalScratch);
    const nextY = terrain.sampleHeight(nextX, nextZ);

    if (
      this.grounded &&
      this.normalScratch.y < cfg.minClimbNormalY &&
      nextY > this.pos.y + 0.12
    ) {
      this.speed *= 0.4;
    }

    // Circle collision resolution + knock-over props
    const res = collision.resolveCircleMotion(
      this.pos.x + vx * dt,
      this.pos.z + vz * dt,
      0.95,
      vx,
      vz,
      otherVehicles,
      this.id,
    );
    this.pos.x = res.x;
    this.pos.z = res.z;
    if (res.collided) {
      this.speed *= 0.35;
    }

    // 2-wheel height sampling (front & rear wheel contacts)
    const frontY = terrain.sampleHeight(
      this.pos.x + fwdX * WHEEL_BASE_HALF,
      this.pos.z + fwdZ * WHEEL_BASE_HALF,
    );
    const rearY = terrain.sampleHeight(
      this.pos.x - fwdX * WHEEL_BASE_HALF,
      this.pos.z - fwdZ * WHEEL_BASE_HALF,
    );
    const wheelGroundY = (frontY + rearY) * 0.5;
    const terrainPitchDeg = (Math.atan2(rearY - frontY, WHEEL_BASE_HALF * 2) * 180) / Math.PI;

    // Space to hop / jump ramp launch
    if (this.grounded) {
      const slopeVy = Math.max(0, -Math.sin((terrainPitchDeg * Math.PI) / 180) * this.speed);
      if (input.jumpJustPressed) {
        this.verticalVel = cfg.hopSpeed + slopeVy * 0.55;
        this.grounded = false;
      } else if (this.pos.y > wheelGroundY + 0.25 && this.speed > 7) {
        // Launched off ramp crest!
        this.verticalVel = Math.max(this.verticalVel, slopeVy * cfg.rampBoost);
        this.grounded = false;
      }
    }

    if (!this.grounded) {
      this.verticalVel += GRAVITY * dt;
      this.pos.y += this.verticalVel * dt;
      if (this.pos.y <= wheelGroundY) {
        this.pos.y = wheelGroundY;
        const badLanding = Math.abs(this.airPitchOffsetDeg) > cfg.crashPitchDeg;
        if (badLanding && this.verticalVel < -5.5) {
          this.crashedTimer = 0.85;
          this.verticalVel = 0;
          this.grounded = true;
          return;
        }
        this.verticalVel = 0;
        this.grounded = true;
        this.airPitchOffsetDeg = 0;
      }
      this.pitchDeg += (terrainPitchDeg + this.airPitchOffsetDeg - this.pitchDeg) * (1 - Math.exp(-8 * dt));
    } else {
      this.pos.y = wheelGroundY;
      this.verticalVel = 0;
      this.pitchDeg += (terrainPitchDeg + this.wheelieDeg - this.pitchDeg) * (1 - Math.exp(-15 * dt));
    }

    this.wheelSpinDeg += ((this.speed * dt) / WHEEL_RADIUS) * (180 / Math.PI);

    // Speed-scaled dust trail behind rear wheel
    const absSpeed = Math.abs(this.speed);
    if (this.grounded && absSpeed > 2.2) {
      this.dustTimer += dt * (absSpeed / 5.0);
      if (this.dustTimer >= 0.11) {
        this.dustTimer = 0;
        const rx = this.pos.x - fwdX * 1.15 + (Math.random() - 0.5) * 0.4;
        const rz = this.pos.z - fwdZ * 1.15 + (Math.random() - 0.5) * 0.4;
        const ry = terrain.sampleHeight(rx, rz) + 0.22;
        this.particles.emitDust(
          rx,
          ry,
          rz,
          -fwdX * 1.6 + (Math.random() - 0.5) * 0.8,
          0.9 + Math.random() * 0.6,
          -fwdZ * 1.6 + (Math.random() - 0.5) * 0.8,
          0.42,
          1.25,
          0.65,
        );
      }
    }
  }

  updateVisuals(): void {
    this.entity.setPosition(this.pos);
    this.bikePivot.setEulerAngles(
      this.pitchDeg,
      this.yawDeg,
      this.leanDeg + this.crashRollDeg,
    );

    const bikeRot = this.bikePivot.getRotation();
    const localOff = new Vec3();
    const spinQ = new Quat();

    // Rear (0) & Front (1) wheels
    for (let i = 0; i < 2; i++) {
      const zOff = i === 0 ? -WHEEL_BASE_HALF : WHEEL_BASE_HALF;
      localOff.set(0, WHEEL_RADIUS, zOff);
      bikeRot.transformVector(localOff, this.scratchWheelPos);
      this.scratchWheelPos.add(this.pos);

      const steer = i === 1 ? this.steerVisualDeg : 0;
      spinQ.setFromEulerAngles(this.wheelSpinDeg, steer, 0);
      this.scratchWheelQuat.mul2(bikeRot, spinQ);
      this.wheelBatcher.updateWheel(this.wheelSlots[i], this.scratchWheelPos, this.scratchWheelQuat);
    }
  }

  getTransform(): { position: Vec3; yaw: number; speedKmh: number } {
    return { position: this.pos, yaw: this.yawDeg, speedKmh: Math.abs(this.speed) * 3.6 };
  }

  getCameraConfig(): CameraTargetConfig {
    this.camTarget.set(this.pos.x, this.pos.y + 1.25, this.pos.z);
    return {
      target: this.camTarget,
      distance: 9.2,
      height: 1.2,
      pitchDeg: 15,
      fovBoost: 11,
      speedPullback: 2.2,
    };
  }

  getHudState(): VehicleHudState {
    const standHint = this.nearStand ? ' • Q swap bike type' : '';
    return {
      id: this.id,
      label: `${this.config.name}`,
      speedKmh: Math.abs(this.speed) * 3.6,
      loadPercent: null,
      loadLabel: null,
      bikeVariantLabel: `${this.config.name} (${this.config.description})`,
      hint: `WASD ride & air pitch • Space hop${standHint} • F exit • R upright`,
    };
  }

  serialize(): VehicleSaveData {
    return {
      x: this.pos.x,
      y: this.pos.y,
      z: this.pos.z,
      yaw: this.yawDeg,
      extra: {
        variant: this.config.id,
      },
    };
  }

  restore(data: VehicleSaveData): void {
    this.pos.set(data.x, data.y, data.z);
    this.yawDeg = data.yaw;
    if (typeof data.extra?.variant === 'string') {
      this.setVariant(data.extra.variant as BikeVariantId);
    }
    this.speed = 0;
    this.verticalVel = 0;
    this.grounded = true;
    this.updateVisuals();
  }
}
