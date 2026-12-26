import {
  BoxGeometry,
  CylinderGeometry,
  Entity,
  GraphicsDevice,
  MeshInstance,
  Quat,
  RoundedBoxGeometry,
  Vec3,
} from 'playcanvas';
import { PALETTE } from '../core/palette';
import { ToonMaterialFactory } from '../core/toonMaterial';
import { mergeGeometries, trsMatrix, type GeometryPart } from '../core/geometryBuilder';
import type { ProceduralTextureBank } from '../core/textureAtlas';
import type { TerrainSurface, ProtectedFootprint } from '../world/terrainTypes';
import type { CollisionWorld, DynamicVehicleCollider } from '../world/collisionWorld';
import { ParticlePool } from '../core/particlePool';
import { WheelBatcher } from './wheelBatcher';
import type {
  BoardingMountInfo,
  CameraTargetConfig,
  ControlInput,
  IVehicle,
  VehicleHudState,
  VehicleSaveData,
} from './types';

export const JEEP_CLIMB_CONFIG = {
  smallBumpStepM: 0.56,
  maxMediumClimbStepM: 1.32,
  rollBodyScale: 1.18,
  gripClimbRetention: 0.85,
} as const;

const WHEEL_RADIUS = 0.56;
const WHEEL_WIDTH = 0.38;
const WHEEL_OFFSETS: readonly [number, number][] = [
  [-1.08, 1.38],
  [1.08, 1.38],
  [-1.08, -1.32],
  [1.08, -1.32],
];

const JEEP_GREEN = '#2E9F4E';
const JEEP_DARK = '#262A30';
const JEEP_WINDSHIELD = '#A7E2FA';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function moveToward(cur: number, target: number, maxDelta: number): number {
  if (Math.abs(target - cur) <= maxDelta) return target;
  return cur + Math.sign(target - cur) * maxDelta;
}

/**
 * Four-wheel-drive Off-Road Jeep with long-travel independent spring suspension,
 * strong hill/rock climbing torque, open-top roll-cage + 7-slot grille detail,
 * visible seated driver, 4x4 water fording, slope rollback, and parking brake.
 */
export class OffRoadJeep implements IVehicle {
  readonly id = 'jeep' as const;
  readonly label = 'Off-Road Jeep';

  readonly entity: Entity;
  private readonly chassisPivot: Entity;
  private readonly seatAnchor: Entity;

  private readonly wheelSlots: number[] = [];
  private wheelSpinDeg = 0;
  private steerAngleDeg = 0;

  private readonly pos = new Vec3(8, 0, -14);
  private yawDeg = -18;
  private speed = 0;
  private speedKmh = 0;
  private lastThrottle = 0;
  private lastSteer = 0;
  private verticalVel = 0;
  private pitchDeg = 0;
  private rollDeg = 0;
  private pitchVel = 0;
  private rollVel = 0;

  private parkingBrake = false;
  private waterDepth = 0;
  private dustTimer = 0;

  private readonly camTarget = new Vec3();
  private readonly scratchWheelPos = new Vec3();
  private readonly scratchWheelQuat = new Quat();
  private readonly mountEntryScratch = new Vec3();
  private readonly mountSeatScratch = new Vec3();
  private readonly slopeNormalScratch = new Vec3(0, 1, 0);
  private readonly particles: ParticlePool;
  private readonly wheelBatcher: WheelBatcher;

