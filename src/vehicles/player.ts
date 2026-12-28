import {
  AppBase,
  CapsuleGeometry,
  ConeGeometry,
  CylinderGeometry,
  Entity,
  GraphicsDevice,
  Mesh,
  MeshInstance,
  Quat,
  RoundedBoxGeometry,
  SphereGeometry,
  StandardMaterial,
  Vec3,
} from 'playcanvas';
import { PALETTE } from '../core/palette';
import { ToonMaterialFactory } from '../core/toonMaterial';
import type { ProceduralTextureBank } from '../core/textureAtlas';
import { mergeGeometries, trsMatrix, type GeometryPart } from '../core/geometryBuilder';
import {
  DEFAULT_CHARACTER_APPEARANCE,
  resolveCharacterColors,
  sanitizeCharacterAppearance,
  type CharacterAppearance,
} from './characterAppearance';
import { GRAVITY_VECTOR_Y, VEHICLE_PHYSICS_CONFIG } from './physicsConfig';
import type { TerrainSurface, ProtectedFootprint } from '../world/terrainTypes';
import type { CollisionWorld, DynamicVehicleCollider } from '../world/collisionWorld';
import type {
  CameraTargetConfig,
  ControlInput,
  IVehicle,
  VehicleHudState,
  VehicleSaveData,
} from './types';

const GRAVITY = GRAVITY_VECTOR_Y;
const WALK_SPEED = 1.6;
const RUN_SPEED = 4.5;
const AUTO_WALK_SPEED = 2.8;
const JUMP_SPEED = 4.75;
const PLAYER_RADIUS = 0.58;
const PLAYER_HEIGHT = 1.75;
const STANDING_HIP_Y = 0.80;
const MIN_CLIMB_NORMAL_Y = 0.78;
const STEEP_SLIDE_NORMAL_Y = 0.72;
const WALK_STRIDE_M = 1.32;
const RUN_STRIDE_M = 2.58;

