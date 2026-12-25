import { describe, expect, it } from 'vitest';
import { Entity, Quat, Vec3 } from 'playcanvas';
import { ForestTerrain } from '../src/world/forestTerrain';
import { CollisionWorld, type DynamicVehicleCollider } from '../src/world/collisionWorld';
import { VehicleManager } from '../src/vehicles/vehicleManager';
import { migrateSaveState } from '../src/storage/saveManager';
import type {
  BoardingMountInfo,
  CameraTargetConfig,
  ControlInput,
  IVehicle,
  VehicleHudState,
  VehicleId,
  VehicleSaveData,
} from '../src/vehicles/types';
import type { ProtectedFootprint, TerrainSurface } from '../src/world/terrainTypes';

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

class SlopedTerrainMock implements TerrainSurface {
  readonly worldSize = 400;
  readonly halfSize = 200;
  readonly cellSize = 2;
  private readonly grade = 0.28; // +Z rises uphill, -Z slopes downhill

  sampleHeight(_x: number, z: number): number {
    return z * this.grade;
  }
  sampleNormal(_x: number, _z: number, out = new Vec3()): Vec3 {
    // Downhill points along -Z so normal.z < 0 when +Z is uphill
    const ny = 1 / Math.sqrt(1 + this.grade * this.grade);
    const nz = -this.grade * ny;
    out.set(0, ny, nz);
    return out;
  }
  sampleLooseDepth(): number {
    return 0;
  }
  raycast(): never {
    throw new Error('unused');
  }
  digBrush(): number {
    return 0;
  }
  dumpBrush(): number {
    return 0;
  }
  reset(): void {}
  getStats() {
    return {
      cellSize: 2,
      cellsPerSide: 200,
      totalTriangles: 0,
      chunkCount: 0,
      lastRebuildMs: 0,
      lastDirtyChunks: 0,
    };
  }
}

class SlopePassiveVehicle implements IVehicle {
  readonly entity = new Entity();
  readonly seatNode = new Entity();
  readonly pos: Vec3;
  yawDeg = 0; // Facing +Z (uphill on SlopedTerrainMock)
  speed = 0;
  parkingBrake = false;
  passiveSteps = 0;
  private readonly normalScratch = new Vec3();

  constructor(
    readonly id: VehicleId,
    readonly label: string,
    x: number,
    z: number,
  ) {
    this.pos = new Vec3(x, 0, z);
    this.seatNode.setPosition(x, 1.5, z);
  }

