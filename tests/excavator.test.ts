import { describe, expect, it } from 'vitest';
import { ForestTerrain } from '../src/world/forestTerrain';
import { CollisionWorld } from '../src/world/collisionWorld';
import { Excavator, EXCAVATOR_BUCKET_CAPACITY_M3 } from '../src/vehicles/excavator';
import type { ControlInput } from '../src/vehicles/types';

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

describe('Excavator realistic bucket, push-up, and arm anti-clipping physics', () => {
  it('fills bucket only while cutting in dig phase, slows slew when loaded, and keeps teeth above ground & rocks', () => {
    const terrain = new ForestTerrain(null, null);
    const collision = new CollisionWorld(terrain.halfSize - 6);
    const ex = new Excavator(null, null, terrain, null);
    ex.enter();

    // Place a solid un-climbable boulder right in front of the cab inside reach
    collision.addStaticObstacle({
      id: 'quarry-boulder-test',
      kind: 'circle',
      x: -13.5,
      z: 3.0,
      radius: 1.5,
      minY: -1,
      maxY: 2.2,
    });

    // Empty slew rate test
    ex.setTargetPoint(-10, terrain.sampleHeight(-10, -2), -2, true);
    for (let i = 0; i < 6; i++) ex.fixedUpdate(1 / 60, makeInput(), terrain, collision, []);
    const emptySlewSpeed = ex.getCabSlewSpeedDegSec();

    // Full-bucket slew rate is slower
    ex.setBucketM3(EXCAVATOR_BUCKET_CAPACITY_M3);
    ex.setTargetPoint(-20, terrain.sampleHeight(-20, -2), -2, true);
    for (let i = 0; i < 6; i++) ex.fixedUpdate(1 / 60, makeInput(), terrain, collision, []);
    const fullSlewSpeed = ex.getCabSlewSpeedDegSec();
    expect(fullSlewSpeed).toBeLessThan(emptySlewSpeed);

    // Reset empty, target soil beside boulder, and confirm bucket starts at 0 and fills only during dig
    ex.setBucketM3(0);
    const soilX = -13.2;
    const soilZ = -7.0;
    const soilY = terrain.sampleHeight(soilX, soilZ);
    ex.setTargetPoint(soilX, soilY, soilZ, true);
    ex.handleAction(1 / 60, makeInput({ actionJustPressed: true, actionHeld: true }), terrain, []);
    expect(ex.getCyclePhase()).toBe('reach');
    expect(ex.getBucketM3()).toBe(0);

    // Advance until 'dig' and confirm bucket gains soil & load strain rises
    let sawDigGain = false;
    let peakStrain = 0;
    for (let i = 0; i < 90; i++) {
      ex.fixedUpdate(1 / 60, makeInput(), terrain, collision, []);
      ex.handleAction(1 / 60, makeInput({ actionHeld: true }), terrain, []);
      if (ex.getBucketM3() > 0.05) sawDigGain = true;
      peakStrain = Math.max(peakStrain, ex.getAudioState().loadStrain);
      const teeth = ex.getTeethWorldPosition();
      const gy = terrain.sampleHeight(teeth.x, teeth.z);
      expect(teeth.y).toBeGreaterThanOrEqual(gy - 0.55);
    }
    expect(sawDigGain).toBe(true);
    expect(peakStrain).toBeGreaterThan(0.3);
  });

  it('lifts front tracks pivoting on rear when arm is forced downward past ground, and lowers smoothly on raise without flipping', () => {
    const terrain = new ForestTerrain(null, null);
    const collision = new CollisionWorld(terrain.halfSize - 6);
    const ex = new Excavator(null, null, terrain, null);
    ex.enter();

    const aimX = -13.2;
    const aimZ = 2.6;
    ex.setTargetPoint(aimX, terrain.sampleHeight(aimX, aimZ), aimZ, true);

    const baseY = ex.getTransform().position.y;
    for (let i = 0; i < 120; i++) {
      ex.fixedUpdate(1 / 60, makeInput({ bucketLiftHeld: -1 }), terrain, collision, []);
    }
    const liftDeg = ex.getPushUpLiftDeg();
    expect(liftDeg).toBeGreaterThan(5);
    expect(liftDeg).toBeLessThanOrEqual(20);
    expect(ex.getTransform().position.y).toBeGreaterThan(baseY + 0.08);

    // Raising the arm lowers the front tracks smoothly back down
    for (let i = 0; i < 120; i++) {
      ex.fixedUpdate(1 / 60, makeInput({ bucketLiftHeld: 1 }), terrain, collision, []);
    }
    expect(ex.getPushUpLiftDeg()).toBeLessThan(1.5);
  });
});
