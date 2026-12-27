import { describe, expect, it } from 'vitest';
import {
  OFFROAD_CLIMB_HALF_WIDTH,
  OFFROAD_SUMMIT_CENTER,
  getOffRoadClimbPointAtFraction,
  getOffRoadClimbStaticProps,
  sampleOffRoadClimb,
} from '../src/world/bikeTrackAndClimb';
import {
  FOREST_CHUNK_CELLS,
  FOREST_CHUNK_WORLD,
  FOREST_HALF_SIZE,
  ForestTerrain,
  sampleProceduralForest,
} from '../src/world/forestTerrain';
import { CollisionWorld } from '../src/world/collisionWorld';
import { buildFracturedRockGeometry } from '../src/world/rockGenerator';
import { OffRoadJeep } from '../src/vehicles/offRoadJeep';
import { WheelLoader } from '../src/vehicles/wheelLoader';
import { Excavator } from '../src/vehicles/excavator';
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

function buildClimbCollision(terrain: ForestTerrain): CollisionWorld {
  const collision = new CollisionWorld(1180, null, null, true);
  const props = getOffRoadClimbStaticProps();

  for (const rt of props.roots) {
    const gy = terrain.sampleHeight(rt.x, rt.z);
    collision.addStaticObstacle({
      id: rt.id,
      kind: 'obb',
      x: rt.x,
      z: rt.z,
      halfWidth: rt.radius * 1.15,
      halfLength: rt.length * 0.5,
      yawRad: (rt.yawDeg * Math.PI) / 180,
      minY: gy - 0.35,
      maxY: gy + rt.crownAboveGround,
      climbable: true,
      topY: gy + rt.crownAboveGround,
    });
  }

  for (let i = 0; i < props.rocks.length; i++) {
    const rk = props.rocks[i];
    const gy = terrain.sampleHeight(rk.x, rk.z);
    const built = buildFracturedRockGeometry({
      kind: rk.kind,
      seed: 9700 + i * 37,
      scaleX: rk.sx,
      scaleY: rk.sy,
      scaleZ: rk.sz,
      mossAmount: rk.isLedge ? 0.08 : 0.14,
      crackAmount: 0.88,
      detailLevel: 'low',
    });
    collision.addStaticObstacle(
      CollisionWorld.createRockObbObstacle(
        rk.id,
        rk.x,
        gy - 0.08 * rk.sy,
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
  return collision;
}

describe('South off-road slope climb', () => {
  it('replaces the former steep wall with 18-25 deg pitches, switchbacks, ruts, mud patch, and flat rest spots', () => {
    expect(OFFROAD_CLIMB_HALF_WIDTH).toBeGreaterThanOrEqual(4.2);

    const climbGrades: number[] = [];
    let maxPitchDeg = 0;
    let foundMudPatch = false;
    let foundRuts = false;

    const samples = 80;
    let prevPt = getOffRoadClimbPointAtFraction(0);
    let prevH = sampleProceduralForest(prevPt.x, prevPt.z).base;

    for (let i = 1; i <= samples; i++) {
      const f = i / samples;
      const pt = getOffRoadClimbPointAtFraction(f);
      const s = sampleProceduralForest(pt.x, pt.z);
      const ds = Math.hypot(pt.x - prevPt.x, pt.z - prevPt.z);
      const dy = s.base - prevH;
      const angleDeg = (Math.atan2(Math.abs(dy), Math.max(0.1, ds)) * 180) / Math.PI;
      maxPitchDeg = Math.max(maxPitchDeg, angleDeg);

      const isRestArea =
        f < 0.10 || f > 0.89 || Math.abs(f - 0.36) < 0.05 || Math.abs(f - 0.72) < 0.05;
      if (!isRestArea) {
        climbGrades.push(angleDeg);
      }

      if (s.loose >= 0.42) foundMudPatch = true;
      const cCenter = sampleOffRoadClimb(pt.x, pt.z);
      const cRut = sampleOffRoadClimb(pt.x + pt.outX * 1.35, pt.z + pt.outZ * 1.35);
      if (cRut.rutFactor > 0.5 && cCenter.targetHeight - cRut.targetHeight > 0.1) {
        foundRuts = true;
      }

      prevPt = pt;
      prevH = s.base;
    }

    const avgClimbDeg = climbGrades.reduce((a, b) => a + b, 0) / climbGrades.length;
    expect(avgClimbDeg).toBeGreaterThanOrEqual(18);
    expect(avgClimbDeg).toBeLessThanOrEqual(25);
    expect(maxPitchDeg).toBeLessThanOrEqual(30.5);
    expect(foundMudPatch).toBe(true);
    expect(foundRuts).toBe(true);

    // Rest spots (Switchback 1, Switchback 2, Summit) must be gently sloped (< 8 deg)
    const sw1 = getOffRoadClimbPointAtFraction(0.37);
    const sw1Next = getOffRoadClimbPointAtFraction(0.39);
    const sw1Grade =
      (Math.atan2(
        Math.abs(sampleProceduralForest(sw1Next.x, sw1Next.z).base - sampleProceduralForest(sw1.x, sw1.z).base),
        Math.hypot(sw1Next.x - sw1.x, sw1Next.z - sw1.z),
      ) *
        180) /
      Math.PI;
    expect(sw1Grade).toBeLessThan(8);

    const summitH = sampleProceduralForest(OFFROAD_SUMMIT_CENTER.x, OFFROAD_SUMMIT_CENTER.z).base;
    expect(summitH).toBeGreaterThan(27);
  });

  it('reduces grip in the muddy patch and in rain while staying climbable', () => {
    const terrainDry = new ForestTerrain(null, null);
    const collisionDry = buildClimbCollision(terrainDry);
    const jeepDry = new OffRoadJeep(null, null, terrainDry, null, null);

    const terrainRain = new ForestTerrain(null, null);
    terrainRain.setWeatherState(1.0, 1.0); // Heavy rain reduces weather grip
    const collisionRain = buildClimbCollision(terrainRain);
    const jeepRain = new OffRoadJeep(null, null, terrainRain, null, null);

    const startPt = getOffRoadClimbPointAtFraction(0.46);
    const startYaw = (Math.atan2(startPt.dirX, startPt.dirZ) * 180) / Math.PI;
    const initY = terrainDry.sampleHeight(startPt.x, startPt.z);

    jeepDry.restore({ x: startPt.x, y: initY, z: startPt.z, yaw: startYaw });
    jeepRain.restore({ x: startPt.x, y: initY, z: startPt.z, yaw: startYaw });

    for (let i = 0; i < 120; i++) {
      jeepDry.fixedUpdate(1 / 60, makeInput(1, 0), terrainDry, collisionDry, []);
      jeepRain.fixedUpdate(1 / 60, makeInput(1, 0), terrainRain, collisionRain, []);
    }

    const dryPos = jeepDry.getTransform().position;
    const rainPos = jeepRain.getTransform().position;
    expect(rainPos.y).toBeGreaterThan(initY + 1.5); // Still climbs in rain+mud
    expect(dryPos.y).toBeGreaterThan(rainPos.y); // Rain+mud reduces climb progress noticeably
  });

  it('allows the Off-Road Jeep to drive from quarry base to the summit and all the way back down', () => {
    const terrain = new ForestTerrain(null, null);
    const collision = buildClimbCollision(terrain);
    const jeep = new OffRoadJeep(null, null, terrain, null, null);

    const entry = getOffRoadClimbPointAtFraction(0);
    const entryYaw = (Math.atan2(entry.dirX, entry.dirZ) * 180) / Math.PI;
    jeep.restore({
      x: entry.x,
      y: terrain.sampleHeight(entry.x, entry.z),
      z: entry.z,
      yaw: entryYaw,
    });

    const dt = 1 / 60;
    let targetFrac = 0.05;
    let reachedSummit = false;
    let minJeepYOnSummit = 0;

    // 1) Climb from base up to summit
    for (let step = 0; step < 3600; step++) {
      const tf = jeep.getTransform();
      const targetPt = getOffRoadClimbPointAtFraction(targetFrac);
      const dist = Math.hypot(targetPt.x - tf.position.x, targetPt.z - tf.position.z);
      if (dist < 6.5) {
        if (targetFrac >= 0.98) {
          reachedSummit = true;
          minJeepYOnSummit = tf.position.y;
          break;
        }
        targetFrac = Math.min(1, targetFrac + 0.05);
      }

      const pt = getOffRoadClimbPointAtFraction(targetFrac);
      const desiredYaw = Math.atan2(pt.x - tf.position.x, pt.z - tf.position.z);
      const curYaw = (tf.yaw * Math.PI) / 180;
      let err = desiredYaw - curYaw;
      while (err > Math.PI) err -= Math.PI * 2;
      while (err < -Math.PI) err += Math.PI * 2;

      const throttle = Math.abs(err) > 0.6 ? 0.55 : 1.0;
      const steer = Math.max(-1, Math.min(1, -err * 2.5));
      jeep.fixedUpdate(dt, makeInput(throttle, steer), terrain, collision, []);

      const after = jeep.getTransform();
      for (const wc of jeep.getGroundContacts()) {
        const wg = collision.queryGroundSurface(terrain, wc.x, wc.z, after.position.y, 0.85).height;
        expect(wc.y).toBeGreaterThanOrEqual(wg - 0.12);
      }
      expect(after.position.y).toBeGreaterThanOrEqual(0);
    }

    expect(reachedSummit).toBe(true);
    expect(minJeepYOnSummit).toBeGreaterThan(27.5);

    // 2) Turn and descend back down all switchbacks to quarry base
    let backFrac = 0.94;
    let reachedBase = false;
    const summitExit = getOffRoadClimbPointAtFraction(0.95);
    const downYaw = (Math.atan2(-summitExit.dirX, -summitExit.dirZ) * 180) / Math.PI;
    jeep.restore({
      x: jeep.getTransform().position.x,
      y: jeep.getTransform().position.y,
      z: jeep.getTransform().position.z,
      yaw: downYaw,
    });

    for (let step = 0; step < 3600; step++) {
      const tf = jeep.getTransform();
      const targetPt = getOffRoadClimbPointAtFraction(backFrac);
      const dist = Math.hypot(targetPt.x - tf.position.x, targetPt.z - tf.position.z);
      if (dist < (backFrac <= 0.01 ? 4.5 : 7.0)) {
        if (backFrac <= 0.0) {
          reachedBase = true;
          break;
        }
        backFrac = Math.max(0, backFrac - 0.05);
      }

      const pt = getOffRoadClimbPointAtFraction(backFrac);
      const desiredYaw = Math.atan2(pt.x - tf.position.x, pt.z - tf.position.z);
      const curYaw = (tf.yaw * Math.PI) / 180;
      let err = desiredYaw - curYaw;
      while (err > Math.PI) err -= Math.PI * 2;
      while (err < -Math.PI) err += Math.PI * 2;

      const throttle = Math.abs(err) > 0.65 ? 0.35 : 0.65;
      const steer = Math.max(-1, Math.min(1, -err * 2.5));
      jeep.fixedUpdate(dt, makeInput(throttle, steer), terrain, collision, []);
    }

    expect(reachedBase).toBe(true);
    expect(jeep.getTransform().position.y).toBeLessThan(2.5);
  });

  it('allows Wheel Loader and Excavator to climb the wider main switchback line to the summit', () => {
    const terrain = new ForestTerrain(null, null);
    const collision = buildClimbCollision(terrain);
    const loader = new WheelLoader(null, null, terrain, null, null);
    const excavator = new Excavator(null, null, terrain, null);

    const entry = getOffRoadClimbPointAtFraction(0);
    const entryYaw = (Math.atan2(entry.dirX, entry.dirZ) * 180) / Math.PI;
    const entryY = terrain.sampleHeight(entry.x, entry.z);

    // Loader climb
    loader.restore({ x: entry.x, y: entryY, z: entry.z, yaw: entryYaw });
    let loaderTarget = 0.06;
    let loaderSummit = false;
    for (let step = 0; step < 5000; step++) {
      const tf = loader.getTransform();
      const targetPt = getOffRoadClimbPointAtFraction(loaderTarget);
      if (Math.hypot(targetPt.x - tf.position.x, targetPt.z - tf.position.z) < 7.5) {
        if (loaderTarget >= 0.98) {
          loaderSummit = true;
          break;
        }
        loaderTarget = Math.min(1, loaderTarget + 0.06);
      }
      const pt = getOffRoadClimbPointAtFraction(loaderTarget);
      const desiredYaw = Math.atan2(pt.x - tf.position.x, pt.z - tf.position.z);
      const curYaw = (tf.yaw * Math.PI) / 180;
      let err = desiredYaw - curYaw;
      while (err > Math.PI) err -= Math.PI * 2;
      while (err < -Math.PI) err += Math.PI * 2;
      // Note WheelLoader articulation decreases yawDeg with positive steer (-err)
      const steer = Math.max(-1, Math.min(1, -err * 2.4));
      const throttle = Math.abs(err) > 0.7 ? 0.65 : 1.0;
      loader.fixedUpdate(1 / 60, makeInput(throttle, steer), terrain, collision, []);
    }
    expect(loaderSummit).toBe(true);

    // Excavator climb
    excavator.restore({ x: entry.x, y: entryY, z: entry.z, yaw: entryYaw });
    let excTarget = 0.06;
    let excSummit = false;
    for (let step = 0; step < 9000; step++) {
      const tf = excavator.getTransform();
      const targetPt = getOffRoadClimbPointAtFraction(excTarget);
      if (Math.hypot(targetPt.x - tf.position.x, targetPt.z - tf.position.z) < 7.5) {
        if (excTarget >= 0.98) {
          excSummit = true;
          break;
        }
        excTarget = Math.min(1, excTarget + 0.06);
      }
      const pt = getOffRoadClimbPointAtFraction(excTarget);
      const desiredYaw = Math.atan2(pt.x - tf.position.x, pt.z - tf.position.z);
      const curYaw = (tf.yaw * Math.PI) / 180;
      let err = desiredYaw - curYaw;
      while (err > Math.PI) err -= Math.PI * 2;
      while (err < -Math.PI) err += Math.PI * 2;
      const steer = Math.max(-1, Math.min(1, -err * 2.6));
      excavator.fixedUpdate(1 / 60, makeInput(1.0, steer), terrain, collision, []);
    }
    expect(excSummit).toBe(true);
  });

  it('protects redesigned off-road climb and bike track from breaking when importing stale saved chunk heights', () => {
    const terrain = new ForestTerrain(null, null);
    const pt = getOffRoadClimbPointAtFraction(0.32);
    const expectedH = terrain.sampleHeight(pt.x, pt.z);

    const cx = Math.floor((pt.x + FOREST_HALF_SIZE) / FOREST_CHUNK_WORLD);
    const cz = Math.floor((pt.z + FOREST_HALF_SIZE) / FOREST_CHUNK_WORLD);
    const len = (FOREST_CHUNK_CELLS + 1) * (FOREST_CHUNK_CELLS + 1);

    const staleBase = new Float32Array(len).fill(99.0); // Simulated broken pre-update wall elevation
    const staleLoose = new Float32Array(len).fill(5.0);

    const ok = terrain.importModifiedChunks([{ cx, cz, base: staleBase, loose: staleLoose }]);
    expect(ok).toBe(true);

    const afterH = terrain.sampleHeight(pt.x, pt.z);
    expect(Math.abs(afterH - expectedH)).toBeLessThan(0.05);
  });
});
