import {
  BoxGeometry,
  ConeGeometry,
  CylinderGeometry,
  Entity,
  GraphicsDevice,
  MeshInstance,
  Quat,
  RoundedBoxGeometry,
  Vec3,
} from 'playcanvas';
import {
  fitPitchRollFromContacts,
  setSlopeRotationQuat,
  type GroundContactDebugPoint,
} from './groundSuspension';
import { PALETTE } from '../core/palette';
import { ToonMaterialFactory } from '../core/toonMaterial';
import type { ProceduralTextureBank } from '../core/textureAtlas';
import { mergeGeometries, trsMatrix, type GeometryPart } from '../core/geometryBuilder';
import { createPaintableMesh, type PaintableMeshHandle } from '../core/paintSystem';
import type { ParticlePool } from '../core/particlePool';
import type { TerrainSurface, ProtectedFootprint } from '../world/terrainTypes';
import type { CollisionWorld, DynamicVehicleCollider } from '../world/collisionWorld';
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

import { EXCAVATION_CONFIG } from './excavationConfig';
import {
  DIRT_DENSITY_KG_PER_M3,
  VEHICLE_PHYSICS_CONFIG,
  computeLongitudinalSlopeStep,
} from './physicsConfig';

export const EXCAVATOR_BUCKET_CAPACITY_M3 = EXCAVATION_CONFIG.excavator.bucketCapacityM3;
export const EXCAVATOR_MIN_REACH = 2.6;
export const EXCAVATOR_MAX_REACH = 9.8;

const BOOM_LEN = 3.6;
const STICK_LEN = 3.2;
const TRACK_DRIVE_SPEED = 6.0;
const TRACK_TURN_SPEED = 84;
const DIG_RATE_M3_PER_SEC = EXCAVATION_CONFIG.excavator.digRateM3PerSec;
const DUMP_RATE_M3_PER_SEC = EXCAVATION_CONFIG.excavator.dumpRateM3PerSec;

// Hydraulic joint & slew rate limits (~35% faster smooth work cycle)
const CAB_SLEW_DEG_PER_SEC = EXCAVATION_CONFIG.excavator.cabSlewDegPerSec;
const BOOM_RATE_DEG_PER_SEC = EXCAVATION_CONFIG.excavator.boomRateDegPerSec;
const STICK_RATE_DEG_PER_SEC = EXCAVATION_CONFIG.excavator.stickRateDegPerSec;
const BUCKET_RATE_DEG_PER_SEC = EXCAVATION_CONFIG.excavator.bucketRateDegPerSec;

// Local reference points on the hollow bucket (in bucketPivot space)
const LOCAL_TEETH_TIP = new Vec3(0, -0.44, 0.63);
const LOCAL_BUCKET_MOUTH = new Vec3(0, -0.14, 0.56);

function makeHollowPlate(
  y0: number,
  z0: number,
  y1: number,
  z1: number,
  width: number,
  thickness: number,
  colorHex: string,
  atlasTile: [number, number, number, number] = [0, 0, 2, 2],
): GeometryPart {
  const dy = y1 - y0;
  const dz = z1 - z0;
  const len = Math.hypot(dy, dz) + 0.025;
  const cy = (y0 + y1) * 0.5;
  const cz = (z0 + z1) * 0.5;
  // Local box along Z with thickness along Y; rotating by -atan2(dy, dz) around X aligns +Z with (dy, dz)
  const pitchDeg = (-Math.atan2(dy, dz) * 180) / Math.PI;
  return {
    geometry: new BoxGeometry({ halfExtents: new Vec3(width * 0.5, thickness * 0.5, len * 0.5) }),
    transform: trsMatrix(0, cy, cz, pitchDeg, 0, 0),
    colorHex,
    atlasTile,
  };
}

function buildRealisticBucketParts(): GeometryPart[] {
  const steelDark = '#29373D';
  const steelMid = '#3C4B52';
  const wearGrey = '#747D84';
  const brightEdge = '#C6CFD6';
  const toothSteel = '#D7E0E6';
  const mudColor = '#6B4226';
  const parts: GeometryPart[] = [];

  // Hinge lugs (left & right ears at top of bucket) + stick/link cross-pins
  for (const sx of [-0.24, 0.24]) {
    parts.push({
      geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.032, 0.14, 0.14), radius: 0.01 }),
      transform: trsMatrix(sx, 0.1, -0.01),
      colorHex: steelMid,
      atlasTile: [0, 1, 2, 2],
    });
  }
  parts.push(
    {
      geometry: new CylinderGeometry({ radius: 0.062, height: 0.64, capSegments: 10 }),
      transform: trsMatrix(0, 0, 0, 0, 0, 90),
      colorHex: brightEdge,
      atlasTile: [0, 1, 2, 2],
    },
    {
      geometry: new CylinderGeometry({ radius: 0.052, height: 0.58, capSegments: 10 }),
      transform: trsMatrix(0, 0.21, -0.04, 0, 0, 90),
      colorHex: brightEdge,
      atlasTile: [0, 1, 2, 2],
    },
  );

  // Curved hollow C-shell back + floor (5 angled steel plates with 0.058m real wall thickness)
  const shellPts: [number, number][] = [
    [0.14, 0.04],
    [0.34, 0.20],
    [0.36, 0.44],
    [0.16, 0.64],
    [-0.14, 0.66],
    [-0.31, 0.62],
  ];
  for (let i = 0; i < shellPts.length - 1; i++) {
    const [y0, z0] = shellPts[i];
    const [y1, z1] = shellPts[i + 1];
    parts.push(
      makeHollowPlate(
        y0,
        z0,
        y1,
        z1,
        1.04,
        0.056,
        i >= 3 ? steelMid : steelDark,
        i % 2 === 0 ? [0, 0, 2, 2] : [0, 1, 2, 2],
      ),
    );
  }

  // External reinforcement ribs & heel wear plates wrapping outside the curved shell
  for (const rx of [-0.28, 0, 0.28]) {
    parts.push(
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.036, 0.045, 0.14) }),
        transform: trsMatrix(rx, 0.37, 0.32, 0, 0, 0),
        colorHex: wearGrey,
        atlasTile: [0, 1, 2, 2],
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.038, 0.045, 0.13) }),
        transform: trsMatrix(rx, 0.26, 0.56, 46, 0, 0),
        colorHex: wearGrey,
        atlasTile: [0, 1, 2, 2],
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.04, 0.042, 0.15) }),
        transform: trsMatrix(rx, -0.02, 0.68, 86, 0, 0),
        colorHex: wearGrey,
        atlasTile: [0, 1, 2, 2],
      },
    );
  }

  // 2 Contoured hollow side cheek plates (real 0.055m wall thickness) + side cutters + mud grime
  for (const side of [-1, 1]) {
    const sx = side * 0.505;
    parts.push(
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.028, 0.22, 0.28), radius: 0.008 }),
        transform: trsMatrix(sx, 0.12, 0.34),
        colorHex: steelDark,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.028, 0.17, 0.17), radius: 0.008 }),
        transform: trsMatrix(sx, -0.13, 0.49),
        colorHex: steelMid,
        atlasTile: [0, 0, 2, 2],
      },
      // Bolted worn bright side cutter strip on the front cutting cheek edge
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.034, 0.14, 0.045) }),
        transform: trsMatrix(side * 0.525, -0.12, 0.36, -24, 0, 0),
        colorHex: brightEdge,
        atlasTile: [0, 1, 2, 2],
      },
      // Stuck lower cheek mud patch
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.032, 0.08, 0.14), radius: 0.01 }),
        transform: trsMatrix(side * 0.52, -0.04, 0.55),
        colorHex: mudColor,
        atlasTile: [0, 0, 2, 2],
      },
    );
  }

  // Flat beveled cutting lip in worn bright steel
  parts.push({
    geometry: new BoxGeometry({ halfExtents: new Vec3(0.54, 0.075, 0.034) }),
    transform: trsMatrix(0, -0.29, 0.615, -16, 0, 0),
    colorHex: brightEdge,
    atlasTile: [0, 1, 2, 2],
  });

  // 5 separate pointed digger teeth + tooth adapters along the cutting lip
  for (const tx of [-0.42, -0.21, 0, 0.21, 0.42]) {
    parts.push(
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.038, 0.055, 0.038) }),
        transform: trsMatrix(tx, -0.34, 0.615, -18, 0, 0),
        colorHex: wearGrey,
        atlasTile: [0, 1, 2, 2],
      },
      {
        // Pointed tapered chisel tooth angled down-cabward (-165 deg around X points cone tip toward -Y/+Z edge)
        geometry: new ConeGeometry({ baseRadius: 0.036, height: 0.17, capSegments: 4 }),
        transform: trsMatrix(tx, -0.42, 0.625, -166, 45, 0),
        colorHex: toothSteel,
        atlasTile: [0, 1, 2, 2],
      },
    );
  }

  return parts;
}

export type ExcavatorCyclePhase =
  | 'idleAim'
  | 'reach'
  | 'dig'
  | 'curl'
  | 'liftHigh'
  | 'swing'
  | 'tip'
  | 'return';

export type ExcavatorJobState =
  | 'idle'
  | 'turning'
  | 'reaching'
  | 'digging'
  | 'dumping'
  | 'returning';

export type ExcavatorAttachment = 'bucket' | 'breaker';

export interface ExcavatorJobTarget {
  kind: 'dig' | 'drop';
  x: number;
  y: number;
  z: number;
  isTruck: boolean;
  diggable?: boolean;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function normalizeAngleDeg(a: number): number {
  return ((a + 540) % 360) - 180;
}

function moveTowardAngleDeg(current: number, target: number, maxDelta: number): number {
  const diff = normalizeAngleDeg(target - current);
  if (Math.abs(diff) <= maxDelta) return current + diff;
  return current + Math.sign(diff) * maxDelta;
}

function moveToward(current: number, target: number, maxDelta: number): number {
  const diff = target - current;
  if (Math.abs(diff) <= maxDelta) return target;
  return current + Math.sign(diff) * maxDelta;
}

export interface ExcavatorTransferHost {
  tryLoadNearbyTruck(
    bucketTipX: number,
    bucketTipY: number,
    bucketTipZ: number,
    amountM3: number,
  ): number;
  isTruckBedInRange(x: number, z: number): boolean;
  getTruckUnloadTarget?(out?: Vec3): { center: Vec3; topY: number; radius: number } | null;
  isTruckFull?(): boolean;
  onDirtMoved(deltaM3: number): void;
  hasBreakableRockNear?(x: number, z: number): boolean;
  onBreakerStrike?(
    x: number,
    y: number,
    z: number,
    dt: number,
  ): { hitRock: boolean; shattered: boolean } | null;
  tryScoopBrokenRock?(x: number, z: number, radius: number, maxTakeM3: number): number;
}

/**
 * Toy-like turquoise Excavator (#19C8C8 + #F4F1EA trim + #222222 tracks)
 * with open-frame cab (visible seated driver), animated multi-part arm colliders,
 * hydraulic rate-limited JCB work cycle, and ground <-> bucket <-> truck transfer.
 */
export class Excavator implements IVehicle {
  readonly id = 'excavator' as const;
  readonly label = 'Excavator';

  readonly entity: Entity;
  private readonly chassisPivot: Entity;
  private readonly cabPivot: Entity;
  private readonly seatAnchor: Entity;
  private readonly boomPivot: Entity;
  private readonly stickPivot: Entity;
  private readonly bucketHydRodPivot: Entity;
  private readonly bucketLinkPivot: Entity;
  private readonly bucketPivot: Entity;
  private readonly bucketMeshEntity: Entity;
  private readonly bucketDirtEntity: Entity;
  private readonly breakerMeshPivot: Entity;
  private readonly breakerBitEntity: Entity;

  private readonly pos = new Vec3(-15, 0, -2);
  private yawDeg = 20;
  private pitchDeg = 0;
  private rollDeg = 0;
  private cabLocalYawDeg = 0;
  private cabSlewSpeedDegSec = 0;
  private boomPitchDeg = -28;
  private stickPitchDeg = 76;
  private bucketCurlDeg = 12;
  private manualBoomOffsetM = 0;
  private pushUpLiftDeg = 0;
  private armShakeTime = 0;
  private digResistance = 0;
  private lastBucketLiftHeld = 0;
  private lastBucketLiftDelta = 0;
  private speed = 0;
  private speedKmh = 0;
  private lastThrottle = 0;
  private lastSteer = 0;
  private waterDepth = 0;
  private parkingBrake = false;
  private isBraking = false;
  private lightMode: LightMode = 'off';
  private hydAudioRate = 0;
  private readonly cabLampRig: VehicleLampRig;
  private readonly boomLampRig: VehicleLampRig;
  private scrapeActive = false;
  private pourActive = false;
  private teethBlockedSolid = false;
  private readonly teethWorldScratch = new Vec3();
  private readonly mouthWorldScratch = new Vec3();
  private readonly trackQuatScratch = new Quat();
  private readonly trackOffsetScratch = new Vec3();
  private readonly trackRotScratch = new Vec3();
  private readonly trackContacts: GroundContactDebugPoint[] = [];

  private bucketM3 = 0;
  private isActive = false;
  private attachment: ExcavatorAttachment = 'bucket';
  private paintColorHex: string | null = null;
  private readonly paintHandles: PaintableMeshHandle[] = [];
  private swapAnimTimer = 0;
  private pendingSwapAttachment: ExcavatorAttachment | null = null;

