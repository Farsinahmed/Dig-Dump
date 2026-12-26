import { describe, expect, it } from 'vitest';
import { CollisionWorld } from '../src/world/collisionWorld';
import {
  ForestTerrain,
  WATERFALL_LIP,
  WATERFALL_POS,
  getRiverPathPoints,
  getUpperRiverPathPoints,
  sampleProceduralForest,
} from '../src/world/forestTerrain';

describe('Section 4 Waterfall: upper lip seam, plunge pool radial push & unreachable crest', () => {
  it('matches upper river width/elevation at notched lip and joins pool to lower river at one level', () => {
    const upPts = getUpperRiverPathPoints();
    const lowPts = getRiverPathPoints();
    const lipPt = upPts[upPts.length - 1];

    expect(lipPt.surfaceY).toBeCloseTo(WATERFALL_LIP.surfaceY, 2);
    expect(lipPt.halfWidth).toBeLessThanOrEqual(4.5);
    expect(lowPts[0].surfaceY).toBeCloseTo(WATERFALL_POS.poolY, 2);
  });

  it('pushes objects in the plunge pool radially outward from the impact zone and intensifies with rain', () => {
    const terrain = new ForestTerrain();
    const impactX = WATERFALL_POS.x - Math.SQRT1_2 * 2.2;
    const impactZ = WATERFALL_POS.z - Math.SQRT1_2 * 2.2;

    // Sample points on left, right, and downstream sides inside the pool boil
    const offsets: Array<[number, number]> = [
      [5.5, 5.5],
      [6.5, -3.5],
      [-3.5, 6.5],
    ];
    for (const [ox, oz] of offsets) {
      const px = impactX + ox;
      const pz = impactZ + oz;
      terrain.setWeatherState(0, 0);
      const calm = terrain.sampleWaterState(px, pz);
      expect(calm.depth).toBeGreaterThan(0.5);

      const outLen = Math.hypot(ox, oz) || 1;
      const radialDot = calm.flowX * (ox / outLen) + calm.flowZ * (oz / outLen);
      expect(radialDot).toBeGreaterThan(0.25);

      terrain.setWeatherState(1, 1);
      const storm = terrain.sampleWaterState(px, pz);
      expect(storm.flowSpeed).toBeGreaterThan(calm.flowSpeed);
    }

    // Verify loose buoyant barrel inside plunge pool moves away from impact over physics steps
    terrain.setWeatherState(0, 0);
    const collision = new CollisionWorld(1200);
    const bx = impactX + 4.0;
    const bz = impactZ - 1.5;
    collision.addKnockOverProp('barrel', bx, bz, terrain);
    const startDist = Math.hypot(bx - impactX, bz - impactZ);
    for (let i = 0; i < 60; i++) {
      collision.step(1 / 60, terrain);
    }
    const barrel = collision.getKnockProps()[0];
    const endDist = Math.hypot(barrel.x - impactX, barrel.z - impactZ);
    expect(endDist).toBeGreaterThan(startDist + 0.5);
  });

  it('keeps waterfall cliff wall and lip strictly non-diggable and naturally blocked', () => {
    const faceMid = sampleProceduralForest(WATERFALL_POS.x - 6, WATERFALL_POS.z - 6);
    expect(faceMid.diggable).toBe(false);

    const lipCheck = sampleProceduralForest(WATERFALL_LIP.x, WATERFALL_LIP.z);
    expect(lipCheck.diggable).toBe(false);

    // Steep cliff barrier along back escarpment (`15.8..24.8`) keeps upper crest unreachable
    let blockedCount = 0;
    for (let d = 14; d <= 26; d += 2) {
      const s = sampleProceduralForest(
        WATERFALL_POS.x - Math.SQRT1_2 * d,
        WATERFALL_POS.z - Math.SQRT1_2 * d,
      );
      if (s.waterfallBlocked) blockedCount++;
    }
    expect(blockedCount).toBeGreaterThanOrEqual(4);
  });
});