export type WorkerVisualPose =
  | 'standing'
  | 'swimming'
  | 'climbing'
  | 'cab'
  | 'bike'
  | 'ragdoll'
  | 'getup';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function lerpAngleDeg(current: number, target: number, t: number): number {
  const diff = ((target - current + 540) % 360) - 180;
  return current + diff * t;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * On-foot construction worker with articulated limbs for walking, jumping,
 * climbing into vehicles, and riding visibly in cabs or on dirt bikes.
 * Cannot dig or dump terrain (excavator-only).
 */
export class WorkerPlayer implements IVehicle {
  readonly id = 'player' as const;
  readonly label = 'On Foot';

  readonly entity: Entity;
  private readonly hipPivot: Entity;
  private readonly torsoPivot: Entity;
  private readonly headPivot: Entity;
  private readonly leftLegPivot: Entity;
  private readonly rightLegPivot: Entity;
  private readonly leftKneePivot: Entity;
  private readonly rightKneePivot: Entity;
  private readonly leftFootPivot: Entity;
  private readonly rightFootPivot: Entity;
  private readonly leftArmPivot: Entity;
  private readonly rightArmPivot: Entity;
  private readonly leftElbowPivot: Entity;
  private readonly rightElbowPivot: Entity;
  private readonly meshDevice: GraphicsDevice;
  private readonly workerMat: StandardMaterial;
  private dynamicMeshes: Mesh[] = [];
  private appearance: CharacterAppearance = { ...DEFAULT_CHARACTER_APPEARANCE };

  private readonly pos = new Vec3(-8.8, 0, -5.8);
  private readonly vel = new Vec3(0, 0, 0);
  private yawDeg = 0;
  private grounded = true;
  private coyoteTimer = 0;
  private walkPhase = 0;
  private lastStepBucket = 0;
  private stepTriggered = false;
  private speedKmh = 0;
  private lastMoveX = 0;
  private lastMoveZ = 0;
  private idleTimeSec = 0;
  private gaitBlend = 0;
  private runBlend = 0;
  private yawRateDeg = 0;
  private accelLeanDeg = 0;
  private groundSlopePitchDeg = 0;
  private groundSlopeRollDeg = 0;
  private seated = false;
  private fallPhase: 'none' | 'flying' | 'down' | 'getup' = 'none';
  private fallTimer = 0;
  private fallRollDeg = 0;
  private visualPose: WorkerVisualPose = 'standing';
  private climbPhase = 0;
  private isSwimming = false;
  private inWaterDepth = 0;

  private readonly normalScratch = new Vec3(0, 1, 0);
  private readonly camTarget = new Vec3();
  private readonly rotScratch = new Quat();

  constructor(
    device: GraphicsDevice,
    materials: ToonMaterialFactory,
    terrain: TerrainSurface,
    textures?: ProceduralTextureBank,
    initialAppearance?: CharacterAppearance,
  ) {
    if (initialAppearance) {
      this.appearance = sanitizeCharacterAppearance(initialAppearance);
    }
    this.entity = new Entity('WorkerPlayer');
    this.hipPivot = new Entity('WorkerHip');
    this.torsoPivot = new Entity('WorkerTorso');
    this.headPivot = new Entity('WorkerHead');
    this.leftLegPivot = new Entity('WorkerLegL');
    this.rightLegPivot = new Entity('WorkerLegR');
    this.leftKneePivot = new Entity('WorkerKneeL');
    this.rightKneePivot = new Entity('WorkerKneeR');
    this.leftFootPivot = new Entity('WorkerFootL');
    this.rightFootPivot = new Entity('WorkerFootR');
    this.leftArmPivot = new Entity('WorkerArmL');
    this.rightArmPivot = new Entity('WorkerArmR');
    this.leftElbowPivot = new Entity('WorkerElbowL');
    this.rightElbowPivot = new Entity('WorkerElbowR');

    this.hipPivot.setLocalPosition(0, STANDING_HIP_Y, 0);
    this.torsoPivot.setLocalPosition(0, 0.05, 0);
    this.headPivot.setLocalPosition(0, 0.49, 0);

    this.leftLegPivot.setLocalPosition(-0.105, -0.01, 0);
    this.rightLegPivot.setLocalPosition(0.105, -0.01, 0);
    this.leftKneePivot.setLocalPosition(0, -0.39, 0);
    this.rightKneePivot.setLocalPosition(0, -0.39, 0);
    this.leftFootPivot.setLocalPosition(0, -0.32, 0);
    this.rightFootPivot.setLocalPosition(0, -0.32, 0);

    this.leftArmPivot.setLocalPosition(-0.22, 0.405, 0);
    this.rightArmPivot.setLocalPosition(0.22, 0.405, 0);
    this.leftElbowPivot.setLocalPosition(0, -0.27, 0);
    this.rightElbowPivot.setLocalPosition(0, -0.27, 0);

    this.entity.addChild(this.hipPivot);
    this.hipPivot.addChild(this.torsoPivot);
    this.torsoPivot.addChild(this.headPivot);

    this.hipPivot.addChild(this.leftLegPivot);
    this.hipPivot.addChild(this.rightLegPivot);
    this.leftLegPivot.addChild(this.leftKneePivot);
    this.rightLegPivot.addChild(this.rightKneePivot);
    this.leftKneePivot.addChild(this.leftFootPivot);
    this.rightKneePivot.addChild(this.rightFootPivot);

    this.torsoPivot.addChild(this.leftArmPivot);
    this.torsoPivot.addChild(this.rightArmPivot);
    this.leftArmPivot.addChild(this.leftElbowPivot);
    this.rightArmPivot.addChild(this.rightElbowPivot);

    void textures;
    this.workerMat = materials.getToonMaterial({
      color: '#FFFFFF',
      vertexColors: true,
      keyTag: 'worker-clean',
    });
    this.meshDevice = device;

    this.applyAppearance(this.appearance);

    this.pos.y = terrain.sampleHeight(this.pos.x, this.pos.z);
    this.entity.setPosition(this.pos);
  }

  getAppearance(): CharacterAppearance {
    return { ...this.appearance };
  }

  applyAppearance(next: CharacterAppearance): void {
    const normalized = sanitizeCharacterAppearance(next);
    if (
      this.dynamicMeshes.length > 0 &&
      JSON.stringify(normalized) === JSON.stringify(this.appearance)
    ) {
      return;
    }
    this.appearance = normalized;
    const resolved = resolveCharacterColors(this.appearance);

    for (const m of this.dynamicMeshes) {
      m.destroy();
    }
    this.dynamicMeshes = [];

    const helmetParts: GeometryPart[] = [];
    const hs = resolved.helmetStyle;
    const strapHex = '#23262A';
    const stickerHex = '#F4C430';

    if (hs === 'motocross') {
      helmetParts.push(
        {
          geometry: new SphereGeometry({ radius: 0.144, latitudeBands: 10, longitudeBands: 14 }),
          transform: trsMatrix(0, 0.172, -0.01, 0, 0, 0, 1.03, 0.96, 1.16),
          colorHex: resolved.helmetHex,
          atlasTile: [0, 0, 2, 2],
        },
        // Angled MX roost peak
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.118, 0.016, 0.105), radius: 0.01 }),
          transform: trsMatrix(0, 0.258, 0.132, -18, 0, 0),
          colorHex: resolved.helmetHex,
          atlasTile: [0, 0, 2, 2],
        },
        // Chin bar + vent grille
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.095, 0.038, 0.056), radius: 0.018 }),
          transform: trsMatrix(0, 0.082, 0.128),
          colorHex: resolved.helmetHex,
          atlasTile: [0, 0, 2, 2],
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.042, 0.022, 0.015), radius: 0.006 }),
          transform: trsMatrix(0, 0.08, 0.178),
          colorHex: '#202429',
        },
        // MX goggles + strap
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.094, 0.032, 0.026), radius: 0.012 }),
          transform: trsMatrix(0, 0.155, 0.126),
          colorHex: '#1C2229',
        },
        {
          geometry: new CylinderGeometry({ radius: 0.15, height: 0.028, capSegments: 16 }),
          transform: trsMatrix(0, 0.16, -0.01, 0, 0, 0, 1.01, 1, 1.12),
          colorHex: '#25292E',
        },
        // Rear spoiler & stripe sticker
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.026, 0.028, 0.09), radius: 0.01 }),
          transform: trsMatrix(0, 0.285, -0.06, 12, 0, 0),
          colorHex: stickerHex,
        },
      );
    } else if (hs === 'fullFace') {
      helmetParts.push(
        {
          geometry: new SphereGeometry({ radius: 0.15, latitudeBands: 12, longitudeBands: 16 }),
          transform: trsMatrix(0, 0.158, -0.006, 0, 0, 0, 1.0, 1.0, 1.14),
          colorHex: resolved.helmetHex,
          atlasTile: [0, 0, 2, 2],
        },
        // Smooth flush dark visor shield
        {
          geometry: new CylinderGeometry({ radius: 0.138, height: 0.072, capSegments: 16 }),
          transform: trsMatrix(0, 0.156, 0.022, 0, 0, 0, 0.96, 1, 1.04),
          colorHex: '#1B222A',
        },
        // Integrated rounded chin bar + neck trim
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.098, 0.036, 0.044), radius: 0.016 }),
          transform: trsMatrix(0, 0.078, 0.118),
          colorHex: resolved.helmetHex,
        },
        {
          geometry: new CylinderGeometry({ radius: 0.125, height: 0.026, capSegments: 14 }),
          transform: trsMatrix(0, 0.065, -0.006),
          colorHex: '#1D2024',
        },
        // Top vent scoops
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.022, 0.014, 0.052), radius: 0.006 }),
          transform: trsMatrix(-0.045, 0.295, 0.02),
          colorHex: '#25292E',
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.022, 0.014, 0.052), radius: 0.006 }),
          transform: trsMatrix(0.045, 0.295, 0.02),
          colorHex: '#25292E',
        },
      );
    } else if (hs === 'openFace') {
      helmetParts.push(
        // Three-quarter open shell
        {
          geometry: new SphereGeometry({ radius: 0.144, latitudeBands: 10, longitudeBands: 14 }),
          transform: trsMatrix(0, 0.168, -0.024, 0, 0, 0, 1.04, 0.94, 1.05),
          colorHex: resolved.helmetHex,
          atlasTile: [0, 0, 2, 2],
        },
        // Flared cheek cups
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.028, 0.062, 0.068), radius: 0.014 }),
          transform: trsMatrix(-0.112, 0.112, 0.008),
          colorHex: resolved.helmetHex,
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.028, 0.062, 0.068), radius: 0.014 }),
          transform: trsMatrix(0.112, 0.112, 0.008),
          colorHex: resolved.helmetHex,
        },
        // Chrome/rubber edge beading & brow goggles
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.095, 0.026, 0.022), radius: 0.01 }),
          transform: trsMatrix(0, 0.222, 0.118, -14, 0, 0),
          colorHex: '#242B34',
        },
        // Chin strap
        {
          geometry: new CylinderGeometry({ radius: 0.009, height: 0.16, capSegments: 8 }),
          transform: trsMatrix(0, 0.062, 0.045, 0, 0, 90),
          colorHex: strapHex,
        },
      );
    } else if (hs === 'weldingMask') {
      helmetParts.push(
        // Ratchet headgear band
        {
          geometry: new CylinderGeometry({ radius: 0.125, height: 0.032, capSegments: 14 }),
          transform: trsMatrix(0, 0.2, -0.008, 0, 0, 0, 1.0, 1, 1.08),
          colorHex: '#2B3036',
        },
        {
          geometry: new CylinderGeometry({ radius: 0.024, height: 0.18, capSegments: 10 }),
          transform: trsMatrix(0, 0.24, 0.0, 0, 0, 90),
          colorHex: '#2B3036',
        },
        // Tall curved front welding shield covering face
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.125, 0.138, 0.056), radius: 0.024 }),
          transform: trsMatrix(0, 0.14, 0.126, 4, 0, 0),
          colorHex: resolved.helmetHex,
          atlasTile: [0, 0, 2, 2],
        },
        // Dark filter glass frame & green-tinted weld window
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.088, 0.044, 0.016), radius: 0.006 }),
          transform: trsMatrix(0, 0.165, 0.175),
          colorHex: '#181C20',
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.072, 0.032, 0.012), radius: 0.004 }),
          transform: trsMatrix(0, 0.165, 0.184),
          colorHex: '#1E4638',
        },
        // Pivot tension knobs
        {
          geometry: new CylinderGeometry({ radius: 0.022, height: 0.024, capSegments: 10 }),
          transform: trsMatrix(-0.135, 0.165, 0.02, 0, 0, 90),
          colorHex: stickerHex,
        },
        {
          geometry: new CylinderGeometry({ radius: 0.022, height: 0.024, capSegments: 10 }),
          transform: trsMatrix(0.135, 0.165, 0.02, 0, 0, 90),
          colorHex: stickerHex,
        },
      );
    } else if (hs === 'rangerHat') {
      helmetParts.push(
        // Wide stiff flat campaign brim
        {
          geometry: new CylinderGeometry({ radius: 0.245, height: 0.014, capSegments: 18 }),
          transform: trsMatrix(0, 0.178, 0.0, -3, 0, 0, 0.96, 1, 1.06),
          colorHex: resolved.helmetHex,
          atlasTile: [0, 0, 2, 2],
        },
        // Tall tapered Montana crown
        {
          geometry: new ConeGeometry({ baseRadius: 0.132, peakRadius: 0.078, height: 0.145, capSegments: 14 }),
          transform: trsMatrix(0, 0.248, -0.004, 0, 0, 0, 0.95, 1, 1.06),
          colorHex: resolved.helmetHex,
          atlasTile: [0, 0, 2, 2],
        },
        // Leather hatband + brass ranger badge
        {
          geometry: new CylinderGeometry({ radius: 0.124, height: 0.026, capSegments: 14 }),
          transform: trsMatrix(0, 0.194, -0.004, 0, 0, 0, 0.98, 1, 1.08),
          colorHex: '#3A2616',
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.02, 0.022, 0.008), radius: 0.004 }),
          transform: trsMatrix(0, 0.215, 0.118),
          colorHex: '#E0AE38',
        },
      );
    } else if (hs === 'cap') {
      helmetParts.push(
        // Snug 6-panel cap dome
        {
          geometry: new SphereGeometry({ radius: 0.128, latitudeBands: 9, longitudeBands: 14 }),
          transform: trsMatrix(0, 0.174, -0.006, 0, 0, 0, 0.96, 0.78, 1.04),
          colorHex: resolved.helmetHex,
          atlasTile: [0, 0, 2, 2],
        },
        // Curved front baseball bill
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.105, 0.012, 0.092), radius: 0.008 }),
          transform: trsMatrix(0, 0.165, 0.135, 8, 0, 0),
          colorHex: resolved.helmetHex,
        },
        // Top button + front embroidered patch + rear strap
        {
          geometry: new SphereGeometry({ radius: 0.015, latitudeBands: 6, longitudeBands: 8 }),
          transform: trsMatrix(0, 0.275, -0.006),
          colorHex: stickerHex,
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.036, 0.024, 0.008), radius: 0.004 }),
          transform: trsMatrix(0, 0.202, 0.122, -14, 0, 0),
          colorHex: stickerHex,
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.048, 0.016, 0.012), radius: 0.005 }),
          transform: trsMatrix(0, 0.155, -0.132),
          colorHex: strapHex,
        },
      );
    } else if (hs === 'beanie') {
      helmetParts.push(
        // Ribbed knit crown
        {
          geometry: new SphereGeometry({ radius: 0.132, latitudeBands: 9, longitudeBands: 14 }),
          transform: trsMatrix(0, 0.176, -0.006, 0, 0, 0, 0.97, 0.92, 1.04),
          colorHex: resolved.helmetHex,
          atlasTile: [0, 0, 2, 2],
        },
        // Folded knit cuff
        {
          geometry: new CylinderGeometry({ radius: 0.131, height: 0.056, capSegments: 16 }),
          transform: trsMatrix(0, 0.168, -0.004, 0, 0, 0, 0.97, 1, 1.05),
          colorHex: resolved.helmetHex,
          atlasTile: [1, 1, 2, 2],
        },
        // Knit patch sticker
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.032, 0.02, 0.008), radius: 0.003 }),
          transform: trsMatrix(0.045, 0.168, 0.128, 0, 18, 0),
          colorHex: '#E5DFD0',
        },
      );
    } else if (hs === 'ventedPro') {
      helmetParts.push(
        {
          geometry: new SphereGeometry({ radius: 0.136, latitudeBands: 10, longitudeBands: 14 }),
          transform: trsMatrix(0, 0.188, -0.005, 0, 0, 0, 1.0, 0.78, 1.08),
          colorHex: resolved.helmetHex,
          atlasTile: [0, 0, 2, 2],
        },
        // Top slatted vent channels
        ...[-0.055, 0, 0.055].map((vx) => ({
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.014, 0.012, 0.088), radius: 0.004 }),
          transform: trsMatrix(vx, 0.278, -0.005),
          colorHex: '#1D2228',
        })),
        // Micro peak + 4-point Y-chinstrap
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.095, 0.012, 0.042), radius: 0.006 }),
          transform: trsMatrix(0, 0.168, 0.125, 8, 0, 0),
          colorHex: stickerHex,
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.01, 0.072, 0.01), radius: 0.004 }),
          transform: trsMatrix(-0.105, 0.102, 0.022, 0, 0, -14),
          colorHex: '#25292E',
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.01, 0.072, 0.01), radius: 0.004 }),
          transform: trsMatrix(0.105, 0.102, 0.022, 0, 0, 14),
          colorHex: '#25292E',
        },
      );
    } else if (hs === 'forestryMesh') {
      helmetParts.push(
        {
          geometry: new SphereGeometry({ radius: 0.136, latitudeBands: 10, longitudeBands: 14 }),
          transform: trsMatrix(0, 0.194, -0.005, 0, 0, 0, 1.02, 0.76, 1.12),
          colorHex: resolved.helmetHex,
          atlasTile: [0, 0, 2, 2],
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.112, 0.015, 0.068), radius: 0.008 }),
          transform: trsMatrix(0, 0.168, 0.118, 6, 0, 0),
          colorHex: resolved.helmetHex,
        },
        // Hi-vis ear defenders
        {
          geometry: new CylinderGeometry({ radius: 0.048, height: 0.045, capSegments: 12 }),
          transform: trsMatrix(-0.144, 0.134, 0, 0, 0, 90),
          colorHex: '#FF8C25',
        },
        {
          geometry: new CylinderGeometry({ radius: 0.048, height: 0.045, capSegments: 12 }),
          transform: trsMatrix(0.144, 0.134, 0, 0, 0, 90),
          colorHex: '#FF8C25',
        },
        // Full-face steel mesh guard
        {
          geometry: new CylinderGeometry({ radius: 0.134, height: 0.115, capSegments: 16 }),
          transform: trsMatrix(0, 0.115, 0.022, 0, 0, 0, 0.94, 1, 1.05),
          colorHex: '#353C43',
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.116, 0.012, 0.016), radius: 0.004 }),
          transform: trsMatrix(0, 0.172, 0.138),
          colorHex: stickerHex,
        },
      );
    } else if (hs === 'respiratorHood') {
      helmetParts.push(
        {
          geometry: new SphereGeometry({ radius: 0.136, latitudeBands: 9, longitudeBands: 14 }),
          transform: trsMatrix(0, 0.195, -0.005, 0, 0, 0, 1.03, 0.74, 1.12),
          colorHex: resolved.helmetHex,
          atlasTile: [0, 0, 2, 2],
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.114, 0.015, 0.072), radius: 0.008 }),
          transform: trsMatrix(0, 0.166, 0.118, 6, 0, 0),
          colorHex: resolved.helmetHex,
        },
        // Nose/mouth respirator cartridge shell + dual magenta P100 canisters
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.056, 0.044, 0.045), radius: 0.018 }),
          transform: trsMatrix(0, 0.088, 0.112),
          colorHex: '#283038',
        },
        {
          geometry: new CylinderGeometry({ radius: 0.034, height: 0.03, capSegments: 12 }),
          transform: trsMatrix(-0.068, 0.082, 0.105, 90, -28, 0),
          colorHex: '#B83468',
        },
        {
          geometry: new CylinderGeometry({ radius: 0.034, height: 0.03, capSegments: 12 }),
          transform: trsMatrix(0.068, 0.082, 0.105, 90, 28, 0),
          colorHex: '#B83468',
        },
      );
    } else if (hs === 'cowboySafety') {
      helmetParts.push(
        // Pinched cattleman crown
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.102, 0.072, 0.125), radius: 0.036 }),
          transform: trsMatrix(0, 0.222, -0.006),
          colorHex: resolved.helmetHex,
          atlasTile: [0, 0, 2, 2],
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.032, 0.014, 0.102), radius: 0.006 }),
          transform: trsMatrix(0, 0.285, -0.006),
          colorHex: resolved.helmetHex,
        },
        // Wide curled brim (curved upward left/right flanks)
        {
          geometry: new CylinderGeometry({ radius: 0.235, height: 0.014, capSegments: 18 }),
          transform: trsMatrix(0, 0.172, -0.002, 0, 0, 0, 0.96, 1, 1.12),
          colorHex: resolved.helmetHex,
          atlasTile: [0, 0, 2, 2],
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.045, 0.012, 0.145), radius: 0.006 }),
          transform: trsMatrix(-0.195, 0.196, -0.004, 0, 0, 32),
          colorHex: resolved.helmetHex,
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.045, 0.012, 0.145), radius: 0.006 }),
          transform: trsMatrix(0.195, 0.196, -0.004, 0, 0, -32),
          colorHex: resolved.helmetHex,
        },
        {
          geometry: new CylinderGeometry({ radius: 0.118, height: 0.024, capSegments: 14 }),
          transform: trsMatrix(0, 0.184, -0.006, 0, 0, 0, 0.98, 1, 1.15),
          colorHex: '#462C1A',
        },
      );
    } else {
      // Base industrial hard-hat family: hardhat, fullBrim, earmuffs, visorHelmet, headlamp
      helmetParts.push(
        {
          geometry: new SphereGeometry({ radius: 0.136, latitudeBands: 9, longitudeBands: 14 }),
          transform: trsMatrix(0, 0.195, -0.005, 0, 0, 0, 1.03, 0.74, 1.12),
          colorHex: resolved.helmetHex,
          atlasTile: [0, 0, 2, 2],
        },
        {
          geometry: new CapsuleGeometry({ radius: 0.022, height: 0.18 }),
          transform: trsMatrix(0, 0.278, 0.0, 90, 0, 0, 0.9, 1, 0.9),
          colorHex: resolved.helmetHex,
          atlasTile: [0, 0, 2, 2],
        },
        // Side vent ribs + front quarry crest sticker + chin strap
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.008, 0.014, 0.042), radius: 0.003 }),
          transform: trsMatrix(-0.132, 0.215, 0),
          colorHex: '#252A30',
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.008, 0.014, 0.042), radius: 0.003 }),
          transform: trsMatrix(0.132, 0.215, 0),
          colorHex: '#252A30',
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.028, 0.02, 0.008), radius: 0.003 }),
          transform: trsMatrix(0, 0.222, 0.138, -14, 0, 0),
          colorHex: stickerHex,
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.01, 0.068, 0.01), radius: 0.004 }),
          transform: trsMatrix(-0.106, 0.102, 0.015, 0, 0, -14),
          colorHex: strapHex,
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.01, 0.068, 0.01), radius: 0.004 }),
          transform: trsMatrix(0.106, 0.102, 0.015, 0, 0, 14),
          colorHex: strapHex,
        },
      );

      if (hs === 'fullBrim') {
        helmetParts.push({
          geometry: new CylinderGeometry({ radius: 0.195, height: 0.016, capSegments: 18 }),
          transform: trsMatrix(0, 0.168, -0.005, 0, 0, 0, 1.0, 1, 1.08),
          colorHex: resolved.helmetHex,
          atlasTile: [0, 0, 2, 2],
        });
      } else {
        helmetParts.push({
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.115, 0.016, 0.075), radius: 0.01 }),
          transform: trsMatrix(0, 0.165, 0.118, 6, 0, 0),
          colorHex: resolved.helmetHex,
          atlasTile: [0, 0, 2, 2],
        });
      }

      if (hs === 'earmuffs') {
        helmetParts.push(
          {
            geometry: new CylinderGeometry({ radius: 0.048, height: 0.045, capSegments: 12 }),
            transform: trsMatrix(-0.145, 0.135, 0, 0, 0, 90),
            colorHex: '#222428',
          },
          {
            geometry: new CylinderGeometry({ radius: 0.048, height: 0.045, capSegments: 12 }),
            transform: trsMatrix(0.145, 0.135, 0, 0, 0, 90),
            colorHex: '#222428',
          },
          {
            geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.15, 0.016, 0.022), radius: 0.01 }),
            transform: trsMatrix(0, 0.295, 0),
            colorHex: PALETTE.truckRed,
          },
        );
      } else if (hs === 'visorHelmet') {
        helmetParts.push(
          {
            geometry: new CylinderGeometry({ radius: 0.136, height: 0.068, capSegments: 16 }),
            transform: trsMatrix(0, 0.142, 0.018, 0, 0, 0, 0.96, 1, 1.06),
            colorHex: '#7CC6DF',
          },
          {
            geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.118, 0.01, 0.016), radius: 0.004 }),
            transform: trsMatrix(0, 0.175, 0.138),
            colorHex: '#252A30',
          },
        );
      } else if (hs === 'headlamp') {
        helmetParts.push(
          {
            geometry: new CylinderGeometry({ radius: 0.144, height: 0.024, capSegments: 16 }),
            transform: trsMatrix(0, 0.202, -0.005, 0, 0, 0, 1.02, 1, 1.11),
            colorHex: '#22252A',
          },
          {
            geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.036, 0.024, 0.03), radius: 0.008 }),
            transform: trsMatrix(0, 0.205, 0.146),
            colorHex: '#24292E',
          },
          {
            geometry: new CylinderGeometry({ radius: 0.02, height: 0.012, capSegments: 10 }),
            transform: trsMatrix(0, 0.205, 0.176, 90, 0, 0),
            colorHex: '#FFF6B8',
          },
          {
            geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.03, 0.028, 0.022), radius: 0.006 }),
            transform: trsMatrix(0, 0.198, -0.15),
            colorHex: '#2A3038',
          },
        );
      }
    }

    const skinHex = resolved.skinHex;
    const skinShadeHex = resolved.skinShadeHex;
    const eyeHex = resolved.eyeHex;
    const hairHex = resolved.hairHex;
    const browHex = resolved.hairHex;

    const backpackParts: GeometryPart[] = [];
    if (resolved.backpackStyle === 'fieldPack') {
      backpackParts.push(
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.135, 0.18, 0.085), radius: 0.035 }),
          transform: trsMatrix(0, 0.265, -0.185),
          colorHex: resolved.backpackHex,
          atlasTile: [0, 0, 2, 2],
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.115, 0.08, 0.04), radius: 0.02 }),
          transform: trsMatrix(0, 0.17, -0.255),
          colorHex: '#443B32',
        },
        {
          geometry: new CylinderGeometry({ radius: 0.048, height: 0.25, capSegments: 10 }),
          transform: trsMatrix(0, 0.44, -0.195, 0, 0, 90),
          colorHex: '#B6894D',
        },
      );
    } else if (resolved.backpackStyle === 'toolPack') {
      backpackParts.push(
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.15, 0.195, 0.095), radius: 0.025 }),
          transform: trsMatrix(0, 0.265, -0.19),
          colorHex: resolved.backpackHex,
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.142, 0.028, 0.015), radius: 0.005 }),
          transform: trsMatrix(0, 0.28, -0.282),
          colorHex: '#F4F1EA',
        },
        {
          geometry: new CylinderGeometry({ radius: 0.026, height: 0.16, capSegments: 8 }),
          transform: trsMatrix(-0.145, 0.23, -0.20),
          colorHex: '#9BA4AE',
        },
        {
          geometry: new CylinderGeometry({ radius: 0.026, height: 0.16, capSegments: 8 }),
          transform: trsMatrix(0.145, 0.23, -0.20),
          colorHex: '#E0AE38',
        },
      );
    } else if (resolved.backpackStyle === 'hydrationPack') {
      backpackParts.push(
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.105, 0.165, 0.055), radius: 0.03 }),
          transform: trsMatrix(0, 0.285, -0.165),
          colorHex: resolved.backpackHex,
        },
        {
          geometry: new CylinderGeometry({ radius: 0.012, height: 0.26, capSegments: 8 }),
          transform: trsMatrix(0.112, 0.34, 0.02, 42, 0, -18),
          colorHex: '#2C8CE0',
        },
      );
    } else if (resolved.backpackStyle === 'surveyFrame') {
      backpackParts.push(
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.135, 0.19, 0.085), radius: 0.02 }),
          transform: trsMatrix(0, 0.25, -0.19),
          colorHex: resolved.backpackHex,
        },
        {
          geometry: new CylinderGeometry({ radius: 0.016, height: 0.56, capSegments: 8 }),
          transform: trsMatrix(-0.135, 0.29, -0.145),
          colorHex: '#B6C0CA',
        },
        {
          geometry: new CylinderGeometry({ radius: 0.016, height: 0.56, capSegments: 8 }),
          transform: trsMatrix(0.135, 0.29, -0.145),
          colorHex: '#B6C0CA',
        },
        {
          geometry: new CylinderGeometry({ radius: 0.018, height: 0.32, capSegments: 8 }),
          transform: trsMatrix(0.08, 0.45, -0.255, 0, 0, 18),
          colorHex: '#E85A24',
        },
      );
    }
    if (resolved.backpackStyle !== 'none') {
      backpackParts.push(
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.026, 0.19, 0.015), radius: 0.006 }),
          transform: trsMatrix(-0.105, 0.265, 0.108, -6, 0, 0),
          colorHex: '#3A3E42',
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.026, 0.19, 0.015), radius: 0.006 }),
          transform: trsMatrix(0.105, 0.265, 0.108, -6, 0, 0),
          colorHex: '#3A3E42',
        },
      );
    }

    const extraTorsoGear: GeometryPart[] = [];
    if (resolved.toolBelt) {
      extraTorsoGear.push(
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.048, 0.068, 0.032), radius: 0.01 }),
          transform: trsMatrix(-0.165, 0.038, 0.025),
          colorHex: '#8E5A2E',
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.044, 0.064, 0.032), radius: 0.01 }),
          transform: trsMatrix(0.165, 0.038, 0.025),
          colorHex: '#634022',
        },
        {
          geometry: new CylinderGeometry({ radius: 0.012, height: 0.18, capSegments: 8 }),
          transform: trsMatrix(0.162, 0.005, 0.055, 16, 0, 0),
          colorHex: '#D8A24A',
        },
      );
    }
    if (resolved.radioClip) {
      extraTorsoGear.push(
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.026, 0.046, 0.018), radius: 0.006 }),
          transform: trsMatrix(-0.115, 0.345, 0.125, -8, 10, 0),
          colorHex: '#20242A',
        },
        {
          geometry: new CylinderGeometry({ radius: 0.006, height: 0.095, capSegments: 6 }),
          transform: trsMatrix(-0.128, 0.425, 0.115, -8, 0, 6),
          colorHex: '#181B20',
        },
      );
    }
    if (resolved.chestLight) {
      extraTorsoGear.push(
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.03, 0.026, 0.018), radius: 0.006 }),
          transform: trsMatrix(0.075, 0.285, 0.135, 6, 0, 0),
          colorHex: '#2D343C',
        },
        {
          geometry: new CylinderGeometry({ radius: 0.016, height: 0.012, capSegments: 8 }),
          transform: trsMatrix(0.075, 0.285, 0.152, 90, 0, 0),
          colorHex: '#FFF6B8',
        },
      );
    }

    const torsoParts: GeometryPart[] = [
      // Rounded hips/pelvis base (bridges legs cleanly in all stride angles)
      {
        geometry: new CapsuleGeometry({ radius: 0.118, height: 0.26 }),
        transform: trsMatrix(0, -0.015, 0, 0, 0, 90, 0.85, 1.0, 0.92),
        colorHex: resolved.pantHex,
        atlasTile: [0, 0, 2, 2],
      },
      // Waist belt + buckle
      {
        geometry: new CylinderGeometry({ radius: 0.142, height: 0.055, capSegments: 14 }),
        transform: trsMatrix(0, 0.055, 0, 0, 0, 0, 1.06, 1.0, 0.78),
        colorHex: '#2C2824',
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.032, 0.024, 0.012), radius: 0.006 }),
        transform: trsMatrix(0, 0.055, 0.115),
        colorHex: '#C9CED4',
      },
      // Anatomical tapered chest / torso
      {
        geometry: new ConeGeometry({ baseRadius: 0.145, peakRadius: 0.195, height: 0.36, heightSegments: 2, capSegments: 14 }),
        transform: trsMatrix(0, 0.245, 0, 0, 0, 0, 1.06, 1.0, 0.70),
        colorHex: resolved.outfit.shirtHex,
        atlasTile: [0, 0, 2, 2],
      },
      // Rounded upper chest / trapezius cap
      {
        geometry: new CapsuleGeometry({ radius: 0.115, height: 0.34 }),
        transform: trsMatrix(0, 0.405, 0, 0, 0, 90, 0.75, 1.0, 1.02),
        colorHex: resolved.outfit.shirtHex,
        atlasTile: [0, 0, 2, 2],
      },
      // Safety vest / work bib layer
      {
        geometry: new ConeGeometry({ baseRadius: 0.153, peakRadius: 0.188, height: 0.30, heightSegments: 2, capSegments: 14 }),
        transform: trsMatrix(0, 0.245, 0, 0, 0, 0, 1.06, 1.0, 0.72),
        colorHex: resolved.outfit.vestHex,
        atlasTile: [1, 1, 2, 2],
      },
      // Reflective high-visibility chest stripe
      {
        geometry: new CylinderGeometry({ radius: 0.168, height: 0.044, capSegments: 14 }),
        transform: trsMatrix(0, 0.22, 0, 0, 0, 0, 1.05, 1.0, 0.72),
        colorHex: resolved.outfit.accentHex,
      },
      // Collar trim + cylindrical neck
      {
        geometry: new CylinderGeometry({ radius: 0.072, height: 0.04, capSegments: 12 }),
        transform: trsMatrix(0, 0.445, 0),
        colorHex: resolved.outfit.shirtHex,
      },
      {
        geometry: new CylinderGeometry({ radius: 0.056, height: 0.11, capSegments: 12 }),
        transform: trsMatrix(0, 0.485, 0.004),
        colorHex: skinHex,
      },
      ...backpackParts,
      ...extraTorsoGear,
    ];

    const hairParts: GeometryPart[] = [];
    if (resolved.hairStyle === 'shortCrop') {
      hairParts.push({
        geometry: new SphereGeometry({ radius: 0.114, latitudeBands: 8, longitudeBands: 12 }),
        transform: trsMatrix(0, 0.145, -0.022, 0, 0, 0, 0.92, 0.86, 0.92),
        colorHex: hairHex,
      });
    } else if (resolved.hairStyle === 'sidePart') {
      hairParts.push(
        {
          geometry: new SphereGeometry({ radius: 0.116, latitudeBands: 8, longitudeBands: 12 }),
          transform: trsMatrix(0, 0.15, -0.018, 0, 0, 0, 0.94, 0.88, 0.95),
          colorHex: hairHex,
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.068, 0.026, 0.058), radius: 0.015 }),
          transform: trsMatrix(0.024, 0.185, 0.036, 12, 0, -10),
          colorHex: hairHex,
        },
      );
    } else if (resolved.hairStyle === 'texturedCurl') {
      for (const [cx, cy, cz, r] of [
        [0, 0.18, -0.02, 0.088],
        [-0.065, 0.165, 0.01, 0.056],
        [0.065, 0.165, 0.01, 0.056],
        [0, 0.14, -0.068, 0.072],
      ]) {
        hairParts.push({
          geometry: new SphereGeometry({ radius: r, latitudeBands: 7, longitudeBands: 9 }),
          transform: trsMatrix(cx, cy, cz),
          colorHex: hairHex,
        });
      }
    } else if (resolved.hairStyle === 'ponytail') {
      hairParts.push(
        {
          geometry: new SphereGeometry({ radius: 0.114, latitudeBands: 8, longitudeBands: 12 }),
          transform: trsMatrix(0, 0.146, -0.02, 0, 0, 0, 0.92, 0.88, 0.94),
          colorHex: hairHex,
        },
        {
          geometry: new CapsuleGeometry({ radius: 0.038, height: 0.14 }),
          transform: trsMatrix(0, 0.078, -0.118, 22, 0, 0),
          colorHex: hairHex,
        },
      );
    } else if (resolved.hairStyle === 'buzz') {
      hairParts.push({
        geometry: new SphereGeometry({ radius: 0.111, latitudeBands: 8, longitudeBands: 12 }),
        transform: trsMatrix(0, 0.142, -0.014, 0, 0, 0, 0.91, 0.82, 0.91),
        colorHex: hairHex,
      });
    }

    const facialHairParts: GeometryPart[] = [];
    if (resolved.facialHair === 'stubble') {
      facialHairParts.push({
        geometry: new SphereGeometry({ radius: 0.086, latitudeBands: 7, longitudeBands: 10 }),
        transform: trsMatrix(0, 0.072, 0.024, 0, 0, 0, 0.92, 0.84, 0.98),
        colorHex: skinShadeHex,
      });
    } else if (resolved.facialHair === 'mustache') {
      facialHairParts.push({
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.038, 0.012, 0.014), radius: 0.006 }),
        transform: trsMatrix(0, 0.095, 0.106),
        colorHex: hairHex,
      });
    } else if (resolved.facialHair === 'goatee') {
      facialHairParts.push(
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.032, 0.01, 0.012), radius: 0.005 }),
          transform: trsMatrix(0, 0.095, 0.106),
          colorHex: hairHex,
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.032, 0.034, 0.024), radius: 0.014 }),
          transform: trsMatrix(0, 0.056, 0.088),
          colorHex: hairHex,
        },
      );
    } else if (resolved.facialHair === 'fullBeard') {
      facialHairParts.push({
        geometry: new SphereGeometry({ radius: 0.094, latitudeBands: 8, longitudeBands: 12 }),
        transform: trsMatrix(0, 0.064, 0.034, 0, 0, 0, 0.95, 0.94, 0.96),
        colorHex: hairHex,
      });
    }

    const glassesParts: GeometryPart[] = [];
    if (resolved.glassesStyle !== 'none') {
      const gs = resolved.glassesStyle;
      const lensHex =
        gs === 'clearSafety'
          ? '#B8E4F4'
          : gs === 'amberTint'
            ? '#F0A42C'
            : gs === 'aviator'
              ? '#243C38'
              : gs === 'dustGoggles'
                ? '#78C8DF'
                : '#18212A';
      const frameHex =
        gs === 'aviator' ? '#D6A83A' : gs === 'dustGoggles' ? '#2B3038' : '#33383F';
      const lensH = gs === 'dustGoggles' ? 0.026 : gs === 'aviator' ? 0.023 : 0.02;
      glassesParts.push(
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.036, lensH, 0.009), radius: 0.004 }),
          transform: trsMatrix(-0.042, 0.138, 0.116),
          colorHex: lensHex,
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.036, lensH, 0.009), radius: 0.004 }),
          transform: trsMatrix(0.042, 0.138, 0.116),
          colorHex: lensHex,
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.018, 0.006, 0.007), radius: 0.002 }),
          transform: trsMatrix(0, 0.146, 0.118),
          colorHex: frameHex,
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.006, 0.005, 0.068), radius: 0.002 }),
          transform: trsMatrix(-0.102, 0.138, 0.055),
          colorHex: frameHex,
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.006, 0.005, 0.068), radius: 0.002 }),
          transform: trsMatrix(0.102, 0.138, 0.055),
          colorHex: frameHex,
        },
      );
      if (gs === 'dustGoggles') {
        glassesParts.push({
          geometry: new CylinderGeometry({ radius: 0.122, height: 0.024, capSegments: 16 }),
          transform: trsMatrix(0, 0.138, -0.006, 0, 0, 0, 0.96, 1, 1.04),
          colorHex: '#23282E',
        });
      }
    }

    const headParts: GeometryPart[] = [
      // Rounded skull
      {
        geometry: new SphereGeometry({ radius: 0.116, latitudeBands: 10, longitudeBands: 14 }),
        transform: trsMatrix(0, 0.132, 0, 0, 0, 0, 0.92, 1.08, 0.98),
        colorHex: skinHex,
      },
      // Rounded jaw / chin
      {
        geometry: new SphereGeometry({ radius: 0.084, latitudeBands: 8, longitudeBands: 12 }),
        transform: trsMatrix(0, 0.075, 0.024, 0, 0, 0, 0.90, 0.88, 0.96),
        colorHex: skinHex,
      },
      ...hairParts,
      // Ears
      {
        geometry: new SphereGeometry({ radius: 0.024, latitudeBands: 6, longitudeBands: 8 }),
        transform: trsMatrix(-0.106, 0.125, -0.005, 0, 0, 0, 0.55, 1.15, 0.85),
        colorHex: skinShadeHex,
      },
      {
        geometry: new SphereGeometry({ radius: 0.024, latitudeBands: 6, longitudeBands: 8 }),
        transform: trsMatrix(0.106, 0.125, -0.005, 0, 0, 0, 0.55, 1.15, 0.85),
        colorHex: skinShadeHex,
      },
      // Nose
      {
        geometry: new SphereGeometry({ radius: 0.020, latitudeBands: 6, longitudeBands: 8 }),
        transform: trsMatrix(0, 0.116, 0.114, 0, 0, 0, 0.8, 0.95, 1.15),
        colorHex: skinShadeHex,
      },
      // Eyes + brows + smile
      {
        geometry: new SphereGeometry({ radius: 0.015, latitudeBands: 6, longitudeBands: 8 }),
        transform: trsMatrix(-0.042, 0.138, 0.103, 0, 0, 0, 0.95, 1.15, 0.65),
        colorHex: eyeHex,
      },
      {
        geometry: new SphereGeometry({ radius: 0.015, latitudeBands: 6, longitudeBands: 8 }),
        transform: trsMatrix(0.042, 0.138, 0.103, 0, 0, 0, 0.95, 1.15, 0.65),
        colorHex: eyeHex,
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.022, 0.006, 0.008), radius: 0.003 }),
        transform: trsMatrix(-0.042, 0.162, 0.102, 0, 0, 6),
        colorHex: browHex,
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.022, 0.006, 0.008), radius: 0.003 }),
        transform: trsMatrix(0.042, 0.162, 0.102, 0, 0, -6),
        colorHex: browHex,
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.024, 0.0055, 0.008), radius: 0.004 }),
        transform: trsMatrix(0, 0.078, 0.105),
        colorHex: '#B96B54',
      },
      ...facialHairParts,
      ...glassesParts,
      ...helmetParts,
    ];

    const armUpperParts: GeometryPart[] = [
      // Rounded shoulder deltoid cap
      {
        geometry: new SphereGeometry({ radius: 0.068, latitudeBands: 8, longitudeBands: 10 }),
        transform: trsMatrix(0, 0, 0, 0, 0, 0, 0.96, 1.04, 0.96),
        colorHex: resolved.outfit.sleevesHex,
      },
      // Tapered upper arm
      {
        geometry: new ConeGeometry({ baseRadius: 0.048, peakRadius: 0.062, height: 0.25, heightSegments: 2, capSegments: 10 }),
        transform: trsMatrix(0, -0.135, 0),
        colorHex: resolved.outfit.sleevesHex,
      },
    ];

    const handMainHex = resolved.gloveStyle !== 'none' ? resolved.gloveHex : skinHex;
    const handTrimHex = resolved.gloveStyle !== 'none' ? resolved.gloveTrimHex : skinShadeHex;
    const makeArmLowerParts = (sideSign: number): GeometryPart[] => [
      // Elbow joint sphere
      {
        geometry: new SphereGeometry({ radius: 0.047, latitudeBands: 7, longitudeBands: 10 }),
        transform: trsMatrix(0, 0, 0),
        colorHex: resolved.outfit.sleevesHex,
      },
      // Tapered forearm
      {
        geometry: new ConeGeometry({ baseRadius: 0.036, peakRadius: 0.047, height: 0.23, heightSegments: 2, capSegments: 10 }),
        transform: trsMatrix(0, -0.125, 0),
        colorHex: resolved.outfit.sleevesHex,
      },
      ...(resolved.gloveStyle !== 'none'
        ? ([
            {
              geometry: new CylinderGeometry({
                radius: resolved.gloveStyle === 'hiVisWinter' ? 0.048 : 0.042,
                height: resolved.gloveStyle === 'hiVisWinter' ? 0.055 : 0.036,
                capSegments: 10,
              }),
              transform: trsMatrix(0, -0.235, 0),
              colorHex: handTrimHex,
            },
          ] as GeometryPart[])
        : []),
      // Wrist & palm
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.025, 0.036, 0.035), radius: 0.015 }),
        transform: trsMatrix(0, -0.262, 0.004),
        colorHex: handMainHex,
      },
      // Fingers + angled thumb
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.022, 0.026, 0.029), radius: 0.012 }),
        transform: trsMatrix(0, -0.305, 0.008, 10, 0, 0),
        colorHex: resolved.gloveStyle === 'fingerless' ? skinHex : handTrimHex,
      },
      {
        geometry: new CapsuleGeometry({ radius: 0.012, height: 0.046 }),
        transform: trsMatrix(-sideSign * 0.02, -0.268, 0.035, 42, 0, sideSign * 18),
        colorHex: handMainHex,
      },
    ];

    const thighParts: GeometryPart[] = [
      // Hip joint ball + tapered thigh
      {
        geometry: new SphereGeometry({ radius: 0.086, latitudeBands: 8, longitudeBands: 10 }),
        transform: trsMatrix(0, 0, 0),
        colorHex: resolved.pantHex,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new ConeGeometry({ baseRadius: 0.064, peakRadius: 0.086, height: 0.37, heightSegments: 2, capSegments: 12 }),
        transform: trsMatrix(0, -0.195, 0),
        colorHex: resolved.pantHex,
        atlasTile: [0, 0, 2, 2],
      },
    ];

    const shinParts: GeometryPart[] = [
      // Rounded knee joint + tapered calf/shin
      {
        geometry: new SphereGeometry({ radius: 0.062, latitudeBands: 8, longitudeBands: 10 }),
        transform: trsMatrix(0, 0, 0),
        colorHex: resolved.pantHex,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new ConeGeometry({ baseRadius: 0.048, peakRadius: 0.063, height: 0.30, heightSegments: 2, capSegments: 12 }),
        transform: trsMatrix(0, -0.16, 0),
        colorHex: resolved.pantHex,
        atlasTile: [0, 0, 2, 2],
      },
      ...(resolved.kneePads
        ? ([
            {
              geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.058, 0.052, 0.032), radius: 0.014 }),
              transform: trsMatrix(0, -0.01, 0.056),
              colorHex: '#252930',
            },
          ] as GeometryPart[])
        : []),
      // Boot collar cuff (taller for Mud Welly / Tall Logger)
      {
        geometry: new CylinderGeometry({
          radius: resolved.boot.id === 'wellington' ? 0.061 : 0.056,
          height: resolved.boot.id === 'wellington' ? 0.145 : 0.065,
          capSegments: 12,
        }),
        transform: trsMatrix(0, resolved.boot.id === 'wellington' ? -0.255 : -0.295, 0),
        colorHex: resolved.boot.upperHex,
        atlasTile: [1, 0, 2, 2],
      },
    ];

    const footParts: GeometryPart[] = [
      // Rounded ankle sphere
      {
        geometry: new SphereGeometry({ radius: 0.051, latitudeBands: 7, longitudeBands: 10 }),
        transform: trsMatrix(0, 0, 0),
        colorHex: resolved.boot.upperHex,
        atlasTile: [1, 0, 2, 2],
      },
      // Boot heel & upper
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.056, 0.036, 0.095), radius: 0.022 }),
        transform: trsMatrix(0, -0.038, 0.036),
        colorHex: resolved.boot.upperHex,
        atlasTile: [1, 0, 2, 2],
      },
      // Rounded steel/leather toe box
      {
        geometry: new SphereGeometry({ radius: 0.056, latitudeBands: 7, longitudeBands: 10 }),
        transform: trsMatrix(0, -0.044, 0.118, 0, 0, 0, 1.0, 0.68, 1.2),
        colorHex: resolved.boot.toeHex,
      },
      // Sole (bottom at y = -0.080)
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.06, 0.011, 0.115), radius: 0.006 }),
        transform: trsMatrix(0, -0.069, 0.052),
        colorHex: resolved.boot.soleHex,
      },
    ];

    const torsoMesh = mergeGeometries(this.meshDevice, torsoParts, true);
    const headMesh = mergeGeometries(this.meshDevice, headParts, true);
    const thighMesh = mergeGeometries(this.meshDevice, thighParts, true);
    const shinMesh = mergeGeometries(this.meshDevice, shinParts, true);
    const footMesh = mergeGeometries(this.meshDevice, footParts, true);
    const armUpperMesh = mergeGeometries(this.meshDevice, armUpperParts, true);
    const leftArmLowerMesh = mergeGeometries(this.meshDevice, makeArmLowerParts(-1), true);
    const rightArmLowerMesh = mergeGeometries(this.meshDevice, makeArmLowerParts(1), true);

    this.dynamicMeshes.push(
      torsoMesh,
      headMesh,
      thighMesh,
      shinMesh,
      footMesh,
      armUpperMesh,
      leftArmLowerMesh,
      rightArmLowerMesh,
    );

    const setRenderMesh = (pivot: Entity, mesh: Mesh, shadows: boolean) => {
      if (!AppBase.getApplication()) return;
      if (pivot.render) {
        pivot.render.meshInstances = [new MeshInstance(mesh, this.workerMat)];
      } else {
        pivot.addComponent('render', {
          meshInstances: [new MeshInstance(mesh, this.workerMat)],
          castShadows: shadows,
          receiveShadows: true,
        });
      }
    };
    setRenderMesh(this.torsoPivot, torsoMesh, true);
    setRenderMesh(this.headPivot, headMesh, true);
    setRenderMesh(this.leftLegPivot, thighMesh, false);
    setRenderMesh(this.rightLegPivot, thighMesh, false);
    setRenderMesh(this.leftKneePivot, shinMesh, false);
    setRenderMesh(this.rightKneePivot, shinMesh, false);
    setRenderMesh(this.leftFootPivot, footMesh, false);
    setRenderMesh(this.rightFootPivot, footMesh, false);
    setRenderMesh(this.leftArmPivot, armUpperMesh, false);
    setRenderMesh(this.rightArmPivot, armUpperMesh, false);
    setRenderMesh(this.leftElbowPivot, leftArmLowerMesh, false);
    setRenderMesh(this.rightElbowPivot, rightArmLowerMesh, false);
  }

  updateMenuHeroWave(timeSec: number): void {
    const breath = Math.sin(timeSec * 2.1) * 0.012;
    const waveCycle = (Math.sin(timeSec * 2.4) + 1) * 0.5;
    const shoulderLift = -112 + Math.sin(timeSec * 4.2) * (10 * waveCycle);
    const elbowWave = -62 + Math.sin(timeSec * 6.4) * (24 * waveCycle + 8);
    this.entity.setPosition(this.pos);
    this.entity.setEulerAngles(0, this.yawDeg, 0);
    this.hipPivot.setLocalPosition(0, STANDING_HIP_Y + breath, 0);
    this.torsoPivot.setLocalEulerAngles(Math.sin(timeSec * 1.4) * 2.2, Math.sin(timeSec * 0.9) * 5, 0);
    this.headPivot.setLocalEulerAngles(-2 + Math.sin(timeSec * 1.7) * 2, Math.sin(timeSec * 0.7) * 6, 0);
    this.leftLegPivot.setLocalEulerAngles(-2, 0, -2);
    this.rightLegPivot.setLocalEulerAngles(2, 0, 2);
    this.leftKneePivot.setLocalEulerAngles(4, 0, 0);
    this.rightKneePivot.setLocalEulerAngles(4, 0, 0);
    this.leftFootPivot.setLocalEulerAngles(-2, 0, 0);
    this.rightFootPivot.setLocalEulerAngles(-2, 0, 0);
    this.leftArmPivot.setLocalEulerAngles(-5, 0, -7);
    this.leftElbowPivot.setLocalEulerAngles(-14, 0, 0);
    this.rightArmPivot.setLocalEulerAngles(shoulderLift, 0, 24);
    this.rightElbowPivot.setLocalEulerAngles(elbowWave, 0, -8);
  }

  /** Calm natural stance for the Crew Outfitter camera focus views (no hand blocking face). */
  updateCharacterPreviewIdle(timeSec: number): void {
    const breath = Math.sin(timeSec * 2.0) * 0.008;
    const headLook = Math.sin(timeSec * 0.85) * 3.5;
    this.entity.setPosition(this.pos);
    this.entity.setEulerAngles(0, this.yawDeg, 0);
    this.hipPivot.setLocalPosition(0, STANDING_HIP_Y + breath, 0);
    this.hipPivot.setLocalEulerAngles(0, 0, Math.sin(timeSec * 0.7) * 1.2);
    this.torsoPivot.setLocalEulerAngles(Math.sin(timeSec * 2.0) * 1.2, 0, -Math.sin(timeSec * 0.7) * 1.0);
    this.headPivot.setLocalEulerAngles(Math.sin(timeSec * 1.3) * 1.5, headLook, 0);
    this.leftLegPivot.setLocalEulerAngles(-1, 0, -2.5);
    this.rightLegPivot.setLocalEulerAngles(1, 0, 2.5);
    this.leftKneePivot.setLocalEulerAngles(3, 0, 0);
    this.rightKneePivot.setLocalEulerAngles(3, 0, 0);
    this.leftFootPivot.setLocalEulerAngles(0, 0, 0);
    this.rightFootPivot.setLocalEulerAngles(0, 0, 0);
    this.leftArmPivot.setLocalEulerAngles(-3, 0, -6);
    this.rightArmPivot.setLocalEulerAngles(3, 0, 6);
    this.leftElbowPivot.setLocalEulerAngles(-12, 0, 0);
    this.rightElbowPivot.setLocalEulerAngles(-12, 0, 0);
  }

  getPosition(): Vec3 {
    return this.pos;
  }

  getYawDeg(): number {
    return this.yawDeg;
  }

  isSeated(): boolean {
    return this.seated;
  }

  isFallenOrGettingUp(): boolean {
    return this.fallPhase !== 'none';
  }

  /**
   * Launches the rider into a ragdoll-style tumble from a dirt-bike crash,
   * followed by ground rest and an animated push-up / get-up recovery.
   */
  fallFromCrash(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    yawDeg: number,
  ): void {
    this.seated = false;
    this.entity.enabled = true;
    this.pos.set(x, y, z);
    this.vel.set(vx, vy, vz);
    this.yawDeg = yawDeg;
    this.grounded = false;
    this.fallPhase = 'flying';
    this.fallTimer = 0;
    this.fallRollDeg = 18;
    this.visualPose = 'ragdoll';
  }

  consumeStepAudioEvent(): boolean {
    const fired = this.stepTriggered;
    this.stepTriggered = false;
    return fired;
  }

  setSeated(seated: boolean, pose: WorkerVisualPose = seated ? 'cab' : 'standing'): void {
    this.seated = seated;
    this.visualPose = pose;
    if (!seated) {
      this.vel.set(0, 0, 0);
      this.speedKmh = 0;
    }
  }

  setClimbingPose(phase: number): void {
    this.visualPose = 'climbing';
    this.climbPhase = clamp(phase, 0, 1);
  }

  /** Sync world transform directly while boarding, seated, or exiting. */
  setPoseTransform(worldPos: Vec3, worldRot: Quat, pose: WorkerVisualPose, climbPhase = 0): void {
    this.pos.copy(worldPos);
    this.rotScratch.copy(worldRot);
    this.visualPose = pose;
    this.climbPhase = climbPhase;
    this.entity.setPosition(this.pos);
    this.entity.setRotation(this.rotScratch);
  }

  setWorldYawPosition(x: number, y: number, z: number, yawDeg: number, pose: WorkerVisualPose = 'standing'): void {
    this.pos.set(x, y, z);
    this.yawDeg = yawDeg;
    this.visualPose = pose;
    this.entity.setPosition(this.pos);
    this.entity.setEulerAngles(0, this.yawDeg, 0);
  }

  getCollider(): ProtectedFootprint {
    return {
      kind: 'circle',
      x: this.pos.x,
      z: this.pos.z,
      radius: 0.9,
    };
  }

  getDynamicColliders(): readonly DynamicVehicleCollider[] {
    if (this.seated) {
      return [];
    }
    return [
      {
        id: this.id,
        footprint: {
          kind: 'circle',
          x: this.pos.x,
          z: this.pos.z,
          radius: PLAYER_RADIUS,
        },
        minY: this.pos.y,
        maxY: this.pos.y + PLAYER_HEIGHT,
        tag: 'player',
      },
    ];
  }

  enter(): void {
    this.seated = false;
    this.visualPose = 'standing';
    this.entity.enabled = true;
  }

  exit(): void {
    this.vel.set(0, 0, 0);
    this.speedKmh = 0;
  }

  placeAt(x: number, z: number, yawDeg: number, terrain: TerrainSurface): void {
    const b = terrain.halfSize - 4;
    const cx = clamp(x, -b, b);
    const cz = clamp(z, -b, b);
    this.pos.set(cx, terrain.sampleHeight(cx, cz), cz);
    this.yawDeg = yawDeg;
    this.vel.set(0, 0, 0);
    this.grounded = true;
    this.seated = false;
    this.visualPose = 'standing';
    this.walkPhase = 0;
    this.entity.setPosition(this.pos);
    this.entity.setEulerAngles(0, this.yawDeg, 0);
  }

  resetUpright(terrain: TerrainSurface): void {
    const water = terrain.sampleWaterState?.(this.pos.x, this.pos.z);
    if (water && water.depth > 0.3 && terrain.findNearestDryBank) {
      const bank = terrain.findNearestDryBank(this.pos.x, this.pos.z);
      this.pos.x = bank.x;
      this.pos.z = bank.z;
    }
    const b = terrain.halfSize - 6;
    this.pos.x = clamp(this.pos.x, -b, b);
    this.pos.z = clamp(this.pos.z, -b, b);
    this.pos.y = terrain.sampleHeight(this.pos.x, this.pos.z) + 0.15;
    this.vel.set(0, 0, 0);
    this.grounded = true;
    this.seated = false;
    this.isSwimming = false;
    this.inWaterDepth = 0;
    this.visualPose = 'standing';
    this.entity.setPosition(this.pos);
  }

  /**
   * Auto-walk toward a vehicle boarding entry point. Returns true once arrived.
   */
  walkToward(
    targetX: number,
    targetZ: number,
    dt: number,
    terrain: TerrainSurface,
    collision: CollisionWorld,
    otherVehicles: readonly DynamicVehicleCollider[],
  ): boolean {
    if (this.fallPhase !== 'none') {
      return false;
    }
    this.visualPose = 'standing';
    this.seated = false;
    this.lastMoveX = 0;
    this.lastMoveZ = 0;
    const dx = targetX - this.pos.x;
    const dz = targetZ - this.pos.z;
    const dist = Math.hypot(dx, dz);
    if (dist <= 0.42) {
      this.vel.set(0, 0, 0);
      this.speedKmh = 0;
      this.walkPhase = 0;
      return true;
    }

    const dirX = dx / dist;
    const dirZ = dz / dist;
    const stepSpeed = Math.min(AUTO_WALK_SPEED, dist / Math.max(dt, 0.016));
    this.vel.x = dirX * stepSpeed;
    this.vel.z = dirZ * stepSpeed;
    const targetYaw = (Math.atan2(dirX, dirZ) * 180) / Math.PI;
    this.yawDeg = lerpAngleDeg(this.yawDeg, targetYaw, 1 - Math.exp(-16 * dt));

    const prevX = this.pos.x;
    const prevZ = this.pos.z;
    const candX = prevX + this.vel.x * dt;
    const candZ = prevZ + this.vel.z * dt;
    const res = collision.resolveSweptCircleMotion(
      prevX,
      prevZ,
      candX,
      candZ,
      PLAYER_RADIUS,
      this.vel.x,
      this.vel.z,
      otherVehicles,
      this.id,
      this.pos.y,
      this.pos.y + PLAYER_HEIGHT,
    );
    this.pos.x = res.x;
    this.pos.z = res.z;
    this.pos.y = terrain.sampleHeight(this.pos.x, this.pos.z);
    this.grounded = true;

    const horizSpeed = Math.hypot(this.pos.x - prevX, this.pos.z - prevZ) / Math.max(dt, 1e-4);
    this.speedKmh = horizSpeed * 3.6;
    this.gaitBlend = lerp(this.gaitBlend, clamp(horizSpeed / 1.1, 0, 1), 1 - Math.exp(-12 * dt));
    this.runBlend = lerp(this.runBlend, clamp((horizSpeed - 2.1) / 2.0, 0, 1), 1 - Math.exp(-10 * dt));
    const stride = lerp(WALK_STRIDE_M, RUN_STRIDE_M, this.runBlend);
    this.walkPhase += (horizSpeed / stride) * Math.PI * 2 * dt;
    return Math.hypot(targetX - this.pos.x, targetZ - this.pos.z) <= 0.48;
  }

  fixedUpdate(
    dt: number,
    input: ControlInput,
    terrain: TerrainSurface,
    collision: CollisionWorld,
    otherVehicles: readonly DynamicVehicleCollider[],
  ): void {
    this.idleTimeSec += dt;
    if (this.fallPhase !== 'none') {
      this.stepFallState(dt, terrain, collision, otherVehicles);
      return;
    }

    this.visualPose = 'standing';
    this.seated = false;
    this.lastMoveX = input.moveX;
    this.lastMoveZ = input.moveZ;

    const water = terrain.sampleWaterState?.(this.pos.x, this.pos.z);
    const waterDepth = water?.depth ?? 0;
    this.inWaterDepth = waterDepth;
    this.isSwimming = waterDepth > 0.85 && this.pos.y <= (water?.surfaceY ?? -999) + 0.1;

    if (this.isSwimming) {
      this.visualPose = 'swimming';
    }

    const camYaw = input.cameraYawRad;
    const fwdX = -Math.sin(camYaw);
    const fwdZ = -Math.cos(camYaw);
    const rightX = Math.cos(camYaw);
    const rightZ = -Math.sin(camYaw);

    const wishX = fwdX * input.moveZ + rightX * input.moveX;
    const wishZ = fwdZ * input.moveZ + rightZ * input.moveX;
    const wishLen = Math.hypot(wishX, wishZ);

    const speedScale = this.isSwimming
      ? 0.56
      : waterDepth > 0.15
        ? clamp(1 - waterDepth * 0.52, 0.45, 0.95)
        : 1.0;

    let targetVx = 0;
    let targetVz = 0;
    const prevYawDeg = this.yawDeg;
    if (wishLen > 0.05) {
      const dirX = wishX / wishLen;
      const dirZ = wishZ / wishLen;
      const mag = Math.min(1, wishLen);
      const isSprinting = Boolean(input.sprintHeld);
      const baseSpeed = isSprinting
        ? lerp(WALK_SPEED, RUN_SPEED, mag >= 0.82 ? 1 : clamp((mag - 0.5) / 0.35, 0.72, 1))
        : WALK_SPEED * (mag >= 0.55 ? 1 : clamp(mag / 0.55, 0.38, 1));
      targetVx = dirX * baseSpeed * speedScale;
      targetVz = dirZ * baseSpeed * speedScale;

      const targetYaw = (Math.atan2(dirX, dirZ) * 180) / Math.PI;
      const turnRate = isSprinting ? 9.5 : 11.5;
      this.yawDeg = lerpAngleDeg(this.yawDeg, targetYaw, 1 - Math.exp(-turnRate * dt));
    }
    const rawYawDiff = ((this.yawDeg - prevYawDeg + 540) % 360) - 180;
    const instYawRate = dt > 1e-4 ? rawYawDiff / dt : 0;
    this.yawRateDeg = lerp(this.yawRateDeg, instYawRate, 1 - Math.exp(-10 * dt));

    if (water && waterDepth > 0.2 && water.flowSpeed > 0.02) {
      const currentFactor = this.isSwimming ? 1.0 : clamp((waterDepth - 0.15) * 0.75, 0, 0.7);
      targetVx += water.flowX * water.flowSpeed * currentFactor;
      targetVz += water.flowZ * water.flowSpeed * currentFactor;
    }

    const prevSpeed = Math.hypot(this.vel.x, this.vel.z);
    const targetSpeed = Math.hypot(targetVx, targetVz);
    const accel = this.isSwimming
      ? 5.5
      : this.grounded
        ? targetSpeed < prevSpeed
          ? 13.5
          : 9.0
        : 5.0;
    const blend = 1 - Math.exp(-accel * dt);
    this.vel.x += (targetVx - this.vel.x) * blend;
    this.vel.z += (targetVz - this.vel.z) * blend;
    const nextSpeed = Math.hypot(this.vel.x, this.vel.z);
    const accelDelta = dt > 1e-4 ? clamp((nextSpeed - prevSpeed) / dt, -8, 12) : 0;
    this.accelLeanDeg = lerp(this.accelLeanDeg, accelDelta * 0.55, 1 - Math.exp(-9 * dt));

    const nextX = this.pos.x + this.vel.x * dt;
    const nextZ = this.pos.z + this.vel.z * dt;
    const nextQuery = collision.queryGroundSurface(
      terrain,
      nextX,
      nextZ,
      this.pos.y,
      0.52,
      this.normalScratch,
    );
    const nextGroundY = nextQuery.height;
    // Character slope physics: slow uphill progress, prevent climbing near-vertical walls, slide down very steep slopes
    if (this.grounded && !this.isSwimming) {
      const slopeFwd =
        wishLen > 0.05
          ? (this.normalScratch.x * (wishX / wishLen) + this.normalScratch.z * (wishZ / wishLen))
          : 0;
      if (slopeFwd < -0.22 && nextGroundY >= this.pos.y) {
        const uphillSlow = clamp(1 - (Math.abs(slopeFwd) - 0.22) * 0.95, 0.36, 1.0);
        this.vel.x *= uphillSlow;
        this.vel.z *= uphillSlow;
      }
      if (this.normalScratch.y < MIN_CLIMB_NORMAL_Y && nextGroundY > this.pos.y + 0.12) {
        const nx2d = this.normalScratch.x;
        const nz2d = this.normalScratch.z;
        const nLen = Math.hypot(nx2d, nz2d) || 1;
        const snx = nx2d / nLen;
        const snz = nz2d / nLen;
        const dot = this.vel.x * snx + this.vel.z * snz;
        if (dot < 0) {
          this.vel.x -= dot * snx;
          this.vel.z -= dot * snz;
        }
      }
      if (this.normalScratch.y < STEEP_SLIDE_NORMAL_Y) {
        const slideMul = clamp((STEEP_SLIDE_NORMAL_Y - this.normalScratch.y) * 18, 0.8, 7.5);
        this.vel.x += this.normalScratch.x * slideMul * dt * 8;
        this.vel.z += this.normalScratch.z * slideMul * dt * 8;
      }
    }

    if (this.isSwimming && water) {
      const targetFloatY = water.surfaceY - 0.72 + (input.jumpHeld ? 0.35 : 0);
      const buoyVel = (targetFloatY - this.pos.y) * 5.2;
      this.vel.y = lerp(this.vel.y, buoyVel, Math.min(1, 7.5 * dt));
      this.coyoteTimer = 0;
    } else {
      if (this.grounded) {
        this.coyoteTimer = 0.11;
      } else {
        this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);
      }

      if (input.jumpJustPressed && this.coyoteTimer > 0) {
        this.vel.y = JUMP_SPEED;
        this.grounded = false;
        this.coyoteTimer = 0;
      }

      this.vel.y += GRAVITY * dt;
    }

    const prevX = this.pos.x;
    const prevZ = this.pos.z;
    const candX = prevX + this.vel.x * dt;
    const candZ = prevZ + this.vel.z * dt;
    const res = collision.resolveSweptCircleMotion(
      prevX,
      prevZ,
      candX,
      candZ,
      PLAYER_RADIUS,
      this.vel.x,
      this.vel.z,
      otherVehicles,
      this.id,
      this.pos.y,
      this.pos.y + PLAYER_HEIGHT,
      { vehicleY: this.pos.y, maxStepM: 0.52 },
    );
    this.pos.x = res.x;
    this.pos.z = res.z;

    if (res.collided) {
      const vn = this.vel.x * res.normalX + this.vel.z * res.normalZ;
      if (vn < 0) {
        this.vel.x -= vn * res.normalX;
        this.vel.z -= vn * res.normalZ;
      }
    }

    this.pos.y += this.vel.y * dt;
    const groundInfo = collision.queryGroundSurface(
      terrain,
      this.pos.x,
      this.pos.z,
      this.pos.y,
      0.52,
      this.normalScratch,
    );
    const groundY = groundInfo.height;
    // Project surface slope into player-local forward & right space for foot & stance planting
    const yawRad = (this.yawDeg * Math.PI) / 180;
    const pFwdX = Math.sin(yawRad);
    const pFwdZ = Math.cos(yawRad);
    const pRightX = Math.cos(yawRad);
    const pRightZ = -Math.sin(yawRad);
    const slopeFwdDot = this.normalScratch.x * pFwdX + this.normalScratch.z * pFwdZ;
    const slopeRightDot = this.normalScratch.x * pRightX + this.normalScratch.z * pRightZ;
    const targetSlopePitch = clamp(Math.asin(clamp(-slopeFwdDot, -0.75, 0.75)) * (180 / Math.PI), -28, 28);
    const targetSlopeRoll = clamp(Math.asin(clamp(slopeRightDot, -0.65, 0.65)) * (180 / Math.PI), -22, 22);
    this.groundSlopePitchDeg = lerp(this.groundSlopePitchDeg, targetSlopePitch, 1 - Math.exp(-12 * dt));
    this.groundSlopeRollDeg = lerp(this.groundSlopeRollDeg, targetSlopeRoll, 1 - Math.exp(-12 * dt));

    if (this.isSwimming && water) {
      if (this.pos.y <= groundY) {
        this.pos.y = groundY;
        this.vel.y = Math.max(0, this.vel.y);
      }
      this.grounded = false;
    } else if (this.pos.y <= groundY) {
      this.pos.y = groundY;
      this.vel.y = 0;
      this.grounded = true;
    } else if (this.grounded && this.pos.y - groundY < 0.22 && this.vel.y <= 0) {
      this.pos.y = groundY;
      this.vel.y = 0;
    } else {
      this.grounded = false;
    }

    const horizSpeed = Math.hypot(this.pos.x - prevX, this.pos.z - prevZ) / Math.max(dt, 1e-4);
    this.speedKmh = Math.hypot(this.vel.x, this.vel.z) * 3.6;
    const activeRun = clamp((horizSpeed - 2.15) / 2.0, 0, 1);
    const activeGait = this.grounded || this.isSwimming ? clamp(horizSpeed / 0.75, 0, 1) : 0;
    this.runBlend = lerp(this.runBlend, activeRun, 1 - Math.exp(-9 * dt));
    this.gaitBlend = lerp(this.gaitBlend, activeGait, 1 - Math.exp(-12 * dt));

    if ((this.grounded || this.isSwimming) && horizSpeed > 0.14) {
      const stride = this.isSwimming ? 1.45 : lerp(WALK_STRIDE_M, RUN_STRIDE_M, this.runBlend);
      this.walkPhase += (horizSpeed / stride) * Math.PI * 2 * dt;
      const bucket = Math.floor(this.walkPhase / Math.PI);
      if (bucket !== this.lastStepBucket) {
        this.lastStepBucket = bucket;
        this.stepTriggered = true;
      }
    } else {
      this.lastStepBucket = Math.floor(this.walkPhase / Math.PI);
    }
  }

  private stepFallState(
    dt: number,
    terrain: TerrainSurface,
    collision: CollisionWorld,
    otherVehicles: readonly DynamicVehicleCollider[],
  ): void {
    this.fallTimer += dt;
    this.lastMoveX = 0;
    this.lastMoveZ = 0;

    if (this.fallPhase === 'flying') {
      this.visualPose = 'ragdoll';
      this.vel.y += GRAVITY * dt;
      const drag = Math.exp(-1.1 * dt);
      this.vel.x *= drag;
      this.vel.z *= drag;
      this.fallRollDeg += 340 * dt;

      const prevX = this.pos.x;
      const prevZ = this.pos.z;
      const res = collision.resolveSweptCircleMotion(
        prevX,
        prevZ,
        prevX + this.vel.x * dt,
        prevZ + this.vel.z * dt,
        PLAYER_RADIUS,
        this.vel.x,
        this.vel.z,
        otherVehicles,
        this.id,
        this.pos.y,
        this.pos.y + PLAYER_HEIGHT,
      );
      this.pos.x = res.x;
      this.pos.z = res.z;
      if (res.collided) {
        this.vel.x *= -0.3;
        this.vel.z *= -0.3;
      }

      this.pos.y += this.vel.y * dt;
      const gy = terrain.sampleHeight(this.pos.x, this.pos.z);
      if (this.pos.y <= gy) {
        this.pos.y = gy;
        this.vel.y = 0;
        this.vel.x *= 0.45;
        this.vel.z *= 0.45;
        this.grounded = true;
        this.fallPhase = 'down';
        this.fallTimer = 0;
        this.fallRollDeg = 88;
      }
      this.speedKmh = Math.hypot(this.vel.x, this.vel.z) * 3.6;
      return;
    }

    if (this.fallPhase === 'down') {
      this.visualPose = 'ragdoll';
      const drag = Math.exp(-7.5 * dt);
      this.vel.x *= drag;
      this.vel.z *= drag;
      const res = collision.resolveSweptCircleMotion(
        this.pos.x,
        this.pos.z,
        this.pos.x + this.vel.x * dt,
        this.pos.z + this.vel.z * dt,
        PLAYER_RADIUS,
        this.vel.x,
        this.vel.z,
        otherVehicles,
        this.id,
        this.pos.y,
        this.pos.y + 0.8,
      );
      this.pos.x = res.x;
      this.pos.z = res.z;
      this.pos.y = terrain.sampleHeight(this.pos.x, this.pos.z);
      this.speedKmh = Math.hypot(this.vel.x, this.vel.z) * 3.6;
      if (this.fallTimer >= 0.55) {
        this.fallPhase = 'getup';
        this.fallTimer = 0;
        this.vel.set(0, 0, 0);
      }
      return;
    }

    // Get-up animation (0.55s) before standing & remounting freely
    this.visualPose = 'getup';
    this.speedKmh = 0;
    this.fallRollDeg = lerp(88, 0, clamp(this.fallTimer / 0.55, 0, 1));
    if (this.fallTimer >= 0.55) {
      this.fallPhase = 'none';
      this.fallRollDeg = 0;
      this.visualPose = 'standing';
      this.grounded = true;
    }
  }

  updateVisuals(): void {
    if (this.visualPose === 'standing') {
      this.entity.setPosition(this.pos);
      this.entity.setEulerAngles(0, this.yawDeg, 0);

      const moveMix = this.grounded ? this.gaitBlend : 0;
      const runMix = this.grounded ? this.runBlend : 0;
      const idleMix = this.grounded ? 1 - moveMix : 0;

      const s = Math.sin(this.walkPhase);
      const c = Math.cos(this.walkPhase);
      const breath = Math.sin(this.idleTimeSec * 2.1) * 0.008 * idleMix;
      const idleShift = Math.sin(this.idleTimeSec * 0.85) * 1.4 * idleMix;

      if (!this.grounded) {
        // Crisp airborne jump pose
        this.hipPivot.setLocalPosition(0, STANDING_HIP_Y + 0.03, 0);
        this.hipPivot.setLocalEulerAngles(0, 0, 0);
        this.torsoPivot.setLocalEulerAngles(10, 0, 0);
        this.headPivot.setLocalEulerAngles(-6, 0, 0);
        this.leftLegPivot.setLocalEulerAngles(-24, 0, -4);
        this.rightLegPivot.setLocalEulerAngles(16, 0, 4);
        this.leftKneePivot.setLocalEulerAngles(44, 0, 0);
        this.rightKneePivot.setLocalEulerAngles(24, 0, 0);
        this.leftFootPivot.setLocalEulerAngles(-12, 0, 0);
        this.rightFootPivot.setLocalEulerAngles(18, 0, 0);
        this.leftArmPivot.setLocalEulerAngles(-42, 0, -14);
        this.rightArmPivot.setLocalEulerAngles(-28, 0, 14);
        this.leftElbowPivot.setLocalEulerAngles(-38, 0, 0);
        this.rightElbowPivot.setLocalEulerAngles(-32, 0, 0);
        return;
      }

      // Natural walk/run gait + breathing + slope conformity
      const strideLift = Math.abs(s) * lerp(0.024, 0.056, runMix) * moveMix;
      const hipTwistDeg = s * lerp(4.5, 9.5, runMix) * moveMix;
      const hipSwayDeg = c * lerp(2.2, 3.2, runMix) * moveMix + idleShift;
      const turnBankDeg = clamp(-this.yawRateDeg * 0.065, -9, 9) * moveMix;
      const forwardLeanDeg =
        lerp(3.5, 13.5, runMix) * moveMix + this.accelLeanDeg + this.groundSlopePitchDeg * 0.25 * moveMix;

      this.hipPivot.setLocalPosition(0, STANDING_HIP_Y + breath + strideLift - lerp(0, 0.032, runMix) * moveMix, 0);
      this.hipPivot.setLocalEulerAngles(0, hipTwistDeg, hipSwayDeg + turnBankDeg * 0.35);

      // Spine counters hip twist + leans with acceleration/turns + idle chest breath
      this.torsoPivot.setLocalEulerAngles(
        forwardLeanDeg + Math.sin(this.idleTimeSec * 2.1) * 1.4 * idleMix,
        -hipTwistDeg * 0.72,
        -hipSwayDeg * 0.45 + turnBankDeg * 0.65,
      );
      this.headPivot.setLocalEulerAngles(
        -forwardLeanDeg * 0.65 + Math.sin(this.idleTimeSec * 1.4) * 1.8 * idleMix,
        hipTwistDeg * 0.3 + Math.sin(this.idleTimeSec * 0.65) * 4.5 * idleMix,
        -turnBankDeg * 0.4,
      );

      // Leg swing (negative = thigh forward, positive = thigh back)
      const thighAmp = lerp(28, 52, runMix);
      const lThigh = -s * thighAmp * moveMix - 2 * idleMix;
      const rThigh = s * thighAmp * moveMix + 2 * idleMix;

      // Knee bend during swing forward + slight stance absorption at heel strike
      const lSwingKnee = Math.max(0, c) * lerp(40, 74, runMix) + Math.max(0, s) * lerp(10, 18, runMix);
      const rSwingKnee = Math.max(0, -c) * lerp(40, 74, runMix) + Math.max(0, -s) * lerp(10, 18, runMix);
      const slopeKneeShift = Math.abs(this.groundSlopePitchDeg) * 0.35;
      const lKnee = lSwingKnee * moveMix + (3 + slopeKneeShift) * idleMix;
      const rKnee = rSwingKnee * moveMix + (3 + slopeKneeShift) * idleMix;

      // Heel-to-toe ankle motion + slope foot planting
      const slopeAnkle = clamp(this.groundSlopePitchDeg * 0.6, -16, 16);
      const lAnkle =
        (-s * 18 - Math.max(0, s) * 10 + Math.max(0, -c) * 14) * moveMix + slopeAnkle;
      const rAnkle =
        (s * 18 - Math.max(0, -s) * 10 + Math.max(0, c) * 14) * moveMix + slopeAnkle;

      this.leftLegPivot.setLocalEulerAngles(lThigh, 0, -2.5 * idleMix - this.groundSlopeRollDeg * 0.15);
      this.rightLegPivot.setLocalEulerAngles(rThigh, 0, 2.5 * idleMix - this.groundSlopeRollDeg * 0.15);
      this.leftKneePivot.setLocalEulerAngles(lKnee, 0, 0);
      this.rightKneePivot.setLocalEulerAngles(rKnee, 0, 0);
      this.leftFootPivot.setLocalEulerAngles(lAnkle, 0, clamp(this.groundSlopeRollDeg * 0.45, -12, 12));
      this.rightFootPivot.setLocalEulerAngles(rAnkle, 0, clamp(this.groundSlopeRollDeg * 0.45, -12, 12));

      // Opposite arm swing + elbow flexion
      const armAmp = lerp(24, 52, runMix);
      this.leftArmPivot.setLocalEulerAngles(s * armAmp * moveMix - 3 * idleMix, 0, -5 - runMix * 4);
      this.rightArmPivot.setLocalEulerAngles(-s * armAmp * moveMix - 3 * idleMix, 0, 5 + runMix * 4);
      this.leftElbowPivot.setLocalEulerAngles(
        -12 * idleMix - (16 + lerp(20, 62, runMix) * Math.max(0, -s + 0.25)) * moveMix,
        0,
        0,
      );
      this.rightElbowPivot.setLocalEulerAngles(
        -12 * idleMix - (16 + lerp(20, 62, runMix) * Math.max(0, s + 0.25)) * moveMix,
        0,
        0,
      );
      return;
    }

    if (this.visualPose === 'swimming') {
      const stroke = Math.sin(this.walkPhase * 1.15);
      const kick = Math.sin(this.walkPhase * 2.3);
      this.entity.setPosition(this.pos.x, this.pos.y + 0.15, this.pos.z);
      this.entity.setEulerAngles(68, this.yawDeg, stroke * 10);
      this.hipPivot.setLocalPosition(0, 0.72, 0);
      this.torsoPivot.setLocalEulerAngles(8, stroke * 14, 0);
      this.headPivot.setLocalEulerAngles(-42, 0, 0);
      this.leftLegPivot.setLocalEulerAngles(kick * 26, 0, -5);
      this.rightLegPivot.setLocalEulerAngles(-kick * 26, 0, 5);
      this.leftKneePivot.setLocalEulerAngles(Math.max(0, -kick) * 26, 0, 0);
      this.rightKneePivot.setLocalEulerAngles(Math.max(0, kick) * 26, 0, 0);
      this.leftFootPivot.setLocalEulerAngles(25, 0, 0);
      this.rightFootPivot.setLocalEulerAngles(25, 0, 0);
      this.leftArmPivot.setLocalEulerAngles(-125 + stroke * 48, 0, -24);
      this.rightArmPivot.setLocalEulerAngles(-125 - stroke * 48, 0, 24);
      this.leftElbowPivot.setLocalEulerAngles(-24, 0, 0);
      this.rightElbowPivot.setLocalEulerAngles(-24, 0, 0);
      return;
    }

    if (this.visualPose === 'ragdoll') {
      this.entity.setPosition(this.pos.x, this.pos.y + 0.25, this.pos.z);
      this.entity.setEulerAngles(this.fallRollDeg, this.yawDeg, this.fallRollDeg * 0.45);
      this.hipPivot.setLocalPosition(0, 0.44, 0);
      this.torsoPivot.setLocalEulerAngles(25, 0, 0);
      this.headPivot.setLocalEulerAngles(-15, 0, 12);
      this.leftLegPivot.setLocalEulerAngles(-32, 0, -20);
      this.rightLegPivot.setLocalEulerAngles(28, 0, 22);
      this.leftKneePivot.setLocalEulerAngles(48, 0, 0);
      this.rightKneePivot.setLocalEulerAngles(28, 0, 0);
      this.leftFootPivot.setLocalEulerAngles(10, 0, 0);
      this.rightFootPivot.setLocalEulerAngles(12, 0, 0);
      this.leftArmPivot.setLocalEulerAngles(-115, 0, -40);
      this.rightArmPivot.setLocalEulerAngles(40, 0, 42);
      this.leftElbowPivot.setLocalEulerAngles(-35, 0, 0);
      this.rightElbowPivot.setLocalEulerAngles(-25, 0, 0);
      return;
    }

    if (this.visualPose === 'getup') {
      const t = clamp(this.fallTimer / 0.55, 0, 1);
      const ease = t * t * (3 - 2 * t);
      this.entity.setPosition(this.pos);
      this.entity.setEulerAngles(lerp(82, 0, ease), this.yawDeg, lerp(24, 0, ease));
      this.hipPivot.setLocalPosition(0, lerp(0.36, STANDING_HIP_Y, ease), 0);
      this.torsoPivot.setLocalEulerAngles(lerp(42, 0, ease), 0, 0);
      this.headPivot.setLocalEulerAngles(lerp(-28, 0, ease), 0, 0);
      this.leftLegPivot.setLocalEulerAngles(lerp(-58, 0, ease), 0, lerp(-12, 0, ease));
      this.rightLegPivot.setLocalEulerAngles(lerp(-24, 0, ease), 0, lerp(12, 0, ease));
      this.leftKneePivot.setLocalEulerAngles(lerp(72, 0, ease), 0, 0);
      this.rightKneePivot.setLocalEulerAngles(lerp(44, 0, ease), 0, 0);
      this.leftFootPivot.setLocalEulerAngles(0, 0, 0);
      this.rightFootPivot.setLocalEulerAngles(0, 0, 0);
      this.leftArmPivot.setLocalEulerAngles(lerp(-85, 0, ease), 0, lerp(-16, 0, ease));
      this.rightArmPivot.setLocalEulerAngles(lerp(-85, 0, ease), 0, lerp(16, 0, ease));
      this.leftElbowPivot.setLocalEulerAngles(lerp(-40, 0, ease), 0, 0);
      this.rightElbowPivot.setLocalEulerAngles(lerp(-40, 0, ease), 0, 0);
      return;
    }

    if (this.visualPose === 'climbing') {
      const k = Math.sin(this.climbPhase * Math.PI);
      this.hipPivot.setLocalPosition(0, 0.72 - 0.14 * this.climbPhase, 0);
      this.torsoPivot.setLocalEulerAngles(14 * k, 0, 0);
      this.headPivot.setLocalEulerAngles(-10 * k, 0, 0);
      this.leftLegPivot.setLocalEulerAngles(-52 * k - 35 * this.climbPhase, 0, 0);
      this.rightLegPivot.setLocalEulerAngles(-24 - 45 * this.climbPhase, 0, 0);
      this.leftKneePivot.setLocalEulerAngles(58 * k + 26 * this.climbPhase, 0, 0);
      this.rightKneePivot.setLocalEulerAngles(36 + 24 * this.climbPhase, 0, 0);
      this.leftFootPivot.setLocalEulerAngles(-14, 0, 0);
      this.rightFootPivot.setLocalEulerAngles(-14, 0, 0);
      this.leftArmPivot.setLocalEulerAngles(-75 * k - 25 * this.climbPhase, 0, -8);
      this.rightArmPivot.setLocalEulerAngles(-48 * k - 35 * this.climbPhase, 0, 8);
      this.leftElbowPivot.setLocalEulerAngles(-45, 0, 0);
      this.rightElbowPivot.setLocalEulerAngles(-45, 0, 0);
      return;
    }

    if (this.visualPose === 'cab') {
      // Compact seated cab driving pose inside excavator, loader, jeep, or haul truck
      this.hipPivot.setLocalPosition(0, 0.22, 0);
      this.torsoPivot.setLocalEulerAngles(4, 0, 0);
      this.headPivot.setLocalEulerAngles(-4, 0, 0);
      this.leftLegPivot.setLocalEulerAngles(-80, 0, -4);
      this.rightLegPivot.setLocalEulerAngles(-80, 0, 4);
      this.leftKneePivot.setLocalEulerAngles(76, 0, 0);
      this.rightKneePivot.setLocalEulerAngles(76, 0, 0);
      this.leftFootPivot.setLocalEulerAngles(-12, 0, 0);
      this.rightFootPivot.setLocalEulerAngles(-12, 0, 0);
      this.leftArmPivot.setLocalEulerAngles(-50, 0, -8);
      this.rightArmPivot.setLocalEulerAngles(-50, 0, 8);
      this.leftElbowPivot.setLocalEulerAngles(-42, 0, 0);
      this.rightElbowPivot.setLocalEulerAngles(-42, 0, 0);
      return;
    }

    // Bike straddle pose: knees bent around tank, torso tucked forward, elbows angled to bars
    const tuck = lerp(16, 24, 0.5);
    this.hipPivot.setLocalPosition(0, 0.34, 0);
    this.torsoPivot.setLocalEulerAngles(tuck, 0, 0);
    this.headPivot.setLocalEulerAngles(-tuck * 0.75, 0, 0);
    this.leftLegPivot.setLocalEulerAngles(-48, 0, -18);
    this.rightLegPivot.setLocalEulerAngles(-48, 0, 18);
    this.leftKneePivot.setLocalEulerAngles(64, 0, 0);
    this.rightKneePivot.setLocalEulerAngles(64, 0, 0);
    this.leftFootPivot.setLocalEulerAngles(-10, 0, 0);
    this.rightFootPivot.setLocalEulerAngles(-10, 0, 0);
    this.leftArmPivot.setLocalEulerAngles(-56, 0, -12);
    this.rightArmPivot.setLocalEulerAngles(-56, 0, 12);
    this.leftElbowPivot.setLocalEulerAngles(-38, 0, 0);
    this.rightElbowPivot.setLocalEulerAngles(-38, 0, 0);
  }

  getTotalMassKg(): number {
    return VEHICLE_PHYSICS_CONFIG.player.baseMassKg;
  }

  getHorizontalVelocity(): { vx: number; vz: number } {
    return { vx: this.vel.x, vz: this.vel.z };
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
    if (this.seated) return;
    if (hitterMassKg >= 500 && impactSpeedMs >= 4.2 && this.fallPhase === 'none') {
      const speedCap = Math.min(11, Math.hypot(dvx, dvz));
      const ang = Math.atan2(dvx, dvz);
      this.fallFromCrash(
        this.pos.x,
        this.pos.y + 0.15,
        this.pos.z,
        Math.sin(ang) * speedCap,
        2.6,
        Math.cos(ang) * speedCap,
        this.yawDeg,
      );
      return;
    }
    this.vel.x = clamp(this.vel.x + dvx, -12, 12);
    this.vel.z = clamp(this.vel.z + dvz, -12, 12);
  }

  getTransform(): { position: Vec3; yaw: number; speedKmh: number } {
    return { position: this.pos, yaw: this.yawDeg, speedKmh: this.speedKmh };
  }

  getCameraConfig(): CameraTargetConfig {
    this.camTarget.set(this.pos.x, this.pos.y + 1.15, this.pos.z);
    return {
      target: this.camTarget,
      distance: 8.5,
      height: 1.0,
      pitchDeg: 17,
      fovBoost: 5,
      speedPullback: 1.2,
      followYawDeg: this.yawDeg,
      signedSpeedMs: this.speedKmh / 3.6,
      throttleInput: this.lastMoveZ,
      steerInput: this.lastMoveX,
      mode: 'player',
      freezeAutoFollow: this.seated,
    };
  }

  getHudState(): VehicleHudState {
    const waterTag = this.isSwimming
      ? ' • Swimming (Space rise)'
      : this.inWaterDepth > 0.18
        ? ' • Wading'
        : '';
    return {
      id: this.id,
      label: this.label,
      speedKmh: this.speedKmh,
      loadPercent: null,
      loadLabel: null,
      hint: `WASD/Joystick walk (${`Shift`}+move run) • Space ${this.isSwimming ? 'surface' : 'jump'} • F / 1-5 board vehicle${waterTag} • R bank/unstuck`,
    };
  }

  serialize(): VehicleSaveData {
    return {
      x: this.pos.x,
      y: this.pos.y,
      z: this.pos.z,
      yaw: this.yawDeg,
    };
  }

  restore(data: VehicleSaveData): void {
    this.pos.set(data.x, data.y, data.z);
    this.yawDeg = data.yaw;
    this.vel.set(0, 0, 0);
    this.seated = false;
    this.visualPose = 'standing';
    this.entity.setPosition(this.pos);
    this.entity.setEulerAngles(0, this.yawDeg, 0);
  }
}
