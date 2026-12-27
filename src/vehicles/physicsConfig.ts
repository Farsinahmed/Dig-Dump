import type { VehicleId } from './types';

/** Unified gravitational acceleration (m/s²) shared by every vehicle, character, suspension, and particle physics path. */
export const WORLD_GRAVITY = 9.81;
export const GRAVITY_VECTOR_Y = -WORLD_GRAVITY;

/** Bulk loose soil density (kg/m³) used to add real cargo weight to loader, excavator, and haul truck. */
export const DIRT_DENSITY_KG_PER_M3 = 1600;

export interface VehiclePhysicsProfile {
  readonly id: VehicleId;
  /** Dry curb / empty operating mass in kg. */
  readonly baseMassKg: number;
  /** Rated drivetrain power at the wheels/tracks in Watts. */
  readonly enginePowerW: number;
  /** Maximum flat-ground tractive acceleration cap (m/s²) from drivetrain gearing & tire bite. */
  readonly maxTractiveAccel: number;
  /** Peak dry off-road tire/track friction coefficient (`mu`) before rain/mud/loose penalties. */
  readonly gripMu: number;
  /** Kinetic slip retention factor when tires break traction on an overly steep climb [0.45..0.85]. */
  readonly spinSlipRetention: number;
  /** Stationary holding friction (`mu_static`) before parking-brake-off rolling or cleat slip begins. */
  readonly staticHoldMu: number;
  /** Steepest slope angle (deg) comfortably climbable under dry conditions (config reference limit). */
  readonly maxDryClimbDeg: number;
  /** Slope angle (deg) beyond which wheelspin stalls climb and pulls the vehicle backward. */
  readonly stallSlideDeg: number;
  /** Rolling resistance multiplier [0.012..0.065]. */
  readonly rollingResist: number;
}

export const VEHICLE_PHYSICS_CONFIG: Record<VehicleId, VehiclePhysicsProfile> = {
  player: {
    id: 'player',
    baseMassKg: 80,
    enginePowerW: 950,
    maxTractiveAccel: 8.5,
    gripMu: 0.76,
    spinSlipRetention: 0.55,
    staticHoldMu: 0.55,
    maxDryClimbDeg: 34,
    stallSlideDeg: 40,
    rollingResist: 0.04,
  },
  dirtBike: {
    id: 'dirtBike',
    baseMassKg: 130,
    enginePowerW: 46_000,
    maxTractiveAccel: 16.0,
    gripMu: 0.96,
    spinSlipRetention: 0.62,
    staticHoldMu: 0.08,
    maxDryClimbDeg: 35,
    stallSlideDeg: 41,
    rollingResist: 0.022,
  },
  jeep: {
    id: 'jeep',
    baseMassKg: 2000,
    enginePowerW: 235_000,
    maxTractiveAccel: 17.5,
    gripMu: 0.96,
    spinSlipRetention: 0.58,
    staticHoldMu: 0.06,
    maxDryClimbDeg: 38,
    stallSlideDeg: 44,
    rollingResist: 0.024,
  },
  wheelLoader: {
    id: 'wheelLoader',
    baseMassKg: 15_000,
    enginePowerW: 390_000,
    maxTractiveAccel: 7.8,
    gripMu: 0.78,
    spinSlipRetention: 0.64,
    staticHoldMu: 0.08,
    maxDryClimbDeg: 30,
    stallSlideDeg: 36,
    rollingResist: 0.032,
  },
  excavator: {
    id: 'excavator',
    baseMassKg: 22_000,
    enginePowerW: 420_000,
    maxTractiveAccel: 6.8,
    gripMu: 0.90,
    spinSlipRetention: 0.72,
    staticHoldMu: 0.31, // Track cleats hold slopes up to ~18 deg cleanly
    maxDryClimbDeg: 32,
    stallSlideDeg: 38,
    rollingResist: 0.055,
  },
  haulTruck: {
    id: 'haulTruck',
    baseMassKg: 80_000,
    enginePowerW: 1_150_000,
    maxTractiveAccel: 4.9,
    gripMu: 0.52,
    spinSlipRetention: 0.58,
    staticHoldMu: 0.055,
    maxDryClimbDeg: 22,
    stallSlideDeg: 26,
    rollingResist: 0.028,
  },
};