  constructor(
    device: GraphicsDevice,
    materials: ToonMaterialFactory,
    terrain: TerrainSurface,
    particles: ParticlePool,
    wheelBatcher: WheelBatcher,
    textures?: ProceduralTextureBank,
  ) {
    this.particles = particles;
    this.wheelBatcher = wheelBatcher;

    this.entity = new Entity('OffRoadJeepRoot');
    this.chassisPivot = new Entity('OffRoadJeepChassis');
    this.entity.addChild(this.chassisPivot);

    this.seatAnchor = new Entity('OffRoadJeepSeatAnchor');
    this.seatAnchor.setLocalPosition(-0.34, 1.08, -0.05);
    this.chassisPivot.addChild(this.seatAnchor);

    const metalMat = materials.getToonMaterial({
      color: '#FFFFFF',
      vertexColors: true,
      diffuseMap: textures?.vehicleAtlas,
      gloss: 0.34,
      keyTag: textures ? 'veh-atlas-metal' : 'notex',
    });

    const glassMat = materials.getToonMaterial({
      color: JEEP_WINDSHIELD,
      vertexColors: false,
      opacity: 0.44,
      gloss: 0.85,
      keyTag: 'jeep-glass',
    });

    const parts: GeometryPart[] = [
      // Heavy off-road steel ladder frame & skid plate
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.95, 0.16, 1.98), radius: 0.05 }),
        transform: trsMatrix(0, 0.62, 0),
        colorHex: JEEP_DARK,
        atlasTile: [1, 0, 2, 2],
      },
      // Front winch bull-bar bumper + tow hooks
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(1.08, 0.14, 0.18), radius: 0.05 }),
        transform: trsMatrix(0, 0.72, 2.08),
        colorHex: JEEP_DARK,
        atlasTile: [1, 0, 2, 2],
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.32, 0.1, 0.14) }),
        transform: trsMatrix(0, 0.9, 2.08),
        colorHex: PALETTE.truckRed,
      },
      // Rear steel bumper
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(1.05, 0.13, 0.14), radius: 0.04 }),
        transform: trsMatrix(0, 0.72, -1.96),
        colorHex: JEEP_DARK,
      },
      // Lower body tub & hood
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.94, 0.34, 1.85), radius: 0.08 }),
        transform: trsMatrix(0, 1.02, -0.02),
        colorHex: JEEP_GREEN,
        atlasTile: [0, 0, 2, 2],
      },
      // Hood bulge & cream stripe trim
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.76, 0.22, 0.78), radius: 0.06 }),
        transform: trsMatrix(0, 1.24, 1.12),
        colorHex: JEEP_GREEN,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.95, 0.06, 1.82) }),
        transform: trsMatrix(0, 1.08, -0.02),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 0, 2, 2],
      },
      // Iconic vertical 7-slot Jeep front grille + headlamps
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.84, 0.28, 0.06) }),
        transform: trsMatrix(0, 1.16, 1.88),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 0, 2, 2],
      },
      // 4 flared wheel arch fenders
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.24, 0.08, 0.56) }),
        transform: trsMatrix(-1.05, 1.15, 1.38),
        colorHex: JEEP_DARK,
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.24, 0.08, 0.56) }),
        transform: trsMatrix(1.05, 1.15, 1.38),
        colorHex: JEEP_DARK,
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.24, 0.08, 0.56) }),
        transform: trsMatrix(-1.05, 1.15, -1.32),
        colorHex: JEEP_DARK,
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.24, 0.08, 0.56) }),
        transform: trsMatrix(1.05, 1.15, -1.32),
        colorHex: JEEP_DARK,
      },
      // Headlights & amber trail markers
      {
        geometry: new CylinderGeometry({ radius: 0.11, height: 0.06, capSegments: 10 }),
        transform: trsMatrix(-0.62, 1.18, 1.91, 90, 0, 0),
        colorHex: '#FFF6CA',
      },
      {
        geometry: new CylinderGeometry({ radius: 0.11, height: 0.06, capSegments: 10 }),
        transform: trsMatrix(0.62, 1.18, 1.91, 90, 0, 0),
        colorHex: '#FFF6CA',
      },
      // Tail lights
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.14, 0.09, 0.04) }),
        transform: trsMatrix(-0.76, 1.14, -1.89),
        colorHex: PALETTE.truckRed,
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.14, 0.09, 0.04) }),
        transform: trsMatrix(0.76, 1.14, -1.89),
        colorHex: PALETTE.truckRed,
      },
      // Air snorkel along right A-pillar (allows deep river crossings)
      {
        geometry: new CylinderGeometry({ radius: 0.065, height: 1.05, capSegments: 8 }),
        transform: trsMatrix(0.88, 1.62, 0.72),
        colorHex: JEEP_DARK,
      },
      // Slanted windshield frame & side mirrors
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.88, 0.06, 0.06) }),
        transform: trsMatrix(0, 1.98, 0.42),
        colorHex: JEEP_DARK,
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.06, 0.34, 0.06) }),
        transform: trsMatrix(-0.84, 1.68, 0.56, -24, 0, 0),
        colorHex: JEEP_DARK,
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.06, 0.34, 0.06) }),
        transform: trsMatrix(0.84, 1.68, 0.56, -24, 0, 0),
        colorHex: JEEP_DARK,
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.14, 0.1, 0.05) }),
        transform: trsMatrix(-1.02, 1.48, 0.52),
        colorHex: JEEP_DARK,
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.14, 0.1, 0.05) }),
        transform: trsMatrix(1.02, 1.48, 0.52),
        colorHex: JEEP_DARK,
      },
      // Open-air tubular Roll Cage + Roof rack + Lightbar
      {
        geometry: new CylinderGeometry({ radius: 0.055, height: 0.72, capSegments: 8 }),
        transform: trsMatrix(-0.78, 1.66, -0.35),
        colorHex: JEEP_DARK,
      },
      {
        geometry: new CylinderGeometry({ radius: 0.055, height: 0.72, capSegments: 8 }),
        transform: trsMatrix(0.78, 1.66, -0.35),
        colorHex: JEEP_DARK,
      },
      {
        geometry: new CylinderGeometry({ radius: 0.055, height: 0.85, capSegments: 8 }),
        transform: trsMatrix(-0.78, 1.58, -1.35, -32, 0, 0),
        colorHex: JEEP_DARK,
      },
      {
        geometry: new CylinderGeometry({ radius: 0.055, height: 0.85, capSegments: 8 }),
        transform: trsMatrix(0.78, 1.58, -1.35, -32, 0, 0),
        colorHex: JEEP_DARK,
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.84, 0.06, 0.55) }),
        transform: trsMatrix(0, 2.02, -0.05),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 0, 2, 2],
      },
      // Roof trail lightbar
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.68, 0.08, 0.08) }),
        transform: trsMatrix(0, 2.1, 0.44),
        colorHex: '#FFF6C8',
      },
      // Bucket seats + dashboard steering wheel
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.26, 0.3, 0.24), radius: 0.05 }),
        transform: trsMatrix(-0.34, 1.06, -0.05),
        colorHex: '#1D2025',
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.26, 0.3, 0.24), radius: 0.05 }),
        transform: trsMatrix(0.34, 1.06, -0.05),
        colorHex: '#1D2025',
      },
      {
        geometry: new CylinderGeometry({ radius: 0.16, height: 0.04, capSegments: 10 }),
        transform: trsMatrix(-0.34, 1.24, 0.42, 65, 0, 0),
        colorHex: '#14161A',
      },
      // Rear-mounted full spare wheel
      {
        geometry: new CylinderGeometry({ radius: 0.46, height: 0.28, capSegments: 14 }),
        transform: trsMatrix(0, 1.26, -2.02, 90, 0, 0),
        colorHex: PALETTE.tyreRubber,
        atlasTile: [1, 0, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.22, height: 0.3, capSegments: 10 }),
        transform: trsMatrix(0, 1.26, -2.02, 90, 0, 0),
        colorHex: PALETTE.creamWhite,
      },
    ];
    for (let g = 0; g < 7; g++) {
      parts.push({
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.035, 0.18, 0.03) }),
        transform: trsMatrix(-0.36 + g * 0.12, 1.16, 1.91),
        colorHex: JEEP_DARK,
      });
    }

    this.chassisPivot.addComponent('render', {
      meshInstances: [
        new MeshInstance(mergeGeometries(device, parts, true), metalMat),
        new MeshInstance(
          mergeGeometries(
            device,
            [
              {
                geometry: new BoxGeometry({ halfExtents: new Vec3(0.76, 0.28, 0.03) }),
                transform: trsMatrix(0, 1.66, 0.56, -24, 0, 0),
                colorHex: JEEP_WINDSHIELD,
              },
            ],
            false,
          ),
          glassMat,
        ),
      ],
      castShadows: true,
      receiveShadows: true,
    });
    if (this.chassisPivot.render) {
      this.chassisPivot.render.meshInstances[1].castShadow = false;
    }

    // Allocate 4 off-road wheels in shared WheelBatcher (0 extra draw calls)
    for (let i = 0; i < 4; i++) {
      this.wheelSlots.push(this.wheelBatcher.allocateSlot(WHEEL_RADIUS, WHEEL_WIDTH));
    }

    this.pos.y = terrain.sampleHeight(this.pos.x, this.pos.z);
    this.updateVisuals();
  }

  isParkingBrakeOn(): boolean {
    return this.parkingBrake;
  }

  toggleParkingBrake(): boolean {
    this.parkingBrake = !this.parkingBrake;
    return this.parkingBrake;
  }

  setWaterDepth(depth: number): void {
    this.waterDepth = clamp(depth, 0, 1);
  }

  getAudioState(): {
    loadStrain: number;
    signedSpeed: number;
    throttle: number;
  } {
    const slopeStrain = clamp(Math.abs(this.pitchDeg) / 26, 0, 1);
    return {
      loadStrain: clamp(slopeStrain * 0.55 + this.waterDepth * 0.5, 0, 1),
      signedSpeed: this.speed,
      throttle: this.lastThrottle,
    };
  }

  getCollider(): ProtectedFootprint {
    return {
      kind: 'obb',
      x: this.pos.x,
      z: this.pos.z,
      halfWidth: 1.18,
      halfLength: 2.08,
      yawRad: (this.yawDeg * Math.PI) / 180,
    };
  }

  getDynamicColliders(): readonly DynamicVehicleCollider[] {
    return [
      {
        id: this.id,
        footprint: this.getCollider(),
        minY: this.pos.y,
        maxY: this.pos.y + 2.2,
        tag: 'jeep-body',
      },
    ];
  }

  getBoardingMountInfo(terrain: TerrainSurface): BoardingMountInfo {
    const yawRad = (this.yawDeg * Math.PI) / 180;
    const rightX = Math.cos(yawRad);
    const rightZ = -Math.sin(yawRad);
    const b = terrain.halfSize - 6;
    const ex = clamp(this.pos.x - rightX * 1.85, -b, b);
    const ez = clamp(this.pos.z - rightZ * 1.85, -b, b);
    this.mountEntryScratch.set(ex, terrain.sampleHeight(ex, ez), ez);
    this.mountSeatScratch.copy(this.seatAnchor.getPosition());
    return {
      entryPos: this.mountEntryScratch,
      seatPos: this.mountSeatScratch,
      seatYawDeg: this.yawDeg,
      seatPitchDeg: this.pitchDeg,
      seatRollDeg: this.rollDeg,
      pose: 'cab',
      seatNode: this.seatAnchor,
    };
  }

  enter(): void {
    // Managed by VehicleManager
  }

  exit(): void {
    this.speed *= 0.25;
  }

  resetUpright(terrain: TerrainSurface): void {
    const water = terrain.sampleWaterState?.(this.pos.x, this.pos.z);
    if (water && water.depth > 0.25 && terrain.findNearestDryBank) {
      const bank = terrain.findNearestDryBank(this.pos.x, this.pos.z);
      this.pos.x = bank.x;
      this.pos.z = bank.z;
    }
    const b = terrain.halfSize - 7;
    this.pos.x = clamp(this.pos.x, -b, b);
    this.pos.z = clamp(this.pos.z, -b, b);
    this.pos.y = terrain.sampleHeight(this.pos.x, this.pos.z);
    this.speed = 0;
    this.speedKmh = 0;
    this.verticalVel = 0;
    this.pitchDeg = 0;
    this.rollDeg = 0;
    this.pitchVel = 0;
    this.rollVel = 0;
    this.updateVisuals();
  }

  passiveUpdate(
    dt: number,
    terrain: TerrainSurface,
    collision: CollisionWorld,
    otherVehicles: readonly DynamicVehicleCollider[],
  ): void {
    this.stepPhysics(dt, 0, 0, false, terrain, collision, otherVehicles, true);
    this.updateVisuals();
  }

  fixedUpdate(
    dt: number,
    input: ControlInput,
    terrain: TerrainSurface,
    collision: CollisionWorld,
    otherVehicles: readonly DynamicVehicleCollider[],
  ): void {
    if (input.parkingBrakeJustPressed) {
      this.parkingBrake = !this.parkingBrake;
    }
    this.stepPhysics(
      dt,
      input.moveZ,
      input.moveX,
      input.jumpHeld,
      terrain,
      collision,
      otherVehicles,
      false,
    );
  }

  private stepPhysics(
    dt: number,
    throttle: number,
    steerInput: number,
    footBrake: boolean,
    terrain: TerrainSurface,
    collision: CollisionWorld,
    otherVehicles: readonly DynamicVehicleCollider[],
    passive: boolean,
  ): void {
    const looseDepth = terrain.sampleLooseDepth(this.pos.x, this.pos.z);
    const water = terrain.sampleWaterState?.(this.pos.x, this.pos.z);
    if (water) {
      this.waterDepth = water.depth;
    }
    // 4x4 snorkel & mud grip holds strong through river crossings, mud & wet rain
    const waterSlow = 1 / (1 + this.waterDepth * 0.62);
    const weatherGrip = terrain.getWeatherGripFactor?.() ?? 1.0;
    const mudGrip = clamp(1 - looseDepth * 0.08, 0.82, 1.0) * waterSlow * (0.72 + 0.28 * weatherGrip);

    const maxFwdSpeed = 22.0 * mudGrip;
    const maxRevSpeed = 10.2 * mudGrip;
    const accel = 18.5 * mudGrip;
    const steerRate = 102 * (0.9 + 0.1 * mudGrip);

    this.lastThrottle = passive ? 0 : throttle;
    this.lastSteer = passive ? 0 : steerInput;
    if (!passive) {
      this.steerAngleDeg += (-steerInput * 32 - this.steerAngleDeg) * (1 - Math.exp(-13 * dt));
    }

    const yawRad = (this.yawDeg * Math.PI) / 180;
    const fwdX = Math.sin(yawRad);
    const fwdZ = Math.cos(yawRad);

    terrain.sampleNormal(this.pos.x, this.pos.z, this.slopeNormalScratch);
    const downhillFwd = this.slopeNormalScratch.x * fwdX + this.slopeNormalScratch.z * fwdZ;
    const slopePull = downhillFwd * 10.8;

    if (this.parkingBrake || footBrake) {
      this.speed = moveToward(this.speed, 0, 30 * dt);
      if (Math.abs(slopePull) > 6.5 && !footBrake) {
        this.speed += (slopePull - Math.sign(slopePull) * 6.5) * 0.25 * dt;
      }
    } else if (!passive && Math.abs(throttle) > 0.05) {
      const targetSpeed = throttle > 0 ? throttle * maxFwdSpeed : throttle * maxRevSpeed;
      // Strong 4WD low-range torque preserves most climbing speed on steep hills/terraces
      const climbPenalty =
        throttle * slopePull < 0 ? clamp(1 - Math.abs(slopePull) * 0.025, 0.72, 1.0) : 1.0;
      this.speed = moveToward(this.speed, targetSpeed * climbPenalty, accel * dt);
      this.speed += slopePull * 0.18 * dt;
    } else {
      const drag = Math.exp(-(0.62 + looseDepth * 0.75 + this.waterDepth * 1.5) * dt);
      this.speed = (this.speed + slopePull * dt) * drag;
      if (Math.abs(this.speed) < 0.05 && Math.abs(slopePull) < 0.9) {
        this.speed = 0;
      }
    }

    if (!passive && Math.abs(this.speed) > 0.22 && Math.abs(steerInput) > 0.04) {
      const speedFactor = clamp(Math.abs(this.speed) / 5.0, 0.3, 1.0);
      const dirSign = this.speed >= 0 ? 1 : -1;
      this.yawDeg -= steerInput * steerRate * speedFactor * dirSign * dt;
    }

    const activeYawRad = (this.yawDeg * Math.PI) / 180;
    const afwdX = Math.sin(activeYawRad);
    const afwdZ = Math.cos(activeYawRad);
    let vx = afwdX * this.speed;
    let vz = afwdZ * this.speed;

    if (water && water.depth > 0.14 && water.flowSpeed > 0.05) {
      const flowWeight = clamp(water.depth * 0.45, 0, 0.85) * (this.parkingBrake ? 0.25 : 1.0);
      vx += water.flowX * water.flowSpeed * flowWeight;
      vz += water.flowZ * water.flowSpeed * flowWeight;
    }

    const climbStepM =
      !passive && (Math.abs(throttle) > 0.15 || Math.abs(this.speed) > 2.8)
        ? JEEP_CLIMB_CONFIG.maxMediumClimbStepM
        : JEEP_CLIMB_CONFIG.smallBumpStepM;

    if (Math.hypot(vx, vz) > 0.03) {
      const prevX = this.pos.x;
      const prevZ = this.pos.z;
      const res = collision.resolveSweptObbMotion(
        prevX,
        prevZ,
        prevX + vx * dt,
        prevZ + vz * dt,
        1.14,
        2.02,
        activeYawRad,
        vx,
        vz,
        otherVehicles,
        this.id,
        this.pos.y,
        this.pos.y + 2.2,
        { vehicleY: this.pos.y, maxStepM: climbStepM },
      );
      this.pos.x = res.x;
      this.pos.z = res.z;
      if (res.collided) {
        const hitDot = Math.abs(afwdX * res.normalX + afwdZ * res.normalZ);
        const keepFrac = hitDot >= 0.72 ? 0.22 : clamp(1 - hitDot * 0.45, 0.58, 0.92);
        this.speed *= keepFrac;
        if (hitDot < 0.72 && Math.abs(this.speed) > 1.2) {
          const cross = afwdX * res.normalZ - afwdZ * res.normalX;
          this.yawDeg += Math.sign(cross || 1) * 14 * dt;
        }
      }
    }

    this.speedKmh = Math.abs(this.speed) * 3.6;

    // 4-corner long-travel off-road coil spring suspension tracking both terrain & climbable rocks
    const rightX = Math.cos(activeYawRad);
    const rightZ = -Math.sin(activeYawRad);
    const sampleCorner = (wx: number, wz: number) =>
      collision.sampleDriveSurfaceHeight(
        wx,
        wz,
        terrain.sampleHeight(wx, wz),
        this.pos.y,
        climbStepM,
      );
    const hFL = sampleCorner(this.pos.x + afwdX * 1.38 - rightX * 1.08, this.pos.z + afwdZ * 1.38 - rightZ * 1.08);
    const hFR = sampleCorner(this.pos.x + afwdX * 1.38 + rightX * 1.08, this.pos.z + afwdZ * 1.38 + rightZ * 1.08);
    const hRL = sampleCorner(this.pos.x - afwdX * 1.32 - rightX * 1.08, this.pos.z - afwdZ * 1.32 - rightZ * 1.08);
    const hRR = sampleCorner(this.pos.x - afwdX * 1.32 + rightX * 1.08, this.pos.z - afwdZ * 1.32 + rightZ * 1.08);
    const centerY = sampleCorner(this.pos.x, this.pos.z);

    const targetGroundY = Math.max((hFL + hFR + hRL + hRR) * 0.25, centerY - 0.12);
    if (this.pos.y > targetGroundY + 0.12) {
      this.verticalVel -= 21 * dt;
      this.pos.y += this.verticalVel * dt;
      if (this.pos.y <= targetGroundY) {
        this.pos.y = targetGroundY;
        this.verticalVel = -this.verticalVel * 0.25;
      }
    } else {
      const springF = (targetGroundY - this.pos.y) * 68 - this.verticalVel * 9.5;
      this.verticalVel += springF * dt;
      this.pos.y = clamp(this.pos.y + this.verticalVel * dt, targetGroundY - 0.28, targetGroundY + 0.55);
    }

    const frontY = (hFL + hFR) * 0.5;
    const rearY = (hRL + hRR) * 0.5;
    const leftY = (hFL + hRL) * 0.5;
    const rightY = (hFR + hRR) * 0.5;

    const targetPitch = clamp((Math.atan2(rearY - frontY, 2.7) * 180) / Math.PI, -40, 40);
    const targetRoll = clamp(
      ((Math.atan2(rightY - leftY, 2.16) * 180) / Math.PI) * JEEP_CLIMB_CONFIG.rollBodyScale,
      -34,
      34,
    );

    this.pitchVel += ((targetPitch - this.pitchDeg) * 52 - this.pitchVel * 9.0) * dt;
    this.rollVel += ((targetRoll - this.rollDeg) * 52 - this.rollVel * 9.0) * dt;
    this.pitchDeg += this.pitchVel * dt;
    this.rollDeg += this.rollVel * dt;

    this.wheelSpinDeg += ((this.speed * dt) / WHEEL_RADIUS) * (180 / Math.PI);

    if (Math.abs(this.speed) > 1.8 && this.waterDepth < 0.2) {
      this.dustTimer += dt * (Math.abs(this.speed) / 5.5);
      if (this.dustTimer >= 0.13) {
        this.dustTimer = 0;
        const backX = this.pos.x - afwdX * 1.8 + (Math.random() - 0.5) * 1.2;
        const backZ = this.pos.z - afwdZ * 1.8 + (Math.random() - 0.5) * 1.2;
        this.particles.emitDust(
          backX,
          terrain.sampleHeight(backX, backZ) + 0.2,
          backZ,
          -afwdX * 1.2,
          0.9 + Math.random() * 0.4,
          -afwdZ * 1.2,
          0.42,
          1.25,
          0.65,
        );
      }
    }
  }

  updateVisuals(): void {
    this.entity.setPosition(this.pos);
    this.chassisPivot.setEulerAngles(this.pitchDeg, this.yawDeg, this.rollDeg);

    const chassisRot = this.chassisPivot.getRotation();
    const localOff = new Vec3();
    const localSpinQ = new Quat();

    for (let i = 0; i < 4; i++) {
      const [ox, oz] = WHEEL_OFFSETS[i];
      localOff.set(ox, WHEEL_RADIUS - 0.04, oz);
      chassisRot.transformVector(localOff, this.scratchWheelPos);
      this.scratchWheelPos.add(this.pos);

      const steer = i < 2 ? this.steerAngleDeg : 0;
      localSpinQ.setFromEulerAngles(this.wheelSpinDeg, steer, 0);
      this.scratchWheelQuat.mul2(chassisRot, localSpinQ);
      this.wheelBatcher.updateWheel(this.wheelSlots[i], this.scratchWheelPos, this.scratchWheelQuat);
    }
  }

  getTransform(): { position: Vec3; yaw: number; speedKmh: number } {
    return { position: this.pos, yaw: this.yawDeg, speedKmh: this.speedKmh };
  }

  getCameraConfig(): CameraTargetConfig {
    this.camTarget.set(this.pos.x, this.pos.y + 1.45, this.pos.z);
    return {
      target: this.camTarget,
      distance: 10.6,
      height: 1.35,
      pitchDeg: 17,
      fovBoost: 8,
      speedPullback: 2.0,
      followYawDeg: this.yawDeg,
      signedSpeedMs: this.speed,
      throttleInput: this.lastThrottle,
      steerInput: this.lastSteer,
      mode: 'vehicle',
      freezeAutoFollow: false,
    };
  }

  getHudState(): VehicleHudState {
    const brakeTag = this.parkingBrake ? ' • [BRAKE ON]' : '';
    return {
      id: this.id,
      label: this.label,
      speedKmh: this.speedKmh,
      loadPercent: null,
      loadLabel: this.parkingBrake ? '4WD Brake On' : '4WD High Torque',
      hint: `WASD 4x4 drive • Space/B brake${brakeTag} • F exit • R bank/upright`,
    };
  }

  serialize(): VehicleSaveData {
    return {
      x: this.pos.x,
      y: this.pos.y,
      z: this.pos.z,
      yaw: this.yawDeg,
      extra: {
        parkingBrake: this.parkingBrake,
      },
    };
  }

  restore(data: VehicleSaveData): void {
    this.pos.set(data.x, data.y, data.z);
    this.yawDeg = data.yaw;
    this.parkingBrake = Boolean(data.extra?.parkingBrake);
    this.speed = 0;
    this.updateVisuals();
  }
}
