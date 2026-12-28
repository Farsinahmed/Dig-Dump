import {
  BoxGeometry,
  CylinderGeometry,
  Entity,
  GraphicsDevice,
  MeshInstance,
  Quat,
  RoundedBoxGeometry,
  StandardMaterial,
  Vec3,
} from 'playcanvas';
import { PALETTE, hexColor } from '../core/palette';
import { ToonMaterialFactory } from '../core/toonMaterial';
import type { ProceduralTextureBank } from '../core/textureAtlas';
import { mergeGeometries, trsMatrix, type GeometryPart } from '../core/geometryBuilder';
import type { ParticlePool } from '../core/particlePool';
import type { TerrainSurface, ProtectedFootprint } from '../world/terrainTypes';
import type { CollisionWorld, DynamicVehicleCollider } from '../world/collisionWorld';
import type { WheelBatcher } from './wheelBatcher';
import {
  computeTiltedWheelHubOffsetY,
  setSlopeRotationQuat,
  solveGroundSuspensionStep,
  type GroundContactDebugPoint,
  type GroundSuspensionState,
  type HullClearanceSpec,
  type WheelContactSpec,
} from './groundSuspension';
import {
  BIKE_CONFIGS,
  BIKE_FALL_CONFIG,
  getBikeConfigById,
  type BikeConfig,
  type BikeVariantId,
} from './bikeConfigs';
import {
  GRAVITY_VECTOR_Y,
  VEHICLE_PHYSICS_CONFIG,
  computeLongitudinalSlopeStep,
} from './physicsConfig';
import type {
  BoardingMountInfo,
  CameraTargetConfig,
  ControlInput,
  IVehicle,
  VehicleHudState,
  VehicleSaveData,
} from './types';
import {
  VehicleLampRig,
  computeAimedHeadlightPose,
  computeVehicleForwardAndUp,
  cycleLightMode,
  localOffsetToWorld,
  type LightMode,
  type VehicleLightingState,
} from './vehicleLighting';

const WHEEL_RADIUS = 0.42;
const WHEEL_WIDTH = 0.24;
const WHEEL_BASE_HALF = 0.85;
const GRAVITY = GRAVITY_VECTOR_Y;
const BIKE_WHEEL_SPECS: readonly WheelContactSpec[] = [
  { localX: 0, localZ: -WHEEL_BASE_HALF, radius: WHEEL_RADIUS, halfWidth: WHEEL_WIDTH * 0.5, isFront: false },
  { localX: 0, localZ: WHEEL_BASE_HALF, radius: WHEEL_RADIUS, halfWidth: WHEEL_WIDTH * 0.5, isFront: true },
];
const BIKE_HULL_POINTS: readonly HullClearanceSpec[] = [
  { localX: 0, localZ: 0, clearanceM: 0.28 },
];
const bikeQuatScratch = new Quat();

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
 * Features single-rider seat sync (no duplicate ghost rider), 2-wheel height sampling,
 * sand traction, suspension landing compression, crash reaction, and swept anti-tunneling collision.
 */
export class DirtBike implements IVehicle {
  readonly id = 'dirtBike' as const;
  readonly label = 'Dirt Bike';

  readonly entity: Entity;
  private readonly bikePivot: Entity;
  private readonly seatAnchor: Entity;
  private readonly frameMat: StandardMaterial;

  private readonly wheelSlots: [number, number];
  private wheelSpinDeg = 0;
  private steerVisualDeg = 0;

  private configIndex = 0;
  private config: BikeConfig = BIKE_CONFIGS[0];

  private readonly pos = new Vec3(-10.2, 0, -12.6);
  private yawDeg = 90;
  private paintColorHex: string | null = null;
  private speed = 0;
  private lastThrottle = 0;
  private lastSteer = 0;
  private verticalVel = 0;
  private grounded = true;
  private pitchDeg = 0;
  private airPitchOffsetDeg = 0;
  private wheelieDeg = 0;
  private leanDeg = 0;
  private suspensionSquat = 0;
  private suspensionVel = 0;

  private crashedDown = false;
  private crashRollDeg = 0;
  private crashRollTarget = 84;
  private crashSpinRate = 0;
  private crashSlideVx = 0;
  private crashSlideVz = 0;
  private wheelSpinFactor = 0;
  private engineStrainFactor = 0;
  private seatedRiderPresent = false;
  private crashEjectEvent: {
    x: number;
    y: number;
    z: number;
    vx: number;
    vy: number;
    vz: number;
    yawDeg: number;
  } | null = null;
  private dustTimer = 0;
  private waterDepth = 0;
  private stalledInWater = false;
  private jumpCooldown = 0;
  private recentRampVy = 0;
  private parkingBrake = false;
  private isBraking = false;
  private lightMode: LightMode = 'off';
  private nearStand = false;
  private readonly lampRig: VehicleLampRig;

  private readonly standPos: Vec3;
  private readonly camTarget = new Vec3();
  private readonly normalScratch = new Vec3();
  private readonly scratchWheelPos = new Vec3();
  private readonly scratchWheelQuat = new Quat();
  private readonly mountEntryScratch = new Vec3();
  private readonly mountSeatScratch = new Vec3();
  private readonly particles: ParticlePool | null;
  private readonly wheelBatcher: WheelBatcher | null;
  private readonly suspState: GroundSuspensionState = {
    posY: 0,
    verticalVel: 0,
    pitchDeg: 0,
    rollDeg: 0,
    pitchVel: 0,
    rollVel: 0,
    grounded: true,
    wheelGroundY: [0, 0],
    wheelBottomY: [0, 0],
    wheelCompressionM: [0, 0],
    wheelContacts: [],
  };

