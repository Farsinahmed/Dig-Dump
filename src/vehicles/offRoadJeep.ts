import {
  BoxGeometry,
  CylinderGeometry,
  Entity,
  GraphicsDevice,
  MeshInstance,
  Quat,
  RoundedBoxGeometry,
  SphereGeometry,
  Vec3,
} from 'playcanvas';
import { PALETTE } from '../core/palette';
import { ToonMaterialFactory } from '../core/toonMaterial';
import { mergeGeometries, trsMatrix, type GeometryPart } from '../core/geometryBuilder';
import { createPaintableMesh, type PaintableMeshHandle } from '../core/paintSystem';
import type { ProceduralTextureBank } from '../core/textureAtlas';
import type { TerrainSurface, ProtectedFootprint } from '../world/terrainTypes';
import { sampleProceduralForest } from '../world/forestTerrain';
import type { CollisionWorld, DynamicVehicleCollider } from '../world/collisionWorld';
import { ParticlePool } from '../core/particlePool';
import { WheelBatcher } from './wheelBatcher';
import {
  computeTiltedWheelHubOffsetY,
  setSlopeRotationQuat,
  solveGroundSuspensionStep,
  type GroundContactDebugPoint,
  type GroundSuspensionState,
  type HullClearanceSpec,
  type WheelContactSpec,
} from './groundSuspension';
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
import {
  GRAVITY_VECTOR_Y,
  VEHICLE_PHYSICS_CONFIG,
  computeLongitudinalSlopeStep,
} from './physicsConfig';

