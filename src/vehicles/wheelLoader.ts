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
  DIRT_DENSITY_KG_PER_M3,
  GRAVITY_VECTOR_Y,
  VEHICLE_PHYSICS_CONFIG,
  computeLongitudinalSlopeStep,
} from './physicsConfig';

import { EXCAVATION_CONFIG } from './excavationConfig';

export const LOADER_CAPACITY_M3 = EXCAVATION_CONFIG.loader.bucketCapacityM3;
const WHEEL_RADIUS = 0.78;
const WHEEL_WIDTH = 0.56;
const LOADER_HULL_POINTS: HullClearanceSpec[] = [
  { localX: 0, localZ: 0.35, clearanceM: 0.5 },
  { localX: 0, localZ: -2.25, clearanceM: 0.54 },
  { localX: -0.9, localZ: 2.05, clearanceM: 0.44 },
  { localX: 0.9, localZ: 2.05, clearanceM: 0.44 },
];

const LOADER_YELLOW = '#F2A91A';
const LOADER_DARK = '#2B3038';
const GLASS_TINT = '#A5DDF5';
const PISTON_CHROME = '#E8EEF2';
const STEEL_EDGE = '#4A525D';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export interface LoaderTransferHost {
  tryLoadDumpTruck(worldX: number, worldY: number, worldZ: number, amountM3: number): number;
  tryScoopBrokenRock?(worldX: number, worldZ: number, radius: number, maxTakeM3: number): number;
}

/**
 * Articulated Front-End Wheel Loader with lift arms, hydraulic bucket curl,
 * ground loose-dirt Push Mode, Scoop & Lift Dump Mode, slope rollback, parking brake,
 * and shared `WheelBatcher` treaded wheels.
 */
export class WheelLoader implements IVehicle {
  readonly id = 'wheelLoader' as const;
  readonly label = 'Wheel Loader';

  readonly entity: Entity;
  private readonly rearPivot: Entity;
  private readonly frontFramePivot: Entity;
  private readonly seatAnchor: Entity;
  private readonly liftArmPivot: Entity;
  private readonly bucketPivot: Entity;
  private readonly bucketDirtEntity: Entity;
  private readonly rearQuatScratch = new Quat();

  private readonly wheelSlots: number[] = [];
  private wheelSpinDeg = 0;

  private readonly pos = new Vec3(-2, 0, -23);
  private yawDeg = 14;
  private articulationDeg = 0;
  private speed = 0;
  private speedKmh = 0;
  private lastThrottle = 0;
  private lastSteer = 0;
  private pitchDeg = 0;
  private rollDeg = 0;
  private pitchVel = 0;
  private rollVel = 0;
  private verticalVel = 0;

  private parkingBrake = false;
  private isBraking = false;
  private lightMode: LightMode = 'off';
  private waterDepth = 0;
  private paintColorHex: string | null = null;
  private readonly paintHandles: PaintableMeshHandle[] = [];
  private readonly frontLampRig: VehicleLampRig;
  private readonly rearLampRig: VehicleLampRig;

  /** 0 = ground level push/scoop, 1 = raised high above truck bed. */
  private armHeightNorm = 0.08;
  private bucketCurlDeg = 6;
  private bucketM3 = 0;

  private pushActive = false;
  private scoopActive = false;
  private pourActive = false;
  private hydAudioRate = 0;
  private wheelSpinFactor = 0;
  private engineStrainFactor = 0;
  private dustTimer = 0;
  private particleTimer = 0;

  private readonly camTarget = new Vec3();
  private readonly scratchWheelPos = new Vec3();
  private readonly scratchWheelQuat = new Quat();
  private readonly bucketCenterScratch = new Vec3();
  private readonly mountEntryScratch = new Vec3();
  private readonly mountSeatScratch = new Vec3();
  private readonly slopeNormalScratch = new Vec3(0, 1, 0);
  private readonly particles: ParticlePool | null;
  private readonly wheelBatcher: WheelBatcher | null;
  private transferHost: LoaderTransferHost | null = null;
  private readonly wheelSpecs: WheelContactSpec[] = [
    { localX: -1.25, localZ: 1.5, radius: WHEEL_RADIUS, halfWidth: WHEEL_WIDTH * 0.5, isFront: true },
    { localX: 1.25, localZ: 1.5, radius: WHEEL_RADIUS, halfWidth: WHEEL_WIDTH * 0.5, isFront: true },
    { localX: -1.25, localZ: -1.28, radius: WHEEL_RADIUS, halfWidth: WHEEL_WIDTH * 0.5, isFront: false },
    { localX: 1.25, localZ: -1.28, radius: WHEEL_RADIUS, halfWidth: WHEEL_WIDTH * 0.5, isFront: false },
  ];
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

    this.entity = new Entity('WheelLoaderRoot');
    this.rearPivot = new Entity('WheelLoaderRear');
    this.frontFramePivot = new Entity('WheelLoaderFrontFrame');
    this.seatAnchor = new Entity('WheelLoaderSeatAnchor');
    this.liftArmPivot = new Entity('WheelLoaderLiftArms');
    this.bucketPivot = new Entity('WheelLoaderBucket');
    this.bucketDirtEntity = new Entity('WheelLoaderBucketDirt');

    this.entity.addChild(this.rearPivot);
    this.rearPivot.addChild(this.frontFramePivot);
    this.frontFramePivot.setLocalPosition(0, 0, 0.35);

    this.seatAnchor.setLocalPosition(0, 1.85, -0.35);
    this.rearPivot.addChild(this.seatAnchor);

    this.liftArmPivot.setLocalPosition(0, 1.48, 0.42);
    this.frontFramePivot.addChild(this.liftArmPivot);

    this.bucketPivot.setLocalPosition(0, -0.68, 2.25);
    this.liftArmPivot.addChild(this.bucketPivot);

