import { describe, expect, it } from 'vitest';
import { NullGraphicsDevice, Vec3 } from 'playcanvas';
import { ToonMaterialFactory } from '../src/core/toonMaterial';
import { WorkerPlayer } from '../src/vehicles/player';
import { CollisionWorld } from '../src/world/collisionWorld';
import type { TerrainSurface } from '../src/world/terrainTypes';
import type { ControlInput } from '../src/vehicles/types';
import {
  KEY_ACTION_LIST,
  applyBindingsToHint,
  applyKeyRebind,
  createDefaultKeyBindings,
} from '../src/input/keyBindings';

function createFlatTerrain(): TerrainSurface {
  return {
    worldSize: 200,
    halfSize: 100,
    cellSize: 1.5,
    sampleHeight: () => 0,
    sampleNormal: (_x: number, _z: number, out = new Vec3()) => out.set(0, 1, 0),
    sampleLooseDepth: () => 0,
    raycast: (_origin, _dir, _maxDist, outHit) => {
      const res = outHit ?? { hit: false, x: 0, y: 0, z: 0, normal: new Vec3(0, 1, 0) };
      res.hit = false;
      return res;
    },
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

function createMockGraphicsDevice() {
  return new NullGraphicsDevice();
}

function baseInput(overrides: Partial<ControlInput> = {}): ControlInput {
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

describe('Section 2: Natural walk, Shift-sprint, rebindable sprint, and articulated gait', () => {
  it('Acceptance 1: W walks (~1.6 m/s), Shift+W runs (~4.5 m/s), and Shift alone stays stationary', () => {
    const dev = createMockGraphicsDevice();
    const mats = new ToonMaterialFactory();
    const terrain = createFlatTerrain();
    const collision = new CollisionWorld(100);
    const player = new WorkerPlayer(dev, mats, terrain);
    player.placeAt(0, 0, 0, terrain);

    // 1. Shift alone (no directional input) -> stationary
    for (let i = 0; i < 60; i++) {
      player.fixedUpdate(1 / 60, baseInput({ sprintHeld: true }), terrain, collision, []);
    }
    expect(player.getTransform().speedKmh).toBeCloseTo(0, 2);

    // 2. W alone -> walks around 1.6 m/s (5.76 km/h)
    for (let i = 0; i < 120; i++) {
      player.fixedUpdate(1 / 60, baseInput({ moveZ: 1, sprintHeld: false }), terrain, collision, []);
    }
    const walkSpeedMs = player.getTransform().speedKmh / 3.6;
    expect(walkSpeedMs).toBeGreaterThan(1.4);
    expect(walkSpeedMs).toBeLessThan(1.8);

    // 3. Shift + W -> runs around 4.5 m/s (16.2 km/h)
    for (let i = 0; i < 120; i++) {
      player.fixedUpdate(1 / 60, baseInput({ moveZ: 1, sprintHeld: true }), terrain, collision, []);
    }
    const runSpeedMs = player.getTransform().speedKmh / 3.6;
    expect(runSpeedMs).toBeGreaterThan(4.2);
    expect(runSpeedMs).toBeLessThan(4.8);

    // 4. Small joystick push (magnitude 0.45 < 0.68, sprintHeld=false) walks <= 1.6 m/s
    for (let i = 0; i < 120; i++) {
      player.fixedUpdate(1 / 60, baseInput({ moveZ: 0.45, sprintHeld: false }), terrain, collision, []);
    }
    const joyWalkSpeedMs = player.getTransform().speedKmh / 3.6;
    expect(joyWalkSpeedMs).toBeGreaterThan(0.9);
    expect(joyWalkSpeedMs).toBeLessThanOrEqual(1.65);

    // 5. Full joystick push (magnitude 0.9 >= 0.68, sprintHeld=true) runs ~4.5 m/s
    for (let i = 0; i < 120; i++) {
      player.fixedUpdate(1 / 60, baseInput({ moveZ: 0.9, sprintHeld: true }), terrain, collision, []);
    }
    const joyRunSpeedMs = player.getTransform().speedKmh / 3.6;
    expect(joyRunSpeedMs).toBeGreaterThan(4.1);
  });

  it('keeps sprint rebindable and updates worker hints', () => {
    expect(KEY_ACTION_LIST.some((a) => a.id === 'sprint' && a.defaultCode === 'ShiftLeft')).toBe(true);
    const res = applyKeyRebind(createDefaultKeyBindings(), 'sprint', 'ControlLeft');
    expect(res.bindings.sprint).toBe('ControlLeft');
    const updatedHint = applyBindingsToHint('WASD/Joystick walk (Shift+move run)', res.bindings);
    expect(updatedHint).toContain('Ctrl+move run');
  });
});