  // Smooth track motion + Drive-to-Travel cab return & arm fold state
  private turnRateDegSec = 0;
  private travelFoldActive = false;
  private cabReturnActive = false;
  private cabReturnStartYawDeg = 0;
  private cabReturnTimer = 0;
  private cabReturnDurationSec = 1.0;
  private postCabReturnEaseTimer = 0;

  // Hover marker preview state (moving the mouse updates ONLY this preview, never the excavator)
  private hasHoverTarget = false;
  private hoverInReach = false;
  private hoverTruckDetected = false;
  private hoverDiggable = true;
  private hoverBreakableRock = false;
  private breakerHammerPhase = 0;
  private readonly hoverWorld = new Vec3(-15, 0, 3);
  private readonly bucketTipWorld = new Vec3();
  private dustTimer = 0;
  private particleTimer = 0;

  // Click-Lock-Work state machine (`idle -> turning -> reaching -> digging/dumping -> returning -> idle`)
  private jobState: ExcavatorJobState = 'idle';
  private cyclePhase: ExcavatorCyclePhase = 'idleAim';
  private cycleTimer = 0;
  private cycleMode: 'dig' | 'unloadTruck' | 'dumpGround' = 'dig';
  private readonly lockedTargetWorld = new Vec3(-15, 0, 3);
  private lockedIsTruck = false;
  private queuedJob: ExcavatorJobTarget | null = null;
  private digHeldForRepeat = false;
  private dropHeldForFinish = false;
  private cycleStatusMsg: string | null = null;

  private readonly camTarget = new Vec3();
  private readonly particles: ParticlePool | null;
  private transferHost: ExcavatorTransferHost | null = null;

  private readonly armPointScratch = new Vec3();
  private readonly truckTargetScratch = new Vec3();
  private readonly mountEntryScratch = new Vec3();
  private readonly mountSeatScratch = new Vec3();
  private readonly slopeNormalScratch = new Vec3(0, 1, 0);
  private readonly trackHeightsScratch = new Float64Array(6);
  private readonly trackPlanePtsScratch: Array<{ lx: number; lz: number; gy: number }> = Array.from(
    { length: 6 },
    () => ({ lx: 0, lz: 0, gy: 0 }),
  );

