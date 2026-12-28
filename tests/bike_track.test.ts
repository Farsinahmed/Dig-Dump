import { describe, expect, it } from 'vitest';
import { Vec3 } from 'playcanvas';
import {
  BIKE_TRACK_HALF_WIDTH,
  BIKE_TRACK_TOTAL_LENGTH,
  getBikeAccessPathPolyline,
  getBikeTrackPointAtFraction,
  getBikeTrackPolyline,
  getBikeTrackStaticProps,
  sampleBikeTrack,
} from '../src/world/bikeTrackAndClimb';
import { ForestTerrain, sampleProceduralForest } from '../src/world/forestTerrain';
import { CollisionWorld } from '../src/world/collisionWorld';
import { buildFracturedRockGeometry } from '../src/world/rockGenerator';
import { DirtBike } from '../src/vehicles/dirtBike';
import type { BikeVariantId } from '../src/vehicles/bikeConfigs';
import type { ControlInput } from '../src/vehicles/types';

function makeInput(moveZ: number, moveX: number): ControlInput {
  return {
    moveX,
    moveZ,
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
  };
}

describe('Dirt Bike Track layout and full-lap rideability', () => {
  it('places loop outside quarry base, away from river, wide enough for two bikes, and diggable on soil', () => {
    const loop = getBikeTrackPolyline(1);
    const access = getBikeAccessPathPolyline(1);
    expect(loop.length).toBeGreaterThan(40);
    expect(access.length).toBeGreaterThan(10);
    expect(BIKE_TRACK_HALF_WIDTH * 2).toBeGreaterThanOrEqual(8.0);

    for (const pt of loop) {
      const distBase = Math.hypot(pt.x, pt.z);
      expect(distBase).toBeGreaterThan(46);
      const proc = sampleProceduralForest(pt.x, pt.z);
      expect(proc.riverDist).toBeGreaterThan(proc.riverHalfW + 8);
      expect(proc.diggable).toBe(true);
    }

    // Access path connects near quarry NE edge into track start smoothly
    expect(Math.hypot(access[0].x - 20, access[0].z + 10)).toBeLessThan(2);
    expect(sampleBikeTrack(loop[0].x, loop[0].z).onTrack).toBe(true);
    expect(BIKE_TRACK_TOTAL_LENGTH).toBeGreaterThan(250);
  });

  it('allows all three bikes (Scrambler, Trail, Motocross) to ride a complete lap without crashing or falling through', () => {
    const terrain = new ForestTerrain(null, null);
    const collision = new CollisionWorld(1180, null, null, true);

    const props = getBikeTrackStaticProps((x, z) => terrain.sampleHeight(x, z));
    for (const lg of props.logs) {
      const gy = terrain.sampleHeight(lg.x, lg.z);
      collision.addStaticObstacle({
        id: lg.id,
        kind: 'obb',
        x: lg.x,
        z: lg.z,
        halfWidth: lg.radius * 1.15,
        halfLength: lg.length * 0.5,
        yawRad: (lg.yawDeg * Math.PI) / 180,
        minY: gy - 0.4,
        maxY: gy + lg.crownAboveGround,
        climbable: true,
        topY: gy + lg.crownAboveGround,
      });
    }
    for (let i = 0; i < props.rocks.length; i++) {
      const rk = props.rocks[i];
      const gy = terrain.sampleHeight(rk.x, rk.z);
      const built = buildFracturedRockGeometry({
        kind: i % 2 === 0 ? 'flatSlab' : 'wideOutcrop',
        seed: 9100 + i * 31,
        scaleX: rk.sx,
        scaleY: rk.sy,
        scaleZ: rk.sz,
        mossAmount: 0.05,
        crackAmount: 0.85,
        detailLevel: 'low',
      });
      collision.addStaticObstacle(
        CollisionWorld.createRockObbObstacle(
          rk.id,
          rk.x,
          gy - 0.1 * rk.sy,
          rk.z,
          rk.yawDeg,
          0,
          0,
          1,
          1,
          1,
          built.profile,
        ),
      );
    }

    const variants: BikeVariantId[] = ['scrambler', 'trail', 'motocross'];
    const dt = 1 / 60;

    for (const variant of variants) {
      const startPt = getBikeTrackPointAtFraction(0.01);
      const bike = new DirtBike(null, null, terrain, null, null, new Vec3(-15, 0, -13));
      const startGroundY = terrain.sampleHeight(startPt.x, startPt.z);
      const startYaw = (Math.atan2(startPt.dirX, startPt.dirZ) * 180) / Math.PI;
      bike.restore({
        x: startPt.x,
        y: startGroundY,
        z: startPt.z,
        yaw: startYaw,
        extra: { variant, parkingBrake: false },
      });

      let targetFrac = 0.04;
      let passedQ1 = false;
      let passedQ2 = false;
      let passedQ3 = false;
      let completedLap = false;
      let airborneFrames = 0;
      let maxSpeedReached = 0;

      for (let step = 0; step < 3600; step++) {
        const tf = bike.getTransform();
        const tp = getBikeTrackPointAtFraction(targetFrac);
        const distToTarget = Math.hypot(tp.x - tf.position.x, tp.z - tf.position.z);
        if (distToTarget < 11) {
          targetFrac = (targetFrac + 0.03) % 1;
          if (targetFrac > 0.22 && targetFrac < 0.32) passedQ1 = true;
          if (targetFrac > 0.48 && targetFrac < 0.58) passedQ2 = true;
          if (targetFrac > 0.72 && targetFrac < 0.85) passedQ3 = true;
          if (passedQ1 && passedQ2 && passedQ3 && targetFrac >= 0.01 && targetFrac < 0.14) {
            completedLap = true;
            break;
          }
        }

        const tpNow = getBikeTrackPointAtFraction(targetFrac);
        const desiredYaw = Math.atan2(tpNow.x - tf.position.x, tpNow.z - tf.position.z);
        const curYaw = (tf.yaw * Math.PI) / 180;
        let err = desiredYaw - curYaw;
        while (err > Math.PI) err -= Math.PI * 2;
        while (err < -Math.PI) err += Math.PI * 2;

        // Modulate corner speed cleanly just like a rider banking through Turn 1 & Turn 2
        const sharpCorner = Math.abs(err) > 0.45;
        const throttle = sharpCorner ? 0.58 : 0.92;
        // Positive steer (+D = right) decreases yawDeg in DirtBike kinematics
        const steer = Math.max(-1, Math.min(1, -err * 2.2));

        bike.fixedUpdate(dt, makeInput(throttle, steer), terrain, collision, []);

        const after = bike.getTransform();
        const gY = terrain.sampleHeight(after.position.x, after.position.z);
        expect(after.position.y).toBeGreaterThanOrEqual(gY - 0.18);
        expect(bike.isCrashedDown()).toBe(false);
        if (after.position.y - gY > 0.28) {
          airborneFrames++;
        }
        maxSpeedReached = Math.max(maxSpeedReached, after.speedKmh);
      }

      expect(passedQ1).toBe(true);
      expect(passedQ2).toBe(true);
      expect(passedQ3).toBe(true);
      expect(completedLap).toBe(true);
      expect(airborneFrames).toBeGreaterThan(6); // actually launches off jumps cleanly
      expect(maxSpeedReached).toBeGreaterThan(35);
    }
  });
});
