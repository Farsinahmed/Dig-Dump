import { PALETTE } from '../core/palette';

export type BikeVariantId = 'scrambler' | 'trail' | 'motocross';

/** Configurable thresholds for Dirt Bike climbing, bump immunity & crash/fall limits. */
export const BIKE_FALL_CONFIG = {
  /** Minimum horizontal speed (m/s) for a head-on obstacle collision to knock the bike down. */
  minHardImpactSpeedMs: 17.5,
  /** Below this speed (m/s), bumps and obstacle scrapes never cause a fall. */
  lowSpeedBumpImmuneMs: 8.5,
  /** Impact normal alignment |v · n| separating glancing slides (<) from head-on hits (>=). */
  headOnImpactDotMin: 0.68,
  /** Downward velocity (m/s, negative) that forces a fall on severe flat drop (9.81 m/s² gravity). */
  hardLandingVelMs: -12.5,
  /** Combined bad-pitch downward impact velocity threshold (m/s, negative). */
  badLandingVelMs: -4.8,
  /** Max small-rock bump height (m) rideable without throttle climb boost. */
  smallBumpStepM: 0.48,
  /** Max medium rock/ledge climb height (m) with throttle & suitable approach angle. */
  maxMediumClimbStepM: 1.08,
} as const;

export interface BikeConfig {
  readonly id: BikeVariantId;
  readonly name: string;
  readonly colorHex: string;
  readonly topSpeed: number;
  readonly accel: number;
  readonly steerRateDeg: number;
  readonly maxLeanDeg: number;
  readonly hopSpeed: number;
  readonly rampBoost: number;
  readonly wheelieDeg: number;
  readonly airPitchRateDeg: number;
  readonly minClimbNormalY: number;
  readonly slopeSpeedRetention: number;
  readonly crashPitchDeg: number;
  readonly description: string;
}

/**
 * Config-driven Dirt Bike definitions. Adding a new bike requires only one entry here.
 */
export const BIKE_CONFIGS: readonly BikeConfig[] = [
  {
    id: 'scrambler',
    name: 'Scrambler',
    colorHex: PALETTE.bikeScramblerRed,
    topSpeed: 19.5,
    accel: 15.0,
    steerRateDeg: 112,
    maxLeanDeg: 32,
    hopSpeed: 4.28,
    rampBoost: 1.18,
    wheelieDeg: 14,
    airPitchRateDeg: 115,
    minClimbNormalY: 0.5,
    slopeSpeedRetention: 0.84,
    crashPitchDeg: 62,
    description: 'Balanced speed & grip',
  },
  {
    id: 'trail',
    name: 'Trail Bike',
    colorHex: PALETTE.bikeTrailTeal,
    topSpeed: 15.8,
    accel: 19.5,
    steerRateDeg: 120,
    maxLeanDeg: 26,
    hopSpeed: 4.2,
    rampBoost: 1.12,
    wheelieDeg: 10,
    airPitchRateDeg: 95,
    minClimbNormalY: 0.34,
    slopeSpeedRetention: 0.96,
    crashPitchDeg: 70,
    description: 'High torque & steepest slope climb',
  },
  {
    id: 'motocross',
    name: 'Motocross',
    colorHex: PALETTE.bikeMotocrossPurple,
    topSpeed: 24.5,
    accel: 17.8,
    steerRateDeg: 124,
    maxLeanDeg: 40,
    hopSpeed: 4.42,
    rampBoost: 1.32,
    wheelieDeg: 22,
    airPitchRateDeg: 145,
    minClimbNormalY: 0.56,
    slopeSpeedRetention: 0.78,
    crashPitchDeg: 52,
    description: 'Lightest, fastest & biggest jumps',
  },
] as const;

export function getBikeConfigById(id: BikeVariantId): BikeConfig {
  return BIKE_CONFIGS.find((b) => b.id === id) ?? BIKE_CONFIGS[0];
}
