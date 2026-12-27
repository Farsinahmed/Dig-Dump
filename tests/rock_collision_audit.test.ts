import { describe, expect, it } from 'vitest';
import { NullGraphicsDevice } from 'playcanvas';
import { ToonMaterialFactory } from '../src/core/toonMaterial';
import { CollisionWorld } from '../src/world/collisionWorld';
import { ForestTerrain } from '../src/world/forestTerrain';
import { BreakableRockSystem } from '../src/world/breakableRocks';
import { buildForestWaterfall } from '../src/world/waterfallBuilder';
import { WATERFALL_POS, WATERFALL_LIP } from '../src/world/forestTerrain';
import { buildFracturedRockGeometry } from '../src/world/rockGenerator';
import { WorkerPlayer } from '../src/vehicles/player';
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

describe('Section 5: Waterfall & Whole-Map Rock Collision Audit', () => {
  it('registers colliders + displaced cliff patch for every waterfall and breakable rock (0 missing)', () => {
    const device = new NullGraphicsDevice();
    const mats = new ToonMaterialFactory();
    const rockMat = mats.getToonMaterial({ color: '#FFFFFF' });
    const terrain = new ForestTerrain(null, null);
    const collision = new CollisionWorld(1180, null, null, true);

    const wf = buildForestWaterfall(device, mats, terrain, collision, undefined, rockMat);
    const br = new BreakableRockSystem(terrain, collision, null, null);

    const audit = collision.auditRocksWithoutColliders();
    expect(audit.missingColliders.length).toBe(0);
    // 22 waterfall boulders (upper rapid stones, lip splitters, mid-cliff ledges, pool boulders) + 16 breakable quarry boulders
    expect(audit.totalVisualRocks).toBeGreaterThanOrEqual(38);
    expect(collision.getSurfacePatches().some((p) => p.id === 'wf-cliff')).toBe(true);

    // Every single upper rapid boulder & lip splitter rock must return rock surface height > terrain raw bed
    const obsList = collision.getDebugStaticObstacles();
    const wfRocks = obsList.filter((o) => o.id.startsWith('wf-rock-'));
    expect(wfRocks.length).toBe(22);

    for (const rk of wfRocks) {
      expect(rk.rockSurface).toBeDefined();
      const surfY = collision.sampleRockSurfaceAt(rk.rockSurface!, rk.x, rk.z);
      expect(surfY).toBeGreaterThan(rk.minY ?? -999);
    }

    wf.destroy();
    br.destroy();
  });

  it('Acceptance 4: player never sinks into upper waterfall rocks, lip boulders, cliff face, or tall quarry rocks', () => {
    const device = new NullGraphicsDevice();
    const mats = new ToonMaterialFactory();
    const rockMat = mats.getToonMaterial({ color: '#FFFFFF' });
    const terrain = new ForestTerrain(null, null);
    const collision = new CollisionWorld(1180, null, null, true);

    const wf = buildForestWaterfall(device, mats, terrain, collision, undefined, rockMat);

    // 1. Walk character directly onto upper waterfall rapid stone & lip boulder (`wf-rock-0` and `wf-rock-3` tallColumn)
    const rapidStone = collision.getDebugStaticObstacles().find((o) => o.id === 'wf-rock-0')!;
    const qHit = collision.queryGroundSurface(terrain, rapidStone.x, rapidStone.z, WATERFALL_LIP.surfaceY + 0.5, 1.5);
    expect(qHit.height).toBeGreaterThanOrEqual(WATERFALL_LIP.surfaceY - 0.1);

    // 2. Drive/walk character straight into the waterfall plunge cliff from pool side: cannot pass through cliff face
    const player = new WorkerPlayer(device, mats, terrain);
    const startX = WATERFALL_POS.x + Math.SQRT1_2 * 10;
    const startZ = WATERFALL_POS.z + Math.SQRT1_2 * 10;
    player.placeAt(startX, startZ, 135, terrain);

    for (let i = 0; i < 180; i++) {
      // Push straight toward upper cliff lip (-Math.SQRT1_2, -Math.SQRT1_2)
      player.fixedUpdate(
        1 / 60,
        makeInput({ moveZ: 1, cameraYawRad: (45 * Math.PI) / 180, sprintHeld: true }),
        terrain,
        collision,
        [],
      );
    }
    const afterPos = player.getPosition();
    // Must stay blocked outside / downstream of the cliff drop face (never inside cliff solid)
    const distFromWfCenterXZ = Math.hypot(afterPos.x - WATERFALL_POS.x, afterPos.z - WATERFALL_POS.z);
    expect(distFromWfCenterXZ).toBeGreaterThan(2.0);
    expect(afterPos.y).toBeGreaterThanOrEqual(WATERFALL_POS.poolY - 2.0);

    // 3. Test narrow displaced tall rock spire (`tallColumn`): character pushing straight toward center cannot enter rock core
    const builtTall = buildFracturedRockGeometry({
      kind: 'tallColumn',
      seed: 5511,
      scaleX: 1.5,
      scaleY: 3.2,
      scaleZ: 1.5,
      detailLevel: 'high',
    });
    const tallObs = CollisionWorld.createRockObbObstacle(
      'test-tall-spire',
      200,
      terrain.sampleHeight(200, 200) - 0.2,
      200,
      0,
      0,
      0,
      1,
      1,
      1,
      builtTall.profile,
      false,
    );
    collision.addStaticObstacle(tallObs);

    player.placeAt(200, 206, 180, terrain);
    for (let i = 0; i < 120; i++) {
      player.fixedUpdate(
        1 / 60,
        makeInput({ moveZ: 1, cameraYawRad: Math.PI, sprintHeld: true }),
        terrain,
        collision,
        [],
      );
      const p = player.getPosition();
      const surf = collision.sampleRockSurfaceAt(tallObs.rockSurface!, p.x, p.z);
      // Either outside rock silhouette (-Infinity) or outside minimum clearance radius (never deep inside rock)
      if (surf > -1e6) {
        expect(Math.hypot(p.x - 200, p.z - 200)).toBeGreaterThan(tallObs.halfWidth * 0.45);
      }
    }

    wf.destroy();
  });
});
