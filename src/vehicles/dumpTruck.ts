import {
  CylinderGeometry,
  Entity,
  GraphicsDevice,
  Mesh,
  MeshInstance,
  Quat,
  RoundedBoxGeometry,
  Vec3,
} from 'playcanvas';
import { PALETTE } from '../core/palette';
import { ToonMaterialFactory } from '../core/toonMaterial';
import { mergeGeometries, trsMatrix, type GeometryPart } from '../core/geometryBuilder';
import type { ParticlePool } from '../core/particlePool';
import type { TerrainField, ProtectedFootprint } from '../world/terrain';
import type { CollisionWorld, DynamicVehicleCollider } from '../world/collisionWorld';
import type { WheelBatcher } from './wheelBatcher';
import type {
  CameraTargetConfig,
  ControlInput,
  IVehicle,
  VehicleHudState,
  VehicleSaveData,
} from './types';

export const TRUCK_CAPACITY_M3 = 10.0;

const WHEEL_RADIUS = 0.72;
const WHEEL_WIDTH = 0.56;
const WHEEL_OFFSETS: readonly [number, number][] = [
  [-1.35, 1.95],  // FL
  [1.35, 1.95],   // FR
  [-1.35, -1.75], // RL
  [1.35, -1.75],  // RR
];

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function moveToward(current: number, target: number, maxDelta: number): number {
  const diff = target - current;
  if (Math.abs(diff) <= maxDelta) return target;
  return current + Math.sign(diff) * maxDelta;
}

export interface DumpTruckDeliveryHost {
  isInsideDropOffZone(x: number, z: number): boolean;
  onTruckDumped(dumpedM3: number, insideDropOff: boolean): void;
}

/**
 * Toy-like white (#F4F1EA) and red (#E8323C) Dump Truck with 4-corner spring-damper
 * suspension, instanced oversized tyres, growing bed dirt mound, mass-scaled
 * handling, and hydraulic tilt dumping onto terrain.
 */
export class DumpTruck implements IVehicle {
  readonly id = 'dumpTruck' as const;
  readonly label = 'Dump Truck';

  readonly entity: Entity;
  private readonly chassisPivot: Entity;
  private readonly bedPivot: Entity;
  private readonly bedDirtEntity: Entity;

  private readonly wheelSlots: number[] = [];
  private wheelSpinDeg = 0;
  private steerAngleDeg = 0;

  private readonly pos = new Vec3(-6, 0, -14);
  private yawDeg = 0;
  private speed = 0;
  private verticalVel = 0;
  private pitchDeg = 0;
  private rollDeg = 0;
  private pitchVel = 0;
  private rollVel = 0;

  private loadM3 = 0;
  private bedTiltDeg = 0;
  private isDumping = false;
  private dumpParticleTimer = 0;
  private dustTimer = 0;

  private readonly camTarget = new Vec3();
  private readonly scratchWheelPos = new Vec3();
  private readonly scratchWheelQuat = new Quat();
  private readonly particles: ParticlePool;
  private readonly wheelBatcher: WheelBatcher;
  private deliveryHost: DumpTruckDeliveryHost | null = null;

