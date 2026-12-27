import { describe, expect, it } from 'vitest';
import { Entity } from 'playcanvas';
import { ForestTerrain } from '../src/world/forestTerrain';
import { CollisionWorld } from '../src/world/collisionWorld';
import { CameraController, wrapAngleDeg } from '../src/core/cameraController';
import { Excavator } from '../src/vehicles/excavator';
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

describe('Section 1: Excavator Click-to-Work, Drive-to-Travel Cab Return & Smooth Track Motion', () => {
  it('Acceptance 1: clicks behind excavator, then presses W -> cancels job, preserves dirt, folds arm, swings cab to front (~1s), drives forward immediately, and eases camera behind after cab aligns', () => {
    const terrain = new ForestTerrain(null, null);
    const collision = new CollisionWorld(terrain.halfSize - 6);
    const ex = new Excavator(null, null, terrain, null);
    ex.restore({ x: 0, y: terrain.sampleHeight(0, 0), z: 0, yaw: 0, extra: { cabYaw: 0, bucketM3: 4.2 } });
    ex.enter();

    const cam = new CameraController(new Entity('ExTravelCam'));
    cam.update(1 / 60, ex.getCameraConfig(), terrain, 0);
    const startCamYaw = cam.getYawDeg();

    // 1. Click behind excavator (world yaw ~175 deg, behind +Z track forward) -> turns cab shortest way
    const rearRad = (175 * Math.PI) / 180;
    const tx = Math.sin(rearRad) * 6.0;
    const tz = Math.cos(rearRad) * 6.0;
    ex.setHoverTarget(tx, terrain.sampleHeight(tx, tz), tz, true, false, true);
    ex.handleAction(1 / 60, makeInput({ digJustPressed: true }), terrain, []);
    expect(ex.getJobState()).toBe('turning');

    // Step until cab swings behind (~175°) and starts reaching
    for (let i = 0; i < 120 && Math.abs(ex.getCabLocalYawDeg()) < 165; i++) {
      ex.fixedUpdate(1 / 60, makeInput(), terrain, collision, []);
      ex.handleAction(1 / 60, makeInput(), terrain, []);
      cam.update(1 / 60, ex.getCameraConfig(), terrain, ex.getTransform().speedKmh);
    }
    expect(Math.abs(ex.getCabLocalYawDeg())).toBeGreaterThan(165);
    expect(wrapAngleDeg(cam.getYawDeg() - startCamYaw)).toBeCloseTo(0, 2);

    const bucketBeforeDrive = ex.getBucketM3();
    expect(bucketBeforeDrive).toBeCloseTo(4.2, 3);
    const poseBeforeDrive = ex.getArmPoseAngles();
    const zStart = ex.getTransform().position.z;

    // 2. Press W (moveZ = +1): cancels job immediately, preserves dirt, drives forward along tracks (+Z) on frame 1!
    for (let i = 0; i < 6; i++) {
      ex.fixedUpdate(1 / 60, makeInput({ moveZ: 1 }), terrain, collision, []);
      ex.handleAction(1 / 60, makeInput({ moveZ: 1 }), terrain, []);
      cam.update(1 / 60, ex.getCameraConfig(), terrain, ex.getTransform().speedKmh);
    }
    expect(ex.getJobState()).toBe('idle');
    expect(ex.isTravelFoldActive()).toBe(true);
    expect(ex.isCabReturningToFront()).toBe(true);
    expect(ex.getBucketM3()).toBeCloseTo(4.2, 4);
    expect(ex.getTransform().position.z).toBeGreaterThan(zStart + 0.01);
    expect(ex.getCameraConfig().freezeAutoFollow).toBe(true);

    // 3. Continue driving for ~1.1s: cab eases smoothly back to 0° and arm folds into compact travel carry posture
    for (let i = 0; i < 66; i++) {
      ex.fixedUpdate(1 / 60, makeInput({ moveZ: 1 }), terrain, collision, []);
      ex.handleAction(1 / 60, makeInput({ moveZ: 1 }), terrain, []);
      cam.update(1 / 60, ex.getCameraConfig(), terrain, ex.getTransform().speedKmh);
    }
    expect(ex.isCabReturningToFront()).toBe(false);
    expect(Math.abs(ex.getCabLocalYawDeg())).toBeLessThan(1.0);
    expect(ex.getBucketM3()).toBeCloseTo(4.2, 4);

    // Travel fold lifts boom/tucks stick smoothly compared to dig reach
    const poseFolded = ex.getArmPoseAngles();
    expect(poseFolded.stickPitchDeg).toBeGreaterThan(poseBeforeDrive.stickPitchDeg * 0.7);
    expect(poseFolded.bucketCurlDeg).toBeGreaterThan(45);

    // 4. Turn tracks with A while driving: track turns smoothly regardless of cab, then camera eases behind front
    for (let i = 0; i < 45; i++) {
      ex.fixedUpdate(1 / 60, makeInput({ moveZ: 1, moveX: -1 }), terrain, collision, []);
      cam.update(1 / 60, ex.getCameraConfig(), terrain, ex.getTransform().speedKmh);
    }
    const newTrackYaw = ex.getTransform().yaw;
    expect(newTrackYaw).toBeGreaterThan(25);
    const camDiff = Math.abs(wrapAngleDeg(cam.getYawDeg() - (newTrackYaw + 180)));
    expect(camDiff).toBeLessThan(35);

    // 5. Manual camera drag overrides auto-follow cleanly even while driving
    cam.applyUserLook(95, 0, 0, true);
    cam.update(0.1, ex.getCameraConfig(), terrain, ex.getTransform().speedKmh);
    expect(cam.isAutoFollowPaused()).toBe(true);
  });

  it('smoothly accelerates and decelerates tracks with zero instant speed/turn snapping, moving strictly relative to tracks on W/S', () => {
    const terrain = new ForestTerrain(null, null);
    const collision = new CollisionWorld(terrain.halfSize - 6);
    const ex = new Excavator(null, null, terrain, null);
    ex.restore({ x: 0, y: terrain.sampleHeight(0, 0), z: 0, yaw: 90, extra: { cabYaw: -90 } });
    ex.enter();

    // First frame pressing W from rest must accelerate gradually (not snap to 6 m/s)
    ex.fixedUpdate(1 / 60, makeInput({ moveZ: 1 }), terrain, collision, []);
    expect(ex.getTransform().speedKmh).toBeGreaterThan(0.5);
    expect(ex.getTransform().speedKmh).toBeLessThan(4.5);
    // Track yaw is +90 (+X world) even while cab is at -90 (facing +Z world): W still drives +X!
    expect(ex.getTransform().position.x).toBeGreaterThan(0);

    // Smooth turning ramp on A/D press & release
    ex.fixedUpdate(1 / 60, makeInput({ moveX: 1 }), terrain, collision, []);
    const turn1 = Math.abs(ex.getTurnRateDegSec());
    expect(turn1).toBeGreaterThan(5);
    expect(turn1).toBeLessThan(45);

    // Release controls -> coasts smoothly down to 0
    for (let i = 0; i < 45; i++) {
      ex.fixedUpdate(1 / 60, makeInput(), terrain, collision, []);
    }
    expect(ex.getTransform().speedKmh).toBe(0);
    expect(ex.getTurnRateDegSec()).toBe(0);
  });
});
