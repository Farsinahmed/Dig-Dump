import { describe, expect, it } from 'vitest';
import {
  MISSION_1_TARGET_M3,
  MISSION_2_TARGET_M3,
  MissionManager,
} from '../src/world/missions';

describe('MissionManager 3-mission progression', () => {
  it('tracks Mission 1 (Load Truck) and Mission 2 (Deliver) with score awards', () => {
    const m = new MissionManager(6);

    expect(m.recordTruckLoaded(2.5)).toBe(false);
    expect(m.getSnapshot().mission1Done).toBe(false);

    expect(m.recordTruckLoaded(MISSION_1_TARGET_M3 - 2.5)).toBe(true);
    expect(m.getSnapshot().mission1Done).toBe(true);
    expect(m.getSnapshot().score).toBe(250);

    const d1 = m.recordDelivery(2.0);
    expect(d1.completedMission2).toBe(false);
    expect(d1.pointsAwarded).toBe(200);

    const d2 = m.recordDelivery(MISSION_2_TARGET_M3 - 2.0);
    expect(d2.completedMission2).toBe(true);
    expect(m.getSnapshot().mission2Done).toBe(true);
    expect(m.getSnapshot().score).toBe(250 + 500 + 350);
  });

  it('tracks Mission 3 Dirt Bike Flag Time Trial par time and best time', () => {
    const m = new MissionManager(6);
    const start = m.advanceTrialCheckpoint(0);
    expect(start.started).toBe(true);

    // Out-of-order checkpoint is ignored
    expect(m.advanceTrialCheckpoint(3).finished).toBe(false);

    m.step(12.5);
    expect(m.advanceTrialCheckpoint(1).finished).toBe(false);
    expect(m.advanceTrialCheckpoint(2).finished).toBe(false);
    expect(m.advanceTrialCheckpoint(3).finished).toBe(false);
    expect(m.advanceTrialCheckpoint(4).finished).toBe(false);

    m.step(10.0);
    const finish = m.advanceTrialCheckpoint(5);
    expect(finish.finished).toBe(true);
    expect(finish.beatPar).toBe(true);
    expect(finish.finishTimeSec).toBeCloseTo(22.5, 5);
    expect(m.getSnapshot().mission3Done).toBe(true);
    expect(m.getSnapshot().trialBestSec).toBeCloseTo(22.5, 5);
  });
});
