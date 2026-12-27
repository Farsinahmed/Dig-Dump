import type { Vec3 } from 'playcanvas';
import type { VehicleId } from '../vehicles/types';

export type AudioBus = 'master' | 'engine' | 'sfx' | 'ambience';

export interface AudioVolumeSettings {
  master: number;
  engine: number;
  sfx: number;
  ambience: number;
}

export interface EngineTelemetry {
  activeVehicleId: VehicleId;
  vehiclePos: Vec3;
  speedKmh: number;
  signedSpeedMs: number;
  throttle: number;
  /** Combined load strain [0..1] from slope steepness, cargo load, and water/mud depth. */
  loadStrain: number;
  /** Tire drift / skid intensity [0..1] for surface-dependent skid SFX. */
  skidIntensity?: number;
  skidSurface?: 'dirt' | 'grass' | 'mud' | 'wet';
  isBike: boolean;
  bikeToneScale?: number;
  isReversing: boolean;
  isSeated: boolean;
  excavatorHydRate: number;
  excavatorBucketScrape: boolean;
  excavatorPouring: boolean;
  truckBedLifting: boolean;
  truckDumping: boolean;
}

const DEFAULT_VOLUMES: AudioVolumeSettings = {
  master: 0.78,
  engine: 0.72,
  sfx: 0.85,
  ambience: 0.62,
};

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * Generates a seamless circularly crossfaded pink/brown-filtered noise AudioBuffer
 * so looped wind, foliage, river water, and hydraulic hiss have zero click seams.
 */
function buildSeamlessNoiseBuffer(
  ctx: AudioContext,
  durationSec: number,
  colorTilt: 'pink' | 'brown' | 'white',
): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = Math.floor(sampleRate * durationSec);
  const crossfade = Math.floor(sampleRate * 0.35);
  const rawLen = length + crossfade;
  const raw = new Float32Array(rawLen);

  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let brown = 0;

  for (let i = 0; i < rawLen; i++) {
    const white = Math.random() * 2 - 1;
    if (colorTilt === 'white') {
      raw[i] = white * 0.5;
    } else if (colorTilt === 'brown') {
      brown = (brown + 0.03 * white) / 1.03;
      raw[i] = brown * 2.8;
    } else {
      b0 = 0.99765 * b0 + white * 0.099046;
      b1 = 0.963 * b1 + white * 0.2965164;
      b2 = 0.57 * b2 + white * 1.0526913;
      raw[i] = (b0 + b1 + b2 + white * 0.1848) * 0.16;
    }
  }

  const buffer = ctx.createBuffer(1, length, sampleRate);
  const out = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    if (i < crossfade) {
      const k = i / crossfade;
      const tail = raw[length + i];
      out[i] = raw[i] * k + tail * (1 - k);
    } else {
      out[i] = raw[i];
    }
  }
  return buffer;
}

/**
 * Generates a synthesized multi-harmonic combustion loop wave (seamless exact integer cycles).
 */
function buildCombustionWaveBuffer(
  ctx: AudioContext,
  baseCycles = 4,
  fundamentalHz = 55,
  profile: 'bike' | 'truck' | 'haul' | 'excavator' | 'jeep',
): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const duration = baseCycles / fundamentalHz;
  const length = Math.max(256, Math.round(sampleRate * duration));
  const buffer = ctx.createBuffer(1, length, sampleRate);
  const out = buffer.getChannelData(0);

  for (let i = 0; i < length; i++) {
    const p = (i / length) * Math.PI * 2 * baseCycles;
    let s = 0;
    if (profile === 'bike') {
      s =
        Math.sin(p) * 0.5 +
        Math.sin(p * 2) * 0.34 +
        Math.sin(p * 3) * 0.22 +
        Math.sin(p * 5) * 0.12;
    } else if (profile === 'jeep') {
      s =
        Math.sin(p) * 0.56 +
        Math.sin(p * 2) * 0.38 +
        Math.sin(p * 3) * 0.22 +
        Math.sin(p * 4) * 0.15;
    } else if (profile === 'haul') {
      s =
        Math.sin(p) * 0.72 +
        Math.sin(p * 1.5) * 0.32 +
        Math.sin(p * 2) * 0.4 +
        Math.sin(p * 3) * 0.22 +
        Math.sin(p * 4) * 0.14;
    } else if (profile === 'truck') {
      s =
        Math.sin(p) * 0.62 +
        Math.sin(p * 1.5) * 0.25 +
        Math.sin(p * 2) * 0.36 +
        Math.sin(p * 4) * 0.14;
    } else {
      s =
        Math.sin(p) * 0.65 +
        Math.sin(p * 2) * 0.28 +
        Math.sin(p * 3) * 0.18 +
        Math.cos(p * 4) * 0.1;
    }
    out[i] = Math.tanh(s * 1.15) * 0.65;
  }
  return buffer;
}

export const CC0_AUDIO_SLOTS = [
  'engine_excavator_idle',
  'engine_truck_idle',
  'engine_bike_idle',
  'hydraulics_loop',
  'river_water_loop',
  'forest_wind_leaves_loop',
  'birds_ambience',
  'dirt_pour',
  'footstep_soil',
  'impact_metal',
  'water_splash',
] as const;

/**
 * Full Web Audio 3D soundscape with distinct vehicle engines (start/idle/rev/shutoff/strain),
 * hydraulics, track rumble, reverse beep, 3D river/forest ambience, footsteps, impacts,
 * splashes, bus volume sliders, and optional `/audio/<slot>.ogg` CC0 recording override.
 */
