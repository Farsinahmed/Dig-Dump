import { describe, expect, it } from 'vitest';
import { Entity, Quat, Vec3 } from 'playcanvas';
import { TerrainField, DEFAULT_CELL_SIZE, type ProtectedFootprint } from '../src/world/terrain';
import { CollisionWorld, type DynamicVehicleCollider } from '../src/world/collisionWorld';
import { VehicleManager } from '../src/vehicles/vehicleManager';
import { BIKE_FALL_CONFIG } from '../src/vehicles/bikeConfigs';
import type {
  BoardingMountInfo,
  CameraTargetConfig,
  ControlInput,
  IVehicle,
  VehicleHudState,
  VehicleId,
  VehicleSaveData,
} from '../src/vehicles/types';

function makeInput(overrides: Partial<ControlInput> = {}): ControlInput {
  return {
    moveX: 0,
    moveZ: 0,
    jumpHeld: false,
    jumpJustPressed: false,
    actionHeld: false,
    actionJustPressed: false,
    enterExitJustPressed: false,
    resetJustPressed: false,
    resetCameraJustPressed: false,
    debugCollidersJustPressed: false,
    parkingBrakeJustPressed: false,
    hornJustPressed: false,
    bucketLiftHeld: 0,
    bucketLiftDelta: 0,
    bikeVariantJustPressed: false,
    cycleVehicleJustPressed: false,
    selectVehicleId: null,
    pointerX: 0,
    pointerY: 0,
    hasPointer: false,
    tapTriggered: false,
    tapX: 0,
    tapY: 0,
    orbitDeltaX: 0,
    orbitDeltaY: 0,
    zoomDelta: 0,
    isOrbitDragging: false,
    cameraYawRad: 0,
    ...overrides,
  };
}

class MockWorker implements IVehicle {
  readonly id = 'player' as const;
  readonly label = 'On Foot';
  readonly entity = new Entity('MockPlayer');
  readonly pos = new Vec3(-8, 0, -8);
  yawDeg = 0;
  seated = false;
  poseMode = 'standing';
  climbPhase = 0;
  fallenTimer = 0;

  isFallenOrGettingUp(): boolean {
    return this.fallenTimer > 0;
  }
  fallFromCrash(x: number, y: number, z: number): void {
    this.seated = false;
    this.pos.set(x, y, z);
    this.poseMode = 'ragdoll';
    this.fallenTimer = 1.0;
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
  setSeated(s: boolean, pose = 'standing'): void {
    this.seated = s;
    this.poseMode = pose;
  }
  setClimbingPose(p: number): void {
    this.poseMode = 'climbing';
    this.climbPhase = p;
  }
  setPoseTransform(p: Vec3, _r: Quat, pose: string, climb = 0): void {
    this.pos.copy(p);
    this.poseMode = pose;
    this.climbPhase = climb;
  }
  walkToward(tx: number, tz: number, dt: number, terrain: TerrainField): boolean {
    const dx = tx - this.pos.x;
    const dz = tz - this.pos.z;
    const d = Math.hypot(dx, dz);
    if (d <= 0.4) return true;
    const step = Math.min(d, 7.0 * dt);
    this.pos.x += (dx / d) * step;
    this.pos.z += (dz / d) * step;
    this.pos.y = terrain.sampleHeight(this.pos.x, this.pos.z);
    return Math.hypot(tx - this.pos.x, tz - this.pos.z) <= 0.45;
  }
  placeAt(x: number, z: number, yaw: number, terrain: TerrainField): void {
    this.pos.set(x, terrain.sampleHeight(x, z), z);
    this.yawDeg = yaw;
    this.seated = false;
    this.poseMode = 'standing';
  }
  getCollider(): ProtectedFootprint {
    return { kind: 'circle', x: this.pos.x, z: this.pos.z, radius: 0.9 };
  }
  getDynamicColliders(): readonly DynamicVehicleCollider[] {
    if (this.seated) return [];
    return [{ id: this.id, footprint: { kind: 'circle', x: this.pos.x, z: this.pos.z, radius: 0.58 }, minY: 0, maxY: 1.75 }];
  }
  enter(): void {
    this.seated = false;
  }
  exit(): void {}
  resetUpright(): void {}
  fixedUpdate(dt: number, input: ControlInput): void {
    if (this.fallenTimer > 0) {
      this.fallenTimer = Math.max(0, this.fallenTimer - dt);
      if (this.fallenTimer === 0) this.poseMode = 'standing';
      return;
    }
    this.pos.z += input.moveZ * 7 * dt;
  }
  updateVisuals(): void {}
  getTransform(): { position: Vec3; yaw: number; speedKmh: number } {
    return { position: this.pos, yaw: this.yawDeg, speedKmh: 0 };
  }
  getCameraConfig(): CameraTargetConfig {
    return { target: this.pos, distance: 8, height: 1, pitchDeg: 15, fovBoost: 0, speedPullback: 0 };
  }
  getHudState(): VehicleHudState {
    return { id: this.id, label: this.label, speedKmh: 0, loadPercent: null, loadLabel: null, hint: '' };
  }
  serialize(): VehicleSaveData {
    return { x: this.pos.x, y: this.pos.y, z: this.pos.z, yaw: this.yawDeg };
  }
  restore(): void {}
}

class MockDriveable implements IVehicle {
  readonly seatNode = new Entity('MockSeat');
  readonly pos: Vec3;
  drivenUpdates = 0;
  lastMoveZ = 0;

