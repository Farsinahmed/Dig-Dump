import { describe, expect, it } from 'vitest';
import { ForestTerrain } from '../src/world/forestTerrain';
import { CollisionWorld } from '../src/world/collisionWorld';
import { Excavator, EXCAVATOR_BUCKET_CAPACITY_M3 } from '../src/vehicles/excavator';
import { EXCAVATION_CONFIG } from '../src/vehicles/excavationConfig';
import type { ControlInput } from '../src/vehicles/types';

function idleInput(overrides: Partial<ControlInput> = {}): ControlInput {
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

describe('Section 1: Faster 3x Excavation, Conical Heap Dumping & Volume Conservation', () => {
  it('removes ~3x soil per scoop (~7.5 m3), carves a ~1 m deep hole in loose soil, and fills truck in <= 6 scoops', () => {
    expect(EXCAVATOR_BUCKET_CAPACITY_M3).toBe(EXCAVATION_CONFIG.excavator.bucketCapacityM3);
    expect(EXCAVATOR_BUCKET_CAPACITY_M3).toBeGreaterThanOrEqual(7.0);
    expect(Math.ceil(EXCAVATION_CONFIG.haulTruck.capacityM3 / EXCAVATOR_BUCKET_CAPACITY_M3)).toBeLessThanOrEqual(6);

    const terrain = new ForestTerrain(null, null);
    // Pile a deep bed of loose soil (-14, 14) on grid vertex to measure a single scoop hole cleanly
    const dugBefore = terrain.dumpBrush(-14, 14, 2.8, 12.0);
    expect(dugBefore).toBeCloseTo(12.0, 2);
    const heightBefore = terrain.sampleHeight(-14, 14);

    const removed = terrain.digBrush(-14, 14, EXCAVATION_CONFIG.excavator.digRadiusM, EXCAVATOR_BUCKET_CAPACITY_M3);
    expect(removed).toBeCloseTo(EXCAVATOR_BUCKET_CAPACITY_M3, 1);

    const heightAfter = terrain.sampleHeight(-14, 14);
    const centerDepth = heightBefore - heightAfter;
    expect(centerDepth).toBeGreaterThanOrEqual(0.85);
  });

  it('completes excavator dig cycle in shorter smoothed timing and builds a growing cone heap on dump', () => {
    const terrain = new ForestTerrain(null, null);
    const collision = new CollisionWorld(terrain.halfSize - 6);
    const ex = new Excavator(null, null, terrain, null);
    ex.enter();

    const pos = ex.getTransform().position;
    const yawRad = (ex.getTransform().yaw * Math.PI) / 180;
    const tx = pos.x + Math.sin(yawRad) * 6.0;
    const tz = pos.z + Math.cos(yawRad) * 6.0;

    ex.setHoverTarget(tx, terrain.sampleHeight(tx, tz), tz, true, false, true);
    ex.handleAction(1 / 60, idleInput({ digJustPressed: true }), terrain, []);

    let steps = 0;
    for (; steps < 180; steps++) {
      ex.fixedUpdate(1 / 60, idleInput(), terrain, collision, []);
      ex.handleAction(1 / 60, idleInput(), terrain, []);
      if (ex.getJobState() === 'idle' && steps > 5) break;
    }
    const cycleSec = steps / 60;
    expect(cycleSec).toBeLessThanOrEqual(1.35);
    expect(ex.getBucketM3()).toBeGreaterThanOrEqual(EXCAVATOR_BUCKET_CAPACITY_M3 * 0.9);

    // Dumping creates a tall cone heap (center higher than surrounding ring, growing across 2 dumps)
    const dumpX = 12;
    const dumpZ = -12;
    const baseY = terrain.sampleHeight(dumpX, dumpZ);
    const d1 = terrain.dumpBrush(dumpX, dumpZ, EXCAVATION_CONFIG.excavator.dumpRadiusM, EXCAVATOR_BUCKET_CAPACITY_M3);
    expect(d1).toBeCloseTo(EXCAVATOR_BUCKET_CAPACITY_M3, 1);
    const peak1 = terrain.sampleHeight(dumpX, dumpZ) - baseY;
    const slopeMid = terrain.sampleHeight(dumpX + 2.0, dumpZ) - baseY;
    const slopeRim = terrain.sampleHeight(dumpX + 4.0, dumpZ) - baseY;
    expect(peak1).toBeGreaterThanOrEqual(0.85);
    expect(peak1 - slopeMid).toBeGreaterThan(0.35);
    expect(slopeMid).toBeGreaterThan(slopeRim);

    const d2 = terrain.dumpBrush(dumpX, dumpZ, EXCAVATION_CONFIG.excavator.dumpRadiusM, EXCAVATOR_BUCKET_CAPACITY_M3);
    expect(d2).toBeCloseTo(EXCAVATOR_BUCKET_CAPACITY_M3, 1);
    const peak2 = terrain.sampleHeight(dumpX, dumpZ) - baseY;
    expect(peak2).toBeGreaterThan(peak1 + 0.5);
  });
});
