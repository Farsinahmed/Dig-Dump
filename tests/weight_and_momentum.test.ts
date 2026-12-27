import { describe, expect, it } from 'vitest';
import { NullGraphicsDevice, Vec3 } from 'playcanvas';
import { ToonMaterialFactory } from '../src/core/toonMaterial';
import { CollisionWorld } from '../src/world/collisionWorld';
import type { TerrainSurface, RaycastHit } from '../src/world/terrainTypes';
import type { ControlInput } from '../src/vehicles/types';
import { VehicleManager } from '../src/vehicles/vehicleManager';
import { WorkerPlayer } from '../src/vehicles/player';
import { DirtBike } from '../src/vehicles/dirtBike';
import { OffRoadJeep } from '../src/vehicles/offRoadJeep';
import { WheelLoader } from '../src/vehicles/wheelLoader';
import { Excavator } from '../src/vehicles/excavator';
import { MiningHaulTruck } from '../src/vehicles/miningHaulTruck';
import {
  DIRT_DENSITY_KG_PER_M3,
  GRAVITY_VECTOR_Y,
  VEHICLE_PHYSICS_CONFIG,
  WORLD_GRAVITY,
} from '../src/vehicles/physicsConfig';
void WheelLoader;
void Excavator;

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

function createInclineTerrain(slopeDeg: number, zStart = 0): TerrainSurface {
  const rad = (slopeDeg * Math.PI) / 180;
  const tanSlope = Math.tan(rad);
  const sinSlope = Math.sin(rad);
  const cosSlope = Math.cos(rad);
  return {
    worldSize: 400,
    halfSize: 200,
    cellSize: 1.5,
    sampleHeight: (_x: number, z: number) => (z > zStart ? (z - zStart) * tanSlope : 0),
    sampleNormal: (_x: number, z: number, out = new Vec3()) =>
      z > zStart ? out.set(0, cosSlope, -sinSlope) : out.set(0, 1, 0),
    sampleLooseDepth: () => 0,
    raycast: (_o, _d, _m, out): RaycastHit => out ?? { hit: false, x: 0, y: 0, z: 0, normal: new Vec3(0, 1, 0) },
    digBrush: () => 0,
    dumpBrush: () => 0,
    reset: () => {},
    getStats: () => ({
      cellSize: 1.5,
      cellsPerSide: 64,
      totalTriangles: 0,
      chunkCount: 1,
      lastRebuildMs: 0,
      lastDirtyChunks: 0,
    }),
  };
}