  constructor(
    device: GraphicsDevice,
    materials: ToonMaterialFactory,
    terrain: TerrainField,
    particles: ParticlePool,
    wheelBatcher: WheelBatcher,
  ) {
    this.particles = particles;
    this.wheelBatcher = wheelBatcher;

    this.entity = new Entity('DumpTruckRoot');
    this.chassisPivot = new Entity('DumpTruckChassis');
    this.entity.addChild(this.chassisPivot);

    const vertexMat = materials.getToonMaterial({ color: '#FFFFFF', vertexColors: true });

    // 1. Chassis + Cab + Roll bar + Dual exhaust + Roof lights (#F4F1EA + #E8323C)
    const chassisParts: GeometryPart[] = [
      // Frame rails
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.95, 0.24, 2.7), radius: 0.08 }),
        transform: trsMatrix(0, 0.72, 0),
        colorHex: PALETTE.tyreRubber,
      },
      // Front bumper (red accent)
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(1.36, 0.24, 0.28), radius: 0.1 }),
        transform: trsMatrix(0, 0.78, 2.78),
        colorHex: PALETTE.truckRed,
      },
      // Hood & Cab body (cream white)
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(1.22, 0.52, 0.75), radius: 0.16 }),
        transform: trsMatrix(0, 1.38, 2.02),
        colorHex: PALETTE.creamWhite,
      },
      // Upper cab
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(1.16, 0.58, 0.78), radius: 0.16 }),
        transform: trsMatrix(0, 2.15, 1.48),
        colorHex: PALETTE.creamWhite,
      },
      // Cab windshield visor
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.98, 0.34, 0.12), radius: 0.04 }),
        transform: trsMatrix(0, 2.22, 2.22),
        colorHex: '#2C3E50',
      },
      // Roof rack + red light bar
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.95, 0.08, 0.52), radius: 0.03 }),
        transform: trsMatrix(0, 2.78, 1.45),
        colorHex: PALETTE.truckRed,
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.32, 0.09, 0.14), radius: 0.04 }),
        transform: trsMatrix(-0.48, 2.88, 1.75),
        colorHex: PALETTE.sand,
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.32, 0.09, 0.14), radius: 0.04 }),
        transform: trsMatrix(0.48, 2.88, 1.75),
        colorHex: PALETTE.sand,
      },
      // Roll bar behind cab
      {
        geometry: new CylinderGeometry({ radius: 0.09, height: 1.5, capSegments: 8 }),
        transform: trsMatrix(-1.05, 1.9, 0.62),
        colorHex: PALETTE.truckRed,
      },
      {
        geometry: new CylinderGeometry({ radius: 0.09, height: 1.5, capSegments: 8 }),
        transform: trsMatrix(1.05, 1.9, 0.62),
        colorHex: PALETTE.truckRed,
      },
      {
        geometry: new CylinderGeometry({ radius: 0.09, height: 2.2, capSegments: 8 }),
        transform: trsMatrix(0, 2.65, 0.62, 0, 0, 90),
        colorHex: PALETTE.truckRed,
      },
      // Exhaust pipes
      {
        geometry: new CylinderGeometry({ radius: 0.08, height: 1.55, capSegments: 8 }),
        transform: trsMatrix(-1.16, 1.95, 0.85),
        colorHex: PALETTE.tyreRubber,
      },
      {
        geometry: new CylinderGeometry({ radius: 0.08, height: 1.55, capSegments: 8 }),
        transform: trsMatrix(1.16, 1.95, 0.85),
        colorHex: PALETTE.tyreRubber,
      },
    ];
    const chassisEntity = new Entity('DumpTruckBody');
    chassisEntity.addComponent('render', {
      meshInstances: [new MeshInstance(mergeGeometries(device, chassisParts, true), vertexMat)],
      castShadows: true,
      receiveShadows: true,
    });
    this.chassisPivot.addChild(chassisEntity);

    // 2. Tilting Dump Bed (pivots at rear hinge z = -2.25, y = 1.05)
    this.bedPivot = new Entity('DumpTruckBedPivot');
    this.bedPivot.setLocalPosition(0, 1.05, -2.25);
    this.chassisPivot.addChild(this.bedPivot);

    const bedParts: GeometryPart[] = [
      // Bed floor
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(1.38, 0.14, 1.65), radius: 0.06 }),
        transform: trsMatrix(0, 0.14, 1.4),
        colorHex: PALETTE.creamWhite,
      },
      // Left wall (red + white)
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.14, 0.56, 1.65), radius: 0.06 }),
        transform: trsMatrix(-1.26, 0.72, 1.4),
        colorHex: PALETTE.truckRed,
      },
      // Right wall
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.14, 0.56, 1.65), radius: 0.06 }),
        transform: trsMatrix(1.26, 0.72, 1.4),
        colorHex: PALETTE.truckRed,
      },
      // Front bulkhead + cab overhang shield
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(1.36, 0.62, 0.14), radius: 0.06 }),
        transform: trsMatrix(0, 0.78, 2.95),
        colorHex: PALETTE.creamWhite,
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(1.32, 0.09, 0.45), radius: 0.04 }),
        transform: trsMatrix(0, 1.44, 3.25),
        colorHex: PALETTE.truckRed,
      },
    ];
    const bedEntity = new Entity('DumpTruckBedMesh');
    bedEntity.addComponent('render', {
      meshInstances: [new MeshInstance(mergeGeometries(device, bedParts, true), vertexMat)],
      castShadows: true,
      receiveShadows: true,
    });
    this.bedPivot.addChild(bedEntity);

    // 3. Visible growing dirt mound inside bed (#9E3F18)
    this.bedDirtEntity = new Entity('DumpTruckDirtMound');
    const moundMesh = Mesh.fromGeometry(
      device,
      new RoundedBoxGeometry({ halfExtents: new Vec3(1.06, 0.55, 1.38), radius: 0.24 }),
    );
    const moundMat = materials.getToonMaterial({ color: PALETTE.shadedRock, flatShading: true });
    this.bedDirtEntity.addComponent('render', {
      meshInstances: [new MeshInstance(moundMesh, moundMat)],
      castShadows: false,
      receiveShadows: true,
    });
    this.bedDirtEntity.setLocalPosition(0, 0.42, 1.42);
    this.bedDirtEntity.enabled = false;
    this.bedPivot.addChild(this.bedDirtEntity);

    // 4. Register 4 instanced wheel slots
    for (let i = 0; i < 4; i++) {
      this.wheelSlots.push(this.wheelBatcher.allocateSlot(WHEEL_RADIUS, WHEEL_WIDTH));
    }

    this.pos.y = terrain.sampleHeight(this.pos.x, this.pos.z);
    this.updateVisuals();
  }

  setDeliveryHost(host: DumpTruckDeliveryHost): void {
    this.deliveryHost = host;
  }

  getLoadM3(): number {
    return this.loadM3;
  }

  setLoadM3(v: number): void {
    this.loadM3 = clamp(v, 0, TRUCK_CAPACITY_M3);
  }

  getRemainingCapacityM3(): number {
    return Math.max(0, TRUCK_CAPACITY_M3 - this.loadM3);
  }

  addLoadM3(amount: number): number {
    const added = Math.min(amount, this.getRemainingCapacityM3());
    this.loadM3 += added;
    return added;
  }

  getBedWorldCenter(out = new Vec3()): Vec3 {
    const yawRad = (this.yawDeg * Math.PI) / 180;
    const fwdX = Math.sin(yawRad);
    const fwdZ = Math.cos(yawRad);
    out.set(this.pos.x - fwdX * 0.85, this.pos.y + 1.65, this.pos.z - fwdZ * 0.85);
    return out;
  }

  getCollider(): ProtectedFootprint {
    return {
      kind: 'obb',
      x: this.pos.x,
      z: this.pos.z,
      halfWidth: 1.75,
      halfLength: 3.1,
      yawRad: (this.yawDeg * Math.PI) / 180,
    };
  }

  getDynamicCollider(): DynamicVehicleCollider {
    return {
      id: this.id,
      footprint: this.getCollider(),
    };
  }

  enter(): void {
    // Active camera target handled by VehicleManager
  }

  exit(): void {
    this.speed *= 0.25;
    this.isDumping = false;
  }

  resetUpright(terrain: TerrainField): void {
    this.pos.x = clamp(this.pos.x, -52, 52);
    this.pos.z = clamp(this.pos.z, -52, 52);
    this.pos.y = terrain.sampleHeight(this.pos.x, this.pos.z);
    this.speed = 0;
    this.verticalVel = 0;
    this.pitchDeg = 0;
    this.rollDeg = 0;
    this.pitchVel = 0;
    this.rollVel = 0;
    this.bedTiltDeg = 0;
    this.isDumping = false;
    this.updateVisuals();
  }

  fixedUpdate(
    dt: number,
    input: ControlInput,
    terrain: TerrainField,
    collision: CollisionWorld,
    otherVehicles: readonly DynamicVehicleCollider[],
  ): void {
    const loadFrac = this.loadM3 / TRUCK_CAPACITY_M3;

    // Heavier handling when loaded
    const maxFwdSpeed = 17.2 - loadFrac * 4.8;
    const maxRevSpeed = 7.5 - loadFrac * 1.8;
    const accel = 13.5 - loadFrac * 5.8;
    const steerRate = 84 - loadFrac * 24;

    const throttle = input.moveZ;
    const steerInput = input.moveX;
    this.steerAngleDeg += (-steerInput * 28 - this.steerAngleDeg) * (1 - Math.exp(-12 * dt));

    if (Math.abs(throttle) > 0.05) {
      const targetSpeed = throttle > 0 ? throttle * maxFwdSpeed : throttle * maxRevSpeed;
      this.speed = moveToward(this.speed, targetSpeed, accel * dt);
    } else {
      const drag = Math.exp(-3.6 * dt);
      this.speed *= drag;
      if (Math.abs(this.speed) < 0.08) this.speed = 0;
    }

    // Handbrake hop / brake on Space
    if (input.jumpHeld) {
      this.speed = moveToward(this.speed, 0, 22 * dt);
    }

    if (Math.abs(this.speed) > 0.25 && Math.abs(steerInput) > 0.04) {
      const speedFactor = clamp(Math.abs(this.speed) / 5.5, 0.25, 1.0);
      const dirSign = this.speed >= 0 ? 1 : -1;
      this.yawDeg -= steerInput * steerRate * speedFactor * dirSign * dt;
    }

    const yawRad = (this.yawDeg * Math.PI) / 180;
    const fwdX = Math.sin(yawRad);
    const fwdZ = Math.cos(yawRad);
    const vx = fwdX * this.speed;
    const vz = fwdZ * this.speed;

    if (Math.abs(this.speed) > 0.03) {
      const candX = this.pos.x + vx * dt;
      const candZ = this.pos.z + vz * dt;
      const res = collision.resolveObbMotion(
        candX,
        candZ,
        1.55,
        2.75,
        yawRad,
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
    }

    // 4-corner spring-damper suspension sampling
    const rightX = Math.cos(yawRad);
    const rightZ = -Math.sin(yawRad);
    const hFL = terrain.sampleHeight(this.pos.x + fwdX * 1.95 - rightX * 1.35, this.pos.z + fwdZ * 1.95 - rightZ * 1.35);
    const hFR = terrain.sampleHeight(this.pos.x + fwdX * 1.95 + rightX * 1.35, this.pos.z + fwdZ * 1.95 + rightZ * 1.35);
    const hRL = terrain.sampleHeight(this.pos.x - fwdX * 1.75 - rightX * 1.35, this.pos.z - fwdZ * 1.75 - rightZ * 1.35);
    const hRR = terrain.sampleHeight(this.pos.x - fwdX * 1.75 + rightX * 1.35, this.pos.z - fwdZ * 1.75 + rightZ * 1.35);

    const cargoSag = loadFrac * 0.16;
    const targetGroundY = (hFL + hFR + hRL + hRR) * 0.25 - cargoSag;

    if (this.pos.y > targetGroundY + 0.08) {
      this.verticalVel -= 21 * dt;
      this.pos.y += this.verticalVel * dt;
      if (this.pos.y <= targetGroundY) {
        this.pos.y = targetGroundY;
        this.verticalVel = -this.verticalVel * 0.18;
      }
    } else {
      const springF = (targetGroundY - this.pos.y) * 62 - this.verticalVel * 9.5;
      this.verticalVel += springF * dt;
      this.pos.y += this.verticalVel * dt;
      if (this.pos.y < targetGroundY - 0.28) {
        this.pos.y = targetGroundY - 0.28;
        this.verticalVel = 0;
      }
    }

    const frontY = (hFL + hFR) * 0.5;
    const rearY = (hRL + hRR) * 0.5;
    const leftY = (hFL + hRL) * 0.5;
    const rightY = (hFR + hRR) * 0.5;

    const targetPitch = clamp((Math.atan2(rearY - frontY, 3.7) * 180) / Math.PI, -34, 34);
    const targetRoll = clamp((Math.atan2(rightY - leftY, 2.7) * 180) / Math.PI, -28, 28);

    this.pitchVel += ((targetPitch - this.pitchDeg) * 48 - this.pitchVel * 8.5) * dt;
    this.rollVel += ((targetRoll - this.rollDeg) * 48 - this.rollVel * 8.5) * dt;
    this.pitchDeg += this.pitchVel * dt;
    this.rollDeg += this.rollVel * dt;

    this.wheelSpinDeg += ((this.speed * dt) / WHEEL_RADIUS) * (180 / Math.PI);

    // Hydraulic bed dump on E / Dig-Dump button
    if (input.actionJustPressed && this.loadM3 > 0.01) {
      this.isDumping = true;
    }
    if (input.actionHeld && this.loadM3 > 0.01) {
      this.isDumping = true;
    }

    if (this.isDumping) {
      this.bedTiltDeg = moveToward(this.bedTiltDeg, -46, 75 * dt);
      if (this.bedTiltDeg <= -18 && this.loadM3 > 0.005) {
        const dumpAmount = Math.min(this.loadM3, 4.2 * dt);
        const tailX = this.pos.x - fwdX * 3.7;
        const tailZ = this.pos.z - fwdZ * 3.7;
        const protectedFootprints = this.collectDumpProtection(otherVehicles);
        const added = terrain.dumpBrush(tailX, tailZ, 2.6, dumpAmount, protectedFootprints);
        if (added > 0) {
          this.loadM3 = Math.max(0, this.loadM3 - added);
          const insideDropOff = this.deliveryHost?.isInsideDropOffZone(tailX, tailZ) ?? false;
          this.deliveryHost?.onTruckDumped(added, insideDropOff);
          this.emitDumpParticles(tailX, terrain.sampleHeight(tailX, tailZ) + 0.6, tailZ, -fwdX, -fwdZ, dt);
        } else {
          this.isDumping = false;
        }
      }
      if (this.loadM3 <= 0.005) {
        this.loadM3 = 0;
        if (!input.actionHeld) {
          this.isDumping = false;
        }
      }
    } else {
      this.bedTiltDeg = moveToward(this.bedTiltDeg, 0, 62 * dt);
    }

    // Speed-scaled dust trail
    const speedAbs = Math.abs(this.speed);
    if (speedAbs > 1.4) {
      this.dustTimer += dt * (speedAbs / 5.5);
      if (this.dustTimer >= 0.14) {
        this.dustTimer = 0;
        const bx = this.pos.x - fwdX * 2.4 + (Math.random() - 0.5) * 2.0;
        const bz = this.pos.z - fwdZ * 2.4 + (Math.random() - 0.5) * 2.0;
        const by = terrain.sampleHeight(bx, bz) + 0.28;
        this.particles.emitDust(
          bx,
          by,
          bz,
          -fwdX * 1.1 + (Math.random() - 0.5) * 0.9,
          0.95 + Math.random() * 0.55,
          -fwdZ * 1.1 + (Math.random() - 0.5) * 0.9,
          0.5,
          1.45,
          0.78,
        );
      }
    }
  }

  private collectDumpProtection(otherVehicles: readonly DynamicVehicleCollider[]): ProtectedFootprint[] {
    const fps: ProtectedFootprint[] = [this.getCollider()];
    for (const v of otherVehicles) {
      fps.push(v.footprint);
    }
    return fps;
  }

  private emitDumpParticles(
    x: number,
    y: number,
    z: number,
    dirX: number,
    dirZ: number,
    dt: number,
  ): void {
    this.dumpParticleTimer += dt;
    if (this.dumpParticleTimer < 0.055) return;
    this.dumpParticleTimer = 0;

    for (let i = 0; i < 2; i++) {
      this.particles.emitDirtChunk(
        x + (Math.random() - 0.5) * 0.9,
        y + 0.6,
        z + (Math.random() - 0.5) * 0.9,
        dirX * (2.2 + Math.random() * 1.8) + (Math.random() - 0.5) * 1.6,
        1.2 + Math.random() * 1.6,
        dirZ * (2.2 + Math.random() * 1.8) + (Math.random() - 0.5) * 1.6,
        1.05,
      );
    }
    this.particles.emitDust(x, y + 0.2, z, dirX * 1.2, 1.3, dirZ * 1.2, 0.65, 1.65, 0.85);
  }

  updateVisuals(): void {
    this.entity.setPosition(this.pos);
    this.chassisPivot.setEulerAngles(this.pitchDeg, this.yawDeg, this.rollDeg);
    this.bedPivot.setLocalEulerAngles(this.bedTiltDeg, 0, 0);

    const fill = this.loadM3 / TRUCK_CAPACITY_M3;
    this.bedDirtEntity.enabled = fill > 0.015;
    if (fill > 0.015) {
      const sy = 0.25 + fill * 0.95;
      this.bedDirtEntity.setLocalScale(0.88 + fill * 0.12, sy, 0.85 + fill * 0.15);
      this.bedDirtEntity.setLocalPosition(0, 0.24 + sy * 0.34, 1.42);
    }

    // Update 4 instanced wheels in world space
    const chassisWorldRot = this.chassisPivot.getRotation();
    const localOff = new Vec3();
    const localSpinQ = new Quat();

    for (let i = 0; i < 4; i++) {
      const [ox, oz] = WHEEL_OFFSETS[i];
      localOff.set(ox, WHEEL_RADIUS - 0.08, oz);
      chassisWorldRot.transformVector(localOff, this.scratchWheelPos);
      this.scratchWheelPos.add(this.pos);

      const steer = i < 2 ? this.steerAngleDeg : 0;
      localSpinQ.setFromEulerAngles(this.wheelSpinDeg, steer, 0);
      this.scratchWheelQuat.mul2(chassisWorldRot, localSpinQ);

      this.wheelBatcher.updateWheel(this.wheelSlots[i], this.scratchWheelPos, this.scratchWheelQuat);
    }
  }

  getTransform(): { position: Vec3; yaw: number; speedKmh: number } {
    return { position: this.pos, yaw: this.yawDeg, speedKmh: Math.abs(this.speed) * 3.6 };
  }

  getCameraConfig(): CameraTargetConfig {
    this.camTarget.set(this.pos.x, this.pos.y + 1.85, this.pos.z);
    return {
      target: this.camTarget,
      distance: 13.0,
      height: 1.5,
      pitchDeg: 18,
      fovBoost: 6,
      speedPullback: 1.8,
    };
  }

  getHudState(): VehicleHudState {
    const pct = Math.round((this.loadM3 / TRUCK_CAPACITY_M3) * 100);
    return {
      id: this.id,
      label: this.label,
      speedKmh: Math.abs(this.speed) * 3.6,
      loadPercent: pct,
      loadLabel: `Bed ${pct}% (${this.loadM3.toFixed(1)} m³)`,
      hint: 'WASD drive • Space brake • E tilt bed & dump (at Drop-Off Zone for score) • F exit • R unstuck',
    };
  }

  serialize(): VehicleSaveData {
    return {
      x: this.pos.x,
      y: this.pos.y,
      z: this.pos.z,
      yaw: this.yawDeg,
      extra: {
        loadM3: this.loadM3,
      },
    };
  }

  restore(data: VehicleSaveData): void {
    this.pos.set(data.x, data.y, data.z);
    this.yawDeg = data.yaw;
    if (typeof data.extra?.loadM3 === 'number') {
      this.setLoadM3(data.extra.loadM3);
    }
    this.speed = 0;
    this.updateVisuals();
  }
}