    this.bucketDirtEntity.enabled = false;
    this.bucketPivot.addChild(this.bucketDirtEntity);

    // Rear power module, ROPS cab, hood louvers, exhaust, mirrors & beacon
    const rearParts: GeometryPart[] = [
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(1.12, 0.42, 1.25), radius: 0.08 }),
        transform: trsMatrix(0, 0.92, -0.95),
        colorHex: LOADER_DARK,
        atlasTile: [1, 0, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(1.18, 0.46, 0.32), radius: 0.1 }),
        transform: trsMatrix(0, 0.96, -2.05),
        colorHex: LOADER_YELLOW,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.92, 0.08, 0.04) }),
        transform: trsMatrix(0, 0.94, -2.38),
        colorHex: PALETTE.truckRed,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.86, 0.56, 0.84), radius: 0.1 }),
        transform: trsMatrix(0, 1.62, -1.28),
        colorHex: LOADER_YELLOW,
        atlasTile: [0, 0, 2, 2],
      },
      // Side engine cooling vents
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.04, 0.32, 0.52) }),
        transform: trsMatrix(-0.87, 1.64, -1.25),
        colorHex: LOADER_DARK,
        atlasTile: [0, 1, 2, 2],
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.04, 0.32, 0.52) }),
        transform: trsMatrix(0.87, 1.64, -1.25),
        colorHex: LOADER_DARK,
        atlasTile: [0, 1, 2, 2],
      },
      // Rear fender arches
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.32, 0.08, 0.86), radius: 0.04 }),
        transform: trsMatrix(-1.26, 1.62, -1.28),
        colorHex: LOADER_DARK,
        atlasTile: [1, 0, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.32, 0.08, 0.86), radius: 0.04 }),
        transform: trsMatrix(1.26, 1.62, -1.28),
        colorHex: LOADER_DARK,
        atlasTile: [1, 0, 2, 2],
      },
      // Vertical exhaust pipe & angled tip
      {
        geometry: new CylinderGeometry({ radius: 0.09, height: 1.05, capSegments: 10 }),
        transform: trsMatrix(0.62, 2.48, -1.52),
        colorHex: LOADER_DARK,
        atlasTile: [1, 0, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.08, height: 0.28, capSegments: 10 }),
        transform: trsMatrix(0.62, 3.06, -1.58, -32, 0, 0),
        colorHex: PISTON_CHROME,
        atlasTile: [0, 0, 2, 2],
      },
      // Cab floor, ROPS pillars & overhanging roof
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.9, 0.14, 0.72), radius: 0.04 }),
        transform: trsMatrix(0, 1.46, -0.22),
        colorHex: LOADER_DARK,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.08, 0.68, 0.08) }),
        transform: trsMatrix(-0.82, 2.24, 0.42),
        colorHex: LOADER_DARK,
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.08, 0.68, 0.08) }),
        transform: trsMatrix(0.82, 2.24, 0.42),
        colorHex: LOADER_DARK,
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.08, 0.68, 0.08) }),
        transform: trsMatrix(-0.82, 2.24, -0.74),
        colorHex: LOADER_DARK,
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.08, 0.68, 0.08) }),
        transform: trsMatrix(0.82, 2.24, -0.74),
        colorHex: LOADER_DARK,
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.96, 0.1, 0.86), radius: 0.06 }),
        transform: trsMatrix(0, 2.98, -0.18),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.11, height: 0.18, capSegments: 10 }),
        transform: trsMatrix(0, 3.16, -0.28),
        colorHex: '#FF8C1A',
      },
      // Cab interior seat + steering console
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.28, 0.28, 0.24), radius: 0.05 }),
        transform: trsMatrix(0, 1.82, -0.35),
        colorHex: '#1D2025',
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.07, 0.26, 0.07) }),
        transform: trsMatrix(0, 1.85, 0.18, -22, 0, 0),
        colorHex: LOADER_DARK,
      },
    ];
    if (device && materials) {
      const metalMat = materials.getToonMaterial({
        color: '#FFFFFF',
        vertexColors: true,
        diffuseMap: textures?.vehicleAtlas,
        gloss: 0.3,
        keyTag: textures ? 'veh-atlas-metal' : 'notex',
      });
      const rearHandle = createPaintableMesh(device, rearParts, [LOADER_YELLOW]);
      this.paintHandles.push(rearHandle);
      this.rearPivot.addComponent('render', {
        meshInstances: [
          new MeshInstance(rearHandle.mesh, metalMat),
          new MeshInstance(
            mergeGeometries(
              device,
              [
                {
                  geometry: new BoxGeometry({ halfExtents: new Vec3(0.76, 0.56, 0.54) }),
                  transform: trsMatrix(0, 2.24, -0.16),
                  colorHex: GLASS_TINT,
                },
              ],
              false,
            ),
            materials.getToonMaterial({
              color: GLASS_TINT,
              vertexColors: false,
              opacity: 0.42,
              gloss: 0.78,
              keyTag: 'loader-glass',
            }),
          ),
        ],
        castShadows: true,
        receiveShadows: true,
      });
      if (this.rearPivot.render) {
        this.rearPivot.render.meshInstances[1].castShadow = false;
      }
    }

    // Articulated front chassis frame + mudguards + work lamps
    const frontParts: GeometryPart[] = [
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.95, 0.44, 1.05), radius: 0.08 }),
        transform: trsMatrix(0, 0.94, 0.85),
        colorHex: LOADER_YELLOW,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.45, 0.18, 0.45), radius: 0.06 }),
        transform: trsMatrix(0, 0.88, 0.02),
        colorHex: LOADER_DARK,
        atlasTile: [1, 0, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.32, 0.08, 0.72), radius: 0.04 }),
        transform: trsMatrix(-1.26, 1.62, 1.15),
        colorHex: LOADER_DARK,
        atlasTile: [1, 0, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.32, 0.08, 0.72), radius: 0.04 }),
        transform: trsMatrix(1.26, 1.62, 1.15),
        colorHex: LOADER_DARK,
        atlasTile: [1, 0, 2, 2],
      },
    ];
    if (device && materials) {
      const metalMat = materials.getToonMaterial({
        color: '#FFFFFF',
        vertexColors: true,
        diffuseMap: textures?.vehicleAtlas,
        gloss: 0.3,
        keyTag: textures ? 'veh-atlas-metal' : 'notex',
      });
      const frontHandle = createPaintableMesh(device, frontParts, [LOADER_YELLOW]);
      this.paintHandles.push(frontHandle);
      this.frontFramePivot.addComponent('render', {
        meshInstances: [new MeshInstance(frontHandle.mesh, metalMat)],
        castShadows: false,
        receiveShadows: true,
      });
    }

    // Front fender LEDs on articulating frame + cab roof work lights + red rear tail/brake lamps
    this.frontLampRig = new VehicleLampRig(device ?? undefined, this.frontFramePivot, 'WheelLoaderFront', {
      headlightParts: [
        {
          geometry: new BoxGeometry({ halfExtents: new Vec3(0.14, 0.09, 0.05) }),
          transform: trsMatrix(-0.88, 1.54, 1.89),
        },
        {
          geometry: new BoxGeometry({ halfExtents: new Vec3(0.14, 0.09, 0.05) }),
          transform: trsMatrix(0.88, 1.54, 1.89),
        },
      ],
      tailBrakeParts: [],
      cheapBeamStartZ: 1.94,
      cheapBeamReach: 14.5,
      cheapBeamStartHalfW: 0.9,
      cheapBeamEndHalfW: 3.6,
    });
    this.rearLampRig = new VehicleLampRig(device ?? undefined, this.rearPivot, 'WheelLoaderCab', {
      headlightParts: [
        {
          geometry: new BoxGeometry({ halfExtents: new Vec3(0.13, 0.07, 0.05) }),
          transform: trsMatrix(-0.66, 3.01, 0.68),
        },
        {
          geometry: new BoxGeometry({ halfExtents: new Vec3(0.13, 0.07, 0.05) }),
          transform: trsMatrix(0.66, 3.01, 0.68),
        },
      ],
      tailBrakeParts: [
        {
          geometry: new BoxGeometry({ halfExtents: new Vec3(0.16, 0.08, 0.04) }),
          transform: trsMatrix(-0.88, 1.24, -2.36),
        },
        {
          geometry: new BoxGeometry({ halfExtents: new Vec3(0.16, 0.08, 0.04) }),
          transform: trsMatrix(0.88, 1.24, -2.36),
        },
      ],
      cheapBeamStartZ: 0.72,
      cheapBeamReach: 0.5,
    });

    // Twin Lift Arms + hydraulic cylinder + cross brace
    const liftParts: GeometryPart[] = [
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.1, 0.14, 1.28), radius: 0.04 }),
        transform: trsMatrix(-0.62, -0.32, 1.12, 16, 0, 0),
        colorHex: LOADER_YELLOW,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.1, 0.14, 1.28), radius: 0.04 }),
        transform: trsMatrix(0.62, -0.32, 1.12, 16, 0, 0),
        colorHex: LOADER_YELLOW,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.64, 0.12, 0.12) }),
        transform: trsMatrix(0, -0.22, 1.35),
        colorHex: LOADER_DARK,
        atlasTile: [1, 0, 2, 2],
      },
    ];
    const pistonParts: GeometryPart[] = [
      {
        geometry: new CylinderGeometry({ radius: 0.075, height: 1.05, capSegments: 10 }),
        transform: trsMatrix(-0.56, 0.18, 0.68, 72, 0, 0),
        colorHex: PISTON_CHROME,
      },
      {
        geometry: new CylinderGeometry({ radius: 0.075, height: 1.05, capSegments: 10 }),
        transform: trsMatrix(0.56, 0.18, 0.68, 72, 0, 0),
        colorHex: PISTON_CHROME,
      },
    ];
    if (device && materials) {
      const metalMat = materials.getToonMaterial({
        color: '#FFFFFF',
        vertexColors: true,
        diffuseMap: textures?.vehicleAtlas,
        gloss: 0.3,
        keyTag: textures ? 'veh-atlas-metal' : 'notex',
      });
      this.liftArmPivot.addComponent('render', {
        meshInstances: [
          new MeshInstance(mergeGeometries(device, [...liftParts, ...pistonParts], true), metalMat),
        ],
        castShadows: false,
        receiveShadows: true,
      });
    }

    // Wide serrated front scoop bucket (2.6 m wide)
    const bucketParts: GeometryPart[] = [
      // Bottom floor plate + hardened cutting lip
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(1.28, 0.07, 0.56) }),
        transform: trsMatrix(0, -0.42, 0.54),
        colorHex: LOADER_DARK,
        atlasTile: [1, 1, 2, 2],
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(1.3, 0.055, 0.12) }),
        transform: trsMatrix(0, -0.44, 1.12),
        colorHex: STEEL_EDGE,
        atlasTile: [1, 1, 2, 2],
      },
      // Back spill shield
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(1.28, 0.44, 0.07) }),
        transform: trsMatrix(0, -0.02, 0.04, 10, 0, 0),
        colorHex: LOADER_DARK,
        atlasTile: [1, 1, 2, 2],
      },
      // Side cheek plates
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.07, 0.4, 0.56) }),
        transform: trsMatrix(-1.26, -0.04, 0.54),
        colorHex: STEEL_EDGE,
        atlasTile: [1, 1, 2, 2],
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.07, 0.4, 0.56) }),
        transform: trsMatrix(1.26, -0.04, 0.54),
        colorHex: STEEL_EDGE,
        atlasTile: [1, 1, 2, 2],
      },
      // Top spill guard bar
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(1.28, 0.06, 0.09) }),
        transform: trsMatrix(0, 0.44, 0.08),
        colorHex: LOADER_YELLOW,
        atlasTile: [0, 0, 2, 2],
      },
    ];
    for (let t = 0; t < 6; t++) {
      bucketParts.push({
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.045, 0.045, 0.11) }),
        transform: trsMatrix(-1.0 + t * 0.4, -0.45, 1.24, 6, 0, 0),
        colorHex: '#9BA3AE',
      });
    }
    if (device && materials) {
      const metalMat = materials.getToonMaterial({
        color: '#FFFFFF',
        vertexColors: true,
        diffuseMap: textures?.vehicleAtlas,
        gloss: 0.3,
        keyTag: textures ? 'veh-atlas-metal' : 'notex',
      });
      this.bucketPivot.addComponent('render', {
        meshInstances: [new MeshInstance(mergeGeometries(device, bucketParts, true), metalMat)],
        castShadows: false,
        receiveShadows: true,
      });

      const dirtMesh = mergeGeometries(
        device,
        [
          {
            geometry: new SphereGeometry({ radius: 0.92, latitudeBands: 7, longitudeBands: 10 }),
            transform: trsMatrix(0, -0.1, 0.55, 0, 0, 0, 1.26, 0.52, 0.56),
            colorHex: PALETTE.shadedRock,
            atlasTile: [1, 1, 2, 2],
          },
        ],
        true,
      );
      this.bucketDirtEntity.addComponent('render', {
        meshInstances: [new MeshInstance(dirtMesh, metalMat)],
        castShadows: false,
        receiveShadows: true,
      });
    }

    // 4 oversized tyres via shared WheelBatcher (Front-L, Front-R, Rear-L, Rear-R)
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

  setTransferHost(host: LoaderTransferHost): void {
    this.transferHost = host;
  }

  getBucketM3(): number {
    return this.bucketM3;
  }

  setBucketM3(v: number): void {
    this.bucketM3 = clamp(v, 0, LOADER_CAPACITY_M3);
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
    const loadFrac = this.bucketM3 / LOADER_CAPACITY_M3;
    const slopeStrain = clamp(Math.abs(this.pitchDeg) / 28, 0, 1);
    return {
      hydRate: this.hydAudioRate,
      scraping: this.pushActive || this.scoopActive,
      pouring: this.pourActive,
      loadStrain: clamp(
        Math.max(this.engineStrainFactor, loadFrac * 0.48 + slopeStrain * 0.48) + this.waterDepth * 0.55,
        0,
        1,
      ),
      signedSpeed: this.speed + this.wheelSpinFactor * 6,
      throttle: this.lastThrottle,
    };
  }

  getTotalMassKg(): number {
    return VEHICLE_PHYSICS_CONFIG.wheelLoader.baseMassKg + this.bucketM3 * DIRT_DENSITY_KG_PER_M3;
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
    this.speed = clamp(this.speed + dvx * fwdX + dvz * fwdZ, -12, 16);
  }

  getCollider(): ProtectedFootprint {
    return {
      kind: 'obb',
      x: this.pos.x,
      z: this.pos.z,
      halfWidth: 1.55,
      halfLength: 2.65,
      yawRad: (this.yawDeg * Math.PI) / 180,
    };
  }

  getDynamicColliders(): readonly DynamicVehicleCollider[] {
    const yawRad = (this.yawDeg * Math.PI) / 180;
    const frontYawRad = ((this.yawDeg + this.articulationDeg) * Math.PI) / 180;
    const blade = this.computeBladeWorldPos(frontYawRad);
    return [
      {
        id: this.id,
        footprint: {
          kind: 'obb',
          x: this.pos.x,
          z: this.pos.z,
          halfWidth: 1.5,
          halfLength: 2.35,
          yawRad,
        },
        minY: this.pos.y,
        maxY: this.pos.y + 3.25,
        tag: 'loader-body',
      },
      {
        id: this.id,
        footprint: {
          kind: 'obb',
          x: blade.x,
          z: blade.z,
          halfWidth: 1.32,
          halfLength: 0.65,
          yawRad: frontYawRad,
        },
        minY: blade.y - 0.55,
        maxY: blade.y + 0.85,
        tag: 'loader-bucket',
      },
    ];
  }

  getBoardingMountInfo(terrain: TerrainSurface): BoardingMountInfo {
    const yawRad = (this.yawDeg * Math.PI) / 180;
    const rightX = Math.cos(yawRad);
    const rightZ = -Math.sin(yawRad);
    const fwdX = Math.sin(yawRad);
    const fwdZ = Math.cos(yawRad);
    const b = terrain.halfSize - 6;
    const ex = clamp(this.pos.x - rightX * 2.1 - fwdX * 0.2, -b, b);
    const ez = clamp(this.pos.z - rightZ * 2.1 - fwdZ * 0.2, -b, b);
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
    // Active driver controlled by VehicleManager
  }

  exit(): void {
    this.speed *= 0.25;
    this.pushActive = false;
    this.scoopActive = false;
    this.pourActive = false;
    this.hydAudioRate = 0;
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
    this.articulationDeg = 0;
    this.armHeightNorm = 0.08;
    this.bucketCurlDeg = 6;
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
    this.stepPhysics(dt, 0, 0, false, false, false, 0, 0, terrain, collision, otherVehicles, true);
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
      input.actionJustPressed,
      input.actionHeld,
      input.bucketLiftHeld,
      input.bucketLiftDelta,
      terrain,
      collision,
      otherVehicles,
      false,
    );
  }

  private computeBladeWorldPos(frontYawRad: number): Vec3 {
    const fX = Math.sin(frontYawRad);
    const fZ = Math.cos(frontYawRad);
    const reachDist = 2.6 + (1 - Math.abs(this.armHeightNorm - 0.5) * 0.6) * 0.5;
    const armY = 0.28 + this.armHeightNorm * 2.55;
    this.bucketCenterScratch.set(
      this.pos.x + fX * reachDist,
      this.pos.y + armY,
      this.pos.z + fZ * reachDist,
    );
    return this.bucketCenterScratch;
  }

  private stepPhysics(
    dt: number,
    throttle: number,
    steerInput: number,
    footBrake: boolean,
    actionJustPressed: boolean,
    actionHeld: boolean,
    liftHeld: number,
    liftDelta: number,
    terrain: TerrainSurface,
    collision: CollisionWorld,
    otherVehicles: readonly DynamicVehicleCollider[],
    passive: boolean,
  ): void {
    this.isBraking =
      this.parkingBrake ||
      (!passive &&
        (footBrake ||
          (throttle < -0.15 && this.speed > 0.35) ||
          (throttle > 0.15 && this.speed < -0.35)));
    this.pushActive = false;
    this.scoopActive = false;
    this.pourActive = false;
    this.hydAudioRate = 0;

    const loadFrac = this.bucketM3 / LOADER_CAPACITY_M3;
    const looseDepth = terrain.sampleLooseDepth(this.pos.x, this.pos.z);
    const water = terrain.sampleWaterState?.(this.pos.x, this.pos.z);
    if (water) {
      this.waterDepth = water.depth;
    }
    const weatherGrip = terrain.getWeatherGripFactor?.() ?? 1.0;
    const accel = (12.8 - loadFrac * 3.8) * (1 / (1 + this.waterDepth * 0.92)) * (0.7 + 0.3 * weatherGrip);

    this.lastThrottle = passive ? 0 : throttle;
    this.lastSteer = passive ? 0 : steerInput;

    // Articulated frame steering (-26..+26 deg)
    if (!passive) {
      const targetArtic = -steerInput * 26;
      this.articulationDeg += (targetArtic - this.articulationDeg) * (1 - Math.exp(-8 * dt));
    }

    const yawRad = (this.yawDeg * Math.PI) / 180;
    const fwdX = Math.sin(yawRad);
    const fwdZ = Math.cos(yawRad);

    collision.queryGroundSurface(
      terrain,
      this.pos.x,
      this.pos.z,
      this.pos.y,
      0.82,
      this.slopeNormalScratch,
    );
    const downhillFwd = this.slopeNormalScratch.x * fwdX + this.slopeNormalScratch.z * fwdZ;
    const loaderSlope = computeLongitudinalSlopeStep({
      profile: VEHICLE_PHYSICS_CONFIG.wheelLoader,
      totalMassKg: this.getTotalMassKg(),
      currentSpeedMs: this.speed,
      throttle: passive ? 0 : throttle,
      maxFwdSpeedMs: 14.5 - loadFrac * 2.5,
      maxRevSpeedMs: 8.2 - loadFrac * 1.1,
      downhillFwd,
      normalY: this.slopeNormalScratch.y,
      surfaceGripMul: weatherGrip,
      waterDepth: this.waterDepth,
      looseDepth,
      parkingBrake: this.parkingBrake,
      footBrake: !passive && footBrake,
      dt,
    });
    this.speed = loaderSlope.nextSpeedMs;
    this.wheelSpinFactor = loaderSlope.wheelSpin;
    this.engineStrainFactor = loaderSlope.engineStrain;
    void accel;

    if (!passive && Math.abs(this.speed) > 0.2 && Math.abs(this.articulationDeg) > 1.0) {
      const turnDir = this.speed >= 0 ? 1 : -1;
      const angularRate = (this.articulationDeg / 26) * 76 * clamp(Math.abs(this.speed) / 4.2, 0.3, 1.0);
      this.yawDeg += angularRate * turnDir * dt;
    }

    const activeYawRad = (this.yawDeg * Math.PI) / 180;
    const afwdX = Math.sin(activeYawRad);
    const afwdZ = Math.cos(activeYawRad);
    let vx = afwdX * this.speed;
    let vz = afwdZ * this.speed;

    if (water && water.depth > 0.14 && water.flowSpeed > 0.05) {
      const flowWeight = clamp(water.depth * 0.48, 0, 0.85) * (this.parkingBrake ? 0.25 : 1.0);
      vx += water.flowX * water.flowSpeed * flowWeight;
      vz += water.flowZ * water.flowSpeed * flowWeight;
    }

    const climbStepM =
      !passive && (Math.abs(throttle) > 0.1 || Math.abs(this.speed) > 1.5) ? 0.82 : 0.42;
    const travelDist = Math.hypot(vx, vz) * dt + Math.abs(this.verticalVel) * dt;
    const substeps = Math.min(6, Math.max(1, Math.ceil(travelDist / 0.35)));
    const subDt = dt / substeps;

    this.suspState.posY = this.pos.y;
    this.suspState.verticalVel = this.verticalVel;
    this.suspState.pitchDeg = this.pitchDeg;
    this.suspState.rollDeg = this.rollDeg;
    this.suspState.pitchVel = this.pitchVel;
    this.suspState.rollVel = this.rollVel;

    const sampleGround = (wx: number, wz: number, refY: number) =>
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
          1.55,
          2.5,
          activeYawRad,
          vx,
          vz,
          otherVehicles,
          this.id,
          this.suspState.posY,
          this.suspState.posY + 3.25,
          { vehicleY: this.suspState.posY, maxStepM: climbStepM },
        );
        this.pos.x = res.x;
        this.pos.z = res.z;
        if (res.collided) {
          const hitDot = Math.abs(afwdX * res.normalX + afwdZ * res.normalZ);
          const keepFrac = hitDot >= 0.72 ? 0.22 : clamp(1 - hitDot * 0.42, 0.62, 0.94);
          this.speed *= keepFrac;
          vx = afwdX * this.speed;
          vz = afwdZ * this.speed;
          if (hitDot < 0.72 && Math.abs(this.speed) > 0.8) {
            const cross = afwdX * res.normalZ - afwdZ * res.normalX;
            this.yawDeg += Math.sign(cross || 1) * 12 * subDt;
          }
        }
      }

      // Compute exact articulated front wheel & bucket corner world XZ coordinates
      const artYawRad = ((this.yawDeg + this.articulationDeg) * Math.PI) / 180;
      const artFwdX = Math.sin(artYawRad);
      const artFwdZ = Math.cos(artYawRad);
      const artRightX = Math.cos(artYawRad);
      const artRightZ = -Math.sin(artYawRad);
      const pivotX = this.pos.x + afwdX * 0.35;
      const pivotZ = this.pos.z + afwdZ * 0.35;
      this.wheelSpecs[0].worldX = pivotX + artFwdX * 1.15 - artRightX * 1.25;
      this.wheelSpecs[0].worldZ = pivotZ + artFwdZ * 1.15 - artRightZ * 1.25;
      this.wheelSpecs[1].worldX = pivotX + artFwdX * 1.15 + artRightX * 1.25;
      this.wheelSpecs[1].worldZ = pivotZ + artFwdZ * 1.15 + artRightZ * 1.25;
      LOADER_HULL_POINTS[2].worldX = pivotX + artFwdX * 1.85 - artRightX * 0.95;
      LOADER_HULL_POINTS[2].worldZ = pivotZ + artFwdZ * 1.85 - artRightZ * 0.95;
      LOADER_HULL_POINTS[3].worldX = pivotX + artFwdX * 1.85 + artRightX * 0.95;
      LOADER_HULL_POINTS[3].worldZ = pivotZ + artFwdZ * 1.85 + artRightZ * 0.95;

      solveGroundSuspensionStep(
        subDt,
        this.pos.x,
        this.pos.z,
        this.yawDeg,
        this.wheelSpecs,
        LOADER_HULL_POINTS,
        {
          wheelbaseM: 2.78,
          trackWidthM: 2.5,
          maxCompressionM: 0.26,
          maxDroopM: 0.28,
          cargoSagM: loadFrac * 0.08,
          pitchClampDeg: 32,
          rollClampDeg: 26,
          springK: 58,
          damperC: 9.5,
          rotSpringK: 44,
          rotDamperC: 8.5,
          gravity: GRAVITY_VECTOR_Y,
          allowAirborne: true,
        },
        this.suspState,
        sampleGround,
      );
    }

    this.pos.y = this.suspState.posY;
    this.verticalVel = this.suspState.verticalVel;
    this.pitchDeg = this.suspState.pitchDeg;
    this.rollDeg = this.suspState.rollDeg;
    this.pitchVel = this.suspState.pitchVel;
    this.rollVel = this.suspState.rollVel;

    this.speedKmh = Math.abs(this.speed) * 3.6;
    this.wheelSpinDeg += (((this.speed + this.wheelSpinFactor * 11) * dt) / WHEEL_RADIUS) * (180 / Math.PI);

    // Hydraulic boom raise/lower (PageUp/Down, Shift+Wheel, or Mobile Arm Up/Down)
    if (!passive) {
      const prevArm = this.armHeightNorm;
      if (Math.abs(liftHeld) > 0.01) {
        this.armHeightNorm = clamp(this.armHeightNorm + liftHeld * 0.52 * dt, 0, 1);
      }
      if (Math.abs(liftDelta) > 0.001) {
        this.armHeightNorm = clamp(this.armHeightNorm + liftDelta * 0.075, 0, 1);
      }
      if (Math.abs(this.armHeightNorm - prevArm) > 0.001) {
        this.hydAudioRate = 0.85;
      }

      const frontYawRad = ((this.yawDeg + this.articulationDeg) * Math.PI) / 180;
      const blade = this.computeBladeWorldPos(frontYawRad);
      const bladeDirX = Math.sin(frontYawRad);
      const bladeDirZ = Math.cos(frontYawRad);
      const protectedFootprints = this.collectFootprints(otherVehicles);

      const actionActive = actionJustPressed || actionHeld;
      let targetCurl = this.bucketM3 > 0.05 ? -26 : 6;

      if (actionActive) {
        // Decide Scoop vs Dump intuitively by arm height & fill
        const shouldDump =
          this.bucketM3 > 0.04 && (this.armHeightNorm >= 0.28 || this.bucketM3 >= LOADER_CAPACITY_M3 * 0.9);
        if (shouldDump) {
          targetCurl = 62;
          this.hydAudioRate = Math.max(this.hydAudioRate, 0.72);
          const pourStep = Math.min(this.bucketM3, EXCAVATION_CONFIG.loader.dumpRateM3PerSec * dt);
          const truckLoaded =
            this.armHeightNorm >= 0.38 && this.transferHost
              ? this.transferHost.tryLoadDumpTruck(blade.x, blade.y, blade.z, pourStep)
              : 0;
          if (truckLoaded > 0.0005) {
            this.bucketM3 = Math.max(0, this.bucketM3 - truckLoaded);
            this.pourActive = true;
            this.emitDirtSpray(blade.x, blade.y - 0.3, blade.z, dt);
          } else {
            const added = terrain.dumpBrush(
              blade.x + bladeDirX * 0.45,
              blade.z + bladeDirZ * 0.45,
              EXCAVATION_CONFIG.loader.dumpRadiusM,
              pourStep,
              protectedFootprints,
            );
            if (added > 0.0005) {
              this.bucketM3 = Math.max(0, this.bucketM3 - added);
              this.pourActive = true;
              this.emitDirtSpray(blade.x + bladeDirX * 0.45, blade.y - 0.25, blade.z + bladeDirZ * 0.45, dt);
            }
          }
        } else if (this.bucketM3 < LOADER_CAPACITY_M3 - 0.02 && this.armHeightNorm <= 0.35) {
          targetCurl = -28;
          this.hydAudioRate = Math.max(this.hydAudioRate, 0.78);
          const takeRoom = Math.min(
            LOADER_CAPACITY_M3 - this.bucketM3,
            EXCAVATION_CONFIG.loader.scoopRateM3PerSec * dt,
          );
          const scoopedChunks =
            this.transferHost?.tryScoopBrokenRock?.(
              blade.x + bladeDirX * 0.35,
              blade.z + bladeDirZ * 0.35,
              EXCAVATION_CONFIG.loader.scoopRadiusM,
              takeRoom,
            ) ?? 0;
          const remTake = Math.max(0, takeRoom - scoopedChunks);
          const dug =
            remTake > 0.005
              ? terrain.digBrush(
                  blade.x + bladeDirX * 0.35,
                  blade.z + bladeDirZ * 0.35,
                  EXCAVATION_CONFIG.loader.scoopRadiusM,
                  remTake,
                  protectedFootprints,
                )
              : 0;
          const gained = scoopedChunks + dug;
          if (gained > 0.0005) {
            this.bucketM3 = clamp(this.bucketM3 + gained, 0, LOADER_CAPACITY_M3);
            this.scoopActive = true;
            this.emitDirtSpray(blade.x + bladeDirX * 0.35, terrain.sampleHeight(blade.x, blade.z) + 0.3, blade.z + bladeDirZ * 0.35, dt);
          }
        }
      } else if (this.armHeightNorm <= 0.2 && this.speed > 0.45 && terrain.scrapeLooseBrush) {
        // Push mode: lowered blade scrapes loose dirt underfoot & heaps it into a growing forward berm
        const maxPush = Math.min(1.6, this.speed * 0.45) * dt;
        const scrapeX = blade.x - bladeDirX * 0.2;
        const scrapeZ = blade.z - bladeDirZ * 0.2;
        const bermX = blade.x + bladeDirX * 1.65;
        const bermZ = blade.z + bladeDirZ * 1.65;
        const scraped = terrain.scrapeLooseBrush(scrapeX, scrapeZ, 1.85, maxPush, protectedFootprints);
        if (scraped > 0.0005) {
          const dumped = terrain.dumpBrush(bermX, bermZ, 1.85, scraped, protectedFootprints);
          if (dumped < scraped - 0.0001) {
            // Re-credit any blocked fraction cleanly so zero dirt volume is lost
            terrain.dumpBrush(scrapeX, scrapeZ, 1.85, scraped - dumped);
          }
          if (dumped > 0.0005) {
            this.pushActive = true;
            this.emitDirtSpray(bermX, terrain.sampleHeight(bermX, bermZ) + 0.25, bermZ, dt);
          }
        }
      }

      this.bucketCurlDeg += (targetCurl - this.bucketCurlDeg) * (1 - Math.exp(-11 * dt));
    }

    if (Math.abs(this.speed) > 1.4 && this.waterDepth < 0.2 && this.particles) {
      this.dustTimer += dt * (Math.abs(this.speed) / 5.5);
      if (this.dustTimer >= 0.16) {
        this.dustTimer = 0;
        const backX = this.pos.x - afwdX * 2.1 + (Math.random() - 0.5) * 1.5;
        const backZ = this.pos.z - afwdZ * 2.1 + (Math.random() - 0.5) * 1.5;
        this.particles.emitDust(
          backX,
          terrain.sampleHeight(backX, backZ) + 0.25,
          backZ,
          -afwdX * 1.0,
          0.9,
          -afwdZ * 1.0,
          0.45,
          1.25,
          0.68,
        );
      }
    }
  }

  private collectFootprints(otherVehicles: readonly DynamicVehicleCollider[]): ProtectedFootprint[] {
    const list: ProtectedFootprint[] = [this.getCollider()];
    for (const v of otherVehicles) {
      list.push(v.footprint);
    }
    return list;
  }

  private emitDirtSpray(x: number, y: number, z: number, dt: number): void {
    if (!this.particles) return;
    this.particleTimer += dt;
    if (this.particleTimer < 0.07) return;
    this.particleTimer = 0;
    this.particles.emitDirtChunk(
      x + (Math.random() - 0.5) * 0.65,
      y + 0.35,
      z + (Math.random() - 0.5) * 0.65,
      (Math.random() - 0.5) * 2.2,
      1.6 + Math.random() * 1.2,
      (Math.random() - 0.5) * 2.2,
      0.85,
    );
    this.particles.emitDust(x, y + 0.2, z, 0, 0.9, 0, 0.55, 1.4, 0.72);
  }

  updateVisuals(): void {
    this.entity.setPosition(this.pos);
    setSlopeRotationQuat(this.rearQuatScratch, this.yawDeg, this.pitchDeg, this.rollDeg);
    this.rearPivot.setRotation(this.rearQuatScratch);
    this.frontFramePivot.setLocalEulerAngles(0, this.articulationDeg, 0);

    // Arm height 0..1 -> pitch from +10° (blade skimming ground) to -52° (high lift)
    const armPitchDeg = 10 - this.armHeightNorm * 62;
    this.liftArmPivot.setLocalEulerAngles(armPitchDeg, 0, 0);
    // Keep bucket level-compensated minus curl angle
    this.bucketPivot.setLocalEulerAngles(-armPitchDeg * 0.65 + this.bucketCurlDeg, 0, 0);

    const fill = this.bucketM3 / LOADER_CAPACITY_M3;
    this.bucketDirtEntity.enabled = fill > 0.02;
    if (fill > 0.02) {
      const s = 0.4 + fill * 0.6;
      this.bucketDirtEntity.setLocalScale(1, s, 1);
    }

    const rearRot = this.rearPivot.getRotation();
    const frontRot = this.frontFramePivot.getRotation();
    const localOff = new Vec3();
    const spinQ = new Quat();

    // Slots 0,1 = Front axle on articulated frontFramePivot; 2,3 = Rear axle on rearPivot
    const wheelOffsets: Array<[boolean, number, number]> = [
      [true, -1.25, 1.15],
      [true, 1.25, 1.15],
      [false, -1.25, -1.28],
      [false, 1.25, -1.28],
    ];
    for (let i = 0; i < 4; i++) {
      const [isFront, ox, oz] = wheelOffsets[i];
      const baseRot = isFront ? frontRot : rearRot;
      const basePos = isFront ? this.frontFramePivot.getPosition() : this.rearPivot.getPosition();
      localOff.set(ox, 0, oz);
      baseRot.transformVector(localOff, this.scratchWheelPos);

      spinQ.setFromEulerAngles(this.wheelSpinDeg, 0, 0);
      this.scratchWheelQuat.mul2(baseRot, spinQ);

      const hubOffY = computeTiltedWheelHubOffsetY(
        this.scratchWheelQuat,
        WHEEL_RADIUS,
        WHEEL_WIDTH * 0.5,
      );
      const bottomY = this.suspState.wheelBottomY[i] ?? this.pos.y;
      this.scratchWheelPos.x += basePos.x;
      this.scratchWheelPos.z += basePos.z;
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
    this.frontLampRig.update(mode, this.isBraking, mode !== 'off', 0.5);
    this.rearLampRig.update(mode, this.isBraking, true, 0.5);
  }

  cycleLightMode(): LightMode {
    this.lightMode = cycleLightMode(this.lightMode);
    return this.lightMode;
  }

  getHeadlightPose(): VehicleLightingState {
    const aimYaw = this.yawDeg + this.articulationDeg * 0.55;
    const tilt = this.lightMode === 'dim' ? 13.5 : 9.0;
    const { forward, up } = computeVehicleForwardAndUp(aimYaw, this.pitchDeg, this.rollDeg);
    const origin = localOffsetToWorld(this.pos, aimYaw, this.pitchDeg, this.rollDeg, 0, 2.35, 1.55);
    const aimed = computeAimedHeadlightPose(origin, forward, up, tilt);
    return {
      origin: aimed.origin,
      forward: aimed.beamDir,
      braking: this.isBraking,
      lightsOn: this.lightMode !== 'off',
      lightMode: this.lightMode,
      beamProfile:
        this.lightMode === 'bright'
          ? { range: 52, innerConeDeg: 22, outerConeDeg: 46, intensityMult: 1.45, cheapReach: 19, cheapHalfW: 4.6 }
          : { range: 26, innerConeDeg: 32, outerConeDeg: 60, intensityMult: 0.72, cheapReach: 11, cheapHalfW: 3.8 },
    };
  }

  updateLights(mode: LightMode, isRealLightActive: boolean, ambientBeamStrength: number): void {
    this.lightMode = mode;
    this.frontLampRig.update(mode, this.isBraking, isRealLightActive, ambientBeamStrength);
    this.rearLampRig.update(mode, this.isBraking, true, ambientBeamStrength);
  }

  getTransform(): { position: Vec3; yaw: number; speedKmh: number } {
    return { position: this.pos, yaw: this.yawDeg, speedKmh: this.speedKmh };
  }

  getCameraConfig(): CameraTargetConfig {
    this.camTarget.set(this.pos.x, this.pos.y + 1.8, this.pos.z);
    return {
      target: this.camTarget,
      distance: 12.2,
      height: 1.45,
      pitchDeg: 18,
      fovBoost: 5,
      speedPullback: 1.6,
      followYawDeg: this.yawDeg + this.articulationDeg * 0.45,
      signedSpeedMs: this.speed,
      throttleInput: this.lastThrottle,
      steerInput: this.lastSteer,
      mode: 'vehicle',
      freezeAutoFollow: false,
    };
  }

  getHudState(): VehicleHudState {
    const pct = Math.round((this.bucketM3 / LOADER_CAPACITY_M3) * 100);
    const armPct = Math.round(this.armHeightNorm * 100);
    const brakeTag = this.parkingBrake ? ' • [BRAKE ON]' : '';
    const modeTag =
      this.armHeightNorm <= 0.2
        ? 'Push/Scoop Low'
        : this.armHeightNorm >= 0.35
          ? 'High Dump'
          : 'Mid Lift';
    return {
      id: this.id,
      label: this.label,
      speedKmh: this.speedKmh,
      loadPercent: pct,
      loadLabel: `Scoop ${pct}% (${this.bucketM3.toFixed(1)} m³) • Arm ${armPct}%`,
      hint: `WASD drive • PgUp/PgDn or Shift+Wheel lift arm (${modeTag}) • E scoop/dump • B brake${brakeTag} • F exit • R recover`,
    };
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

  serialize(): VehicleSaveData {
    return {
      x: this.pos.x,
      y: this.pos.y,
      z: this.pos.z,
      yaw: this.yawDeg,
      extra: {
        bucketM3: this.bucketM3,
        armHeightNorm: this.armHeightNorm,
        parkingBrake: this.parkingBrake,
        lightMode: this.lightMode,
        ...(this.paintColorHex ? { paintColor: this.paintColorHex } : {}),
      },
    };
  }

  restore(data: VehicleSaveData): void {
    this.pos.set(data.x, data.y, data.z);
    this.yawDeg = data.yaw;
    if (typeof data.extra?.bucketM3 === 'number') this.setBucketM3(data.extra.bucketM3);
    if (typeof data.extra?.armHeightNorm === 'number') {
      this.armHeightNorm = clamp(data.extra.armHeightNorm, 0, 1);
    }
    this.parkingBrake = Boolean(data.extra?.parkingBrake);
    const lm = data.extra?.lightMode;
    this.lightMode = lm === 'dim' || lm === 'bright' ? lm : 'off';
    this.setPaintColor(typeof data.extra?.paintColor === 'string' ? data.extra.paintColor : null);
    this.speed = 0;
    this.updateVisuals();
  }
}
