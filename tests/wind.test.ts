import { describe, expect, it } from 'vitest';
import { WindSystem } from '../src/world/windSystem';

describe('Section 4: Dynamic Wind System', () => {
  it('maintains a gentle breeze with gusts in clear weather and ramps smoothly stronger in rain', () => {
    const wind = new WindSystem();

    // Clear weather warmup (15s)
    let maxClear = 0;
    let minClear = 99;
    for (let i = 0; i < 300; i++) {
      const s = wind.step(0.05, 0);
      maxClear = Math.max(maxClear, s.strength);
      minClear = Math.min(minClear, s.strength);
    }
    expect(minClear).toBeGreaterThan(0.15);
    expect(maxClear).toBeLessThan(0.95);
    const calmState = wind.getState();

    // Sudden heavy rain onset must ramp smoothly (not jump instantly on step 1)
    const firstRainStep = wind.step(0.05, 1.0);
    expect(firstRainStep.strength - calmState.strength).toBeLessThan(0.25);

    // After settling into drizzle vs heavy rain, heavy rain is dramatically stronger
    for (let i = 0; i < 80; i++) wind.step(0.05, 0.35);
    const drizzleStrength = wind.getState().strength;

    for (let i = 0; i < 120; i++) wind.step(0.05, 1.0);
    const heavyState = wind.getState();

    expect(drizzleStrength).toBeGreaterThan(calmState.strength);
    expect(heavyState.strength).toBeGreaterThan(drizzleStrength * 1.45);
    expect(heavyState.audioFactor).toBeGreaterThan(calmState.audioFactor * 1.6);
    expect(Math.hypot(heavyState.dirX, heavyState.dirZ)).toBeCloseTo(1, 5);
  });
});