export class ProceduralAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private engineBus: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private ambienceBus: GainNode | null = null;

  private muted = false;
  private volumes: AudioVolumeSettings = { ...DEFAULT_VOLUMES };

  // Noise / wave buffers
  private pinkNoise: AudioBuffer | null = null;
  private brownNoise: AudioBuffer | null = null;
  private readonly cc0Buffers = new Map<string, AudioBuffer>();
  private cc0Attempted = false;

  // Vehicle 3D engine & SFX panners (kept strictly on separate buses)
  private enginePanner: PannerNode | null = null;
  private vehicleSfxPanner: PannerNode | null = null;
  private engineVoiceGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineSrc: AudioBufferSourceNode | null = null;
  private strainGain: GainNode | null = null;
  private strainOsc: OscillatorNode | null = null;
  private activeEngineKind: 'off' | 'excavator' | 'truck' | 'haul' | 'bike' | 'jeep' = 'off';
  private engineBufferProfiles: Record<'excavator' | 'truck' | 'haul' | 'bike' | 'jeep', AudioBuffer> | null = null;

  // Hydraulics, track rumble, scrape/pour loops
  private hydGain: GainNode | null = null;
  private hydFilter: BiquadFilterNode | null = null;
  private trackGain: GainNode | null = null;
  private pourGain: GainNode | null = null;
  private pourFilter: BiquadFilterNode | null = null;
  private skidGain: GainNode | null = null;
  private skidFilter: BiquadFilterNode | null = null;
  private reverseBeepTimer = 0;

  // Forest, 3D River / Waterfall & Rain Ambience
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private leavesGain: GainNode | null = null;
  private leafFilter: BiquadFilterNode | null = null;
  private rainGain: GainNode | null = null;
  private rainFilter: BiquadFilterNode | null = null;
  private thunderTimer = 18;
  private riverPanner: PannerNode | null = null;
  private riverGain: GainNode | null = null;
  private waterfallPanner: PannerNode | null = null;
  private waterfallGain: GainNode | null = null;
  private readonly waterfallPos = { x: -860, y: 16.5, z: -880 };
  private birdTimer = 2.4;

  // One-shot cooldowns
  private lastFootstepAt = 0;
  private lastImpactAt = 0;
  private lastSplashAt = 0;
  private lastDigAt = 0;
  private lastDumpAt = 0;
  private lastHornAt = 0;
  private lastBreakerAt = 0;

  isMuted(): boolean {
    return this.muted;
  }

  getVolumes(): AudioVolumeSettings {
    return { ...this.volumes };
  }

  setVolume(bus: AudioBus, value: number): void {
    this.volumes[bus] = clamp(value, 0, 1);
    this.applyBusGains();
  }

  setVolumes(vols: Partial<AudioVolumeSettings>): void {
    if (typeof vols.master === 'number') this.volumes.master = clamp(vols.master, 0, 1);
    if (typeof vols.engine === 'number') this.volumes.engine = clamp(vols.engine, 0, 1);
    if (typeof vols.sfx === 'number') this.volumes.sfx = clamp(vols.sfx, 0, 1);
    if (typeof vols.ambience === 'number') this.volumes.ambience = clamp(vols.ambience, 0, 1);
    this.applyBusGains();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyBusGains();
    if (!muted) {
      this.unlock();
    }
  }

  private applyBusGains(): void {
    if (!this.ctx || !this.masterGain || !this.engineBus || !this.sfxBus || !this.ambienceBus) {
      return;
    }
    const t = this.ctx.currentTime;
    this.masterGain.gain.setTargetAtTime(this.muted ? 0 : this.volumes.master * 0.85, t, 0.04);
    this.engineBus.gain.setTargetAtTime(this.volumes.engine, t, 0.04);
    this.sfxBus.gain.setTargetAtTime(this.volumes.sfx, t, 0.04);
    this.ambienceBus.gain.setTargetAtTime(this.volumes.ambience, t, 0.04);
  }

  unlock(): void {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!this.ctx) {
      this.ctx = new AudioCtx();
      this.initGraph(this.ctx);
      if (!this.cc0Attempted) {
        this.cc0Attempted = true;
        void this.probeOptionalCc0Clips();
      }
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    this.applyBusGains();
  }

  setBackgroundPaused(paused: boolean): void {
    if (!this.ctx) return;
    if (paused) {
      if (this.ctx.state === 'running') {
        void this.ctx.suspend();
      }
    } else if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  private initGraph(ctx: AudioContext): void {
    this.masterGain = ctx.createGain();
    this.engineBus = ctx.createGain();
    this.sfxBus = ctx.createGain();
    this.ambienceBus = ctx.createGain();

    this.engineBus.connect(this.masterGain);
    this.sfxBus.connect(this.masterGain);
    this.ambienceBus.connect(this.masterGain);
    if (typeof ctx.createDynamicsCompressor === 'function') {
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -12;
      comp.ratio.value = 4;
      this.masterGain.connect(comp);
      comp.connect(ctx.destination);
    } else {
      this.masterGain.connect(ctx.destination);
    }

    this.pinkNoise = buildSeamlessNoiseBuffer(ctx, 3.0, 'pink');
    this.brownNoise = buildSeamlessNoiseBuffer(ctx, 3.0, 'brown');

    this.engineBufferProfiles = {
      excavator: buildCombustionWaveBuffer(ctx, 4, 42, 'excavator'),
      truck: buildCombustionWaveBuffer(ctx, 4, 48, 'truck'),
      haul: buildCombustionWaveBuffer(ctx, 4, 32, 'haul'),
      bike: buildCombustionWaveBuffer(ctx, 4, 72, 'bike'),
      jeep: buildCombustionWaveBuffer(ctx, 4, 58, 'jeep'),
    };

    // 3D positional engine panner (strictly -> engineBus) & vehicle SFX panner (-> sfxBus)
    this.enginePanner = this.makePanner(ctx, 14, 120, 0.85);
    this.vehicleSfxPanner = this.makePanner(ctx, 14, 120, 0.85);
    this.vehicleSfxPanner.connect(this.sfxBus);
    this.engineVoiceGain = ctx.createGain();
    this.engineVoiceGain.gain.value = 0;
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 460;
    this.engineFilter.Q.value = 1.6;

    this.engineFilter.connect(this.engineVoiceGain);
    this.engineVoiceGain.connect(this.enginePanner);
    this.enginePanner.connect(this.engineBus);

    // Deeper load/slope/mud strain growl oscillator
    this.strainOsc = ctx.createOscillator();
    this.strainOsc.type = 'sawtooth';
    this.strainOsc.frequency.value = 38;
    const strainLp = ctx.createBiquadFilter();
    strainLp.type = 'lowpass';
    strainLp.frequency.value = 165;
    this.strainGain = ctx.createGain();
    this.strainGain.gain.value = 0;
    this.strainOsc.connect(strainLp);
    strainLp.connect(this.strainGain);
    this.strainGain.connect(this.enginePanner);
    this.strainOsc.start();

    // Hydraulics loop (attached to enginePanner)
    const hydSrc = ctx.createBufferSource();
    hydSrc.buffer = this.pinkNoise;
    hydSrc.loop = true;
    this.hydFilter = ctx.createBiquadFilter();
    this.hydFilter.type = 'bandpass';
    this.hydFilter.frequency.value = 540;
    this.hydFilter.Q.value = 3.2;
    this.hydGain = ctx.createGain();
    this.hydGain.gain.value = 0;
    hydSrc.connect(this.hydFilter);
    this.hydFilter.connect(this.hydGain);
    this.hydGain.connect(this.vehicleSfxPanner);
    hydSrc.start();

    // Track rumble loop
    const trkSrc = ctx.createBufferSource();
    trkSrc.buffer = this.brownNoise;
    trkSrc.loop = true;
    const trkBp = ctx.createBiquadFilter();
    trkBp.type = 'lowpass';
    trkBp.frequency.value = 135;
    this.trackGain = ctx.createGain();
    this.trackGain.gain.value = 0;
    trkSrc.connect(trkBp);
    trkBp.connect(this.trackGain);
    this.trackGain.connect(this.vehicleSfxPanner);
    trkSrc.start();

    // Dirt pour / scrape loop
    const pourSrc = ctx.createBufferSource();
    pourSrc.buffer = this.pinkNoise;
    pourSrc.loop = true;
    this.pourFilter = ctx.createBiquadFilter();
    this.pourFilter.type = 'bandpass';
    this.pourFilter.frequency.value = 720;
    this.pourFilter.Q.value = 1.1;
    this.pourGain = ctx.createGain();
    this.pourGain.gain.value = 0;
    pourSrc.connect(this.pourFilter);
    this.pourFilter.connect(this.pourGain);
    this.pourGain.connect(this.vehicleSfxPanner);
    pourSrc.start();

    // Tire skid / gravel / mud-hiss loop for Jeep drifting
    const skidSrc = ctx.createBufferSource();
    skidSrc.buffer = this.pinkNoise;
    skidSrc.loop = true;
    this.skidFilter = ctx.createBiquadFilter();
    this.skidFilter.type = 'bandpass';
    this.skidFilter.frequency.value = 1350;
    this.skidFilter.Q.value = 1.65;
    this.skidGain = ctx.createGain();
    this.skidGain.gain.value = 0;
    skidSrc.connect(this.skidFilter);
    this.skidFilter.connect(this.skidGain);
    this.skidGain.connect(this.vehicleSfxPanner);
    skidSrc.start();

    // Forest/Basin Wind & Leaves Ambience Loops
    const windSrc = ctx.createBufferSource();
    windSrc.buffer = this.brownNoise;
    windSrc.loop = true;
    const windLp = ctx.createBiquadFilter();
    windLp.type = 'lowpass';
    windLp.frequency.value = 260;
    this.windFilter = windLp;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0.08;
    windSrc.connect(windLp);
    windLp.connect(this.windGain);
    this.windGain.connect(this.ambienceBus);
    windSrc.start();

    const leafSrc = ctx.createBufferSource();
    leafSrc.buffer = this.pinkNoise;
    leafSrc.loop = true;
    const leafBp = ctx.createBiquadFilter();
    leafBp.type = 'bandpass';
    leafBp.frequency.value = 2150;
    leafBp.Q.value = 0.85;
    this.leafFilter = leafBp;
    this.leavesGain = ctx.createGain();
    this.leavesGain.gain.value = 0.032;
    leafSrc.connect(leafBp);
    leafBp.connect(this.leavesGain);
    this.leavesGain.connect(this.ambienceBus);
    leafSrc.start();

    // 3D Positional River / Creek Rush Loop (audible swell approaching banks/bridge/ford)
    this.riverPanner = this.makePanner(ctx, 18, 140, 0.95);
    const riverSrc = ctx.createBufferSource();
    riverSrc.buffer = this.pinkNoise;
    riverSrc.loop = true;
    const riverBp = ctx.createBiquadFilter();
    riverBp.type = 'bandpass';
    riverBp.frequency.value = 920;
    riverBp.Q.value = 0.65;
    this.riverGain = ctx.createGain();
    this.riverGain.gain.value = 0.42;
    riverSrc.connect(riverBp);
    riverBp.connect(this.riverGain);
    this.riverGain.connect(this.riverPanner);
    this.riverPanner.connect(this.ambienceBus);
    riverSrc.start();

    // 3D Positional Waterfall Roar Loop (deep thunderous cascade + airy spray wash near cliff)
    this.waterfallPanner = this.makePanner(ctx, 36, 340, 0.65);
    const wfSrc = ctx.createBufferSource();
    wfSrc.buffer = this.brownNoise;
    wfSrc.loop = true;
    const wfLp = ctx.createBiquadFilter();
    wfLp.type = 'lowpass';
    wfLp.frequency.value = 680;
    this.waterfallGain = ctx.createGain();
    this.waterfallGain.gain.value = 0.88;
    wfSrc.connect(wfLp);
    wfLp.connect(this.waterfallGain);
    this.waterfallGain.connect(this.waterfallPanner);

    const wfSpraySrc = ctx.createBufferSource();
    wfSpraySrc.buffer = this.pinkNoise;
    wfSpraySrc.loop = true;
    const wfSprayBp = ctx.createBiquadFilter();
    wfSprayBp.type = 'bandpass';
    wfSprayBp.frequency.value = 1280;
    wfSprayBp.Q.value = 0.55;
    const wfSprayGain = ctx.createGain();
    wfSprayGain.gain.value = 0.34;
    wfSpraySrc.connect(wfSprayBp);
    wfSprayBp.connect(wfSprayGain);
    wfSprayGain.connect(this.waterfallPanner);
    wfSpraySrc.start();

    this.waterfallPanner.connect(this.ambienceBus);
    wfSrc.start();

    // Rain loop (bright crisp droplets outside; warm muffled corrugated roof drum inside workstation)
    const rainSrc = ctx.createBufferSource();
    rainSrc.buffer = this.pinkNoise;
    rainSrc.loop = true;
    this.rainFilter = ctx.createBiquadFilter();
    this.rainFilter.type = 'lowpass';
    this.rainFilter.frequency.value = 3400;
    this.rainGain = ctx.createGain();
    this.rainGain.gain.value = 0;
    rainSrc.connect(this.rainFilter);
    this.rainFilter.connect(this.rainGain);
    this.rainGain.connect(this.ambienceBus);
    rainSrc.start();
  }

  private makePanner(ctx: AudioContext, refDist = 6, maxDist = 85, rolloff = 1.15): PannerNode {
    const p = ctx.createPanner();
    p.panningModel = 'HRTF';
    p.distanceModel = 'inverse';
    p.refDistance = refDist;
    p.maxDistance = maxDist;
    p.rolloffFactor = rolloff;
    return p;
  }

  /**
   * Non-blocking probe for user-supplied CC0 OGG clips in `public/audio/`.
   * Falls back cleanly to synthesized audio when files are absent.
   */
  private async probeOptionalCc0Clips(): Promise<void> {
    if (!this.ctx) return;
    for (const slot of CC0_AUDIO_SLOTS) {
      try {
        const res = await fetch(`/audio/${slot}.ogg`);
        if (!res.ok) continue;
        const buf = await res.arrayBuffer();
        const decoded = await this.ctx.decodeAudioData(buf);
        this.cc0Buffers.set(slot, decoded);
      } catch {
        // Use procedural synthesis seamlessly
      }
    }
  }

  updateListener(pos: Vec3, forward: Vec3, up: Vec3): void {
    if (!this.ctx || !this.ctx.listener) return;
    const l = this.ctx.listener;
    const t = this.ctx.currentTime;
    if (l.positionX) {
      l.positionX.setValueAtTime(pos.x, t);
      l.positionY.setValueAtTime(pos.y, t);
      l.positionZ.setValueAtTime(pos.z, t);
      l.forwardX.setValueAtTime(forward.x, t);
      l.forwardY.setValueAtTime(forward.y, t);
      l.forwardZ.setValueAtTime(forward.z, t);
      l.upX.setValueAtTime(up.x, t);
      l.upY.setValueAtTime(up.y, t);
      l.upZ.setValueAtTime(up.z, t);
    }
  }

  setRiverPosition(x: number, y: number, z: number): void {
    if (!this.ctx || !this.riverPanner) return;
    const t = this.ctx.currentTime;
    this.riverPanner.positionX.setValueAtTime(x, t);
    this.riverPanner.positionY.setValueAtTime(y, t);
    this.riverPanner.positionZ.setValueAtTime(z, t);
  }

  setWaterfallPosition(x: number, y: number, z: number): void {
    this.waterfallPos.x = x;
    this.waterfallPos.y = y;
    this.waterfallPos.z = z;
    if (!this.ctx || !this.waterfallPanner) return;
    const t = this.ctx.currentTime;
    this.waterfallPanner.positionX.setValueAtTime(x, t);
    this.waterfallPanner.positionY.setValueAtTime(y, t);
    this.waterfallPanner.positionZ.setValueAtTime(z, t);
  }

  private switchEngineVoice(next: 'off' | 'excavator' | 'truck' | 'haul' | 'bike' | 'jeep'): void {
    if (next === this.activeEngineKind || !this.ctx || !this.engineFilter || !this.engineBufferProfiles) {
      return;
    }

    const prev = this.activeEngineKind;
    this.activeEngineKind = next;

    if (prev !== 'off' && next === 'off') {
      this.playEngineShutoff();
    }

    if (this.engineSrc) {
      try {
        this.engineSrc.stop(this.ctx.currentTime + 0.04);
      } catch {
        // Ignore stopped buffer errors
      }
      this.engineSrc = null;
    }

    if (next === 'off') return;

    this.playEngineStart(next);

    const slot =
      next === 'bike' || next === 'jeep'
        ? 'engine_bike_idle'
        : next === 'truck' || next === 'haul'
          ? 'engine_truck_idle'
          : 'engine_excavator_idle';
    const src = this.ctx.createBufferSource();
    src.buffer =
      next === 'haul'
        ? this.engineBufferProfiles.haul
        : this.cc0Buffers.get(slot) ?? this.engineBufferProfiles[next];
    src.loop = true;
    src.connect(this.engineFilter);
    src.start();
    this.engineSrc = src;
  }

  private playEngineStart(kind: 'excavator' | 'truck' | 'haul' | 'bike' | 'jeep'): void {
    if (this.muted || !this.ctx || !this.enginePanner || !this.engineBus) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = kind === 'bike' ? 'sawtooth' : 'triangle';
    const startHz = kind === 'bike' ? 115 : kind === 'haul' ? 32 : 48;
    const catchHz = kind === 'bike' ? 195 : kind === 'haul' ? 68 : 92;
    osc.frequency.setValueAtTime(startHz, t);
    osc.frequency.linearRampToValueAtTime(catchHz, t + 0.24);
    osc.frequency.exponentialRampToValueAtTime(startHz * 1.15, t + 0.42);
    g.gain.setValueAtTime(0.01, t);
    g.gain.linearRampToValueAtTime(0.45, t + 0.08);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.46);
    osc.connect(g);
    g.connect(this.enginePanner);
    osc.start(t);
    osc.stop(t + 0.48);
  }

  private playEngineShutoff(): void {
    if (this.muted || !this.ctx || !this.enginePanner || !this.engineBus) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(84, t);
    osc.frequency.exponentialRampToValueAtTime(24, t + 0.38);
    g.gain.setValueAtTime(0.38, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.4);
    osc.connect(g);
    g.connect(this.enginePanner);
    osc.start(t);
    osc.stop(t + 0.42);
  }

  updateFrame(
    dt: number,
    tele: EngineTelemetry,
    windFactor = 1.0,
    rainIntensity = 0,
    insideShelter = false,
  ): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;

    if (this.enginePanner) {
      this.enginePanner.positionX.setValueAtTime(tele.vehiclePos.x, t);
      this.enginePanner.positionY.setValueAtTime(tele.vehiclePos.y + 1.0, t);
      this.enginePanner.positionZ.setValueAtTime(tele.vehiclePos.z, t);
    }
    if (this.vehicleSfxPanner) {
      this.vehicleSfxPanner.positionX.setValueAtTime(tele.vehiclePos.x, t);
      this.vehicleSfxPanner.positionY.setValueAtTime(tele.vehiclePos.y + 1.0, t);
      this.vehicleSfxPanner.positionZ.setValueAtTime(tele.vehiclePos.z, t);
    }

    const wantedKind: 'off' | 'excavator' | 'truck' | 'haul' | 'bike' | 'jeep' =
      !tele.isSeated || tele.activeVehicleId === 'player'
        ? 'off'
        : tele.activeVehicleId === 'dirtBike'
          ? 'bike'
          : tele.activeVehicleId === 'jeep'
            ? 'jeep'
            : tele.activeVehicleId === 'haulTruck'
              ? 'haul'
              : tele.activeVehicleId === 'wheelLoader'
                ? 'truck'
                : 'excavator';

    this.switchEngineVoice(wantedKind);

    if (
      wantedKind === 'off' ||
      this.muted ||
      !this.engineVoiceGain ||
      !this.engineFilter ||
      !this.strainGain ||
      !this.strainOsc ||
      !this.hydGain ||
      !this.trackGain ||
      !this.pourGain
    ) {
      this.engineVoiceGain?.gain.setTargetAtTime(0, t, 0.08);
      this.strainGain?.gain.setTargetAtTime(0, t, 0.08);
      this.hydGain?.gain.setTargetAtTime(0, t, 0.08);
      this.trackGain?.gain.setTargetAtTime(0, t, 0.08);
      this.pourGain?.gain.setTargetAtTime(0, t, 0.08);
      this.skidGain?.gain.setTargetAtTime(0, t, 0.08);
      this.reverseBeepTimer = 0;
    } else {
      const speedNorm = clamp(tele.speedKmh / 55, 0, 1);
      const revNorm = clamp(Math.abs(tele.throttle), 0, 1);
      const toneScale = tele.bikeToneScale ?? 1.0;

      if (this.engineSrc) {
        const rate =
          wantedKind === 'bike'
            ? (0.9 + speedNorm * 1.45 + revNorm * 0.45) * toneScale
            : wantedKind === 'jeep'
              ? 0.92 + speedNorm * 1.25 + revNorm * 0.42
              : tele.activeVehicleId === 'wheelLoader'
                ? 0.94 + speedNorm * 0.85 + revNorm * 0.36 + tele.excavatorHydRate * 0.16
                : wantedKind === 'haul'
                  ? 0.78 + speedNorm * 0.85 + revNorm * 0.34
                  : wantedKind === 'truck'
                    ? 0.85 + speedNorm * 0.95 + revNorm * 0.38
                    : 0.9 + speedNorm * 0.5 + revNorm * 0.35 + tele.excavatorHydRate * 0.2;
        this.engineSrc.playbackRate.setTargetAtTime(rate * (1 - tele.loadStrain * 0.14), t, 0.06);
      }

      const cutoff =
        wantedKind === 'bike'
          ? 620 + speedNorm * 1450 + revNorm * 580
          : wantedKind === 'haul'
            ? 280 + speedNorm * 460 + revNorm * 310
            : 340 + speedNorm * 580 + revNorm * 380;
      this.engineFilter.frequency.setTargetAtTime(cutoff, t, 0.07);

      const engineVol = 0.36 + speedNorm * 0.28 + revNorm * 0.22;
      this.engineVoiceGain.gain.setTargetAtTime(engineVol, t, 0.07);

      // Deep slope/load/mud strain sound
      const strain = clamp(tele.loadStrain, 0, 1);
      this.strainOsc.frequency.setTargetAtTime(
        (wantedKind === 'bike' ? 62 : wantedKind === 'haul' ? 32 : 42) + speedNorm * 24 - strain * 6,
        t,
        0.08,
      );
      this.strainGain.gain.setTargetAtTime(strain > 0.1 ? strain * 0.38 : 0, t, 0.08);

      // Excavator / Wheel Loader / Haul Truck hydraulics & tracks
      const hydActive =
        tele.activeVehicleId === 'excavator' || tele.activeVehicleId === 'wheelLoader'
          ? clamp(tele.excavatorHydRate, 0, 1)
          : (wantedKind === 'truck' || wantedKind === 'haul') && tele.truckBedLifting
            ? 0.85
            : 0;
      this.hydFilter?.frequency.setTargetAtTime(520 + hydActive * 380, t, 0.06);
      this.hydGain.gain.setTargetAtTime(hydActive * 0.32, t, 0.07);

      const trkVol = wantedKind === 'excavator' ? clamp(tele.speedKmh / 14, 0, 1) * 0.42 : 0;
      this.trackGain.gain.setTargetAtTime(trkVol, t, 0.08);

      // Bucket scrape or dirt pour
      const pourActive = tele.excavatorBucketScrape || tele.excavatorPouring || tele.truckDumping;
      this.pourFilter?.frequency.setTargetAtTime(tele.excavatorBucketScrape ? 520 : 980, t, 0.05);
      this.pourGain.gain.setTargetAtTime(pourActive ? 0.38 : 0, t, 0.06);

      // Tire drift / skid sound modulated by surface (dirt / grass / mud / wet)
      if (this.skidGain && this.skidFilter) {
        const skidAmt = clamp(tele.skidIntensity ?? 0, 0, 1);
        const surfFreq =
          tele.skidSurface === 'wet'
            ? 1920
            : tele.skidSurface === 'mud'
              ? 640
              : tele.skidSurface === 'grass'
                ? 1180
                : 1480;
        this.skidFilter.frequency.setTargetAtTime(surfFreq + speedNorm * 280, t, 0.06);
        this.skidGain.gain.setTargetAtTime(skidAmt > 0.05 ? skidAmt * 0.42 : 0, t, 0.06);
      }

      // Haul truck reverse warning beep
      if ((wantedKind === 'truck' || wantedKind === 'haul') && tele.isReversing) {
        this.reverseBeepTimer -= dt;
        if (this.reverseBeepTimer <= 0) {
          this.reverseBeepTimer = 0.85;
          this.playReverseBeep();
        }
      } else {
        this.reverseBeepTimer = 0;
      }
    }

    // Wind sway, rain patter (outside vs muffled workstation roof), thunder & periodic birdsong
    if (this.windGain && this.leavesGain && !this.muted) {
      const wf = clamp(windFactor, 0.2, 3.0);
      this.windGain.gain.setTargetAtTime(0.14 * wf, t, 0.2);
      this.leavesGain.gain.setTargetAtTime(0.08 * wf, t, 0.2);
      if (this.windFilter) {
        this.windFilter.frequency.setTargetAtTime(210 + wf * 240, t, 0.25);
      }
      if (this.leafFilter) {
        this.leafFilter.frequency.setTargetAtTime(1850 + wf * 520, t, 0.25);
      }
      if (this.rainGain && this.rainFilter) {
        const rainVol = clamp(rainIntensity, 0, 1) * (insideShelter ? 0.24 : 0.42);
        this.rainGain.gain.setTargetAtTime(rainVol, t, 0.25);
        this.rainFilter.frequency.setTargetAtTime(insideShelter ? 440 : 1800 + rainIntensity * 2400, t, 0.2);
      }
      if (this.waterfallGain) {
        const wfDist = Math.hypot(
          tele.vehiclePos.x - this.waterfallPos.x,
          tele.vehiclePos.z - this.waterfallPos.z,
        );
        const proximity = Math.pow(clamp(1 - wfDist / 460, 0, 1), 1.65);
        const rainFlowGain = 1 + clamp(rainIntensity, 0, 1) * 0.45;
        this.waterfallGain.gain.setTargetAtTime(proximity * 1.02 * rainFlowGain, t, 0.25);
      }
      if (this.riverGain) {
        const rainRiverBoost = 1 + clamp(rainIntensity, 0, 1) * 0.38;
        this.riverGain.gain.setTargetAtTime(0.42 * rainRiverBoost, t, 0.25);
      }
      if (rainIntensity > 0.45) {
        this.thunderTimer -= dt;
        if (this.thunderTimer <= 0) {
          this.thunderTimer = 14 + Math.random() * 22;
          this.playThunderRumble(rainIntensity);
        }
      }
      this.birdTimer -= dt;
      if (this.birdTimer <= 0) {
        this.birdTimer = 3.2 + Math.random() * 4.5;
        if (rainIntensity < 0.25) {
          this.playBirdChirp();
        }
      }
    } else if (this.rainGain) {
      this.rainGain.gain.setTargetAtTime(0, t, 0.15);
    }
  }

  private playThunderRumble(intensity: number): void {
    if (this.muted || !this.ctx || !this.ambienceBus || !this.brownNoise) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.brownNoise;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(160, t);
    lp.frequency.exponentialRampToValueAtTime(48, t + 2.4);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.45 * clamp(intensity, 0.3, 1.0), t + 0.22);
    g.gain.exponentialRampToValueAtTime(0.001, t + 2.7);
    src.connect(lp);
    lp.connect(g);
    g.connect(this.ambienceBus);
    src.start(t, Math.random() * 0.8, 2.8);
  }

  private playReverseBeep(): void {
    if (this.muted || !this.ctx || !this.vehicleSfxPanner) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1080, t);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.14, t + 0.015);
    g.gain.setValueAtTime(0.14, t + 0.26);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.34);
    osc.connect(g);
    g.connect(this.vehicleSfxPanner);
    osc.start(t);
    osc.stop(t + 0.36);
  }

  private playBirdChirp(): void {
    if (this.muted || !this.ctx || !this.ambienceBus) return;
    const baseT = this.ctx.currentTime;
    const notes = Math.random() > 0.45 ? [2750, 3280, 2940] : [3100, 3650];
    for (let i = 0; i < notes.length; i++) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      const st = baseT + i * 0.095;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(notes[i], st);
      osc.frequency.exponentialRampToValueAtTime(notes[i] * 1.18, st + 0.06);
      g.gain.setValueAtTime(0.001, st);
      g.gain.linearRampToValueAtTime(0.12, st + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, st + 0.085);
      osc.connect(g);
      g.connect(this.ambienceBus);
      osc.start(st);
      osc.stop(st + 0.09);
    }
  }

  playFootstep(x: number, y: number, z: number, inWater = false): void {
    if (inWater) {
      this.playSplash(0.35, x, y, z);
      return;
    }
    if (this.muted || !this.ctx || !this.sfxBus || !this.pinkNoise) return;
    const now = this.ctx.currentTime;
    if (now - this.lastFootstepAt < 0.22) return;
    this.lastFootstepAt = now;

    const p = this.makePanner(this.ctx, 4, 40, 1.3);
    p.positionX.setValueAtTime(x, now);
    p.positionY.setValueAtTime(y, now);
    p.positionZ.setValueAtTime(z, now);
    const src = this.ctx.createBufferSource();
    src.buffer = this.cc0Buffers.get('footstep_soil') ?? this.pinkNoise;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(520 + Math.random() * 140, now);
    bp.Q.value = 1.4;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.11, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
    src.connect(bp);
    bp.connect(g);
    g.connect(p);
    p.connect(this.sfxBus);
    src.start(now, Math.random() * 1.5, 0.12);
    src.onended = () => p.disconnect();
  }

  playImpact(intensity: number, x: number, y: number, z: number): void {
    if (this.muted || !this.ctx || !this.sfxBus || !this.brownNoise) return;
    const now = this.ctx.currentTime;
    if (now - this.lastImpactAt < 0.16) return;
    this.lastImpactAt = now;

    const strength = clamp(intensity, 0.2, 1.0);
    const p = this.makePanner(this.ctx, 6, 75, 1.15);
    p.positionX.setValueAtTime(x, now);
    p.positionY.setValueAtTime(y, now);
    p.positionZ.setValueAtTime(z, now);

    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(110 + strength * 40, now);
    osc.frequency.exponentialRampToValueAtTime(36, now + 0.18);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.24 * strength, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.2);

    osc.connect(g);
    g.connect(p);
    p.connect(this.sfxBus);
    osc.start(now);
    osc.stop(now + 0.22);
    osc.onended = () => p.disconnect();
  }

  playSplash(intensity: number, x: number, y: number, z: number): void {
    if (this.muted || !this.ctx || !this.sfxBus || !this.pinkNoise) return;
    const now = this.ctx.currentTime;
    if (now - this.lastSplashAt < 0.24) return;
    this.lastSplashAt = now;

    const strength = clamp(intensity, 0.25, 1.0);
    const p = this.makePanner(this.ctx, 5, 65, 1.2);
    p.positionX.setValueAtTime(x, now);
    p.positionY.setValueAtTime(y, now);
    p.positionZ.setValueAtTime(z, now);

    const src = this.ctx.createBufferSource();
    src.buffer = this.cc0Buffers.get('water_splash') ?? this.pinkNoise;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1250, now);
    bp.frequency.exponentialRampToValueAtTime(540, now + 0.28);
    bp.Q.value = 0.85;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.22 * strength, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.32);

    src.connect(bp);
    bp.connect(g);
    g.connect(p);
    p.connect(this.sfxBus);
    src.start(now, Math.random() * 1.2, 0.34);
    src.onended = () => p.disconnect();
  }

  playDigCrunch(): void {
    if (this.muted || !this.ctx || !this.sfxBus) return;
    const now = this.ctx.currentTime;
    if (now - this.lastDigAt < 0.22) return;
    this.lastDigAt = now;

    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(112, now);
    osc.frequency.exponentialRampToValueAtTime(46, now + 0.14);
    g.gain.setValueAtTime(0.16, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(g);
    g.connect(this.sfxBus);
    osc.start(now);
    osc.stop(now + 0.17);
  }

  playDumpRattle(): void {
    if (this.muted || !this.ctx || !this.sfxBus) return;
    const now = this.ctx.currentTime;
    if (now - this.lastDumpAt < 0.28) return;
    this.lastDumpAt = now;

    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(135, now);
    osc.frequency.exponentialRampToValueAtTime(44, now + 0.2);
    g.gain.setValueAtTime(0.18, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    osc.connect(g);
    g.connect(this.sfxBus);
    osc.start(now);
    osc.stop(now + 0.23);
  }

  playBreakerImpact(x: number, y: number, z: number): void {
    if (this.muted || !this.ctx || !this.sfxBus) return;
    const now = this.ctx.currentTime;
    if (now - this.lastBreakerAt < 0.14) return;
    this.lastBreakerAt = now;

    const p = this.makePanner(this.ctx, 8, 95, 1.05);
    p.positionX.setValueAtTime(x, now);
    p.positionY.setValueAtTime(y, now);
    p.positionZ.setValueAtTime(z, now);

    // Hardened steel chisel ping + rock fracture transient
    const ping = this.ctx.createOscillator();
    ping.type = 'triangle';
    ping.frequency.setValueAtTime(980 + Math.random() * 160, now);
    ping.frequency.exponentialRampToValueAtTime(280, now + 0.08);
    const pg = this.ctx.createGain();
    pg.gain.setValueAtTime(0.22, now);
    pg.gain.exponentialRampToValueAtTime(0.001, now + 0.09);

    const thud = this.ctx.createOscillator();
    thud.type = 'sawtooth';
    thud.frequency.setValueAtTime(145, now);
    thud.frequency.exponentialRampToValueAtTime(42, now + 0.11);
    const tg = this.ctx.createGain();
    tg.gain.setValueAtTime(0.24, now);
    tg.gain.exponentialRampToValueAtTime(0.001, now + 0.12);

    ping.connect(pg);
    thud.connect(tg);
    pg.connect(p);
    tg.connect(p);
    p.connect(this.sfxBus);

    ping.start(now);
    thud.start(now);
    ping.stop(now + 0.1);
    thud.stop(now + 0.13);
    thud.onended = () => p.disconnect();
  }

  playRockShatter(x: number, y: number, z: number): void {
    if (this.muted || !this.ctx || !this.sfxBus || !this.pinkNoise) return;
    const now = this.ctx.currentTime;
    const p = this.makePanner(this.ctx, 10, 110, 0.95);
    p.positionX.setValueAtTime(x, now);
    p.positionY.setValueAtTime(y, now);
    p.positionZ.setValueAtTime(z, now);

    const src = this.ctx.createBufferSource();
    src.buffer = this.pinkNoise;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(420, now);
    bp.frequency.exponentialRampToValueAtTime(140, now + 0.36);
    bp.Q.value = 0.7;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.38, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.42);

    src.connect(bp);
    bp.connect(g);
    g.connect(p);
    p.connect(this.sfxBus);
    src.start(now, 0, 0.44);
    src.onended = () => p.disconnect();
  }

  playTruckHorn(x: number, y: number, z: number): void {
    if (this.muted || !this.ctx || !this.sfxBus) return;
    const now = this.ctx.currentTime;
    if (now - this.lastHornAt < 0.35) return;
    this.lastHornAt = now;

    const p = this.makePanner(this.ctx, 16, 150, 0.85);
    p.positionX.setValueAtTime(x, now);
    p.positionY.setValueAtTime(y + 2.2, now);
    p.positionZ.setValueAtTime(z, now);

    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(920, now);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.28, now + 0.04);
    g.gain.setValueAtTime(0.28, now + 0.36);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.52);

    const o1 = this.ctx.createOscillator();
    o1.type = 'sawtooth';
    o1.frequency.setValueAtTime(185, now);
    const o2 = this.ctx.createOscillator();
    o2.type = 'sawtooth';
    o2.frequency.setValueAtTime(232, now);

    o1.connect(lp);
    o2.connect(lp);
    lp.connect(g);
    g.connect(p);
    p.connect(this.sfxBus);

    o1.start(now);
    o2.start(now);
    o1.stop(now + 0.54);
    o2.stop(now + 0.54);
    o1.onended = () => p.disconnect();
  }

  playMissionChime(): void {
    if (this.muted || !this.ctx || !this.sfxBus) return;
    const now = this.ctx.currentTime;
    const notes = [523.25, 659.25, 783.99];
    for (let i = 0; i < notes.length; i++) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      const start = now + i * 0.08;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(notes[i], start);
      g.gain.setValueAtTime(0.18, start);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.24);
      osc.connect(g);
      g.connect(this.sfxBus);
      osc.start(start);
      osc.stop(start + 0.25);
    }
  }

  playUiHover(): void {
    if (this.muted || !this.ctx || !this.sfxBus) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(660, now + 0.045);
    g.gain.setValueAtTime(0.06, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
    osc.connect(g);
    g.connect(this.sfxBus);
    osc.start(now);
    osc.stop(now + 0.055);
  }

  playUiClick(): void {
    if (this.muted || !this.ctx || !this.sfxBus) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(280, now);
    osc.frequency.exponentialRampToValueAtTime(140, now + 0.06);
    g.gain.setValueAtTime(0.11, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
    osc.connect(g);
    g.connect(this.sfxBus);
    osc.start(now);
    osc.stop(now + 0.075);
  }

  playUiLocked(): void {
    if (this.muted || !this.ctx || !this.sfxBus) return;
    const now = this.ctx.currentTime;
    for (let i = 0; i < 2; i++) {
      const t = now + i * 0.075;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(145 - i * 25, t);
      g.gain.setValueAtTime(0.12, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.065);
      osc.connect(g);
      g.connect(this.sfxBus);
      osc.start(t);
      osc.stop(t + 0.07);
    }
  }
}
