import { describe, expect, it } from 'vitest';
import { Entity, Vec3 } from 'playcanvas';
import type { TerrainSurface, RaycastHit } from '../src/world/terrainTypes';
import { CollisionWorld } from '../src/world/collisionWorld';
import { OffRoadJeep } from '../src/vehicles/offRoadJeep';
import { DirtBike } from '../src/vehicles/dirtBike';
import { MiningHaulTruck } from '../src/vehicles/miningHaulTruck';
import { WheelLoader } from '../src/vehicles/wheelLoader';
import { Excavator } from '../src/vehicles/excavator';
import {
  aimSpotLightEntity,
  computeAimedHeadlightPose,
  computeVehicleForwardAndUp,
} from '../src/vehicles/vehicleLighting';
import type { ControlInput } from '../src/vehicles/types';

class FlatTestTerrain implements TerrainSurface {
  readonly worldSize = 400;
  readonly halfSize = 200;
  readonly cellSize = 2;

  sampleHeight(): number {
    return 0;
  }
  sampleNormal(_x: number, _z: number, out = new Vec3()): Vec3 {
    return out.set(0, 1, 0);
  }
  sampleLooseDepth(): number {
    return 0;
  }
  raycast(): RaycastHit {
    return { hit: false, x: 0, y: 0, z: 0, normal: new Vec3(0, 1, 0) };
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
    headlightsJustPressed: false,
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

describe('Section 5: Vehicle forward headlights, pitch/cab tracking, and brake lights', () => {
  it('points PlayCanvas SpotLight (-Y local axis) forward & slightly down rather than straight into the ground', () => {
    const spotEntity = new Entity('TestSpot');
    for (const yaw of [0, 45, 90, -135, 180]) {
      const { forward, up } = computeVehicleForwardAndUp(yaw, 0, 0);
      const pose = computeAimedHeadlightPose({ x: 10, y: 1.5, z: -5 }, forward, up, 9.5);
      aimSpotLightEntity(spotEntity, pose.origin, pose.beamDir);

      // PlayCanvas spot light emits down local -Y (`-entity.up`)
      const spotConeDir = spotEntity.up.clone().mulScalar(-1).normalize();
      const dot =
        spotConeDir.x * pose.beamDir.x +
        spotConeDir.y * pose.beamDir.y +
        spotConeDir.z * pose.beamDir.z;
      expect(dot).toBeGreaterThan(0.999);
      // Shines forward (~0.986 horizontal) and gently downward (~ -0.165 vertical) reaching 15-30m
      expect(Math.hypot(spotConeDir.x, spotConeDir.z)).toBeGreaterThan(0.96);
      expect(spotConeDir.y).toBeLessThan(-0.08);
      expect(spotConeDir.y).toBeGreaterThan(-0.35);

      const expectedDir = new Vec3(Math.sin((yaw * Math.PI) / 180), 0, Math.cos((yaw * Math.PI) / 180));
      expect(spotConeDir.x * expectedDir.x + spotConeDir.z * expectedDir.z).toBeGreaterThan(0.95);
    }
  });

  it('tilts headlight beams dynamically with climbing pitch and excavator cab rotation, and detects brake state on all 5 vehicles', () => {
    const terrain = new FlatTestTerrain();
    const collision = new CollisionWorld();

    const jeep = new OffRoadJeep(null, null, terrain, null, null);
    const bike = new DirtBike(null, null, terrain, null, null, new Vec3(-18, 0, -13));
    const truck = new MiningHaulTruck(null, null, terrain, null, null);
    const loader = new WheelLoader(null, null, terrain, null, null);
    const excavator = new Excavator(null, null, terrain, null);

    const vehicles = [jeep, bike, truck, loader, excavator];
    for (const v of vehicles) {
      v.enter();
      const pose = v.getHeadlightPose!();
      const horizLen = Math.hypot(pose.forward.x, pose.forward.z);
      expect(horizLen).toBeGreaterThan(0.94);
      expect(pose.forward.y).toBeLessThan(-0.05);
      expect(pose.forward.y).toBeGreaterThan(-0.4);

      // Engage parking brake -> tail/brake state turns true
      v.toggleParkingBrake?.();
      v.fixedUpdate(0.05, makeInput(), terrain, collision, []);
      expect(v.getHeadlightPose!().braking).toBe(true);
      v.toggleParkingBrake?.();
    }

    // Uphill pitch shifts Jeep beam higher than flat horizon beam
    const { forward: flatFwd, up: flatUp } = computeVehicleForwardAndUp(0, 0, 0);
    const { forward: climbFwd, up: climbUp } = computeVehicleForwardAndUp(0, -18, 0);
    const flatAim = computeAimedHeadlightPose({ x: 0, y: 1.4, z: 0 }, flatFwd, flatUp, 9.5);
    const climbAim = computeAimedHeadlightPose({ x: 0, y: 1.4, z: 0 }, climbFwd, climbUp, 9.5);
    expect(climbAim.beamDir.y).toBeGreaterThan(flatAim.beamDir.y + 0.25);

    // Excavator cab rotation rotates forward light beam direction accordingly
    const exStateBefore = excavator.getHeadlightPose!();
    excavator.restore({
      ...excavator.serialize(),
      extra: { cabYaw: 90, bucketM3: 0, parkingBrake: false },
    });
    const exStateAfter = excavator.getHeadlightPose!();
    const dot90 =
      exStateBefore.forward.x * exStateAfter.forward.x +
      exStateBefore.forward.z * exStateAfter.forward.z;
    expect(Math.abs(dot90)).toBeLessThan(0.15);
  });

  it('cycles Off -> Dim -> Bright -> Off per vehicle independently, with Dim short/wide, Bright long/strong, and save persistence', () => {
    const terrain = new FlatTestTerrain();
    const jeep = new OffRoadJeep(null, null, terrain, null, null);
    const bike = new DirtBike(null, null, terrain, null, null, new Vec3(-18, 0, -13));
    const truck = new MiningHaulTruck(null, null, terrain, null, null);
    const loader = new WheelLoader(null, null, terrain, null, null);
    const excavator = new Excavator(null, null, terrain, null);
    const vehicles = [jeep, bike, truck, loader, excavator];

    // All vehicles start OFF — nothing turns on by itself
    for (const v of vehicles) {
      expect(v.getLightMode()).toBe('off');
      expect(v.getHeadlightPose().lightsOn).toBe(false);
    }

    // Cycling Jeep only touches Jeep; others stay OFF
    expect(jeep.cycleLightMode()).toBe('dim');
    const jeepDim = jeep.getHeadlightPose().beamProfile!;
    expect(jeep.getHeadlightPose().lightsOn).toBe(true);
    expect(bike.getLightMode()).toBe('off');
    expect(truck.getLightMode()).toBe('off');

    expect(jeep.cycleLightMode()).toBe('bright');
    const jeepBright = jeep.getHeadlightPose().beamProfile!;
    expect(jeepBright.range).toBeGreaterThan(jeepDim.range + 15);
    expect(jeepBright.intensityMult).toBeGreaterThan(jeepDim.intensityMult);
    expect(jeepDim.outerConeDeg).toBeGreaterThan(jeepBright.outerConeDeg);

    // Bike narrow beam < Haul Truck wide beam
    bike.cycleLightMode();
    bike.cycleLightMode();
    truck.cycleLightMode();
    truck.cycleLightMode();
    expect(bike.getHeadlightPose().beamProfile!.outerConeDeg).toBeLessThan(
      truck.getHeadlightPose().beamProfile!.outerConeDeg,
    );

    // Exit & reload/restore remembers per-vehicle settings independently
    const jeepSnap = jeep.serialize();
    const truckSnap = truck.serialize();
    const loaderSnap = loader.serialize();

    const jeepReloaded = new OffRoadJeep(null, null, terrain, null, null);
    const truckReloaded = new MiningHaulTruck(null, null, terrain, null, null);
    const loaderReloaded = new WheelLoader(null, null, terrain, null, null);
    jeepReloaded.restore(jeepSnap);
    truckReloaded.restore(truckSnap);
    loaderReloaded.restore(loaderSnap);

    expect(jeepReloaded.getLightMode()).toBe('bright');
    expect(truckReloaded.getLightMode()).toBe('bright');
    expect(loaderReloaded.getLightMode()).toBe('off');

    // Full cycle wraps back to Off
    expect(jeep.cycleLightMode()).toBe('off');
    expect(jeep.getHeadlightPose().lightsOn).toBe(false);
  });
});
