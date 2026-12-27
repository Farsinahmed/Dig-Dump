import {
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
import type { TerrainSurface, ProtectedFootprint } from '../world/terrainTypes';
import type { CollisionWorld, DynamicVehicleCollider } from '../world/collisionWorld';
import type {
  CameraTargetConfig,
  ControlInput,
  IVehicle,
  VehicleHudState,
  VehicleSaveData,
} from './types';

const GRAVITY = -21;
const RUN_SPEED = 7.6;
const AUTO_WALK_SPEED = 6.8;
const JUMP_SPEED = 7.2;
const PLAYER_RADIUS = 0.58;
const PLAYER_HEIGHT = 1.75;
const MIN_CLIMB_NORMAL_Y = 0.56;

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
  private readonly leftLegPivot: Entity;
  private readonly rightLegPivot: Entity;
  private readonly leftArmPivot: Entity;
  private readonly rightArmPivot: Entity;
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
  ) {
    this.entity = new Entity('WorkerPlayer');
    this.hipPivot = new Entity('WorkerHip');
    this.torsoPivot = new Entity('WorkerTorso');
    this.leftLegPivot = new Entity('WorkerLegL');
    this.rightLegPivot = new Entity('WorkerLegR');
    this.leftArmPivot = new Entity('WorkerArmL');
    this.rightArmPivot = new Entity('WorkerArmR');

    this.hipPivot.setLocalPosition(0, 0.58, 0);
    this.leftLegPivot.setLocalPosition(-0.15, 0, 0);
    this.rightLegPivot.setLocalPosition(0.15, 0, 0);
    this.leftArmPivot.setLocalPosition(-0.37, 0.52, 0);
    this.rightArmPivot.setLocalPosition(0.37, 0.52, 0);

    this.entity.addChild(this.hipPivot);
    this.hipPivot.addChild(this.torsoPivot);
    this.hipPivot.addChild(this.leftLegPivot);
    this.hipPivot.addChild(this.rightLegPivot);
    this.torsoPivot.addChild(this.leftArmPivot);
    this.torsoPivot.addChild(this.rightArmPivot);

    this.workerMat = materials.getToonMaterial({
      color: '#FFFFFF',
      vertexColors: true,
      diffuseMap: textures?.vehicleAtlas,
      keyTag: textures ? 'worker-atlas' : 'notex',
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
    this.appearance = sanitizeCharacterAppearance(next);
    const resolved = resolveCharacterColors(this.appearance);

    for (const m of this.dynamicMeshes) {
      m.destroy();
    }
    this.dynamicMeshes = [];

    const helmetParts: GeometryPart[] = [];
    if (resolved.helmetStyle === 'bike') {
      helmetParts.push(
        {
          geometry: new SphereGeometry({ radius: 0.27, latitudeBands: 8, longitudeBands: 10 }),
          transform: trsMatrix(0, 0.86, -0.01, 0, 0, 0, 1.06, 0.94, 1.15),
          colorHex: resolved.helmetHex,
          atlasTile: [0, 0, 2, 2],
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.22, 0.04, 0.16), radius: 0.02 }),
          transform: trsMatrix(0, 0.96, 0.22, -16, 0, 0),
          colorHex: resolved.helmetHex,
          atlasTile: [0, 0, 2, 2],
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.18, 0.07, 0.08), radius: 0.03 }),
          transform: trsMatrix(0, 0.74, 0.22),
          colorHex: resolved.helmetHex,
          atlasTile: [0, 0, 2, 2],
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.17, 0.06, 0.05), radius: 0.02 }),
          transform: trsMatrix(0, 0.84, 0.22),
          colorHex: '#1E252D',
        },
      );
    } else {
      helmetParts.push(
        {
          geometry: new SphereGeometry({ radius: 0.25, latitudeBands: 7, longitudeBands: 10 }),
          transform: trsMatrix(0, 0.9, 0, 0, 0, 0, 1.05, 0.72, 1.15),
          colorHex: resolved.helmetHex,
          atlasTile: [0, 0, 2, 2],
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.2, 0.035, 0.13), radius: 0.02 }),
          transform: trsMatrix(0, 0.87, 0.2),
          colorHex: resolved.helmetHex,
          atlasTile: [0, 0, 2, 2],
        },
      );
      if (resolved.helmetStyle === 'earmuffs') {
        helmetParts.push(
          {
            geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.06, 0.09, 0.08), radius: 0.03 }),
            transform: trsMatrix(-0.26, 0.8, 0),
            colorHex: '#222428',
          },
          {
            geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.06, 0.09, 0.08), radius: 0.03 }),
            transform: trsMatrix(0.26, 0.8, 0),
            colorHex: '#222428',
          },
          {
            geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.27, 0.03, 0.04), radius: 0.015 }),
            transform: trsMatrix(0, 1.06, 0),
            colorHex: PALETTE.truckRed,
          },
        );
      }
    }

    const torsoParts: GeometryPart[] = [
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.27, 0.31, 0.2), radius: 0.08 }),
        transform: trsMatrix(0, 0.31, 0),
        colorHex: resolved.outfit.shirtHex,
        atlasTile: [0, 0, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.29, 0.19, 0.22), radius: 0.06 }),
        transform: trsMatrix(0, 0.33, 0),
        colorHex: resolved.outfit.vestHex,
        atlasTile: [1, 1, 2, 2],
      },
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.295, 0.032, 0.225), radius: 0.01 }),
        transform: trsMatrix(0, 0.23, 0),
        colorHex: resolved.outfit.accentHex,
      },
      {
        geometry: new SphereGeometry({ radius: 0.22, latitudeBands: 8, longitudeBands: 10 }),
        transform: trsMatrix(0, 0.82, 0),
        colorHex: '#FAD3B2',
        atlasTile: [0, 0, 2, 2],
      },
      ...helmetParts,
    ];

    const torsoMesh = mergeGeometries(this.meshDevice, torsoParts, true);
    const legMesh = mergeGeometries(
      this.meshDevice,
      [
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.1, 0.23, 0.1), radius: 0.04 }),
          transform: trsMatrix(0, -0.23, 0),
          colorHex: resolved.pantHex,
          atlasTile: [0, 0, 2, 2],
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.11, 0.08, 0.15), radius: 0.04 }),
          transform: trsMatrix(0, -0.49, 0.04),
          colorHex: resolved.boot.upperHex,
          atlasTile: [1, 0, 2, 2],
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.114, 0.025, 0.155), radius: 0.01 }),
          transform: trsMatrix(0, -0.56, 0.04),
          colorHex: resolved.boot.soleHex,
        },
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.106, 0.055, 0.05), radius: 0.02 }),
          transform: trsMatrix(0, -0.505, 0.15),
          colorHex: resolved.boot.toeHex,
        },
      ],
      true,
    );
    const armMesh = mergeGeometries(
      this.meshDevice,
      [
        {
          geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.08, 0.21, 0.08), radius: 0.04 }),
          transform: trsMatrix(0, -0.2, 0),
          colorHex: resolved.outfit.sleevesHex,
        },
        {
          geometry: new SphereGeometry({ radius: 0.085, latitudeBands: 6, longitudeBands: 8 }),
          transform: trsMatrix(0, -0.43, 0),
          colorHex: '#FAD3B2',
        },
      ],
      true,
    );

    this.dynamicMeshes.push(torsoMesh, legMesh, armMesh);

    const setRenderMesh = (pivot: Entity, mesh: Mesh, shadows: boolean) => {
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
    setRenderMesh(this.leftLegPivot, legMesh, false);
    setRenderMesh(this.rightLegPivot, legMesh, false);
    setRenderMesh(this.leftArmPivot, armMesh, false);
    setRenderMesh(this.rightArmPivot, armMesh, false);
  }

  updateMenuHeroWave(timeSec: number): void {
    const breath = Math.sin(timeSec * 2.1) * 0.018;
    const waveCycle = (Math.sin(timeSec * 2.4) + 1) * 0.5;
    const armLift = -142 + Math.sin(timeSec * 5.8) * (16 * waveCycle + 6);
    this.entity.setPosition(this.pos);
    this.entity.setEulerAngles(0, this.yawDeg, 0);
    this.hipPivot.setLocalPosition(0, 0.58 + breath, 0);
    this.torsoPivot.setLocalEulerAngles(Math.sin(timeSec * 1.4) * 2.5, Math.sin(timeSec * 0.9) * 5, 0);
    this.leftLegPivot.setLocalEulerAngles(-2, 0, -2);
    this.rightLegPivot.setLocalEulerAngles(2, 0, 2);
    this.leftArmPivot.setLocalEulerAngles(-6, 0, -8);
    this.rightArmPivot.setLocalEulerAngles(armLift, 0, 22);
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
    this.walkPhase += Math.max(2.2, horizSpeed) * dt * 2.1;
    return Math.hypot(targetX - this.pos.x, targetZ - this.pos.z) <= 0.48;
  }

  fixedUpdate(
    dt: number,
    input: ControlInput,
    terrain: TerrainSurface,
    collision: CollisionWorld,
    otherVehicles: readonly DynamicVehicleCollider[],
  ): void {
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
    if (wishLen > 0.05) {
      const dirX = wishX / wishLen;
      const dirZ = wishZ / wishLen;
      const mag = Math.min(1, wishLen);
      targetVx = dirX * RUN_SPEED * speedScale * mag;
      targetVz = dirZ * RUN_SPEED * speedScale * mag;

      const targetYaw = (Math.atan2(dirX, dirZ) * 180) / Math.PI;
      this.yawDeg = lerpAngleDeg(this.yawDeg, targetYaw, 1 - Math.exp(-14 * dt));
    }

    if (water && waterDepth > 0.2 && water.flowSpeed > 0.02) {
      const currentFactor = this.isSwimming ? 1.0 : clamp((waterDepth - 0.15) * 0.75, 0, 0.7);
      targetVx += water.flowX * water.flowSpeed * currentFactor;
      targetVz += water.flowZ * water.flowSpeed * currentFactor;
    }

    const accel = this.isSwimming ? 5.5 : this.grounded ? 16 : 6;
    const blend = 1 - Math.exp(-accel * dt);
    this.vel.x += (targetVx - this.vel.x) * blend;
    this.vel.z += (targetVz - this.vel.z) * blend;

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
    if (this.grounded && this.normalScratch.y < MIN_CLIMB_NORMAL_Y && nextGroundY > this.pos.y + 0.15) {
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
    const groundY = collision.queryGroundSurface(
      terrain,
      this.pos.x,
      this.pos.z,
      this.pos.y,
      0.52,
    ).height;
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

    const horizSpeed = Math.hypot(this.vel.x, this.vel.z);
    this.speedKmh = horizSpeed * 3.6;
    if ((this.grounded || this.isSwimming) && horizSpeed > 0.3) {
      this.walkPhase += horizSpeed * dt * (this.isSwimming ? 2.6 : 2.1);
      const bucket = Math.floor(this.walkPhase / Math.PI);
      if (bucket !== this.lastStepBucket) {
        this.lastStepBucket = bucket;
        this.stepTriggered = true;
      }
    } else {
      this.walkPhase = 0;
      this.lastStepBucket = 0;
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

      const swing = this.grounded ? Math.sin(this.walkPhase) : 0.35;
      const moveScale = this.grounded ? Math.min(1, this.speedKmh / 14) : 1;
      const bobY = this.grounded ? Math.abs(Math.sin(this.walkPhase)) * 0.06 * moveScale : 0;

      this.hipPivot.setLocalPosition(0, 0.58 + bobY, 0);
      this.torsoPivot.setLocalEulerAngles(moveScale * 6, 0, Math.sin(this.walkPhase) * 3 * moveScale);
      this.leftLegPivot.setLocalEulerAngles(-swing * 38 * moveScale, 0, 0);
      this.rightLegPivot.setLocalEulerAngles(swing * 38 * moveScale, 0, 0);
      this.leftArmPivot.setLocalEulerAngles(swing * 34 * moveScale - (this.grounded ? 0 : 35), 0, -6);
      this.rightArmPivot.setLocalEulerAngles(-swing * 34 * moveScale - (this.grounded ? 0 : 35), 0, 6);
      return;
    }

    if (this.visualPose === 'swimming') {
      const stroke = Math.sin(this.walkPhase * 1.15);
      const kick = Math.sin(this.walkPhase * 2.3);
      this.entity.setPosition(this.pos.x, this.pos.y + 0.15, this.pos.z);
      this.entity.setEulerAngles(68, this.yawDeg, stroke * 10);
      this.hipPivot.setLocalPosition(0, 0.56, 0);
      this.torsoPivot.setLocalEulerAngles(8, stroke * 14, 0);
      this.leftLegPivot.setLocalEulerAngles(kick * 28, 0, -6);
      this.rightLegPivot.setLocalEulerAngles(-kick * 28, 0, 6);
      this.leftArmPivot.setLocalEulerAngles(-125 + stroke * 48, 0, -24);
      this.rightArmPivot.setLocalEulerAngles(-125 - stroke * 48, 0, 24);
      return;
    }

    if (this.visualPose === 'ragdoll') {
      this.entity.setPosition(this.pos.x, this.pos.y + 0.25, this.pos.z);
      this.entity.setEulerAngles(this.fallRollDeg, this.yawDeg, this.fallRollDeg * 0.45);
      this.hipPivot.setLocalPosition(0, 0.36, 0);
      this.torsoPivot.setLocalEulerAngles(25, 0, 0);
      this.leftLegPivot.setLocalEulerAngles(-32, 0, -24);
      this.rightLegPivot.setLocalEulerAngles(28, 0, 26);
      this.leftArmPivot.setLocalEulerAngles(-115, 0, -45);
      this.rightArmPivot.setLocalEulerAngles(40, 0, 48);
      return;
    }

    if (this.visualPose === 'getup') {
      const t = clamp(this.fallTimer / 0.55, 0, 1);
      const ease = t * t * (3 - 2 * t);
      this.entity.setPosition(this.pos);
      this.entity.setEulerAngles(lerp(82, 0, ease), this.yawDeg, lerp(24, 0, ease));
      this.hipPivot.setLocalPosition(0, lerp(0.28, 0.58, ease), 0);
      this.torsoPivot.setLocalEulerAngles(lerp(42, 0, ease), 0, 0);
      this.leftLegPivot.setLocalEulerAngles(lerp(-58, 0, ease), 0, lerp(-14, 0, ease));
      this.rightLegPivot.setLocalEulerAngles(lerp(-24, 0, ease), 0, lerp(14, 0, ease));
      this.leftArmPivot.setLocalEulerAngles(lerp(-85, 0, ease), 0, lerp(-18, 0, ease));
      this.rightArmPivot.setLocalEulerAngles(lerp(-85, 0, ease), 0, lerp(18, 0, ease));
      return;
    }

    if (this.visualPose === 'climbing') {
      const k = Math.sin(this.climbPhase * Math.PI);
      this.hipPivot.setLocalPosition(0, 0.52 - 0.1 * this.climbPhase, 0);
      this.torsoPivot.setLocalEulerAngles(14 * k, 0, 0);
      this.leftLegPivot.setLocalEulerAngles(-52 * k - 35 * this.climbPhase, 0, 0);
      this.rightLegPivot.setLocalEulerAngles(-24 - 45 * this.climbPhase, 0, 0);
      this.leftArmPivot.setLocalEulerAngles(-75 * k - 25 * this.climbPhase, 0, -8);
      this.rightArmPivot.setLocalEulerAngles(-48 * k - 35 * this.climbPhase, 0, 8);
      return;
    }

    if (this.visualPose === 'cab') {
      // Compact seated cab driving pose inside excavator or truck cab
      this.hipPivot.setLocalPosition(0, 0.24, 0);
      this.torsoPivot.setLocalEulerAngles(4, 0, 0);
      this.leftLegPivot.setLocalEulerAngles(-78, 0, -4);
      this.rightLegPivot.setLocalEulerAngles(-78, 0, 4);
      this.leftArmPivot.setLocalEulerAngles(-62, 0, -10);
      this.rightArmPivot.setLocalEulerAngles(-62, 0, 10);
      return;
    }

    // Bike straddle pose: knees out, torso tucked forward, arms gripping bars
    const tuck = lerp(16, 24, 0.5);
    this.hipPivot.setLocalPosition(0, 0.28, 0);
    this.torsoPivot.setLocalEulerAngles(tuck, 0, 0);
    this.leftLegPivot.setLocalEulerAngles(-42, 0, -22);
    this.rightLegPivot.setLocalEulerAngles(-42, 0, 22);
    this.leftArmPivot.setLocalEulerAngles(-72, 0, -14);
    this.rightArmPivot.setLocalEulerAngles(-72, 0, 14);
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
      hint: `WASD/Joystick ${this.isSwimming ? 'swim' : 'run'} • Space ${this.isSwimming ? 'surface' : 'jump'} • F / 1-5 board vehicle${waterTag} • R bank/unstuck`,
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
