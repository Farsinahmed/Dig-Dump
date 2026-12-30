import {
  ADDRESS_CLAMP_TO_EDGE,
  Color,
  EnvLighting,
  FILTER_LINEAR,
  GraphicsDevice,
  PIXELFORMAT_RGBA8,
  TEXTUREPROJECTION_EQUIRECT,
  TEXTURETYPE_DEFAULT,
  Texture,
  Vec3,
} from 'playcanvas';
import type { AtmosphereSample } from './atmosphere';

const EQUI_W = 128;
const EQUI_H = 64;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/**
 * Generates and maintains a lightweight equirectangular sky copy (with sun brightness
 * strictly clamped so the directional sun never counts twice) and compiles it into a
 * PlayCanvas prefiltered HDRI `envAtlas` for soft sky ambient and reflections.
 */
export class HdriSkyRig {
  private readonly equirectPixels = new Uint8Array(EQUI_W * EQUI_H * 4);
  private readonly equirectTex: Texture;
  private lightingSource: Texture | null = null;
  readonly envAtlas: Texture;

  private lastSunY = Number.NaN;
  private lastRain = -1;
  private lastNight = -1;

  constructor(device: GraphicsDevice) {
    void device;
    this.equirectTex = new Texture(device, {
      name: 'HdriSkyCopySource',
      width: EQUI_W,
      height: EQUI_H,
      format: PIXELFORMAT_RGBA8,
      type: TEXTURETYPE_DEFAULT,
      projection: TEXTUREPROJECTION_EQUIRECT,
      addressU: ADDRESS_CLAMP_TO_EDGE,
      addressV: ADDRESS_CLAMP_TO_EDGE,
      minFilter: FILTER_LINEAR,
      magFilter: FILTER_LINEAR,
      mipmaps: false,
      flipY: false,
      levels: [this.equirectPixels as never],
    });

    this.paintSkyCopy(
      new Color(0.32, 0.62, 0.90),
      new Color(0.62, 0.84, 0.97),
      new Color(1.0, 0.94, 0.82),
      new Vec3(0.4, 0.7, 0.5),
      0,
      0,
    );
    this.lightingSource = EnvLighting.generateLightingSource(this.equirectTex, { size: 64 });
    this.envAtlas = EnvLighting.generateAtlas(this.lightingSource, {
      size: 256,
      numReflectionSamples: 256,
      numAmbientSamples: 512,
    });
  }

  private paintSkyCopy(
    zenith: Color,
    horizon: Color,
    sunGlow: Color,
    sunDir: Vec3,
    rainIntensity: number,
    nightFactor: number,
  ): void {
    const rain = clamp01(rainIntensity);
    const sx = sunDir.x;
    const sy = sunDir.y;
    const sz = sunDir.z;
    const sLen = Math.hypot(sx, sy, sz) || 1;
    const sNx = sx / sLen;
    const sNy = sy / sLen;
    const sNz = sz / sLen;
    // Limit the sun brightness inside this sky copy so the directional sun doesn't double-count
    const sunHaloCap = 0.14 * smoothstep(-0.08, 0.22, sNy) * (1 - rain * 0.85);

    // Lower hemisphere ground bounce (forest moss/soil in day, cool slate at night)
    const gR = 0.26 * (1 - nightFactor) + 0.06 * nightFactor;
    const gG = 0.30 * (1 - nightFactor) + 0.08 * nightFactor;
    const gB = 0.20 * (1 - nightFactor) + 0.12 * nightFactor;

    let off = 0;
    for (let y = 0; y < EQUI_H; y++) {
      // Row 0 = zenith (+Y), row H-1 = nadir (-Y) matching PlayCanvas sampleEquirect
      const v = 1.0 - (y + 0.5) / EQUI_H;
      const theta = (v - 0.5) * Math.PI;
      const cosT = Math.cos(theta);
      const dirY = Math.sin(theta);

      for (let x = 0; x < EQUI_W; x++) {
        const u = (x + 0.5) / EQUI_W;
        const phi = (u - 0.5) * Math.PI * 2.0;
        const dirX = cosT * Math.sin(phi);
        const dirZ = cosT * Math.cos(phi);

        let r: number;
        let g: number;
        let b: number;

        if (dirY >= 0) {
          const skyFactor = Math.pow(clamp01(dirY), 0.55);
          r = horizon.r + (zenith.r - horizon.r) * skyFactor;
          g = horizon.g + (zenith.g - horizon.g) * skyFactor;
          b = horizon.b + (zenith.b - horizon.b) * skyFactor;

          if (rain > 0.01) {
            const stormGrey = 0.28 * (1 - nightFactor) + 0.08 * nightFactor;
            r = r + (stormGrey - r) * rain * 0.72;
            g = g + (stormGrey + 0.02 - g) * rain * 0.72;
            b = b + (stormGrey + 0.05 - b) * rain * 0.72;
          }

          if (sunHaloCap > 0.002) {
            const dot = Math.max(0, dirX * sNx + dirY * sNy + dirZ * sNz);
            const halo = smoothstep(0.65, 0.995, dot) * sunHaloCap;
            r += sunGlow.r * halo;
            g += sunGlow.g * halo;
            b += sunGlow.b * halo;
          }
        } else {
          const groundBlend = Math.pow(clamp01(-dirY * 2.4), 0.75);
          r = horizon.r + (gR - horizon.r) * groundBlend;
          g = horizon.g + (gG - horizon.g) * groundBlend;
          b = horizon.b + (gB - horizon.b) * groundBlend;
        }

        this.equirectPixels[off++] = Math.min(255, Math.max(0, Math.round(r * 255)));
        this.equirectPixels[off++] = Math.min(255, Math.max(0, Math.round(g * 255)));
        this.equirectPixels[off++] = Math.min(255, Math.max(0, Math.round(b * 255)));
        this.equirectPixels[off++] = 255;
      }
    }
  }

  update(sample: AtmosphereSample, rainIntensity: number): boolean {
    const rain = clamp01(rainIntensity);
    const changed =
      !Number.isFinite(this.lastSunY) ||
      Math.abs(sample.sunHeight - this.lastSunY) > 0.06 ||
      Math.abs(rain - this.lastRain) > 0.1 ||
      Math.abs(sample.nightFactor - this.lastNight) > 0.06;
    if (!changed) return false;

    this.lastSunY = sample.sunHeight;
    this.lastRain = rain;
    this.lastNight = sample.nightFactor;

    this.paintSkyCopy(
      sample.skyZenith,
      sample.skyHorizon,
      sample.sunGlow,
      sample.sunDir,
      rain,
      sample.nightFactor,
    );
    const rawTex = this.equirectTex as unknown as {
      _levels: unknown[];
      _levelsUpdated: boolean[];
    };
    rawTex._levels = [this.equirectPixels];
    rawTex._levelsUpdated = [true];
    this.equirectTex.upload();

    if (this.lightingSource) {
      EnvLighting.generateLightingSource(this.equirectTex, {
        size: 64,
        target: this.lightingSource,
      });
      EnvLighting.generateAtlas(this.lightingSource, {
        size: 256,
        numReflectionSamples: 256,
        numAmbientSamples: 512,
        target: this.envAtlas,
      });
    }
    return true;
  }

  destroy(): void {
    this.equirectTex.destroy();
    this.lightingSource?.destroy();
    this.lightingSource = null;
    this.envAtlas.destroy();
  }
}