  constructor(
    device: GraphicsDevice | null,
    materials: ToonMaterialFactory | null,
    terrain: TerrainSurface,
    particles: ParticlePool | null,
    textures?: ProceduralTextureBank,
  ) {
    this.particles = particles;
    this.entity = new Entity('ExcavatorRoot');
    this.chassisPivot = new Entity('ExcavatorChassis');
    this.entity.addChild(this.chassisPivot);

    const vertexMat = materials
      ? materials.getToonMaterial({
          color: '#FFFFFF',
          vertexColors: true,
          diffuseMap: textures?.vehicleAtlas,
          gloss: 0.28,
          keyTag: textures ? 'veh-atlas-metal' : 'notex',
        })
      : null;

    // 1. Undercarriage & chunky dual tracks (treads + metal link texture tiles)
    const trackParts: GeometryPart[] = [
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.45, 0.42, 1.85), radius: 0.18 }),
        transform: trsMatrix(-1.15, 0.42, 0),
        colorHex: PALETTE.tyreRubber,
        atlasTile: [0, 1, 2, 2],
        uvScale: 3,
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.45, 0.42, 1.85), radius: 0.18 }),
        transform: trsMatrix(1.15, 0.42, 0),
        colorHex: PALETTE.tyreRubber,
        atlasTile: [0, 1, 2, 2],
        uvScale: 3,
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.95, 0.24, 1.25), radius: 0.08 }),
        transform: trsMatrix(0, 0.54, 0),
        colorHex: PALETTE.tyreRubber,
        atlasTile: [0, 1, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.24, height: 0.94, capSegments: 10 }),
        transform: trsMatrix(-1.15, 0.42, 1.3, 0, 0, 90),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.24, height: 0.94, capSegments: 10 }),
        transform: trsMatrix(-1.15, 0.42, -1.3, 0, 0, 90),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.24, height: 0.94, capSegments: 10 }),
        transform: trsMatrix(1.15, 0.42, 1.3, 0, 0, 90),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.24, height: 0.94, capSegments: 10 }),
        transform: trsMatrix(1.15, 0.42, -1.3, 0, 0, 90),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 0, 2, 2],
      },
    ];
    const tracksEntity = new Entity('ExcavatorTracks');
    if (device && vertexMat) {
      tracksEntity.addComponent('render', {
        meshInstances: [new MeshInstance(mergeGeometries(device, trackParts, true), vertexMat)],
        castShadows: false,
        receiveShadows: true,
      });
    }
    this.chassisPivot.addChild(tracksEntity);

    // 2. Rotating Cab with Open ROPS Roll-Cage (operator clearly visible inside!)
    this.cabPivot = new Entity('ExcavatorCabPivot');
    this.cabPivot.setLocalPosition(0, 0.85, 0);
    this.chassisPivot.addChild(this.cabPivot);

    this.seatAnchor = new Entity('ExcavatorSeatAnchor');
    this.seatAnchor.setLocalPosition(-0.48, 0.62, 0.04);
    this.cabPivot.addChild(this.seatAnchor);

    const cabParts: GeometryPart[] = [
      // Lower deck
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(1.25, 0.34, 1.45), radius: 0.14 }),
        transform: trsMatrix(0, 0.34, -0.15),
        colorHex: PALETTE.excavatorTeal,
        atlasTile: [0, 0, 2, 2],
        uvScale: 2,
      },
      // White rear counterweight with safety hazard decal stripe
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(1.22, 0.4, 0.48), radius: 0.12 }),
        transform: trsMatrix(0, 0.68, -1.18),
        colorHex: PALETTE.creamWhite,
        atlasTile: [1, 1, 2, 2],
      },
      // Operator seat base + backrest
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.28, 0.12, 0.28), radius: 0.04 }),
        transform: trsMatrix(-0.48, 0.7, 0.02),
        colorHex: PALETTE.tyreRubber,
        atlasTile: [1, 0, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.28, 0.34, 0.09), radius: 0.04 }),
        transform: trsMatrix(-0.48, 1.0, -0.22),
        colorHex: PALETTE.tyreRubber,
        atlasTile: [1, 0, 2, 2],
      },
      // Control console + levers
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.32, 0.16, 0.16), radius: 0.04 }),
        transform: trsMatrix(-0.48, 0.92, 0.46),
        colorHex: PALETTE.tyreRubber,
        atlasTile: [0, 1, 2, 2],
      },
      // ROPS cab pillars
      {
        geometry: new CylinderGeometry({ radius: 0.065, height: 1.18, capSegments: 8 }),
        transform: trsMatrix(-0.98, 1.24, 0.66),
        colorHex: PALETTE.excavatorTeal,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.065, height: 1.18, capSegments: 8 }),
        transform: trsMatrix(0.02, 1.24, 0.66),
        colorHex: PALETTE.excavatorTeal,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.065, height: 1.18, capSegments: 8 }),
        transform: trsMatrix(-0.98, 1.24, -0.58),
        colorHex: PALETTE.excavatorTeal,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.065, height: 1.18, capSegments: 8 }),
        transform: trsMatrix(0.02, 1.24, -0.58),
        colorHex: PALETTE.excavatorTeal,
        atlasTile: [0, 0, 2, 2],
      },
      // Roof cap
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.62, 0.09, 0.74), radius: 0.05 }),
        transform: trsMatrix(-0.48, 1.84, 0.04),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 0, 2, 2],
      },
      // Engine hood (right rear)
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.45, 0.24, 0.56), radius: 0.08 }),
        transform: trsMatrix(0.68, 0.76, -0.45),
        colorHex: PALETTE.excavatorTeal,
        atlasTile: [1, 1, 2, 2],
      },
      // Exhaust stack
      {
        geometry: new CylinderGeometry({ radius: 0.09, height: 0.85, capSegments: 8 }),
        transform: trsMatrix(0.75, 1.05, -0.95),
        colorHex: PALETTE.tyreRubber,
        atlasTile: [0, 1, 2, 2],
      },
      // Boom mount bracket (front right)
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.32, 0.34, 0.42), radius: 0.08 }),
        transform: trsMatrix(0.45, 0.76, 0.78),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 0, 2, 2],
      },
    ];
    const cabMeshEntity = new Entity('ExcavatorCabBody');
    if (device && vertexMat) {
      const cabHandle = createPaintableMesh(device, cabParts, [PALETTE.excavatorTeal]);
      this.paintHandles.push(cabHandle);
      cabMeshEntity.addComponent('render', {
        meshInstances: [new MeshInstance(cabHandle.mesh, vertexMat)],
        castShadows: true,
        receiveShadows: true,
      });
    }
    this.cabPivot.addChild(cabMeshEntity);

    // Reflective glass windshield visor + mirror glass (keeps seated driver clearly visible)
    const glassParts: GeometryPart[] = [
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.42, 0.16, 0.03), radius: 0.01 }),
        transform: trsMatrix(-0.48, 1.62, 0.68),
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.05, 0.11, 0.02), radius: 0.01 }),
        transform: trsMatrix(-1.08, 1.46, 0.66),
      },
    ];
    const cabGlassEntity = new Entity('ExcavatorCabGlass');
    if (device && materials) {
      cabGlassEntity.addComponent('render', {
        meshInstances: [
          new MeshInstance(
            mergeGeometries(device, glassParts, false),
            materials.getReflectiveGlassMaterial(),
          ),
        ],
        castShadows: false,
        receiveShadows: false,
      });
    }
    this.cabPivot.addChild(cabGlassEntity);

    // Cab roof beacon + front/roof work lights + counterweight tail/brake lamps (single draw call)
    this.cabLampRig = new VehicleLampRig(device ?? undefined, this.cabPivot, 'ExcavatorCab', {
      headlightParts: [
        // Amber safety beacon on roof
        {
          geometry: new CylinderGeometry({ radius: 0.11, height: 0.2, capSegments: 10 }),
          transform: trsMatrix(-0.48, 1.98, -0.2),
        },
        // Cab front lights
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.11, 0.08, 0.04), radius: 0.02 }),
          transform: trsMatrix(-0.78, 1.78, 0.76),
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.11, 0.08, 0.04), radius: 0.02 }),
          transform: trsMatrix(-0.18, 1.78, 0.76),
        },
      ],
      // Twin upper cab roof work lights active in Bright mode
      highBeamParts: [
        {
          geometry: new BoxGeometry({ halfExtents: new Vec3(0.12, 0.06, 0.06) }),
          transform: trsMatrix(-0.76, 2.02, 0.68),
        },
        {
          geometry: new BoxGeometry({ halfExtents: new Vec3(0.12, 0.06, 0.06) }),
          transform: trsMatrix(-0.2, 2.02, 0.68),
        },
      ],
      tailBrakeParts: [
        {
          geometry: new BoxGeometry({ halfExtents: new Vec3(0.18, 0.08, 0.04) }),
          transform: trsMatrix(-0.68, 1.14, -1.66),
        },
        {
          geometry: new BoxGeometry({ halfExtents: new Vec3(0.18, 0.08, 0.04) }),
          transform: trsMatrix(0.68, 1.14, -1.66),
        },
      ],
      cheapBeamStartZ: 0.85,
      cheapBeamReach: 15,
      cheapBeamStartHalfW: 0.9,
      cheapBeamEndHalfW: 3.6,
    });

    // 3. Boom Pivot + Boom-mounted flood work light
    this.boomPivot = new Entity('ExcavatorBoomPivot');
    this.boomPivot.setLocalPosition(0.45, 0.86, 0.88);
    this.cabPivot.addChild(this.boomPivot);

    this.boomLampRig = new VehicleLampRig(device ?? undefined, this.boomPivot, 'ExcavatorBoom', {
      headlightParts: [
        {
          geometry: new BoxGeometry({ halfExtents: new Vec3(0.11, 0.08, 0.07) }),
          transform: trsMatrix(-0.24, 0.24, BOOM_LEN * 0.58),
        },
      ],
      tailBrakeParts: [],
      cheapBeamStartZ: BOOM_LEN * 0.6,
      cheapBeamReach: 0.5,
    });

    const boomParts: GeometryPart[] = [
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.22, 0.24, BOOM_LEN * 0.52), radius: 0.08 }),
        transform: trsMatrix(0, 0, BOOM_LEN * 0.5),
        colorHex: PALETTE.excavatorTeal,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.16, height: 0.54, capSegments: 10 }),
        transform: trsMatrix(0, 0, 0, 0, 0, 90),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 1, 2, 2],
      },
      // Hydraulic piston sleeve + rod on boom spine
      {
        geometry: new CylinderGeometry({ radius: 0.08, height: 1.85, capSegments: 8 }),
        transform: trsMatrix(0, 0.26, BOOM_LEN * 0.44, 90, 0, 0),
        colorHex: PALETTE.tyreRubber,
        atlasTile: [0, 1, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.048, height: 1.4, capSegments: 8 }),
        transform: trsMatrix(0, 0.26, BOOM_LEN * 0.72, 90, 0, 0),
        colorHex: '#DCE3E8',
        atlasTile: [0, 1, 2, 2],
      },
    ];
    const boomMeshEntity = new Entity('ExcavatorBoom');
    if (device && vertexMat) {
      const boomHandle = createPaintableMesh(device, boomParts, [PALETTE.excavatorTeal]);
      this.paintHandles.push(boomHandle);
      boomMeshEntity.addComponent('render', {
        meshInstances: [new MeshInstance(boomHandle.mesh, vertexMat)],
        castShadows: true,
        receiveShadows: true,
      });
    }
    this.boomPivot.addChild(boomMeshEntity);

    // 4. Stick Pivot at end of Boom
    this.stickPivot = new Entity('ExcavatorStickPivot');
    this.stickPivot.setLocalPosition(0, 0, BOOM_LEN);
    this.boomPivot.addChild(this.stickPivot);

    const stickParts: GeometryPart[] = [
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.18, 0.2, STICK_LEN * 0.52), radius: 0.07 }),
        transform: trsMatrix(0, 0, STICK_LEN * 0.5),
        colorHex: PALETTE.excavatorTeal,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.14, height: 0.48, capSegments: 10 }),
        transform: trsMatrix(0, 0, 0, 0, 0, 90),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 1, 2, 2],
      },
      // Bucket hydraulic curl cylinder barrel along top spine of stick
      {
        geometry: new CylinderGeometry({ radius: 0.072, height: 1.55, capSegments: 8 }),
        transform: trsMatrix(0, 0.25, 1.05, 90, 0, 0),
        colorHex: '#283237',
        atlasTile: [0, 1, 2, 2],
      },
      // Linkage bracket ears near stick wrist
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.12, 0.09, 0.11), radius: 0.02 }),
        transform: trsMatrix(0, 0.21, STICK_LEN - 0.36),
        colorHex: '#465258',
        atlasTile: [0, 1, 2, 2],
      },
    ];
    const stickMeshEntity = new Entity('ExcavatorStick');
    if (device && vertexMat) {
      const stickHandle = createPaintableMesh(device, stickParts, [PALETTE.excavatorTeal]);
      this.paintHandles.push(stickHandle);
      stickMeshEntity.addComponent('render', {
        meshInstances: [new MeshInstance(stickHandle.mesh, vertexMat)],
        castShadows: false,
        receiveShadows: true,
      });
    }
    this.stickPivot.addChild(stickMeshEntity);

    // Visible moving hydraulic chrome piston rod on stick spine
    this.bucketHydRodPivot = new Entity('ExcavatorBucketHydRod');
    this.bucketHydRodPivot.setLocalPosition(0, 0.25, 1.9);
    if (device && vertexMat) {
      const stickRodMesh = mergeGeometries(
        device,
        [
          {
            geometry: new CylinderGeometry({ radius: 0.044, height: 1.15, capSegments: 8 }),
            transform: trsMatrix(0, 0, 0.45, 90, 0, 0),
            colorHex: '#D5DEE4',
            atlasTile: [0, 1, 2, 2],
          },
        ],
        true,
      );
      this.bucketHydRodPivot.addComponent('render', {
        meshInstances: [new MeshInstance(stickRodMesh, vertexMat)],
        castShadows: false,
        receiveShadows: true,
      });
    }
    this.stickPivot.addChild(this.bucketHydRodPivot);

    // Animated twin-bar H-linkage driving the bucket hinge lug
    this.bucketLinkPivot = new Entity('ExcavatorBucketLinkage');
    this.bucketLinkPivot.setLocalPosition(0, 0.22, STICK_LEN - 0.36);
    if (device && vertexMat) {
      const hLinkMesh = mergeGeometries(
        device,
        [
          {
            geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.028, 0.042, 0.22), radius: 0.01 }),
            transform: trsMatrix(-0.18, 0, 0.18),
            colorHex: '#59646B',
            atlasTile: [0, 1, 2, 2],
          },
          {
            geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.028, 0.042, 0.22), radius: 0.01 }),
            transform: trsMatrix(0.18, 0, 0.18),
            colorHex: '#59646B',
            atlasTile: [0, 1, 2, 2],
          },
          {
            geometry: new CylinderGeometry({ radius: 0.045, height: 0.42, capSegments: 8 }),
            transform: trsMatrix(0, 0, 0, 0, 0, 90),
            colorHex: '#CBD4DC',
            atlasTile: [0, 1, 2, 2],
          },
        ],
        true,
      );
      this.bucketLinkPivot.addComponent('render', {
        meshInstances: [new MeshInstance(hLinkMesh, vertexMat)],
        castShadows: false,
        receiveShadows: true,
      });
    }
    this.stickPivot.addChild(this.bucketLinkPivot);

    // 5. Realistic Hollow Steel Bucket at end of Stick
    this.bucketPivot = new Entity('ExcavatorBucketPivot');
    this.bucketPivot.setLocalPosition(0, 0, STICK_LEN);
    this.stickPivot.addChild(this.bucketPivot);

    const bucketMeshEntity = new Entity('ExcavatorBucket');
    if (device && vertexMat) {
      bucketMeshEntity.addComponent('render', {
        meshInstances: [new MeshInstance(mergeGeometries(device, buildRealisticBucketParts(), true), vertexMat)],
        castShadows: false,
        receiveShadows: true,
      });
    }
    this.bucketPivot.addChild(bucketMeshEntity);
    this.bucketMeshEntity = bucketMeshEntity;

    // 5b. Hydraulic Rock Breaker Hammer Attachment (swappable in Workshop)
    this.breakerMeshPivot = new Entity('ExcavatorBreakerPivot');
    this.breakerMeshPivot.enabled = false;
    this.bucketPivot.addChild(this.breakerMeshPivot);

    const breakerBodyParts: GeometryPart[] = [
      // Top hitch bracket & twin pin bosses
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.24, 0.16, 0.24), radius: 0.03 }),
        transform: trsMatrix(0, -0.02, 0.05),
        colorHex: '#465258',
        atlasTile: [0, 1, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.05, height: 0.56, capSegments: 8 }),
        transform: trsMatrix(0, 0.02, 0.0, 0, 0, 90),
        colorHex: '#D5DEE4',
        atlasTile: [0, 1, 2, 2],
      },
      // Heavy upper teal armor housing
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.22, 0.36, 0.22), radius: 0.04 }),
        transform: trsMatrix(0, -0.38, 0.12, -16, 0, 0),
        colorHex: PALETTE.excavatorTeal,
        atlasTile: [0, 0, 2, 2],
      },
      // Charcoal lower hammer core & wear plates
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.18, 0.28, 0.18), radius: 0.03 }),
        transform: trsMatrix(0, -0.78, 0.24, -16, 0, 0),
        colorHex: '#2B3034',
        atlasTile: [0, 1, 2, 2],
      },
      // Nitrogen accumulator cylinder + hazard warning collar
      {
        geometry: new CylinderGeometry({ radius: 0.095, height: 0.38, capSegments: 10 }),
        transform: trsMatrix(0, -0.34, -0.08, -16, 0, 0),
        colorHex: '#E8323C',
        atlasTile: [1, 1, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.13, height: 0.22, capSegments: 10 }),
        transform: trsMatrix(0, -1.02, 0.31, -16, 0, 0),
        colorHex: '#59646B',
        atlasTile: [0, 1, 2, 2],
      },
    ];
    if (device && vertexMat) {
      const breakerBody = new Entity('ExcavatorBreakerHousing');
      breakerBody.addComponent('render', {
        meshInstances: [new MeshInstance(mergeGeometries(device, breakerBodyParts, true), vertexMat)],
        castShadows: false,
        receiveShadows: true,
      });
      this.breakerMeshPivot.addChild(breakerBody);
    }

    this.breakerBitEntity = new Entity('ExcavatorBreakerChiselBit');
    if (device && vertexMat) {
      const bitMesh = mergeGeometries(
        device,
        [
          {
            geometry: new CylinderGeometry({ radius: 0.068, height: 0.56, capSegments: 8 }),
            transform: trsMatrix(0, -0.24, 0),
            colorHex: '#C5CFD6',
            atlasTile: [0, 1, 2, 2],
          },
          {
            // Sharp hardened chisel cone pointed straight down along stroke axis
            geometry: new ConeGeometry({ baseRadius: 0.068, height: 0.26, capSegments: 6 }),
            transform: trsMatrix(0, -0.64, 0, 180, 0, 0),
            colorHex: '#ECEFF2',
            atlasTile: [0, 1, 2, 2],
          },
        ],
        true,
      );
      this.breakerBitEntity.addComponent('render', {
        meshInstances: [new MeshInstance(bitMesh, vertexMat)],
        castShadows: false,
        receiveShadows: true,
      });
    }
    this.breakerBitEntity.setLocalPosition(0, -1.04, 0.32);
    this.breakerBitEntity.setLocalEulerAngles(-16, 0, 0);
    this.breakerMeshPivot.addChild(this.breakerBitEntity);

    // Visible heaped dirt mound tucked inside hollow bucket cavity (appears strictly as teeth cut!)
    this.bucketDirtEntity = new Entity('ExcavatorBucketDirt');
    if (device && vertexMat) {
      const moundMesh = mergeGeometries(
        device,
        [
          {
            geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.41, 0.18, 0.22), radius: 0.08 }),
            transform: trsMatrix(0, 0, 0),
            colorHex: PALETTE.shadedRock,
          },
          {
            geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.32, 0.13, 0.15), radius: 0.06 }),
            transform: trsMatrix(0, -0.09, -0.02),
            colorHex: '#8E3815',
          },
        ],
        true,
      );
      this.bucketDirtEntity.addComponent('render', {
        meshInstances: [new MeshInstance(moundMesh, vertexMat)],
        castShadows: false,
        receiveShadows: true,
      });
    }
    this.bucketDirtEntity.setLocalPosition(0, 0.07, 0.42);
    this.bucketDirtEntity.enabled = false;
    this.bucketPivot.addChild(this.bucketDirtEntity);

    this.pos.y = terrain.sampleHeight(this.pos.x, this.pos.z);
    this.updateTrackTilt(terrain, 1);
    this.syncTransforms();
    this.solveArmHydraulics(1 / 60);
    this.syncTransforms();
    this.updateVisuals();
  }

  setTransferHost(host: ExcavatorTransferHost): void {
    this.transferHost = host;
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
    hydRate: number;
    scraping: boolean;
    pouring: boolean;
    loadStrain: number;
    signedSpeed: number;
    throttle: number;
  } {
    const bucketFrac = this.bucketM3 / EXCAVATOR_BUCKET_CAPACITY_M3;
    const slopeStrain = clamp(Math.abs(this.pitchDeg) / 28, 0, 1);
    const hyd = clamp(
      this.hydAudioRate + (this.cabSlewSpeedDegSec > 4 ? 0.35 : 0),
      0,
      1,
    );
    return {
      hydRate: hyd,
      scraping: this.scrapeActive,
      pouring: this.pourActive,
      loadStrain: clamp(
        slopeStrain * 0.45 + bucketFrac * 0.32 + this.waterDepth * 0.45 + this.digResistance * 0.65,
        0,
        1,
      ),
      signedSpeed: this.speed,
      throttle: this.lastThrottle,
    };
  }

  getTotalMassKg(): number {
    return VEHICLE_PHYSICS_CONFIG.excavator.baseMassKg + this.bucketM3 * DIRT_DENSITY_KG_PER_M3;
  }

  getHorizontalVelocity(): { vx: number; vz: number } {
    const yawRad = (this.yawDeg * Math.PI) / 180;
    return { vx: Math.sin(yawRad) * this.speed, vz: Math.cos(yawRad) * this.speed };
  }

  applyDepenetration(dx: number, dz: number): void {
    this.pos.x += dx;
    this.pos.z += dz;
  }

  applyMomentumImpulse(dvx: number, dvz: number): void {
    const yawRad = (this.yawDeg * Math.PI) / 180;
    const fwdX = Math.sin(yawRad);
    const fwdZ = Math.cos(yawRad);
    this.speed = clamp(this.speed + dvx * fwdX + dvz * fwdZ, -6, 6);
  }

  getBucketM3(): number {
    return this.bucketM3;
  }

  setBucketM3(v: number): void {
    this.bucketM3 = clamp(v, 0, EXCAVATOR_BUCKET_CAPACITY_M3);
  }

  getCyclePhase(): ExcavatorCyclePhase {
    return this.cyclePhase;
  }

  getJobState(): ExcavatorJobState {
    return this.jobState;
  }

  getAttachment(): ExcavatorAttachment {
    return this.attachment;
  }

  setAttachment(att: ExcavatorAttachment): void {
    this.attachment = att;
    this.bucketMeshEntity.enabled = att === 'bucket';
    this.breakerMeshPivot.enabled = att === 'breaker';
    if (att === 'breaker') {
      this.bucketDirtEntity.enabled = false;
    }
  }

  /** Plays a smooth 0.85s hydraulic wrist curl + lift swap animation before switching tools. */
  startAttachmentSwap(att: ExcavatorAttachment): void {
    if (this.attachment === att && !this.pendingSwapAttachment) return;
    this.cancelActiveJob(true);
    this.pendingSwapAttachment = att;
    this.swapAnimTimer = 0.85;
  }

  getPaintColor(): string | null {
    return this.paintColorHex;
  }

  setPaintColor(hex: string | null): void {
    this.paintColorHex = hex;
    for (const h of this.paintHandles) {
      h.setPaintColor(hex);
    }
  }

  getCabLocalYawDeg(): number {
    return this.cabLocalYawDeg;
  }

  getQueuedJob(): ExcavatorJobTarget | null {
    return this.queuedJob ? { ...this.queuedJob } : null;
  }

  getLockedTarget(): { active: boolean; kind: 'dig' | 'drop' | 'truck'; x: number; y: number; z: number } {
    return {
      active: this.jobState !== 'idle',
      kind: this.lockedIsTruck ? 'truck' : this.cycleMode === 'dig' ? 'dig' : 'drop',
      x: this.lockedTargetWorld.x,
      y: this.lockedTargetWorld.y,
      z: this.lockedTargetWorld.z,
    };
  }

  getPushUpLiftDeg(): number {
    return this.pushUpLiftDeg;
  }

  getCabSlewSpeedDegSec(): number {
    return this.cabSlewSpeedDegSec;
  }

  isCabReturningToFront(): boolean {
    return this.cabReturnActive;
  }

  isTravelFoldActive(): boolean {
    return this.travelFoldActive;
  }

  getTurnRateDegSec(): number {
    return this.turnRateDegSec;
  }

  getArmPoseAngles(): { boomPitchDeg: number; stickPitchDeg: number; bucketCurlDeg: number } {
    return {
      boomPitchDeg: this.boomPitchDeg,
      stickPitchDeg: this.stickPitchDeg,
      bucketCurlDeg: this.bucketCurlDeg,
    };
  }

  getTeethWorldPosition(out = new Vec3()): Vec3 {
    this.syncTransforms();
    return out.copy(this.getBucketTeethWorld());
  }

  getGroundContacts(): readonly GroundContactDebugPoint[] {
    return this.trackContacts;
  }

  /**
   * Updates pointer hover marker position ONLY. Does NOT rotate or move the excavator.
   */
  setHoverTarget(
    x: number,
    y: number,
    z: number,
    activeCursor: boolean,
    truckDetected = false,
    diggable = true,
    breakableRock = false,
  ): void {
    this.hoverWorld.set(x, y, z);
    this.hasHoverTarget = activeCursor;
    this.hoverTruckDetected = truckDetected;
    this.hoverDiggable = diggable;
    this.hoverBreakableRock = breakableRock;
    const dist = Math.hypot(x - this.pos.x, z - this.pos.z);
    const maxR = truckDetected ? EXCAVATOR_MAX_REACH + 0.8 : EXCAVATOR_MAX_REACH;
    const minR = truckDetected ? EXCAVATOR_MIN_REACH - 0.3 : EXCAVATOR_MIN_REACH;
    this.hoverInReach = activeCursor && dist >= minR && dist <= maxR;
  }

  /** Backward-compatible hover target setter (also never moves the excavator). */
  setTargetPoint(x: number, y: number, z: number, activeCursor: boolean): void {
    this.setHoverTarget(x, y, z, activeCursor, false, true);
  }

  isTargetInReach(): boolean {
    return this.hoverInReach;
  }

  cancelActiveJob(clearQueue = true): void {
    if (clearQueue) {
      this.queuedJob = null;
    }
    if (this.jobState !== 'idle') {
      this.jobState = 'idle';
      this.cyclePhase = 'idleAim';
      this.cycleTimer = 0;
      this.digHeldForRepeat = false;
      this.dropHeldForFinish = false;
      this.scrapeActive = false;
      this.pourActive = false;
      this.digResistance = 0;
    }
  }

  getBoardingMountInfo(terrain: TerrainSurface): BoardingMountInfo {
    this.syncTransforms();
    const cabWorldYawRad = ((this.yawDeg + this.cabLocalYawDeg) * Math.PI) / 180;
    const rightX = Math.cos(cabWorldYawRad);
    const rightZ = -Math.sin(cabWorldYawRad);
    const b = terrain.halfSize - 6;
    const ex = clamp(this.pos.x - rightX * 2.35, -b, b);
    const ez = clamp(this.pos.z - rightZ * 2.35, -b, b);
    this.mountEntryScratch.set(ex, terrain.sampleHeight(ex, ez), ez);
    this.mountSeatScratch.copy(this.seatAnchor.getPosition());
    return {
      entryPos: this.mountEntryScratch,
      seatPos: this.mountSeatScratch,
      seatYawDeg: this.yawDeg + this.cabLocalYawDeg,
      seatPitchDeg: this.pitchDeg,
      seatRollDeg: this.rollDeg,
      pose: 'cab',
      seatNode: this.seatAnchor,
    };
  }

  getCollider(): ProtectedFootprint {
    return {
      kind: 'obb',
      x: this.pos.x,
      z: this.pos.z,
      halfWidth: 1.75,
      halfLength: 2.1,
      yawRad: (this.yawDeg * Math.PI) / 180,
    };
  }

  /**
   * Returns chassis, rotating cab, and live world-space boom/stick/bucket
   * height-bounded colliders so bikes, truck, and player never clip through the arm.
   */
  getDynamicColliders(): readonly DynamicVehicleCollider[] {
    this.syncTransforms();
    const colliders: DynamicVehicleCollider[] = [
      {
        id: this.id,
        footprint: {
          kind: 'obb',
          x: this.pos.x,
          z: this.pos.z,
          halfWidth: 1.65,
          halfLength: 2.0,
          yawRad: (this.yawDeg * Math.PI) / 180,
        },
        minY: this.pos.y,
        maxY: this.pos.y + 1.05,
        tag: 'excavator-chassis',
      },
      {
        id: this.id,
        footprint: {
          kind: 'obb',
          x: this.pos.x,
          z: this.pos.z,
          halfWidth: 1.25,
          halfLength: 1.45,
          yawRad: ((this.yawDeg + this.cabLocalYawDeg) * Math.PI) / 180,
        },
        minY: this.pos.y + 0.85,
        maxY: this.pos.y + 2.85,
        tag: 'excavator-cab',
      },
    ];

    const boomWt = this.boomPivot.getWorldTransform();
    for (const zOff of [1.0, 2.05, 3.1]) {
      this.armPointScratch.set(0, 0, zOff);
      boomWt.transformPoint(this.armPointScratch, this.armPointScratch);
      colliders.push({
        id: this.id,
        footprint: { kind: 'circle', x: this.armPointScratch.x, z: this.armPointScratch.z, radius: 0.42 },
        minY: this.armPointScratch.y - 0.44,
        maxY: this.armPointScratch.y + 0.44,
        tag: 'excavator-boom',
      });
    }

    const stickWt = this.stickPivot.getWorldTransform();
    for (const zOff of [0.8, 1.8, 2.7]) {
      this.armPointScratch.set(0, 0, zOff);
      stickWt.transformPoint(this.armPointScratch, this.armPointScratch);
      colliders.push({
        id: this.id,
        footprint: { kind: 'circle', x: this.armPointScratch.x, z: this.armPointScratch.z, radius: 0.36 },
        minY: this.armPointScratch.y - 0.38,
        maxY: this.armPointScratch.y + 0.38,
        tag: 'excavator-stick',
      });
    }

    const bucketWt = this.bucketPivot.getWorldTransform();
    this.armPointScratch.set(0, -0.18, 0.38);
    bucketWt.transformPoint(this.armPointScratch, this.armPointScratch);
    colliders.push({
      id: this.id,
      footprint: { kind: 'circle', x: this.armPointScratch.x, z: this.armPointScratch.z, radius: 0.62 },
      minY: this.armPointScratch.y - 0.56,
      maxY: this.armPointScratch.y + 0.56,
      tag: 'excavator-bucket',
    });

    return colliders;
  }

  enter(): void {
    this.isActive = true;
  }

  exit(): void {
    this.isActive = false;
    this.speed = 0;
    this.speedKmh = 0;
    this.turnRateDegSec = 0;
    this.travelFoldActive = false;
    this.cabReturnActive = false;
    this.cabReturnTimer = 0;
    this.postCabReturnEaseTimer = 0;
    this.cancelActiveJob(true);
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
    this.pitchDeg = 0;
    this.rollDeg = 0;
    this.pushUpLiftDeg = 0;
    this.manualBoomOffsetM = 0;
    this.digResistance = 0;
    this.speed = 0;
    this.speedKmh = 0;
    this.turnRateDegSec = 0;
    this.travelFoldActive = false;
    this.cabReturnActive = false;
    this.cabReturnTimer = 0;
    this.postCabReturnEaseTimer = 0;
    this.cancelActiveJob(true);
    this.boomPitchDeg = -28;
    this.stickPitchDeg = 76;
    this.bucketCurlDeg = this.bucketM3 > 0.05 ? 82 : 10;
    this.updateTrackTilt(terrain, 1);
    this.syncTransforms();
  }

  passiveUpdate(
    dt: number,
    terrain: TerrainSurface,
    collision: CollisionWorld,
    otherVehicles: readonly DynamicVehicleCollider[],
  ): void {
    this.lastBucketLiftHeld = 0;
    this.lastBucketLiftDelta = 0;
    this.stepPhysics(dt, 0, 0, terrain, collision, otherVehicles, true);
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
    this.lastBucketLiftHeld = input.bucketLiftHeld;
    this.lastBucketLiftDelta = input.bucketLiftDelta;
    this.stepPhysics(dt, input.moveZ, input.moveX, terrain, collision, otherVehicles, false);
  }

  private stepPhysics(
    dt: number,
    throttle: number,
    turn: number,
    terrain: TerrainSurface,
    collision: CollisionWorld,
    otherVehicles: readonly DynamicVehicleCollider[],
    passive: boolean,
  ): void {
    this.lastThrottle = throttle;
    this.lastSteer = turn;
    this.isBraking =
      this.parkingBrake ||
      (!passive &&
        ((throttle < -0.15 && this.speed > 0.25) || (throttle > 0.15 && this.speed < -0.25)));

    if (this.postCabReturnEaseTimer > 0) {
      this.postCabReturnEaseTimer = Math.max(0, this.postCabReturnEaseTimer - dt);
    }

    const drivingForwardOrBack = !passive && Math.abs(throttle) > 0.04;
    const turningTracks = !passive && Math.abs(turn) > 0.04;

    if (drivingForwardOrBack) {
      // Pressing W/S cancels any active job safely (keeping bucket dirt!), folds arm into travel posture,
      // and smoothly swings cab back to face front of tracks (~1s eased) while driving starts immediately.
      this.cancelActiveJob(true);
      this.travelFoldActive = true;
      const cabRel = normalizeAngleDeg(this.cabLocalYawDeg);
      if (Math.abs(cabRel) > 1.2) {
        if (!this.cabReturnActive) {
          this.cabReturnActive = true;
          this.cabReturnStartYawDeg = cabRel;
          this.cabReturnTimer = 0;
          this.cabReturnDurationSec =
            Math.abs(cabRel) >= 30 ? 1.0 : clamp(Math.abs(cabRel) / 30, 0.35, 0.9);
        }
      } else {
        this.cabLocalYawDeg = 0;
        this.cabReturnActive = false;
      }
    } else if (turningTracks) {
      this.cancelActiveJob(true);
    }

    // Smooth track angular velocity ramp (prevents jerky snapping on A/D press/release)
    const targetTurnRate = !passive && Math.abs(turn) > 0.04 ? -turn * TRACK_TURN_SPEED : 0;
    const turnBlend = 1 - Math.exp(-(Math.abs(targetTurnRate) > 0.1 ? 10.5 : 14.0) * dt);
    this.turnRateDegSec += (targetTurnRate - this.turnRateDegSec) * turnBlend;
    if (Math.abs(this.turnRateDegSec) < 0.25 && Math.abs(targetTurnRate) < 0.1) {
      this.turnRateDegSec = 0;
    }
    if (Math.abs(this.turnRateDegSec) > 0.01) {
      this.yawDeg += this.turnRateDegSec * dt;
    }

    const yawRad = (this.yawDeg * Math.PI) / 180;
    const fwdX = Math.sin(yawRad);
    const fwdZ = Math.cos(yawRad);

    const water = terrain.sampleWaterState?.(this.pos.x, this.pos.z);
    if (water) {
      this.waterDepth = water.depth;
    }
    this.slopeNormalScratch.set(0, 1, 0);
    collision.queryGroundSurface(terrain, this.pos.x, this.pos.z, this.pos.y, 0.72, this.slopeNormalScratch);
    const downhillFwd = this.slopeNormalScratch.x * fwdX + this.slopeNormalScratch.z * fwdZ;
    const weatherGrip = terrain.getWeatherGripFactor?.() ?? 1.0;

    if (this.parkingBrake) {
      this.speed += (0 - this.speed) * (1 - Math.exp(-12.0 * dt));
      if (Math.abs(this.speed) < 0.03) this.speed = 0;
    } else if (drivingForwardOrBack) {
      const excSlope = computeLongitudinalSlopeStep({
        profile: VEHICLE_PHYSICS_CONFIG.excavator,
        totalMassKg: this.getTotalMassKg(),
        currentSpeedMs: this.speed,
        throttle,
        maxFwdSpeedMs: TRACK_DRIVE_SPEED,
        maxRevSpeedMs: TRACK_DRIVE_SPEED,
        downhillFwd,
        normalY: this.slopeNormalScratch.y,
        surfaceGripMul: weatherGrip,
        waterDepth: this.waterDepth,
        looseDepth: 0,
        parkingBrake: false,
        footBrake: false,
        dt,
      });
      this.speed = excSlope.nextSpeedMs;
    } else {
      const coastSlope = computeLongitudinalSlopeStep({
        profile: VEHICLE_PHYSICS_CONFIG.excavator,
        totalMassKg: this.getTotalMassKg(),
        currentSpeedMs: this.speed,
        throttle: 0,
        maxFwdSpeedMs: TRACK_DRIVE_SPEED,
        maxRevSpeedMs: TRACK_DRIVE_SPEED,
        downhillFwd,
        normalY: this.slopeNormalScratch.y,
        surfaceGripMul: weatherGrip,
        waterDepth: this.waterDepth,
        looseDepth: 0,
        parkingBrake: false,
        footBrake: false,
        dt,
      });
      this.speed = coastSlope.nextSpeedMs;
      if (Math.abs(this.speed) < 0.03 && Math.abs(downhillFwd) < 0.31) this.speed = 0;
    }

    let vx = fwdX * this.speed;
    let vz = fwdZ * this.speed;
    if (water && water.depth > 0.2 && water.flowSpeed > 0.05) {
      const flowWeight = clamp(water.depth * 0.28, 0, 0.5) * (this.parkingBrake ? 0.2 : 1.0);
      vx += water.flowX * water.flowSpeed * flowWeight;
      vz += water.flowZ * water.flowSpeed * flowWeight;
    }

    if (Math.hypot(vx, vz) > 0.015 || Math.abs(this.turnRateDegSec) > 0.1) {
      const moveDist = Math.hypot(vx, vz) * dt;
      const substeps = Math.min(4, Math.max(1, Math.ceil(moveDist / 0.35)));
      const subDt = dt / substeps;
      for (let s = 0; s < substeps; s++) {
        const prevX = this.pos.x;
        const prevZ = this.pos.z;
        const res = collision.resolveSweptObbMotion(
          prevX,
          prevZ,
          prevX + vx * subDt,
          prevZ + vz * subDt,
          1.65,
          2.0,
          yawRad,
          vx,
          vz,
          otherVehicles,
          this.id,
          this.pos.y,
          this.pos.y + 2.7,
          { vehicleY: this.pos.y, maxStepM: 0.72 },
        );
        this.pos.x = res.x;
        this.pos.z = res.z;
        if (res.collided) {
          const hitDot = Math.abs(fwdX * res.normalX + fwdZ * res.normalZ);
          this.speed *= hitDot >= 0.7 ? 0.3 : 0.82;
          vx = fwdX * this.speed;
          vz = fwdZ * this.speed;
        }
        this.updateTrackTilt(terrain, 1 - Math.exp(-14 * subDt), collision);
      }
    } else {
      // 6-point track height sampling + center belly crest clearance
      this.updateTrackTilt(terrain, 1 - Math.exp(-12 * dt), collision);
    }

    this.speedKmh = Math.abs(this.speed) * 3.6;

    // Smooth hydraulic arm solve with physical ground/rock/vehicle/self-chassis teeth protection
    this.solveArmHydraulics(dt, terrain, collision, otherVehicles);
    this.syncTransforms();

    // Dust trail behind tracks
    if (this.speedKmh > 2.2 && this.waterDepth < 0.2) {
      this.dustTimer += dt * (this.speedKmh / 10);
      if (this.dustTimer >= 0.16) {
        this.dustTimer = 0;
        const backX = this.pos.x - fwdX * 1.7 + (Math.random() - 0.5) * 1.6;
        const backZ = this.pos.z - fwdZ * 1.7 + (Math.random() - 0.5) * 1.6;
        const by = terrain.sampleHeight(backX, backZ) + 0.25;
        this.particles?.emitDust(
          backX,
          by,
          backZ,
          -fwdX * 0.8 + (Math.random() - 0.5) * 0.7,
          0.9 + Math.random() * 0.5,
          -fwdZ * 0.8 + (Math.random() - 0.5) * 0.7,
          0.45,
          1.2,
          0.7,
        );
      }
    }
  }

  /**
   * Validates & locks or queues an excavator Dig/Drop job, then advances
   * `idle -> turning -> reaching -> digging/dumping -> returning -> idle`.
   */
  handleAction(
    dt: number,
    input: ControlInput,
    terrain: TerrainSurface,
    protectedFootprints: readonly ProtectedFootprint[],
  ): string | null {
    if (!this.isActive) return null;

    this.digHeldForRepeat = Boolean(input.digHeld ?? input.actionHeld);
    this.dropHeldForFinish = Boolean(input.dropHeld);
    this.cycleStatusMsg = null;
    this.scrapeActive = false;
    this.pourActive = false;
    this.digResistance = moveToward(this.digResistance, 0, 3.2 * dt);

    if (input.cancelJobJustPressed) {
      if (this.jobState !== 'idle' || this.queuedJob !== null) {
        this.cancelActiveJob(true);
        return 'Job cancelled';
      }
      return null;
    }

    const truckInfo = this.transferHost?.getTruckUnloadTarget?.(this.truckTargetScratch) ?? null;

    const resolveFallbackAim = (): ExcavatorJobTarget & { inReach: boolean } => {
      if (this.hasHoverTarget) {
        return {
          kind: 'dig',
          x: this.hoverWorld.x,
          y: this.hoverWorld.y,
          z: this.hoverWorld.z,
          isTruck: this.hoverTruckDetected,
          diggable: this.hoverDiggable,
          inReach: this.hoverInReach,
        };
      }
      const cabWorldYaw = ((this.yawDeg + this.cabLocalYawDeg) * Math.PI) / 180;
      const fx = this.pos.x + Math.sin(cabWorldYaw) * 5.2;
      const fz = this.pos.z + Math.cos(cabWorldYaw) * 5.2;
      const fy = terrain.sampleHeight(fx, fz);
      const water = terrain.sampleWaterState?.(fx, fz);
      const truckNearFront =
        truckInfo !== null &&
        Math.hypot(fx - truckInfo.center.x, fz - truckInfo.center.z) <= 3.6 &&
        Math.hypot(truckInfo.center.x - this.pos.x, truckInfo.center.z - this.pos.z) <=
          EXCAVATOR_MAX_REACH + 0.8;
      return {
        kind: 'dig',
        x: fx,
        y: fy,
        z: fz,
        isTruck: truckNearFront,
        diggable: (terrain.isDiggableAt?.(fx, fz) ?? true) && (!water || water.depth <= 0.45),
        inReach: true,
      };
    };

    const tryValidateAndSubmit = (kind: 'dig' | 'drop'): string | null => {
      const target = resolveFallbackAim();
      if (kind === 'dig') {
        if (this.attachment === 'breaker') {
          if (!target.inReach) return 'Out of reach';
          const isRockTarget =
            this.hoverBreakableRock ||
            Boolean(this.transferHost?.hasBreakableRockNear?.(target.x, target.z));
          if (!isRockTarget) {
            return 'Aim at a marked breakable rock';
          }
          return this.submitValidatedJob({
            kind: 'dig',
            x: target.x,
            y: target.y,
            z: target.z,
            isTruck: false,
            diggable: true,
          });
        }
        if (this.bucketM3 >= EXCAVATOR_BUCKET_CAPACITY_M3 - 0.02) {
          return 'Bucket full';
        }
        if (!target.inReach) {
          return 'Out of reach';
        }
        if (target.isTruck || target.diggable === false) {
          return 'Cannot dig here';
        }
        return this.submitValidatedJob({
          kind: 'dig',
          x: target.x,
          y: target.y,
          z: target.z,
          isTruck: false,
          diggable: true,
        });
      }

      // kind === 'drop'
      if (this.attachment === 'breaker') {
        return 'Breaker active — switch to Bucket to drop';
      }
      if (this.bucketM3 <= 0.02) {
        return 'Bucket empty';
      }
      if (target.isTruck) {
        if (!truckInfo) return 'Out of reach';
        const truckDist = Math.hypot(truckInfo.center.x - this.pos.x, truckInfo.center.z - this.pos.z);
        if (truckDist < EXCAVATOR_MIN_REACH - 0.3 || truckDist > EXCAVATOR_MAX_REACH + 0.8) {
          return 'Out of reach';
        }
        if (this.transferHost?.isTruckFull?.()) {
          return 'Truck full';
        }
        return this.submitValidatedJob({
          kind: 'drop',
          x: truckInfo.center.x,
          y: truckInfo.topY,
          z: truckInfo.center.z,
          isTruck: true,
        });
      }
      if (!target.inReach) {
        return 'Out of reach';
      }
      return this.submitValidatedJob({
        kind: 'drop',
        x: target.x,
        y: target.y,
        z: target.z,
        isTruck: false,
      });
    };

    const wantsDig = Boolean(input.digJustPressed || input.actionJustPressed);
    const wantsDrop = Boolean(input.dropJustPressed);
    const drivingActive = Math.abs(input.moveZ) > 0.04;
    if (!drivingActive && wantsDrop) {
      const msg = tryValidateAndSubmit('drop');
      if (msg) this.cycleStatusMsg = msg;
    } else if (!drivingActive && wantsDig) {
      const msg = tryValidateAndSubmit('dig');
      if (msg) this.cycleStatusMsg = msg;
    }

    // Advance active Click-Lock-Work state machine (`turning -> reaching -> digging/dumping -> returning -> idle`)
    const resistanceStepScale = 1 - 0.34 * this.digResistance;
    this.cycleTimer += dt * resistanceStepScale;

    const bucketMouth = this.getBucketMouthWorld();

    if (this.jobState === 'turning') {
      const aimYaw = (Math.atan2(this.lockedTargetWorld.x - this.pos.x, this.lockedTargetWorld.z - this.pos.z) * 180) / Math.PI;
      const err = Math.abs(normalizeAngleDeg(aimYaw - (this.yawDeg + this.cabLocalYawDeg)));
      if (err <= 1.05) {
        if (this.lockedIsTruck) {
          if (!this.isTruckTargetValid(truckInfo)) {
            this.jobState = 'returning';
            this.cyclePhase = 'return';
            this.cycleTimer = 0;
            this.cycleStatusMsg = this.transferHost?.isTruckFull?.()
              ? 'Truck full'
              : 'Truck moved out of reach';
            return this.cycleStatusMsg;
          }
          if (truckInfo) {
            this.lockedTargetWorld.copy(truckInfo.center);
          }
        }
        this.jobState = 'reaching';
        this.cyclePhase = this.cycleMode === 'dig' ? 'reach' : 'liftHigh';
        this.cycleTimer = 0;
      }
    } else if (this.jobState === 'reaching') {
      if (this.cycleMode === 'dig') {
        if (this.cycleTimer >= EXCAVATION_CONFIG.excavator.reachDurSec) {
          this.jobState = 'digging';
          this.cyclePhase = 'dig';
          this.cycleTimer = 0;
        }
      } else {
        if (this.lockedIsTruck) {
          if (!this.isTruckTargetValid(truckInfo)) {
            this.jobState = 'returning';
            this.cyclePhase = 'return';
            this.cycleTimer = 0;
            this.cycleStatusMsg = this.transferHost?.isTruckFull?.()
              ? 'Truck full'
              : 'Truck moved out of reach';
            return this.cycleStatusMsg;
          }
          if (truckInfo) {
            this.lockedTargetWorld.copy(truckInfo.center);
          }
        }
        const minSafeY = this.computeMinClearY(truckInfo);
        const bucketY = this.bucketPivot.getPosition().y;
        const aimYaw = (Math.atan2(this.lockedTargetWorld.x - this.pos.x, this.lockedTargetWorld.z - this.pos.z) * 180) / Math.PI;
        const err = Math.abs(normalizeAngleDeg(aimYaw - (this.yawDeg + this.cabLocalYawDeg)));
        if (
          (this.cycleTimer >= EXCAVATION_CONFIG.excavator.reachDurSec &&
            bucketY >= minSafeY - 0.35 &&
            err < 3.0) ||
          this.cycleTimer >= EXCAVATION_CONFIG.excavator.liftMaxDurSec
        ) {
          this.jobState = 'dumping';
          this.cyclePhase = 'tip';
          this.cycleTimer = 0;
        }
      }
    } else if (this.jobState === 'digging') {
      if (this.cyclePhase === 'dig') {
        const digDur = EXCAVATION_CONFIG.excavator.digDurSec;
        const pull = clamp(this.cycleTimer / digDur, 0, 1);
        const dx = this.lockedTargetWorld.x - this.pos.x;
        const dz = this.lockedTargetWorld.z - this.pos.z;
        const dist = Math.hypot(dx, dz) || 1;
        const cutX = this.lockedTargetWorld.x - (dx / dist) * (pull * 1.15);
        const cutZ = this.lockedTargetWorld.z - (dz / dist) * (pull * 1.15);
        const freeSpace = EXCAVATOR_BUCKET_CAPACITY_M3 - this.bucketM3;

        if (this.attachment === 'breaker') {
          this.digResistance = 0.78;
          this.scrapeActive = true;
          this.breakerHammerPhase += dt * 48;
          const res = this.transferHost?.onBreakerStrike?.(
            this.lockedTargetWorld.x,
            this.lockedTargetWorld.y,
            this.lockedTargetWorld.z,
            dt,
          );
          if (res?.shattered) {
            this.cycleStatusMsg = 'Rock broken into chunks!';
            this.digHeldForRepeat = false;
            this.cyclePhase = 'liftHigh';
            this.cycleTimer = 0;
          }
        } else if (freeSpace > 0.01 && !this.teethBlockedSolid) {
          const want = Math.min(freeSpace, DIG_RATE_M3_PER_SEC * dt);
          const scoopedChunks =
            this.transferHost?.tryScoopBrokenRock?.(
              cutX,
              cutZ,
              EXCAVATION_CONFIG.excavator.digRadiusM,
              want,
            ) ?? 0;
          const remWant = Math.max(0, want - scoopedChunks);
          const dug =
            remWant > 0.005
              ? terrain.digBrush(
                  cutX,
                  cutZ,
                  EXCAVATION_CONFIG.excavator.digRadiusM,
                  remWant,
                  protectedFootprints,
                )
              : 0;
          const gained = scoopedChunks + dug;
          if (gained > 0) {
            this.bucketM3 += gained;
            this.scrapeActive = true;
            this.digResistance = clamp(0.45 + 0.45 * (1 - gained / Math.max(want, 1e-4)), 0.45, 0.92);
            this.transferHost?.onDirtMoved(gained);
            this.emitActionParticles(cutX, terrain.sampleHeight(cutX, cutZ) + 0.25, cutZ, dt, false);
          } else {
            this.digResistance = 0.85;
          }
        } else if (this.teethBlockedSolid) {
          this.digResistance = 0.9;
        }

        if (this.cyclePhase === 'dig' && (this.cycleTimer >= digDur || this.bucketM3 >= EXCAVATOR_BUCKET_CAPACITY_M3 * 0.99)) {
          this.cyclePhase = 'curl';
          this.cycleTimer = 0;
          if (this.bucketM3 >= EXCAVATOR_BUCKET_CAPACITY_M3 * 0.99) {
            this.cycleStatusMsg = 'Bucket full';
          }
        }
      } else if (this.cyclePhase === 'curl') {
        if (this.cycleTimer >= EXCAVATION_CONFIG.excavator.curlDurSec) {
          this.cyclePhase = 'liftHigh';
          this.cycleTimer = 0;
        }
      } else if (this.cyclePhase === 'liftHigh') {
        const minSafeY = this.computeMinClearY(truckInfo);
        const bucketY = this.bucketPivot.getPosition().y;
        if (
          (this.cycleTimer >= EXCAVATION_CONFIG.excavator.liftMinDurSec &&
            bucketY >= minSafeY - 0.35) ||
          this.cycleTimer >= EXCAVATION_CONFIG.excavator.liftMaxDurSec
        ) {
          // Hold left click to repeat digging at the exact locked point until bucket is full or rock shattered
          const lockDist = Math.hypot(
            this.lockedTargetWorld.x - this.pos.x,
            this.lockedTargetWorld.z - this.pos.z,
          );
          const stillReachable = lockDist >= EXCAVATOR_MIN_REACH && lockDist <= EXCAVATOR_MAX_REACH;
          const canRepeatBreaker =
            this.attachment === 'breaker' &&
            Boolean(
              this.transferHost?.hasBreakableRockNear?.(
                this.lockedTargetWorld.x,
                this.lockedTargetWorld.z,
              ),
            );
          if (
            this.digHeldForRepeat &&
            ((this.attachment === 'bucket' && this.bucketM3 < EXCAVATOR_BUCKET_CAPACITY_M3 - 0.02) ||
              canRepeatBreaker) &&
            stillReachable
          ) {
            this.jobState = 'reaching';
            this.cyclePhase = 'reach';
            this.cycleTimer = 0;
          } else {
            if (this.bucketM3 >= EXCAVATOR_BUCKET_CAPACITY_M3 - 0.02 && this.digHeldForRepeat) {
              this.cycleStatusMsg = 'Bucket full';
            }
            this.jobState = 'returning';
            this.cyclePhase = 'return';
            this.cycleTimer = 0;
          }
        }
      }
    } else if (this.jobState === 'dumping') {
      if (this.cycleMode === 'unloadTruck' && this.transferHost) {
        if (!this.isTruckTargetValid(truckInfo)) {
          this.jobState = 'returning';
          this.cyclePhase = 'return';
          this.cycleTimer = 0;
          this.cycleStatusMsg = this.transferHost.isTruckFull?.()
            ? 'Truck full'
            : 'Truck moved out of reach';
          return this.cycleStatusMsg;
        }
        if (truckInfo) {
          this.lockedTargetWorld.copy(truckInfo.center);
        }
        const want = Math.min(this.bucketM3, DUMP_RATE_M3_PER_SEC * dt);
        const loaded = this.transferHost.tryLoadNearbyTruck(
          bucketMouth.x,
          bucketMouth.y,
          bucketMouth.z,
          want,
        );
        if (loaded > 0) {
          this.bucketM3 = Math.max(0, this.bucketM3 - loaded);
          this.pourActive = true;
          this.emitActionParticles(bucketMouth.x, bucketMouth.y - 0.1, bucketMouth.z, dt, true);
        }
        const timeout = this.dropHeldForFinish
          ? EXCAVATION_CONFIG.excavator.dumpHoldTimeoutSec
          : EXCAVATION_CONFIG.excavator.dumpTimeoutSec;
        if (this.bucketM3 <= 0.01 || this.transferHost.isTruckFull?.() || this.cycleTimer >= timeout) {
          this.cycleStatusMsg = this.transferHost.isTruckFull?.()
            ? 'Truck full'
            : this.bucketM3 <= 0.01
              ? 'Loaded Haul Truck!'
              : null;
          this.jobState = 'returning';
          this.cyclePhase = 'return';
          this.cycleTimer = 0;
        }
      } else {
        const amount = Math.min(this.bucketM3, DUMP_RATE_M3_PER_SEC * dt);
        const added = terrain.dumpBrush(
          this.lockedTargetWorld.x,
          this.lockedTargetWorld.z,
          EXCAVATION_CONFIG.excavator.dumpRadiusM,
          amount,
          protectedFootprints,
        );
        if (added > 0) {
          this.bucketM3 = Math.max(0, this.bucketM3 - added);
          this.pourActive = true;
          this.transferHost?.onDirtMoved(added);
          this.emitActionParticles(bucketMouth.x, bucketMouth.y - 0.1, bucketMouth.z, dt, true);
        }
        const timeout = this.dropHeldForFinish
          ? EXCAVATION_CONFIG.excavator.dumpHoldTimeoutSec
          : EXCAVATION_CONFIG.excavator.dumpTimeoutSec;
        if (this.bucketM3 <= 0.01 || added <= 0 || this.cycleTimer >= timeout) {
          this.jobState = 'returning';
          this.cyclePhase = 'return';
          this.cycleTimer = 0;
        }
      }
    } else if (this.jobState === 'returning') {
      if (this.cycleTimer >= EXCAVATION_CONFIG.excavator.returnDurSec) {
        this.jobState = 'idle';
        this.cyclePhase = 'idleAim';
        this.cycleTimer = 0;
        if (this.queuedJob) {
          const next = this.queuedJob;
          this.queuedJob = null;
          const nextMsg = this.startQueuedJobAfterValidation(next, terrain, truckInfo);
          if (nextMsg) this.cycleStatusMsg = nextMsg;
        }
      }
    }

    return this.cycleStatusMsg;
  }

  private submitValidatedJob(job: ExcavatorJobTarget): string | null {
    if (this.jobState === 'idle') {
      this.startLockedJob(job);
      return null;
    }
    this.queuedJob = job;
    return null;
  }

  private startQueuedJobAfterValidation(
    job: ExcavatorJobTarget,
    terrain: TerrainSurface,
    truckInfo: { center: Vec3; topY: number; radius: number } | null,
  ): string | null {
    if (job.kind === 'dig') {
      if (this.bucketM3 >= EXCAVATOR_BUCKET_CAPACITY_M3 - 0.02) return 'Bucket full';
      const dist = Math.hypot(job.x - this.pos.x, job.z - this.pos.z);
      if (dist < EXCAVATOR_MIN_REACH || dist > EXCAVATOR_MAX_REACH) return 'Out of reach';
      const water = terrain.sampleWaterState?.(job.x, job.z);
      if (
        (terrain.isDiggableAt && !terrain.isDiggableAt(job.x, job.z)) ||
        (water && water.depth > 0.45)
      ) {
        return 'Cannot dig here';
      }
      this.startLockedJob(job);
      return null;
    }
    if (this.bucketM3 <= 0.02) return 'Bucket empty';
    if (job.isTruck) {
      if (!this.isTruckTargetValid(truckInfo)) {
        return this.transferHost?.isTruckFull?.() ? 'Truck full' : 'Out of reach';
      }
      if (truckInfo) {
        job.x = truckInfo.center.x;
        job.y = truckInfo.topY;
        job.z = truckInfo.center.z;
      }
    } else {
      const dist = Math.hypot(job.x - this.pos.x, job.z - this.pos.z);
      if (dist < EXCAVATOR_MIN_REACH || dist > EXCAVATOR_MAX_REACH) return 'Out of reach';
    }
    this.startLockedJob(job);
    return null;
  }

  private startLockedJob(job: ExcavatorJobTarget): void {
    this.manualBoomOffsetM = 0;
    this.travelFoldActive = false;
    this.cabReturnActive = false;
    this.cabReturnTimer = 0;
    this.postCabReturnEaseTimer = 0;
    this.lockedTargetWorld.set(job.x, job.y, job.z);
    this.lockedIsTruck = job.isTruck;
    this.cycleMode =
      job.kind === 'dig' ? 'dig' : job.isTruck ? 'unloadTruck' : 'dumpGround';
    this.bucketTipWorld.copy(this.lockedTargetWorld);
    this.jobState = 'turning';
    this.cyclePhase = 'swing';
    this.cycleTimer = 0;
  }

  private isTruckTargetValid(
    truckInfo: { center: Vec3; topY: number; radius: number } | null,
  ): boolean {
    if (!truckInfo) return false;
    if (this.transferHost?.isTruckFull?.()) return false;
    const dist = Math.hypot(truckInfo.center.x - this.pos.x, truckInfo.center.z - this.pos.z);
    return dist >= EXCAVATOR_MIN_REACH - 0.3 && dist <= EXCAVATOR_MAX_REACH + 0.8;
  }

  private computeMinClearY(
    truckInfo: { center: Vec3; topY: number; radius: number } | null,
  ): number {
    const baseSafe = this.pos.y + 3.0;
    if (!truckInfo) return baseSafe;
    const distToTruck = Math.hypot(truckInfo.center.x - this.pos.x, truckInfo.center.z - this.pos.z);
    if (distToTruck <= EXCAVATOR_MAX_REACH + 2.2) {
      return Math.max(baseSafe, truckInfo.topY + 1.15);
    }
    return baseSafe;
  }

  private emitActionParticles(x: number, y: number, z: number, dt: number, isDump: boolean): void {
    if (!this.particles) return;
    this.particleTimer += dt;
    if (this.particleTimer < 0.06) return;
    this.particleTimer = 0;

    for (let i = 0; i < 2; i++) {
      this.particles.emitDirtChunk(
        x + (Math.random() - 0.5) * 0.6,
        y + 0.35,
        z + (Math.random() - 0.5) * 0.6,
        (Math.random() - 0.5) * 3.4,
        isDump ? 1.5 + Math.random() * 1.5 : 3.2 + Math.random() * 2.2,
        (Math.random() - 0.5) * 3.4,
        0.9 + Math.random() * 0.45,
      );
    }
    this.particles.emitDust(
      x + (Math.random() - 0.5) * 0.8,
      y + 0.3,
      z + (Math.random() - 0.5) * 0.8,
      (Math.random() - 0.5) * 1.2,
      1.2 + Math.random() * 0.8,
      (Math.random() - 0.5) * 1.2,
      0.55,
      1.55,
      0.85,
    );
  }

  private updateTrackTilt(
    terrain: TerrainSurface,
    alpha: number,
    collision?: CollisionWorld,
  ): void {
    const yawRad = (this.yawDeg * Math.PI) / 180;
    const fwdX = Math.sin(yawRad);
    const fwdZ = Math.cos(yawRad);
    const rightX = Math.cos(yawRad);
    const rightZ = -Math.sin(yawRad);

    const hx = 1.15;
    const hz = 1.65;

    const sampleTrack = (wx: number, wz: number) =>
      collision
        ? collision.queryGroundSurface(terrain, wx, wz, this.pos.y, 0.72).height
        : terrain.sampleHeight(wx, wz);

    // Sample 6 grouser points along left & right tracks + center carbody belly (zero per-step allocations)
    const heights = this.trackHeightsScratch;
    for (let i = 0; i < 6; i++) {
      const lx = i % 2 === 0 ? -hx : hx;
      const lz = i < 2 ? hz : i < 4 ? 0 : -hz;
      const wx = this.pos.x + fwdX * lz + rightX * lx;
      const wz = this.pos.z + fwdZ * lz + rightZ * lx;
      const hy = sampleTrack(wx, wz);
      heights[i] = hy;
      const tp = this.trackPlanePtsScratch[i];
      tp.lx = lx;
      tp.lz = lz;
      tp.gy = hy;
      if (!this.trackContacts[i]) {
        this.trackContacts[i] = { x: wx, y: hy, z: wz, radius: 0.22, grounded: true };
      } else {
        this.trackContacts[i].x = wx;
        this.trackContacts[i].z = wz;
      }
    }

    const centerH = sampleTrack(this.pos.x, this.pos.z);

    const fit = fitPitchRollFromContacts(this.trackPlanePtsScratch, hz * 2);

    // A full bucket pulls the suspension slightly forward/side toward the cab direction
    const fill = clamp(this.bucketM3 / EXCAVATOR_BUCKET_CAPACITY_M3, 0, 1);
    const cabRelRad = (this.cabLocalYawDeg * Math.PI) / 180;
    const bucketLoadPitch = Math.cos(cabRelRad) * fill * 2.4;
    const bucketLoadRoll = -Math.sin(cabRelRad) * fill * 2.2;

    const targetPitch = clamp(
      fit.pitchDeg - this.pushUpLiftDeg + bucketLoadPitch,
      -34,
      32,
    );
    const targetRoll = clamp(
      fit.rollDeg + bucketLoadRoll,
      -28,
      28,
    );

    this.pitchDeg += (targetPitch - this.pitchDeg) * alpha;
    this.rollDeg += (targetRoll - this.rollDeg) * alpha;

    // Prevent pitch/roll lag from burying front or rear track tips below steep slopes
    if (Math.abs(targetPitch - this.pitchDeg) > 4.5) {
      this.pitchDeg = targetPitch - Math.sign(targetPitch - this.pitchDeg) * 4.5;
    }
    if (Math.abs(targetRoll - this.rollDeg) > 4.5) {
      this.rollDeg = targetRoll - Math.sign(targetRoll - this.rollDeg) * 4.5;
    }

    // Clamp base elevation so EVERY rotated track grouser point & carbody belly stays >= surface height
    setSlopeRotationQuat(this.trackQuatScratch, this.yawDeg, this.pitchDeg, this.rollDeg);
    let minBaseY = centerH - 0.14;
    let avgTrackH = 0;
    for (let i = 0; i < 6; i++) {
      const lx = i % 2 === 0 ? -hx : hx;
      const lz = i < 2 ? hz : i < 4 ? 0 : -hz;
      this.trackOffsetScratch.set(lx, 0, lz);
      this.trackQuatScratch.transformVector(this.trackOffsetScratch, this.trackRotScratch);
      const wx = this.pos.x + this.trackRotScratch.x;
      const wz = this.pos.z + this.trackRotScratch.z;
      const hy = sampleTrack(wx, wz);
      heights[i] = hy;
      avgTrackH += hy;
      this.trackContacts[i].x = wx;
      this.trackContacts[i].z = wz;
      const req = hy - this.trackRotScratch.y;
      if (req > minBaseY) minBaseY = req;
    }
    avgTrackH /= 6;
    const rearPivotLiftY = Math.sin((this.pushUpLiftDeg * Math.PI) / 180) * 1.55;
    const avgY = Math.max(avgTrackH, centerH - 0.14, minBaseY) + rearPivotLiftY;
    this.pos.y += (avgY - this.pos.y) * Math.max(alpha, 0.45);
    if (this.pos.y < minBaseY + rearPivotLiftY) {
      this.pos.y = minBaseY + rearPivotLiftY;
    }

    for (let i = 0; i < 6; i++) {
      const lx = i % 2 === 0 ? -hx : hx;
      const lz = i < 2 ? hz : i < 4 ? 0 : -hz;
      this.trackOffsetScratch.set(lx, 0, lz);
      this.trackQuatScratch.transformVector(this.trackOffsetScratch, this.trackRotScratch);
      const botY = this.pos.y + this.trackRotScratch.y;
      this.trackContacts[i].y = Math.max(heights[i], botY);
      this.trackContacts[i].grounded = botY <= heights[i] + 0.12;
    }
  }

  private getBucketTeethWorld(): Vec3 {
    const wt = this.bucketPivot.getWorldTransform();
    wt.transformPoint(LOCAL_TEETH_TIP, this.teethWorldScratch);
    return this.teethWorldScratch;
  }

  private getBucketMouthWorld(): Vec3 {
    const wt = this.bucketPivot.getWorldTransform();
    wt.transformPoint(LOCAL_BUCKET_MOUTH, this.mouthWorldScratch);
    return this.mouthWorldScratch;
  }

  private solveArmHydraulics(
    dt: number,
    terrain?: TerrainSurface,
    collision?: CollisionWorld,
    otherVehicles: readonly DynamicVehicleCollider[] = [],
  ): void {
    const truckInfo = this.transferHost?.getTruckUnloadTarget?.(this.truckTargetScratch) ?? null;

    if (this.lastBucketLiftHeld !== 0 || this.lastBucketLiftDelta !== 0) {
      this.manualBoomOffsetM = clamp(
        this.manualBoomOffsetM + this.lastBucketLiftHeld * 2.4 * dt + this.lastBucketLiftDelta * 0.28,
        -2.8,
        2.6,
      );
    }

    const defaultDist = 4.6;
    const curCabRad = ((this.yawDeg + this.cabLocalYawDeg) * Math.PI) / 180;
    let aimWorldX = this.pos.x + Math.sin(curCabRad) * defaultDist;
    let aimWorldZ = this.pos.z + Math.cos(curCabRad) * defaultDist;
    let aimWorldY = this.pos.y + 1.95;
    let desiredBucketCurl = this.bucketM3 > 0.05 ? 82 : 10;
    let shouldTurnCabToLocked = false;

    if (this.swapAnimTimer > 0) {
      const prevTimer = this.swapAnimTimer;
      this.swapAnimTimer = Math.max(0, this.swapAnimTimer - dt);
      if (this.pendingSwapAttachment && prevTimer > 0.42 && this.swapAnimTimer <= 0.42) {
        this.setAttachment(this.pendingSwapAttachment);
        this.pendingSwapAttachment = null;
      } else if (this.pendingSwapAttachment && this.swapAnimTimer <= 0) {
        this.setAttachment(this.pendingSwapAttachment);
        this.pendingSwapAttachment = null;
      }
      const swingLift = Math.sin((this.swapAnimTimer / 0.85) * Math.PI);
      aimWorldX = this.pos.x + Math.sin(curCabRad) * defaultDist;
      aimWorldZ = this.pos.z + Math.cos(curCabRad) * defaultDist;
      aimWorldY = this.pos.y + 1.95 + swingLift * 1.45;
      desiredBucketCurl = -35 + swingLift * 110;
      this.hydAudioRate = Math.max(this.hydAudioRate, 0.78);
    } else if (this.jobState === 'idle') {
      if (this.travelFoldActive) {
        // Folded upright travel carry posture: boom raised back, stick tucked cleanly, bucket curled so dirt stays safe
        const travelDist = 3.15;
        aimWorldX = this.pos.x + Math.sin(curCabRad) * travelDist;
        aimWorldZ = this.pos.z + Math.cos(curCabRad) * travelDist;
        aimWorldY = this.pos.y + 2.55 + (this.isActive ? this.manualBoomOffsetM * 0.4 : 0);
        desiredBucketCurl = 84;
      } else {
        // Hovering never turns or moves the arm; keep steady carry posture facing cabLocalYawDeg
        aimWorldX = this.pos.x + Math.sin(curCabRad) * defaultDist;
        aimWorldZ = this.pos.z + Math.cos(curCabRad) * defaultDist;
        aimWorldY = this.pos.y + 1.95 + (this.isActive ? this.manualBoomOffsetM : 0);
        desiredBucketCurl = this.bucketM3 > 0.05 ? 82 : 10;
      }
    } else if (this.jobState === 'turning') {
      shouldTurnCabToLocked = true;
      aimWorldX = this.lockedTargetWorld.x;
      aimWorldZ = this.lockedTargetWorld.z;
      aimWorldY = Math.max(this.pos.y + 3.2, this.computeMinClearY(truckInfo));
      desiredBucketCurl = this.bucketM3 > 0.05 ? 82 : 14;
    } else if (this.jobState === 'reaching') {
      shouldTurnCabToLocked = true;
      aimWorldX = this.lockedTargetWorld.x;
      aimWorldZ = this.lockedTargetWorld.z;
      if (this.cycleMode === 'dig') {
        aimWorldY = this.lockedTargetWorld.y + 0.16;
        desiredBucketCurl = -22;
      } else {
        aimWorldY = Math.max(this.pos.y + 3.4, this.computeMinClearY(truckInfo));
        desiredBucketCurl = 84;
      }
    } else if (this.jobState === 'digging') {
      aimWorldX = this.lockedTargetWorld.x;
      aimWorldZ = this.lockedTargetWorld.z;
      if (this.cyclePhase === 'dig') {
        const pull = clamp(this.cycleTimer / EXCAVATION_CONFIG.excavator.digDurSec, 0, 1);
        const dx = this.lockedTargetWorld.x - this.pos.x;
        const dz = this.lockedTargetWorld.z - this.pos.z;
        const dist = Math.hypot(dx, dz) || 1;
        const pullBack = pull * 1.15;
        aimWorldX = this.lockedTargetWorld.x - (dx / dist) * pullBack;
        aimWorldZ = this.lockedTargetWorld.z - (dz / dist) * pullBack;
        const cutGround = terrain ? terrain.sampleHeight(aimWorldX, aimWorldZ) : this.lockedTargetWorld.y;
        aimWorldY = cutGround + 0.04;
        desiredBucketCurl = -18 + pull * 42;
      } else if (this.cyclePhase === 'curl') {
        aimWorldY = this.lockedTargetWorld.y + 1.25;
        desiredBucketCurl = 86;
      } else {
        aimWorldY = Math.max(this.pos.y + 3.4, this.computeMinClearY(truckInfo));
        desiredBucketCurl = 84;
      }
    } else if (this.jobState === 'dumping') {
      shouldTurnCabToLocked = this.lockedIsTruck;
      aimWorldX = this.lockedTargetWorld.x;
      aimWorldZ = this.lockedTargetWorld.z;
      aimWorldY =
        this.cycleMode === 'unloadTruck' && truckInfo
          ? truckInfo.topY + 0.58
          : this.lockedTargetWorld.y + 1.45;
      desiredBucketCurl = -52;
    } else if (this.jobState === 'returning') {
      aimWorldX = this.pos.x + Math.sin(curCabRad) * defaultDist;
      aimWorldZ = this.pos.z + Math.cos(curCabRad) * defaultDist;
      aimWorldY = Math.max(this.pos.y + 2.5, this.computeMinClearY(truckInfo) * 0.88);
      desiredBucketCurl = this.bucketM3 > 0.05 ? 82 : 12;
    }

    // Full bucket slows cab swing speed realistically; shortest-angle turn with easing & <=1° lock stop
    const fillFrac = clamp(this.bucketM3 / EXCAVATOR_BUCKET_CAPACITY_M3, 0, 1);
    const cabSlewRate = CAB_SLEW_DEG_PER_SEC * (1 - 0.38 * fillFrac);

    const dx = aimWorldX - this.pos.x;
    const dz = aimWorldZ - this.pos.z;
    const rawDist = Math.hypot(dx, dz);

    if (this.cabReturnActive) {
      this.cabReturnTimer = Math.min(this.cabReturnDurationSec, this.cabReturnTimer + dt);
      const t = clamp(this.cabReturnTimer / Math.max(this.cabReturnDurationSec, 0.1), 0, 1);
      // Smooth cubic ease-in-out back to 0° (front of tracks) over ~1 second
      const ease = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      const prevCab = this.cabLocalYawDeg;
      this.cabLocalYawDeg = this.cabReturnStartYawDeg * (1 - ease);
      this.cabSlewSpeedDegSec =
        Math.abs(normalizeAngleDeg(this.cabLocalYawDeg - prevCab)) / Math.max(dt, 1e-4);
      if (t >= 1) {
        this.cabLocalYawDeg = 0;
        this.cabReturnActive = false;
        this.cabSlewSpeedDegSec = 0;
        this.postCabReturnEaseTimer = 1.6;
      }
    } else if (shouldTurnCabToLocked && rawDist > 0.5) {
      const desiredWorldYaw = (Math.atan2(dx, dz) * 180) / Math.PI;
      const desiredLocalCabYaw = normalizeAngleDeg(desiredWorldYaw - this.yawDeg);
      const err = normalizeAngleDeg(desiredLocalCabYaw - this.cabLocalYawDeg);
      const prevCabLocalYaw = this.cabLocalYawDeg;
      if (Math.abs(err) <= 1.0) {
        this.cabLocalYawDeg = desiredLocalCabYaw;
        this.cabSlewSpeedDegSec = 0;
      } else {
        const easedRate = cabSlewRate * clamp(Math.abs(err) / 14, 0.25, 1.0);
        this.cabLocalYawDeg = moveTowardAngleDeg(
          this.cabLocalYawDeg,
          desiredLocalCabYaw,
          easedRate * dt,
        );
        this.cabSlewSpeedDegSec =
          Math.abs(normalizeAngleDeg(this.cabLocalYawDeg - prevCabLocalYaw)) / Math.max(dt, 1e-4);
      }
    } else {
      this.cabSlewSpeedDegSec = 0;
    }

    // Physical anti-clipping floor: teeth follow ground/rock/vehicles and never pass through terrain or self
    const groundAtAim = terrain ? terrain.sampleHeight(aimWorldX, aimWorldZ) : this.pos.y;
    const teethW = this.getBucketTeethWorld();
    const teethDropM = clamp(this.bucketPivot.getPosition().y - teethW.y, 0.22, 0.82);
    const groundAtTeeth = terrain ? terrain.sampleHeight(teethW.x, teethW.z) : groundAtAim;
    let solidBarrierY = Math.max(groundAtAim + 0.02, groundAtTeeth + 0.02);
    this.teethBlockedSolid = false;

    if (collision) {
      const barrier = collision.sampleArmTeethBarrier(
        teethW.x,
        teethW.z,
        0.58,
        teethW.y,
        otherVehicles,
        this.id,
      );
      if (barrier.blocked && barrier.minClearY > solidBarrierY) {
        solidBarrierY = barrier.minClearY;
        this.teethBlockedSolid = barrier.hitRock || barrier.hitVehicle;
      }
    }

    // Prevent bucket teeth from folding inward into the excavator's own chassis/cab
    const reachDist = clamp(rawDist, EXCAVATOR_MIN_REACH, EXCAVATOR_MAX_REACH);
    if (reachDist < 2.85) {
      solidBarrierY = Math.max(solidBarrierY, this.pos.y + 1.85);
    }

    // Track push-up reaction when player forces arm down after bucket is grounded
    const wristMinY = solidBarrierY + teethDropM * (this.cyclePhase === 'dig' && !this.teethBlockedSolid ? 0.72 : 1.0);
    const overPushDownM =
      this.cyclePhase === 'idleAim' && this.manualBoomOffsetM < -0.15
        ? Math.max(0, wristMinY + 0.15 - aimWorldY)
        : 0;
    const targetPushUp = clamp(overPushDownM * 14.5, 0, 20);
    if (this.lastBucketLiftHeld > 0.05 || this.lastBucketLiftDelta > 0 || overPushDownM <= 0.02) {
      this.pushUpLiftDeg = moveToward(this.pushUpLiftDeg, 0, 22 * dt);
    } else {
      this.pushUpLiftDeg = moveToward(this.pushUpLiftDeg, targetPushUp, 26 * dt);
    }

    // Enforce truck bed anti-clipping elevation while slewing over/near haul truck
    let safeAimY = Math.max(aimWorldY, wristMinY);
    if (truckInfo) {
      const tdx = truckInfo.center.x - this.pos.x;
      const tdz = truckInfo.center.z - this.pos.z;
      const tDist = Math.hypot(tdx, tdz);
      if (tDist > 0.5 && tDist <= EXCAVATOR_MAX_REACH + 2.0) {
        const truckYaw = (Math.atan2(tdx, tdz) * 180) / Math.PI;
        const angleToTruck = Math.abs(normalizeAngleDeg(truckYaw - (this.yawDeg + this.cabLocalYawDeg)));
        if (angleToTruck < 34 && this.cyclePhase !== 'dig' && this.cyclePhase !== 'reach') {
          const minTipY = this.cyclePhase === 'tip' ? truckInfo.topY + 0.48 : truckInfo.topY + 1.05;
          safeAimY = Math.max(safeAimY, minTipY);
        }
      }
    }

    const r = Math.max(1.2, reachDist - 0.88);
    const localY = clamp(safeAimY - this.pos.y - 1.71, -2.1, 5.2);
    const dist = clamp(Math.hypot(r, localY), 1.35, BOOM_LEN + STICK_LEN - 0.18);

    const cosElbow = clamp(
      (BOOM_LEN * BOOM_LEN + STICK_LEN * STICK_LEN - dist * dist) / (2 * BOOM_LEN * STICK_LEN),
      -0.96,
      0.96,
    );
    const elbowInternal = Math.acos(cosElbow);
    const cosShoulderOffset = clamp(
      (BOOM_LEN * BOOM_LEN + dist * dist - STICK_LEN * STICK_LEN) / (2 * BOOM_LEN * dist),
      -0.96,
      0.96,
    );

    const baseElev = Math.atan2(localY, r);
    const shoulderElev = baseElev + Math.acos(cosShoulderOffset);

    // Joint limits prevent self-collision against cab roof or tracks
    const targetBoomPitch = clamp(-(shoulderElev * 180) / Math.PI, -76, 14);
    const targetStickPitch = clamp(((Math.PI - elbowInternal) * 180) / Math.PI, 18, 142);
    const clampedBucket = clamp(desiredBucketCurl, -58, 90);

    // Digging resistance slows arm joints & triggers hydraulic shake
    const armRateScale = 1 - 0.48 * this.digResistance;
    this.armShakeTime += dt * (this.digResistance > 0.1 ? 46 : 8);

    const prevBoom = this.boomPitchDeg;
    const prevStick = this.stickPitchDeg;
    this.boomPitchDeg = moveToward(this.boomPitchDeg, targetBoomPitch, BOOM_RATE_DEG_PER_SEC * armRateScale * dt);
    this.stickPitchDeg = moveToward(this.stickPitchDeg, targetStickPitch, STICK_RATE_DEG_PER_SEC * armRateScale * dt);
    this.bucketCurlDeg = moveToward(this.bucketCurlDeg, clampedBucket, BUCKET_RATE_DEG_PER_SEC * armRateScale * dt);
    const armRate =
      (Math.abs(this.boomPitchDeg - prevBoom) + Math.abs(this.stickPitchDeg - prevStick)) /
      Math.max(dt * 95, 1e-3);
    this.hydAudioRate = clamp(armRate, 0, 1);
  }

  private syncTransforms(): void {
    const shakeDeg =
      this.digResistance > 0.08 ? Math.sin(this.armShakeTime) * 0.72 * this.digResistance : 0;
    this.entity.setPosition(this.pos);
    setSlopeRotationQuat(this.trackQuatScratch, this.yawDeg, this.pitchDeg, this.rollDeg);
    this.chassisPivot.setRotation(this.trackQuatScratch);
    this.cabPivot.setLocalEulerAngles(0, this.cabLocalYawDeg, 0);
    this.boomPivot.setLocalEulerAngles(this.boomPitchDeg + shakeDeg * 0.55, 0, 0);
    this.stickPivot.setLocalEulerAngles(this.stickPitchDeg - shakeDeg * 0.4, 0, 0);
    this.bucketPivot.setLocalEulerAngles(this.bucketCurlDeg + shakeDeg * 1.15, 0, 0);

    // Animate visible stick hydraulic rod sliding & H-link pitch proportionally to bucket curl
    const curlNorm = clamp((this.bucketCurlDeg + 58) / 148, 0, 1);
    this.bucketHydRodPivot.setLocalPosition(0, 0.25, 1.55 + curlNorm * 0.48);
    this.bucketLinkPivot.setLocalEulerAngles(-24 + curlNorm * 58, 0, 0);

    // Reciprocate hardened steel chisel bit when hydraulic breaker is hammering
    if (this.attachment === 'breaker') {
      const activeStrike = this.cyclePhase === 'dig' ? Math.sin(this.breakerHammerPhase) * 0.14 : 0;
      this.breakerBitEntity.setLocalPosition(0, -1.04 + activeStrike, 0.32 - activeStrike * 0.28);
    }
  }

  updateVisuals(): void {
    this.syncTransforms();

    const fill = this.bucketM3 / EXCAVATOR_BUCKET_CAPACITY_M3;
    this.bucketDirtEntity.enabled = this.attachment === 'bucket' && fill > 0.02;
    if (fill > 0.02) {
      const s = 0.35 + fill * 0.65;
      this.bucketDirtEntity.setLocalScale(1, s, 1);
    }
  }

  getLightMode(): LightMode {
    return this.lightMode;
  }

  setLightMode(mode: LightMode): void {
    this.lightMode = mode;
    this.cabLampRig.update(mode, this.isBraking, mode !== 'off', 0.5);
    this.boomLampRig.update(mode, false, true, 0.5);
  }

  cycleLightMode(): LightMode {
    this.lightMode = cycleLightMode(this.lightMode);
    return this.lightMode;
  }

  getHeadlightPose(): VehicleLightingState {
    const cabWorldYaw = this.yawDeg + this.cabLocalYawDeg;
    const tilt = this.lightMode === 'dim' ? 13.5 : 9.0;
    const { forward, up } = computeVehicleForwardAndUp(cabWorldYaw, this.pitchDeg, this.rollDeg);
    const origin = localOffsetToWorld(this.pos, cabWorldYaw, this.pitchDeg, this.rollDeg, 0, 2.04, 0.82);
    const aimed = computeAimedHeadlightPose(origin, forward, up, tilt);
    return {
      origin: aimed.origin,
      forward: aimed.beamDir,
      braking: this.isBraking,
      lightsOn: this.lightMode !== 'off',
      lightMode: this.lightMode,
      beamProfile:
        this.lightMode === 'bright'
          ? { range: 52, innerConeDeg: 22, outerConeDeg: 46, intensityMult: 1.5, cheapReach: 19, cheapHalfW: 4.6 }
          : { range: 24, innerConeDeg: 30, outerConeDeg: 58, intensityMult: 0.72, cheapReach: 11, cheapHalfW: 3.8 },
    };
  }

  updateLights(mode: LightMode, isRealLightActive: boolean, ambientBeamStrength: number): void {
    this.lightMode = mode;
    this.cabLampRig.update(mode, this.isBraking, isRealLightActive, ambientBeamStrength);
    this.boomLampRig.update(mode, false, true, ambientBeamStrength);
  }

  getTransform(): { position: Vec3; yaw: number; speedKmh: number } {
    return { position: this.pos, yaw: this.yawDeg, speedKmh: this.speedKmh };
  }

  getCameraConfig(): CameraTargetConfig {
    this.camTarget.set(this.pos.x, this.pos.y + 1.8, this.pos.z);
    return {
      target: this.camTarget,
      distance: 13.5,
      height: 1.6,
      pitchDeg: 22,
      fovBoost: 3,
      speedPullback: 0.8,
      followYawDeg: this.yawDeg + this.cabLocalYawDeg,
      signedSpeedMs: this.speed,
      throttleInput: this.lastThrottle,
      steerInput: this.lastSteer,
      mode: 'excavator',
      freezeAutoFollow: this.jobState !== 'idle' || this.cabReturnActive,
      isRotatingCab:
        this.jobState === 'idle' &&
        !this.cabReturnActive &&
        this.postCabReturnEaseTimer > 0,
    };
  }

  getHudState(): VehicleHudState {
    const pct = Math.round((this.bucketM3 / EXCAVATOR_BUCKET_CAPACITY_M3) * 100);
    const brakeTag = this.parkingBrake ? ' [BRAKE ON]' : '';
    const pushTag = this.pushUpLiftDeg > 2 ? ' • Front Tracks Lifted' : '';
    const stateTag = this.jobState !== 'idle' ? ` • ${this.jobState.toUpperCase()}` : '';
    const toolLabel = this.attachment === 'breaker' ? 'Breaker' : `Bucket ${pct}% (${this.bucketM3.toFixed(1)} m³)`;
    return {
      id: this.id,
      label: this.label,
      speedKmh: this.speedKmh,
      loadPercent: pct,
      loadLabel: `${toolLabel}${brakeTag}${pushTag}${stateTag}`,
      hint:
        this.attachment === 'breaker'
          ? `Breaker: Left-Click Marked Rock to Hammer • Right-Drag Orbit • Esc Cancel • WASD Drive`
          : `Left-Click Dig (hold repeat) • Right-Click Drop/Load Truck • Right-Drag Orbit • Esc Cancel • WASD Drive`,
    };
  }

  updateHeroIdle(timeSec: number): void {
    this.boomPitchDeg = -28 + Math.sin(timeSec * 1.1) * 1.8;
    this.stickPitchDeg = 76 + Math.sin(timeSec * 1.1 - 0.6) * 2.2;
    this.bucketCurlDeg = 22 + Math.sin(timeSec * 1.6) * 4.5;
    this.updateVisuals();
  }

  serialize(): VehicleSaveData {
    return {
      x: this.pos.x,
      y: this.pos.y,
      z: this.pos.z,
      yaw: this.yawDeg,
      extra: {
        cabYaw: this.cabLocalYawDeg,
        bucketM3: this.bucketM3,
        parkingBrake: this.parkingBrake,
        lightMode: this.lightMode,
        attachment: this.attachment,
        ...(this.paintColorHex ? { paintColor: this.paintColorHex } : {}),
      },
    };
  }

  restore(data: VehicleSaveData): void {
    this.pos.set(data.x, data.y, data.z);
    this.yawDeg = data.yaw;
    if (typeof data.extra?.cabYaw === 'number') this.cabLocalYawDeg = data.extra.cabYaw;
    if (typeof data.extra?.bucketM3 === 'number') this.setBucketM3(data.extra.bucketM3);
    this.parkingBrake = Boolean(data.extra?.parkingBrake);
    const lm = data.extra?.lightMode;
    this.lightMode = lm === 'dim' || lm === 'bright' ? lm : 'off';
    const att = data.extra?.attachment === 'breaker' ? 'breaker' : 'bucket';
    this.setAttachment(att);
    this.setPaintColor(typeof data.extra?.paintColor === 'string' ? data.extra.paintColor : null);
    this.cyclePhase = 'idleAim';
    this.updateVisuals();
  }
}
