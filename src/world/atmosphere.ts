import {
  ADDRESS_CLAMP_TO_EDGE,
  BUFFER_DYNAMIC,
  BoundingBox,
  Color,
  Entity,
  FILTER_LINEAR,
  GraphicsDevice,
  Mat4,
  Mesh,
  MeshInstance,
  PIXELFORMAT_RGBA8,
  PlaneGeometry,
  Quat,
  ShaderMaterial,
  StandardMaterial,
  Texture,
  Vec2,
  Vec3,
  VertexBuffer,
  VertexFormat,
} from 'playcanvas';
import { PALETTE, hexColor } from '../core/palette';
import type { ToonMaterialFactory } from '../core/toonMaterial';
import { aimSpotLightEntity, type VehicleLightingState } from '../vehicles/vehicleLighting';
import { syncEntityBoundsFromMatrices } from './viewCulling';
import { getRiverPathPoints } from './forestTerrain';
import { HdriSkyRig } from './hdriSky';

/**
 * Single configurable real-time duration for one full 24-hour game cycle.
 * 1440 real seconds = 24 real minutes (~12 minutes day, ~12 minutes night).
 */
export const GAME_DAY_REAL_SECONDS = 24 * 60;
export const DEFAULT_TIME_OF_DAY = 0.39; // ~09:20 bright sunny morning start

export interface AtmosphereSample {
  timeOfDay: number;
  sunDir: Vec3;
  moonDir: Vec3;
  sunHeight: number;
  lightDir: Vec3;
  lightColor: Color;
  lightIntensity: number;
  skyZenith: Color;
  skyHorizon: Color;
  sunGlow: Color;
  ambientColor: Color;
  fogColor: Color;
  fogStart: number;
  fogEnd: number;
  exposure: number;
  starIntensity: number;
  nightFactor: number;
  morningFogFactor: number;
  clockText: string;
  phaseIcon: string;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * clamp(t, 0, 1);
}

