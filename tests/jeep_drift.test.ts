import { describe, expect, it } from 'vitest';
import { ForestTerrain } from '../src/world/forestTerrain';
import { CollisionWorld } from '../src/world/collisionWorld';
import { JEEP_DRIFT_CONFIG, OffRoadJeep } from '../src/vehicles/offRoadJeep';
import type { ControlInput } from '../src/vehicles/types';

function makeJeepInput(overrides: Partial<ControlInput> = {}): ControlInput {
  return {
    moveX: 0,
    moveZ: 0,
    jumpHeld: false,
    driftHeld: false,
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

describe('Section 5: Off-Road Jeep Handbrake Drifting & Surface Traction', () => {
  it('ignores drift at very low speed, initiates controlled drift with counter-steer & roll at speed, recovers grip smoothly, and never flips on flat ground', () => {
    const terrain = new ForestTerrain(null, null);
    const collision = new CollisionWorld(1180, null, null, true);
    const jeep = new OffRoadJeep(null, null, terrain, null, null);
    jeep.restore({ x: 0, y: terrain.sampleHeight(0, 0), z: -12, yaw: 0 });
    jeep.enter();

    // 1. Low speed (< minStartSpeedMs): handbrake + steer must NOT start a drift
    jeep.fixedUpdate(1 / 60, makeJeepInput({ moveZ: 1, moveX: 1, jumpHeld: true, driftHeld: true }), terrain, collision, []);
    expect(jeep.getDriftState().active).toBe(false);

    // 2. Accelerate straight ahead in flat quarry apron for 1.6s -> reach high speed (~17 m/s)
    for (let i = 0; i < 96; i++) {
      jeep.fixedUpdate(1 / 60, makeJeepInput({ moveZ: 1 }), terrain, collision, []);
    }
    expect(jeep.getTransform().speedKmh).toBeGreaterThan(42);

    // 3. Initiate drift: W + D (steer right) + Space (handbrake) for 0.6s
    let peakSlip = 0;
    let peakBodyRoll = 0;
    let peakAntRoll = 0;
    for (let i = 0; i < 36; i++) {
      jeep.fixedUpdate(1 / 60, makeJeepInput({ moveZ: 1, moveX: 1, jumpHeld: true, driftHeld: true }), terrain, collision, []);
      const ds = jeep.getDriftState();
      if (Math.abs(ds.slipDeg) > peakSlip) peakSlip = Math.abs(ds.slipDeg);
      if (Math.abs(ds.bodyRollDeg) > peakBodyRoll) peakBodyRoll = Math.abs(ds.bodyRollDeg);
      if (Math.abs(ds.antennaRollDeg) > peakAntRoll) peakAntRoll = Math.abs(ds.antennaRollDeg);
      // Never flip on flat ground
      expect(Math.abs(ds.bodyRollDeg)).toBeLessThan(16);
    }

    const activeState = jeep.getDriftState();
    expect(activeState.active).toBe(true);
    expect(peakSlip).toBeGreaterThan(10);
    expect(peakBodyRoll).toBeGreaterThan(1.5);
    expect(peakAntRoll).toBeGreaterThan(2.0);
    // Camera receives drift slip lag signal
    expect(Math.abs(jeep.getCameraConfig().driftSlipDeg ?? 0)).toBeGreaterThan(6);

    // 4. Counter-steer smoothly (keep W + Space, release steer or steer opposite) -> front wheels turn toward slide velocity!
    const counterInput = makeJeepInput({ moveZ: 1, moveX: -1, jumpHeld: true, driftHeld: true });
    for (let i = 0; i < 12; i++) {
      jeep.fixedUpdate(1 / 60, counterInput, terrain, collision, []);
    }
    expect(jeep.getDriftState().steerAngleDeg).toBeGreaterThan(10);

    // 5. Release handbrake (only W) -> grip recovers smoothly back toward 0 slip
    for (let i = 0; i < 65; i++) {
      jeep.fixedUpdate(1 / 60, makeJeepInput({ moveZ: 1 }), terrain, collision, []);
    }
    expect(Math.abs(jeep.getDriftState().slipDeg)).toBeLessThan(4);
    expect(jeep.getDriftState().active).toBe(false);
  });

  it('uses distinct surface drift parameters across dirt, grass, mud, and wet ground', () => {
    expect(JEEP_DRIFT_CONFIG.surfaces.wet.latGrip).toBeLessThan(JEEP_DRIFT_CONFIG.surfaces.dirt.latGrip);
    expect(JEEP_DRIFT_CONFIG.surfaces.grass.latGrip).toBeLessThan(JEEP_DRIFT_CONFIG.surfaces.dirt.latGrip);
    expect(JEEP_DRIFT_CONFIG.surfaces.mud.drag).toBeGreaterThan(JEEP_DRIFT_CONFIG.surfaces.grass.drag);

    const terrain = new ForestTerrain(null, null);
    const collision = new CollisionWorld(1180, null, null, true);
    const jeep = new OffRoadJeep(null, null, terrain, null, null);

    // Deep wet rain surface triggers 'wet' drift profile
    terrain.setWeatherState(0.95, 0.9);
    jeep.restore({ x: 0, y: terrain.sampleHeight(0, 0), z: -12, yaw: 0 });
    jeep.fixedUpdate(1 / 60, makeJeepInput({ moveZ: 1 }), terrain, collision, []);
    expect(jeep.getDriftState().surface).toBe('wet');

    // Deep loose mud pile at (-14, 14) with dry weather triggers 'mud'
    terrain.setWeatherState(0, 0);
    jeep.restore({ x: -14, y: terrain.sampleHeight(-14, 14), z: 14, yaw: 0 });
    jeep.fixedUpdate(1 / 60, makeJeepInput({ moveZ: 1 }), terrain, collision, []);
    expect(jeep.getDriftState().surface).toBe('mud');
  });
});