  constructor(
    readonly id: VehicleId,
    readonly label: string,
    x: number,
    z: number,
  ) {
    this.pos = new Vec3(x, 0, z);
    this.seatNode.setLocalPosition(x, 1.4, z);
  }

  getBoardingMountInfo(): BoardingMountInfo {
    this.seatNode.setLocalPosition(this.pos.x, 1.4, this.pos.z);
    return {
      entryPos: new Vec3(this.pos.x - 2.2, 0, this.pos.z),
      seatPos: new Vec3(this.pos.x, 1.4, this.pos.z),
      seatYawDeg: 0,
      seatPitchDeg: 0,
      seatRollDeg: 0,
      pose: this.id === 'dirtBike' ? 'bike' : 'cab',
      seatNode: this.seatNode,
    };
  }
  getCollider(): ProtectedFootprint {
    return { kind: 'circle', x: this.pos.x, z: this.pos.z, radius: 1.8 };
  }
  getDynamicColliders(): readonly DynamicVehicleCollider[] {
    return [{ id: this.id, footprint: { kind: 'circle', x: this.pos.x, z: this.pos.z, radius: 1.5 }, minY: 0, maxY: 2.5 }];
  }
  enter(): void {}
  exit(): void {}
  resetUpright(): void {}
  fixedUpdate(dt: number, input: ControlInput): void {
    this.drivenUpdates++;
    this.lastMoveZ = input.moveZ;
    this.pos.z += input.moveZ * 10 * dt;
  }
  updateVisuals(): void {}
  getTransform(): { position: Vec3; yaw: number; speedKmh: number } {
    return { position: this.pos, yaw: 0, speedKmh: Math.abs(this.lastMoveZ) * 36 };
  }
  getCameraConfig(): CameraTargetConfig {
    return { target: this.pos, distance: 10, height: 1.5, pitchDeg: 18, fovBoost: 5, speedPullback: 1 };
  }
  getHudState(): VehicleHudState {
    return { id: this.id, label: this.label, speedKmh: 0, loadPercent: null, loadLabel: null, hint: '' };
  }
  serialize(): VehicleSaveData {
    return { x: this.pos.x, y: 0, z: this.pos.z, yaw: 0 };
  }
  restore(): void {}
}

describe('Part 1 collisions and boarding state machine', () => {
  it('filters dynamic colliders by height bounds (pass under raised boom vs blocked by lowered boom)', () => {
    const world = new CollisionWorld(56.5);
    const armLow: DynamicVehicleCollider[] = [
      {
        id: 'excavator',
        footprint: { kind: 'circle', x: 0, z: 0, radius: 0.45 },
        minY: 0.3,
        maxY: 1.2,
        tag: 'excavator-boom',
      },
    ];
    const armHigh: DynamicVehicleCollider[] = [
      {
        id: 'excavator',
        footprint: { kind: 'circle', x: 0, z: 0, radius: 0.45 },
        minY: 3.1,
        maxY: 3.9,
        tag: 'excavator-boom',
      },
    ];

    // Bike height 0..1.65 collides with lowered boom
    const hitLow = world.resolveSweptCircleMotion(-1.5, 0, 0.1, 0, 0.85, 20, 0, armLow, 'dirtBike', 0, 1.65);
    expect(hitLow.collided).toBe(true);
    expect(hitLow.hitTag).toBe('excavator-boom');
    expect(hitLow.x).toBeLessThan(0);

    // Same bike passes unobstructed under raised boom
    const passHigh = world.resolveSweptCircleMotion(-1.5, 0, 1.5, 0, 0.85, 20, 0, armHigh, 'dirtBike', 0, 1.65);
    expect(passHigh.collided).toBe(false);
    expect(passHigh.x).toBeCloseTo(1.5, 3);
  });

  it('prevents high-speed tunneling past thin arm/obstacle colliders with swept substeps', () => {
    const world = new CollisionWorld(56.5);
    const thinBucket: DynamicVehicleCollider[] = [
      {
        id: 'excavator',
        footprint: { kind: 'circle', x: 0, z: 0, radius: 0.35 },
        minY: 0,
        maxY: 1.4,
        tag: 'excavator-bucket',
      },
    ];

    // Bike travels from x=-1.4 to x=+1.4 across bucket at x=0 in a single step
    const circleRes = world.resolveSweptCircleMotion(-1.4, 0, 1.4, 0, 0.55, 24, 0, thinBucket, 'dirtBike', 0, 1.6);
    expect(circleRes.collided).toBe(true);
    expect(circleRes.x).toBeLessThan(0);

    // Swept OBB also catches thin obstacle without passing through
    const obbRes = world.resolveSweptObbMotion(-2.5, 0, 2.5, 0, 1.2, 1.5, Math.PI * 0.5, 20, 0, thinBucket, 'haulTruck', 0, 2.5);
    expect(obbRes.collided).toBe(true);
    expect(obbRes.x).toBeLessThan(0);
  });

  it('walks to door, locks controls while boarding, sits inside vehicle, drives, and exits onto clear ground', () => {
    const terrain = new TerrainField({ cellSize: DEFAULT_CELL_SIZE });
    const collision = new CollisionWorld(56.5);
    const vm = new VehicleManager();

    const player = new MockWorker();
    const excavator = new MockDriveable('excavator', 'Excavator', -2, -8);
    const truck = new MockDriveable('haulTruck', 'Mining Haul Truck', 6, -8);
    const bike = new MockDriveable('dirtBike', 'Dirt Bike', -14, -8);

    vm.register(excavator, false);
    vm.register(truck, false);
    vm.register(bike, false);
    vm.register(player, true);

    expect(vm.getBoardingState()).toBe('onFoot');
    expect(vm.isControlLocked()).toBe(false);

    // Press 1 to walk & board excavator
    vm.fixedUpdate(1 / 60, makeInput({ selectVehicleId: 'excavator', moveZ: 1 }), terrain, collision);
    expect(vm.getBoardingState()).toBe('walkingToVehicle');
    expect(vm.isControlLocked()).toBe(true);
    expect(excavator.drivenUpdates).toBe(0);

    // Step until entering -> seated; vehicle controls stay locked throughout
    for (let i = 0; i < 90; i++) {
      vm.fixedUpdate(1 / 60, makeInput({ moveZ: 1 }), terrain, collision);
      if (vm.getBoardingState() === 'seated') break;
    }

    expect(vm.getBoardingState()).toBe('seated');
    expect(vm.isVehicleSeated()).toBe(true);
    expect(vm.isControlLocked()).toBe(false);
    expect(player.isSeated()).toBe(true);
    // Vehicle never drove while climbing in
    expect(excavator.drivenUpdates).toBe(0);

    // Now drive seated excavator!
    const zBefore = excavator.pos.z;
    vm.fixedUpdate(1 / 60, makeInput({ moveZ: 1 }), terrain, collision);
    expect(excavator.drivenUpdates).toBe(1);
    expect(excavator.pos.z).toBeGreaterThan(zBefore);

    // Press F to climb out -> exits onto clear ground
    vm.fixedUpdate(1 / 60, makeInput({ enterExitJustPressed: true }), terrain, collision);
    expect(vm.getBoardingState()).toBe('exiting');
    expect(vm.isControlLocked()).toBe(true);

    for (let i = 0; i < 40; i++) {
      vm.fixedUpdate(1 / 60, makeInput(), terrain, collision);
      if (vm.getBoardingState() === 'onFoot') break;
    }
    expect(vm.getBoardingState()).toBe('onFoot');
    expect(player.isSeated()).toBe(false);
    expect(vm.getActiveId()).toBe('player');
    expect(collision.isSpotClear(player.pos.x, player.pos.z, 0.58, player.pos.y, player.pos.y + 1.75)).toBe(true);
  });

  it('ejects rider with fall/getup recovery on dirt-bike crash and allows remounting', () => {
    const terrain = new TerrainField({ cellSize: DEFAULT_CELL_SIZE });
    const collision = new CollisionWorld(100);
    const vm = new VehicleManager();

    const player = new MockWorker();
    const bike = new (class extends MockDriveable {
      crashPending = false;
      recoveredOnMount = false;
      consumeCrashEvent() {
        if (!this.crashPending) return null;
        this.crashPending = false;
        return { x: this.pos.x, y: 1, z: this.pos.z, vx: 6, vy: 5, vz: 6, yawDeg: 0 };
      }
      override enter(): void {
        this.recoveredOnMount = true;
      }
    })('dirtBike', 'Dirt Bike', -6, -8);

    vm.register(bike, false);
    vm.register(player, true);
    vm.switchImmediate('dirtBike');
    expect(vm.isVehicleSeated()).toBe(true);

    bike.crashPending = true;
    const step = vm.fixedUpdate(1 / 60, makeInput(), terrain, collision);
    expect(step.statusMessage).toContain('Crashed');
    expect(vm.getActiveId()).toBe('player');
    expect(player.isFallenOrGettingUp()).toBe(true);
    expect(player.poseMode).toBe('ragdoll');

    // Finish fall -> get up
    for (let i = 0; i < 80; i++) {
      vm.fixedUpdate(1 / 60, makeInput(), terrain, collision);
    }
    expect(player.isFallenOrGettingUp()).toBe(false);
    expect(player.poseMode).toBe('standing');

    // Walk back and remount the crashed bike -> picks it up & enters seated!
    vm.fixedUpdate(1 / 60, makeInput({ selectVehicleId: 'dirtBike' }), terrain, collision);
    for (let i = 0; i < 120; i++) {
      vm.fixedUpdate(1 / 60, makeInput(), terrain, collision);
      if (vm.getBoardingState() === 'seated') break;
    }
    expect(vm.getBoardingState()).toBe('seated');
    expect(bike.recoveredOnMount).toBe(true);
  });

  it('blocks narrow trunks along full OBB waist and enforces height-bounded bridge rails vs river piers', () => {
    const world = new CollisionWorld(100);
    world.addStaticObstacle({ id: 'thin-birch', kind: 'circle', x: 0, z: 3, radius: 0.35, minY: 0, maxY: 6 });
    world.addStaticObstacle({ id: 'bridge-pier', kind: 'circle', x: 20, z: 0, radius: 0.45, minY: -3, maxY: 2.1 });

    // OBB waist check catches thin tree even when moving laterally/perpendicularly
    const treeHit = world.resolveSweptObbMotion(0, 0, 0, 6, 1.55, 2.75, Math.PI * 0.5, 0, 12, [], 'haulTruck', 0, 2.8);
    expect(treeHit.collided).toBe(true);
    expect(treeHit.hitTag).toBe('thin-birch');

    // Vehicle crossing ON bridge deck clears underwater pier; low river crossing is blocked!
    const onDeck = world.resolveSweptObbMotion(18, 0, 22, 0, 1.5, 2.5, Math.PI * 0.5, 10, 0, [], 'haulTruck', 2.35, 5.1);
    expect(onDeck.collided).toBe(false);
    const underDeck = world.resolveSweptCircleMotion(18, 0, 22, 0, 0.9, 10, 0, [], 'dirtBike', -0.5, 1.1);
    expect(underDeck.collided).toBe(true);
    expect(underDeck.hitTag).toBe('bridge-pier');
  });

  it('rides over small rocks, climbs medium climbable ledges cleanly, and respects configurable bike fall limits', () => {
    const world = new CollisionWorld(100);
    world.addStaticObstacle({
      id: 'small-rock',
      kind: 'circle',
      x: 0,
      z: 4,
      radius: 1.0,
      minY: 0,
      maxY: 0.42,
      climbable: true,
      topY: 0.4,
    });
    world.addStaticObstacle({
      id: 'med-ledge',
      kind: 'circle',
      x: 0,
      z: 9,
      radius: 1.4,
      minY: 0,
      maxY: 1.02,
      climbable: true,
      topY: 0.95,
    });
    world.addStaticObstacle({
      id: 'tall-boulder',
      kind: 'circle',
      x: 0,
      z: 15,
      radius: 1.4,
      minY: 0,
      maxY: 2.8,
      climbable: false,
    });

    // Small bump passes without blocking even with smallBumpStepM
    const smallPass = world.resolveSweptCircleMotion(0, 2.5, 0, 4.0, 0.88, 0, 5, [], 'dirtBike', 0, 1.65, {
      vehicleY: 0,
      maxStepM: BIKE_FALL_CONFIG.smallBumpStepM,
    });
    expect(smallPass.collided).toBe(false);
    expect(world.sampleDriveSurfaceHeight(0, 4.0, 0, 0, BIKE_FALL_CONFIG.smallBumpStepM)).toBeCloseTo(0.4, 2);

    // Medium rock blocks when moving too slowly / without throttle climb allowance, climbs when throttling
    const medBlocked = world.resolveSweptCircleMotion(0, 7.0, 0, 9.0, 0.88, 0, 2, [], 'dirtBike', 0, 1.65, {
      vehicleY: 0,
      maxStepM: BIKE_FALL_CONFIG.smallBumpStepM,
    });
    expect(medBlocked.collided).toBe(true);
    const medClimb = world.resolveSweptCircleMotion(0, 7.0, 0, 9.0, 0.88, 0, 8, [], 'dirtBike', 0, 1.65, {
      vehicleY: 0,
      maxStepM: BIKE_FALL_CONFIG.maxMediumClimbStepM,
    });
    expect(medClimb.collided).toBe(false);
    expect(world.sampleDriveSurfaceHeight(0, 9.0, 0, 0, BIKE_FALL_CONFIG.maxMediumClimbStepM)).toBeCloseTo(0.95, 2);

    // Tall un-climbable boulder always blocks horizontally & fall config bounds stay valid
    const tallBlocked = world.resolveSweptCircleMotion(0, 13.0, 0, 15.0, 0.88, 0, 18, [], 'dirtBike', 0, 1.65, {
      vehicleY: 0,
      maxStepM: BIKE_FALL_CONFIG.maxMediumClimbStepM,
    });
    expect(tallBlocked.collided).toBe(true);
    expect(BIKE_FALL_CONFIG.lowSpeedBumpImmuneMs).toBeLessThan(BIKE_FALL_CONFIG.minHardImpactSpeedMs);
    expect(BIKE_FALL_CONFIG.headOnImpactDotMin).toBeGreaterThan(0.5);
  });

  it('prevents bridge-rail invisible walls beside/below bridge and slides cleanly on glancing trunk contact', () => {
    const world = new CollisionWorld(120);
    // Bridge deckY = 2.35 -> rail minY = 2.43 so passing below/beside at y=0..1.8 is completely free!
    world.addStaticObstacle({
      id: 'bridge-rail-north',
      kind: 'obb',
      x: 76,
      z: -4.62,
      halfWidth: 16.25,
      halfLength: 0.22,
      yawRad: 0,
      minY: 2.43,
      maxY: 3.85,
    });
    // Trunk-only thin tree collider (radius 0.36m, not leaf canopy)
    world.addStaticObstacle({
      id: 'pine-trunk',
      kind: 'circle',
      x: 10,
      z: 1.18,
      radius: 0.36,
      minY: 0,
      maxY: 3.8,
    });

    // Moving beside/under bridge at river/approach height y=0.6..2.2 NEVER hits the upper deck rail!
    const besideBridge = world.resolveSweptObbMotion(60, -5.2, 84, -5.2, 1.14, 2.02, Math.PI * 0.5, 8, 0, [], 'jeep', 0.35, 2.2);
    expect(besideBridge.collided).toBe(false);

    // On bridge deck (y=2.35), vehicle driving off into rail is properly contained!
    const onBridgeHitRail = world.resolveSweptObbMotion(74, -3.4, 78, -5.1, 1.14, 2.02, 0.3, 4, -8, [], 'jeep', 2.35, 4.5);
    expect(onBridgeHitRail.collided).toBe(true);
    expect(onBridgeHitRail.hitTag).toBe('bridge-rail-north');

    // Grazing a tree trunk laterally slides cleanly past instead of sticking head-on
    const graze = world.resolveSweptCircleMotion(8, 0, 12, 0.05, 0.88, 12, 0, [], 'dirtBike', 0, 1.65);
    expect(graze.collided).toBe(true);
    const hitDot = Math.abs(graze.normalX * 1 + graze.normalZ * 0);
    expect(hitDot).toBeLessThan(BIKE_FALL_CONFIG.headOnImpactDotMin);
    expect(graze.x).toBeGreaterThan(10.5);
  });
});