export function formatTimeOfDay(timeOfDay: number): string {
  const wrapped = ((timeOfDay % 1) + 1) % 1;
  const totalMinutes = Math.floor(wrapped * 24 * 60);
  const hh = Math.floor(totalMinutes / 60) % 24;
  const mm = totalMinutes % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

interface SkyKeyframe {
  t: number;
  zenith: Color;
  horizon: Color;
  fog: Color;
  ambient: Color;
  sunLight: Color;
  sunGlow: Color;
}

const KEYFRAMES: readonly SkyKeyframe[] = [
  {
    t: 0.0, // Midnight
    zenith: hexColor('#0B1528'),
    horizon: hexColor('#1C2D48'),
    fog: hexColor('#1A293F'),
    ambient: new Color(0.24, 0.3, 0.42),
    sunLight: hexColor('#8CB6EC'),
    sunGlow: hexColor('#293D5E'),
  },
  {
    t: 0.21, // Pre-dawn
    zenith: hexColor('#1D2B4F'),
    horizon: hexColor('#5B4A6E'),
    fog: hexColor('#4E4766'),
    ambient: new Color(0.32, 0.33, 0.42),
    sunLight: hexColor('#A8C4EC'),
    sunGlow: hexColor('#FF955C'),
  },
  {
    t: 0.27, // Golden Sunrise (06:28)
    zenith: hexColor('#5CA5DE'),
    horizon: hexColor('#FFD299'),
    fog: hexColor('#FBD19C'),
    ambient: new Color(0.46, 0.42, 0.36),
    sunLight: hexColor('#FFCE94'),
    sunGlow: hexColor('#FFD79A'),
  },
  {
    t: 0.38, // Warm Sunny Day
    zenith: hexColor('#3A92EE'),
    horizon: hexColor('#8ED2FA'),
    fog: new Color(0.78, 1.02, 1.18),
    ambient: new Color(0.44, 0.48, 0.40),
    sunLight: hexColor(PALETTE.sunLight),
    sunGlow: hexColor(PALETTE.fogWarm),
  },
  {
    t: 0.52, // High Noon
    zenith: hexColor('#429AF4'),
    horizon: hexColor('#94D6FC'),
    fog: new Color(0.80, 1.04, 1.20),
    ambient: new Color(0.47, 0.50, 0.42),
    sunLight: hexColor('#FFF8E6'),
    sunGlow: hexColor('#FFF0CF'),
  },
  {
    t: 0.72, // Sunset
    zenith: hexColor('#577BB5'),
    horizon: hexColor('#FF9B63'),
    fog: hexColor('#F2A170'),
    ambient: new Color(0.44, 0.38, 0.35),
    sunLight: hexColor('#FFB174'),
    sunGlow: hexColor('#FFAE6E'),
  },
  {
    t: 0.8, // Dusk / Twilight
    zenith: hexColor('#16213C'),
    horizon: hexColor('#3A3759'),
    fog: hexColor('#29314A'),
    ambient: new Color(0.28, 0.31, 0.42),
    sunLight: hexColor('#9CC0F0'),
    sunGlow: hexColor('#D9785C'),
  },
  {
    t: 1.0, // Midnight wrap
    zenith: hexColor('#0B1528'),
    horizon: hexColor('#1C2D48'),
    fog: hexColor('#1A293F'),
    ambient: new Color(0.24, 0.3, 0.42),
    sunLight: hexColor('#8CB6EC'),
    sunGlow: hexColor('#293D5E'),
  },
];

function sampleKeyframeColors(t: number): {
  zenith: Color;
  horizon: Color;
  fog: Color;
  ambient: Color;
  sunLight: Color;
  sunGlow: Color;
} {
  let a = KEYFRAMES[0];
  let b = KEYFRAMES[KEYFRAMES.length - 1];
  for (let i = 0; i < KEYFRAMES.length - 1; i++) {
    if (t >= KEYFRAMES[i].t && t <= KEYFRAMES[i + 1].t) {
      a = KEYFRAMES[i];
      b = KEYFRAMES[i + 1];
      break;
    }
  }
  const span = Math.max(1e-4, b.t - a.t);
  const k = clamp((t - a.t) / span, 0, 1);
  return {
    zenith: new Color().lerp(a.zenith, b.zenith, k),
    horizon: new Color().lerp(a.horizon, b.horizon, k),
    fog: new Color().lerp(a.fog, b.fog, k),
    ambient: new Color().lerp(a.ambient, b.ambient, k),
    sunLight: new Color().lerp(a.sunLight, b.sunLight, k),
    sunGlow: new Color().lerp(a.sunGlow, b.sunGlow, k),
  };
}

/**
 * Pure deterministic evaluator for sun/moon orbital lighting, night stars, rain darkening,
 * morning valley/river fog, and warm daytime color grading.
 */
export function computeAtmosphereSample(
  rawTimeOfDay: number,
  rainIntensity = 0,
  riverDensityBias = 0,
  morningFogOverride: number | null = null,
): AtmosphereSample {
  const timeOfDay = ((rawTimeOfDay % 1) + 1) % 1;
  const cols = sampleKeyframeColors(timeOfDay);

  // Orbit angle: 0.25 (06:00) = horizon East, 0.50 (12:00) = zenith, 0.75 (18:00) = West horizon
  const orbitRad = (timeOfDay - 0.25) * Math.PI * 2;
  const sx = Math.cos(orbitRad) * 0.82;
  const sy = Math.sin(orbitRad) * 0.88;
  const sz = 0.42 + Math.cos(orbitRad * 0.5) * 0.22;
  const sunDir = new Vec3(sx, sy, sz).normalize();
  const moonDir = new Vec3(-sx * 0.9, Math.max(0.28, -sy * 0.85), -sz * 0.85).normalize();

  const sunHeight = sunDir.y;
  const nightFactor = smoothstep(0.06, -0.14, sunHeight);
  const starIntensity = smoothstep(-0.04, -0.22, sunHeight);

  // Keep shadow direction locked to Sun during day, Moon during night (playable shadows 24/7)
  const lightDir = sunHeight >= -0.04 ? sunDir.clone() : moonDir.clone();
  const dayLightIntensity = lerp(0.62, 1.85, smoothstep(0.0, 0.45, sunHeight));
  const nightLightIntensity = 0.52;
  let lightIntensity = lerp(dayLightIntensity, nightLightIntensity, nightFactor);

  // Storm rain overcast dampening
  const rain = clamp(rainIntensity, 0, 1);
  if (rain > 0.01) {
    lightIntensity *= 1 - rain * 0.42;
    const stormFog = new Color(0.32, 0.36, 0.4);
    cols.fog.lerp(cols.fog, stormFog, rain * 0.65);
    cols.ambient.lerp(cols.ambient, new Color(0.34, 0.38, 0.44), rain * 0.5);
  }

  // Morning Fog: peaks around sunrise (05:15..08:45), thickens near rivers & low ground
  let baseMorningFog =
    morningFogOverride !== null
      ? clamp(morningFogOverride, 0, 1)
      : smoothstep(0.18, 0.25, timeOfDay) * (1 - smoothstep(0.28, 0.38, timeOfDay));
  if (morningFogOverride === null) {
    // Natural day-to-day density variation (light mist vs thick morning blanket)
    const daySeed = Math.floor(rawTimeOfDay);
    const vary = 0.55 + 0.45 * Math.abs(Math.sin(daySeed * 19.37 + 1.1));
    baseMorningFog *= vary;
  }
  const effectiveMorningFog = clamp(baseMorningFog * (0.65 + riverDensityBias * 0.85), 0, 1);

  if (effectiveMorningFog > 0.02) {
    const sunriseTint = new Color().lerp(hexColor('#FCE2B8'), hexColor('#C8DFEC'), nightFactor * 0.4);
    cols.fog.lerp(cols.fog, sunriseTint, effectiveMorningFog * 0.68);
  }

  const baseFogStart = lerp(96, 62, nightFactor) * (1 - rain * 0.32);
  const baseFogEnd = lerp(330, 205, nightFactor) * (1 - rain * 0.35);
  const fogStart = Math.max(8, baseFogStart * (1 - effectiveMorningFog * 0.72));
  const fogEnd = Math.max(36, baseFogEnd * (1 - effectiveMorningFog * 0.62));

  const phaseIcon =
    timeOfDay >= 0.22 && timeOfDay < 0.32
      ? 'Sunrise'
      : timeOfDay >= 0.32 && timeOfDay < 0.7
        ? 'Day'
        : timeOfDay >= 0.7 && timeOfDay < 0.79
          ? 'Sunset'
          : 'Night';

  return {
    timeOfDay,
    sunDir,
    moonDir,
    sunHeight,
    lightDir,
    lightColor: cols.sunLight,
    lightIntensity,
    skyZenith: cols.zenith,
    skyHorizon: cols.horizon,
    sunGlow: cols.sunGlow,
    ambientColor: cols.ambient,
    fogColor: cols.fog,
    fogStart,
    fogEnd,
    exposure: lerp(1.62, 1.20, nightFactor),
    starIntensity,
    nightFactor,
    morningFogFactor: effectiveMorningFog,
    clockText: formatTimeOfDay(timeOfDay),
    phaseIcon,
  };
}

/**
 * Runtime sky, sun/moon directional shadow light, night vehicle headlight,
 * and quarry workstation lamp controller.
 */
export class AtmosphereController {
  private readonly linearTmp = new Color();
  private readonly headLightEntity: Entity;
  private readonly wsLampEntity: Entity;
  private readonly fogTargetPos = new Vec3();
  private readonly mistMat: StandardMaterial;
  private readonly mistVb: VertexBuffer;
  private readonly mistMi: MeshInstance;
  private readonly hdriSky: HdriSkyRig;
  private readonly mistMatrices = new Float32Array(28 * 16);
  private readonly scratchMat = new Mat4();
  private readonly scratchPos = new Vec3();
  private readonly scratchScl = new Vec3();
  private readonly identityQuat = new Quat();
  private lowQuality = false;
  private lastMistOpacity = -1;
  private lastMistNight = -1;

  constructor(
    device: GraphicsDevice,
    private readonly root: Entity,
    private readonly sunLightEntity: Entity,
    private readonly skyEntity: Entity,
    private readonly skyMaterial: ShaderMaterial,
    private readonly scene: {
      ambientLight: Color;
      exposure: number;
      envAtlas?: Texture | null;
      skyboxIntensity?: number;
      fog: { type: string; color: Color; start: number; end: number };
    },
    private readonly materials: ToonMaterialFactory,
  ) {
    this.hdriSky = new HdriSkyRig(device);
    this.scene.envAtlas = this.hdriSky.envAtlas;
    this.scene.skyboxIntensity = 0.85;
    // Non-shadow forward-downward spot beam on active vehicle (0 extra shadow passes)
    this.headLightEntity = new Entity('VehicleHeadlightSpot');
    this.headLightEntity.addComponent('light', {
      type: 'spot',
      color: hexColor('#FFF4D2'),
      intensity: 0,
      range: 46,
      innerConeAngle: 22,
      outerConeAngle: 44,
      castShadows: false,
    });
    this.root.addChild(this.headLightEntity);

    // Warm overhead point lamp illuminating the Quarry Workstation interior & doorway
    this.wsLampEntity = new Entity('WorkstationOverheadLamp');
    this.wsLampEntity.addComponent('light', {
      type: 'point',
      color: hexColor('#FFE8AC'),
      intensity: 0,
      range: 26,
      castShadows: false,
    });
    this.wsLampEntity.setPosition(-23.0, 5.2, -20.5);
    this.root.addChild(this.wsLampEntity);

    // Soft radial-faded mist sheets drifting low over river valley & flat ground (1 draw call, 0 shadows)
    const mistSize = 64;
    const mistPixels = new Uint8Array(mistSize * mistSize * 4);
    for (let y = 0; y < mistSize; y++) {
      for (let x = 0; x < mistSize; x++) {
        const nx = (x / (mistSize - 1)) * 2 - 1;
        const ny = (y / (mistSize - 1)) * 2 - 1;
        const r2 = nx * nx + ny * ny;
        const falloff = r2 >= 1 ? 0 : Math.pow(1 - r2, 2.2);
        const idx = (y * mistSize + x) * 4;
        mistPixels[idx] = 255;
        mistPixels[idx + 1] = 255;
        mistPixels[idx + 2] = 255;
        mistPixels[idx + 3] = Math.round(falloff * 255);
      }
    }
    const mistAlphaTex = new Texture(device, {
      width: mistSize,
      height: mistSize,
      format: PIXELFORMAT_RGBA8,
      mipmaps: true,
      minFilter: FILTER_LINEAR,
      magFilter: FILTER_LINEAR,
      addressU: ADDRESS_CLAMP_TO_EDGE,
      addressV: ADDRESS_CLAMP_TO_EDGE,
    });
    mistAlphaTex.lock().set(mistPixels);
    mistAlphaTex.unlock();

    const mistMesh = Mesh.fromGeometry(
      device,
      new PlaneGeometry({ halfExtents: new Vec2(1.0, 1.0) }),
    );
    this.mistMat = materials.getToonMaterial({
      color: '#FCE4BC',
      emissive: '#FFE0B0',
      emissiveIntensity: 0.22,
      opacity: 0.01,
      depthWrite: false,
      keyTag: 'morning-river-mist-soft',
    });
    this.mistMat.opacityMap = mistAlphaTex;
    this.mistMat.opacityMapChannel = 'a';
    this.mistMat.twoSidedLighting = true;
    this.mistMat.update();
    const vbFormat = VertexFormat.getDefaultInstancingFormat(device);
    this.mistVb = new VertexBuffer(device, vbFormat, 28, {
      data: this.mistMatrices.buffer as ArrayBuffer,
      usage: BUFFER_DYNAMIC,
    });
    this.mistMi = new MeshInstance(mistMesh, this.mistMat);
    this.mistMi.setInstancing(this.mistVb, true);
    this.mistMi.instancingCount = 0;

    const mistEntity = new Entity('MorningRiverHeightFog');
    mistEntity.addComponent('render', {
      meshInstances: [this.mistMi],
      castShadows: false,
      receiveShadows: false,
    });
    if (mistEntity.render) {
      mistEntity.render.customAabb = new BoundingBox(new Vec3(0, 6, 0), new Vec3(120, 30, 120));
    }
    this.root.addChild(mistEntity);
  }

  setLowQuality(low: boolean): void {
    this.lowQuality = low;
  }

  update(
    timeOfDay: number,
    rainIntensity: number,
    morningFogOverride: number | null,
    playerX: number,
    playerY: number,
    playerZ: number,
    playerYawDeg: number,
    isVehicleSeated: boolean,
    riverDist: number,
    riverHalfW: number,
    camX = playerX,
    camY = playerY,
    camZ = playerZ,
    activeLightPose: VehicleLightingState | null = null,
    headlightsOn = false,
  ): AtmosphereSample {
    // Thickest morning fog over river & low elevation (y < 3m)
    const nearRiverFactor = 1 - smoothstep(riverHalfW, riverHalfW + 55, riverDist);
    const lowGroundFactor = 1 - smoothstep(-1, 8, playerY);
    const riverBias = clamp(nearRiverFactor * 0.7 + lowGroundFactor * 0.45, 0, 1);

    const sample = computeAtmosphereSample(
      timeOfDay,
      rainIntensity,
      riverBias,
      morningFogOverride,
    );

    this.skyEntity.setPosition(camX, camY, camZ);
    this.fogTargetPos.set(playerX, playerY, playerZ);

    const sunComp = this.sunLightEntity.light;
    if (sunComp) {
      sunComp.color = sample.lightColor;
      sunComp.intensity = sample.lightIntensity;
    }
    this.sunLightEntity.setPosition(
      playerX + sample.lightDir.x * 58,
      playerY + Math.max(12, sample.lightDir.y * 58),
      playerZ + sample.lightDir.z * 58,
    );
    this.sunLightEntity.lookAt(this.fogTargetPos);

    this.scene.ambientLight = sample.ambientColor;
    this.scene.exposure = sample.exposure;
    this.scene.skyboxIntensity = lerp(0.76, 0.5, sample.nightFactor) * (1 - rainIntensity * 0.18);
    this.hdriSky.update(sample, rainIntensity);
    this.scene.fog.color = sample.fogColor;
    this.scene.fog.start = this.lowQuality ? Math.max(8, sample.fogStart * 0.72) : sample.fogStart;
    this.scene.fog.end = this.lowQuality ? Math.max(48, sample.fogEnd * 0.62) : sample.fogEnd;

    // Match SkyDome HDR radiance with Filmic fog calibration so horizon mountains fade
    // invisibly into a crisp, sunlit blue sky while keeping night/rain tones natural.
    const dayScaleR = lerp(1.38, 1.05, sample.nightFactor) * (1 - clamp(rainIntensity, 0, 1) * 0.25);
    const dayScaleG = lerp(1.62, 1.08, sample.nightFactor) * (1 - clamp(rainIntensity, 0, 1) * 0.25);
    const dayScaleB = lerp(2.05, 1.15, sample.nightFactor) * (1 - clamp(rainIntensity, 0, 1) * 0.25);
    const toSkyLin = (c: Color): [number, number, number] => {
      this.linearTmp.linear(c);
      return [
        this.linearTmp.r * dayScaleR,
        this.linearTmp.g * dayScaleG,
        this.linearTmp.b * dayScaleB,
      ];
    };
    const glowScale = lerp(1.65, 1.1, sample.nightFactor);
    this.skyMaterial.setParameter('uZenithColor', toSkyLin(sample.skyZenith));
    this.skyMaterial.setParameter('uHorizonColor', toSkyLin(sample.skyHorizon));
    this.linearTmp.linear(sample.sunGlow);
    this.skyMaterial.setParameter('uSunGlowColor', [
      this.linearTmp.r * glowScale,
      this.linearTmp.g * glowScale,
      this.linearTmp.b * glowScale,
    ]);
    this.skyMaterial.setParameter('uSunDir', [sample.sunDir.x, sample.sunDir.y, sample.sunDir.z]);
    this.skyMaterial.setParameter('uMoonDir', [sample.moonDir.x, sample.moonDir.y, sample.moonDir.z]);
    this.skyMaterial.setParameter('uStarIntensity', sample.starIntensity);
    this.skyMaterial.setParameter('uRainDarkness', clamp(rainIntensity, 0, 1));

    const beamStrength = Math.max(sample.nightFactor, sample.morningFogFactor * 0.85);
    this.materials.setLampBrightnessMultiplier(0.35 + beamStrength * 1.9);

    // Update sunrise height mist ribbons drifting above the nearest river corridor
    const mistStrength = sample.morningFogFactor;
    if (mistStrength > 0.04) {
      const pts = getRiverPathPoints();
      const budget = this.lowQuality ? 10 : 24;
      let count = 0;
      for (let i = 0; i < pts.length && count < budget; i += Math.max(1, Math.floor(pts.length / budget))) {
        const p = pts[i];
        if (Math.hypot(p.x - playerX, p.z - playerZ) > 260) continue;
        const rad = p.halfWidth * 1.65;
        this.scratchPos.set(p.x, p.surfaceY + 0.7 + (i % 3) * 0.35, p.z);
        this.scratchScl.set(rad, 1, rad);
        this.scratchMat.setTRS(this.scratchPos, this.identityQuat, this.scratchScl);
        this.mistMatrices.set(this.scratchMat.data, count * 16);
        count++;
      }
      this.mistMi.instancingCount = count;
      if (count > 0) {
        const targetOp = clamp(mistStrength * 0.42, 0, 0.45);
        if (
          Math.abs(targetOp - this.lastMistOpacity) > 0.02 ||
          Math.abs(sample.nightFactor - this.lastMistNight) > 0.04
        ) {
          this.mistMat.diffuse.lerp(hexColor('#D8ECFA'), hexColor('#FFE0B5'), 1 - sample.nightFactor);
          this.mistMat.emissive.lerp(hexColor('#3E536E'), hexColor('#FFD8A6'), 1 - sample.nightFactor);
          this.mistMat.opacity = targetOp;
          this.mistMat.update();
          this.lastMistOpacity = targetOp;
          this.lastMistNight = sample.nightFactor;
        }
        const locked = this.mistVb.lock() as ArrayBuffer;
        new Float32Array(locked).set(this.mistMatrices.subarray(0, count * 16));
        this.mistVb.unlock();
        const mistEnt = this.mistMi.node as Entity | null;
        if (mistEnt?.render) {
          const box = mistEnt.render.customAabb ?? new BoundingBox();
          syncEntityBoundsFromMatrices(mistEnt, this.mistMatrices, count, box, 36, 12);
        }
      }
      if (this.mistMi.node) this.mistMi.node.enabled = count > 0;
    } else {
      this.mistMi.instancingCount = 0;
      if (this.mistMi.node) this.mistMi.node.enabled = false;
    }

    if (this.wsLampEntity.light) {
      const distWs = Math.hypot(playerX + 23.0, playerZ + 20.5);
      const wsActive = !this.lowQuality && distWs < 75 && sample.nightFactor > 0.02;
      this.wsLampEntity.light.enabled = wsActive;
      if (wsActive) {
        this.wsLampEntity.light.intensity = 0.4 + sample.nightFactor * 2.6;
      }
    }
    if (this.headLightEntity.light) {
      if (!this.lowQuality && isVehicleSeated && headlightsOn && activeLightPose) {
        this.headLightEntity.light.enabled = true;
        aimSpotLightEntity(this.headLightEntity, activeLightPose.origin, activeLightPose.forward);
        const bp = activeLightPose.beamProfile;
        if (bp) {
          this.headLightEntity.light.range = bp.range;
          this.headLightEntity.light.innerConeAngle = bp.innerConeDeg;
          this.headLightEntity.light.outerConeAngle = bp.outerConeDeg;
        }
        const mult = bp?.intensityMult ?? 1.0;
        this.headLightEntity.light.intensity = (2.2 + beamStrength * 3.2) * mult;
      } else if (isVehicleSeated && headlightsOn) {
        this.headLightEntity.light.enabled = true;
        const yr = (playerYawDeg * Math.PI) / 180;
        const fx = Math.sin(yr);
        const fz = Math.cos(yr);
        const fy = -0.17;
        const fl = Math.hypot(fx, fy, fz) || 1;
        aimSpotLightEntity(
          this.headLightEntity,
          { x: playerX + fx * 1.6, y: playerY + 1.45, z: playerZ + fz * 1.6 },
          { x: fx / fl, y: fy / fl, z: fz / fl },
        );
        this.headLightEntity.light.intensity = 2.6 + beamStrength * 3.4;
      } else {
        this.headLightEntity.light.enabled = false;
        this.headLightEntity.light.intensity = 0;
      }
    }

    return sample;
  }
}
