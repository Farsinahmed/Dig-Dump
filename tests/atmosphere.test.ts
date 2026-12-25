import { describe, expect, it } from 'vitest';
import {
  GAME_DAY_REAL_SECONDS,
  computeAtmosphereSample,
  formatTimeOfDay,
} from '../src/world/atmosphere';
import { ForestTerrain, FOREST_FORD_CENTER } from '../src/world/forestTerrain';
import { isInsideWorkstationRoof } from '../src/world/weatherSystem';
import { clampCameraToBounds } from '../src/core/photoMath';
import { migrateSaveState } from '../src/storage/saveManager';

describe('Day/Night cycle, morning fog, and clock persistence', () => {
  it('configures 24 real minutes per full game day and computes smooth phases + stars', () => {
    expect(GAME_DAY_REAL_SECONDS).toBe(1440);
    expect(formatTimeOfDay(0)).toBe('00:00');
    expect(formatTimeOfDay(0.25)).toBe('06:00');
    expect(formatTimeOfDay(0.5)).toBe('12:00');
    expect(formatTimeOfDay(0.75)).toBe('18:00');

    const noon = computeAtmosphereSample(0.5, 0, 0);
    const midnight = computeAtmosphereSample(0.0, 0, 0);
    const sunriseRiver = computeAtmosphereSample(0.25, 0, 1.0);
    const sunriseHighHill = computeAtmosphereSample(0.25, 0, 0.0);

    expect(noon.sunHeight).toBeGreaterThan(0.8);
    expect(noon.starIntensity).toBe(0);
    expect(noon.lightIntensity).toBeGreaterThan(1.4);

    expect(midnight.nightFactor).toBeGreaterThan(0.95);
    expect(midnight.starIntensity).toBeGreaterThan(0.8);
    // Moon shadows remain active & playable at night
    expect(midnight.lightIntensity).toBeGreaterThan(0.4);
    expect(midnight.lightDir.y).toBeGreaterThan(0.25);

    // Morning fog peaks around sunrise and thickens noticeably over river/low ground, then clears by mid-morning
    const midMorning = computeAtmosphereSample(0.4, 0, 1.0);
    expect(sunriseRiver.morningFogFactor).toBeGreaterThan(sunriseHighHill.morningFogFactor);
    expect(sunriseRiver.fogEnd).toBeLessThan(noon.fogEnd);
    expect(midMorning.morningFogFactor).toBeLessThan(0.05);
  });

  it('persists and migrates timeOfDay in SaveManager safely', () => {
    const saved = migrateSaveState({
      schemaVersion: 1,
      savedAt: Date.now(),
      terrain: { cellSize: 2.0, modifiedChunks: [] },
      activeVehicle: 'jeep',
      vehicles: {},
      dirtMovedM3: 0,
      timeOfDay: 0.72,
    });
    expect(saved).not.toBeNull();
    expect(saved!.timeOfDay).toBeCloseTo(0.72, 5);
  });

  it('keeps rain out of workstation and raises river depth/flow mildly during rain without breaking fordability in drizzle', () => {
    expect(isInsideWorkstationRoof(-24, -20)).toBe(true);
    expect(isInsideWorkstationRoof(0, 0)).toBe(false);

    const terrain = new ForestTerrain();
    const dryFord = terrain.sampleWaterState(FOREST_FORD_CENTER.x, FOREST_FORD_CENTER.z);
    terrain.setWeatherState(0.35, 0.5); // Light drizzle
    const drizzleFord = terrain.sampleWaterState(FOREST_FORD_CENTER.x, FOREST_FORD_CENTER.z);
    terrain.setWeatherState(1.0, 1.0); // Heavy storm
    const heavyFord = terrain.sampleWaterState(FOREST_FORD_CENTER.x, FOREST_FORD_CENTER.z);

    expect(drizzleFord.surfaceY).toBeGreaterThan(dryFord.surfaceY);
    expect(drizzleFord.depth).toBeLessThan(0.7); // Light rain keeps crossing usable for bikes!
    expect(heavyFord.flowSpeed).toBeGreaterThan(dryFord.flowSpeed * 1.3);
    expect(terrain.getWeatherGripFactor()).toBeLessThan(0.75);
  });

  it('clamps Photo Mode free camera radius and keeps it above ground surface', () => {
    const terrain = new ForestTerrain();
    const res = clampCameraToBounds(400, -100, 400, 0, 0, 95, terrain);
    expect(Math.hypot(res.x, res.z)).toBeLessThanOrEqual(95.01);
    expect(res.y).toBeGreaterThan(terrain.sampleHeight(res.x, res.z));
  });
});