  isParkingBrakeOn(): boolean {
    return this.parkingBrake;
  }
  toggleParkingBrake(): boolean {
    this.parkingBrake = !this.parkingBrake;
    return this.parkingBrake;
  }
  getCollider(): ProtectedFootprint {
    return { kind: 'circle', x: this.pos.x, z: this.pos.z, radius: 1.5 };
  }
  getDynamicColliders(): readonly DynamicVehicleCollider[] {
    return [{ id: this.id, footprint: this.getCollider(), minY: 0, maxY: 2.5 }];
  }
  getBoardingMountInfo(): BoardingMountInfo {
    return {
      entryPos: new Vec3(this.pos.x - 2, this.pos.y, this.pos.z),
      seatPos: this.seatNode.getPosition(),
      seatYawDeg: this.yawDeg,
      seatPitchDeg: 0,
      seatRollDeg: 0,
      pose: 'cab',
      seatNode: this.seatNode,
    };
  }
  enter(): void {}
  exit(): void {}
  resetUpright(t: TerrainSurface): void {
    this.pos.y = t.sampleHeight(this.pos.x, this.pos.z);
    this.speed = 0;
  }
  private stepSlope(dt: number, throttle: number, terrain: TerrainSurface, passive: boolean): void {
    const yawRad = (this.yawDeg * Math.PI) / 180;
    const fwdX = Math.sin(yawRad);
    const fwdZ = Math.cos(yawRad);
    terrain.sampleNormal(this.pos.x, this.pos.z, this.normalScratch);
    const downhillFwd = this.normalScratch.x * fwdX + this.normalScratch.z * fwdZ;
    const slopePull = downhillFwd * 11.5;

    if (this.parkingBrake) {
      this.speed = 0;
    } else if (!passive && Math.abs(throttle) > 0.05) {
      this.speed += (throttle * 12 - this.speed) * Math.min(1, 5 * dt);
    } else {
      this.speed = (this.speed + slopePull * dt) * Math.exp(-0.55 * dt);
    }
    this.pos.x += fwdX * this.speed * dt;
    this.pos.z += fwdZ * this.speed * dt;
    this.pos.y = terrain.sampleHeight(this.pos.x, this.pos.z);
  }
  fixedUpdate(dt: number, input: ControlInput, terrain: TerrainSurface): void {
    if (input.parkingBrakeJustPressed) this.toggleParkingBrake();
    this.stepSlope(dt, input.moveZ, terrain, false);
  }
  passiveUpdate(dt: number, terrain: TerrainSurface): void {
    this.passiveSteps++;
    this.stepSlope(dt, 0, terrain, true);
  }
  updateVisuals(): void {}
  getTransform() {
    return { position: this.pos, yaw: this.yawDeg, speedKmh: Math.abs(this.speed) * 3.6 };
  }
  getCameraConfig(): CameraTargetConfig {
    return { target: this.pos, distance: 10, height: 1.5, pitchDeg: 18, fovBoost: 5, speedPullback: 1 };
  }
  getHudState(): VehicleHudState {
    return { id: this.id, label: this.label, speedKmh: 0, loadPercent: null, loadLabel: null, hint: '' };
  }
  serialize(): VehicleSaveData {
    return { x: this.pos.x, y: this.pos.y, z: this.pos.z, yaw: this.yawDeg, extra: { parkingBrake: this.parkingBrake } };
  }
  restore(): void {}
}

class HeadlessWorker implements IVehicle {
  readonly id = 'player' as const;
  readonly label = 'On Foot';
  readonly entity = new Entity();
  readonly pos = new Vec3(-6, 0, 10);
  yawDeg = 0;
  getPosition(): Vec3 { return this.pos; }
  getYawDeg(): number { return this.yawDeg; }
  isSeated(): boolean { return false; }
  isFallenOrGettingUp(): boolean { return false; }
  setSeated(): void {}
  setClimbingPose(): void {}
  setPoseTransform(_p: Vec3, _r: Quat): void {}
  walkToward(): boolean { return true; }
  placeAt(x: number, z: number, yDeg: number, t: TerrainSurface): void {
    this.pos.set(x, t.sampleHeight(x, z), z);
    this.yawDeg = yDeg;
  }
  getCollider(): ProtectedFootprint { return { kind: 'circle', x: this.pos.x, z: this.pos.z, radius: 0.7 }; }
  getDynamicColliders(): readonly DynamicVehicleCollider[] { return []; }
  enter(): void {}
  exit(): void {}
  resetUpright(): void {}
  fixedUpdate(): void {}
  updateVisuals(): void {}
  getTransform() { return { position: this.pos, yaw: this.yawDeg, speedKmh: 0 }; }
  getCameraConfig(): CameraTargetConfig {
    return { target: this.pos, distance: 8, height: 1, pitchDeg: 17, fovBoost: 4, speedPullback: 1 };
  }
  getHudState(): VehicleHudState {
    return { id: this.id, label: this.label, speedKmh: 0, loadPercent: null, loadLabel: null, hint: '' };
  }
  serialize(): VehicleSaveData { return { x: this.pos.x, y: this.pos.y, z: this.pos.z, yaw: this.yawDeg }; }
  restore(): void {}
}

