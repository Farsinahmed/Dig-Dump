import {
  CylinderGeometry,
  Entity,
  GraphicsDevice,
  Mesh,
  MeshInstance,
  RoundedBoxGeometry,
  Vec3,
} from 'playcanvas';
import { PALETTE } from '../core/palette';
import { ToonMaterialFactory } from '../core/toonMaterial';
import { mergeGeometries, trsMatrix, type GeometryPart } from '../core/geometryBuilder';
import type { ParticlePool } from '../core/particlePool';
import type { TerrainField, ProtectedFootprint } from '../world/terrain';
import type { CollisionWorld, DynamicVehicleCollider } from '../world/collisionWorld';
import type {
  CameraTargetConfig,
  ControlInput,
  IVehicle,
  VehicleHudState,
  VehicleSaveData,
} from './types';

export const EXCAVATOR_BUCKET_CAPACITY_M3 = 2.5;
export const EXCAVATOR_MIN_REACH = 2.5;
export const EXCAVATOR_MAX_REACH = 8.8;

const BOOM_LEN = 3.6;
const STICK_LEN = 3.2;
const TRACK_DRIVE_SPEED = 6.2;
const TRACK_TURN_SPEED = 88;
const DIG_RATE_M3_PER_SEC = 1.9;
const DUMP_RATE_M3_PER_SEC = 2.4;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function lerpAngleDeg(current: number, target: number, t: number): number {
  const diff = ((target - current + 540) % 360) - 180;
  return current + diff * t;
}

export interface ExcavatorTransferHost {
  tryLoadNearbyTruck(
    bucketTipX: number,
    bucketTipY: number,
    bucketTipZ: number,
    amountM3: number,
  ): number;
  isTruckBedInRange(x: number, z: number): boolean;
  onDirtMoved(deltaM3: number): void;
}

/**
 * Toy-like turquoise Excavator (#19C8C8 + #F4F1EA trim + #222222 tracks)
 * with 4-point track height sampling, grippy slow steep climbing, rotating cab,
 * analytical 2-bone boom/stick/bucket IK, and ground <-> bucket <-> truck transfer.
 */
export class Excavator implements IVehicle {
  readonly id = 'excavator' as const;
  readonly label = 'Excavator';

  readonly entity: Entity;
  private readonly chassisPivot: Entity;
  private readonly cabPivot: Entity;
  private readonly boomPivot: Entity;
  private readonly stickPivot: Entity;
  private readonly bucketPivot: Entity;
  private readonly bucketDirtEntity: Entity;

  private readonly pos = new Vec3(-15, 0, -2);
  private yawDeg = 20;
  private pitchDeg = 0;
  private rollDeg = 0;
  private cabLocalYawDeg = 0;
  private boomPitchDeg = 32;
  private stickPitchDeg = -64;
  private bucketCurlDeg = -35;
  private speedKmh = 0;

  private bucketM3 = 0;
  private isActive = false;
  private hasCursorTarget = false;
  private cursorInReach = false;
  private readonly targetWorld = new Vec3(-15, 0, 3);
  private readonly bucketTipWorld = new Vec3();
  private dustTimer = 0;
  private particleTimer = 0;

  private readonly camTarget = new Vec3();
  private readonly particles: ParticlePool;
  private transferHost: ExcavatorTransferHost | null = null;

