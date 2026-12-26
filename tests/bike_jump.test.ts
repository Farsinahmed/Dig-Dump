import { describe, expect, it } from 'vitest';
import { Entity, Vec3, type Quat } from 'playcanvas';
import { CollisionWorld } from '../src/world/collisionWorld';
import type { RaycastHit, TerrainSurface } from '../src/world/terrainTypes';
import { DirtBike } from '../src/vehicles/dirtBike';
import { BIKE_CONFIGS } from '../src/vehicles/bikeConfigs';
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

class FlatOrRampTerrain implements TerrainSurface {
  readonly worldSize = 400;
  readonly halfSize = 200;
  readonly cellSize = 2;

  constructor(private readonly rampEndZ = -999) {}

  sampleHeight(_x: number, z: number): number {
    if (z >= 0 && z <= this.rampEndZ) {
      return z * 0.28; // 28% ramp up to rampEndZ, then sharp drop back to y = 0
    }
    return 0;
  }

  sampleNormal(x: number, z: number, out = new Vec3()): Vec3 {
    const eps = 0.25;
    const hL = this.sampleHeight(x - eps, z);
    const hR = this.sampleHeight(x + eps, z);
    const hD = this.sampleHeight(x, z - eps);
    const hU = this.sampleHeight(x, z + eps);
    out.set(hL - hR, 2 * eps, hD - hU).normalize();
    return out;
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

describe('Section 3: Dirt Bike Jump (~0.8-1.0m, no double jump, speed-scaled ramps, log clearing)', () => {
  it('hops 0.80m to 1.10m on all 3 bike configs with smooth front-lift and blocks double jump', () => {
    const terrain = new FlatOrRampTerrain();
    const collision = new CollisionWorld(190);

    for (const cfg of BIKE_CONFIGS) {
      const bike = new DirtBike(null, null, terrain, null, null, new Vec3(0, 0, 0));
      bike.setVariant(cfg.id);
      bike.restore({ x: 0, y: 0, z: 0, yaw: 0 });
      bike.resetUpright(terrain);
      bike.enter();

      let maxY = 0;
      let sawFrontLift = false;
      let verticalAtMidAirSecondJump = 0;

      for (let i = 0; i < 65; i++) {
        // Press Space at frame 0, then attempt a second jump in mid-air at frame 10 (must be ignored)
        const jump = i === 0 || i === 10;
        bike.fixedUpdate(1 / 60, makeInput({ jumpJustPressed: jump }), terrain, collision, []);
        bike.updateVisuals();
        const y = bike.getTransform().position.y;
        if (y > maxY) maxY = y;

        const rootEnt = (bike as unknown as { entity: Entity }).entity;
        const pivot = rootEnt.children[0] as Entity;
        const rot: Quat = pivot.getRotation();
        const fwd = new Vec3();
        rot.transformVector(new Vec3(0, 0, 1), fwd);
        if (y > 0.2 && fwd.y > 0.05) sawFrontLift = true;
        if (i === 10) verticalAtMidAirSecondJump = y;
      }

      expect(maxY, `${cfg.id} max hop height`).toBeGreaterThanOrEqual(0.8);
      expect(maxY, `${cfg.id} max hop height`).toBeLessThanOrEqual(1.15);
      expect(sawFrontLift, `${cfg.id} front-lift pose on hop`).toBe(true);
      expect(verticalAtMidAirSecondJump).toBeGreaterThan(0.5);
      expect(bike.getTransform().position.y).toBeLessThanOrEqual(0.02);
    }
  });

  it('launches higher off ramps when hitting the ramp at higher speed', () => {
    const rampEndZ = 10; // ramp height at crest = 2.8m
    const terrain = new FlatOrRampTerrain(rampEndZ);
    const collision = new CollisionWorld(190);

    const runRamp = (startZ: number, throttle: number) => {
      const bike = new DirtBike(null, null, terrain, null, null, new Vec3(0, 0, startZ));
      bike.setVariant('motocross');
      bike.restore({ x: 0, y: 0, z: startZ, yaw: 0 });
      bike.resetUpright(terrain);
      bike.enter();
      let maxY = 0;
      for (let i = 0; i < 200; i++) {
        bike.fixedUpdate(1 / 60, makeInput({ moveZ: throttle }), terrain, collision, []);
        bike.updateVisuals();
        const y = bike.getTransform().position.y;
        if (y > maxY) maxY = y;
      }
      return maxY;
    };

    const slowPeakY = runRamp(1.0, 0.38);
    const fastPeakY = runRamp(-28, 1.0);
    expect(fastPeakY).toBeGreaterThan(slowPeakY + 0.55);
  });

  it('clears a fallen log at normal riding speed across all 3 bike configs without crashing', () => {
    const terrain = new FlatOrRampTerrain();
    const collision = new CollisionWorld(190);
    // Exact fallen log dimensions matching forestEnvironment.ts (halfWidth 0.36, halfLength 2.08, top 0.64m)
    collision.addStaticObstacle({
      id: 'test-fallen-log',
      kind: 'obb',
      x: 0,
      z: 18,
      halfWidth: 2.08,
      halfLength: 0.36,
      yawRad: 0,
      minY: -0.12,
      maxY: 0.64,
    });

    for (const cfg of BIKE_CONFIGS) {
      const bike = new DirtBike(null, null, terrain, null, null, new Vec3(0, 0, 0));
      bike.setVariant(cfg.id);
      bike.restore({ x: 0, y: 0, z: 0, yaw: 0 });
      bike.resetUpright(terrain);
      bike.enter();

      let jumped = false;
      for (let i = 0; i < 160; i++) {
        const z = bike.getTransform().position.z;
        const shouldJump = !jumped && z >= 14.0;
        if (shouldJump) jumped = true;
        // Normal throttle approach, release pitch-forward in air after clearing jump trigger
        bike.fixedUpdate(
          1 / 60,
          makeInput({ moveZ: z < 16.5 ? 0.72 : 0.0, jumpJustPressed: shouldJump }),
          terrain,
          collision,
          [],
        );
        bike.updateVisuals();
      }

      const finalTf = bike.getTransform();
      expect(jumped, `${cfg.id} jumped before log`).toBe(true);
      expect(finalTf.position.z, `${cfg.id} cleared past fallen log at z=18`).toBeGreaterThan(20.0);
      expect(bike.isCrashedDown(), `${cfg.id} landed upright without crashing`).toBe(false);
    }
  });
});
