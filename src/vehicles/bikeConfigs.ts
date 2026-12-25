import { PALETTE } from '../core/palette';

export type BikeVariantId = 'scrambler' | 'trail' | 'motocross';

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
    hopSpeed: 5.8,
    rampBoost: 1.05,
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
    hopSpeed: 5.2,
    rampBoost: 1.0,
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
    hopSpeed: 7.4,
    rampBoost: 1.22,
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
