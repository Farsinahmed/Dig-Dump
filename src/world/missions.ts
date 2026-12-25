export interface MissionProgressSnapshot {
  truckLoadedM3: number;
  deliveredM3: number;
  mission1Done: boolean;
  mission2Done: boolean;
  mission3Done: boolean;
  trialActive: boolean;
  trialElapsedSec: number;
  trialBestSec: number | null;
  trialCheckpointsHit: number;
  trialTotalCheckpoints: number;
  score: number;
}

export const MISSION_1_TARGET_M3 = 5.0;
export const MISSION_2_TARGET_M3 = 5.0;
export const MISSION_3_PAR_SEC = 45.0;

/**
 * Tracks the 3 sandbox missions:
 * 1) Dig & Load Dump Truck (5.0 m^3)
 * 2) Haul & Deliver at Drop-Off Zone (5.0 m^3)
 * 3) Dirt Bike Canyon Flag Time Trial (< 45 s)
 */
export class MissionManager {
  private truckLoadedM3 = 0;
  private deliveredM3 = 0;
  private mission1Done = false;
  private mission2Done = false;
  private mission3Done = false;

  private trialActive = false;
  private trialElapsedSec = 0;
  private trialBestSec: number | null = null;
  private trialCheckpointsHit = 0;
  private readonly trialTotalCheckpoints: number;

  private score = 0;

  constructor(totalCheckpoints = 6) {
    this.trialTotalCheckpoints = totalCheckpoints;
  }

  recordTruckLoaded(amountM3: number): boolean {
    if (amountM3 <= 0) return false;
    this.truckLoadedM3 += amountM3;
    if (!this.mission1Done && this.truckLoadedM3 >= MISSION_1_TARGET_M3) {
      this.mission1Done = true;
      this.score += 250;
      return true;
    }
    return false;
  }

  recordDelivery(amountM3: number): { completedMission2: boolean; pointsAwarded: number } {
    if (amountM3 <= 0) return { completedMission2: false, pointsAwarded: 0 };
    this.deliveredM3 += amountM3;
    const points = Math.round(amountM3 * 100);
    this.score += points;
    let completedMission2 = false;
    if (!this.mission2Done && this.deliveredM3 >= MISSION_2_TARGET_M3) {
      this.mission2Done = true;
      this.score += 350;
      completedMission2 = true;
    }
    return { completedMission2, pointsAwarded: points };
  }

  startTrial(): void {
    this.trialActive = true;
    this.trialElapsedSec = 0;
    this.trialCheckpointsHit = 1; // Gate 0 starts the run
  }

  advanceTrialCheckpoint(index: number): {
    started: boolean;
    finished: boolean;
    beatPar: boolean;
    finishTimeSec: number;
  } {
    if (!this.trialActive && index === 0) {
      this.startTrial();
      return { started: true, finished: false, beatPar: false, finishTimeSec: 0 };
    }
    if (!this.trialActive) {
      return { started: false, finished: false, beatPar: false, finishTimeSec: 0 };
    }
    if (index === this.trialCheckpointsHit) {
      this.trialCheckpointsHit++;
      if (this.trialCheckpointsHit >= this.trialTotalCheckpoints) {
        this.trialActive = false;
        const t = this.trialElapsedSec;
        if (this.trialBestSec === null || t < this.trialBestSec) {
          this.trialBestSec = t;
        }
        const beatPar = t <= MISSION_3_PAR_SEC;
        if (beatPar && !this.mission3Done) {
          this.mission3Done = true;
          this.score += 400;
        } else {
          this.score += 100;
        }
        return { started: false, finished: true, beatPar, finishTimeSec: t };
      }
    }
    return { started: false, finished: false, beatPar: false, finishTimeSec: 0 };
  }

  cancelTrial(): void {
    this.trialActive = false;
    this.trialElapsedSec = 0;
    this.trialCheckpointsHit = 0;
  }

  step(dt: number): void {
    if (this.trialActive) {
      this.trialElapsedSec += dt;
    }
  }

  getSnapshot(): MissionProgressSnapshot {
    return {
      truckLoadedM3: this.truckLoadedM3,
      deliveredM3: this.deliveredM3,
      mission1Done: this.mission1Done,
      mission2Done: this.mission2Done,
      mission3Done: this.mission3Done,
      trialActive: this.trialActive,
      trialElapsedSec: this.trialElapsedSec,
      trialBestSec: this.trialBestSec,
      trialCheckpointsHit: this.trialCheckpointsHit,
      trialTotalCheckpoints: this.trialTotalCheckpoints,
      score: this.score,
    };
  }

  resetAll(): void {
    this.truckLoadedM3 = 0;
    this.deliveredM3 = 0;
    this.mission1Done = false;
    this.mission2Done = false;
    this.mission3Done = false;
    this.trialActive = false;
    this.trialElapsedSec = 0;
    this.trialBestSec = null;
    this.trialCheckpointsHit = 0;
    this.score = 0;
  }

  restore(data: Partial<MissionProgressSnapshot>): void {
    this.truckLoadedM3 = data.truckLoadedM3 ?? 0;
    this.deliveredM3 = data.deliveredM3 ?? 0;
    this.mission1Done = !!data.mission1Done;
    this.mission2Done = !!data.mission2Done;
    this.mission3Done = !!data.mission3Done;
    this.trialBestSec = typeof data.trialBestSec === 'number' ? data.trialBestSec : null;
    this.score = data.score ?? 0;
    this.trialActive = false;
    this.trialElapsedSec = 0;
    this.trialCheckpointsHit = 0;
  }
}
