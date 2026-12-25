import {
  CapsuleGeometry,
  Entity,
  GraphicsDevice,
  MeshInstance,
  RoundedBoxGeometry,
  SphereGeometry,
  Vec3,
} from 'playcanvas';
import { PALETTE } from '../core/palette';
import { ToonMaterialFactory } from '../core/toonMaterial';
import { mergeGeometries, trsMatrix, type GeometryPart } from '../core/geometryBuilder';
import type { TerrainField, ProtectedFootprint } from '../world/terrain';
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
const JUMP_SPEED = 7.2;
const PLAYER_RADIUS = 0.65;
const MIN_CLIMB_NORMAL_Y = 0.56;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function lerpAngleDeg(current: number, target: number, t: number): number {
  let diff = ((target - current + 540) % 360) - 180;
  return current + diff * t;
}

/**
 * On-foot desert construction worker using custom terrain heightfield sampling,
 * slope climb checks, jump physics, and circle/OBB obstacle collision.
 */
export class WorkerPlayer implements IVehicle {
  readonly id = 'player' as const;
  readonly label = 'On Foot';

  readonly entity: Entity;
  private readonly bodyVisual: Entity;
  private readonly pos = new Vec3(-10, 0, -14);
  private readonly vel = new Vec3(0, 0, 0);
  private yawDeg = 0;
  private grounded = true;
  private coyoteTimer = 0;
  private walkPhase = 0;
  private speedKmh = 0;
  private readonly normalScratch = new Vec3(0, 1, 0);
  private readonly camTarget = new Vec3();

