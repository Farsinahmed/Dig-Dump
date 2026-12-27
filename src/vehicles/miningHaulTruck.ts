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
import type { ProceduralTextureBank } from '../core/textureAtlas';
import { mergeGeometries, trsMatrix, type GeometryPart } from '../core/geometryBuilder';
import { createPaintableMesh, type PaintableMeshHandle } from '../core/paintSystem';
import { ParticlePool } from '../core/particlePool';
import type { TerrainSurface, ProtectedFootprint } from '../world/terrainTypes';
import type { CollisionWorld, DynamicVehicleCollider } from '../world/collisionWorld';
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

export const HAUL_TRUCK_CAPACITY_M3 = EXCAVATION_CONFIG.haulTruck.capacityM3;
const WHEEL_RADIUS = 1.02;
const FRONT_WHEEL_WIDTH = 0.66;
const REAR_DUAL_WIDTH = 0.6;

// 2 huge fronts + 4 dual rear tyres = 6 wheels total in shared WheelBatcher
const WHEEL_OFFSETS: readonly { x: number; z: number; steer: boolean }[] = [
  { x: -1.82, z: 1.55, steer: true },
  { x: 1.82, z: 1.55, steer: true },
  { x: -2.02, z: -2.05, steer: false },
  { x: -1.32, z: -2.05, steer: false },
  { x: 1.32, z: -2.05, steer: false },
  { x: 2.02, z: -2.05, steer: false },
];
const HAUL_WHEEL_SPECS: readonly WheelContactSpec[] = WHEEL_OFFSETS.map((w) => ({
  localX: w.x,
  localZ: w.z,
  radius: WHEEL_RADIUS,
  halfWidth: (w.steer ? FRONT_WHEEL_WIDTH : REAR_DUAL_WIDTH) * 0.5,
  isFront: w.steer,
}));
const HAUL_HULL_POINTS: readonly HullClearanceSpec[] = [
  { localX: 0, localZ: 3.44, clearanceM: 0.64 },
  { localX: 0, localZ: -0.1, clearanceM: 0.68 },
  { localX: 0, localZ: -3.1, clearanceM: 0.56 },
];

const HAUL_YELLOW = '#F2AE1A';
const HAUL_YELLOW_DEEP = '#D89212';
const HAUL_DARK = '#252930';
const HAUL_STEEL = '#434A54';
const GLASS_TINT = '#9ADBF5';
const CHROME_COL = '#D8E0E8';

export interface HaulTruckDeliveryHost {
  isInsideDropOffZone(worldX: number, worldZ: number): boolean;
  onTruckDumped(dumpedM3: number, insideZone: boolean): void;
  onHornPressed?: (x: number, y: number, z: number) => void;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function moveToward(cur: number, target: number, maxDelta: number): number {
  if (Math.abs(target - cur) <= maxDelta) return target;
  return cur + Math.sign(target - cur) * maxDelta;
}

/**
 * Giant open-pit Industrial Yellow Mining Haul Truck (configurable capacity, default 40 m³)
 * with double rear wheels, front diagonal ladder up to deck handrails, high offset cab
 * under full dump canopy, slatted radiator grille, telescopic hydraulic cylinders,
 * mirrors, work lights, amber beacon, mud & wear textures, heavy inertia, wide turns,
 * suspension sag under load, slow hydraulic tipping, slope rolling, and parking brake.
 */
export class MiningHaulTruck implements IVehicle {
  readonly id = 'haulTruck' as const;
  readonly label = 'Mining Haul Truck';
  readonly capacityM3: number;

  readonly entity: Entity;
  private readonly chassisPivot: Entity;
  private readonly seatAnchor: Entity;
  private readonly bedPivot: Entity;
  private readonly pistonPivot: Entity;
  private readonly bedDirtEntity: Entity;
  private readonly chassisQuatScratch = new Quat();

  private readonly wheelSlots: number[] = [];
  private wheelSpinDeg = 0;
  private steerAngleDeg = 0;

  private readonly pos = new Vec3(-6, 0, -14);
  private yawDeg = 0;
  private speed = 0;
  private lastThrottle = 0;
  private lastSteer = 0;
  private verticalVel = 0;
  private pitchDeg = 0;
  private rollDeg = 0;
  private pitchVel = 0;
  private rollVel = 0;

  private loadM3 = 0;
  private waterDepth = 0;
  private parkingBrake = false;
  private bedTiltDeg = 0;
  private isDumping = false;
  private activeDumping = false;
  private isBraking = false;
  private lightMode: LightMode = 'off';
  private paintColorHex: string | null = null;
  private readonly paintHandles: PaintableMeshHandle[] = [];
  private dumpParticleTimer = 0;
  private dustTimer = 0;
  private wheelSpinFactor = 0;
  private engineStrainFactor = 0;
  private readonly lampRig: VehicleLampRig | null = null;

  private readonly camTarget = new Vec3();
  private readonly scratchWheelPos = new Vec3();
  private readonly scratchWheelQuat = new Quat();
  private readonly mountEntryScratch = new Vec3();
  private readonly mountSeatScratch = new Vec3();
  private readonly particles: ParticlePool | null;
  private readonly wheelBatcher: WheelBatcher | null;
  private deliveryHost: HaulTruckDeliveryHost | null = null;
  private readonly suspState: GroundSuspensionState = {
    posY: 0,
    verticalVel: 0,
    pitchDeg: 0,
    rollDeg: 0,
    pitchVel: 0,
    rollVel: 0,
    grounded: true,
    wheelGroundY: [0, 0, 0, 0, 0, 0],
    wheelBottomY: [0, 0, 0, 0, 0, 0],
    wheelCompressionM: [0, 0, 0, 0, 0, 0],
    wheelContacts: [],
  };

