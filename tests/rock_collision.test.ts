import { describe, expect, it } from 'vitest';
import { Vec3 } from 'playcanvas';
import { CollisionWorld } from '../src/world/collisionWorld';
import { buildFracturedRockGeometry } from '../src/world/rockGenerator';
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

class SlopeRockTestTerrain implements TerrainSurface {
  readonly worldSize = 400;
  readonly halfSize = 200;
  readonly cellSize = 2;

  sampleHeight(_x: number, z: number): number {
    if (z <= 5) return 0;
    return Math.min(4.5, (z - 5) * 0.25);
  }
  sampleNormal(_x: number, z: number, out = new Vec3()): Vec3 {
    if (z <= 5 || z >= 23) return out.set(0, 1, 0);
    const len = Math.hypot(0.25, 1);
    return out.set(0, 1 / len, -0.25 / len);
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

describe('Section 2: Displaced-mesh rock colliders and unified ground query', () => {
  it('matches final displaced, scaled, and rotated rock geometry within 10 cm and returns rock surface normals', () => {
    const terrain = new SlopeRockTestTerrain();
    const world = new CollisionWorld(150);

    const slab = buildFracturedRockGeometry({
      kind: 'flatSlab',
      seed: 9101,
      scaleX: 2.2,
      scaleY: 1.25,
      scaleZ: 1.8,
      crackAmount: 0.85,
    });

    const yawDeg = 37;
    const scaleX = 1.25;
    const scaleY = 1.15;
    const scaleZ = 1.2;
    const originX = 12;
    const originY = -0.15;
    const originZ = 2;

    const obs = CollisionWorld.createRockObbObstacle(
      'test-slab',
      originX,
      originY,
      originZ,
      yawDeg,
      0,
      0,
      scaleX,
      scaleY,
      scaleZ,
      slab.profile,
      true,
    );
    world.addStaticObstacle(obs);

    // Query near center of rotated rock and verify surface matches mesh height within < 10 cm & returns normal
    const hit = world.queryGroundSurface(terrain, originX, originZ, 0, 1.2);
    expect(hit.kind).toBe('rock');
    expect(hit.height).toBeGreaterThan(0.2);
    expect(hit.normal.length()).toBeCloseTo(1, 3);

    // Check exact displaced mesh triangle height at several rotated query points (must match within < 10 cm)
    const pos = slab.geometry.positions!;
    const idx = slab.geometry.indices!;
    const cosY = Math.cos((yawDeg * Math.PI) / 180);
    const sinY = Math.sin((yawDeg * Math.PI) / 180);

    const exactTriHeightAt = (qx: number, qz: number): number => {
      let best = -Infinity;
      for (let t = 0; t < idx.length; t += 3) {
        const pts: [number, number, number][] = [];
        for (let k = 0; k < 3; k++) {
          const vi = idx[t + k] * 3;
          const lx = pos[vi] * scaleX;
          const ly = pos[vi + 1] * scaleY;
          const lz = pos[vi + 2] * scaleZ;
          pts.push([
            originX + lx * cosY + lz * sinY,
            originY + ly,
            originZ - lx * sinY + lz * cosY,
          ]);
        }
        const [[ax, ay, az], [bx, by, bz], [cx, cy, cz]] = pts;
        const v0x = cx - ax;
        const v0z = cz - az;
        const v1x = bx - ax;
        const v1z = bz - az;
        const v2x = qx - ax;
        const v2z = qz - az;
        const d00 = v0x * v0x + v0z * v0z;
        const d01 = v0x * v1x + v0z * v1z;
        const d02 = v0x * v2x + v0z * v2z;
        const d11 = v1x * v1x + v1z * v1z;
        const d12 = v1x * v2x + v1z * v2z;
        const denom = d00 * d11 - d01 * d01;
        if (Math.abs(denom) < 1e-8) continue;
        const u = (d11 * d02 - d01 * d12) / denom;
        const v = (d00 * d12 - d01 * d02) / denom;
        if (u >= -0.005 && v >= -0.005 && u + v <= 1.005) {
          const h = ay * (1 - u - v) + by * v + cy * u;
          if (h > best) best = h;
        }
      }
      return best;
    };

    for (const [qx, qz] of [
      [originX, originZ],
      [originX + 0.7, originZ - 0.5],
      [originX - 0.6, originZ + 0.8],
    ]) {
      const qHit = world.queryGroundSurface(terrain, qx, qz, 0, 1.2);
      const exactY = exactTriHeightAt(qx, qz);
      expect(exactY).toBeGreaterThan(-10);
      expect(Math.abs(qHit.height - exactY)).toBeLessThan(0.1);
    }

    // Outside the rotated irregular rock boundary (empty air past rotated corner), no phantom block!
    const outsideHit = world.queryGroundSurface(terrain, originX + 5.5, originZ + 5.5, 0, 1.2);
    expect(outsideHit.kind).toBe('terrain');
    expect(outsideHit.height).toBeCloseTo(terrain.sampleHeight(originX + 5.5, originZ + 5.5), 3);
  });

  it('blocks tall fractured walls with glancing slide while letting every vehicle climb slopes and rocks with zero wheel sink', () => {
    const terrain = new SlopeRockTestTerrain();
    const world = new CollisionWorld(150);

    // Tall un-climbable boulder wall at (30, 8)
    const wallRock = buildFracturedRockGeometry({
      kind: 'tallColumn',
      seed: 9202,
      scaleX: 1.8,
      scaleY: 2.6,
      scaleZ: 1.6,
    });
    const wallObs = CollisionWorld.createRockObbObstacle(
      'tall-quarry-rock',
      30,
      terrain.sampleHeight(30, 8) - 0.2,
      8,
      22,
      0,
      0,
      1,
      1,
      1,
      wallRock.profile,
      false,
    );
    world.addStaticObstacle(wallObs);

    // Glancing contact slides past without sticking
    const graze = world.resolveSweptCircleMotion(28.0, 2, 28.1, 13, 0.9, 0.05, 10, [], 'dirtBike', 0, 1.7, {
      vehicleY: 0,
      maxStepM: 1.3,
    });
    expect(graze.z).toBeGreaterThan(10.5);

    // Low/medium driveable rock outcrops along test lanes (10m spacing)
    const stepSlab = buildFracturedRockGeometry({
      kind: 'flatSlab',
      seed: 9303,
      scaleX: 2.0,
      scaleY: 0.45,
      scaleZ: 2.0,
    });
    const lanes = [
      { v: new OffRoadJeep(null, null, terrain, null, null), x: 0 },
      { v: new MiningHaulTruck(null, null, terrain, null, null), x: -16 },
      { v: new WheelLoader(null, null, terrain, null, null), x: -32 },
      { v: new DirtBike(null, null, terrain, null, null, new Vec3(40, 0, -20)), x: 16 },
      { v: new Excavator(null, null, terrain, null), x: -48 },
    ];
    for (const lane of lanes) {
      const rockY = terrain.sampleHeight(lane.x, 12) - 0.12;
      world.addStaticObstacle(
        CollisionWorld.createRockObbObstacle(
          `lane-rock-${lane.x}`,
          lane.x,
          rockY,
          12,
          25,
          0,
          0,
          1.1,
          1.0,
          1.1,
          stepSlab.profile,
          true,
        ),
      );
      lane.v.restore({ x: lane.x, y: 0, z: 2, yaw: 0 });
      lane.v.resetUpright(terrain);
      lane.v.enter();

      let maxZ = 2;
      let sawElevatedRockWheel = false;
      for (let i = 0; i < 320; i++) {
        lane.v.fixedUpdate(1 / 60, makeInput({ moveZ: 1 }), terrain, world, []);
        lane.v.updateVisuals();
        const tf = lane.v.getTransform();
        if (tf.position.z > maxZ) maxZ = tf.position.z;

        const contacts = lane.v.getGroundContacts?.() ?? [];
        for (const c of contacts) {
          const surface = world.queryGroundSurface(terrain, c.x, c.z, tf.position.y, 1.4);
          expect(c.y).toBeGreaterThanOrEqual(surface.height - 0.01);
          if (surface.kind === 'rock') {
            sawElevatedRockWheel = true;
          }
        }
      }
      expect(maxZ).toBeGreaterThan(15);
      expect(sawElevatedRockWheel).toBe(true);
    }
  });
});
