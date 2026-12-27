import { describe, expect, it } from 'vitest';
import { ForestTerrain } from '../src/world/forestTerrain';
import { computeAtmosphereSample } from '../src/world/atmosphere';

describe('Mobile performance optimization & stability guards', () => {
  it('throttles dirty chunk mesh rebuilds cleanly when maxDirtyPerFrame is capped', () => {
    const terrain = new ForestTerrain(null, null);
    terrain.setMaxDirtyMeshesPerFrame(1);
    const beforeH = terrain.sampleHeight(-14, 14);
    const dug = terrain.digBrush(-14, 14, 2.2, 1.2);
    expect(dug).toBeGreaterThan(0.2);
    terrain.flushPendingMeshesIfDue(true);
    expect(terrain.sampleHeight(-14, 14)).toBeLessThan(beforeH);
  });

  it('keeps atmosphere computation stable across noon and night keyframes', () => {
    const noon = computeAtmosphereSample(0.5, 0, 0, null);
    const night = computeAtmosphereSample(0.0, 0, 0, null);
    expect(noon.nightFactor).toBeLessThan(0.1);
    expect(night.nightFactor).toBeGreaterThan(0.9);
    expect(night.fogEnd).toBeGreaterThan(30);
  });
});