  constructor(
    device: GraphicsDevice | null,
    materials: ToonMaterialFactory | null,
    terrain: TerrainSurface,
    particles: ParticlePool | null,
    wheelBatcher: WheelBatcher | null,
    textures?: ProceduralTextureBank,
    capacityM3 = HAUL_TRUCK_CAPACITY_M3,
  ) {
    this.capacityM3 = capacityM3;
    this.particles = particles;
    this.wheelBatcher = wheelBatcher;

    this.entity = new Entity('HaulTruckRoot');
    this.chassisPivot = new Entity('HaulTruckChassis');
    this.entity.addChild(this.chassisPivot);

    // High left operator cab seat at upper deck elevation
    this.seatAnchor = new Entity('HaulTruckSeatAnchor');
    this.seatAnchor.setLocalPosition(-1.05, 3.35, 1.55);
    this.chassisPivot.addChild(this.seatAnchor);

    this.pistonPivot = new Entity('HaulTruckHoistPistons');
    this.pistonPivot.setLocalPosition(0, 1.5, 0.45);
    this.chassisPivot.addChild(this.pistonPivot);

    this.bedPivot = new Entity('HaulTruckBedPivot');
    this.bedPivot.setLocalPosition(0, 2.25, -2.45);
    this.chassisPivot.addChild(this.bedPivot);

    this.bedDirtEntity = new Entity('HaulTruckDirtMound');
    this.bedDirtEntity.setLocalPosition(0, 0.65, 2.45);
    this.bedDirtEntity.enabled = false;
    this.bedPivot.addChild(this.bedDirtEntity);

    const chassisParts: GeometryPart[] = [
      // Massive lower steel ladder chassis & rear axle housing
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(1.18, 0.42, 3.35), radius: 0.08 }),
        transform: trsMatrix(0, 1.28, -0.05),
        colorHex: HAUL_DARK,
        atlasTile: [1, 0, 2, 2],
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(1.9, 0.26, 0.42) }),
        transform: trsMatrix(0, 1.02, -2.05),
        colorHex: HAUL_DARK,
      },
      // Heavy front bumper + mud flaps + dual tow lugs
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(2.22, 0.34, 0.32), radius: 0.08 }),
        transform: trsMatrix(0, 1.18, 3.46),
        colorHex: HAUL_DARK,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.48, 0.45, 0.06) }),
        transform: trsMatrix(-1.72, 0.72, -3.12),
        colorHex: HAUL_DARK,
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.48, 0.45, 0.06) }),
        transform: trsMatrix(1.72, 0.72, -3.12),
        colorHex: HAUL_DARK,
      },
      // Nose radiator engine block + giant slatted front grille
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(1.92, 0.78, 1.05), radius: 0.08 }),
        transform: trsMatrix(0, 2.08, 2.45),
        colorHex: HAUL_YELLOW,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(1.24, 0.64, 0.1) }),
        transform: trsMatrix(0.32, 2.06, 3.48),
        colorHex: HAUL_DARK,
      },
      // Upper catwalk deck platform (`y = 2.95 m`)
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(2.26, 0.12, 1.15), radius: 0.05 }),
        transform: trsMatrix(0, 2.92, 2.38),
        colorHex: HAUL_STEEL,
        atlasTile: [0, 1, 2, 2],
      },
      // High-visibility safety stripe trim along radiator side flanks
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.05, 0.22, 0.92) }),
        transform: trsMatrix(-1.93, 2.15, 2.45),
        colorHex: '#2A2624',
        atlasTile: [1, 1, 2, 2],
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.05, 0.22, 0.92) }),
        transform: trsMatrix(1.93, 2.15, 2.45),
        colorHex: '#2A2624',
        atlasTile: [1, 1, 2, 2],
      },
      // Offset left high operator cab (`x = -1.05`, `y = 3.0..4.35`)
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.92, 0.56, 0.88), radius: 0.08 }),
        transform: trsMatrix(-1.05, 3.55, 1.55),
        colorHex: HAUL_YELLOW,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.96, 0.08, 0.96) }),
        transform: trsMatrix(-1.05, 4.35, 1.55),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 0, 2, 2],
      },
      // Amber strobe beacon on cab roof
      {
        geometry: new CylinderGeometry({ radius: 0.13, height: 0.22, capSegments: 10 }),
        transform: trsMatrix(-1.05, 4.54, 1.72),
        colorHex: '#FF7A14',
      },
      // Large twin side mirrors mounted forward of deck handrails
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.09, 0.34, 0.07) }),
        transform: trsMatrix(-2.22, 3.66, 2.7),
        colorHex: HAUL_DARK,
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.09, 0.34, 0.07) }),
        transform: trsMatrix(2.22, 3.66, 2.7),
        colorHex: HAUL_DARK,
      },
      // Big cylindrical fuel/air tanks between axles
      {
        geometry: new CylinderGeometry({ radius: 0.44, height: 1.55, capSegments: 12 }),
        transform: trsMatrix(-1.45, 1.48, -0.35, 90, 0, 0),
        colorHex: HAUL_STEEL,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.44, height: 1.55, capSegments: 12 }),
        transform: trsMatrix(1.45, 1.48, -0.35, 90, 0, 0),
        colorHex: HAUL_STEEL,
        atlasTile: [0, 0, 2, 2],
      },
      // Front upper deck safety handrails (front + right deck catwalk)
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(1.42, 0.05, 0.05) }),
        transform: trsMatrix(0.84, 3.72, 3.44),
        colorHex: HAUL_YELLOW,
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.05, 0.05, 1.05) }),
        transform: trsMatrix(2.2, 3.72, 2.38),
        colorHex: HAUL_YELLOW,
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(1.12, 0.05, 0.05) }),
        transform: trsMatrix(0.95, 3.36, 3.44),
        colorHex: HAUL_YELLOW,
      },
      // Diagonal Front Access Ladder ascending from right-front bumper up to left deck
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.05, 1.32, 0.05) }),
        transform: trsMatrix(1.06, 1.98, 3.55, 0, 0, 28),
        colorHex: HAUL_DARK,
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.05, 1.32, 0.05) }),
        transform: trsMatrix(1.58, 1.98, 3.55, 0, 0, 28),
        colorHex: HAUL_DARK,
      },
    ];

    // Add grille horizontal slats & ladder rungs & handrail vertical stanchions
    for (let s = 0; s < 5; s++) {
      chassisParts.push({
        geometry: new BoxGeometry({ halfExtents: new Vec3(1.14, 0.05, 0.06) }),
        transform: trsMatrix(0.32, 1.56 + s * 0.24, 3.54),
        colorHex: HAUL_STEEL,
      });
    }
    for (let r = 0; r < 6; r++) {
      const k = r / 5;
      chassisParts.push({
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.28, 0.04, 0.04) }),
        transform: trsMatrix(1.88 - k * 1.15, 0.96 + k * 1.95, 3.57),
        colorHex: PALETTE.creamWhite,
      });
    }
    for (const px of [-0.5, 0.4, 1.3, 2.2]) {
      chassisParts.push({
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.05, 0.42, 0.05) }),
        transform: trsMatrix(px, 3.32, 3.44),
        colorHex: HAUL_YELLOW,
      });
    }

    if (device && materials) {
      const metalMat = materials.getToonMaterial({
        color: '#FFFFFF',
        vertexColors: true,
        diffuseMap: textures?.vehicleAtlas,
        gloss: 0.28,
        keyTag: textures ? 'veh-atlas-metal' : 'notex',
      });
      const chromeMat = materials.getToonMaterial({
        color: '#FFFFFF',
        vertexColors: true,
        gloss: 0.72,
        keyTag: 'haul-chrome',
      });
      const glassMat = materials.getToonMaterial({
        color: GLASS_TINT,
        vertexColors: false,
        opacity: 0.42,
        gloss: 0.85,
        keyTag: 'haul-glass',
      });
      const chassisMeshEntity = new Entity('HaulTruckChassisMesh');
      const chassisHandle = createPaintableMesh(device, chassisParts, [HAUL_YELLOW, HAUL_YELLOW_DEEP]);
      this.paintHandles.push(chassisHandle);
      chassisMeshEntity.addComponent('render', {
        meshInstances: [
          new MeshInstance(chassisHandle.mesh, metalMat),
          new MeshInstance(
            mergeGeometries(
              device,
              [
                {
                  geometry: new BoxGeometry({ halfExtents: new Vec3(0.84, 0.44, 0.78) }),
                  transform: trsMatrix(-1.05, 3.84, 1.58),
                  colorHex: GLASS_TINT,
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
      if (chassisMeshEntity.render) {
        chassisMeshEntity.render.meshInstances[1].castShadow = false;
      }
      this.chassisPivot.addChild(chassisMeshEntity);

      // Bumper headlights + upper deck/cab work lights + rear tail/brake lamps
      this.lampRig = new VehicleLampRig(device, this.chassisPivot, 'HaulTruck', {
        headlightParts: [
          {
            geometry: new BoxGeometry({ halfExtents: new Vec3(0.28, 0.14, 0.08) }),
            transform: trsMatrix(-1.58, 1.24, 3.75),
          },
          {
            geometry: new BoxGeometry({ halfExtents: new Vec3(0.28, 0.14, 0.08) }),
            transform: trsMatrix(1.58, 1.24, 3.75),
          },
          {
            geometry: new BoxGeometry({ halfExtents: new Vec3(0.22, 0.11, 0.07) }),
            transform: trsMatrix(-0.74, 1.24, 3.75),
          },
          {
            geometry: new BoxGeometry({ halfExtents: new Vec3(0.22, 0.11, 0.07) }),
            transform: trsMatrix(0.74, 1.24, 3.75),
          },
        ],
        // Cab roof & upper catwalk deck floodlights (lit on Bright)
        highBeamParts: [
          {
            geometry: new BoxGeometry({ halfExtents: new Vec3(0.18, 0.09, 0.07) }),
            transform: trsMatrix(-1.46, 4.38, 2.48),
          },
          {
            geometry: new BoxGeometry({ halfExtents: new Vec3(0.18, 0.09, 0.07) }),
            transform: trsMatrix(-0.66, 4.38, 2.48),
          },
          {
            geometry: new BoxGeometry({ halfExtents: new Vec3(0.18, 0.09, 0.07) }),
            transform: trsMatrix(1.12, 3.04, 3.5),
          },
        ],
        tailBrakeParts: [
          {
            geometry: new BoxGeometry({ halfExtents: new Vec3(0.26, 0.15, 0.06) }),
            transform: trsMatrix(-1.12, 1.48, -3.42),
          },
          {
            geometry: new BoxGeometry({ halfExtents: new Vec3(0.26, 0.15, 0.06) }),
            transform: trsMatrix(1.12, 1.48, -3.42),
          },
        ],
        cheapBeamStartZ: 3.8,
        cheapBeamReach: 17.5,
        cheapBeamStartHalfW: 1.5,
        cheapBeamEndHalfW: 4.5,
      });

      const pistonMesh = mergeGeometries(
        device,
        [
          {
            geometry: new CylinderGeometry({ radius: 0.14, height: 1.9, capSegments: 10 }),
            transform: trsMatrix(-0.78, 0.95, 0),
            colorHex: CHROME_COL,
          },
          {
            geometry: new CylinderGeometry({ radius: 0.14, height: 1.9, capSegments: 10 }),
            transform: trsMatrix(0.78, 0.95, 0),
            colorHex: CHROME_COL,
          },
        ],
        true,
      );
      this.pistonPivot.addComponent('render', {
        meshInstances: [new MeshInstance(pistonMesh, chromeMat)],
        castShadows: false,
        receiveShadows: true,
      });
    }

    const bedParts: GeometryPart[] = [
      // Heavy sloped dump bed floor (`+Z` forward relative to rear hinge = `0..5.2 m`)
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(2.14, 0.16, 2.75) }),
        transform: trsMatrix(0, 0.16, 2.35),
        colorHex: HAUL_YELLOW_DEEP,
        atlasTile: [0, 0, 2, 2],
        uvScale: 2,
      },
      // Tail chute duckbill
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(2.1, 0.14, 0.68) }),
        transform: trsMatrix(0, 0.28, -0.52, -16, 0, 0),
        colorHex: HAUL_YELLOW_DEEP,
        atlasTile: [0, 0, 2, 2],
      },
      // Left & Right side walls (height 1.32m above bed floor -> rim at ~3.7m so Excavator clears over top!)
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.16, 0.72, 2.72) }),
        transform: trsMatrix(-2.06, 0.88, 2.35),
        colorHex: HAUL_YELLOW,
        atlasTile: [0, 0, 2, 2],
        uvScale: 2,
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.16, 0.72, 2.72) }),
        transform: trsMatrix(2.06, 0.88, 2.35),
        colorHex: HAUL_YELLOW,
        atlasTile: [0, 0, 2, 2],
        uvScale: 2,
      },
      // Tall front headboard wall + huge Forward Canopy extending right over the operator cab!
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(2.16, 1.25, 0.16) }),
        transform: trsMatrix(0, 1.38, 4.95),
        colorHex: HAUL_YELLOW,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(2.18, 0.14, 1.28) }),
        transform: trsMatrix(0, 2.58, 5.75, -8, 0, 0),
        colorHex: HAUL_YELLOW,
        atlasTile: [0, 0, 2, 2],
      },
    ];
    // External structural steel side ribs on both walls
    for (const rz of [0.3, 1.6, 2.9, 4.2]) {
      bedParts.push(
        {
          geometry: new BoxGeometry({ halfExtents: new Vec3(0.08, 0.72, 0.14) }),
          transform: trsMatrix(-2.22, 0.88, rz),
          colorHex: HAUL_DARK,
        },
        {
          geometry: new BoxGeometry({ halfExtents: new Vec3(0.08, 0.72, 0.14) }),
          transform: trsMatrix(2.22, 0.88, rz),
          colorHex: HAUL_DARK,
        },
      );
    }
    if (device && materials) {
      const metalMat = materials.getToonMaterial({
        color: '#FFFFFF',
        vertexColors: true,
        diffuseMap: textures?.vehicleAtlas,
        gloss: 0.28,
        keyTag: textures ? 'veh-atlas-metal' : 'notex',
      });
      const bedEntity = new Entity('HaulTruckBedMesh');
      const bedHandle = createPaintableMesh(device, bedParts, [HAUL_YELLOW, HAUL_YELLOW_DEEP]);
      this.paintHandles.push(bedHandle);
      bedEntity.addComponent('render', {
        meshInstances: [new MeshInstance(bedHandle.mesh, metalMat)],
        castShadows: true,
        receiveShadows: true,
      });
      this.bedPivot.addChild(bedEntity);

      const moundMesh = mergeGeometries(
        device,
        [
          {
            geometry: new SphereGeometry({ radius: 1.85, latitudeBands: 8, longitudeBands: 12 }),
            transform: trsMatrix(0, 0, 0, 0, 0, 0, 1.05, 0.65, 1.25),
            colorHex: PALETTE.shadedRock,
            atlasTile: [1, 1, 2, 2],
          },
        ],
        true,
      );
      this.bedDirtEntity.addComponent('render', {
        meshInstances: [new MeshInstance(moundMesh, metalMat)],
        castShadows: false,
        receiveShadows: true,
      });
    }

    // Allocate 6 gigantic off-road tyres in shared WheelBatcher (2 fronts + 4 dual rears)
    if (this.wheelBatcher) {
      for (let i = 0; i < WHEEL_OFFSETS.length; i++) {
        this.wheelSlots.push(
          this.wheelBatcher.allocateSlot(
            WHEEL_RADIUS,
            WHEEL_OFFSETS[i].steer ? FRONT_WHEEL_WIDTH : REAR_DUAL_WIDTH,
          ),
        );
      }
    }

    this.pos.y = terrain.sampleHeight(this.pos.x, this.pos.z);
    this.suspState.posY = this.pos.y;
    for (let i = 0; i < WHEEL_OFFSETS.length; i++) {
      this.suspState.wheelBottomY[i] = this.pos.y;
      this.suspState.wheelGroundY[i] = this.pos.y;
    }
    this.updateVisuals();
  }

  getGroundContacts(): readonly GroundContactDebugPoint[] {
    return this.suspState.wheelContacts;
  }

  setDeliveryHost(host: HaulTruckDeliveryHost): void {
    this.deliveryHost = host;
  }

  isParkingBrakeOn(): boolean {
    return this.parkingBrake;
  }

  toggleParkingBrake(): boolean {
    this.parkingBrake = !this.parkingBrake;
    return this.parkingBrake;
  }

  setParkingBrake(engaged: boolean): void {
    this.parkingBrake = engaged;
  }

  setWaterDepth(depth: number): void {
    this.waterDepth = clamp(depth, 0, 1);
  }

  getLoadM3(): number {
    return this.loadM3;
  }

  getCapacityM3(): number {
    return this.capacityM3;
  }

  isFull(): boolean {
    return this.loadM3 >= this.capacityM3 - 0.02;
  }

  setLoadM3(v: number): void {
    this.loadM3 = clamp(v, 0, this.capacityM3);
  }

  addLoadM3(delta: number): number {
    if (delta <= 0) return 0;
    const room = this.capacityM3 - this.loadM3;
    const added = Math.min(room, delta);
    this.loadM3 += added;
    return added;
  }

  getBedWorldCenter(out = new Vec3()): Vec3 {
    const yawRad = (this.yawDeg * Math.PI) / 180;
    const fwdX = Math.sin(yawRad);
    const fwdZ = Math.cos(yawRad);
    out.set(this.pos.x - fwdX * 0.1, this.pos.y + 3.05, this.pos.z - fwdZ * 0.1);
    return out;
  }

  getBedTopY(): number {
    return this.pos.y + 3.7;
  }

  getAudioState(): {
    bedLifting: boolean;
    dumping: boolean;
    isReversing: boolean;
    loadStrain: number;
    signedSpeed: number;
    throttle: number;
  } {
    const loadFrac = this.loadM3 / this.capacityM3;
    const slopeStrain = clamp(Math.abs(this.pitchDeg) / 26, 0, 1);
    return {
      bedLifting: this.isDumping || Math.abs(this.bedTiltDeg) > 4,
      dumping: this.activeDumping,
      isReversing: this.speed < -0.45 || (this.lastThrottle < -0.15 && this.speed <= -0.08),
      loadStrain: clamp(
        Math.max(this.engineStrainFactor, loadFrac * 0.55 + slopeStrain * 0.48) + this.waterDepth * 0.55,
        0,
        1,
      ),
      signedSpeed: this.speed + this.wheelSpinFactor * 5,
      throttle: this.lastThrottle,
    };
  }

  getTotalMassKg(): number {
    return VEHICLE_PHYSICS_CONFIG.haulTruck.baseMassKg + this.loadM3 * DIRT_DENSITY_KG_PER_M3;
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
    this.speed = clamp(this.speed + dvx * fwdX + dvz * fwdZ, -8, 14);
  }

  getBoardingMountInfo(terrain: TerrainSurface): BoardingMountInfo {
    const yawRad = (this.yawDeg * Math.PI) / 180;
    const rightX = Math.cos(yawRad);
    const rightZ = -Math.sin(yawRad);
    const fwdX = Math.sin(yawRad);
    const fwdZ = Math.cos(yawRad);
    const b = terrain.halfSize - 6;
    // Foot of diagonal front access ladder
    const ex = clamp(this.pos.x + rightX * 1.9 + fwdX * 3.85, -b, b);
    const ez = clamp(this.pos.z + rightZ * 1.9 + fwdZ * 3.85, -b, b);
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

  getCollider(): ProtectedFootprint {
    return {
      kind: 'obb',
      x: this.pos.x,
      z: this.pos.z,
      halfWidth: 2.32,
      halfLength: 3.72,
      yawRad: (this.yawDeg * Math.PI) / 180,
    };
  }

  getDynamicColliders(): readonly DynamicVehicleCollider[] {
    const yawRad = (this.yawDeg * Math.PI) / 180;
    const fwdX = Math.sin(yawRad);
    const fwdZ = Math.cos(yawRad);
    const tiltRaise = Math.sin((-this.bedTiltDeg * Math.PI) / 180) * 3.8;
    return [
      {
        id: this.id,
        footprint: {
          kind: 'obb',
          x: this.pos.x + fwdX * 2.15,
          z: this.pos.z + fwdZ * 2.15,
          halfWidth: 2.25,
          halfLength: 1.5,
          yawRad,
        },
        minY: this.pos.y,
        maxY: this.pos.y + 4.95,
        tag: 'haul-cab',
      },
      {
        id: this.id,
        footprint: {
          kind: 'obb',
          x: this.pos.x - fwdX * 0.75,
          z: this.pos.z - fwdZ * 0.75,
          halfWidth: 2.25,
          halfLength: 2.65,
          yawRad,
        },
        minY: this.pos.y + 0.45,
        maxY: this.pos.y + 4.2 + tiltRaise,
        tag: 'haul-bed',
      },
    ];
  }

  enter(): void {
    // Active driver controlled by VehicleManager
  }

  exit(): void {
    this.speed *= 0.25;
    this.isDumping = false;
  }

  resetUpright(terrain: TerrainSurface): void {
    const water = terrain.sampleWaterState?.(this.pos.x, this.pos.z);
    if (water && water.depth > 0.3 && terrain.findNearestDryBank) {
      const bank = terrain.findNearestDryBank(this.pos.x, this.pos.z);
      this.pos.x = bank.x;
      this.pos.z = bank.z;
    }
    const b = terrain.halfSize - 8;
    this.pos.x = clamp(this.pos.x, -b, b);
    this.pos.z = clamp(this.pos.z, -b, b);
    this.pos.y = terrain.sampleHeight(this.pos.x, this.pos.z);
    this.speed = 0;
    this.verticalVel = 0;
    this.pitchDeg = 0;
    this.rollDeg = 0;
    this.pitchVel = 0;
    this.rollVel = 0;
    this.bedTiltDeg = 0;
    this.isDumping = false;
    this.suspState.posY = this.pos.y;
    this.suspState.verticalVel = 0;
    this.suspState.pitchDeg = 0;
    this.suspState.rollDeg = 0;
    this.suspState.pitchVel = 0;
    this.suspState.rollVel = 0;
    for (let i = 0; i < WHEEL_OFFSETS.length; i++) {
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
    if (input.hornJustPressed) {
      this.deliveryHost?.onHornPressed?.(this.pos.x, this.pos.y + 3.8, this.pos.z);
    }
    this.stepPhysics(
      dt,
      input.moveZ,
      input.moveX,
      input.jumpHeld,
      input.actionJustPressed,
      input.actionHeld,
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
    actionJustPressed: boolean,
    actionHeld: boolean,
    terrain: TerrainSurface,
    collision: CollisionWorld,
    otherVehicles: readonly DynamicVehicleCollider[],
    passive: boolean,
  ): void {
    const loadFrac = this.loadM3 / this.capacityM3;
    const looseDepth = terrain.sampleLooseDepth(this.pos.x, this.pos.z);
    const water = terrain.sampleWaterState?.(this.pos.x, this.pos.z);
    if (water) {
      this.waterDepth = water.depth;
    }
    const weatherGrip = terrain.getWeatherGripFactor?.() ?? 1.0;
    const waterSlow = 1 / (1 + this.waterDepth * 0.72);
    const sandFactor = clamp(1 - looseDepth * 0.14, 0.74, 1.0) * waterSlow * (0.68 + 0.32 * weatherGrip);

    // Very heavy haul-truck physics: slow heavy acceleration, long braking distance, wide turning
    const maxFwdSpeed = (12.2 - loadFrac * 3.8) * sandFactor;
    const maxRevSpeed = (5.4 - loadFrac * 1.4) * sandFactor;
    const accel = (6.2 - loadFrac * 2.4) * sandFactor * weatherGrip;
    const steerRate = (50 - loadFrac * 14) * (0.85 + 0.15 * sandFactor) * weatherGrip;

    this.lastThrottle = throttle;
    this.lastSteer = steerInput;
    this.isBraking =
      this.parkingBrake ||
      (!passive &&
        (footBrake ||
          (throttle < -0.15 && this.speed > 0.35) ||
          (throttle > 0.15 && this.speed < -0.35)));
    if (!passive) {
      this.steerAngleDeg += (-steerInput * 24 - this.steerAngleDeg) * (1 - Math.exp(-8 * dt));
    }

    const yawRad = (this.yawDeg * Math.PI) / 180;
    const fwdX = Math.sin(yawRad);
    const fwdZ = Math.cos(yawRad);

    const slopeNormal = new Vec3(0, 1, 0);
    collision.queryGroundSurface(
      terrain,
      this.pos.x,
      this.pos.z,
      this.pos.y,
      0.85,
      slopeNormal,
    );
    const downhillFwd = slopeNormal.x * fwdX + slopeNormal.z * fwdZ;
    const haulSlope = computeLongitudinalSlopeStep({
      profile: VEHICLE_PHYSICS_CONFIG.haulTruck,
      totalMassKg: this.getTotalMassKg(),
      currentSpeedMs: this.speed,
      throttle: passive ? 0 : throttle,
      maxFwdSpeedMs: 12.2 - loadFrac * 3.4,
      maxRevSpeedMs: 5.4 - loadFrac * 1.4,
      downhillFwd,
      normalY: slopeNormal.y,
      surfaceGripMul: weatherGrip,
      waterDepth: this.waterDepth,
      looseDepth,
      parkingBrake: this.parkingBrake,
      footBrake: !passive && footBrake,
      dt,
    });
    this.speed = haulSlope.nextSpeedMs;
    this.wheelSpinFactor = haulSlope.wheelSpin;
    this.engineStrainFactor = haulSlope.engineStrain;
    void accel;
    void maxFwdSpeed;
    void maxRevSpeed;

    if (!passive && Math.abs(this.speed) > 0.25 && Math.abs(steerInput) > 0.04) {
      const speedFactor = clamp(Math.abs(this.speed) / 4.8, 0.22, 1.0);
      const dirSign = this.speed >= 0 ? 1 : -1;
      this.yawDeg -= steerInput * steerRate * speedFactor * dirSign * dt;
    }

    const activeYawRad = (this.yawDeg * Math.PI) / 180;
    const afwdX = Math.sin(activeYawRad);
    const afwdZ = Math.cos(activeYawRad);
    let vx = afwdX * this.speed;
    let vz = afwdZ * this.speed;

    if (water && water.depth > 0.16 && water.flowSpeed > 0.05) {
      const flowWeight = clamp(water.depth * 0.42, 0, 0.78) * (this.parkingBrake ? 0.2 : 1.0);
      vx += water.flowX * water.flowSpeed * flowWeight;
      vz += water.flowZ * water.flowSpeed * flowWeight;
    }

    const climbStepM =
      !passive && (Math.abs(throttle) > 0.1 || Math.abs(this.speed) > 1.5) ? 0.85 : 0.45;
    const travelDist = Math.hypot(vx, vz) * dt + Math.abs(this.verticalVel) * dt;
    const substeps = Math.min(6, Math.max(1, Math.ceil(travelDist / 0.35)));
    const subDt = dt / substeps;

    this.suspState.posY = this.pos.y;
    this.suspState.verticalVel = this.verticalVel;
    this.suspState.pitchDeg = this.pitchDeg;
    this.suspState.rollDeg = this.rollDeg;
    this.suspState.pitchVel = this.pitchVel;
    this.suspState.rollVel = this.rollVel;

    const cargoSag = loadFrac * 0.16;
    const sampleGround = (wx: number, wz: number, refY: number) =>
      collision.queryGroundSurface(terrain, wx, wz, refY, climbStepM).height;

    for (let s = 0; s < substeps; s++) {
      if (Math.hypot(vx, vz) > 0.03 || Math.abs(steerInput) > 0.04) {
        const prevX = this.pos.x;
        const prevZ = this.pos.z;
        const res = collision.resolveSweptObbMotion(
          prevX,
          prevZ,
          prevX + vx * subDt,
          prevZ + vz * subDt,
          2.22,
          3.62,
          activeYawRad,
          vx,
          vz,
          otherVehicles,
          this.id,
          this.suspState.posY,
          this.suspState.posY + 4.95,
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
            this.yawDeg += Math.sign(cross || 1) * 10 * subDt;
          }
        }
      }

      solveGroundSuspensionStep(
        subDt,
        this.pos.x,
        this.pos.z,
        this.yawDeg,
        HAUL_WHEEL_SPECS,
        HAUL_HULL_POINTS,
        {
          wheelbaseM: 3.6,
          trackWidthM: 3.64,
          maxCompressionM: 0.32,
          maxDroopM: 0.32,
          cargoSagM: cargoSag,
          pitchClampDeg: 32,
          rollClampDeg: 26,
          springK: 48 - loadFrac * 12,
          damperC: 9.0 + loadFrac * 2.5,
          rotSpringK: 38 - loadFrac * 8,
          rotDamperC: 8.2,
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

    this.wheelSpinDeg += (((this.speed + this.wheelSpinFactor * 9) * dt) / WHEEL_RADIUS) * (180 / Math.PI);

    // Slow heavy hydraulic dump bed tipping (only tips its own hauled dirt)
    this.activeDumping = false;
    if (!passive && (actionJustPressed || actionHeld) && this.loadM3 > 0.01) {
      this.isDumping = true;
    }

    if (this.isDumping) {
      this.bedTiltDeg = moveToward(this.bedTiltDeg, -48, 28 * dt);
      if (this.bedTiltDeg <= -18 && this.loadM3 > 0.01) {
        const dumpAmount = Math.min(this.loadM3, EXCAVATION_CONFIG.haulTruck.dumpRateM3PerSec * dt);
        const tailX = this.pos.x - afwdX * 4.4;
        const tailZ = this.pos.z - afwdZ * 4.4;
        const protectedFootprints = this.collectDumpProtection(otherVehicles);
        const added = terrain.dumpBrush(
          tailX,
          tailZ,
          EXCAVATION_CONFIG.haulTruck.dumpRadiusM,
          dumpAmount,
          protectedFootprints,
        );
        if (added > 0) {
          this.activeDumping = true;
          this.loadM3 = Math.max(0, this.loadM3 - added);
          const insideDropOff = this.deliveryHost?.isInsideDropOffZone(tailX, tailZ) ?? false;
          this.deliveryHost?.onTruckDumped(added, insideDropOff);
          this.emitDumpParticles(tailX, terrain.sampleHeight(tailX, tailZ) + 0.8, tailZ, -afwdX, -afwdZ, dt);
        } else {
          this.isDumping = false;
        }
      }
      if (this.loadM3 <= 0.01) {
        this.loadM3 = 0;
        if (!actionHeld) this.isDumping = false;
      }
    } else {
      this.bedTiltDeg = moveToward(this.bedTiltDeg, 0, 26 * dt);
    }

    const speedAbs = Math.abs(this.speed);
    if (speedAbs > 1.2 && this.waterDepth < 0.2 && this.particles) {
      this.dustTimer += dt * (speedAbs / 5.0);
      if (this.dustTimer >= 0.14) {
        this.dustTimer = 0;
        const backX = this.pos.x - afwdX * 3.1 + (Math.random() - 0.5) * 2.4;
        const backZ = this.pos.z - afwdZ * 3.1 + (Math.random() - 0.5) * 2.4;
        this.particles.emitDust(
          backX,
          terrain.sampleHeight(backX, backZ) + 0.3,
          backZ,
          -afwdX * 1.1,
          1.15 + Math.random() * 0.5,
          -afwdZ * 1.1,
          0.65,
          1.75,
          0.8,
        );
      }
    }
  }

  private collectDumpProtection(otherVehicles: readonly DynamicVehicleCollider[]): ProtectedFootprint[] {
    const list: ProtectedFootprint[] = [this.getCollider()];
    for (const v of otherVehicles) list.push(v.footprint);
    return list;
  }

  private emitDumpParticles(
    x: number,
    y: number,
    z: number,
    dirX: number,
    dirZ: number,
    dt: number,
  ): void {
    if (!this.particles) return;
    this.dumpParticleTimer += dt;
    if (this.dumpParticleTimer < 0.055) return;
    this.dumpParticleTimer = 0;

    for (let i = 0; i < 3; i++) {
      this.particles.emitDirtChunk(
        x + (Math.random() - 0.5) * 1.2,
        y + 0.7,
        z + (Math.random() - 0.5) * 1.2,
        dirX * (2.4 + Math.random() * 1.8) + (Math.random() - 0.5) * 1.8,
        1.2 + Math.random() * 1.6,
        dirZ * (2.4 + Math.random() * 1.8) + (Math.random() - 0.5) * 1.8,
        1.25,
      );
    }
    this.particles.emitDust(x, y + 0.25, z, dirX * 1.4, 1.5, dirZ * 1.4, 0.8, 2.0, 0.9);
  }

  updateVisuals(): void {
    this.entity.setPosition(this.pos);
    setSlopeRotationQuat(this.chassisQuatScratch, this.yawDeg, this.pitchDeg, this.rollDeg);
    this.chassisPivot.setRotation(this.chassisQuatScratch);
    this.bedPivot.setLocalEulerAngles(this.bedTiltDeg, 0, 0);

    // Extend twin hoist pistons visibly under raised bed
    const ext = 1 + (Math.abs(this.bedTiltDeg) / 48) * 1.35;
    this.pistonPivot.setLocalEulerAngles(this.bedTiltDeg * 0.45, 0, 0);
    this.pistonPivot.setLocalScale(1, ext, 1);

    const fill = this.loadM3 / this.capacityM3;
    this.bedDirtEntity.enabled = fill > 0.015;
    if (fill > 0.015) {
      const sy = 0.28 + fill * 1.05;
      this.bedDirtEntity.setLocalScale(0.92 + fill * 0.14, sy, 0.85 + fill * 0.22);
      this.bedDirtEntity.setLocalPosition(0, 0.35 + sy * 0.46, 2.45);
    }
    this.pistonPivot.enabled = Math.abs(this.bedTiltDeg) > 0.5;

    const chassisRot = this.chassisQuatScratch;
    const localOff = new Vec3();
    const localSpinQ = new Quat();

    for (let i = 0; i < WHEEL_OFFSETS.length; i++) {
      const w = WHEEL_OFFSETS[i];
      localOff.set(w.x, 0, w.z);
      chassisRot.transformVector(localOff, this.scratchWheelPos);

      const steer = w.steer ? this.steerAngleDeg : 0;
      localSpinQ.setFromEulerAngles(this.wheelSpinDeg, steer, 0);
      this.scratchWheelQuat.mul2(chassisRot, localSpinQ);

      const hubOffY = computeTiltedWheelHubOffsetY(
        this.scratchWheelQuat,
        WHEEL_RADIUS,
        (w.steer ? FRONT_WHEEL_WIDTH : REAR_DUAL_WIDTH) * 0.5,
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
    this.lampRig?.update(mode, this.isBraking, mode !== 'off', 0.5);
  }

  cycleLightMode(): LightMode {
    this.lightMode = cycleLightMode(this.lightMode);
    return this.lightMode;
  }

  getHeadlightPose(): VehicleLightingState {
    const tilt = this.lightMode === 'dim' ? 13.5 : 9.0;
    const { forward, up } = computeVehicleForwardAndUp(this.yawDeg, this.pitchDeg, this.rollDeg);
    const origin = localOffsetToWorld(this.pos, this.yawDeg, this.pitchDeg, this.rollDeg, 0, 2.25, 3.65);
    const aimed = computeAimedHeadlightPose(origin, forward, up, tilt);
    return {
      origin: aimed.origin,
      forward: aimed.beamDir,
      braking: this.isBraking,
      lightsOn: this.lightMode !== 'off',
      lightMode: this.lightMode,
      beamProfile:
        this.lightMode === 'bright'
          ? { range: 64, innerConeDeg: 24, outerConeDeg: 50, intensityMult: 1.6, cheapReach: 24, cheapHalfW: 5.4 }
          : { range: 28, innerConeDeg: 34, outerConeDeg: 64, intensityMult: 0.75, cheapReach: 13, cheapHalfW: 4.4 },
    };
  }

  updateLights(mode: LightMode, isRealLightActive: boolean, ambientBeamStrength: number): void {
    this.lightMode = mode;
    this.lampRig?.update(mode, this.isBraking, isRealLightActive, ambientBeamStrength);
  }

  getTransform(): { position: Vec3; yaw: number; speedKmh: number } {
    return { position: this.pos, yaw: this.yawDeg, speedKmh: Math.abs(this.speed) * 3.6 };
  }

  getCameraConfig(): CameraTargetConfig {
    this.camTarget.set(this.pos.x, this.pos.y + 2.8, this.pos.z);
    return {
      target: this.camTarget,
      distance: 19.0,
      height: 2.35,
      pitchDeg: 20,
      fovBoost: 5,
      speedPullback: 2.2,
      followYawDeg: this.yawDeg,
      signedSpeedMs: this.speed,
      throttleInput: this.lastThrottle,
      steerInput: this.lastSteer,
      mode: 'vehicle',
      freezeAutoFollow: false,
    };
  }

  getHudState(): VehicleHudState {
    const pct = Math.round((this.loadM3 / this.capacityM3) * 100);
    const brakeTag = this.parkingBrake ? ' • [PARK BRAKE ON]' : '';
    return {
      id: this.id,
      label: this.label,
      speedKmh: Math.abs(this.speed) * 3.6,
      loadPercent: pct,
      loadLabel: `Haul Bed ${pct}% (${this.loadM3.toFixed(1)}/${this.capacityM3} m³)${brakeTag}`,
      hint: `WASD haul • Space/B brake${brakeTag} • E tip bed • H horn • F ladder exit • R bank/upright`,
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
        loadM3: this.loadM3,
        parkingBrake: this.parkingBrake,
        lightMode: this.lightMode,
        ...(this.paintColorHex ? { paintColor: this.paintColorHex } : {}),
      },
    };
  }

  restore(data: VehicleSaveData): void {
    this.pos.set(data.x, data.y, data.z);
    this.yawDeg = data.yaw;
    if (typeof data.extra?.loadM3 === 'number') {
      this.setLoadM3(data.extra.loadM3);
    }
    this.parkingBrake = Boolean(data.extra?.parkingBrake);
    const lm = data.extra?.lightMode;
    this.lightMode = lm === 'dim' || lm === 'bright' ? lm : 'off';
    this.setPaintColor(typeof data.extra?.paintColor === 'string' ? data.extra.paintColor : null);
    this.speed = 0;
    this.updateVisuals();
  }
}
