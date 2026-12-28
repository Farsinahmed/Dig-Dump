import { describe, expect, it } from 'vitest';
import { NullGraphicsDevice, Vec3 } from 'playcanvas';
import { ForestTerrain, getClosestRiverPoint } from '../src/world/forestTerrain';
import { DugWaterFlowSystem } from '../src/world/dugWaterFlow';
import { CollisionWorld } from '../src/world/collisionWorld';
import { OffRoadJeep } from '../src/vehicles/offRoadJeep';
import { DirtBike } from '../src/vehicles/dirtBike';
import { WorkerPlayer } from '../src/vehicles/player';
import { ToonMaterialFactory } from '../src/core/toonMaterial';
import { migrateSaveState, CURRENT_SCHEMA_VERSION } from '../src/storage/saveManager';
import type { ControlInput } from '../src/vehicles/types';

function baseInput(overrides: Partial<ControlInput> = {}): ControlInput {
  return {
    moveX: 0,
    moveZ: 0,
    jumpHeld: false,
    driftHeld: false,
    jumpJustPressed: false,
    actionHeld: false,
    actionJustPressed: false,
    digJustPressed: false,
    digHeld: false,
    dropJustPressed: false,
    dropHeld: false,
    cancelJobJustPressed: false,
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

describe('Part 4: Water Flows Into Dug Ground', () => {
  it('gradually floods a river-connected trench with an advancing front and never flows uphill', () => {
    const terrain = new ForestTerrain(null, null);
    const waterFlow = new DugWaterFlowSystem(terrain);
    terrain.attachWaterFlow(waterFlow);

    // Pick a gentle riverbank point on the low meadow/quarry side (south of the bridge)
    const rv = getClosestRiverPoint(66, 36);
    // Walk perpendicular to the river toward the low -side (quarry meadow side)
    const nx = rv.dirZ;
    const nz = -rv.dirX;

    // Dig a trench from bank shoreline (halfWidth + 2m) inland along the meadow below river surfaceY
    for (let dist = rv.halfWidth + 2.0; dist <= rv.halfWidth + 13.0; dist += 2.0) {
      const tx = rv.x + nx * dist;
      const tz = rv.z + nz * dist;
      for (let pass = 0; pass < 6; pass++) {
        terrain.digBrush(tx, tz, 2.6, 8.5);
      }
    }

    const nearPt = { x: rv.x + nx * (rv.halfWidth + 5.0), z: rv.z + nz * (rv.halfWidth + 5.0) };
    const farPt = { x: rv.x + nx * (rv.halfWidth + 10.5), z: rv.z + nz * (rv.halfWidth + 10.5) };
    const uphillBankPt = { x: rv.x - nx * (rv.halfWidth + 18.0), z: rv.z - nz * (rv.halfWidth + 18.0) };

    // Before stepping, flooded trench inland is still dry (depth 0)
    expect(terrain.sampleWaterState(farPt.x, farPt.z).depth).toBe(0);

    // Step briefly: advancing front wets/floods near part first before reaching the far end
    for (let i = 0; i < 6; i++) {
      waterFlow.step(0.15, 0);
    }
    const nearEarly = terrain.sampleWaterState(nearPt.x, nearPt.z);
    const farEarly = terrain.sampleWaterState(farPt.x, farPt.z);
    expect(nearEarly.depth).toBeGreaterThan(farEarly.depth);

    // Step further: water advances to fill far trench end below river water level, never exceeding source level
    for (let i = 0; i < 95; i++) {
      waterFlow.step(0.15, 0);
    }
    const nearLate = terrain.sampleWaterState(nearPt.x, nearPt.z);
    const farLate = terrain.sampleWaterState(farPt.x, farPt.z);
    expect(nearLate.depth).toBeGreaterThan(0.25);
    expect(farLate.depth).toBeGreaterThan(0.15);
    expect(farLate.surfaceY).toBeLessThanOrEqual(rv.surfaceY + 0.05);

    // Higher untouched bank on opposite steep rise stays completely dry (water never flows uphill)
    expect(terrain.sampleRawGroundHeight(uphillBankPt.x, uphillBankPt.z)).toBeGreaterThan(rv.surfaceY);
    expect(terrain.sampleWaterState(uphillBankPt.x, uphillBankPt.z).depth).toBe(0);
  });

  it('keeps unconnected pits dry in clear weather and forms only shallow rain puddles when raining', () => {
    const terrain = new ForestTerrain(null, null);
    const waterFlow = new DugWaterFlowSystem(terrain);
    terrain.attachWaterFlow(waterFlow);

    // Dig an isolated hole inland far from the river
    const pitX = -32;
    const pitZ = 18;
    for (let i = 0; i < 4; i++) {
      terrain.digBrush(pitX, pitZ, 2.8, 7.0);
    }

    // Dry weather: unconnected pit stays bone dry
    for (let i = 0; i < 35; i++) {
      waterFlow.step(0.15, 0);
    }
    expect(terrain.sampleWaterState(pitX, pitZ).depth).toBe(0);

    // Rainy weather: slow shallow puddle forms (<= 0.30m)
    for (let i = 0; i < 50; i++) {
      waterFlow.step(0.2, 1.0);
    }
    const rainWater = terrain.sampleWaterState(pitX, pitZ);
    expect(rainWater.depth).toBeGreaterThan(0.05);
    expect(rainWater.depth).toBeLessThanOrEqual(0.3);

    // Evaporates/drains slowly back down when clear weather returns
    for (let i = 0; i < 120; i++) {
      waterFlow.step(0.25, 0);
    }
    expect(terrain.sampleWaterState(pitX, pitZ).depth).toBeLessThan(rainWater.depth);
  });

  it('pushes water outward when filling a flooded pit with soil', () => {
    const terrain = new ForestTerrain(null, null);
    const waterFlow = new DugWaterFlowSystem(terrain);
    terrain.attachWaterFlow(waterFlow);

    const rv = getClosestRiverPoint(70, 68);
    const nx = -rv.dirZ;
    const nz = rv.dirX;

    // Dig a trench from river bank out to +12m
    for (let dist = rv.halfWidth + 2.0; dist <= rv.halfWidth + 12.0; dist += 2.0) {
      for (let p = 0; p < 5; p++) {
        terrain.digBrush(rv.x + nx * dist, rv.z + nz * dist, 2.6, 8.0);
      }
    }
    for (let i = 0; i < 80; i++) {
      waterFlow.step(0.15, 0);
    }

    const fillX = rv.x + nx * (rv.halfWidth + 6.0);
    const fillZ = rv.z + nz * (rv.halfWidth + 6.0);
    const tipX = rv.x + nx * (rv.halfWidth + 12.0);
    const tipZ = rv.z + nz * (rv.halfWidth + 12.0);
    const beforeFill = terrain.sampleWaterState(fillX, fillZ);
    const beforeTipSurf = terrain.sampleWaterState(tipX, tipZ).surfaceY;
    expect(beforeFill.depth).toBeGreaterThan(0.3);

    // Dump large heap of soil onto the middle flooded cell until ground rises above water
    for (let i = 0; i < 5; i++) {
      terrain.dumpBrush(fillX, fillZ, 2.4, 12.0);
      waterFlow.step(0.15, 0);
    }

    const afterFill = terrain.sampleWaterState(fillX, fillZ);
    const afterTip = terrain.sampleWaterState(tipX, tipZ);
    expect(terrain.sampleRawGroundHeight(fillX, fillZ)).toBeGreaterThan(beforeFill.surfaceY);
    // Filled mound is no longer underwater, and nearby trench still held/received displaced surface
    expect(afterFill.depth).toBeLessThan(beforeFill.depth * 0.25);
    expect(afterTip.surfaceY).toBeGreaterThanOrEqual(beforeTipSurf - 0.12);
  });

  it('applies river-equivalent water physics to player, jeep and dirt bike in flooded trenches and preserves water across saves', () => {
    const terrain = new ForestTerrain(null, null);
    const waterFlow = new DugWaterFlowSystem(terrain);
    terrain.attachWaterFlow(waterFlow);
    const collision = new CollisionWorld(1024, null, null, true);

    const rv = getClosestRiverPoint(66, 36);
    const nx = rv.dirZ;
    const nz = -rv.dirX;
    for (let dist = rv.halfWidth + 1.5; dist <= rv.halfWidth + 13.0; dist += 2.0) {
      for (let p = 0; p < 7; p++) {
        terrain.digBrush(rv.x + nx * dist, rv.z + nz * dist, 3.0, 10.0);
      }
    }
    for (let i = 0; i < 100; i++) {
      waterFlow.step(0.18, 0.2);
    }

    const testX = rv.x + nx * (rv.halfWidth + 7.5);
    const testZ = rv.z + nz * (rv.halfWidth + 7.5);
    const ws = terrain.sampleWaterState(testX, testZ);
    expect(ws.depth).toBeGreaterThan(1.0);

    // 1. WorkerPlayer wades/swims in deep flooded trench
    const device = new NullGraphicsDevice();
    const materials = new ToonMaterialFactory();
    const player = new WorkerPlayer(device, materials, terrain);
    player.placeAt(testX, testZ, 0, terrain);
    for (let i = 0; i < 15; i++) {
      player.fixedUpdate(1 / 60, baseInput({ moveZ: 1 }), terrain, collision, []);
    }
    expect(player.getHudState().hint).toMatch(/Swimming|Wading/);

    // 2. DirtBike stalls in deep flooded trench
    const bike = new DirtBike(null, null, terrain, null, null, new Vec3(0, 0, 0));
    bike.restore({ x: testX, y: terrain.sampleHeight(testX, testZ), z: testZ, yaw: 0 });
    bike.enter();
    for (let i = 0; i < 20; i++) {
      bike.fixedUpdate(1 / 60, baseInput({ moveZ: 1 }), terrain, collision, []);
    }
    expect(bike.isStalledInWater()).toBe(true);

    // 3. OffRoadJeep drives slower through flooded trench than on dry level ground
    const jeepWet = new OffRoadJeep(null, null, terrain, null, null);
    jeepWet.restore({ x: testX, y: terrain.sampleHeight(testX, testZ), z: testZ, yaw: 0 });
    jeepWet.enter();
    for (let i = 0; i < 30; i++) {
      jeepWet.fixedUpdate(1 / 60, baseInput({ moveZ: 1 }), terrain, collision, []);
    }
    const wetSpeed = jeepWet.getTransform().speedKmh;

    const jeepDry = new OffRoadJeep(null, null, terrain, null, null);
    jeepDry.restore({ x: 0, y: terrain.sampleHeight(0, 0), z: 0, yaw: 0 });
    jeepDry.enter();
    for (let i = 0; i < 30; i++) {
      jeepDry.fixedUpdate(1 / 60, baseInput({ moveZ: 1 }), terrain, collision, []);
    }
    const drySpeed = jeepDry.getTransform().speedKmh;
    expect(drySpeed).toBeGreaterThan(wetSpeed);

    // 4. Save & restore roundtrip preserves trench water & modified chunks
    const savedWater = waterFlow.exportSaveData();
    expect(savedWater?.cells.length).toBeGreaterThan(0);
    const migrated = migrateSaveState({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      savedAt: Date.now(),
      terrain: {
        cellSize: terrain.cellSize,
        modifiedChunks: terrain.exportModifiedChunks(),
      },
      activeVehicle: 'jeep',
      vehicles: {},
      dirtMovedM3: 10,
      inventory: {},
      dugWater: savedWater,
      settings: { quality: 'high', muted: false },
    });
    expect(migrated?.dugWater?.cells.length).toBe(savedWater?.cells.length);

    const restoredTerrain = new ForestTerrain(null, null);
    const restoredFlow = new DugWaterFlowSystem(restoredTerrain);
    restoredTerrain.attachWaterFlow(restoredFlow);
    restoredTerrain.importModifiedChunks(migrated!.terrain.modifiedChunks!);
    restoredFlow.restoreSaveData(migrated!.dugWater);

    const restoredWs = restoredTerrain.sampleWaterState(testX, testZ);
    expect(restoredWs.depth).toBeGreaterThan(1.0);
    expect(Math.abs(restoredWs.surfaceY - ws.surfaceY)).toBeLessThan(0.05);
  });
});