  constructor(
    device: GraphicsDevice | null,
    materials: ToonMaterialFactory | null,
    terrain: TerrainSurface,
    particles: ParticlePool | null,
    wheelBatcher: WheelBatcher | null,
    bikeStandPos: Vec3,
    textures?: ProceduralTextureBank,
  ) {
    this.particles = particles;
    this.wheelBatcher = wheelBatcher;
    this.standPos = bikeStandPos.clone();

    this.entity = new Entity('DirtBikeRoot');
    this.bikePivot = new Entity('DirtBikePivot');
    this.entity.addChild(this.bikePivot);

    this.seatAnchor = new Entity('DirtBikeSeatAnchor');
    this.seatAnchor.setLocalPosition(0, 0.78, -0.18);
    this.bikePivot.addChild(this.seatAnchor);

    // Paintable bike plastics material with panel seams & decals
    this.frameMat = new StandardMaterial();
    if (materials) {
      const baseToon = materials.getToonMaterial({
        color: this.config.colorHex,
        diffuseMap: textures?.vehicleAtlas,
        gloss: 0.3,
        keyTag: textures ? 'bike-atlas-base' : 'bike-base',
      });
      this.frameMat.copy(baseToon);
      this.frameMat.diffuse = hexColor(this.config.colorHex);
      this.frameMat.update();
    }

    const frameParts: GeometryPart[] = [
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.22, 0.2, 0.56), radius: 0.08 }),
        transform: trsMatrix(0, 0.88, 0.12),
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.14, 0.06, 0.34), radius: 0.03 }),
        transform: trsMatrix(0, 0.86, 0.82, -16, 0, 0),
        atlasTile: [1, 1, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.15, 0.06, 0.38), radius: 0.03 }),
        transform: trsMatrix(0, 0.96, -0.68, 16, 0, 0),
        atlasTile: [1, 1, 2, 2],
      },
    ];
    if (device && materials) {
      const frameEntity = new Entity('DirtBikeFairing');
      frameEntity.addComponent('render', {
        meshInstances: [new MeshInstance(mergeGeometries(device, frameParts, false), this.frameMat)],
        castShadows: true,
        receiveShadows: true,
      });
      this.bikePivot.addChild(frameEntity);
    }

    const vertexMat = materials
      ? materials.getToonMaterial({
          color: '#FFFFFF',
          vertexColors: true,
          diffuseMap: textures?.vehicleAtlas,
          gloss: 0.25,
          keyTag: textures ? 'veh-atlas-metal' : 'notex',
        })
      : null;
    const trimParts: GeometryPart[] = [
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.19, 0.22, 0.32), radius: 0.06 }),
        transform: trsMatrix(0, 0.58, 0),
        colorHex: PALETTE.tyreRubber,
        atlasTile: [0, 1, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.17, 0.09, 0.42), radius: 0.04 }),
        transform: trsMatrix(0, 1.02, -0.18),
        colorHex: PALETTE.tyreRubber,
        atlasTile: [1, 0, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.05, height: 0.9, capSegments: 8 }),
        transform: trsMatrix(-0.12, 0.82, 0.68, -22, 0, 0),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 1, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.05, height: 0.9, capSegments: 8 }),
        transform: trsMatrix(0.12, 0.82, 0.68, -22, 0, 0),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 1, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.045, height: 0.72, capSegments: 8 }),
        transform: trsMatrix(0, 1.24, 0.52, 0, 0, 90),
        colorHex: PALETTE.tyreRubber,
        atlasTile: [0, 1, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.055, height: 0.72, capSegments: 8 }),
        transform: trsMatrix(0.18, 0.66, -0.58, 76, 0, 0),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 1, 2, 2],
      },
    ];
    const trimEntity = new Entity('DirtBikeHardware');
    if (device && vertexMat) {
      trimEntity.addComponent('render', {
        meshInstances: [new MeshInstance(mergeGeometries(device, trimParts, true), vertexMat)],
        castShadows: false,
        receiveShadows: true,
      });
    }
    this.bikePivot.addChild(trimEntity);

    // Glowing front headlight lens + red rear tail/brake light
    this.lampRig = new VehicleLampRig(device ?? undefined, this.bikePivot, 'DirtBike', {
      headlightParts: [
        {
          geometry: new CylinderGeometry({ radius: 0.1, height: 0.06, capSegments: 10 }),
          transform: trsMatrix(0, 1.12, 0.68, 90, 0, 0),
        },
      ],
      tailBrakeParts: [
        {
          geometry: new BoxGeometry({ halfExtents: new Vec3(0.08, 0.045, 0.03) }),
          transform: trsMatrix(0, 0.94, -0.78, -12, 0, 0),
        },
      ],
      cheapBeamStartZ: 0.72,
      cheapBeamReach: 11.5,
      cheapBeamStartHalfW: 0.45,
      cheapBeamEndHalfW: 2.2,
    });

    this.wheelSlots = this.wheelBatcher
      ? [
          this.wheelBatcher.allocateSlot(WHEEL_RADIUS, WHEEL_WIDTH),
          this.wheelBatcher.allocateSlot(WHEEL_RADIUS, WHEEL_WIDTH),
        ]
      : [-1, -1];

    this.pos.y = terrain.sampleHeight(this.pos.x, this.pos.z);
    this.suspState.posY = this.pos.y;
    this.suspState.wheelBottomY[0] = this.pos.y;
    this.suspState.wheelBottomY[1] = this.pos.y;
    this.suspState.wheelGroundY[0] = this.pos.y;
    this.suspState.wheelGroundY[1] = this.pos.y;
    this.updateVisuals();
  }

  getGroundContacts(): readonly GroundContactDebugPoint[] {
    return this.suspState.wheelContacts;
  }

  getLightMode(): LightMode {
    return this.lightMode;
  }

  setLightMode(mode: LightMode): void {
    this.lightMode = mode;
    this.lampRig.update(mode, this.isBraking, mode !== 'off', 0.5);
  }

  cycleLightMode(): LightMode {
    this.lightMode = cycleLightMode(this.lightMode);
    return this.lightMode;
  }

  getHeadlightPose(): VehicleLightingState {
    const tilt = this.lightMode === 'dim' ? 12.5 : 8.0;
    const { forward, up } = computeVehicleForwardAndUp(
      this.yawDeg,
      this.pitchDeg,
      this.leanDeg + this.crashRollDeg,
    );
    const origin = localOffsetToWorld(
      this.pos,
      this.yawDeg,
      this.pitchDeg,
      this.leanDeg + this.crashRollDeg,
      0,
      1.15,
      0.7,
    );
    const aimed = computeAimedHeadlightPose(origin, forward, up, tilt);
    return {
      origin: aimed.origin,
      forward: aimed.beamDir,
      braking: this.isBraking,
      lightsOn: this.lightMode !== 'off',
      lightMode: this.lightMode,
      beamProfile:
        this.lightMode === 'bright'
          ? { range: 46, innerConeDeg: 12, outerConeDeg: 28, intensityMult: 1.45, cheapReach: 17, cheapHalfW: 2.3 }
          : { range: 22, innerConeDeg: 18, outerConeDeg: 38, intensityMult: 0.7, cheapReach: 9.5, cheapHalfW: 1.9 },
    };
  }

  updateLights(mode: LightMode, isRealLightActive: boolean, ambientBeamStrength: number): void {
    this.lightMode = mode;
    this.lampRig.update(mode, this.isBraking, isRealLightActive, ambientBeamStrength);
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
    this.frameMat.diffuse = hexColor(this.paintColorHex ?? this.config.colorHex);
    this.frameMat.update();
  }

  getPaintColor(): string | null {
    return this.paintColorHex;
  }

  setPaintColor(hex: string | null): void {
    this.paintColorHex = hex;
    this.frameMat.diffuse = hexColor(hex ?? this.config.colorHex);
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

  isStalledInWater(): boolean {
    return this.stalledInWater;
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
    toneScale: number;
    loadStrain: number;
    signedSpeed: number;
    throttle: number;
  } {
    const toneScale =
      this.config.id === 'motocross' ? 1.15 : this.config.id === 'trail' ? 0.88 : 1.0;
    const climbStrain = this.pitchDeg < -6 ? clamp(Math.abs(this.pitchDeg) / 28, 0, 1) : 0;
    return {
      toneScale,
      loadStrain: clamp(Math.max(this.engineStrainFactor, climbStrain * 0.75) + this.waterDepth * 0.6, 0, 1),
      signedSpeed: this.speed + this.wheelSpinFactor * 6,
      throttle: this.lastThrottle,
    };
  }

  getTotalMassKg(): number {
    return (
      VEHICLE_PHYSICS_CONFIG.dirtBike.baseMassKg +
      (this.seatedRiderPresent ? VEHICLE_PHYSICS_CONFIG.player.baseMassKg : 0)
    );
  }

  getHorizontalVelocity(): { vx: number; vz: number } {
    if (this.crashedDown && Math.hypot(this.crashSlideVx, this.crashSlideVz) > 0.05) {
      return { vx: this.crashSlideVx, vz: this.crashSlideVz };
    }
    const yRad = (this.yawDeg * Math.PI) / 180;
    return { vx: Math.sin(yRad) * this.speed, vz: Math.cos(yRad) * this.speed };
  }

  applyDepenetration(dx: number, dz: number): void {
    this.pos.x += dx;
    this.pos.z += dz;
  }

  applyMomentumImpulse(
    dvx: number,
    dvz: number,
    impactSpeedMs: number,
    hitterMassKg: number,
  ): void {
    const dvMag = Math.hypot(dvx, dvz);
    if (dvMag < 0.05) return;

    const yRad = (this.yawDeg * Math.PI) / 180;
    const fwdX = Math.sin(yRad);
    const fwdZ = Math.cos(yRad);

    if (hitterMassKg >= 600 && (dvMag >= 3.2 || impactSpeedMs >= 4.2)) {
      const throwSpeed = Math.min(18, Math.max(dvMag * 1.15, 6.2));
      const nx = dvx / dvMag;
      const nz = dvz / dvMag;
      this.crashedDown = true;
      this.crashRollTarget = 84;
      this.crashSpinRate = 115;
      this.crashSlideVx = nx * throwSpeed;
      this.crashSlideVz = nz * throwSpeed;
      this.speed = (fwdX * nx + fwdZ * nz) * throwSpeed;
      this.verticalVel = clamp(throwSpeed * 0.18, 0.5, 2.2);
      if (this.seatedRiderPresent) {
        this.crashEjectEvent = {
          x: this.pos.x,
          y: this.pos.y + 0.95,
          z: this.pos.z,
          vx: nx * Math.max(4.5, throwSpeed * 0.72),
          vy: 3.4,
          vz: nz * Math.max(4.5, throwSpeed * 0.72),
          yawDeg: this.yawDeg,
        };
      }
      return;
    }

    this.speed = clamp(this.speed + dvx * fwdX + dvz * fwdZ, -16, 20);
  }

  getBoardingMountInfo(terrain: TerrainSurface): BoardingMountInfo {
    const yawRad = (this.yawDeg * Math.PI) / 180;
    const rightX = Math.cos(yawRad);
    const rightZ = -Math.sin(yawRad);
    const b = terrain.halfSize - 6;
    const ex = clamp(this.pos.x - rightX * 1.18, -b, b);
    const ez = clamp(this.pos.z - rightZ * 1.18, -b, b);
    this.mountEntryScratch.set(ex, terrain.sampleHeight(ex, ez), ez);
    this.mountSeatScratch.copy(this.seatAnchor.getPosition());
    return {
      entryPos: this.mountEntryScratch,
      seatPos: this.mountSeatScratch,
      seatYawDeg: this.yawDeg,
      seatPitchDeg: this.pitchDeg,
      seatRollDeg: this.leanDeg + this.crashRollDeg,
      pose: 'bike',
      seatNode: this.seatAnchor,
    };
  }

  getCollider(): ProtectedFootprint {
    return {
      kind: 'circle',
      x: this.pos.x,
      z: this.pos.z,
      radius: 1.4,
    };
  }

  getDynamicColliders(): readonly DynamicVehicleCollider[] {
    return [
      {
        id: this.id,
        footprint: {
          kind: 'circle',
          x: this.pos.x,
          z: this.pos.z,
          radius: 0.95,
        },
        minY: this.pos.y,
        maxY: this.pos.y + 1.65,
        tag: 'dirt-bike',
      },
    ];
  }

  enter(): void {
    this.seatedRiderPresent = true;
    // WorkerPlayer sits visually via VehicleManager + seatAnchor; stand bike upright on mount
    if (this.crashedDown) {
      this.crashedDown = false;
      this.crashRollDeg = 0;
      this.crashSpinRate = 0;
      this.crashSlideVx = 0;
      this.crashSlideVz = 0;
    }
  }

  exit(): void {
    this.seatedRiderPresent = false;
    this.speed *= 0.2;
    this.leanDeg = 0;
    this.wheelieDeg = 0;
  }

  consumeCrashEvent(): {
    x: number;
    y: number;
    z: number;
    vx: number;
    vy: number;
    vz: number;
    yawDeg: number;
  } | null {
    const ev = this.crashEjectEvent;
    this.crashEjectEvent = null;
    return ev;
  }

  isCrashedDown(): boolean {
    return this.crashedDown;
  }

  private triggerCrash(ejectSpeed: number, rollSign = 1): void {
    if (this.crashedDown) return;
    const yawRad = (this.yawDeg * Math.PI) / 180;
    const fwdX = Math.sin(yawRad);
    const fwdZ = Math.cos(yawRad);
    const rightX = Math.cos(yawRad);
    const rightZ = -Math.sin(yawRad);

    this.crashedDown = true;
    this.crashRollTarget = 84 * (rollSign >= 0 ? 1 : -1);
    this.crashSpinRate = (this.lastSteer >= 0 ? 1 : -1) * Math.min(180, 75 + ejectSpeed * 6);
    this.speed = clamp(ejectSpeed * 0.45, -6, 9);
    this.verticalVel = 0;
    this.grounded = true;
    this.airPitchOffsetDeg = 0;
    this.wheelieDeg = 0;

    this.crashEjectEvent = {
      x: this.pos.x,
      y: this.pos.y + 0.95,
      z: this.pos.z,
      vx: fwdX * Math.max(4.5, ejectSpeed * 0.65) + rightX * rollSign * 1.4,
      vy: Math.max(4.2, Math.min(8.5, ejectSpeed * 0.36)),
      vz: fwdZ * Math.max(4.5, ejectSpeed * 0.65) + rightZ * rollSign * 1.4,
      yawDeg: this.yawDeg,
    };

    this.particles?.emitDust(this.pos.x, this.pos.y + 0.5, this.pos.z, 0, 1.8, 0, 0.6, 1.6, 0.8);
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
    this.verticalVel = 0;
    this.grounded = true;
    this.stalledInWater = false;
    this.waterDepth = 0;
    this.airPitchOffsetDeg = 0;
    this.wheelieDeg = 0;
    this.leanDeg = 0;
    this.crashedDown = false;
    this.crashRollDeg = 0;
    this.crashSpinRate = 0;
    this.crashEjectEvent = null;
    this.suspensionSquat = 0;
    this.suspensionVel = 0;
    this.suspState.posY = this.pos.y;
    this.suspState.wheelBottomY[0] = this.pos.y;
    this.suspState.wheelBottomY[1] = this.pos.y;
    this.suspState.wheelGroundY[0] = this.pos.y;
    this.suspState.wheelGroundY[1] = this.pos.y;
    this.updateVisuals();
  }

  passiveUpdate(
    dt: number,
    terrain: TerrainSurface,
    collision: CollisionWorld,
    otherVehicles: readonly DynamicVehicleCollider[],
  ): void {
    this.stepPhysics(dt, 0, 0, false, false, false, terrain, collision, otherVehicles, true);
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
      input.jumpJustPressed,
      input.bikeVariantJustPressed,
      input.resetJustPressed,
      terrain,
      collision,
      otherVehicles,
      false,
    );
  }

  private stepPhysics(
    dt: number,
    throttle: number,
    steer: number,
    jumpJustPressed: boolean,
    bikeVariantJustPressed: boolean,
    resetJustPressed: boolean,
    terrain: TerrainSurface,
    collision: CollisionWorld,
    otherVehicles: readonly DynamicVehicleCollider[],
    passive: boolean,
  ): void {
    this.isBraking =
      this.parkingBrake ||
      (!passive &&
        ((throttle < -0.15 && this.speed > 0.35) || (throttle > 0.15 && this.speed < -0.35)));
    this.nearStand =
      Math.hypot(this.pos.x - this.standPos.x, this.pos.z - this.standPos.z) <= 8.5;

    if (!passive && bikeVariantJustPressed && this.nearStand) {
      this.cycleVariant();
    }
    if (this.jumpCooldown > 0) {
      this.jumpCooldown = Math.max(0, this.jumpCooldown - dt);
    }

    const water = terrain.sampleWaterState?.(this.pos.x, this.pos.z);
    if (water) {
      this.waterDepth = water.depth;
    }
    if (this.waterDepth > 0.72) {
      this.stalledInWater = true;
    } else if (this.waterDepth < 0.12 && (!passive && resetJustPressed)) {
      this.stalledInWater = false;
    } else if (this.waterDepth < 0.08 && Math.abs(throttle) < 0.1) {
      // Auto-dry once pushed/rolled out onto bank
      this.stalledInWater = false;
    }

    // Spring-damper suspension rebound
    const springF = -this.suspensionSquat * 78 - this.suspensionVel * 12;
    this.suspensionVel += springF * dt;
    this.suspensionSquat = clamp(this.suspensionSquat + this.suspensionVel * dt, -0.24, 0.08);

    // Bike tumbles and slides cleanly (supports directional throw from truck collision) before friction stops it
    if (this.crashedDown) {
      this.crashRollDeg = moveToward(this.crashRollDeg, this.crashRollTarget, 310 * dt);
      this.yawDeg += this.crashSpinRate * dt;
      this.crashSpinRate *= Math.exp(-3.6 * dt);

      const yRad = (this.yawDeg * Math.PI) / 180;
      const fwdX = Math.sin(yRad);
      const fwdZ = Math.cos(yRad);
      terrain.sampleNormal(this.pos.x, this.pos.z, this.normalScratch);
      const slideSlope = (this.normalScratch.x * fwdX + this.normalScratch.z * fwdZ) * 9.5;
      this.speed = moveToward(this.speed + slideSlope * dt, 0, (4.8 + this.waterDepth * 3.5) * dt);

      if (Math.hypot(this.crashSlideVx, this.crashSlideVz) < 0.08 && Math.abs(this.speed) > 0.1) {
        this.crashSlideVx = fwdX * this.speed;
        this.crashSlideVz = fwdZ * this.speed;
      }
      const dragDecay = Math.exp(-(2.4 + this.waterDepth * 2.2) * dt);
      this.crashSlideVx = (this.crashSlideVx + this.normalScratch.x * 2.2 * dt) * dragDecay;
      this.crashSlideVz = (this.crashSlideVz + this.normalScratch.z * 2.2 * dt) * dragDecay;

      let svx = this.crashSlideVx;
      let svz = this.crashSlideVz;
      if (water && water.depth > 0.15 && water.flowSpeed > 0.05) {
        svx += water.flowX * water.flowSpeed * 0.8;
        svz += water.flowZ * water.flowSpeed * 0.8;
      }
      if (Math.hypot(svx, svz) > 0.08) {
        const res = collision.resolveSweptCircleMotion(
          this.pos.x,
          this.pos.z,
          this.pos.x + svx * dt,
          this.pos.z + svz * dt,
          0.95,
          svx,
          svz,
          otherVehicles,
          this.id,
          this.pos.y,
          this.pos.y + 1.1,
        );
        this.pos.x = res.x;
        this.pos.z = res.z;
        if (res.collided) {
          this.crashSlideVx *= -0.25;
          this.crashSlideVz *= -0.25;
          this.speed *= -0.25;
        }
      }
      if (this.verticalVel !== 0 || this.pos.y > terrain.sampleHeight(this.pos.x, this.pos.z) + 0.28) {
        this.verticalVel += GRAVITY * dt;
        this.pos.y += this.verticalVel * dt;
        const groundBase = terrain.sampleHeight(this.pos.x, this.pos.z) + 0.26;
        if (this.pos.y <= groundBase) {
          this.pos.y = groundBase;
          this.verticalVel = 0;
        }
      } else {
        this.pos.y = terrain.sampleHeight(this.pos.x, this.pos.z) + 0.26;
      }
      this.pitchDeg *= Math.exp(-6 * dt);
      this.leanDeg *= Math.exp(-6 * dt);
      return;
    }

    const cfg = this.config;
    const activeThrottle = passive || this.stalledInWater ? 0 : throttle;
    this.lastThrottle = activeThrottle;
    this.lastSteer = passive ? 0 : steer;
    if (!passive) {
      this.steerVisualDeg += (-steer * 26 - this.steerVisualDeg) * (1 - Math.exp(-14 * dt));
    }

    const looseDepth = terrain.sampleLooseDepth(this.pos.x, this.pos.z);
    const waterSlow = 1 / (1 + this.waterDepth * 1.15);
    const weatherGrip = terrain.getWeatherGripFactor?.() ?? 1.0;
    const sandGrip =
      clamp(1 - looseDepth * 0.2 * (1.2 - cfg.slopeSpeedRetention), 0.68, 1.0) *
      waterSlow *
      (0.65 + 0.35 * weatherGrip);

    if (this.grounded) {
      const yawRadG = (this.yawDeg * Math.PI) / 180;
      collision.queryGroundSurface(
        terrain,
        this.pos.x,
        this.pos.z,
        this.pos.y,
        BIKE_FALL_CONFIG.maxMediumClimbStepM,
        this.normalScratch,
      );
      const downhillFwd =
        this.normalScratch.x * Math.sin(yawRadG) + this.normalScratch.z * Math.cos(yawRadG);
      const variantGrip = cfg.id === 'trail' ? 1.05 : cfg.id === 'motocross' ? 0.92 : 0.96;
      const variantPowerW = cfg.id === 'motocross' ? 54_000 : cfg.id === 'trail' ? 48_000 : 45_000;
      const slopeStep = computeLongitudinalSlopeStep({
        profile: VEHICLE_PHYSICS_CONFIG.dirtBike,
        totalMassKg: this.getTotalMassKg(),
        currentSpeedMs: this.speed,
        throttle: activeThrottle,
        maxFwdSpeedMs: cfg.topSpeed,
        maxRevSpeedMs: 6.5,
        downhillFwd,
        normalY: this.normalScratch.y,
        surfaceGripMul: weatherGrip,
        waterDepth: this.waterDepth,
        looseDepth,
        parkingBrake: this.parkingBrake,
        footBrake: false,
        dt,
        gripMuOverride: variantGrip,
        enginePowerWOverride: variantPowerW,
      });
      this.speed = slopeStep.nextSpeedMs;
      this.wheelSpinFactor = slopeStep.wheelSpin;
      this.engineStrainFactor = slopeStep.engineStrain;

      if (!passive && Math.abs(this.speed) > 0.4 && Math.abs(steer) > 0.04) {
        const steerScale = clamp(Math.abs(this.speed) / 6.0, 0.35, 1.0);
        const dirSign = this.speed >= 0 ? 1 : -1;
        this.yawDeg -= steer * cfg.steerRateDeg * steerScale * sandGrip * dirSign * dt;
      }

      const targetLean =
        !passive
          ? steer * cfg.maxLeanDeg * clamp(Math.abs(this.speed) / (cfg.topSpeed * 0.65), 0, 1)
          : 0;
      this.leanDeg += (targetLean - this.leanDeg) * (1 - Math.exp(-11 * dt));

      const wheelieTarget =
        activeThrottle > 0.6 && this.speed > 2 && this.speed < cfg.topSpeed * 0.72 ? -cfg.wheelieDeg : 0;
      this.wheelieDeg += (wheelieTarget - this.wheelieDeg) * (1 - Math.exp(-8 * dt));
    } else {
      this.airPitchOffsetDeg = clamp(
        this.airPitchOffsetDeg + activeThrottle * cfg.airPitchRateDeg * dt,
        -88,
        88,
      );
      if (!passive) {
        this.yawDeg -= steer * 45 * dt;
        this.leanDeg += (-steer * 14 - this.leanDeg) * (1 - Math.exp(-6 * dt));
      }
      this.wheelieDeg += (0 - this.wheelieDeg) * (1 - Math.exp(-6 * dt));
    }

    const yawRad = (this.yawDeg * Math.PI) / 180;
    const fwdX = Math.sin(yawRad);
    const fwdZ = Math.cos(yawRad);
    let vx = fwdX * this.speed;
    let vz = fwdZ * this.speed;

    if (water && water.depth > 0.12 && water.flowSpeed > 0.05) {
      const flowWeight = clamp(water.depth * 0.9, 0, 1.0) * (this.parkingBrake ? 0.35 : 1.0);
      vx += water.flowX * water.flowSpeed * flowWeight;
      vz += water.flowZ * water.flowSpeed * flowWeight;
    }

    // Steep cliff climb clamp
    const nextX = this.pos.x + vx * dt;
    const nextZ = this.pos.z + vz * dt;
    const nextGround = collision.queryGroundSurface(
      terrain,
      nextX,
      nextZ,
      this.pos.y,
      BIKE_FALL_CONFIG.maxMediumClimbStepM,
      this.normalScratch,
    );
    const nextY = nextGround.height;

    if (
      this.grounded &&
      this.normalScratch.y < cfg.minClimbNormalY &&
      nextY > this.pos.y + 0.12
    ) {
      this.speed *= 0.42;
    }

    // Swept collision + 2-wheel non-sinking suspension substeps
    const preHitSpeed = Math.abs(this.speed);
    const hasClimbThrottle =
      !passive && (Math.abs(activeThrottle) > 0.25 || preHitSpeed > 4.2);
    const climbLimitM = hasClimbThrottle
      ? BIKE_FALL_CONFIG.maxMediumClimbStepM
      : BIKE_FALL_CONFIG.smallBumpStepM;

    const travelDist = Math.hypot(vx, vz) * dt + Math.abs(this.verticalVel) * dt;
    const substeps = Math.min(6, Math.max(1, Math.ceil(travelDist / 0.35)));
    const subDt = dt / substeps;

    const sampleBikeGround = (wx: number, wz: number, refY: number) =>
      collision.queryGroundSurface(terrain, wx, wz, refY, climbLimitM).height;

    this.suspState.posY = this.pos.y;
    this.suspState.verticalVel = this.verticalVel;
    this.suspState.pitchDeg = this.pitchDeg;
    this.suspState.rollDeg = 0;
    this.suspState.pitchVel = 0;
    this.suspState.rollVel = 0;

    let frontY = this.pos.y;
    let rearY = this.pos.y;
    let wheelGroundY = this.pos.y;
    let terrainPitchDeg = 0;

    for (let s = 0; s < substeps; s++) {
      const prevX = this.pos.x;
      const prevZ = this.pos.z;
      const res = collision.resolveSweptCircleMotion(
        prevX,
        prevZ,
        prevX + vx * subDt,
        prevZ + vz * subDt,
        0.88,
        vx,
        vz,
        otherVehicles,
        this.id,
        this.pos.y,
        this.pos.y + 1.65,
        { vehicleY: this.pos.y, maxStepM: climbLimitM },
      );
      this.pos.x = res.x;
      this.pos.z = res.z;
      if (res.collided) {
        const hitDot = Math.abs(fwdX * res.normalX + fwdZ * res.normalZ);
        const isHeadOn = hitDot >= BIKE_FALL_CONFIG.headOnImpactDotMin;
        if (
          !passive &&
          isHeadOn &&
          preHitSpeed >= BIKE_FALL_CONFIG.minHardImpactSpeedMs &&
          preHitSpeed >= BIKE_FALL_CONFIG.lowSpeedBumpImmuneMs
        ) {
          this.triggerCrash(preHitSpeed, this.lastSteer >= 0 ? 1 : -1);
          return;
        }
        const keepFrac = isHeadOn ? 0.24 : clamp(1 - hitDot * 0.48, 0.55, 0.92);
        this.speed *= keepFrac;
        vx = fwdX * this.speed;
        vz = fwdZ * this.speed;
        if (!isHeadOn && Math.abs(this.speed) > 1.2) {
          const cross = fwdX * res.normalZ - fwdZ * res.normalX;
          this.yawDeg += Math.sign(cross || 1) * 18 * subDt;
        }
      }

      solveGroundSuspensionStep(
        subDt,
        this.pos.x,
        this.pos.z,
        this.yawDeg,
        BIKE_WHEEL_SPECS,
        BIKE_HULL_POINTS,
        {
          wheelbaseM: WHEEL_BASE_HALF * 2,
          trackWidthM: 0.6,
          maxCompressionM: 0.2,
          maxDroopM: 0.22,
          cargoSagM: 0,
          pitchClampDeg: 55,
          rollClampDeg: 1,
          springK: 88,
          damperC: 11,
          rotSpringK: 64,
          rotDamperC: 9.5,
          gravity: GRAVITY,
          allowAirborne: true,
        },
        this.suspState,
        sampleBikeGround,
      );

      rearY = this.suspState.wheelGroundY[0];
      frontY = this.suspState.wheelGroundY[1];
      const bellyY = sampleBikeGround(this.pos.x, this.pos.z, this.pos.y);
      terrainPitchDeg = (Math.atan2(rearY - frontY, WHEEL_BASE_HALF * 2) * 180) / Math.PI;
      const curSinPitch = -Math.sin((this.pitchDeg * Math.PI) / 180);
      const minPosForRear = rearY + WHEEL_BASE_HALF * curSinPitch;
      const minPosForFront = frontY - WHEEL_BASE_HALF * curSinPitch;
      const minPosForBelly = bellyY - 0.22;
      wheelGroundY = Math.max(minPosForRear, minPosForFront, minPosForBelly);

      if (this.grounded) {
        const rawSlopeVy = Math.max(0, -Math.sin((terrainPitchDeg * Math.PI) / 180) * this.speed);
        this.recentRampVy = Math.max(rawSlopeVy, this.recentRampVy * Math.exp(-3.2 * subDt));
        if (!passive && jumpJustPressed && s === 0 && this.jumpCooldown <= 0 && !this.stalledInWater) {
          const rampAssist =
            Math.max(rawSlopeVy, this.recentRampVy) * (0.35 + 0.35 * cfg.rampBoost);
          this.verticalVel = cfg.hopSpeed + rampAssist;
          this.grounded = false;
          this.jumpCooldown = 0.2;
          this.airPitchOffsetDeg = -11;
          this.suspensionSquat = 0.065;
          this.suspensionVel = 2.0;
          this.recentRampVy = 0;
        } else if (this.pos.y > wheelGroundY + 0.06) {
          const rampVy = Math.max(rawSlopeVy, this.recentRampVy) * cfg.rampBoost;
          if (this.speed > 5.0 && rampVy > 0.25) {
            this.verticalVel = Math.max(this.verticalVel, rampVy);
            this.airPitchOffsetDeg = -clamp(rampVy * 2.2, 4, 15);
          }
          this.grounded = false;
        }
      }

      if (!this.grounded) {
        this.verticalVel += GRAVITY * subDt;
        this.pos.y += this.verticalVel * subDt;
        const postSinPitch = -Math.sin((this.pitchDeg * Math.PI) / 180);
        const landFloorY = Math.max(
          rearY + WHEEL_BASE_HALF * postSinPitch,
          frontY - WHEEL_BASE_HALF * postSinPitch,
          minPosForBelly,
        );
        if (this.pos.y <= landFloorY) {
          const impactVel = this.verticalVel;
          this.pos.y = landFloorY;
          this.suspState.posY = landFloorY;
          const badLanding = Math.abs(this.airPitchOffsetDeg) > cfg.crashPitchDeg;
          if (
            !passive &&
            ((badLanding && impactVel < BIKE_FALL_CONFIG.badLandingVelMs) ||
              impactVel < BIKE_FALL_CONFIG.hardLandingVelMs)
          ) {
            this.suspensionSquat = -0.22;
            this.triggerCrash(Math.max(Math.abs(this.speed), Math.abs(impactVel)), this.lastSteer >= 0 ? 1 : -1);
            return;
          }
          this.suspensionVel = clamp(impactVel * 0.42, -4.8, -0.9);
          this.verticalVel = 0;
          this.grounded = true;
          this.airPitchOffsetDeg = 0;
          this.jumpCooldown = Math.max(this.jumpCooldown, 0.14);
          this.recentRampVy = 0;
        }
        this.pitchDeg += (terrainPitchDeg + this.airPitchOffsetDeg - this.pitchDeg) * (1 - Math.exp(-9.5 * subDt));
      } else {
        const stepDelta = wheelGroundY - this.pos.y;
        if (stepDelta > 0.04) {
          this.suspensionVel -= Math.min(4.2, stepDelta * 12);
        }
        this.pos.y = wheelGroundY;
        this.verticalVel = 0;
        this.pitchDeg += (terrainPitchDeg + this.wheelieDeg - this.pitchDeg) * (1 - Math.exp(-16 * subDt));
      }
      this.suspState.posY = this.pos.y;
      this.suspState.verticalVel = this.verticalVel;
    }

    // Re-sync final contact bottoms (grounded on surface vs airborne at true wheel bottoms)
    if (this.grounded) {
      const sinPitch = -Math.sin((this.pitchDeg * Math.PI) / 180);
      const rearBot = Math.max(rearY, this.pos.y - WHEEL_BASE_HALF * sinPitch);
      const frontBot = Math.max(frontY, this.pos.y + WHEEL_BASE_HALF * sinPitch);
      this.suspState.wheelBottomY[0] = rearBot;
      this.suspState.wheelBottomY[1] = frontBot;
      if (this.suspState.wheelContacts[0]) {
        this.suspState.wheelContacts[0].y = rearBot;
        this.suspState.wheelContacts[0].grounded = rearBot <= rearY + 0.06;
      }
      if (this.suspState.wheelContacts[1]) {
        this.suspState.wheelContacts[1].y = frontBot;
        this.suspState.wheelContacts[1].grounded = frontBot <= frontY + 0.06;
      }
    } else {
      const sinPitch = -Math.sin((this.pitchDeg * Math.PI) / 180);
      const rearBot = Math.max(rearY, this.pos.y + this.suspensionSquat - WHEEL_BASE_HALF * sinPitch);
      const frontBot = Math.max(frontY, this.pos.y + this.suspensionSquat + WHEEL_BASE_HALF * sinPitch);
      this.suspState.wheelBottomY[0] = rearBot;
      this.suspState.wheelBottomY[1] = frontBot;
      if (this.suspState.wheelContacts[0]) {
        this.suspState.wheelContacts[0].y = rearBot;
        this.suspState.wheelContacts[0].grounded = rearBot <= rearY + 0.06;
      }
      if (this.suspState.wheelContacts[1]) {
        this.suspState.wheelContacts[1].y = frontBot;
        this.suspState.wheelContacts[1].grounded = frontBot <= frontY + 0.06;
      }
    }

    // Rider weight-shift / standing up on pegs when climbing ledges/rocks or jumping
    const climbingEffort = clamp((frontY - rearY) * 1.4, 0, 1);
    const standTarget = !this.grounded ? 1.0 : climbingEffort > 0.2 ? climbingEffort : 0;
    const seatLift = standTarget * 0.22;
    const seatShiftZ = standTarget * 0.16;
    this.seatAnchor.setLocalPosition(0, 0.78 + seatLift, -0.18 + seatShiftZ);
    this.seatAnchor.setLocalEulerAngles(-standTarget * 15, 0, 0);

    this.wheelSpinDeg += (((this.speed + this.wheelSpinFactor * 14) * dt) / WHEEL_RADIUS) * (180 / Math.PI);

    const absSpeed = Math.abs(this.speed);
    if (this.grounded && absSpeed > 2.2 && this.waterDepth < 0.15 && this.particles) {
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
    this.entity.setPosition(this.pos.x, this.pos.y + this.suspensionSquat, this.pos.z);
    setSlopeRotationQuat(
      bikeQuatScratch,
      this.yawDeg,
      this.pitchDeg,
      this.leanDeg + this.crashRollDeg,
    );
    this.bikePivot.setRotation(bikeQuatScratch);

    const bikeRot = bikeQuatScratch;
    const localOff = new Vec3();
    const spinQ = new Quat();

    for (let i = 0; i < 2; i++) {
      const zOff = i === 0 ? -WHEEL_BASE_HALF : WHEEL_BASE_HALF;
      localOff.set(0, 0, zOff);
      bikeRot.transformVector(localOff, this.scratchWheelPos);

      const steer = i === 1 ? this.steerVisualDeg : 0;
      spinQ.setFromEulerAngles(this.wheelSpinDeg, steer, 0);
      this.scratchWheelQuat.mul2(bikeRot, spinQ);

      const hubOffY = computeTiltedWheelHubOffsetY(
        this.scratchWheelQuat,
        WHEEL_RADIUS,
        WHEEL_WIDTH * 0.5,
      );
      const wheelGround = this.grounded
        ? Math.max(
            this.suspState.wheelBottomY[i] ?? this.pos.y,
            this.pos.y + this.suspensionSquat + this.scratchWheelPos.y,
          )
        : this.pos.y + this.suspensionSquat + this.scratchWheelPos.y;
      this.scratchWheelPos.x += this.pos.x;
      this.scratchWheelPos.z += this.pos.z;
      this.scratchWheelPos.y = wheelGround + hubOffY;

      if (this.wheelBatcher && this.wheelSlots[i] >= 0) {
        this.wheelBatcher.updateWheel(this.wheelSlots[i], this.scratchWheelPos, this.scratchWheelQuat);
      }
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
      followYawDeg: this.yawDeg,
      signedSpeedMs: this.speed,
      throttleInput: this.lastThrottle,
      steerInput: this.lastSteer,
      mode: 'vehicle',
      freezeAutoFollow: this.crashedDown,
    };
  }

  getHudState(): VehicleHudState {
    const standHint = this.nearStand ? ' • Q swap bike type' : '';
    const stallWarn = this.stalledInWater ? ' [STALLED IN WATER - R to recover]' : '';
    const brakeTag = this.parkingBrake ? ' [BRAKE ON]' : '';
    return {
      id: this.id,
      label: `${this.config.name}`,
      speedKmh: Math.abs(this.speed) * 3.6,
      loadPercent: null,
      loadLabel: stallWarn ? 'Water Stalled' : brakeTag ? 'Brake On' : null,
      bikeVariantLabel: `${this.config.name} (${this.config.description})`,
      hint: `WASD ride & air pitch • Space hop • B brake${standHint}${stallWarn} • F exit • R bank/upright`,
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
        parkingBrake: this.parkingBrake,
        lightMode: this.lightMode,
        ...(this.paintColorHex ? { paintColor: this.paintColorHex } : {}),
      },
    };
  }

  restore(data: VehicleSaveData): void {
    this.pos.set(data.x, data.y, data.z);
    this.yawDeg = data.yaw;
    if (typeof data.extra?.variant === 'string') {
      this.setVariant(data.extra.variant as BikeVariantId);
    }
    this.parkingBrake = Boolean(data.extra?.parkingBrake);
    const lm = data.extra?.lightMode;
    this.lightMode = lm === 'dim' || lm === 'bright' ? lm : 'off';
    this.setPaintColor(typeof data.extra?.paintColor === 'string' ? data.extra.paintColor : null);
    this.stalledInWater = false;
    this.speed = 0;
    this.verticalVel = 0;
    this.grounded = true;
    this.jumpCooldown = 0;
    this.recentRampVy = 0;
    this.crashedDown = false;
    this.crashRollDeg = 0;
    this.crashSpinRate = 0;
    this.updateVisuals();
  }
}
