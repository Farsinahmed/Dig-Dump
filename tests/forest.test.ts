import { describe, expect, it } from 'vitest';
import { CollisionWorld } from '../src/world/collisionWorld';
import {
  FOREST_BRIDGE,
  FOREST_FORD_CENTER,
  FOREST_WORLD_SIZE,
  ForestTerrain,
  LAKE_CENTER,
  WATERFALL_LIP,
  WATERFALL_POS,
  getRiverPathPoints,
  getUpperRiverPathPoints,
} from '../src/world/forestTerrain';
import {
  ALL_ROCK_SHAPES,
  buildFracturedRockGeometry,
} from '../src/world/rockGenerator';

describe('ForestTerrain 2.4km river, waterfall, lake & volume conservation', () => {
  it('covers 2.4 km x 2.4 km with strictly monotonic downhill river from waterfall to lake', () => {
    const terrain = new ForestTerrain();
    expect(terrain.worldSize).toBe(2400);
    expect(terrain.halfSize).toBe(1200);
    expect(FOREST_WORLD_SIZE).toBe(2400);

    const pts = getRiverPathPoints();
    expect(pts.length).toBeGreaterThan(30);
    expect(pts[0].surfaceY).toBeCloseTo(WATERFALL_POS.poolY, 1);
    expect(pts[pts.length - 1].surfaceY).toBeCloseTo(LAKE_CENTER.surfaceY, 1);

    // River must NEVER flow uphill anywhere from plunge pool to terminal lake
    for (let i = 1; i < pts.length; i++) {
      expect(pts[i].surfaceY).toBeLessThanOrEqual(pts[i - 1].surfaceY + 1e-6);
      expect(pts[i].flowSpeed).toBeGreaterThan(0.2);

      // Midpoint between consecutive spline nodes must remain underwater (no scalloped dry pinches)
      const midX = (pts[i - 1].x + pts[i].x) * 0.5;
      const midZ = (pts[i - 1].z + pts[i].z) * 0.5;
      if (Math.hypot(midX - FOREST_BRIDGE.x, midZ - FOREST_BRIDGE.z) > 20) {
        expect(terrain.sampleWaterDepth(midX, midZ)).toBeGreaterThan(0.15);
      }
    }

    // Bridge deck supports vehicles above river without soaking them
    const bridgeY = terrain.sampleHeight(FOREST_BRIDGE.x, FOREST_BRIDGE.z);
    const groundUnderBridgeY = terrain.sampleRawGroundHeight(FOREST_BRIDGE.x, FOREST_BRIDGE.z);
    expect(bridgeY).toBeCloseTo(FOREST_BRIDGE.deckY, 2);
    expect(groundUnderBridgeY).toBeLessThan(0);
    expect(terrain.sampleWaterDepth(FOREST_BRIDGE.x, FOREST_BRIDGE.z)).toBe(0);

    // Shallow crossing at ford (walkable/driveable < 0.85m), deeper terminal lake
    const fordWater = terrain.sampleWaterState(FOREST_FORD_CENTER.x, FOREST_FORD_CENTER.z);
    expect(fordWater.depth).toBeGreaterThan(0.1);
    expect(fordWater.depth).toBeLessThan(0.85);
    expect(fordWater.flowSpeed).toBeGreaterThan(0.35);

    // Narrow rapids push much faster than wide slow terminal lake
    const rapidPt = pts[Math.round(0.22 * (pts.length - 1))];
    const rapidWater = terrain.sampleWaterState(rapidPt.x, rapidPt.z);
    const lakeWater = terrain.sampleWaterState(LAKE_CENTER.x, LAKE_CENTER.z);
    expect(lakeWater.depth).toBeGreaterThan(1.8);
    expect(rapidWater.flowSpeed).toBeGreaterThan(lakeWater.flowSpeed * 4);

    // Upper river flows continuously from beyond NW corner across highland terrain down onto waterfall lip,
    // narrowing and accelerating cleanly toward the lip while rain increases river/upper flow
    const upPts = getUpperRiverPathPoints();
    expect(upPts.length).toBeGreaterThan(16);
    expect(upPts[0].x).toBeLessThan(-1200);
    expect(upPts[upPts.length - 1].surfaceY).toBeCloseTo(WATERFALL_LIP.surfaceY, 2);
    expect(upPts[upPts.length - 1].halfWidth).toBeLessThan(upPts[0].halfWidth * 0.6);
    expect(upPts[upPts.length - 1].flowSpeed).toBeGreaterThan(upPts[0].flowSpeed * 2.5);
    for (let i = 1; i < upPts.length; i++) {
      expect(upPts[i].surfaceY).toBeLessThanOrEqual(upPts[i - 1].surfaceY + 1e-6);
    }
    const midUp = upPts[Math.floor(upPts.length * 0.5)];
    const dryUpWater = terrain.sampleWaterState(midUp.x, midUp.z);
    expect(dryUpWater.depth).toBeGreaterThan(0.5);
    terrain.setWeatherState(1, 1);
    const rainUpWater = terrain.sampleWaterState(midUp.x, midUp.z);
    expect(rainUpWater.flowSpeed).toBeGreaterThan(dryUpWater.flowSpeed);
  });

  it('prevents digging the riverbed or waterfall rock cliff, and recovers submerged units to dry bank', () => {
    const terrain = new ForestTerrain();

    // Riverbed cannot be dug
    expect(terrain.digBrush(FOREST_FORD_CENTER.x, FOREST_FORD_CENTER.z, 3.2, 2.5)).toBe(0);

    // Waterfall cliff rim cannot be dug
    expect(terrain.digBrush(WATERFALL_POS.x - 16, WATERFALL_POS.z - 16, 4.0, 2.5)).toBe(0);

    // Quarry workstation slab at (-24, -20) cannot be dug, while quarry rim rises in terraces
    expect(terrain.digBrush(-24, -20, 2.0, 2.0)).toBe(0);
    expect(terrain.sampleRawGroundHeight(-35, 0)).toBeGreaterThan(terrain.sampleRawGroundHeight(0, 0) + 1.5);

    // Dry bank lookup returns land safely outside deep river/lake water
    const bank = terrain.findNearestDryBank(LAKE_CENTER.x, LAKE_CENTER.z);
    expect(terrain.sampleWaterDepth(bank.x, bank.z)).toBeLessThanOrEqual(0.1);
  });

  it('conserves soil volume through dig/dump/scrape and floats barrels downstream', () => {
    const t1 = new ForestTerrain();
    const dug = t1.digBrush(-14, 14, 3.0, 2.4);
    expect(dug).toBeGreaterThan(0.5);
    const added = t1.dumpBrush(10, -8, 3.0, dug);
    expect(Math.abs(added - dug)).toBeLessThan(1e-3);

    // Scrape loose dirt from berm and re-deposit it forward (Wheel Loader Push Mode conservation)
    const scraped = t1.scrapeLooseBrush(10, -8, 2.5, 1.0);
    expect(scraped).toBeGreaterThan(0.1);
    const pushed = t1.dumpBrush(14, -8, 2.5, scraped);
    expect(Math.abs(pushed - scraped)).toBeLessThan(1e-4);

    // Floating logs and barrels buoyed in river drift downstream
    const cw = new CollisionWorld(1190, null, null, true);
    cw.addKnockOverProp('barrel', FOREST_FORD_CENTER.x, FOREST_FORD_CENTER.z, t1);
    cw.addKnockOverProp('log', FOREST_FORD_CENTER.x - 1, FOREST_FORD_CENTER.z + 2, t1);
    const startBarrel = cw.getKnockProps()[0];
    const startLog = cw.getKnockProps()[1];
    const startBx = startBarrel.x;
    const startBz = startBarrel.z;
    const startLx = startLog.x;
    const startLz = startLog.z;
    for (let i = 0; i < 90; i++) {
      cw.step(1 / 30, t1);
    }
    expect(Math.hypot(startBarrel.x - startBx, startBarrel.z - startBz)).toBeGreaterThan(0.6);
    expect(Math.hypot(startLog.x - startLx, startLog.z - startLz)).toBeGreaterThan(0.6);
    expect(startBarrel.y).toBeGreaterThan(t1.sampleHeight(startBarrel.x, startBarrel.z) - 0.5);

    // Chunk persistence round-trip
    const saved = t1.exportModifiedChunks();
    expect(saved.length).toBeGreaterThan(0);
    const t2 = new ForestTerrain();
    expect(t2.importModifiedChunks(saved)).toBe(true);
    expect(t2.sampleHeight(-14, 14)).toBeCloseTo(t1.sampleHeight(-14, 14), 5);
  });

  it('streams chunks seamlessly without seams across the full 2.4 km forest', () => {
    const terrain = new ForestTerrain();
    expect(terrain.updateStreamingCenter(950, -850)).toBe(true);
    const hFar = terrain.sampleHeight(950, -850);
    expect(Number.isFinite(hFar)).toBe(true);

    // Check seam continuity across chunk boundaries after digging right on a 48m chunk border
    const borderX = -1200 + 24 * 48; // cx = 24 border (x = -48)
    terrain.digBrush(borderX, -24, 3.0, 2.0);
    const hLeft = terrain.sampleRawGroundHeight(borderX - 0.001, -24);
    const hRight = terrain.sampleRawGroundHeight(borderX + 0.001, -24);
    expect(Math.abs(hLeft - hRight)).toBeLessThan(0.01);
  });

  it('generates at least 8 distinct irregular grey fractured rock shapes with 12+ faces', () => {
    expect(ALL_ROCK_SHAPES.length).toBeGreaterThanOrEqual(8);
    for (let i = 0; i < ALL_ROCK_SHAPES.length; i++) {
      const shape = ALL_ROCK_SHAPES[i];
      const rock = buildFracturedRockGeometry({ kind: shape, seed: 500 + i * 17, mossAmount: 0 });
      expect(rock.faceCount).toBeGreaterThanOrEqual(24);
      expect(rock.distinctNormalCount).toBeGreaterThanOrEqual(12);
      expect(rock.radius).toBeGreaterThan(0.5);
      expect(rock.height).toBeGreaterThan(0.2);

      // Quarry rocks stay grey stone (R, G, B nearly equal — never warm orange/brown dirt)
      const cols = rock.geometry.colors!;
      for (let c = 0; c < cols.length; c += 4) {
        const spread = Math.max(Math.abs(cols[c] - cols[c + 1]), Math.abs(cols[c + 1] - cols[c + 2]));
        expect(spread).toBeLessThanOrEqual(12);
      }
    }
  });
});