describe('Section 6: Real weight, 9.81 gravity, slope limits, and momentum collisions', () => {
  it('defines unified 9.81 gravity and exact vehicle masses + cargo weight in physicsConfig', () => {
    expect(WORLD_GRAVITY).toBeCloseTo(9.81, 4);
    expect(GRAVITY_VECTOR_Y).toBeCloseTo(-9.81, 4);
    expect(VEHICLE_PHYSICS_CONFIG.player.baseMassKg).toBe(80);
    expect(VEHICLE_PHYSICS_CONFIG.dirtBike.baseMassKg).toBe(130);
    expect(VEHICLE_PHYSICS_CONFIG.jeep.baseMassKg).toBe(2000);
    expect(VEHICLE_PHYSICS_CONFIG.wheelLoader.baseMassKg).toBe(15000);
    expect(VEHICLE_PHYSICS_CONFIG.excavator.baseMassKg).toBe(22000);
    expect(VEHICLE_PHYSICS_CONFIG.haulTruck.baseMassKg).toBe(80000);

    const terrain = createInclineTerrain(0);
    const truck = new MiningHaulTruck(null, null, terrain, null, null);
    expect(truck.getTotalMassKg()).toBe(80000);
    truck.addLoadM3(10);
    expect(truck.getTotalMassKg()).toBe(80000 + 10 * DIRT_DENSITY_KG_PER_M3);
  });

  it('Acceptance 2: Jeep climbs a gentle slope cleanly, slows uphill, benefits from run-up, and slides back on a very steep slope', () => {
    // 1. Gentle slope (18 deg): climbs smoothly uphill
    const gentleTerrain = createInclineTerrain(18, 2);
    const colGentle = new CollisionWorld(190, null, null, true);
    const jeepGentle = new OffRoadJeep(null, null, gentleTerrain, null, null);
    jeepGentle.restore({ x: 0, y: gentleTerrain.sampleHeight(0, 4), z: 4, yaw: 0 });
    jeepGentle.enter();

    for (let i = 0; i < 180; i++) {
      jeepGentle.fixedUpdate(1 / 60, makeInput({ moveZ: 1 }), gentleTerrain, colGentle, []);
    }
    expect(jeepGentle.getTransform().position.z).toBeGreaterThan(22);
    expect(jeepGentle.getTransform().position.y).toBeGreaterThan(6);

    // 2. Very steep slope (46 deg): stationary start spins wheels, stalls, and slides back downhill
    const steepTerrain = createInclineTerrain(46, 0);
    const colSteep = new CollisionWorld(190, null, null, true);
    const jeepSteep = new OffRoadJeep(null, null, steepTerrain, null, null);
    jeepSteep.restore({ x: 0, y: steepTerrain.sampleHeight(0, 10), z: 10, yaw: 0 });
    jeepSteep.enter();

    for (let i = 0; i < 90; i++) {
      jeepSteep.fixedUpdate(1 / 60, makeInput({ moveZ: 1 }), steepTerrain, colSteep, []);
    }
    expect(jeepSteep.getTransform().position.z).toBeLessThan(9.0);

    // 3. Run-up test: hitting a 45 deg incline at high speed vs starting at rest reaches higher peak Z
    const mixedTerrain = createInclineTerrain(45, 30);
    const colRunup = new CollisionWorld(190, null, null, true);
    const jeepRunup = new OffRoadJeep(null, null, mixedTerrain, null, null);
    jeepRunup.restore({ x: 0, y: 0, z: 0, yaw: 0 });
    jeepRunup.enter();
    let maxZWithRunup = 0;
    for (let i = 0; i < 240; i++) {
      jeepRunup.fixedUpdate(1 / 60, makeInput({ moveZ: 1 }), mixedTerrain, colRunup, []);
      maxZWithRunup = Math.max(maxZWithRunup, jeepRunup.getTransform().position.z);
    }

    const jeepNoRunup = new OffRoadJeep(null, null, mixedTerrain, null, null);
    jeepNoRunup.restore({ x: 0, y: mixedTerrain.sampleHeight(0, 31.5), z: 31.5, yaw: 0 });
    jeepNoRunup.enter();
    let maxZNoRunup = 31.5;
    for (let i = 0; i < 120; i++) {
      jeepNoRunup.fixedUpdate(1 / 60, makeInput({ moveZ: 1 }), mixedTerrain, colRunup, []);
      maxZNoRunup = Math.max(maxZNoRunup, jeepNoRunup.getTransform().position.z);
    }
    expect(maxZWithRunup).toBeGreaterThan(maxZNoRunup + 1.5);
  });

  it('loaded haul truck struggles harder uphill than empty haul truck', () => {
    const hill = createInclineTerrain(16, 0);
    const col = new CollisionWorld(190, null, null, true);

    const truckEmpty = new MiningHaulTruck(null, null, hill, null, null);
    truckEmpty.restore({ x: -8, y: hill.sampleHeight(-8, 10), z: 10, yaw: 0 });
    truckEmpty.enter();

    const truckLoaded = new MiningHaulTruck(null, null, hill, null, null);
    truckLoaded.restore({ x: 8, y: hill.sampleHeight(8, 10), z: 10, yaw: 0 });
    truckLoaded.addLoadM3(40); // Full 40 m³ -> 144,000 kg total
    truckLoaded.enter();

    for (let i = 0; i < 180; i++) {
      truckEmpty.fixedUpdate(1 / 60, makeInput({ moveZ: 1 }), hill, col, []);
      truckLoaded.fixedUpdate(1 / 60, makeInput({ moveZ: 1 }), hill, col, []);
    }

    expect(truckEmpty.getTransform().position.z).toBeGreaterThan(truckLoaded.getTransform().position.z + 1.2);
  });

  it('Acceptance 3: moving haul truck throws parked dirt bike clear while bike hitting truck barely nudges truck', () => {
    const terrain = createInclineTerrain(0);
    const collision = new CollisionWorld(190, null, null, true);
    const mats = new ToonMaterialFactory();
    const dev = new NullGraphicsDevice();

    const vm = new VehicleManager();
    const player = new WorkerPlayer(dev, mats, terrain);
    const truck = new MiningHaulTruck(null, null, terrain, null, null);
    const bike = new DirtBike(null, null, terrain, null, null, new Vec3(-20, 0, -20));

    vm.register(player);
    vm.register(truck);
    vm.register(bike);

    // 1. Moving Haul Truck slams into parked Dirt Bike ahead at z = 14
    player.placeAt(-40, -40, 0, terrain);
    truck.restore({ x: 0, y: 0, z: 0, yaw: 0 });
    bike.restore({ x: 0, y: 0, z: 14, yaw: 90 });
    vm.switchImmediate('haulTruck');

    for (let i = 0; i < 200; i++) {
      vm.fixedUpdate(1 / 60, makeInput({ moveZ: 1 }), terrain, collision);
    }

    const bikePosAfterTruckHit = bike.getTransform().position;
    expect(bike.isCrashedDown()).toBe(true);
    expect(bikePosAfterTruckHit.z).toBeGreaterThan(20); // Thrown +6m clear ahead of initial z = 14
    expect(bikePosAfterTruckHit.y).toBeLessThan(2.5); // Never launches into the sky

    // 2. Moving Dirt Bike slams into parked Haul Truck at z = 25: truck barely budges
    const truck2 = truck;
    const bike2 = bike;
    truck2.restore({ x: 0, y: 0, z: 25, yaw: 90 });
    bike2.restore({ x: 0, y: 0, z: 0, yaw: 0 });
    vm.switchImmediate('dirtBike');

    for (let i = 0; i < 160; i++) {
      vm.fixedUpdate(1 / 60, makeInput({ moveZ: 1 }), terrain, collision);
    }

    const truckShiftDist = Math.hypot(
      truck2.getTransform().position.x - 0,
      truck2.getTransform().position.z - 25,
    );
    expect(truckShiftDist).toBeLessThan(0.35);
    expect(bike2.getTransform().position.z).toBeLessThan(25); // Does not pass through heavy truck
  });

  it('character slows on moderate slopes and cannot walk up steep walls', () => {
    const gentle = createInclineTerrain(18, 0);
    const cliff = createInclineTerrain(58, 0);
    const col = new CollisionWorld(190, null, null, true);
    const mats = new ToonMaterialFactory();
    const dev = new NullGraphicsDevice();

    const pGentle = new WorkerPlayer(dev, mats, gentle);
    pGentle.placeAt(0, 5, 0, gentle);
    for (let i = 0; i < 90; i++) {
      // cameraYawRad: Math.PI faces +Z uphill (fwd = [-sin(yaw), -cos(yaw)] = [0, +1])
      pGentle.fixedUpdate(1 / 60, makeInput({ moveZ: 1, sprintHeld: true, cameraYawRad: Math.PI }), gentle, col, []);
    }

    const pCliff = new WorkerPlayer(dev, mats, cliff);
    pCliff.placeAt(0, 5, 0, cliff);
    for (let i = 0; i < 90; i++) {
      pCliff.fixedUpdate(1 / 60, makeInput({ moveZ: 1, sprintHeld: true, cameraYawRad: Math.PI }), cliff, col, []);
    }

    expect(pGentle.getPosition().z).toBeGreaterThan(7.5);
    expect(pCliff.getPosition().z).toBeLessThan(6.0);
  });
});