describe('Slope physics, parking brake & wheel loader integration', () => {
  it('rolls vehicles naturally downhill when parked without brake, continues rolling after driver exits, and holds with brake on', () => {
    const slope = new SlopedTerrainMock();
    const cw = new CollisionWorld(180);
    const vm = new VehicleManager();

    const worker = new HeadlessWorker();
    const truck = new SlopePassiveVehicle('haulTruck', 'Mining Haul Truck', 0, 20);
    const loader = new SlopePassiveVehicle('wheelLoader', 'Wheel Loader', 6, 20);

    vm.register(truck, false);
    vm.register(loader, false);
    vm.register(worker, true);

    expect(truck.isParkingBrakeOn()).toBe(false);
    const startZ = truck.pos.z;

    // While player is on foot, parked vehicles on slope roll passively downhill (-Z)
    for (let i = 0; i < 45; i++) {
      vm.fixedUpdate(1 / 60, makeInput(), slope, cw);
    }
    expect(truck.passiveSteps).toBe(45);
    expect(truck.pos.z).toBeLessThan(startZ - 0.5);
    expect(truck.speed).toBeLessThan(0); // Facing uphill +Z -> naturally reversing downhill!

    // Board Wheel Loader and engage Parking Brake (B) -> vehicle stays completely stationary on slope
    vm.switchImmediate('wheelLoader');
    vm.fixedUpdate(1 / 60, makeInput({ parkingBrakeJustPressed: true }), slope, cw);
    expect(loader.isParkingBrakeOn()).toBe(true);
    const lockedZ = loader.pos.z;

    // Exit back to On Foot -> parking brake remains engaged, loader holds steady
    vm.fixedUpdate(1 / 60, makeInput({ enterExitJustPressed: true }), slope, cw);
    for (let i = 0; i < 60; i++) {
      vm.fixedUpdate(1 / 60, makeInput(), slope, cw);
    }
    expect(loader.pos.z).toBeCloseTo(lockedZ, 4);
    expect(loader.speed).toBe(0);
  });

  it('conserves soil volume across multiple dig/scrape/dump operations with no dirt created or destroyed', () => {
    const terrain = new ForestTerrain();
    const netDug = terrain.digBrush(-12, 12, 2.2, 2.8);
    expect(netDug).toBeGreaterThan(0.5);

    const deposited = terrain.dumpBrush(-4, -18, 2.2, netDug);
    expect(Math.abs(deposited - netDug)).toBeLessThan(1e-4);

    // Wheel loader Push Mode scrapes loose berm and shoves it ahead with exact volume conservation
    const scraped = terrain.scrapeLooseBrush(-4, -18, 1.9, 1.2);
    expect(scraped).toBeGreaterThan(0.1);
    const shoved = terrain.dumpBrush(-4, -14, 1.9, scraped);
    expect(Math.abs(shoved - scraped)).toBeLessThan(1e-4);
  });

  it('accepts wheelLoader and jeep as valid saved activeVehicles in SaveManager schema', () => {
    const migrated = migrateSaveState({
      schemaVersion: 1,
      savedAt: Date.now(),
      terrain: { cellSize: 2.0, modifiedChunks: [] },
      activeVehicle: 'wheelLoader',
      vehicles: {
        wheelLoader: { x: -2, y: 0, z: -23, yaw: 14, extra: { bucketM3: 1.8, parkingBrake: true } },
        jeep: { x: 8, y: 0, z: -14, yaw: -18, extra: { parkingBrake: false } },
      },
      dirtMovedM3: 12.5,
    });
    expect(migrated).not.toBeNull();
    expect(migrated!.activeVehicle).toBe('wheelLoader');
    expect(migrated!.vehicles.wheelLoader?.extra?.parkingBrake).toBe(true);
    expect(migrated!.vehicles.jeep?.x).toBe(8);

    const jeepSaved = migrateSaveState({
      schemaVersion: 1,
      savedAt: Date.now(),
      terrain: { cellSize: 2.0, modifiedChunks: [] },
      activeVehicle: 'jeep',
      vehicles: { jeep: { x: 10, y: 1, z: -12, yaw: 45, extra: { parkingBrake: true } } },
    });
    expect(jeepSaved?.activeVehicle).toBe('jeep');
    expect(jeepSaved?.vehicles.jeep?.extra?.parkingBrake).toBe(true);
  });
});
