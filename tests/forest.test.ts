import { describe, expect, it } from 'vitest';
import {
  FOREST_BRIDGE,
  FOREST_FORD_CENTER,
  FOREST_WORLD_SIZE,
  ForestTerrain,
  getRiverCenterX,
} from '../src/world/forestTerrain';

describe('ForestTerrain 2.4km streamed open world', () => {
  it('covers 2.4 km x 2.4 km (~5.76 km²) with river, bridge deck, and shallow ford', () => {
    const terrain = new ForestTerrain();
    expect(terrain.worldSize).toBe(2400);
    expect(terrain.halfSize).toBe(1200);
    expect(FOREST_WORLD_SIZE).toBe(2400);

    // Bridge deck supports vehicles above river without water soaking them
    const bridgeY = terrain.sampleHeight(FOREST_BRIDGE.x, FOREST_BRIDGE.z);
    const groundUnderBridgeY = terrain.sampleRawGroundHeight(FOREST_BRIDGE.x, FOREST_BRIDGE.z);
    expect(bridgeY).toBeCloseTo(FOREST_BRIDGE.deckY, 2);
    expect(groundUnderBridgeY).toBeLessThan(0);
    expect(terrain.sampleWaterDepth(FOREST_BRIDGE.x, FOREST_BRIDGE.z)).toBe(0);

    // Shallow river ford at z = -72 is splashable (< 0.8m water) while deep river beside it dips deeper
    const fordX = getRiverCenterX(FOREST_FORD_CENTER.z);
    const fordDepth = terrain.sampleWaterDepth(fordX, FOREST_FORD_CENTER.z);
    expect(fordDepth).toBeGreaterThan(0.1);
    expect(fordDepth).toBeLessThan(0.8);
  });

  it('conserves soil volume locally and round-trips sparse modified chunks', () => {
    const t1 = new ForestTerrain();
    const dug = t1.digBrush(-14, 14, 3.0, 2.4);
    expect(dug).toBeGreaterThan(0.5);
    const added = t1.dumpBrush(10, -8, 3.0, dug);
    expect(Math.abs(added - dug)).toBeLessThan(1e-3);

    const saved = t1.exportModifiedChunks();
    expect(saved.length).toBeGreaterThan(0);

    const t2 = new ForestTerrain();
    expect(t2.importModifiedChunks(saved)).toBe(true);
    expect(t2.sampleHeight(-14, 14)).toBeCloseTo(t1.sampleHeight(-14, 14), 5);
    expect(t2.sampleHeight(10, -8)).toBeCloseTo(t1.sampleHeight(10, -8), 5);
  });

  it('streams chunks seamlessly when travelling 1 km across the forest', () => {
    const terrain = new ForestTerrain();
    expect(terrain.updateStreamingCenter(950, -850)).toBe(true);
    const hFar = terrain.sampleHeight(950, -850);
    expect(Number.isFinite(hFar)).toBe(true);
  });
});
