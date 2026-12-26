import { describe, it, expect } from 'vitest';
import { Vec3 } from 'playcanvas';
import { ForestTerrain } from '../src/world/forestTerrain';
import { CollisionWorld } from '../src/world/collisionWorld';
import { Excavator } from '../src/vehicles/excavator';
import { MiningHaulTruck } from '../src/vehicles/miningHaulTruck';
import { WheelLoader } from '../src/vehicles/wheelLoader';
import { OffRoadJeep } from '../src/vehicles/offRoadJeep';
import { DirtBike } from '../src/vehicles/dirtBike';
import { AnimalManager } from '../src/world/animalManager';
import { buildFracturedRockGeometry, ALL_ROCK_SHAPES } from '../src/world/rockGenerator';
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

describe('Quarry Excavator CPU & Geometry Profile', () => {
  it('measures subsystem timings and triangle counts in quarry', () => {
    const terrain = new ForestTerrain(null, null);
    const collision = new CollisionWorld(1180);

    // Populate representative quarry rock static obstacles matching forestEnvironment (~110 static quarry rocks + 22 waterfall/ws + ~260 streamed forest obstacles)
    const sampleRockHi = buildFracturedRockGeometry({
      kind: 'blockyBoulder',
      seed: 1001,
      scaleX: 4.0,
      scaleY: 5.5,
      scaleZ: 3.0,
      detailLevel: 'high',
    });
    const sampleRockLo = buildFracturedRockGeometry({
      kind: 'blockyBoulder',
      seed: 1001,
      scaleX: 4.0,
      scaleY: 5.5,
      scaleZ: 3.0,
      detailLevel: 'low',
    });

    for (let i = 0; i < 110; i++) {
      collision.addStaticObstacle(
        CollisionWorld.createRockObbObstacle(
          `q-${i}`,
          -35 + (i % 10) * 6,
          0.2,
          -32 + Math.floor(i / 10) * 6,
          i * 31,
          0,
          0,
          1,
          1,
          1,
          sampleRockHi.profile,
          false,
        ),
      );
    }
    const streamed = [];
    for (let i = 0; i < 240; i++) {
      streamed.push({
        id: `t-${i}`,
        kind: 'circle' as const,
        x: -100 + (i % 20) * 10,
        z: -100 + Math.floor(i / 20) * 12,
        radius: 0.55,
      });
    }
    collision.setStreamedObstacles(streamed);

    const excavator = new Excavator(null, null, terrain, null);
    const haulTruck = new MiningHaulTruck(null, null, terrain, null, null);
    const loader = new WheelLoader(null, null, terrain, null, null);
    const jeep = new OffRoadJeep(null, null, terrain, null, null);
    const bike = new DirtBike(null, null, terrain, null, null, new Vec3(-18, 0, -13));
    const animals = new AnimalManager(null, null, terrain);

    excavator.enter();
    const othersExc = [
      ...haulTruck.getDynamicColliders(),
      ...loader.getDynamicColliders(),
      ...jeep.getDynamicColliders(),
      ...bike.getDynamicColliders(),
    ];

    const N = 120; // 2 simulated seconds
    const t0 = performance.now();
    for (let i = 0; i < N; i++) {
      excavator.fixedUpdate(1 / 60, makeInput({ moveZ: 1, moveX: 0.3 }), terrain, collision, othersExc);
    }
    const excMs = performance.now() - t0;

    const t1 = performance.now();
    for (let i = 0; i < N; i++) {
      haulTruck.passiveUpdate(1 / 60, terrain, collision, []);
      loader.passiveUpdate(1 / 60, terrain, collision, []);
      jeep.passiveUpdate(1 / 60, terrain, collision, []);
      bike.passiveUpdate(1 / 60, terrain, collision, []);
    }
    const passiveMs = performance.now() - t1;

    const origin = new Vec3(-22, 10, -15);
    const dir = new Vec3(0.45, -0.5, 0.72).normalize();
    const t2 = performance.now();
    for (let i = 0; i < N; i++) {
      terrain.raycast(origin, dir, 220);
    }
    const rayMs = performance.now() - t2;

    const t3 = performance.now();
    for (let i = 0; i < 15; i++) {
      terrain.digBrush(-14, 14, 2.2, 0.2, []);
    }
    const digMs = performance.now() - t3;

    const t4 = performance.now();
    for (let i = 0; i < N; i++) {
      animals.step(1 / 60, terrain, [], -15, -2, 0, 1);
    }
    const animalMs = performance.now() - t4;

    const totalPerFrameMs = (excMs + passiveMs + rayMs + animalMs) / N;
    console.log(
      'PROFILE RESULT:',
      JSON.stringify({
        rockHiFaces: sampleRockHi.faceCount,
        rockLoFaces: sampleRockLo.faceCount,
        totalRockTypesHiFaces: ALL_ROCK_SHAPES.map((k) =>
          buildFracturedRockGeometry({ kind: k, detailLevel: 'high' }).faceCount,
        ),
        excavatorPerStepMs: Number((excMs / N).toFixed(3)),
        passive4VehiclesPerStepMs: Number((passiveMs / N).toFixed(3)),
        raycastPerCallMs: Number((rayMs / N).toFixed(3)),
        digBrushPerCallMs: Number((digMs / 15).toFixed(3)),
        animalsPerStepMs: Number((animalMs / N).toFixed(3)),
        combinedSimPerStepMs: Number(totalPerFrameMs.toFixed(3)),
      }),
    );
    expect(totalPerFrameMs).toBeLessThan(100);
  });
});