export const JEEP_CLIMB_CONFIG = {
  smallBumpStepM: 0.56,
  maxMediumClimbStepM: 1.32,
  rollBodyScale: 1.0,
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
const JEEP_WHEEL_SPECS: readonly WheelContactSpec[] = WHEEL_OFFSETS.map(([lx, lz], i) => ({
  localX: lx,
  localZ: lz,
  radius: WHEEL_RADIUS,
  halfWidth: WHEEL_WIDTH * 0.5,
  isFront: i < 2,
}));
const JEEP_HULL_POINTS: readonly HullClearanceSpec[] = [
  { localX: 0, localZ: 2.06, clearanceM: 0.46 },
  { localX: 0, localZ: 0.0, clearanceM: 0.4 },
  { localX: 0, localZ: -1.94, clearanceM: 0.46 },
];

const JEEP_GREEN = '#2E9F4E';
const JEEP_DARK = '#262A30';
const JEEP_WINDSHIELD = '#A7E2FA';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * Four-wheel-drive Off-Road Jeep with long-travel independent spring suspension,
 * strong hill/rock climbing torque, open-top roll-cage + 7-slot grille detail,
 * visible seated driver, 4x4 water fording, slope rollback, and parking brake.
 */
export type JeepSurfaceKind = 'dirt' | 'grass' | 'mud' | 'wet';

export const JEEP_DRIFT_CONFIG = {
  minStartSpeedMs: 4.2,
  minSustainSpeedMs: 2.2,
  surfaces: {
    dirt: { latGrip: 4.6, drag: 1.38, maxSlipDeg: 46 },
    grass: { latGrip: 3.25, drag: 1.15, maxSlipDeg: 52 },
    mud: { latGrip: 3.0, drag: 2.55, maxSlipDeg: 48 },
    wet: { latGrip: 2.4, drag: 1.45, maxSlipDeg: 58 },
  },
} as const;

export class OffRoadJeep implements IVehicle {
  readonly id = 'jeep' as const;
  readonly label = 'Off-Road Jeep';

  readonly entity: Entity;
  private readonly chassisPivot: Entity;
  private readonly seatAnchor: Entity;
  private readonly antennaPivot: Entity;
  private readonly chassisQuatScratch = new Quat();

  private readonly wheelSlots: number[] = [];
  private wheelSpinDeg = 0;
  private steerAngleDeg = 0;

  private readonly pos = new Vec3(8, 0, -14);
  private yawDeg = -18;
  private speed = 0;
  private speedKmh = 0;
  private velX = 0;
  private velZ = 0;
  private driftIntensity = 0;
  private driftSlipDeg = 0;
  private driftBodyRollDeg = 0;
  private driftSurface: JeepSurfaceKind = 'dirt';
  private antPitchDeg = 0;
  private antRollDeg = 0;
  private antPitchVel = 0;
  private antRollVel = 0;
  private windVx = 0;
  private windVz = 0;
  private windTime = 0;
  private wheelSpinFactor = 0;
  private engineStrainFactor = 0;
  private seatedDriverPresent = false;
  private lastThrottle = 0;
  private lastSteer = 0;
  private verticalVel = 0;
  private pitchDeg = 0;
  private rollDeg = 0;
  private pitchVel = 0;
  private rollVel = 0;

  private parkingBrake = false;
  private isBraking = false;
  private lightMode: LightMode = 'off';
  private waterDepth = 0;
  private dustTimer = 0;
  private paintColorHex: string | null = null;
  private paintHandle: PaintableMeshHandle | null = null;
  private readonly lampRig: VehicleLampRig;

  private readonly camTarget = new Vec3();
  private readonly scratchWheelPos = new Vec3();
  private readonly scratchWheelQuat = new Quat();
  private readonly mountEntryScratch = new Vec3();
  private readonly mountSeatScratch = new Vec3();
  private readonly slopeNormalScratch = new Vec3(0, 1, 0);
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
    wheelGroundY: [0, 0, 0, 0],
    wheelBottomY: [0, 0, 0, 0],
    wheelCompressionM: [0, 0, 0, 0],
    wheelContacts: [],
  };

  constructor(
    device: GraphicsDevice | null,
    materials: ToonMaterialFactory | null,
    terrain: TerrainSurface,
    particles: ParticlePool | null,
    wheelBatcher: WheelBatcher | null,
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

    // Flexible whip radio antenna mounted at rear-right fender (sways with acceleration & drift G)
    this.antennaPivot = new Entity('OffRoadJeepWhipAntenna');
    this.antennaPivot.setLocalPosition(-0.92, 1.36, -1.78);
    this.chassisPivot.addChild(this.antennaPivot);
    if (device && materials) {
      const antMat = materials.getToonMaterial({
        color: '#FFFFFF',
        vertexColors: true,
        keyTag: 'jeep-antenna',
      });
      const antMesh = mergeGeometries(
        device,
        [
          {
            geometry: new CylinderGeometry({ radius: 0.018, height: 1.08, capSegments: 6 }),
            transform: trsMatrix(0, 0.54, 0),
            colorHex: '#232830',
          },
          {
            geometry: new SphereGeometry({ radius: 0.052, latitudeBands: 5, longitudeBands: 6 }),
            transform: trsMatrix(0, 1.1, 0),
            colorHex: '#FF6B1A',
          },
        ],
        true,
      );
      this.antennaPivot.addComponent('render', {
        meshInstances: [new MeshInstance(antMesh, antMat)],
        castShadows: false,
        receiveShadows: false,
      });
    }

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
      // Roof lightbar dark housing bar
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.68, 0.07, 0.06) }),
        transform: trsMatrix(0, 2.1, 0.42),
        colorHex: JEEP_DARK,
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

    if (device && materials) {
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
      this.paintHandle = createPaintableMesh(device, parts, [JEEP_GREEN]);
      this.chassisPivot.addComponent('render', {
        meshInstances: [
          new MeshInstance(this.paintHandle.mesh, metalMat),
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
    }

    // Two grille headlights + 4-pod roof light bar (roof bar lights up on Bright) + rear red tail/brake lights
    const roofPodXs = [-0.46, -0.16, 0.16, 0.46];
    this.lampRig = new VehicleLampRig(device ?? undefined, this.chassisPivot, 'Jeep', {
      headlightParts: [
        {
          geometry: new CylinderGeometry({ radius: 0.11, height: 0.06, capSegments: 10 }),
          transform: trsMatrix(-0.62, 1.18, 1.92, 90, 0, 0),
        },
        {
          geometry: new CylinderGeometry({ radius: 0.11, height: 0.06, capSegments: 10 }),
          transform: trsMatrix(0.62, 1.18, 1.92, 90, 0, 0),
        },
      ],
      highBeamParts: roofPodXs.map((px) => ({
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.11, 0.06, 0.05) }),
        transform: trsMatrix(px, 2.11, 0.46),
      })),
      tailBrakeParts: [
        {
          geometry: new BoxGeometry({ halfExtents: new Vec3(0.15, 0.09, 0.04) }),
          transform: trsMatrix(-0.76, 1.14, -1.9),
        },
        {
          geometry: new BoxGeometry({ halfExtents: new Vec3(0.15, 0.09, 0.04) }),
          transform: trsMatrix(0.76, 1.14, -1.9),
        },
      ],
      cheapBeamStartZ: 1.95,
      cheapBeamReach: 14,
      cheapBeamStartHalfW: 0.85,
      cheapBeamEndHalfW: 3.4,
    });

    // Allocate 4 off-road wheels in shared WheelBatcher (0 extra draw calls)
    if (this.wheelBatcher) {
      for (let i = 0; i < 4; i++) {
        this.wheelSlots.push(this.wheelBatcher.allocateSlot(WHEEL_RADIUS, WHEEL_WIDTH));
      }
    }

    this.pos.y = terrain.sampleHeight(this.pos.x, this.pos.z);
    this.suspState.posY = this.pos.y;
    for (let i = 0; i < 4; i++) {
      this.suspState.wheelBottomY[i] = this.pos.y;
      this.suspState.wheelGroundY[i] = this.pos.y;
    }
    this.updateVisuals();
  }

  getGroundContacts(): readonly GroundContactDebugPoint[] {
    return this.suspState.wheelContacts;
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

  /** Feeds world wind velocity (m/s) into the whip antenna spring simulation. */
  setWind(windVx: number, windVz: number): void {
    this.windVx = windVx;
    this.windVz = windVz;
  }

  getAudioState(): {
    loadStrain: number;
    signedSpeed: number;
    throttle: number;
    skidIntensity: number;
    skidSurface: JeepSurfaceKind;
  } {
    const slopeStrain = clamp(Math.abs(this.pitchDeg) / 26, 0, 1);
    return {
      loadStrain: clamp(Math.max(this.engineStrainFactor, slopeStrain * 0.55) + this.waterDepth * 0.5, 0, 1),
      signedSpeed: this.speed + this.wheelSpinFactor * 9,
      throttle: this.lastThrottle,
      skidIntensity: Math.max(this.driftIntensity, this.wheelSpinFactor * 0.45),
      skidSurface: this.driftSurface,
    };
  }

  getTotalMassKg(): number {
    return (
      VEHICLE_PHYSICS_CONFIG.jeep.baseMassKg +
      (this.seatedDriverPresent ? VEHICLE_PHYSICS_CONFIG.player.baseMassKg : 0)
    );
  }

  getHorizontalVelocity(): { vx: number; vz: number } {
    return { vx: this.velX, vz: this.velZ };
  }

  applyDepenetration(dx: number, dz: number): void {
    this.pos.x += dx;
    this.pos.z += dz;
  }

  applyMomentumImpulse(dvx: number, dvz: number): void {
    const yawRad = (this.yawDeg * Math.PI) / 180;
    const fwdX = Math.sin(yawRad);
    const fwdZ = Math.cos(yawRad);
    this.velX = clamp(this.velX + dvx, -26, 26);
    this.velZ = clamp(this.velZ + dvz, -26, 26);
    this.speed = this.velX * fwdX + this.velZ * fwdZ;
  }

  getDriftState(): {
    active: boolean;
    intensity: number;
    slipDeg: number;
    bodyRollDeg: number;
    steerAngleDeg: number;
    surface: JeepSurfaceKind;
    antennaPitchDeg: number;
    antennaRollDeg: number;
  } {
    return {
      active: this.driftIntensity > 0.14,
      intensity: this.driftIntensity,
      slipDeg: this.driftSlipDeg,
      bodyRollDeg: this.driftBodyRollDeg,
      steerAngleDeg: this.steerAngleDeg,
      surface: this.driftSurface,
      antennaPitchDeg: this.antPitchDeg,
      antennaRollDeg: this.antRollDeg,
    };
  }

  getRearWheelWorldPositions(): [Vec3, Vec3] {
    const yawRad = (this.yawDeg * Math.PI) / 180;
    const fwdX = Math.sin(yawRad);
    const fwdZ = Math.cos(yawRad);
    const leftX = Math.cos(yawRad);
    const leftZ = -Math.sin(yawRad);
    const rz = -1.32;
    const rx = 1.08;
    return [
      new Vec3(this.pos.x - leftX * rx + fwdX * rz, this.pos.y, this.pos.z - leftZ * rx + fwdZ * rz),
      new Vec3(this.pos.x + leftX * rx + fwdX * rz, this.pos.y, this.pos.z + leftZ * rx + fwdZ * rz),
    ];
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
    this.seatedDriverPresent = true;
  }

  exit(): void {
    this.seatedDriverPresent = false;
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
    this.velX = 0;
    this.velZ = 0;
    this.driftIntensity = 0;
    this.driftSlipDeg = 0;
    this.driftBodyRollDeg = 0;
    this.antPitchDeg = 0;
    this.antRollDeg = 0;
    this.antPitchVel = 0;
    this.antRollVel = 0;
    this.verticalVel = 0;
    this.pitchDeg = 0;
    this.rollDeg = 0;
    this.pitchVel = 0;
    this.rollVel = 0;
    this.suspState.posY = this.pos.y;
    this.suspState.verticalVel = 0;
    this.suspState.pitchDeg = 0;
    this.suspState.rollDeg = 0;
    this.suspState.pitchVel = 0;
    this.suspState.rollVel = 0;
    for (let i = 0; i < 4; i++) {
      this.suspState.wheelBottomY[i] = this.pos.y;
      this.suspState.wheelGroundY[i] = this.pos.y;
    }
    this.updateVisuals();
  }

  passiveUpdate(
    dt: number,
    terrain: TerrainSurface,
    collision: CollisionWorld,
    otherVehicles: readonly DynamicVehicleCollider[],
  ): void {
    this.stepPhysics(dt, 0, 0, false, false, terrain, collision, otherVehicles, true);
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
    const handbrakeHeld = Boolean(input.driftHeld ?? input.jumpHeld);
    this.stepPhysics(
      dt,
      input.moveZ,
      input.moveX,
      handbrakeHeld,
      handbrakeHeld,
      terrain,
      collision,
      otherVehicles,
      false,
    );
  }

  private detectSurfaceKind(looseDepth: number, weatherGrip: number): JeepSurfaceKind {
    if (this.waterDepth > 0.02 || weatherGrip < 0.85) return 'wet';
    if (looseDepth >= 0.35) return 'mud';
    const forestSample = sampleProceduralForest(this.pos.x, this.pos.z);
    if (forestSample.clearingFactor < 0.25 && this.slopeNormalScratch.y >= 0.84) return 'grass';
    return 'dirt';
  }

  private stepPhysics(
    dt: number,
    throttle: number,
    steerInput: number,
    footBrake: boolean,
    handbrakeHeld: boolean,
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
    const waterSlow = 1 / (1 + this.waterDepth * 0.62);
    const weatherGrip = terrain.getWeatherGripFactor?.() ?? 1.0;
    const mudGrip = clamp(1 - looseDepth * 0.22, 0.64, 1.0) * waterSlow * (0.7 + 0.3 * weatherGrip);
    this.driftSurface = this.detectSurfaceKind(looseDepth, weatherGrip);
    const surfCfg = JEEP_DRIFT_CONFIG.surfaces[this.driftSurface];

    const yawRad0 = (this.yawDeg * Math.PI) / 180;
    const fwdX0 = Math.sin(yawRad0);
    const fwdZ0 = Math.cos(yawRad0);

    // Sync world velocity with scalar speed if coming cleanly from straight driving / restore
    if (Math.hypot(this.velX, this.velZ) < 0.05 && Math.abs(this.speed) > 0.05) {
      this.velX = fwdX0 * this.speed;
      this.velZ = fwdZ0 * this.speed;
    }

    const fwdVel0 = this.velX * fwdX0 + this.velZ * fwdZ0;
    const wantsDriftHold =
      !passive &&
      !this.parkingBrake &&
      handbrakeHeld &&
      (this.driftIntensity > 0.25
        ? fwdVel0 >= JEEP_DRIFT_CONFIG.minSustainSpeedMs
        : fwdVel0 >= JEEP_DRIFT_CONFIG.minStartSpeedMs && Math.abs(steerInput) > 0.08);

    const driftBrakingSuppress = wantsDriftHold;
    this.isBraking =
      this.parkingBrake ||
      (!passive &&
        ((footBrake && !driftBrakingSuppress) ||
          (throttle < -0.15 && this.speed > 0.35) ||
          (throttle > 0.15 && this.speed < -0.35)));

    const maxFwdSpeed = 22.0 * mudGrip;
    const maxRevSpeed = 10.2 * mudGrip;
    const accel = 18.5 * mudGrip;
    const steerRate = 102 * (0.9 + 0.1 * mudGrip);

    this.lastThrottle = passive ? 0 : throttle;
    this.lastSteer = passive ? 0 : steerInput;

    collision.queryGroundSurface(
      terrain,
      this.pos.x,
      this.pos.z,
      this.pos.y,
      JEEP_CLIMB_CONFIG.maxMediumClimbStepM,
      this.slopeNormalScratch,
    );
    const downhillFwd = this.slopeNormalScratch.x * fwdX0 + this.slopeNormalScratch.z * fwdZ0;

    const prevSpeed = this.speed;
    if (this.parkingBrake || (footBrake && !driftBrakingSuppress)) {
      const slopeBraked = computeLongitudinalSlopeStep({
        profile: VEHICLE_PHYSICS_CONFIG.jeep,
        totalMassKg: this.getTotalMassKg(),
        currentSpeedMs: this.speed,
        throttle: 0,
        maxFwdSpeedMs: maxFwdSpeed,
        maxRevSpeedMs: maxRevSpeed,
        downhillFwd,
        normalY: this.slopeNormalScratch.y,
        surfaceGripMul: weatherGrip,
        waterDepth: this.waterDepth,
        looseDepth,
        parkingBrake: this.parkingBrake,
        footBrake: footBrake && !driftBrakingSuppress,
        dt,
      });
      this.speed = slopeBraked.nextSpeedMs;
      this.wheelSpinFactor = 0;
      this.engineStrainFactor = 0;
      this.velX = fwdX0 * this.speed;
      this.velZ = fwdZ0 * this.speed;
    } else if (!passive && (wantsDriftHold || this.driftIntensity > 0.04)) {
      const driftSlope = computeLongitudinalSlopeStep({
        profile: VEHICLE_PHYSICS_CONFIG.jeep,
        totalMassKg: this.getTotalMassKg(),
        currentSpeedMs: fwdVel0,
        throttle,
        maxFwdSpeedMs: maxFwdSpeed * 0.94,
        maxRevSpeedMs: maxRevSpeed,
        downhillFwd,
        normalY: this.slopeNormalScratch.y,
        surfaceGripMul: weatherGrip * 0.92,
        waterDepth: this.waterDepth,
        looseDepth,
        parkingBrake: false,
        footBrake: false,
        dt,
      });
      let curFwd =
        Math.abs(throttle) > 0.05 ? driftSlope.nextSpeedMs : fwdVel0 * Math.exp(-surfCfg.drag * dt) + driftSlope.nextSpeedMs * 0.04;
      this.wheelSpinFactor = driftSlope.wheelSpin;
      this.engineStrainFactor = driftSlope.engineStrain;

      // Rotate vehicle yaw freely while velocity keeps sliding laterally
      if (Math.abs(steerInput) > 0.04 && Math.abs(curFwd) > 0.4) {
        const speedFactor = clamp(Math.abs(curFwd) / 5.0, 0.35, 1.0);
        const kickMult = wantsDriftHold ? 1.44 : 1.15;
        this.yawDeg -= steerInput * steerRate * speedFactor * kickMult * dt;
      }

      const newYawRad = (this.yawDeg * Math.PI) / 180;
      const nfX = Math.sin(newYawRad);
      const nfZ = Math.cos(newYawRad);
      const nlX = Math.cos(newYawRad);
      const nlZ = -Math.sin(newYawRad);

      // Kick lateral momentum on active handbrake steer, recover progressive lateral grip on release
      let curLat = (this.velX * nlX + this.velZ * nlZ);
      if (wantsDriftHold) {
        curLat += steerInput * Math.max(0, curFwd) * 0.58 * dt;
        const capLat = Math.max(1.5, Math.abs(curFwd)) * Math.tan((surfCfg.maxSlipDeg * Math.PI) / 180);
        curLat = clamp(curLat, -capLat, capLat);
        curLat *= Math.exp(-surfCfg.latGrip * 0.35 * dt);
      } else {
        curLat *= Math.exp(-surfCfg.latGrip * 2.2 * dt);
      }

      this.velX = nfX * curFwd + nlX * curLat;
      this.velZ = nfZ * curFwd + nlZ * curLat;
      this.speed = curFwd;
    } else {
      const slopeDrive = computeLongitudinalSlopeStep({
        profile: VEHICLE_PHYSICS_CONFIG.jeep,
        totalMassKg: this.getTotalMassKg(),
        currentSpeedMs: this.speed,
        throttle: passive ? 0 : throttle,
        maxFwdSpeedMs: 22.0,
        maxRevSpeedMs: 10.2,
        downhillFwd,
        normalY: this.slopeNormalScratch.y,
        surfaceGripMul: weatherGrip,
        waterDepth: this.waterDepth,
        looseDepth,
        parkingBrake: false,
        footBrake: false,
        dt,
      });
      this.speed = slopeDrive.nextSpeedMs;
      this.wheelSpinFactor = slopeDrive.wheelSpin;
      this.engineStrainFactor = slopeDrive.engineStrain;
      if (!passive && Math.abs(this.speed) > 0.22 && Math.abs(steerInput) > 0.04) {
        const speedFactor = clamp(Math.abs(this.speed) / 5.0, 0.3, 1.0);
        const dirSign = this.speed >= 0 ? 1 : -1;
        this.yawDeg -= steerInput * steerRate * speedFactor * dirSign * dt;
      }
      const nRad = (this.yawDeg * Math.PI) / 180;
      this.velX = Math.sin(nRad) * this.speed;
      this.velZ = Math.cos(nRad) * this.speed;
    }
    void accel;

    const activeYawRad = (this.yawDeg * Math.PI) / 180;
    const afwdX = Math.sin(activeYawRad);
    const afwdZ = Math.cos(activeYawRad);
    const aleftX = Math.cos(activeYawRad);
    const aleftZ = -Math.sin(activeYawRad);
    const curLatVel = this.velX * aleftX + this.velZ * aleftZ;
    const curFwdVel = this.velX * afwdX + this.velZ * afwdZ;
    const slipAngleDeg =
      Math.hypot(curFwdVel, curLatVel) > 1.2
        ? (Math.atan2(curLatVel, Math.max(1.5, Math.abs(curFwdVel))) * 180) / Math.PI
        : 0;
    this.driftSlipDeg = slipAngleDeg;

    const targetDriftInt = wantsDriftHold
      ? clamp(Math.abs(slipAngleDeg) / 26 + 0.28, 0.25, 1.0)
      : clamp((Math.abs(slipAngleDeg) - 5) / 25, 0, 1);
    this.driftIntensity += (targetDriftInt - this.driftIntensity) * (1 - Math.exp(-(wantsDriftHold ? 10 : 5) * dt));

    // Visual body roll lean into drift + automatic front wheel counter-steer toward travel velocity
    const targetBodyRoll = clamp(-curLatVel * 0.92, -9.5, 9.5);
    this.driftBodyRollDeg += (targetBodyRoll - this.driftBodyRollDeg) * (1 - Math.exp(-9 * dt));
    if (!passive) {
      const counterSteerBias = Math.abs(slipAngleDeg) > 4 ? slipAngleDeg * 0.85 : 0;
      const desiredWheelSteer = clamp(-steerInput * 30 + counterSteerBias, -38, 38);
      this.steerAngleDeg += (desiredWheelSteer - this.steerAngleDeg) * (1 - Math.exp(-14 * dt));
    }

    // Damped spring physics for flex whip antenna (reacts to accel/brake pitch, drift lateral G & world wind)
    this.windTime += dt;
    const yRad = (this.yawDeg * Math.PI) / 180;
    const fwdDotWind = Math.sin(yRad) * this.windVx + Math.cos(yRad) * this.windVz;
    const rightDotWind = Math.cos(yRad) * this.windVx - Math.sin(yRad) * this.windVz;
    const windSpeed = Math.hypot(this.windVx, this.windVz);
    const flutter = Math.sin(this.windTime * (7.5 + windSpeed * 0.45)) * clamp(windSpeed * 0.45, 0, 7.5);
    const longAccel = (this.speed - prevSpeed) / Math.max(dt, 1e-4);
    const targetAntPitch = clamp(-longAccel * 1.15 - Math.abs(this.speed) * 0.55 + fwdDotWind * 1.05 + flutter * 0.5, -34, 34);
    const targetAntRoll = clamp(-curLatVel * 2.1 + steerInput * 5 - rightDotWind * 1.15 + flutter, -36, 36);
    this.antPitchVel += ((targetAntPitch - this.antPitchDeg) * 58 - this.antPitchVel * 6.5) * dt;
    this.antRollVel += ((targetAntRoll - this.antRollDeg) * 58 - this.antRollVel * 6.5) * dt;
    this.antPitchDeg = clamp(this.antPitchDeg + this.antPitchVel * dt, -38, 38);
    this.antRollDeg = clamp(this.antRollDeg + this.antRollVel * dt, -40, 40);

    let vx = this.velX;
    let vz = this.velZ;

    if (water && water.depth > 0.14 && water.flowSpeed > 0.05) {
      const flowWeight = clamp(water.depth * 0.45, 0, 0.85) * (this.parkingBrake ? 0.25 : 1.0);
      vx += water.flowX * water.flowSpeed * flowWeight;
      vz += water.flowZ * water.flowSpeed * flowWeight;
    }

    const climbStepM =
      !passive && (Math.abs(throttle) > 0.15 || Math.abs(this.speed) > 2.8)
        ? JEEP_CLIMB_CONFIG.maxMediumClimbStepM
        : JEEP_CLIMB_CONFIG.smallBumpStepM;

    const travelDist = Math.hypot(vx, vz) * dt + Math.abs(this.verticalVel) * dt;
    const substeps = Math.min(6, Math.max(1, Math.ceil(travelDist / 0.35)));
    const subDt = dt / substeps;

    this.suspState.posY = this.pos.y;
    this.suspState.verticalVel = this.verticalVel;
    this.suspState.pitchDeg = this.pitchDeg;
    this.suspState.rollDeg = this.rollDeg;
    this.suspState.pitchVel = this.pitchVel;
    this.suspState.rollVel = this.rollVel;

    const sampleCorner = (wx: number, wz: number, refY: number) =>
      collision.queryGroundSurface(terrain, wx, wz, refY, climbStepM).height;

    for (let s = 0; s < substeps; s++) {
      if (Math.hypot(vx, vz) > 0.03) {
        const prevX = this.pos.x;
        const prevZ = this.pos.z;
        const res = collision.resolveSweptObbMotion(
          prevX,
          prevZ,
          prevX + vx * subDt,
          prevZ + vz * subDt,
          1.14,
          2.02,
          activeYawRad,
          vx,
          vz,
          otherVehicles,
          this.id,
          this.suspState.posY,
          this.suspState.posY + 2.2,
          { vehicleY: this.suspState.posY, maxStepM: climbStepM },
        );
        this.pos.x = res.x;
        this.pos.z = res.z;
        if (res.collided) {
          const hitDot = Math.abs(afwdX * res.normalX + afwdZ * res.normalZ);
          const keepFrac = hitDot >= 0.72 ? 0.22 : clamp(1 - hitDot * 0.45, 0.58, 0.92);
          this.speed *= keepFrac;
          vx = afwdX * this.speed;
          vz = afwdZ * this.speed;
          if (hitDot < 0.72 && Math.abs(this.speed) > 1.2) {
            const cross = afwdX * res.normalZ - afwdZ * res.normalX;
            this.yawDeg += Math.sign(cross || 1) * 14 * subDt;
          }
        }
      }

      solveGroundSuspensionStep(
        subDt,
        this.pos.x,
        this.pos.z,
        this.yawDeg,
        JEEP_WHEEL_SPECS,
        JEEP_HULL_POINTS,
        {
          wheelbaseM: 2.7,
          trackWidthM: 2.16,
          maxCompressionM: 0.28,
          maxDroopM: 0.3,
          cargoSagM: 0,
          pitchClampDeg: 40,
          rollClampDeg: 34,
          rollScale: JEEP_CLIMB_CONFIG.rollBodyScale,
          springK: 68,
          damperC: 9.5,
          rotSpringK: 52,
          rotDamperC: 9.0,
          gravity: GRAVITY_VECTOR_Y,
          allowAirborne: true,
        },
        this.suspState,
        sampleCorner,
      );
    }

    this.pos.y = this.suspState.posY;
    this.verticalVel = this.suspState.verticalVel;
    this.pitchDeg = this.suspState.pitchDeg;
    this.rollDeg = this.suspState.rollDeg;
    this.pitchVel = this.suspState.pitchVel;
    this.rollVel = this.suspState.rollVel;

    this.speedKmh = Math.hypot(this.velX, this.velZ) * 3.6;
    this.wheelSpinDeg += (((this.speed + this.wheelSpinFactor * 16) * dt) / WHEEL_RADIUS) * (180 / Math.PI);

    // Emit surface-specific drift spray (mud clumps, wet splashes, dust clouds) + normal driving dust
    if (this.driftIntensity > 0.22 && this.particles) {
      this.dustTimer += dt * (2.2 + this.driftIntensity * 2.4);
      if (this.dustTimer >= 0.08) {
        this.dustTimer = 0;
        const backX = this.pos.x - afwdX * 1.6 + (Math.random() - 0.5) * 1.5;
        const backZ = this.pos.z - afwdZ * 1.6 + (Math.random() - 0.5) * 1.5;
        const gy = terrain.sampleHeight(backX, backZ) + 0.16;
        if (this.driftSurface === 'wet') {
          this.particles.emitSplash(
            backX,
            gy,
            backZ,
            -vx * 0.25 + (Math.random() - 0.5) * 2.5,
            1.6 + Math.random() * 1.2,
            -vz * 0.25 + (Math.random() - 0.5) * 2.5,
            0.35,
            1.25,
            0.48,
          );
        } else if (this.driftSurface === 'mud') {
          this.particles.emitDirtChunk(
            backX,
            gy,
            backZ,
            -vx * 0.22 + (Math.random() - 0.5) * 3.4,
            1.9 + Math.random() * 1.6,
            -vz * 0.22 + (Math.random() - 0.5) * 3.4,
            0.55,
            0.52,
          );
        }
        this.particles.emitDust(
          backX,
          gy,
          backZ,
          -vx * 0.15 + (Math.random() - 0.5) * 1.4,
          1.1 + Math.random() * 0.6,
          -vz * 0.15 + (Math.random() - 0.5) * 1.4,
          0.55,
          1.65,
          0.72,
        );
      }
    } else if (Math.abs(this.speed) > 1.8 && this.waterDepth < 0.2 && this.particles) {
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
    const totalVisualRoll = clamp(this.rollDeg + this.driftBodyRollDeg, -26, 26);
    setSlopeRotationQuat(this.chassisQuatScratch, this.yawDeg, this.pitchDeg, totalVisualRoll);
    this.chassisPivot.setRotation(this.chassisQuatScratch);
    this.antennaPivot.setLocalEulerAngles(this.antPitchDeg, 0, this.antRollDeg);

    const chassisRot = this.chassisQuatScratch;
    const localOff = new Vec3();
    const localSpinQ = new Quat();

    for (let i = 0; i < 4; i++) {
      const [ox, oz] = WHEEL_OFFSETS[i];
      localOff.set(ox, 0, oz);
      chassisRot.transformVector(localOff, this.scratchWheelPos);
      const steer = i < 2 ? this.steerAngleDeg : 0;
      localSpinQ.setFromEulerAngles(this.wheelSpinDeg, steer, 0);
      this.scratchWheelQuat.mul2(chassisRot, localSpinQ);

      const hubOffY = computeTiltedWheelHubOffsetY(
        this.scratchWheelQuat,
        WHEEL_RADIUS,
        WHEEL_WIDTH * 0.5,
      );
      const bottomY = this.suspState.wheelBottomY[i] ?? this.pos.y;
      this.scratchWheelPos.x += this.pos.x;
      this.scratchWheelPos.z += this.pos.z;
      this.scratchWheelPos.y = bottomY + hubOffY;

      if (this.wheelBatcher && this.wheelSlots[i] !== undefined) {
        this.wheelBatcher.updateWheel(this.wheelSlots[i], this.scratchWheelPos, this.scratchWheelQuat);
      }
    }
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
    const tilt = this.lightMode === 'dim' ? 13.0 : 8.5;
    const { forward, up } = computeVehicleForwardAndUp(this.yawDeg, this.pitchDeg, this.rollDeg);
    const origin = localOffsetToWorld(this.pos, this.yawDeg, this.pitchDeg, this.rollDeg, 0, 1.38, 1.94);
    const aimed = computeAimedHeadlightPose(origin, forward, up, tilt);
    return {
      origin: aimed.origin,
      forward: aimed.beamDir,
      braking: this.isBraking,
      lightsOn: this.lightMode !== 'off',
      lightMode: this.lightMode,
      beamProfile:
        this.lightMode === 'bright'
          ? { range: 56, innerConeDeg: 20, outerConeDeg: 44, intensityMult: 1.5, cheapReach: 20, cheapHalfW: 4.5 }
          : { range: 26, innerConeDeg: 30, outerConeDeg: 58, intensityMult: 0.72, cheapReach: 11, cheapHalfW: 3.6 },
    };
  }

  updateLights(mode: LightMode, isRealLightActive: boolean, ambientBeamStrength: number): void {
    this.lightMode = mode;
    this.lampRig.update(mode, this.isBraking, isRealLightActive, ambientBeamStrength);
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
      driftSlipDeg: this.driftSlipDeg,
    };
  }

  getHudState(): VehicleHudState {
    const brakeTag = this.parkingBrake ? ' • [BRAKE ON]' : '';
    const driftTag = this.driftIntensity > 0.2 ? ' • DRIFT!' : '';
    return {
      id: this.id,
      label: this.label,
      speedKmh: this.speedKmh,
      loadPercent: null,
      loadLabel: this.parkingBrake ? '4WD Brake On' : driftTag ? `DRIFT (${this.driftSurface})` : '4WD High Torque',
      hint: `WASD 4x4 drive • W+A/D+Space Drift • B brake${brakeTag} • F exit • R bank/upright`,
    };
  }

  getPaintColor(): string | null {
    return this.paintColorHex;
  }

  setPaintColor(hex: string | null): void {
    this.paintColorHex = hex;
    this.paintHandle?.setPaintColor(hex);
  }

  updateHeroIdle(timeSec: number): void {
    this.antPitchDeg = Math.sin(timeSec * 2.3) * 7.5 + Math.sin(timeSec * 5.4) * 2.2;
    this.antRollDeg = Math.cos(timeSec * 1.9) * 6.5;
    this.antennaPivot.setLocalEulerAngles(this.antPitchDeg, 0, this.antRollDeg);
  }

  serialize(): VehicleSaveData {
    return {
      x: this.pos.x,
      y: this.pos.y,
      z: this.pos.z,
      yaw: this.yawDeg,
      extra: {
        parkingBrake: this.parkingBrake,
        lightMode: this.lightMode,
        ...(this.paintColorHex ? { paintColor: this.paintColorHex } : {}),
      },
    };
  }

  restore(data: VehicleSaveData): void {
    this.pos.set(data.x, data.y, data.z);
    this.yawDeg = data.yaw;
    this.parkingBrake = Boolean(data.extra?.parkingBrake);
    const lm = data.extra?.lightMode;
    this.lightMode = lm === 'dim' || lm === 'bright' ? lm : 'off';
    this.setPaintColor(typeof data.extra?.paintColor === 'string' ? data.extra.paintColor : null);
    this.speed = 0;
    this.updateVisuals();
  }
}
