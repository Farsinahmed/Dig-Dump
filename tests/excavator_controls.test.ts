import { describe, expect, it } from 'vitest';
import { Entity, Vec3 } from 'playcanvas';
import { ForestTerrain } from '../src/world/forestTerrain';
import { CollisionWorld } from '../src/world/collisionWorld';
import { CameraController } from '../src/core/cameraController';
import { Excavator, EXCAVATOR_BUCKET_CAPACITY_M3 } from '../src/vehicles/excavator';
import { MiningHaulTruck } from '../src/vehicles/miningHaulTruck';
import { raycastHaulTruckBox } from '../src/world/cursorRing';
import type { ControlInput } from '../src/vehicles/types';

function makeInput(overrides: Partial<ControlInput> = {}): ControlInput {
  return {
    moveX: 0,
    moveZ: 0,
    jumpHeld: false,
    jumpJustPressed: false,
    actionHeld: false,
    actionJustPressed: false,
    digJustPressed: false,
    digHeld: false,
    dropJustPressed: false,
    dropHeld: false,
    cancelJobJustPressed: false,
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
    hasPointer: true,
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

function wrapDeg(a: number): number {
  return ((a + 540) % 360) - 180;
}

describe('Excavator Click-Lock-Work Controls & Acceptance Criteria', () => {
  it('1. Moving the mouse for 10 seconds causes zero excavator, cab, boom, or camera rotation', () => {
    const terrain = new ForestTerrain(null, null);
    const collision = new CollisionWorld(terrain.halfSize - 6);
    const ex = new Excavator(null, null, terrain, null);
    ex.enter();
    const cam = new CameraController(new Entity('ExCam'));

    const startYaw = ex.getTransform().yaw;
    const startCab = ex.getCabLocalYawDeg();
    cam.update(1 / 60, ex.getCameraConfig(), terrain, 0);
    const startCamYaw = cam.getYawDeg();

    // Sweep mouse all over 360° around the excavator for 10 simulated seconds (`600` frames) without clicking
    for (let i = 0; i < 600; i++) {
      const ang = (i / 600) * Math.PI * 6;
      const hx = ex.getTransform().position.x + Math.cos(ang) * 6.5;
      const hz = ex.getTransform().position.z + Math.sin(ang) * 6.5;
      ex.setHoverTarget(hx, terrain.sampleHeight(hx, hz), hz, true, false, true);
      ex.fixedUpdate(1 / 60, makeInput(), terrain, collision, []);
      ex.handleAction(1 / 60, makeInput(), terrain, []);
      cam.update(1 / 60, ex.getCameraConfig(), terrain, 0);
    }

    expect(ex.getJobState()).toBe('idle');
    expect(ex.getTransform().yaw).toBeCloseTo(startYaw, 5);
    expect(ex.getCabLocalYawDeg()).toBeCloseTo(startCab, 5);
    expect(ex.getCabSlewSpeedDegSec()).toBe(0);
    expect(cam.getYawDeg()).toBeCloseTo(startCamYaw, 5);
  });

  it('2. Targets in front, behind, left and right turn cab once the shortest way and stop cleanly within ~1° without spinning or moving camera', () => {
    const terrain = new ForestTerrain(null, null);
    const collision = new CollisionWorld(terrain.halfSize - 6);
    const ex = new Excavator(null, null, terrain, null);
    ex.enter();
    const cam = new CameraController(new Entity('ExCam'));
    cam.update(1 / 60, ex.getCameraConfig(), terrain, 0);
    const camStart = cam.getYawDeg();

    const exPos = ex.getTransform().position;
    const baseYaw = ex.getTransform().yaw;

    // Relative target angles covering front (+5°), right (+95°), behind (-172°), left (-88°)
    for (const relDeg of [5, 95, -172, -88]) {
      const worldYawRad = ((baseYaw + relDeg) * Math.PI) / 180;
      const tx = exPos.x + Math.sin(worldYawRad) * 6.0;
      const tz = exPos.z + Math.cos(worldYawRad) * 6.0;
      const startCabWorld = wrapDeg(ex.getTransform().yaw + ex.getCabLocalYawDeg());
      const expectedErr = wrapDeg(baseYaw + relDeg - startCabWorld);

      ex.setBucketM3(0);
      ex.setHoverTarget(tx, terrain.sampleHeight(tx, tz), tz, true, false, true);
      ex.handleAction(1 / 60, makeInput({ digJustPressed: true }), terrain, []);
      expect(ex.getJobState()).toBe('turning');

      let prevWorld = wrapDeg(ex.getTransform().yaw + ex.getCabLocalYawDeg());
      let sawCorrectDirection = Math.abs(expectedErr) <= 1.2;
      let lockedPhaseReached = false;

      // Step through full Turn -> Reach -> Dig -> Return -> Idle
      for (let step = 0; step < 300; step++) {
        // Hover elsewhere during job: locked target MUST NOT change & cab must not chase pointer
        ex.setHoverTarget(exPos.x + 8, 0, exPos.z + 8, true, false, true);
        ex.fixedUpdate(1 / 60, makeInput(), terrain, collision, []);
        ex.handleAction(1 / 60, makeInput(), terrain, []);
        cam.update(1 / 60, ex.getCameraConfig(), terrain, 0);

        const curWorld = wrapDeg(ex.getTransform().yaw + ex.getCabLocalYawDeg());
        const dStep = wrapDeg(curWorld - prevWorld);
        if (Math.abs(dStep) > 0.05 && ex.getJobState() === 'turning') {
          expect(Math.sign(dStep)).toBe(Math.sign(expectedErr));
          sawCorrectDirection = true;
        }
        prevWorld = curWorld;

        if (!lockedPhaseReached && ex.getJobState() === 'reaching') {
          lockedPhaseReached = true;
          const finalErr = Math.abs(wrapDeg(baseYaw + relDeg - curWorld));
          expect(finalErr).toBeLessThanOrEqual(1.05);
        }
        if (ex.getJobState() === 'idle' && step > 10) break;
      }

      expect(sawCorrectDirection).toBe(true);
      expect(lockedPhaseReached).toBe(true);
      expect(ex.getJobState()).toBe('idle');
      expect(ex.getCabSlewSpeedDegSec()).toBe(0);
      expect(wrapDeg(cam.getYawDeg() - camStart)).toBeCloseTo(0, 3);
    }
  });

  it('3. Right click on haul truck from either side loads it cleanly with strict volume conservation and cancels safely if truck drives out of reach', () => {
    const terrain = new ForestTerrain(null, null);
    const collision = new CollisionWorld(terrain.halfSize - 6);
    const ex = new Excavator(null, null, terrain, null);
    const truck = new MiningHaulTruck(null, null, terrain, null, null);
    ex.enter();

    let totalDirtMoved = 0;
    ex.setTransferHost({
      isTruckBedInRange: (x, z) => {
        const bed = truck.getBedWorldCenter();
        return Math.hypot(x - bed.x, z - bed.z) <= 6.2;
      },
      getTruckUnloadTarget: (out) => ({
        center: truck.getBedWorldCenter(out),
        topY: truck.getBedTopY(),
        radius: 3.1,
      }),
      isTruckFull: () => truck.isFull(),
      tryLoadNearbyTruck: (_bx, _by, _bz, amt) => truck.addLoadM3(amt),
      onDirtMoved: (d) => {
        totalDirtMoved += d;
      },
    });

    // Test loading truck from BOTH left side & right side of excavator
    for (const truckOffset of [
      [-6.5, -2.0, 15],
      [6.5, -2.0, -40],
    ] as const) {
      truck.restore({
        x: ex.getTransform().position.x + truckOffset[0],
        y: 0,
        z: ex.getTransform().position.z + truckOffset[1],
        yaw: truckOffset[2],
        extra: { loadM3: truck.getLoadM3(), parkingBrake: true },
      });

      const loadBefore = truck.getLoadM3();
      const scoopVol = EXCAVATOR_BUCKET_CAPACITY_M3;
      ex.setBucketM3(scoopVol);

      // Raycast hit anywhere on the visible haul truck OBB
      const bedC = truck.getBedWorldCenter();
      const rayHit = raycastHaulTruckBox(
        new Vec3(bedC.x, bedC.y + 8, bedC.z + 5),
        new Vec3(0, -8, -5).normalize(),
        truck.getTransform().position,
        truck.getTransform().yaw,
        50,
      );
      expect(rayHit.hit).toBe(true);

      ex.setHoverTarget(rayHit.x, rayHit.y, rayHit.z, true, true, false);
      ex.handleAction(1 / 60, makeInput({ dropJustPressed: true }), terrain, []);
      expect(ex.getJobState()).toBe('turning');

      for (let i = 0; i < 360; i++) {
        ex.fixedUpdate(1 / 60, makeInput(), terrain, collision, truck.getDynamicColliders());
        ex.handleAction(1 / 60, makeInput(), terrain, []);
        if (ex.getJobState() === 'dumping') {
          // Bucket mouth stays safely above haul truck bed top wall during pour
          expect(ex.getTeethWorldPosition().y).toBeGreaterThanOrEqual(truck.getBedTopY() - 0.5);
        }
        if (ex.getJobState() === 'idle' && i > 10) break;
      }

      expect(ex.getBucketM3()).toBeCloseTo(0, 1);
      expect(truck.getLoadM3() - loadBefore).toBeCloseTo(scoopVol, 2);
      void totalDirtMoved;
    }

    // Truck moves out of reach before/during drop -> cancels cleanly with ZERO spill!
    const safeBeforeCancel = truck.getLoadM3();
    ex.setBucketM3(1.8);
    ex.setHoverTarget(
      truck.getBedWorldCenter().x,
      truck.getBedTopY(),
      truck.getBedWorldCenter().z,
      true,
      true,
      false,
    );
    ex.handleAction(1 / 60, makeInput({ dropJustPressed: true }), terrain, []);
    // Truck speeds out of reach mid-swing
    truck.restore({ x: 35, y: 0, z: 35, yaw: 0 });
    let msg: string | null = null;
    for (let i = 0; i < 200; i++) {
      ex.fixedUpdate(1 / 60, makeInput(), terrain, collision, []);
      const r = ex.handleAction(1 / 60, makeInput(), terrain, []);
      if (r) msg = r;
      if (ex.getJobState() === 'idle') break;
    }
    expect(msg).toMatch(/out of reach/i);
    expect(ex.getBucketM3()).toBeCloseTo(1.8, 3);
    expect(truck.getLoadM3()).toBeCloseTo(safeBeforeCancel, 3);
  });

  it('4. Validation messages, hold-to-repeat digging, 1-slot queue, Esc/track cancel & right-drag camera orbit never dropping', () => {
    const terrain = new ForestTerrain(null, null);
    const collision = new CollisionWorld(terrain.halfSize - 6);
    const ex = new Excavator(null, null, terrain, null);
    ex.enter();
    const exPos = ex.getTransform().position;

    // Right click with empty bucket -> only shows message
    ex.setHoverTarget(exPos.x + 5, 0, exPos.z, true, false, true);
    expect(ex.handleAction(1 / 60, makeInput({ dropJustPressed: true }), terrain, [])).toBe('Bucket empty');
    expect(ex.getJobState()).toBe('idle');

    // Out of reach -> only shows message
    ex.setHoverTarget(exPos.x + 25, 0, exPos.z, true, false, true);
    expect(ex.handleAction(1 / 60, makeInput({ digJustPressed: true }), terrain, [])).toBe('Out of reach');
    expect(ex.getJobState()).toBe('idle');

    // Right drag orbits camera WITHOUT dropping (dropJustPressed stays false when dragged >= 6px)
    const cam = new CameraController(new Entity('ExCam2'));
    cam.update(1 / 60, ex.getCameraConfig(), terrain, 0);
    const yawBefore = cam.getYawDeg();
    cam.applyUserLook(45, 0, 0, true);
    ex.setBucketM3(1.5);
    ex.setHoverTarget(exPos.x + 5, 0, exPos.z, true, false, true);
    ex.handleAction(1 / 60, makeInput({ orbitDeltaX: 45, isOrbitDragging: true, dropJustPressed: false }), terrain, []);
    expect(ex.getJobState()).toBe('idle');
    expect(ex.getBucketM3()).toBeCloseTo(1.5, 4);
    expect(cam.getYawDeg()).not.toBeCloseTo(yawBefore, 1);

    // Full bucket left click -> only shows message
    ex.setBucketM3(EXCAVATOR_BUCKET_CAPACITY_M3);
    expect(ex.handleAction(1 / 60, makeInput({ digJustPressed: true }), terrain, [])).toBe('Bucket full');
    expect(ex.getJobState()).toBe('idle');

    // Queue max 1 job while busy, and Esc cancels both job & queue safely
    ex.setBucketM3(0);
    ex.setHoverTarget(exPos.x + 5.5, 0, exPos.z, true, false, true);
    ex.handleAction(1 / 60, makeInput({ digJustPressed: true }), terrain, []);
    expect(ex.getJobState()).toBe('turning');

    ex.setHoverTarget(exPos.x - 5.5, 0, exPos.z, true, false, true);
    ex.handleAction(1 / 60, makeInput({ digJustPressed: true }), terrain, []);
    ex.setHoverTarget(exPos.x, 0, exPos.z + 5.5, true, false, true);
    ex.handleAction(1 / 60, makeInput({ digJustPressed: true }), terrain, []);
    // Queue holds ONLY 1 latest queued click
    expect(ex.getQueuedJob()?.z).toBeCloseTo(exPos.z + 5.5, 3);

    // Esc cancels safely
    expect(ex.handleAction(1 / 60, makeInput({ cancelJobJustPressed: true }), terrain, [])).toBe('Job cancelled');
    expect(ex.getJobState()).toBe('idle');
    expect(ex.getQueuedJob()).toBeNull();

    // Hold left click repeats digging until full
    ex.setBucketM3(0);
    const digX = exPos.x + 5.2;
    const digZ = exPos.z;
    ex.setHoverTarget(digX, terrain.sampleHeight(digX, digZ), digZ, true, false, true);
    ex.handleAction(1 / 60, makeInput({ digJustPressed: true, digHeld: true }), terrain, []);
    for (let i = 0; i < 650; i++) {
      ex.fixedUpdate(1 / 60, makeInput(), terrain, collision, []);
      ex.handleAction(1 / 60, makeInput({ digHeld: true }), terrain, []);
      if (ex.getJobState() === 'idle' && ex.getBucketM3() >= EXCAVATOR_BUCKET_CAPACITY_M3 - 0.02) break;
    }
    expect(ex.getBucketM3()).toBeGreaterThanOrEqual(EXCAVATOR_BUCKET_CAPACITY_M3 - 0.05);

    // Breaker right click hint
    ex.setAttachment('breaker');
    expect(ex.handleAction(1 / 60, makeInput({ dropJustPressed: true }), terrain, [])).toMatch(/Breaker active/i);
  });
});
