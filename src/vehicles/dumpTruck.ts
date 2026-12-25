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
import type { ProceduralTextureBank } from '../core/textureAtlas';
import { mergeGeometries, trsMatrix, type GeometryPart } from '../core/geometryBuilder';
import type { ParticlePool } from '../core/particlePool';
import type { TerrainSurface, ProtectedFootprint } from '../world/terrainTypes';
import type { CollisionWorld, DynamicVehicleCollider } from '../world/collisionWorld';
import type { WheelBatcher } from './wheelBatcher';
import type {
  BoardingMountInfo,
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
 * Toy-like white (#F4F1EA) and red (#E8323C) Dump Truck with open-frame cab
 * (visible driver), 4-corner spring-damper suspension, multi-part bed/cab colliders,
 * mass/slope/sand-scaled physics, and hydraulic tailgate dumping.
 */
export class DumpTruck implements IVehicle {
  readonly id = 'dumpTruck' as const;
  readonly label = 'Dump Truck';

  readonly entity: Entity;
  private readonly chassisPivot: Entity;
  private readonly seatAnchor: Entity;
  private readonly bedPivot: Entity;
  private readonly bedDirtEntity: Entity;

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
  private dumpParticleTimer = 0;
  private dustTimer = 0;

  private readonly camTarget = new Vec3();
  private readonly scratchWheelPos = new Vec3();
  private readonly scratchWheelQuat = new Quat();
  private readonly mountEntryScratch = new Vec3();
  private readonly mountSeatScratch = new Vec3();
  private readonly particles: ParticlePool;
  private readonly wheelBatcher: WheelBatcher;
  private deliveryHost: DumpTruckDeliveryHost | null = null;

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

    this.entity = new Entity('DumpTruckRoot');
    this.chassisPivot = new Entity('DumpTruckChassis');
    this.entity.addChild(this.chassisPivot);

    this.seatAnchor = new Entity('DumpTruckSeatAnchor');
    this.seatAnchor.setLocalPosition(0, 1.58, 1.48);
    this.chassisPivot.addChild(this.seatAnchor);

    const vertexMat = materials.getToonMaterial({
      color: '#FFFFFF',
      vertexColors: true,
      diffuseMap: textures?.vehicleAtlas,
      gloss: 0.28,
      keyTag: textures ? 'veh-atlas-metal' : 'notex',
    });

    // 1. Chassis + Detailed Cab (grille, tow hooks, side steps, fuel tanks, mirror arms, mudflaps)
    const chassisParts: GeometryPart[] = [
      // Frame rails
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.95, 0.24, 2.7), radius: 0.08 }),
        transform: trsMatrix(0, 0.72, 0),
        colorHex: PALETTE.tyreRubber,
        atlasTile: [0, 1, 2, 2],
      },
      // Twin chassis fuel tanks & battery boxes (left & right)
      {
        geometry: new CylinderGeometry({ radius: 0.26, height: 1.05, capSegments: 10 }),
        transform: trsMatrix(-1.08, 0.68, 0.15, 90, 0, 0),
        colorHex: '#464A4E',
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.26, height: 1.05, capSegments: 10 }),
        transform: trsMatrix(1.08, 0.68, 0.15, 90, 0, 0),
        colorHex: '#464A4E',
        atlasTile: [0, 0, 2, 2],
      },
      // Cab entry steps (left & right under doors)
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.18, 0.05, 0.34), radius: 0.02 }),
        transform: trsMatrix(-1.26, 0.92, 1.48),
        colorHex: '#50565B',
        atlasTile: [0, 1, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.18, 0.05, 0.34), radius: 0.02 }),
        transform: trsMatrix(1.26, 0.92, 1.48),
        colorHex: '#50565B',
        atlasTile: [0, 1, 2, 2],
      },
      // Rear rubber mudflaps & red bumper bar
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.32, 0.28, 0.04), radius: 0.01 }),
        transform: trsMatrix(-1.28, 0.56, -2.55),
        colorHex: PALETTE.tyreRubber,
        atlasTile: [1, 0, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.32, 0.28, 0.04), radius: 0.01 }),
        transform: trsMatrix(1.28, 0.56, -2.55),
        colorHex: PALETTE.tyreRubber,
        atlasTile: [1, 0, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(1.32, 0.16, 0.16), radius: 0.05 }),
        transform: trsMatrix(0, 0.72, -2.62),
        colorHex: PALETTE.truckRed,
        atlasTile: [1, 1, 2, 2],
      },
      // Front bumper + heavy skid plate + hazard accent
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(1.38, 0.24, 0.3), radius: 0.1 }),
        transform: trsMatrix(0, 0.78, 2.78),
        colorHex: PALETTE.truckRed,
        atlasTile: [1, 1, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.76, 0.14, 0.18), radius: 0.04 }),
        transform: trsMatrix(0, 0.58, 2.76, -25, 0, 0),
        colorHex: '#6E747B',
        atlasTile: [0, 1, 2, 2],
      },
      // Front hood + radiator grille louvres
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(1.22, 0.44, 0.82), radius: 0.14 }),
        transform: trsMatrix(0, 1.32, 2.02),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.68, 0.28, 0.06), radius: 0.02 }),
        transform: trsMatrix(0, 1.3, 2.84),
        colorHex: '#35393E',
        atlasTile: [1, 1, 2, 2],
      },
      // Cab floor & lower doors
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(1.18, 0.14, 0.78), radius: 0.06 }),
        transform: trsMatrix(0, 1.54, 1.46),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.08, 0.24, 0.62), radius: 0.03 }),
        transform: trsMatrix(-1.12, 1.84, 1.48),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.08, 0.24, 0.62), radius: 0.03 }),
        transform: trsMatrix(1.12, 1.84, 1.48),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 0, 2, 2],
      },
      // Mirror bracket arms + casings
      {
        geometry: new CylinderGeometry({ radius: 0.03, height: 0.34, capSegments: 6 }),
        transform: trsMatrix(-1.16, 2.18, 1.98, 0, 0, 75),
        colorHex: PALETTE.tyreRubber,
      },
      {
        geometry: new CylinderGeometry({ radius: 0.03, height: 0.34, capSegments: 6 }),
        transform: trsMatrix(1.16, 2.18, 1.98, 0, 0, -75),
        colorHex: PALETTE.tyreRubber,
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.07, 0.18, 0.05), radius: 0.02 }),
        transform: trsMatrix(-1.28, 2.14, 1.98, 0, 20, 0),
        colorHex: PALETTE.tyreRubber,
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.07, 0.18, 0.05), radius: 0.02 }),
        transform: trsMatrix(1.28, 2.14, 1.98, 0, -20, 0),
        colorHex: PALETTE.tyreRubber,
      },
      // Operator seat + steering wheel + dashboard console inside cab
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.32, 0.11, 0.3), radius: 0.04 }),
        transform: trsMatrix(0, 1.66, 1.44),
        colorHex: PALETTE.tyreRubber,
        atlasTile: [1, 0, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.32, 0.34, 0.08), radius: 0.04 }),
        transform: trsMatrix(0, 1.98, 1.18),
        colorHex: PALETTE.tyreRubber,
        atlasTile: [1, 0, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.88, 0.16, 0.22), radius: 0.04 }),
        transform: trsMatrix(0, 1.92, 2.02),
        colorHex: '#2E3237',
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.2, height: 0.06, capSegments: 10 }),
        transform: trsMatrix(0, 2.06, 1.88, 60, 0, 0),
        colorHex: PALETTE.tyreRubber,
        atlasTile: [0, 1, 2, 2],
      },
      // Cab rear wall
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(1.12, 0.56, 0.12), radius: 0.06 }),
        transform: trsMatrix(0, 2.18, 0.82),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 0, 2, 2],
      },
      // 4 open-frame cab A/B pillars
      {
        geometry: new CylinderGeometry({ radius: 0.065, height: 1.12, capSegments: 8 }),
        transform: trsMatrix(-1.04, 2.16, 2.08),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.065, height: 1.12, capSegments: 8 }),
        transform: trsMatrix(1.04, 2.16, 2.08),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.065, height: 1.12, capSegments: 8 }),
        transform: trsMatrix(-1.04, 2.16, 0.88),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.065, height: 1.12, capSegments: 8 }),
        transform: trsMatrix(1.04, 2.16, 0.88),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 0, 2, 2],
      },
      // Cab roof cap + visor + roof rack
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(1.14, 0.09, 0.72), radius: 0.05 }),
        transform: trsMatrix(0, 2.74, 1.48),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.95, 0.07, 0.48), radius: 0.03 }),
        transform: trsMatrix(0, 2.86, 1.45),
        colorHex: PALETTE.truckRed,
        atlasTile: [1, 1, 2, 2],
      },
      // Roll bar behind cab
      {
        geometry: new CylinderGeometry({ radius: 0.09, height: 1.5, capSegments: 8 }),
        transform: trsMatrix(-1.05, 1.9, 0.62),
        colorHex: PALETTE.truckRed,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.09, height: 1.5, capSegments: 8 }),
        transform: trsMatrix(1.05, 1.9, 0.62),
        colorHex: PALETTE.truckRed,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.09, height: 2.2, capSegments: 8 }),
        transform: trsMatrix(0, 2.65, 0.62, 0, 0, 90),
        colorHex: PALETTE.truckRed,
        atlasTile: [0, 0, 2, 2],
      },
      // Exhaust stacks + heat shields
      {
        geometry: new CylinderGeometry({ radius: 0.08, height: 1.55, capSegments: 8 }),
        transform: trsMatrix(-1.16, 1.95, 0.85),
        colorHex: PALETTE.tyreRubber,
        atlasTile: [0, 1, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.08, height: 1.55, capSegments: 8 }),
        transform: trsMatrix(1.16, 1.95, 0.85),
        colorHex: PALETTE.tyreRubber,
        atlasTile: [0, 1, 2, 2],
      },
    ];
    const chassisEntity = new Entity('DumpTruckBody');
    chassisEntity.addComponent('render', {
      meshInstances: [new MeshInstance(mergeGeometries(device, chassisParts, true), vertexMat)],
      castShadows: true,
      receiveShadows: true,
    });
    this.chassisPivot.addChild(chassisEntity);

    // Reflective glass windshield, rear window & mirror glass faces (castShadows off)
    const truckGlassParts: GeometryPart[] = [
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.95, 0.2, 0.03), radius: 0.01 }),
        transform: trsMatrix(0, 2.48, 2.12),
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.74, 0.22, 0.03), radius: 0.01 }),
        transform: trsMatrix(0, 2.38, 0.94),
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.055, 0.15, 0.025), radius: 0.01 }),
        transform: trsMatrix(-1.28, 2.14, 1.94, 0, 20, 0),
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.055, 0.15, 0.025), radius: 0.01 }),
        transform: trsMatrix(1.28, 2.14, 1.94, 0, -20, 0),
      },
    ];
    const truckGlassEntity = new Entity('DumpTruckGlass');
    truckGlassEntity.addComponent('render', {
      meshInstances: [
        new MeshInstance(
          mergeGeometries(device, truckGlassParts, false),
          materials.getReflectiveGlassMaterial(),
        ),
      ],
      castShadows: false,
      receiveShadows: false,
    });
    this.chassisPivot.addChild(truckGlassEntity);

    // Glowing front headlights + roof lights + red tail lights
    const truckLightsParts: GeometryPart[] = [
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.18, 0.12, 0.04), radius: 0.02 }),
        transform: trsMatrix(-0.96, 1.18, 2.83),
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.18, 0.12, 0.04), radius: 0.02 }),
        transform: trsMatrix(0.96, 1.18, 2.83),
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.32, 0.09, 0.14), radius: 0.04 }),
        transform: trsMatrix(-0.48, 2.94, 1.72),
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.32, 0.09, 0.14), radius: 0.04 }),
        transform: trsMatrix(0.48, 2.94, 1.72),
      },
    ];
    const truckLightsEntity = new Entity('DumpTruckLights');
    truckLightsEntity.addComponent('render', {
      meshInstances: [
        new MeshInstance(
          mergeGeometries(device, truckLightsParts, false),
          materials.getGlowingLightMaterial('#FFEFA8', 1.45),
        ),
      ],
      castShadows: false,
      receiveShadows: false,
    });
    this.chassisPivot.addChild(truckLightsEntity);

    const rearLightsEntity = new Entity('DumpTruckTailLights');
    rearLightsEntity.addComponent('render', {
      meshInstances: [
        new MeshInstance(
          mergeGeometries(
            device,
            [
              {
                geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.16, 0.09, 0.04), radius: 0.02 }),
                transform: trsMatrix(-1.02, 0.72, -2.76),
              },
              {
                geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.16, 0.09, 0.04), radius: 0.02 }),
                transform: trsMatrix(1.02, 0.72, -2.76),
              },
            ],
            false,
          ),
          materials.getGlowingLightMaterial('#FF3C44', 1.35),
        ),
      ],
      castShadows: false,
      receiveShadows: false,
    });
    this.chassisPivot.addChild(rearLightsEntity);

    // 2. Tilting Dump Bed
    this.bedPivot = new Entity('DumpTruckBedPivot');
    this.bedPivot.setLocalPosition(0, 1.05, -2.25);
    this.chassisPivot.addChild(this.bedPivot);

    // Hydraulic lift piston cylinder under bed
    const liftCylinderEntity = new Entity('DumpTruckLiftPiston');
    liftCylinderEntity.addComponent('render', {
      meshInstances: [
        new MeshInstance(
          mergeGeometries(
            device,
            [
              {
                geometry: new CylinderGeometry({ radius: 0.11, height: 1.5, capSegments: 8 }),
                transform: trsMatrix(0, -0.08, 1.9, 70, 0, 0),
              },
            ],
            false,
          ),
          materials.getChromePistonMaterial(),
        ),
      ],
      castShadows: false,
      receiveShadows: true,
    });
    this.bedPivot.addChild(liftCylinderEntity);

    const bedParts: GeometryPart[] = [
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(1.38, 0.14, 1.65), radius: 0.06 }),
        transform: trsMatrix(0, 0.14, 1.4),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 0, 2, 2],
      },
      // Left & right side walls + structural outer ribs
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.14, 0.56, 1.65), radius: 0.06 }),
        transform: trsMatrix(-1.26, 0.72, 1.4),
        colorHex: PALETTE.truckRed,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.14, 0.56, 1.65), radius: 0.06 }),
        transform: trsMatrix(1.26, 0.72, 1.4),
        colorHex: PALETTE.truckRed,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.05, 0.5, 0.09), radius: 0.02 }),
        transform: trsMatrix(-1.4, 0.72, 0.65),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.05, 0.5, 0.09), radius: 0.02 }),
        transform: trsMatrix(-1.4, 0.72, 2.05),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.05, 0.5, 0.09), radius: 0.02 }),
        transform: trsMatrix(1.4, 0.72, 0.65),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.05, 0.5, 0.09), radius: 0.02 }),
        transform: trsMatrix(1.4, 0.72, 2.05),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(1.36, 0.62, 0.14), radius: 0.06 }),
        transform: trsMatrix(0, 0.78, 2.95),
        colorHex: PALETTE.creamWhite,
        atlasTile: [1, 1, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(1.32, 0.09, 0.45), radius: 0.04 }),
        transform: trsMatrix(0, 1.44, 3.25),
        colorHex: PALETTE.truckRed,
        atlasTile: [1, 1, 2, 2],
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

  getAudioState(): {
    isReversing: boolean;
    bedLifting: boolean;
    dumping: boolean;
    loadStrain: number;
    signedSpeed: number;
    throttle: number;
  } {
    const loadFrac = this.loadM3 / TRUCK_CAPACITY_M3;
    const slopeStrain = clamp(Math.abs(this.pitchDeg) / 26, 0, 1);
    return {
      isReversing: this.speed < -0.45 || (this.lastThrottle < -0.15 && this.speed <= -0.08),
      bedLifting: this.isDumping && this.bedTiltDeg > -44,
      dumping: this.activeDumping,
      loadStrain: clamp(loadFrac * 0.5 + slopeStrain * 0.45 + this.waterDepth * 0.55, 0, 1),
      signedSpeed: this.speed,
      throttle: this.lastThrottle,
    };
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

  getBedTopY(): number {
    return this.pos.y + 2.38 + Math.abs(this.bedTiltDeg) * 0.035;
  }

  getBoardingMountInfo(terrain: TerrainSurface): BoardingMountInfo {
    const yawRad = (this.yawDeg * Math.PI) / 180;
    const fwdX = Math.sin(yawRad);
    const fwdZ = Math.cos(yawRad);
    const rightX = Math.cos(yawRad);
    const rightZ = -Math.sin(yawRad);
    const b = terrain.halfSize - 6;
    const ex = clamp(this.pos.x - rightX * 2.15 + fwdX * 1.45, -b, b);
    const ez = clamp(this.pos.z - rightZ * 2.15 + fwdZ * 1.45, -b, b);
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
      halfWidth: 1.75,
      halfLength: 3.1,
      yawRad: (this.yawDeg * Math.PI) / 180,
    };
  }

  getDynamicColliders(): readonly DynamicVehicleCollider[] {
    const yawRad = (this.yawDeg * Math.PI) / 180;
    const fwdX = Math.sin(yawRad);
    const fwdZ = Math.cos(yawRad);
    const tiltRaise = Math.abs(this.bedTiltDeg) * 0.035;
    return [
      {
        id: this.id,
        footprint: {
          kind: 'obb',
          x: this.pos.x + fwdX * 1.5,
          z: this.pos.z + fwdZ * 1.5,
          halfWidth: 1.48,
          halfLength: 1.38,
          yawRad,
        },
        minY: this.pos.y,
        maxY: this.pos.y + 2.95,
        tag: 'truck-cab',
      },
      {
        id: this.id,
        footprint: {
          kind: 'obb',
          x: this.pos.x - fwdX * 0.85,
          z: this.pos.z - fwdZ * 0.85,
          halfWidth: 1.5,
          halfLength: 1.75,
          yawRad,
        },
        minY: this.pos.y + 0.35,
        maxY: this.pos.y + 2.4 + tiltRaise,
        tag: 'truck-bed',
      },
    ];
  }

  enter(): void {
    // Active driver view managed by VehicleManager
  }

  exit(): void {
    this.speed *= 0.25;
    this.isDumping = false;
  }

  resetUpright(terrain: TerrainSurface): void {
    const water = terrain.sampleWaterState?.(this.pos.x, this.pos.z);
    if (water && water.depth > 0.25 && terrain.findNearestDryBank) {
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
    const loadFrac = this.loadM3 / TRUCK_CAPACITY_M3;
    const looseDepth = terrain.sampleLooseDepth(this.pos.x, this.pos.z);
    const water = terrain.sampleWaterState?.(this.pos.x, this.pos.z);
    if (water) {
      this.waterDepth = water.depth;
    }
    const waterDrag = 1 + this.waterDepth * 0.95;
    const waterSlow = 1 / waterDrag;
    const weatherGrip = terrain.getWeatherGripFactor?.() ?? 1.0;
    const sandFactor = clamp(1 - looseDepth * 0.16, 0.72, 1.0) * waterSlow * (0.65 + 0.35 * weatherGrip);

    // Weight + loose dirt + wet rain braking & traction
    const maxFwdSpeed = (16.8 - loadFrac * 4.9) * sandFactor;
    const maxRevSpeed = (7.4 - loadFrac * 1.8) * sandFactor;
    const accel = (12.4 - loadFrac * 5.2) * sandFactor * weatherGrip;
    const steerRate = (82 - loadFrac * 24) * (0.85 + 0.15 * sandFactor) * weatherGrip;

    this.lastThrottle = throttle;
    this.lastSteer = steerInput;
    if (!passive) {
      this.steerAngleDeg += (-steerInput * 28 - this.steerAngleDeg) * (1 - Math.exp(-12 * dt));
    }

    const yawRad = (this.yawDeg * Math.PI) / 180;
    const fwdX = Math.sin(yawRad);
    const fwdZ = Math.cos(yawRad);

    // True terrain slope gravity along vehicle longitudinal axis
    const slopeNormal = new Vec3(0, 1, 0);
    terrain.sampleNormal(this.pos.x, this.pos.z, slopeNormal);
    const downhillFwd = slopeNormal.x * fwdX + slopeNormal.z * fwdZ;
    const slopePull = downhillFwd * (11.5 + loadFrac * 6.5);

    if (this.parkingBrake || footBrake) {
      this.speed = moveToward(this.speed, 0, (28 - loadFrac * 5) * dt);
      if (Math.abs(slopePull) > 5.8 && !footBrake) {
        this.speed += (slopePull - Math.sign(slopePull) * 5.8) * 0.35 * dt;
      }
    } else if (!passive && Math.abs(throttle) > 0.05) {
      const targetSpeed = throttle > 0 ? throttle * maxFwdSpeed : throttle * maxRevSpeed;
      // Uphill climbs slow noticeably, especially with heavy load
      const uphillPenalty =
        throttle * slopePull < 0 ? clamp(1 - Math.abs(slopePull) * (0.045 + loadFrac * 0.03), 0.42, 1.0) : 1.0;
      this.speed = moveToward(this.speed, targetSpeed * uphillPenalty, accel * dt);
      this.speed += slopePull * 0.25 * dt;
    } else {
      const rollingDrag = Math.exp(-(0.55 + loadFrac * 0.35 + looseDepth * 1.15 + this.waterDepth * 1.8) * dt);
      this.speed = (this.speed + slopePull * dt) * rollingDrag;
      if (Math.abs(this.speed) < 0.05 && Math.abs(slopePull) < 0.85) {
        this.speed = 0;
      }
    }

    if (!passive && Math.abs(this.speed) > 0.25 && Math.abs(steerInput) > 0.04) {
      const speedFactor = clamp(Math.abs(this.speed) / 5.5, 0.25, 1.0);
      const dirSign = this.speed >= 0 ? 1 : -1;
      this.yawDeg -= steerInput * steerRate * speedFactor * dirSign * dt;
    }

    const activeYawRad = (this.yawDeg * Math.PI) / 180;
    const afwdX = Math.sin(activeYawRad);
    const afwdZ = Math.cos(activeYawRad);
    let vx = afwdX * this.speed;
    let vz = afwdZ * this.speed;

    // Downstream river push in water (stronger when deeper, slightly damped when brake holds)
    if (water && water.depth > 0.12 && water.flowSpeed > 0.05) {
      const flowWeight = clamp(water.depth * 0.52, 0, 0.9) * (this.parkingBrake ? 0.25 : 1.0);
      vx += water.flowX * water.flowSpeed * flowWeight;
      vz += water.flowZ * water.flowSpeed * flowWeight;
    }

    if (Math.hypot(vx, vz) > 0.03 || Math.abs(steerInput) > 0.04) {
      const prevX = this.pos.x;
      const prevZ = this.pos.z;
      const res = collision.resolveSweptObbMotion(
        prevX,
        prevZ,
        prevX + vx * dt,
        prevZ + vz * dt,
        1.55,
        2.75,
        activeYawRad,
        vx,
        vz,
        otherVehicles,
        this.id,
        this.pos.y,
        this.pos.y + 2.85,
      );
      this.pos.x = res.x;
      this.pos.z = res.z;
      if (res.collided) {
        this.speed *= 0.25;
      }
    }

    // 4-corner spring-damper suspension sampling (prevent center belly sinking into crests)
    const rightX = Math.cos(activeYawRad);
    const rightZ = -Math.sin(activeYawRad);
    const hFL = terrain.sampleHeight(this.pos.x + afwdX * 1.95 - rightX * 1.35, this.pos.z + afwdZ * 1.95 - rightZ * 1.35);
    const hFR = terrain.sampleHeight(this.pos.x + afwdX * 1.95 + rightX * 1.35, this.pos.z + afwdZ * 1.95 + rightZ * 1.35);
    const hRL = terrain.sampleHeight(this.pos.x - afwdX * 1.75 - rightX * 1.35, this.pos.z - afwdZ * 1.75 - rightZ * 1.35);
    const hRR = terrain.sampleHeight(this.pos.x - afwdX * 1.75 + rightX * 1.35, this.pos.z - afwdZ * 1.75 + rightZ * 1.35);
    const centerY = terrain.sampleHeight(this.pos.x, this.pos.z);

    const cargoSag = loadFrac * 0.18;
    const targetGroundY = Math.max((hFL + hFR + hRL + hRR) * 0.25, centerY - 0.18) - cargoSag;

    if (this.pos.y > targetGroundY + 0.08) {
      this.verticalVel -= 21 * dt;
      this.pos.y += this.verticalVel * dt;
      if (this.pos.y <= targetGroundY) {
        this.pos.y = targetGroundY;
        this.verticalVel = -this.verticalVel * 0.2;
      }
    } else {
      const springK = 60 - loadFrac * 14;
      const damperC = 9.5 + loadFrac * 2.5;
      const springF = (targetGroundY - this.pos.y) * springK - this.verticalVel * damperC;
      this.verticalVel += springF * dt;
      this.pos.y += this.verticalVel * dt;
      if (this.pos.y < targetGroundY - 0.3) {
        this.pos.y = targetGroundY - 0.3;
        this.verticalVel = 0;
      }
    }

    const frontY = (hFL + hFR) * 0.5;
    const rearY = (hRL + hRR) * 0.5;
    const leftY = (hFL + hRL) * 0.5;
    const rightY = (hFR + hRR) * 0.5;

    const targetPitch = clamp((Math.atan2(rearY - frontY, 3.7) * 180) / Math.PI, -34, 34);
    const targetRoll = clamp((Math.atan2(rightY - leftY, 2.7) * 180) / Math.PI, -28, 28);

    const rotSpring = 46 - loadFrac * 10;
    this.pitchVel += ((targetPitch - this.pitchDeg) * rotSpring - this.pitchVel * 8.5) * dt;
    this.rollVel += ((targetRoll - this.rollDeg) * rotSpring - this.rollVel * 8.5) * dt;
    this.pitchDeg += this.pitchVel * dt;
    this.rollDeg += this.rollVel * dt;

    this.wheelSpinDeg += ((this.speed * dt) / WHEEL_RADIUS) * (180 / Math.PI);

    // Hydraulic bed dump: ONLY tips the truck's own loaded dirt
    this.activeDumping = false;
    if (!passive && (actionJustPressed || actionHeld) && this.loadM3 > 0.01) {
      this.isDumping = true;
    }

    if (this.isDumping) {
      this.bedTiltDeg = moveToward(this.bedTiltDeg, -46, 75 * dt);
      if (this.bedTiltDeg <= -18 && this.loadM3 > 0.005) {
        const dumpAmount = Math.min(this.loadM3, 4.2 * dt);
        const tailX = this.pos.x - afwdX * 3.7;
        const tailZ = this.pos.z - afwdZ * 3.7;
        const protectedFootprints = this.collectDumpProtection(otherVehicles);
        const added = terrain.dumpBrush(tailX, tailZ, 2.6, dumpAmount, protectedFootprints);
        if (added > 0) {
          this.activeDumping = true;
          this.loadM3 = Math.max(0, this.loadM3 - added);
          const insideDropOff = this.deliveryHost?.isInsideDropOffZone(tailX, tailZ) ?? false;
          this.deliveryHost?.onTruckDumped(added, insideDropOff);
          this.emitDumpParticles(tailX, terrain.sampleHeight(tailX, tailZ) + 0.6, tailZ, -afwdX, -afwdZ, dt);
        } else {
          this.isDumping = false;
        }
      }
      if (this.loadM3 <= 0.005) {
        this.loadM3 = 0;
        if (!actionHeld) {
          this.isDumping = false;
        }
      }
    } else {
      this.bedTiltDeg = moveToward(this.bedTiltDeg, 0, 62 * dt);
    }

    const speedAbs = Math.abs(this.speed);
    if (speedAbs > 1.4 && this.waterDepth < 0.2) {
      this.dustTimer += dt * (speedAbs / 5.5);
      if (this.dustTimer >= 0.14) {
        this.dustTimer = 0;
        const backX = this.pos.x - afwdX * 2.5 + (Math.random() - 0.5) * 1.8;
        const backZ = this.pos.z - afwdZ * 2.5 + (Math.random() - 0.5) * 1.8;
        this.particles.emitDust(
          backX,
          terrain.sampleHeight(backX, backZ) + 0.25,
          backZ,
          -afwdX * 1.2,
          0.95 + Math.random() * 0.5,
          -afwdZ * 1.2,
          0.5,
          1.35,
          0.72,
        );
      }
    }
  }

  private collectDumpProtection(otherVehicles: readonly DynamicVehicleCollider[]): ProtectedFootprint[] {
    const list: ProtectedFootprint[] = [this.getCollider()];
    for (const v of otherVehicles) {
      list.push(v.footprint);
    }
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
      followYawDeg: this.yawDeg,
      signedSpeedMs: this.speed,
      throttleInput: this.lastThrottle,
      steerInput: this.lastSteer,
      mode: 'vehicle',
      freezeAutoFollow: false,
    };
  }

  getHudState(): VehicleHudState {
    const pct = Math.round((this.loadM3 / TRUCK_CAPACITY_M3) * 100);
    const brakeTag = this.parkingBrake ? ' • [PARK BRAKE ON]' : '';
    return {
      id: this.id,
      label: this.label,
      speedKmh: Math.abs(this.speed) * 3.6,
      loadPercent: pct,
      loadLabel: `Bed ${pct}% (${this.loadM3.toFixed(1)} m³)${brakeTag}`,
      hint:
        this.loadM3 > 0.01
          ? `WASD drive • Space/B brake • E tip bed${brakeTag} • F exit • R bank/upright`
          : `WASD drive • Space/B brake • Load from Excavator/Loader${brakeTag} • F exit • R bank/upright`,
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
        parkingBrake: this.parkingBrake,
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
    this.speed = 0;
    this.updateVisuals();
  }
}
