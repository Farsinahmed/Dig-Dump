import { describe, expect, it } from 'vitest';
import { Vec3 } from 'playcanvas';
import { CollisionWorld } from '../src/world/collisionWorld';
import type { TerrainSurface, RaycastHit } from '../src/world/terrainTypes';
import { OffRoadJeep } from '../src/vehicles/offRoadJeep';
import { MiningHaulTruck } from '../src/vehicles/miningHaulTruck';
import { WheelLoader } from '../src/vehicles/wheelLoader';
import { DirtBike } from '../src/vehicles/dirtBike';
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

/**
 * Steep synthetic ramp + convex ridge crest starting at z = 6m so every vehicle
 * starts on flat ground, hits the slope toe, climbs a 32% hill, and crosses a sharp crest.
 */
class RampAndCrestTerrain implements TerrainSurface {
  readonly worldSize = 400;
  readonly halfSize = 200;
  readonly cellSize = 2;

  sampleHeight(_x: number, z: number): number {
    if (z <= 6) return 0;
    if (z <= 26) return (z - 6) * 0.32;
    if (z <= 34) return 6.4 - (z - 26) * 0.25;
    return 4.4;
  }

  sampleNormal(x: number, z: number, out = new Vec3()): Vec3 {
    const eps = 0.5;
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

describe('Section 1: Non-sinking wheel & track slope physics across all 5 vehicles', () => {
  it('keeps every wheel and excavator track contact >= ground height up steep slopes and across ridge crests', () => {
    const terrain = new RampAndCrestTerrain();
    const collision = new CollisionWorld(terrain.halfSize - 6);

    // Add a low climbable rock sitting on the 32% slope at z=14 (terrain y=2.56)
    collision.addStaticObstacle({
      id: 'climb-rock-pad',
      kind: 'circle',
      x: 0,
      z: 14,
      radius: 1.4,
      minY: 1.8,
      maxY: 2.72,
      climbable: true,
      topY: 2.68,
    });

    const jeep = new OffRoadJeep(null, null, terrain, null, null);
    const truck = new MiningHaulTruck(null, null, terrain, null, null);
    truck.setLoadM3(40); // loaded with 40 m³ cargo sag!
    const loader = new WheelLoader(null, null, terrain, null, null);
    const bike = new DirtBike(null, null, terrain, null, null, new Vec3(-20, 0, -20));
    const excavator = new Excavator(null, null, terrain, null);

    const vehicles = [
      { name: 'jeep', v: jeep, x: 0, z: 2, steps: 240 },
      { name: 'haulTruck', v: truck, x: 10, z: 2, steps: 320 },
      { name: 'wheelLoader', v: loader, x: -10, z: 2, steps: 280 },
      { name: 'dirtBike', v: bike, x: 20, z: 2, steps: 220 },
      { name: 'excavator', v: excavator, x: -20, z: 2, steps: 420 },
    ];

    for (const item of vehicles) {
      item.v.restore({ x: item.x, y: 0, z: item.z, yaw: 0 });
      item.v.resetUpright(terrain);
      item.v.enter();

      let maxZ: number = item.z;
      for (let i = 0; i < item.steps; i++) {
        item.v.fixedUpdate(1 / 60, makeInput({ moveZ: 1 }), terrain, collision, []);
        item.v.updateVisuals();
        const tf = item.v.getTransform();
        if (tf.position.z > maxZ) maxZ = tf.position.z;

        const contacts = item.v.getGroundContacts?.() ?? [];
        expect(contacts.length).toBeGreaterThanOrEqual(2);
        for (const c of contacts) {
          const surfaceY = collision.sampleDriveSurfaceHeight(
            c.x,
            c.z,
            terrain.sampleHeight(c.x, c.z),
            tf.position.y,
            1.4,
          );
          expect(c.y).toBeGreaterThanOrEqual(surfaceY - 0.01);
        }
      }
      // Every vehicle climbs well up the 32% slope onto elevated ground
      expect(maxZ).toBeGreaterThan(12);
    }
  });

  it('pitches Jeep front-up first when front axle hits slope toe while rear stays on flat ground', () => {
    const terrain = new RampAndCrestTerrain();
    const collision = new CollisionWorld(terrain.halfSize - 6);
    const jeep = new OffRoadJeep(null, null, terrain, null, null);
    jeep.restore({ x: 0, y: 0, z: 4.8, yaw: 0 });
    jeep.resetUpright(terrain);
    jeep.enter();

    let sawNoseUpOnClimbStart = false;
    for (let i = 0; i < 60; i++) {
      jeep.fixedUpdate(1 / 60, makeInput({ moveZ: 1 }), terrain, collision, []);
      jeep.updateVisuals();
      const contacts = jeep.getGroundContacts();
      // Front wheels hit z > 6 while rear stays near z < 6 -> front contact > rear contact
      if (contacts[0].y > contacts[2].y + 0.15) {
        sawNoseUpOnClimbStart = true;
      }
      for (const c of contacts) {
        expect(c.y).toBeGreaterThanOrEqual(terrain.sampleHeight(c.x, c.z) - 0.005);
      }
    }
    expect(sawNoseUpOnClimbStart).toBe(true);
  });
});
