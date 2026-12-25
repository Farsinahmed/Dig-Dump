import { describe, expect, it, vi } from 'vitest';
import { Vec3 } from 'playcanvas';
import { ProceduralAudio } from '../src/core/audio';

function createMockAudioContext() {
  const createdOscs: Array<{ type: string; frequency: { value: number }; started: boolean }> = [];
  const createdGains: Array<{ gain: { value: number; values: number[] } }> = [];
  const createdPanners: Array<{ x: number; y: number; z: number; refDistance: number }> = [];
  const createdSources: Array<{ playbackRate: { value: number; values: number[] }; loop: boolean; started: boolean }> = [];

  const makeParam = (init = 0) => {
    const param = {
      value: init,
      values: [] as number[],
      setValueAtTime: vi.fn((v: number) => {
        param.value = v;
        param.values.push(v);
      }),
      setTargetAtTime: vi.fn((v: number) => {
        param.value = v;
        param.values.push(v);
      }),
      linearRampToValueAtTime: vi.fn((v: number) => {
        param.value = v;
      }),
      exponentialRampToValueAtTime: vi.fn((v: number) => {
        param.value = v;
      }),
    };
    return param;
  };

  class MockAudioCtx {
    state: AudioContextState = 'running';
    currentTime = 1.0;
    sampleRate = 44100;
    destination = {};
    listener = {
      positionX: makeParam(0),
      positionY: makeParam(0),
      positionZ: makeParam(0),
      forwardX: makeParam(0),
      forwardY: makeParam(0),
      forwardZ: makeParam(-1),
      upX: makeParam(0),
      upY: makeParam(1),
      upZ: makeParam(0),
    };
    resume = vi.fn().mockResolvedValue(undefined);
    createGain = vi.fn(() => {
      const node = { gain: makeParam(1), connect: vi.fn(), disconnect: vi.fn() };
      createdGains.push(node);
      return node;
    });
    createBiquadFilter = vi.fn(() => ({
      type: 'lowpass',
      frequency: makeParam(400),
      Q: makeParam(1),
      connect: vi.fn(),
    }));
    createOscillator = vi.fn(() => {
      const osc = {
        type: 'sine',
        frequency: makeParam(440),
        connect: vi.fn(),
        start: vi.fn(() => {
          osc.started = true;
        }),
        stop: vi.fn(),
        started: false,
      };
      createdOscs.push(osc);
      return osc;
    });
    createPanner = vi.fn(() => {
      const p = {
        panningModel: 'HRTF',
        distanceModel: 'inverse',
        refDistance: 1,
        maxDistance: 100,
        rolloffFactor: 1,
        positionX: makeParam(0),
        positionY: makeParam(0),
        positionZ: makeParam(0),
        connect: vi.fn(),
        disconnect: vi.fn(),
        x: 0,
        y: 0,
        z: 0,
      };
      createdPanners.push(p);
      return p;
    });
    createBuffer = vi.fn((channels: number, length: number, sampleRate: number) => ({
      numberOfChannels: channels,
      length,
      sampleRate,
      getChannelData: () => new Float32Array(length),
    }));
    createBufferSource = vi.fn(() => {
      const rate = makeParam(1);
      const src = {
        buffer: null,
        loop: false,
        playbackRate: rate,
        connect: vi.fn(),
        start: vi.fn(() => {
          src.started = true;
        }),
        stop: vi.fn(),
        onended: null,
        started: false,
      };
      createdSources.push(src);
      return src;
    });
    createDynamicsCompressor = vi.fn(() => ({
      threshold: makeParam(-12),
      ratio: makeParam(4),
      connect: vi.fn(),
    }));
  }

  return { MockAudioCtx, createdOscs, createdGains, createdPanners, createdSources };
}

describe('ProceduralAudio Web Audio pipeline', () => {
  it('unlocks cleanly on first gesture, switches vehicle engine voices, updates pitch/strain, and obeys mute & volume sliders', () => {
    const mock = createMockAudioContext();
    (globalThis as unknown as { window?: Record<string, unknown> }).window = {
      AudioContext: mock.MockAudioCtx,
    };

    const audio = new ProceduralAudio();
    expect(audio.isMuted()).toBe(false);

    audio.unlock();
    expect(mock.createdPanners.length).toBeGreaterThanOrEqual(3); // engine, vehicleSfx, river

    // Enter DirtBike -> starts combustion loop + starter crank oscillator
    audio.setRiverPosition(76, -0.35, 0);
    audio.updateListener(new Vec3(0, 3, -9), new Vec3(0, -0.2, 1), new Vec3(0, 1, 0));
    audio.updateFrame(0.016, {
      activeVehicleId: 'dirtBike',
      vehiclePos: new Vec3(-18, 0.2, -13),
      speedKmh: 38,
      signedSpeedMs: 10.5,
      throttle: 1,
      loadStrain: 0.72,
      isBike: true,
      bikeToneScale: 1.15,
      isReversing: false,
      isSeated: true,
      excavatorHydRate: 0,
      excavatorBucketScrape: false,
      excavatorPouring: false,
      truckBedLifting: false,
      truckDumping: false,
    });

    const bikeLoop = mock.createdSources.find((s) => s.started && s.playbackRate.values.length > 0);
    expect(bikeLoop).toBeDefined();
    expect(bikeLoop!.playbackRate.value).toBeGreaterThan(1.3);

    // Switch to Excavator with hydraulics + shutoff & start oscillators
    const oscBeforeSwitch = mock.createdOscs.length;
    audio.updateFrame(0.016, {
      activeVehicleId: 'excavator',
      vehiclePos: new Vec3(-15, 0.2, -2),
      speedKmh: 6,
      signedSpeedMs: 1.6,
      throttle: 0.5,
      loadStrain: 0.85,
      isBike: false,
      isReversing: false,
      isSeated: true,
      excavatorHydRate: 0.9,
      excavatorBucketScrape: true,
      excavatorPouring: false,
      truckBedLifting: false,
      truckDumping: false,
    });
    expect(mock.createdOscs.length).toBeGreaterThan(oscBeforeSwitch);

    // Volume sliders & mute
    audio.setVolume('engine', 0.4);
    expect(audio.getVolumes().engine).toBeCloseTo(0.4, 3);
    audio.setMuted(true);
    expect(audio.isMuted()).toBe(true);
  });
});
