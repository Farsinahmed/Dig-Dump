export interface WindState {
  /** Normalized wind intensity (~0.20 calm breeze -> ~2.10 heavy storm gusts). */
  strength: number;
  /** Current normalized gust envelope [0..1]. */
  gust: number;
  /** World-space horizontal wind speed in m/s (~2.5 m/s breeze -> ~18+ m/s heavy storm). */
  speedMs: number;
  /** Normalized wind direction vector X/Z. */
  dirX: number;
  dirZ: number;
  /** Wind velocity components in m/s. */
  windVx: number;
  windVz: number;
  /** Audio multiplier for wind howl & leaf rustle gains. */
  audioFactor: number;
  /** Wind direction angle in degrees. */
  angleDeg: number;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-5, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Continuous wind simulation:
 * - Light gentle breeze on clear days with occasional rolling gusts
 * - Much stronger wind during rain, strongest in heavy storm rain
 * - Smooth exponential transitions on speed, gusts, and wind direction
 */
export class WindSystem {
  private simTime = 0;
  private gustTimer = 4.5;
  private gustDuration = 3.2;
  private gustElapsed = 0;
  private gustActive = false;
  private gustPeak = 0.35;

  private curStrength = 0.26;
  private curGust = 0;
  private curAngleRad = 0.62;

  private state: WindState = {
    strength: 0.26,
    gust: 0,
    speedMs: 2.6,
    dirX: Math.sin(0.62),
    dirZ: Math.cos(0.62),
    windVx: Math.sin(0.62) * 2.6,
    windVz: Math.cos(0.62) * 2.6,
    audioFactor: 0.55,
    angleDeg: (0.62 * 180) / Math.PI,
  };

  step(dt: number, rainIntensity: number, overrideWindStrength?: number | null): WindState {
    const safeDt = clamp(dt, 0, 0.1);
    this.simTime += safeDt;
    const rain = clamp(rainIntensity, 0, 1);

    // Schedule natural occasional gusts (more frequent & stronger during rain)
    if (!this.gustActive) {
      this.gustTimer -= safeDt * (1 + rain * 0.8);
      if (this.gustTimer <= 0) {
        this.gustActive = true;
        this.gustElapsed = 0;
        this.gustDuration = 2.8 + Math.random() * 2.6;
        this.gustPeak = 0.45 + Math.random() * 0.55;
      }
    } else {
      this.gustElapsed += safeDt;
      if (this.gustElapsed >= this.gustDuration) {
        this.gustActive = false;
        this.gustTimer = 6.0 + Math.random() * (9.5 - rain * 4.5);
      }
    }

    let rawGust = 0;
    if (this.gustActive) {
      const p = clamp(this.gustElapsed / Math.max(0.1, this.gustDuration), 0, 1);
      // Asymmetric swell: faster rise, slower natural decay
      const rise = smoothstep(0, 0.32, p);
      const decay = 1 - smoothstep(0.32, 1, p);
      rawGust = Math.min(rise, decay) * this.gustPeak;
    }
    const harmonicGust = Math.max(
      0,
      Math.sin(this.simTime * 0.31) * 0.14 + Math.sin(this.simTime * 0.77 + 1.4) * 0.08,
    );
    const targetGust = clamp(rawGust + harmonicGust, 0, 1);
    this.curGust += (targetGust - this.curGust) * (1 - Math.exp(-2.8 * safeDt));

    // Base strength scales smoothly from calm clear breeze -> drizzle -> normal rain -> heavy gale
    const baseCalm = 0.24;
    const rainBoost = rain * 0.85 + rain * rain * 0.48; // +1.33 at heavy 1.0 rain
    const gustStrength = this.curGust * (0.28 + rain * 0.48);
    const targetStrength =
      typeof overrideWindStrength === 'number'
        ? clamp(overrideWindStrength, 0, 2.5)
        : baseCalm + rainBoost + gustStrength;

    // Smooth response so trees, grass, rain, antenna, and sound transition organically
    this.curStrength += (targetStrength - this.curStrength) * (1 - Math.exp(-1.65 * safeDt));

    // Subtle shifting wind direction (+ small gust swirl)
    const targetAngle =
      0.62 +
      Math.sin(this.simTime * 0.045) * 0.42 +
      Math.sin(this.simTime * 0.13) * 0.14 +
      this.curGust * 0.12;
    this.curAngleRad += (targetAngle - this.curAngleRad) * (1 - Math.exp(-0.8 * safeDt));

    const dirX = Math.sin(this.curAngleRad);
    const dirZ = Math.cos(this.curAngleRad);
    const speedMs = this.curStrength * 10.2;

    this.state = {
      strength: this.curStrength,
      gust: this.curGust,
      speedMs,
      dirX,
      dirZ,
      windVx: dirX * speedMs,
      windVz: dirZ * speedMs,
      audioFactor: clamp(0.32 + this.curStrength * 1.15 + this.curGust * 0.35, 0.25, 2.8),
      angleDeg: (this.curAngleRad * 180) / Math.PI,
    };
    return this.state;
  }

  getState(): WindState {
    return this.state;
  }
}