  constructor(device: GraphicsDevice, materials: ToonMaterialFactory, terrain: TerrainField) {
    this.entity = new Entity('WorkerPlayer');
    this.bodyVisual = new Entity('WorkerVisual');
    this.entity.addChild(this.bodyVisual);

    // Toy-like capsule worker (safety orange vest, cream helmet, dark boots)
    const parts: GeometryPart[] = [
      // Boots / base
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.24, 0.14, 0.28), radius: 0.06 }),
        transform: trsMatrix(0, 0.14, 0),
        colorHex: PALETTE.tyreRubber,
      },
      // Capsule torso
      {
        geometry: new CapsuleGeometry({ radius: 0.34, height: 1.12, sides: 10 }),
        transform: trsMatrix(0, 0.78, 0),
        colorHex: PALETTE.excavatorTeal,
      },
      // High-vis belt/vest band
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.36, 0.24, 0.26), radius: 0.08 }),
        transform: trsMatrix(0, 0.92, 0),
        colorHex: PALETTE.sand,
      },
      // Head
      {
        geometry: new SphereGeometry({ radius: 0.24, latitudeBands: 8, longitudeBands: 10 }),
        transform: trsMatrix(0, 1.48, 0),
        colorHex: '#FAD3B2',
      },
      // Hard hat
      {
        geometry: new SphereGeometry({ radius: 0.27, latitudeBands: 7, longitudeBands: 10 }),
        transform: trsMatrix(0, 1.56, 0, 0, 0, 0, 1.05, 0.72, 1.15),
        colorHex: PALETTE.creamWhite,
      },
      // Visor / brim facing +Z
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.22, 0.04, 0.14), radius: 0.02 }),
        transform: trsMatrix(0, 1.53, 0.22),
        colorHex: PALETTE.truckRed,
      },
    ];

    const mesh = mergeGeometries(device, parts, true);
    const mat = materials.getToonMaterial({ color: '#FFFFFF', vertexColors: true });
    this.bodyVisual.addComponent('render', {
      meshInstances: [new MeshInstance(mesh, mat)],
      castShadows: true,
      receiveShadows: true,
    });

    this.pos.y = terrain.sampleHeight(this.pos.x, this.pos.z);
    this.entity.setPosition(this.pos);
  }

  getCollider(): ProtectedFootprint {
    return {
      kind: 'circle',
      x: this.pos.x,
      z: this.pos.z,
      radius: 0.95,
    };
  }

  getDynamicCollider(): DynamicVehicleCollider {
    return {
      id: this.id,
      footprint: {
        kind: 'circle',
        x: this.pos.x,
        z: this.pos.z,
        radius: PLAYER_RADIUS,
      },
    };
  }

  enter(): void {
    this.entity.enabled = true;
  }

  exit(): void {
    // Worker stays positioned outside when driving vehicles in Phases 4-5b
    this.vel.set(0, 0, 0);
    this.speedKmh = 0;
  }

  placeBeside(x: number, z: number, terrain: TerrainField): void {
    this.pos.set(clamp(x, -55, 55), terrain.sampleHeight(x, z), clamp(z, -55, 55));
    this.vel.set(0, 0, 0);
    this.grounded = true;
    this.entity.setPosition(this.pos);
  }

  resetUpright(terrain: TerrainField): void {
    this.pos.x = clamp(this.pos.x, -54, 54);
    this.pos.z = clamp(this.pos.z, -54, 54);
    this.pos.y = terrain.sampleHeight(this.pos.x, this.pos.z) + 0.15;
    this.vel.set(0, 0, 0);
    this.grounded = true;
    this.entity.setPosition(this.pos);
  }

  fixedUpdate(
    dt: number,
    input: ControlInput,
    terrain: TerrainField,
    collision: CollisionWorld,
    otherVehicles: readonly DynamicVehicleCollider[],
  ): void {
    // Camera-relative movement direction
    // Camera looks from (+sin(yaw), +cos(yaw)) toward origin, so forward is (-sin(yaw), -cos(yaw))
    const camYaw = input.cameraYawRad;
    const fwdX = -Math.sin(camYaw);
    const fwdZ = -Math.cos(camYaw);
    const rightX = Math.cos(camYaw);
    const rightZ = -Math.sin(camYaw);

    const wishX = fwdX * input.moveZ + rightX * input.moveX;
    const wishZ = fwdZ * input.moveZ + rightZ * input.moveX;
    const wishLen = Math.hypot(wishX, wishZ);

    let targetVx = 0;
    let targetVz = 0;
    if (wishLen > 0.05) {
      const dirX = wishX / wishLen;
      const dirZ = wishZ / wishLen;
      const mag = Math.min(1, wishLen);
      targetVx = dirX * RUN_SPEED * mag;
      targetVz = dirZ * RUN_SPEED * mag;

      const targetYaw = (Math.atan2(dirX, dirZ) * 180) / Math.PI;
      this.yawDeg = lerpAngleDeg(this.yawDeg, targetYaw, 1 - Math.exp(-14 * dt));
    }

    const accel = this.grounded ? 16 : 6;
    const blend = 1 - Math.exp(-accel * dt);
    this.vel.x += (targetVx - this.vel.x) * blend;
    this.vel.z += (targetVz - this.vel.z) * blend;

    // Steep cliff climb prevention
    const nextX = this.pos.x + this.vel.x * dt;
    const nextZ = this.pos.z + this.vel.z * dt;
    terrain.sampleNormal(nextX, nextZ, this.normalScratch);
    const nextGroundY = terrain.sampleHeight(nextX, nextZ);
    if (this.grounded && this.normalScratch.y < MIN_CLIMB_NORMAL_Y && nextGroundY > this.pos.y + 0.15) {
      // Slide laterally along cliff face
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

    // Jump & coyote time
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

    // Integrate + resolve circle/OBB collisions & knock-over props
    const candX = this.pos.x + this.vel.x * dt;
    const candZ = this.pos.z + this.vel.z * dt;
    const res = collision.resolveCircleMotion(
      candX,
      candZ,
      PLAYER_RADIUS,
      this.vel.x,
      this.vel.z,
      otherVehicles,
      this.id,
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
    const groundY = terrain.sampleHeight(this.pos.x, this.pos.z);
    if (this.pos.y <= groundY) {
      this.pos.y = groundY;
      this.vel.y = 0;
      this.grounded = true;
    } else if (this.grounded && this.pos.y - groundY < 0.22 && this.vel.y <= 0) {
      // Stick gently down slopes
      this.pos.y = groundY;
      this.vel.y = 0;
    } else {
      this.grounded = false;
    }

    const horizSpeed = Math.hypot(this.vel.x, this.vel.z);
    this.speedKmh = horizSpeed * 3.6;
    if (this.grounded && horizSpeed > 0.3) {
      this.walkPhase += horizSpeed * dt * 2.1;
    } else {
      this.walkPhase = 0;
    }
  }

  updateVisuals(): void {
    this.entity.setPosition(this.pos);
    this.entity.setEulerAngles(0, this.yawDeg, 0);

    const bobY = this.grounded ? Math.abs(Math.sin(this.walkPhase)) * 0.08 : 0;
    const tiltZ = this.grounded ? Math.sin(this.walkPhase) * 4.5 : 0;
    this.bodyVisual.setLocalPosition(0, bobY, 0);
    this.bodyVisual.setLocalEulerAngles(0, 0, tiltZ);
  }

  getTransform(): { position: Vec3; yaw: number; speedKmh: number } {
    return { position: this.pos, yaw: this.yawDeg, speedKmh: this.speedKmh };
  }

  getCameraConfig(): CameraTargetConfig {
    this.camTarget.set(this.pos.x, this.pos.y + 1.1, this.pos.z);
    return {
      target: this.camTarget,
      distance: 8.5,
      height: 1.0,
      pitchDeg: 17,
      fovBoost: 5,
      speedPullback: 1.2,
    };
  }

  getHudState(): VehicleHudState {
    return {
      id: this.id,
      label: this.label,
      speedKmh: this.speedKmh,
      loadPercent: null,
      loadLabel: null,
      hint: 'WASD/Joystick to run • Space jump • E/Tap dig/dump • F board nearby • R unstuck',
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
    this.entity.setPosition(this.pos);
  }
}
