import { describe, expect, it } from 'vitest';
import { Entity, Vec3 } from 'playcanvas';
import { CameraController, wrapAngleDeg } from '../src/core/cameraController';
import { DEFAULT_CELL_SIZE, TerrainField } from '../src/world/terrain';
import { CollisionWorld, type DynamicVehicleCollider } from '../src/world/collisionWorld';
import type { CameraTargetConfig } from '../src/vehicles/types';

function makeCamCfg(overrides: Partial<CameraTargetConfig> = {}): CameraTargetConfig {
  return {
    target: new Vec3(0, 1.5, 0),
    distance: 11,
    height: 1.4,
    pitchDeg: 18,
    fovBoost: 5,
    speedPullback: 1,
    followYawDeg: 0,
    signedSpeedMs: 0,
    throttleInput: 0,
    steerInput: 0,
    mode: 'vehicle',
    freezeAutoFollow: false,
    isRotatingCab: false,
    ...overrides,
  };
}

describe('CameraController chase, reverse, orbit pause & anti-clipping', () => {
  it('follows turning vehicles via shortest angle across ±180° without spinning 360°', () => {
    const terrain = new TerrainField({ cellSize: DEFAULT_CELL_SIZE });
    const camEntity = new Entity('TestCam');
    const cam = new CameraController(camEntity);

    // Target facing +10° -> behind camera starts at -170°
    cam.update(0.016, makeCamCfg({ followYawDeg: 10, signedSpeedMs: 8 }), terrain, 28);
    expect(cam.getYawDeg()).toBeCloseTo(-170, 1);

    // Turn smoothly left across ±180° to -10° (behind = +170°): shortest delta is -20°, NOT +340°!
    const samples: number[] = [];
    for (let i = 0; i < 30; i++) {
      cam.update(1 / 30, makeCamCfg({ followYawDeg: -10, signedSpeedMs: 8 }), terrain, 28);
      samples.push(cam.getYawDeg());
    }
    // Never swings through 0° (opposite side of vehicle)
    for (const s of samples) {
      expect(Math.abs(s)).toBeGreaterThan(150);
    }
    expect(wrapAngleDeg(cam.getYawDeg())).toBeCloseTo(170, 0);
  });

  it('swings smoothly in reverse direction after ~1s continuous reverse and swings back when driving forward', () => {
    const terrain = new TerrainField({ cellSize: DEFAULT_CELL_SIZE });
    const cam = new CameraController(new Entity('TestCam'));

    cam.update(0.016, makeCamCfg({ followYawDeg: 0, signedSpeedMs: 0 }), terrain, 0);
    expect(cam.getYawDeg()).toBeCloseTo(-180, 1);
    expect(cam.isReverseCameraActive()).toBe(false);

    // Reverse for 0.8s: should still be trailing behind before ~1s threshold
    for (let i = 0; i < 48; i++) {
      cam.update(1 / 60, makeCamCfg({ followYawDeg: 0, signedSpeedMs: -4, throttleInput: -1 }), terrain, 14.4);
    }
    expect(cam.isReverseCameraActive()).toBe(false);

    // Exceed 1s reverse and continue -> flips active and swings toward yaw 0° (direction of travel)
    for (let i = 0; i < 90; i++) {
      cam.update(1 / 60, makeCamCfg({ followYawDeg: 0, signedSpeedMs: -4, throttleInput: -1 }), terrain, 14.4);
    }
    expect(cam.isReverseCameraActive()).toBe(true);
    expect(Math.abs(cam.getYawDeg())).toBeLessThan(20);

    // Drive forward again -> immediately cancels reverse view and swings smoothly back behind (~±180°)
    for (let i = 0; i < 90; i++) {
      cam.update(1 / 60, makeCamCfg({ followYawDeg: 0, signedSpeedMs: 6, throttleInput: 1 }), terrain, 21.6);
    }
    expect(cam.isReverseCameraActive()).toBe(false);
    expect(Math.abs(cam.getYawDeg())).toBeGreaterThan(165);
  });

  it('holds steady on foot when walking toward camera and rotates weakly while strafing', () => {
    const terrain = new TerrainField({ cellSize: DEFAULT_CELL_SIZE });
    const cam = new CameraController(new Entity('TestCam'));

    // Initialize camera behind player facing +Z (camYaw = -180, camLook = 0)
    cam.update(0.016, makeCamCfg({ mode: 'player', followYawDeg: 0 }), terrain, 0);
    const startYaw = cam.getYawDeg();

    // Walking toward the camera (facing 180°, throttle -1): ZERO auto-rotate!
    for (let i = 0; i < 60; i++) {
      cam.update(
        1 / 60,
        makeCamCfg({ mode: 'player', followYawDeg: 180, signedSpeedMs: 6.5, throttleInput: -1 }),
        terrain,
        23.4,
      );
    }
    expect(wrapAngleDeg(cam.getYawDeg() - startYaw)).toBeCloseTo(0, 3);

    // Pure strafe (facing +90°, steer +1, throttle 0): weak gradual turn (well under 40° after 0.5s)
    for (let i = 0; i < 30; i++) {
      cam.update(
        1 / 60,
        makeCamCfg({ mode: 'player', followYawDeg: 90, signedSpeedMs: 6.5, steerInput: 1, throttleInput: 0 }),
        terrain,
        23.4,
      );
    }
    const strafeDelta = Math.abs(wrapAngleDeg(cam.getYawDeg() - startYaw));
    expect(strafeDelta).toBeGreaterThan(2);
    expect(strafeDelta).toBeLessThan(28);
  });

  it('follows Excavator cab rotation cleanly, holds still during automatic JCB cycle, and pauses 2s after manual orbit release', () => {
    const terrain = new TerrainField({ cellSize: DEFAULT_CELL_SIZE });
    const cam = new CameraController(new Entity('TestCam'));

    cam.update(0.016, makeCamCfg({ mode: 'excavator', followYawDeg: 0 }), terrain, 0);
    const baseYaw = cam.getYawDeg();

    // Freeze during automatic JCB dig/swing/tip: even if cab slews +75°, camera holds still
    for (let i = 0; i < 60; i++) {
      cam.update(
        1 / 60,
        makeCamCfg({
          mode: 'excavator',
          followYawDeg: 75,
          freezeAutoFollow: true,
          isRotatingCab: true,
        }),
        terrain,
        0,
      );
    }
    expect(wrapAngleDeg(cam.getYawDeg() - baseYaw)).toBeCloseTo(0, 3);

    // Manual orbit drag pauses auto-follow until ~2s after release
    cam.applyUserLook(120, 0, 0, true);
    cam.update(0.5, makeCamCfg({ mode: 'vehicle', followYawDeg: 90, signedSpeedMs: 10 }), terrain, 36);
    expect(cam.isAutoFollowPaused()).toBe(true);
    const orbitedYaw = cam.getYawDeg();

    // Release drag and drive for 1.0s: STILL paused!
    cam.applyUserLook(0, 0, 0, false);
    for (let i = 0; i < 60; i++) {
      cam.update(1 / 60, makeCamCfg({ mode: 'vehicle', followYawDeg: 90, signedSpeedMs: 10 }), terrain, 36);
    }
    expect(cam.isAutoFollowPaused()).toBe(true);
    expect(wrapAngleDeg(cam.getYawDeg() - orbitedYaw)).toBeCloseTo(0, 2);

    // Step past 2.0s while moving -> resumes smoothly!
    for (let i = 0; i < 120; i++) {
      cam.update(1 / 60, makeCamCfg({ mode: 'vehicle', followYawDeg: 90, signedSpeedMs: 10 }), terrain, 36);
    }
    expect(cam.isAutoFollowPaused()).toBe(false);
    // Reset camera ('C') swings immediately behind target
    cam.resetBehindTarget(90, 18);
    for (let i = 0; i < 35; i++) {
      cam.update(1 / 60, makeCamCfg({ mode: 'vehicle', followYawDeg: 90, signedSpeedMs: 0 }), terrain, 0);
    }
    expect(wrapAngleDeg(cam.getYawDeg())).toBeCloseTo(-90, 0);
  });

  it('clips camera ray cleanly before vehicles and tall static obstacles (trees/rocks)', () => {
    const terrain = new TerrainField({ cellSize: DEFAULT_CELL_SIZE });
    const collision = new CollisionWorld(56.5);
    collision.addStaticObstacle({
      id: 'tree-trunk',
      kind: 'circle',
      x: 0,
      z: -6,
      radius: 1.0,
      minY: 0,
      maxY: 7.0,
    });
    const blockerVehicle: DynamicVehicleCollider[] = [
      {
        id: 'haulTruck',
        footprint: { kind: 'obb', x: 5, z: -5, halfWidth: 1.5, halfLength: 2.5, yawRad: 0 },
        minY: 0,
        maxY: 3.0,
        tag: 'truck-cab',
      },
    ];

    const tTree = collision.sampleCameraRayClearT(0, 2, 0, 0, 3.5, -12, terrain, [], 'player');
    expect(tTree).toBeLessThan(0.55);

    const tVeh = collision.sampleCameraRayClearT(5, 2, 0, 5, 2.5, -11, terrain, blockerVehicle, 'player');
    expect(tVeh).toBeLessThan(0.45);
  });
});