export interface SlopeDriveInput {
  profile: VehiclePhysicsProfile;
  totalMassKg: number;
  currentSpeedMs: number;
  throttle: number;
  maxFwdSpeedMs: number;
  maxRevSpeedMs: number;
  /** Signed normal dot forward (`< 0` means facing UPHILL, `> 0` means facing DOWNHILL). */
  downhillFwd: number;
  /** Surface normal Y (`cos(slopeAngle)`). */
  normalY: number;
  /** Surface grip multiplier (weather rain * loose soil * water drag, [0.25..1.15]). */
  surfaceGripMul: number;
  waterDepth: number;
  looseDepth: number;
  parkingBrake: boolean;
  footBrake: boolean;
  dt: number;
  /** Optional grip override (e.g., Trail bike high-torque tire mu). */
  gripMuOverride?: number;
  /** Optional engine power override in Watts (e.g., Motocross vs Trail). */
  enginePowerWOverride?: number;
}

export interface SlopeDriveResult {
  nextSpeedMs: number;
  /** Normalized tire/track slip intensity [0..1] for wheel-spin FX & audio. */
  wheelSpin: number;
  /** Normalized engine/climb strain [0..1] for engine pitch & deeper load sound. */
  engineStrain: number;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function moveToward(cur: number, target: number, maxDelta: number): number {
  if (Math.abs(target - cur) <= maxDelta) return target;
  return cur + Math.sign(target - cur) * maxDelta;
}

/**
 * Computes longitudinal velocity update under real mass, `9.81 m/s²` gravity slope pull,
 * drivetrain power limit, surface traction (`mu * N`), run-up momentum, wheelspin stall,
 * and rolling/mud/water resistance.
 */
export function computeLongitudinalSlopeStep(p: SlopeDriveInput): SlopeDriveResult {
  const mass = Math.max(50, p.totalMassKg);
  const cosTheta = clamp(p.normalY, 0.2, 1.0);
  const sinSigned = clamp(p.downhillFwd, -0.96, 0.96);

  // Gravitational pull along heading (m * g * sin(theta), downhill = + in downhill direction)
  const gravAccel = WORLD_GRAVITY * sinSigned;

  // Effective surface friction drops in mud, rain, loose soil, and water
  const baseMu = p.gripMuOverride ?? p.profile.gripMu;
  const loadMassRatio = clamp(p.profile.baseMassKg / mass, 0.55, 1.0);
  const loosePenalty = 1 - clamp(p.looseDepth * 0.22, 0, 0.28);
  const waterPenalty = 1 / (1 + p.waterDepth * 0.52);
  // Deep-lug off-road tires retain ~75% of dry bite even in wet mud, though speed & power delivery drop cleanly
  const gripWeather = clamp(0.45 + 0.55 * p.surfaceGripMul, 0.72, 1.15);
  const muEff = baseMu * gripWeather * loosePenalty * waterPenalty;

  // Normal-weighted maximum tire/track grip acceleration
  const maxGripAccel = muEff * WORLD_GRAVITY * cosTheta;

  // Engine power-limited drive force: F = P / max(vCorner, |v|) -> extra cargo mass naturally slows acceleration & climbs
  const powerW = p.enginePowerWOverride ?? p.profile.enginePowerW;
  const vSpeedAbs = Math.abs(p.currentSpeedMs);
  const powerLimitedAccel = powerW / (mass * Math.max(4.0, vSpeedAbs));
  const peakEngineAccel = Math.min(p.profile.maxTractiveAccel, powerLimitedAccel);

  let nextSpeed = p.currentSpeedMs;
  let wheelSpin = 0;
  let engineStrain = 0;

  if (p.parkingBrake || p.footBrake) {
    const brakeDecel = Math.max(12.0, maxGripAccel * 2.2) * (p.footBrake ? 1.35 : 1.0);
    nextSpeed = moveToward(nextSpeed, 0, brakeDecel * p.dt);
    const holdLimit = p.footBrake ? maxGripAccel * 1.4 : Math.max(p.profile.staticHoldMu * WORLD_GRAVITY, maxGripAccel * 0.92);
    if (!p.footBrake && Math.abs(gravAccel) > holdLimit) {
      nextSpeed += (gravAccel - Math.sign(gravAccel) * holdLimit) * 0.45 * p.dt;
    }
    return { nextSpeedMs: nextSpeed, wheelSpin: 0, engineStrain: 0 };
  }

  if (Math.abs(p.throttle) > 0.05) {
    const driveDir = Math.sign(p.throttle);
    const mag = Math.min(1, Math.abs(p.throttle));
    const cargoTopFactor = p.profile.id === 'haulTruck' || p.profile.id === 'wheelLoader'
      ? clamp(0.76 + 0.24 * loadMassRatio, 0.58, 1.0)
      : 1.0;
    const speedLimit =
      (driveDir > 0 ? p.maxFwdSpeedMs : p.maxRevSpeedMs) *
      mag *
      cargoTopFactor *
      clamp(0.42 + 0.58 * p.surfaceGripMul, 0.72, 1.0) *
      (1 - clamp(p.looseDepth * 0.14, 0, 0.22));

    // Check if slope demand against drive direction exceeds tire grip!
    const uphillDemand = driveDir * sinSigned < 0 ? Math.abs(gravAccel) : 0;
    const tractionExceeds = uphillDemand > maxGripAccel * 0.98;

    if (tractionExceeds) {
      // Too steep for current grip: wheels spin & lose bite -> kinetic grip drops, gravity pulls vehicle backward!
      const slipRatio = clamp((uphillDemand - maxGripAccel * 0.98) / Math.max(1.2, maxGripAccel), 0, 1);
      wheelSpin = clamp(0.35 + slipRatio * 0.65, 0.35, 1.0);
      engineStrain = 1.0;

      const slippingGripAccel = maxGripAccel * lerp(p.profile.spinSlipRetention, 0.48, slipRatio);
      const netAccel = driveDir * Math.min(peakEngineAccel, slippingGripAccel) * mag + gravAccel - 0.18 * WORLD_GRAVITY * p.profile.rollingResist * Math.sign(nextSpeed);
      nextSpeed += netAccel * p.dt;
    } else {
      // Climbable gradient: acceleration & top uphill equilibrium depend cleanly on P/m vs m*g*sin(theta)
      const desiredVel = driveDir * speedLimit;
      const availableAccel = Math.min(peakEngineAccel, maxGripAccel) * mag;
      // Compute smooth equilibrium cap when engine power balances gravity resistance: P = m * (a_resist + g*sin) * v_eq
      const uphillPowerCap =
        uphillDemand > 0.2
          ? Math.min(
              speedLimit,
              powerW / (mass * Math.max(0.85, uphillDemand + p.profile.rollingResist * WORLD_GRAVITY)),
            )
          : speedLimit;
      const effectiveTarget = driveDir * Math.min(Math.abs(desiredVel), Math.max(1.4, uphillPowerCap));

      if (driveDir * nextSpeed < driveDir * effectiveTarget) {
        const netUp = Math.max(0.45, availableAccel - uphillDemand * 0.35);
        nextSpeed = moveToward(nextSpeed, effectiveTarget, netUp * p.dt);
      } else {
        // Above equilibrium uphill speed (e.g. entering climb with a run-up!) -> real gravity & drag slow smoothly!
        const bleedAccel = uphillDemand * 0.85 + p.profile.rollingResist * WORLD_GRAVITY + 0.85;
        nextSpeed = moveToward(nextSpeed, effectiveTarget, bleedAccel * p.dt);
      }

      engineStrain = clamp(
        uphillDemand / Math.max(1.0, maxGripAccel) * 0.72 + (1 - loadMassRatio) * 0.45,
        0,
        1,
      );
      if (uphillDemand > maxGripAccel * 0.72) {
        wheelSpin = clamp((uphillDemand - maxGripAccel * 0.72) / (maxGripAccel * 0.28), 0, 0.55);
      }
    }
  } else {
    // Coasting / parked in neutral: gravity rolls vehicle downhill once slope beats static hold & rolling drag
    const staticHold = p.profile.staticHoldMu * WORLD_GRAVITY * cosTheta;
    const rollResistAccel = p.profile.rollingResist * WORLD_GRAVITY + p.looseDepth * 1.15 + p.waterDepth * 2.1;
    if (Math.abs(gravAccel) > staticHold && Math.abs(nextSpeed) < 0.15) {
      nextSpeed += (gravAccel - Math.sign(gravAccel) * staticHold * 0.5) * p.dt;
    } else if (Math.abs(nextSpeed) >= 0.08) {
      const drag = Math.exp(-(0.45 + p.looseDepth * 0.9 + p.waterDepth * 1.8) * p.dt);
      nextSpeed = (nextSpeed + gravAccel * p.dt) * drag;
      nextSpeed = moveToward(nextSpeed, 0, rollResistAccel * 0.28 * p.dt);
    } else {
      nextSpeed = 0;
    }
  }

  return {
    nextSpeedMs: nextSpeed,
    wheelSpin,
    engineStrain,
  };
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
