import { describe, expect, it } from 'vitest';
import { Entity, Vec3, type Quat } from 'playcanvas';
import { CollisionWorld } from '../src/world/collisionWorld';
import type { RaycastHit, TerrainSurface } from '../src/world/terrainTypes';
import { OffRoadJeep } from '../src/vehicles/offRoadJeep';
import { MiningHaulTruck } from '../src/vehicles/miningHaulTruck';
import { WheelLoader } from '../src/vehicles/wheelLoader';
import { DirtBike } from '../src/vehicles/dirtBike';
import { Excavator } from '../src/vehicles/excavator';
import type { ControlInput, IVehicle } from '../src/vehicles/types';

function makeIdleInput(): ControlInput {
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
  };
}

class TiltedPlaneTerrain implements TerrainSurface {
  readonly worldSize = 400;
  readonly halfSize = 200;
  readonly cellSize = 2;

  constructor(
    private readonly gradX: number,
    private readonly gradZ: number,
  ) {}

  sampleHeight(x: number, z: number): number {
    return 4.0 + this.gradX * x + this.gradZ * z;
  }

  sampleNormal(_x: number, _z: number, out = new Vec3()): Vec3 {
    out.set(-this.gradX, 1, -this.gradZ).normalize();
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

type SlopeDir = 'rise_left' | 'rise_right' | 'rise_front' | 'rise_back';

const HEADINGS = [0, 90, 180, 270] as const;
const SLOPE_DIRS: readonly SlopeDir[] = ['rise_left', 'rise_right', 'rise_front', 'rise_back'];
const SLOPE_GRADE = 0.28; // ~15.6 degrees

function slopeGradientForHeading(
  headingDeg: number,
  dir: SlopeDir,
): { gradX: number; gradZ: number } {
  const rad = (headingDeg * Math.PI) / 180;
  const fwdX = Math.sin(rad);
  const fwdZ = Math.cos(rad);
  // PlayCanvas +X local axis when facing fwd=(sin h, cos h)
  const leftX = Math.cos(rad);
  const leftZ = -Math.sin(rad);
  switch (dir) {
    case 'rise_left':
      return { gradX: leftX * SLOPE_GRADE, gradZ: leftZ * SLOPE_GRADE };
    case 'rise_right':
      return { gradX: -leftX * SLOPE_GRADE, gradZ: -leftZ * SLOPE_GRADE };
    case 'rise_front':
      return { gradX: fwdX * SLOPE_GRADE, gradZ: fwdZ * SLOPE_GRADE };
    case 'rise_back':
      return { gradX: -fwdX * SLOPE_GRADE, gradZ: -fwdZ * SLOPE_GRADE };
  }
}

function getBodyPivotRotation(vehicle: IVehicle): Quat {
  const ent = (vehicle as unknown as { entity: Entity }).entity;
  const pivot = (ent.children[0] as Entity | undefined) ?? ent;
  return pivot.getRotation();
}

const LOCAL_LEFT = new Vec3(1, 0, 0);
const LOCAL_FRONT = new Vec3(0, 0, 1);
const LOCAL_UP = new Vec3(0, 1, 0);

describe('Section 1: Vehicle slope orientation & tyre grounding across headings 0/90/180/270', () => {
  const multiWheelFactories: Array<{
    name: string;
    create: (t: TerrainSurface) => IVehicle;
  }> = [
    { name: 'OffRoadJeep', create: (t) => new OffRoadJeep(null, null, t, null, null) },
    { name: 'MiningHaulTruck', create: (t) => new MiningHaulTruck(null, null, t, null, null) },
    { name: 'WheelLoader', create: (t) => new WheelLoader(null, null, t, null, null) },
    { name: 'Excavator', create: (t) => new Excavator(null, null, t, null) },
  ];

  for (const factory of multiWheelFactories) {
    it(`${factory.name} leans with the slope normal and seats every tyre/track on ground for left/right/front/back slopes at 0/90/180/270 deg`, () => {
      for (const heading of HEADINGS) {
        for (const dir of SLOPE_DIRS) {
          const { gradX, gradZ } = slopeGradientForHeading(heading, dir);
          const terrain = new TiltedPlaneTerrain(gradX, gradZ);
          const collision = new CollisionWorld(terrain.halfSize - 6);
          const v = factory.create(terrain);

          v.restore({ x: 0, y: terrain.sampleHeight(0, 0), z: 0, yaw: heading });
          v.resetUpright(terrain);
          v.toggleParkingBrake?.();

          const input = makeIdleInput();
          for (let s = 0; s < 90; s++) {
            v.fixedUpdate(1 / 60, input, terrain, collision, []);
            v.updateVisuals(1 / 60);
          }

          const rot = getBodyPivotRotation(v);
          const bodyUp = new Vec3();
          const bodyLeft = new Vec3();
          const bodyFwd = new Vec3();
          rot.transformVector(LOCAL_UP, bodyUp);
          rot.transformVector(LOCAL_LEFT, bodyLeft); // PlayCanvas +X = driver left when facing +Z
          rot.transformVector(LOCAL_FRONT, bodyFwd); // +Z = vehicle nose forward

          const surfNormal = terrain.sampleNormal(0, 0);
          expect(
            bodyUp.dot(surfNormal),
            `${factory.name} h=${heading} dir=${dir} bodyUp=${bodyUp.toString()} normal=${surfNormal.toString()}`,
          ).toBeGreaterThan(0.992);

          if (dir === 'rise_left') {
            expect(bodyLeft.y).toBeGreaterThan(0.2);
          } else if (dir === 'rise_right') {
            expect(bodyLeft.y).toBeLessThan(-0.2);
          } else if (dir === 'rise_front') {
            expect(bodyFwd.y).toBeGreaterThan(0.2);
          } else if (dir === 'rise_back') {
            expect(bodyFwd.y).toBeLessThan(-0.2);
          }

          const contacts = v.getGroundContacts?.() ?? [];
          expect(contacts.length).toBeGreaterThanOrEqual(4);
          for (const c of contacts) {
            const gy = terrain.sampleHeight(c.x, c.z);
            expect(
              c.y,
              `${factory.name} h=${heading} dir=${dir} contact below ground`,
            ).toBeGreaterThanOrEqual(gy - 0.015);
            expect(
              c.y,
              `${factory.name} h=${heading} dir=${dir} contact floating above ground`,
            ).toBeLessThanOrEqual(gy + 0.025);
          }
        }
      }
    });
  }

  it('DirtBike pitches properly on front/back slopes and seats both wheels on ground at 0/90/180/270 deg', () => {
    for (const heading of HEADINGS) {
      for (const dir of ['rise_front', 'rise_back'] as const) {
        const { gradX, gradZ } = slopeGradientForHeading(heading, dir);
        const terrain = new TiltedPlaneTerrain(gradX, gradZ);
        const collision = new CollisionWorld(terrain.halfSize - 6);
        const bike = new DirtBike(null, null, terrain, null, null, new Vec3(0, 4, 0));
        bike.restore({ x: 0, y: terrain.sampleHeight(0, 0), z: 0, yaw: heading });
        bike.resetUpright(terrain);
        bike.toggleParkingBrake();

        const input = makeIdleInput();
        for (let s = 0; s < 60; s++) {
          bike.fixedUpdate(1 / 60, input, terrain, collision, []);
          bike.updateVisuals();
        }

        const rot = getBodyPivotRotation(bike);
        const bodyFwd = new Vec3();
        rot.transformVector(LOCAL_FRONT, bodyFwd);
        if (dir === 'rise_front') {
          expect(bodyFwd.y).toBeGreaterThan(0.2);
        } else {
          expect(bodyFwd.y).toBeLessThan(-0.2);
        }

        const contacts = bike.getGroundContacts();
        expect(contacts.length).toBe(2);
        for (const c of contacts) {
          const gy = terrain.sampleHeight(c.x, c.z);
          expect(c.y).toBeGreaterThanOrEqual(gy - 0.015);
          expect(c.y).toBeLessThanOrEqual(gy + 0.025);
        }
      }
    }
  });
});