  constructor(
    device: GraphicsDevice,
    materials: ToonMaterialFactory,
    terrain: TerrainField,
    particles: ParticlePool,
  ) {
    this.particles = particles;
    this.entity = new Entity('ExcavatorRoot');
    this.chassisPivot = new Entity('ExcavatorChassis');
    this.entity.addChild(this.chassisPivot);

    const vertexMat = materials.getToonMaterial({ color: '#FFFFFF', vertexColors: true });

    // 1. Undercarriage & chunky dual tracks
    const trackParts: GeometryPart[] = [
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.45, 0.42, 1.85), radius: 0.18 }),
        transform: trsMatrix(-1.15, 0.42, 0),
        colorHex: PALETTE.tyreRubber,
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.45, 0.42, 1.85), radius: 0.18 }),
        transform: trsMatrix(1.15, 0.42, 0),
        colorHex: PALETTE.tyreRubber,
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.95, 0.24, 1.25), radius: 0.08 }),
        transform: trsMatrix(0, 0.54, 0),
        colorHex: PALETTE.tyreRubber,
      },
      // Track side rollers
      {
        geometry: new CylinderGeometry({ radius: 0.24, height: 0.94, capSegments: 10 }),
        transform: trsMatrix(-1.15, 0.42, 1.3, 0, 0, 90),
        colorHex: PALETTE.creamWhite,
      },
      {
        geometry: new CylinderGeometry({ radius: 0.24, height: 0.94, capSegments: 10 }),
        transform: trsMatrix(-1.15, 0.42, -1.3, 0, 0, 90),
        colorHex: PALETTE.creamWhite,
      },
      {
        geometry: new CylinderGeometry({ radius: 0.24, height: 0.94, capSegments: 10 }),
        transform: trsMatrix(1.15, 0.42, 1.3, 0, 0, 90),
        colorHex: PALETTE.creamWhite,
      },
      {
        geometry: new CylinderGeometry({ radius: 0.24, height: 0.94, capSegments: 10 }),
        transform: trsMatrix(1.15, 0.42, -1.3, 0, 0, 90),
        colorHex: PALETTE.creamWhite,
      },
    ];
    const tracksEntity = new Entity('ExcavatorTracks');
    tracksEntity.addComponent('render', {
      meshInstances: [new MeshInstance(mergeGeometries(device, trackParts, true), vertexMat)],
      castShadows: true,
      receiveShadows: true,
    });
    this.chassisPivot.addChild(tracksEntity);

    // 2. Rotating Cab (#19C8C8 + #F4F1EA trim + exhaust + cab roof)
    this.cabPivot = new Entity('ExcavatorCabPivot');
    this.cabPivot.setLocalPosition(0, 0.85, 0);
    this.chassisPivot.addChild(this.cabPivot);

    const cabParts: GeometryPart[] = [
      // Lower deck
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(1.25, 0.36, 1.45), radius: 0.14 }),
        transform: trsMatrix(0, 0.36, -0.15),
        colorHex: PALETTE.excavatorTeal,
      },
      // White rear counterweight trim
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(1.22, 0.38, 0.48), radius: 0.12 }),
        transform: trsMatrix(0, 0.65, -1.18),
        colorHex: PALETTE.creamWhite,
      },
      // Cabin house (left side)
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.58, 0.66, 0.72), radius: 0.14 }),
        transform: trsMatrix(-0.48, 1.15, 0.05),
        colorHex: PALETTE.excavatorTeal,
      },
      // Cabin window visor
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.46, 0.34, 0.56), radius: 0.06 }),
        transform: trsMatrix(-0.48, 1.24, 0.28),
        colorHex: '#2C3E50',
      },
      // Roof cap + beacon
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.62, 0.09, 0.76), radius: 0.05 }),
        transform: trsMatrix(-0.48, 1.84, 0.05),
        colorHex: PALETTE.creamWhite,
      },
      {
        geometry: new CylinderGeometry({ radius: 0.11, height: 0.2, capSegments: 10 }),
        transform: trsMatrix(-0.48, 1.98, -0.2),
        colorHex: PALETTE.sand,
      },
      // Exhaust stack
      {
        geometry: new CylinderGeometry({ radius: 0.09, height: 0.85, capSegments: 8 }),
        transform: trsMatrix(0.75, 1.05, -0.95),
        colorHex: PALETTE.tyreRubber,
      },
      // Boom mount bracket (front right)
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.32, 0.34, 0.42), radius: 0.08 }),
        transform: trsMatrix(0.45, 0.76, 0.78),
        colorHex: PALETTE.creamWhite,
      },
    ];
    const cabMeshEntity = new Entity('ExcavatorCabBody');
    cabMeshEntity.addComponent('render', {
      meshInstances: [new MeshInstance(mergeGeometries(device, cabParts, true), vertexMat)],
      castShadows: true,
      receiveShadows: true,
    });
    this.cabPivot.addChild(cabMeshEntity);

    // 3. Boom Pivot (local Y-up, arm extends along +Z in zero pose)
    this.boomPivot = new Entity('ExcavatorBoomPivot');
    this.boomPivot.setLocalPosition(0.45, 0.86, 0.88);
    this.cabPivot.addChild(this.boomPivot);

    const boomParts: GeometryPart[] = [
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.22, 0.24, BOOM_LEN * 0.52), radius: 0.08 }),
        transform: trsMatrix(0, 0, BOOM_LEN * 0.5),
        colorHex: PALETTE.excavatorTeal,
      },
      {
        geometry: new CylinderGeometry({ radius: 0.16, height: 0.54, capSegments: 10 }),
        transform: trsMatrix(0, 0, 0, 0, 0, 90),
        colorHex: PALETTE.creamWhite,
      },
    ];
    const boomMeshEntity = new Entity('ExcavatorBoom');
    boomMeshEntity.addComponent('render', {
      meshInstances: [new MeshInstance(mergeGeometries(device, boomParts, true), vertexMat)],
      castShadows: true,
      receiveShadows: true,
    });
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
      },
      {
        geometry: new CylinderGeometry({ radius: 0.14, height: 0.48, capSegments: 10 }),
        transform: trsMatrix(0, 0, 0, 0, 0, 90),
        colorHex: PALETTE.creamWhite,
      },
    ];
    const stickMeshEntity = new Entity('ExcavatorStick');
    stickMeshEntity.addComponent('render', {
      meshInstances: [new MeshInstance(mergeGeometries(device, stickParts, true), vertexMat)],
      castShadows: true,
      receiveShadows: true,
    });
    this.stickPivot.addChild(stickMeshEntity);

    // 5. Bucket Pivot at end of Stick
    this.bucketPivot = new Entity('ExcavatorBucketPivot');
    this.bucketPivot.setLocalPosition(0, 0, STICK_LEN);
    this.stickPivot.addChild(this.bucketPivot);

    const bucketParts: GeometryPart[] = [
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.46, 0.28, 0.42), radius: 0.08 }),
        transform: trsMatrix(0, -0.18, 0.34),
        colorHex: PALETTE.tyreRubber,
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.44, 0.06, 0.22), radius: 0.02 }),
        transform: trsMatrix(0, -0.4, 0.62, 18, 0, 0),
        colorHex: PALETTE.creamWhite,
      },
    ];
    const bucketMeshEntity = new Entity('ExcavatorBucket');
    bucketMeshEntity.addComponent('render', {
      meshInstances: [new MeshInstance(mergeGeometries(device, bucketParts, true), vertexMat)],
      castShadows: true,
      receiveShadows: true,
    });
    this.bucketPivot.addChild(bucketMeshEntity);

    // Visible dirt mound inside bucket
    this.bucketDirtEntity = new Entity('ExcavatorBucketDirt');
    const moundMesh = Mesh.fromGeometry(
      device,
      new RoundedBoxGeometry({ halfExtents: new Vec3(0.38, 0.22, 0.34), radius: 0.1 }),
    );
    const moundMat = materials.getToonMaterial({ color: PALETTE.shadedRock, flatShading: true });
    this.bucketDirtEntity.addComponent('render', {
      meshInstances: [new MeshInstance(moundMesh, moundMat)],
      castShadows: false,
      receiveShadows: true,
    });
    this.bucketDirtEntity.setLocalPosition(0, -0.05, 0.34);
    this.bucketDirtEntity.enabled = false;
    this.bucketPivot.addChild(this.bucketDirtEntity);

    this.pos.y = terrain.sampleHeight(this.pos.x, this.pos.z);
    this.updateTrackTilt(terrain, 1);
    this.solveArmIk(dtIdle());
    this.updateVisuals();
  }

  setTransferHost(host: ExcavatorTransferHost): void {
    this.transferHost = host;
  }

  getBucketM3(): number {
    return this.bucketM3;
  }

  setBucketM3(v: number): void {
    this.bucketM3 = clamp(v, 0, EXCAVATOR_BUCKET_CAPACITY_M3);
  }

  setTargetPoint(x: number, y: number, z: number, activeCursor: boolean): void {
    this.targetWorld.set(x, y, z);
    this.hasCursorTarget = activeCursor;
    const dist = Math.hypot(x - this.pos.x, z - this.pos.z);
    this.cursorInReach = activeCursor && dist >= EXCAVATOR_MIN_REACH && dist <= EXCAVATOR_MAX_REACH;
  }

  isTargetInReach(): boolean {
    return this.cursorInReach;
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

  getDynamicCollider(): DynamicVehicleCollider {
    return {
      id: this.id,
      footprint: this.getCollider(),
    };
  }

  enter(): void {
    this.isActive = true;
  }

  exit(): void {
    this.isActive = false;
    this.speedKmh = 0;
  }

  resetUpright(terrain: TerrainField): void {
    this.pos.x = clamp(this.pos.x, -53, 53);
    this.pos.z = clamp(this.pos.z, -53, 53);
    this.pos.y = terrain.sampleHeight(this.pos.x, this.pos.z);
    this.pitchDeg = 0;
    this.rollDeg = 0;
    this.speedKmh = 0;
    this.updateTrackTilt(terrain, 1);
  }

  fixedUpdate(
    dt: number,
    input: ControlInput,
    terrain: TerrainField,
    collision: CollisionWorld,
    otherVehicles: readonly DynamicVehicleCollider[],
  ): void {
    // 1. Tank / track steering & climbing
    const turn = input.moveX;
    const throttle = input.moveZ;

    if (Math.abs(turn) > 0.04) {
      this.yawDeg -= turn * TRACK_TURN_SPEED * dt;
    }

    const yawRad = (this.yawDeg * Math.PI) / 180;
    const fwdX = Math.sin(yawRad);
    const fwdZ = Math.cos(yawRad);

    // Grippy slow climbing: scale speed gently on steep inclines without slipping back
    const pitchSlopeFactor = clamp(1 - Math.abs(this.pitchDeg) / 70, 0.55, 1.0);
    const moveSpeed = throttle * TRACK_DRIVE_SPEED * pitchSlopeFactor;
    const vx = fwdX * moveSpeed;
    const vz = fwdZ * moveSpeed;

    if (Math.abs(moveSpeed) > 0.05) {
      const candX = this.pos.x + vx * dt;
      const candZ = this.pos.z + vz * dt;
      const res = collision.resolveObbMotion(
        candX,
        candZ,
        1.55,
        1.9,
        yawRad,
        vx,
        vz,
        otherVehicles,
        this.id,
      );
      this.pos.x = res.x;
      this.pos.z = res.z;
    }

    this.speedKmh = Math.abs(moveSpeed) * 3.6;

    // 2. 4-point track height sampling for pitch, roll & anti-flip clamping
    this.updateTrackTilt(terrain, 1 - Math.exp(-12 * dt));

    // 3. Cab rotation & 2-bone analytical IK toward cursor dot
    this.solveArmIk(dt);

    // 4. Speed-scaled dust trail behind tracks
    if (this.speedKmh > 2.5) {
      this.dustTimer += dt * (this.speedKmh / 10);
      if (this.dustTimer >= 0.16) {
        this.dustTimer = 0;
        const backX = this.pos.x - fwdX * 1.7 + (Math.random() - 0.5) * 1.6;
        const backZ = this.pos.z - fwdZ * 1.7 + (Math.random() - 0.5) * 1.6;
        const by = terrain.sampleHeight(backX, backZ) + 0.25;
        this.particles.emitDust(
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
   * Executes excavator dig/dump/truck-transfer using conserved terrain volume.
   */
  handleAction(
    dt: number,
    input: ControlInput,
    terrain: TerrainField,
    protectedFootprints: readonly ProtectedFootprint[],
  ): string | null {
    if (!this.isActive) return null;

    // Compute current bucket tip world XZ
    const cabWorldYaw = ((this.yawDeg + this.cabLocalYawDeg) * Math.PI) / 180;
    const targetDist = this.hasCursorTarget
      ? clamp(Math.hypot(this.targetWorld.x - this.pos.x, this.targetWorld.z - this.pos.z), EXCAVATOR_MIN_REACH, EXCAVATOR_MAX_REACH)
      : 5.5;
    const tipX = this.hasCursorTarget && this.cursorInReach
      ? this.targetWorld.x
      : this.pos.x + Math.sin(cabWorldYaw) * targetDist;
    const tipZ = this.hasCursorTarget && this.cursorInReach
      ? this.targetWorld.z
      : this.pos.z + Math.cos(cabWorldYaw) * targetDist;
    const tipY = terrain.sampleHeight(tipX, tipZ);
    this.bucketTipWorld.set(tipX, tipY, tipZ);

    const truckNearby = this.transferHost?.isTruckBedInRange(tipX, tipZ) ?? false;

    // 1. Clicking truck bed or pressing E near truck unloads bucket into truck
    if (
      this.bucketM3 > 0.01 &&
      truckNearby &&
      (input.actionJustPressed || input.actionHeld || input.tapTriggered)
    ) {
      const want = Math.min(this.bucketM3, DUMP_RATE_M3_PER_SEC * dt * (input.tapTriggered ? 8 : 1));
      const loaded = this.transferHost!.tryLoadNearbyTruck(tipX, tipY + 1.8, tipZ, want);
      if (loaded > 0) {
        this.bucketM3 = Math.max(0, this.bucketM3 - loaded);
        this.bucketCurlDeg = 20;
        this.emitActionParticles(tipX, tipY + 1.4, tipZ, dt, true);
        return this.bucketM3 <= 0.01 ? 'Loaded Dump Truck!' : null;
      }
    }

    // 2. Left click/hold or E on terrain when in green reach
    const canOperate = this.cursorInReach || (!input.hasPointer && (input.actionHeld || input.actionJustPressed));
    if (!canOperate) return null;

    const wantDumpGround =
      input.actionHeld &&
      !input.tapTriggered &&
      this.bucketM3 >= EXCAVATOR_BUCKET_CAPACITY_M3 * 0.96;

    if (wantDumpGround) {
      const amount = Math.min(this.bucketM3, DUMP_RATE_M3_PER_SEC * dt);
      const added = terrain.dumpBrush(tipX, tipZ, 2.3, amount, protectedFootprints);
      if (added > 0) {
        this.bucketM3 = Math.max(0, this.bucketM3 - added);
        this.transferHost?.onDirtMoved(added);
        this.bucketCurlDeg = 24;
        this.emitActionParticles(tipX, tipY + 0.5, tipZ, dt, true);
      }
      return null;
    }

    // Dig if bucket has free space
    const freeSpace = EXCAVATOR_BUCKET_CAPACITY_M3 - this.bucketM3;
    if (freeSpace > 0.01 && (input.actionHeld || input.tapTriggered)) {
      const want = Math.min(freeSpace, DIG_RATE_M3_PER_SEC * dt * (input.tapTriggered ? 3.5 : 1));
      const dug = terrain.digBrush(tipX, tipZ, 2.2, want, protectedFootprints);
      if (dug > 0) {
        this.bucketM3 += dug;
        this.transferHost?.onDirtMoved(dug);
        this.bucketCurlDeg = -68;
        this.emitActionParticles(tipX, tipY + 0.25, tipZ, dt, false);
        if (this.bucketM3 >= EXCAVATOR_BUCKET_CAPACITY_M3 * 0.99) {
          return 'Bucket full! Aim near Dump Truck or hold E to dump';
        }
      }
    }

    return null;
  }

  private emitActionParticles(x: number, y: number, z: number, dt: number, isDump: boolean): void {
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

  private updateTrackTilt(terrain: TerrainField, alpha: number): void {
    const yawRad = (this.yawDeg * Math.PI) / 180;
    const fwdX = Math.sin(yawRad);
    const fwdZ = Math.cos(yawRad);
    const rightX = Math.cos(yawRad);
    const rightZ = -Math.sin(yawRad);

    const hx = 1.15;
    const hz = 1.55;

    const hFL = terrain.sampleHeight(this.pos.x + fwdX * hz - rightX * hx, this.pos.z + fwdZ * hz - rightZ * hx);
    const hFR = terrain.sampleHeight(this.pos.x + fwdX * hz + rightX * hx, this.pos.z + fwdZ * hz + rightZ * hx);
    const hRL = terrain.sampleHeight(this.pos.x - fwdX * hz - rightX * hx, this.pos.z - fwdZ * hz - rightZ * hx);
    const hRR = terrain.sampleHeight(this.pos.x - fwdX * hz + rightX * hx, this.pos.z - fwdZ * hz + rightZ * hx);

    const avgY = (hFL + hFR + hRL + hRR) * 0.25;
    this.pos.y += (avgY - this.pos.y) * alpha;

    const frontY = (hFL + hFR) * 0.5;
    const rearY = (hRL + hRR) * 0.5;
    const leftY = (hFL + hRL) * 0.5;
    const rightY = (hFR + hRR) * 0.5;

    const targetPitch = clamp((Math.atan2(rearY - frontY, hz * 2) * 180) / Math.PI, -32, 32);
    const targetRoll = clamp((Math.atan2(rightY - leftY, hx * 2) * 180) / Math.PI, -28, 28);

    this.pitchDeg += (targetPitch - this.pitchDeg) * alpha;
    this.rollDeg += (targetRoll - this.rollDeg) * alpha;
  }

  private solveArmIk(dt: number): void {
    // Rotate cab toward target cursor when active & targeted, else align forward
    let desiredWorldYaw = this.yawDeg;
    let reachDist = 4.6;
    let targetLocalY = 0.4;

    if (this.hasCursorTarget && this.isActive) {
      const dx = this.targetWorld.x - this.pos.x;
      const dz = this.targetWorld.z - this.pos.z;
      const rawDist = Math.hypot(dx, dz);
      if (rawDist > 0.5) {
        desiredWorldYaw = (Math.atan2(dx, dz) * 180) / Math.PI;
      }
      reachDist = clamp(rawDist, EXCAVATOR_MIN_REACH, EXCAVATOR_MAX_REACH);
      targetLocalY = clamp(this.targetWorld.y - this.pos.y + 0.45, -2.5, 4.5);
    }

    const desiredLocalCabYaw = ((desiredWorldYaw - this.yawDeg + 540) % 360) - 180;
    this.cabLocalYawDeg = lerpAngleDeg(this.cabLocalYawDeg, desiredLocalCabYaw, 1 - Math.exp(-8 * dt));

    // Shoulder in cab local space: z = 0.88, y = 1.71 above ground
    const r = Math.max(0.8, reachDist - 0.88);
    const y = targetLocalY - 1.71;
    const dist = clamp(Math.hypot(r, y), 1.0, BOOM_LEN + STICK_LEN - 0.15);

    const cosElbow = clamp(
      (BOOM_LEN * BOOM_LEN + STICK_LEN * STICK_LEN - dist * dist) / (2 * BOOM_LEN * STICK_LEN),
      -0.98,
      0.98,
    );
    const elbowInternal = Math.acos(cosElbow);
    const cosShoulderOffset = clamp(
      (BOOM_LEN * BOOM_LEN + dist * dist - STICK_LEN * STICK_LEN) / (2 * BOOM_LEN * dist),
      -0.98,
      0.98,
    );

    const baseElev = Math.atan2(y, r);
    const shoulderElev = baseElev + Math.acos(cosShoulderOffset);
    // PlayCanvas +X rotation pitches +Z downward for positive angle, so negate elevation
    const targetBoomPitch = -(shoulderElev * 180) / Math.PI;
    const targetStickPitch = ((Math.PI - elbowInternal) * 180) / Math.PI;

    const k = 1 - Math.exp(-12 * dt);
    this.boomPitchDeg += (targetBoomPitch - this.boomPitchDeg) * k;
    this.stickPitchDeg += (targetStickPitch - this.stickPitchDeg) * k;
    this.bucketCurlDeg += (-35 - this.bucketCurlDeg) * (1 - Math.exp(-6 * dt));
  }

  updateVisuals(): void {
    this.entity.setPosition(this.pos);
    this.chassisPivot.setEulerAngles(this.pitchDeg, this.yawDeg, this.rollDeg);
    this.cabPivot.setLocalEulerAngles(0, this.cabLocalYawDeg, 0);
    this.boomPivot.setLocalEulerAngles(this.boomPitchDeg, 0, 0);
    this.stickPivot.setLocalEulerAngles(this.stickPitchDeg, 0, 0);
    this.bucketPivot.setLocalEulerAngles(this.bucketCurlDeg, 0, 0);

    const fill = this.bucketM3 / EXCAVATOR_BUCKET_CAPACITY_M3;
    this.bucketDirtEntity.enabled = fill > 0.02;
    if (fill > 0.02) {
      const s = 0.35 + fill * 0.65;
      this.bucketDirtEntity.setLocalScale(1, s, 1);
    }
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
    };
  }

  getHudState(): VehicleHudState {
    const pct = Math.round((this.bucketM3 / EXCAVATOR_BUCKET_CAPACITY_M3) * 100);
    return {
      id: this.id,
      label: this.label,
      speedKmh: this.speedKmh,
      loadPercent: pct,
      loadLabel: `Bucket ${pct}% (${this.bucketM3.toFixed(1)} m³)`,
      hint: 'WASD drive • Aim green ring & Click/E dig • E near Truck to load (or hold E full to dump) • F exit • R unstuck',
    };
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
      },
    };
  }

  restore(data: VehicleSaveData): void {
    this.pos.set(data.x, data.y, data.z);
    this.yawDeg = data.yaw;
    if (typeof data.extra?.cabYaw === 'number') this.cabLocalYawDeg = data.extra.cabYaw;
    if (typeof data.extra?.bucketM3 === 'number') this.setBucketM3(data.extra.bucketM3);
    this.updateVisuals();
  }
}

function dtIdle(): number {
  return 1 / 60;
}
