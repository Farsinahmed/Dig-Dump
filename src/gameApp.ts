import { BUILD_VERSION } from './version';
import {
  AppBase,
  AppOptions,
  CameraComponentSystem,
  DEVICETYPE_WEBGL2,
  Entity,
  FILLMODE_FILL_WINDOW,
  GAMMA_SRGB,
  LightComponentSystem,
  RESOLUTION_AUTO,
  RenderComponentSystem,
  TONEMAP_NEUTRAL,
  Vec3,
  createGraphicsDevice,
} from 'playcanvas';
import { PALETTE, hexColor } from './core/palette';
import { ToonMaterialFactory } from './core/toonMaterial';
import { ProceduralTextureBank } from './core/textureAtlas';
import { CameraController } from './core/cameraController';
import {
  PHOTO_FILTER_CSS,
  PhotoModeController,
  exportCanvasSnapshotPng,
} from './core/photoMode';
import { ParticlePool } from './core/particlePool';
import { ProceduralAudio } from './core/audio';
import { AnimalManager, type AnimalThreatEntity } from './world/animalManager';
import { InputManager } from './input/inputManager';
import {
  createDefaultKeyBindings,
  sanitizeKeyBindings,
  type KeyBindingsMap,
} from './input/keyBindings';
import { DEFAULT_CELL_SIZE } from './world/terrain';
import { WindSystem } from './world/windSystem';
import { ForestTerrain } from './world/forestTerrain';
import {
  createEmptyViewCullState,
  isShadowBoxNeeded,
  isSphereInView,
  updateViewCullState,
} from './world/viewCulling';
import type { RaycastHit } from './world/terrainTypes';
import { CursorRing, raycastHaulTruckBox, type CursorMarkerTone } from './world/cursorRing';
import { CollisionWorld } from './world/collisionWorld';
import { ColliderDebugVisualizer } from './world/colliderDebug';
import { buildForestEnvironment } from './world/forestEnvironment';
import {
  AtmosphereController,
  DEFAULT_TIME_OF_DAY,
  GAME_DAY_REAL_SECONDS,
  formatTimeOfDay,
} from './world/atmosphere';
import { WeatherSystem, isInsideWorkstationRoof } from './world/weatherSystem';
import { TrailBatcher } from './world/trailBatcher';
import { VehicleManager } from './vehicles/vehicleManager';
import { isVehicleInWorkshopBay } from './world/workshopBay';
import { WorkerPlayer } from './vehicles/player';
import { Excavator } from './vehicles/excavator';
import { MiningHaulTruck } from './vehicles/miningHaulTruck';
import { WheelLoader } from './vehicles/wheelLoader';
import { OffRoadJeep } from './vehicles/offRoadJeep';
import { DirtBike } from './vehicles/dirtBike';
import { WheelBatcher } from './vehicles/wheelBatcher';
import { CheapBeamBatcher } from './vehicles/vehicleLighting';
import { HudController, type QualityPreset } from './ui/hud';
import { MainMenuController } from './ui/mainMenu';
import {
  loadStoredCharacterAppearance,
  saveStoredCharacterAppearance,
  type CharacterAppearance,
  type CharacterFocusSection,
} from './vehicles/characterAppearance';
import { SaveManager, type SaveStateV1 } from './storage/saveManager';
import type { VehicleId, VehicleSaveData } from './vehicles/types';

const FIXED_DT = 1 / 60;
const MAX_FRAME_DT = 0.05;
const DRAW_CALL_BUDGET = 80;
const EXCAVATOR_BRUSH_RADIUS = 2.2;
const AUTO_SAVE_INTERVAL_SEC = 5.0;

export type BootProgressFn = (percent: number, label: string) => void;

export interface BootTimingInput {
  bootStartMs?: number;
  importMs?: number;
}

const nextUiFrame = (): Promise<void> =>
  new Promise((resolve) => {
    window.requestAnimationFrame(() => resolve());
  });

export async function startGameApp(
  onProgress?: BootProgressFn,
  timingInput?: BootTimingInput,
): Promise<void> {
  const bootStages: Record<string, number> = {};
  if (typeof timingInput?.importMs === 'number') {
    bootStages.importMs = Math.round(timingInput.importMs);
  }
  let lastMark = performance.now();
  const markStage = (name: string) => {
    const now = performance.now();
    bootStages[name] = Math.round(now - lastMark);
    lastMark = now;
  };
  document.title = `Forest Excavation Sandbox (${BUILD_VERSION})`;
  onProgress?.(22, 'Creating WebGL2 graphics device...');
  await nextUiFrame();
  markStage('uiFrame1');

  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
  if (!canvas) throw new Error('#game-canvas element is missing');
  const hudRoot = document.getElementById('hud-root');
  if (!hudRoot) throw new Error('#hud-root element is missing');

  const isMobileViewportOrTouch =
    window.matchMedia('(pointer: coarse)').matches ||
    navigator.maxTouchPoints > 0 ||
    Math.min(window.innerWidth, window.innerHeight) <= 520;

  const device = await createGraphicsDevice(canvas, {
    deviceTypes: [DEVICETYPE_WEBGL2],
    antialias: !isMobileViewportOrTouch,
    powerPreference: 'high-performance',
  });
  markStage('device');

  let quality: QualityPreset = isMobileViewportOrTouch ? 'eco' : 'high';
  device.maxPixelRatio = quality === 'eco' ? 1.0 : Math.min(window.devicePixelRatio || 1, 1.5);

  const options = new AppOptions();
  options.graphicsDevice = device;
  options.componentSystems = [
    RenderComponentSystem,
    CameraComponentSystem,
    LightComponentSystem,
  ];

  const app = new AppBase(canvas);
  app.init(options);
  app.setCanvasFillMode(FILLMODE_FILL_WINDOW);
  app.setCanvasResolution(RESOLUTION_AUTO);

  const cameraEntity = new Entity('MainCamera');
  cameraEntity.addComponent('camera', {
    clearColor: hexColor(PALETTE.skyHorizon),
    fov: 54,
    nearClip: 0.3,
    farClip: quality === 'eco' ? 235 : 480,
    frustumCulling: true,
    gammaCorrection: GAMMA_SRGB,
    toneMapping: TONEMAP_NEUTRAL,
  });
  app.root.addChild(cameraEntity);
  const cameraComp = cameraEntity.camera!;
  cameraComp.frustumCulling = true;
  const viewCullState = createEmptyViewCullState();

  onProgress?.(42, 'Generating materials & terrain...');
  markStage('appInit');

  const materials = new ToonMaterialFactory();
  const textures = new ProceduralTextureBank(device, quality, true);
  markStage('textures');
  const terrainMat = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    diffuseMap: textures.groundBaseTex,
    diffuseDetailMap: textures.groundDetailTex,
    tiling: [1.6, 1.6],
    detailTiling: [3.7, 3.7],
    detailOffset: [0.37, 0.61],
    keyTag: 'terrain-anti-tile',
  });

  const terrain = new ForestTerrain(device, terrainMat, -6, -9);
  terrain.setMaxDirtyMeshesPerFrame(quality === 'eco' ? 1 : 3);
  app.root.addChild(terrain.getRootEntity()!);
  markStage('terrain');

  const collision = new CollisionWorld(terrain.halfSize - 6, device, materials, true);
  app.root.addChild(collision.getRootEntity()!);
  markStage('collision');

  onProgress?.(64, 'Building forest, quarry & river...');

  const env = buildForestEnvironment(device, app.scene, materials, terrain, collision, textures);
  app.root.addChild(env.root);
  markStage('env');

  const atmosphere = new AtmosphereController(
    device,
    app.root,
    env.sunLightEntity,
    env.skyEntity,
    env.skyMaterial,
    app.scene,
    materials,
  );
  onProgress?.(82, 'Spawning vehicles & controls...');
  markStage('atmo');
  const weather = new WeatherSystem(device, materials, terrainMat, terrain);
  app.root.addChild(weather.root);
  const windSystem = new WindSystem();

  const particles = new ParticlePool(device, materials);
  app.root.addChild(particles.root);

  const trails = new TrailBatcher(device, materials);
  app.root.addChild(trails.entity);

  const wheelBatcher = new WheelBatcher(device, materials, textures);
  app.root.addChild(wheelBatcher.entity);
  const cheapBeamBatcher = new CheapBeamBatcher(device, 8);
  app.root.addChild(cheapBeamBatcher.entity);

  const cursorRing = new CursorRing(device);
  app.root.addChild(cursorRing.root);
  app.root.addChild(cursorRing.reachEntity);
  app.root.addChild(cursorRing.truckOutlineEntity);
  app.root.addChild(cursorRing.lockedEntity);

  const colliderDebug = new ColliderDebugVisualizer(device);
  app.root.addChild(colliderDebug.entity);

  // Core Hero Trio built immediately so the 3D Main Menu appears fast
  let characterAppearance: CharacterAppearance = loadStoredCharacterAppearance();

  const vehicleManager = new VehicleManager();
  const player = new WorkerPlayer(device, materials, terrain, textures, characterAppearance);
  const excavator = new Excavator(device, materials, terrain, particles, textures);
  const jeep = new OffRoadJeep(device, materials, terrain, particles, wheelBatcher, textures);
  markStage('heroVehicles');
  app.root.addChild(player.entity);
  app.root.addChild(excavator.entity);
  app.root.addChild(jeep.entity);
  vehicleManager.register(excavator, false);
  vehicleManager.register(jeep, false);
  vehicleManager.register(player, true);

  // Heavy secondary world vehicles & wildlife are loaded asynchronously right after the Main Menu appears
  let haulTruck!: MiningHaulTruck;
  let wheelLoader!: WheelLoader;
  let dirtBike!: DirtBike;
  let animals!: AnimalManager;
  let heavyWorldReady = false;
  let heavyWorldPromise: Promise<void> | null = null;

  const ensureHeavyWorldAssets = async (): Promise<void> => {
    if (heavyWorldReady) return;
    if (heavyWorldPromise) return heavyWorldPromise;
    heavyWorldPromise = (async () => {
      await nextUiFrame();
      textures.setQuality(quality);
      haulTruck = new MiningHaulTruck(device, materials, terrain, particles, wheelBatcher, textures);
      wheelLoader = new WheelLoader(device, materials, terrain, particles, wheelBatcher, textures);
      const bikeClearingSpot = new Vec3(-10.2, 0, -12.6);
      dirtBike = new DirtBike(
        device,
        materials,
        terrain,
        particles,
        wheelBatcher,
        bikeClearingSpot,
        textures,
      );
      app.root.addChild(haulTruck.entity);
      app.root.addChild(wheelLoader.entity);
      app.root.addChild(dirtBike.entity);
      vehicleManager.register(haulTruck, false);
      vehicleManager.register(wheelLoader, false);
      vehicleManager.register(dirtBike, false);

      haulTruck.setDeliveryHost({
        isInsideDropOffZone: () => false,
        onTruckDumped: (dumpedM3) => {
          dirtMovedM3 += dumpedM3;
          audio.playDumpRattle();
          saveManager.markDirty();
        },
        onHornPressed: (hx, hy, hz) => {
          audio.unlock();
          audio.playTruckHorn(hx, hy, hz);
        },
      });

      wheelLoader.setTransferHost({
        tryLoadDumpTruck: (bx, by, bz, amountM3) => {
          haulTruck.getBedWorldCenter(bedCenterScratch);
          const dist = Math.hypot(bx - bedCenterScratch.x, bz - bedCenterScratch.z);
          if (dist > 6.4) return 0;
          const added = haulTruck.addLoadM3(amountM3);
          if (added > 0) {
            dirtMovedM3 += added;
            audio.playDumpRattle();
            saveManager.markDirty();
            particles.emitDirtChunk(
              bx,
              by,
              bz,
              (bedCenterScratch.x - bx) * 1.2,
              2.2,
              (bedCenterScratch.z - bz) * 1.2,
              0.9,
              0.55,
            );
          }
          return added;
        },
        tryScoopBrokenRock: (x, z, radius, maxTakeM3) => {
          const taken = env.breakableRocks.scoopChunks(x, z, radius, maxTakeM3);
          if (taken > 0) {
            audio.playDigCrunch();
            saveManager.markDirty();
          }
          return taken;
        },
      });

      await nextUiFrame();
      animals = new AnimalManager(device, materials, terrain);
      if (animals.root) {
        app.root.addChild(animals.root);
      }
      animals.setBloodEffects(bloodEffects);

      for (const v of [haulTruck, wheelLoader, dirtBike]) {
        const savedV = activeSaveSnapshot?.vehicles[v.id];
        if (savedV) v.restore(savedV);
        committedVehiclePaints.set(v.id, v.getPaintColor?.() ?? null);
      }
      if (inMainMenu) {
        haulTruck.entity.enabled = false;
        wheelLoader.entity.enabled = false;
        dirtBike.entity.enabled = false;
      }
      heavyWorldReady = true;
    })();
    return heavyWorldPromise;
  };

  const saveManager = new SaveManager();
  const audio = new ProceduralAudio();
  let dirtMovedM3 = 0;
  let timeOfDay = DEFAULT_TIME_OF_DAY;
  let muted = false;
  let bloodEffects = true;
  let showStats = false;
  let touchEnabled: boolean | null = null;
  let keyBindings: KeyBindingsMap = createDefaultKeyBindings();
  let latestNightBeamStrength = 0;
  const inventory: Record<string, number> = {};
  const bedCenterScratch = new Vec3();

  const applyQualityPreset = (preset: QualityPreset, skipTextures = false) => {
    quality = preset;
    device.maxPixelRatio = preset === 'eco' ? 1.0 : Math.min(window.devicePixelRatio || 1, 1.5);
    cameraComp.farClip = preset === 'eco' ? 235 : 480;
    terrain.setMaxDirtyMeshesPerFrame(preset === 'eco' ? 1 : 3);
    if (!skipTextures) {
      textures.setQuality(preset);
    }
    particles.setEcoMode(preset === 'eco');
    env.setWaterLowQuality(preset === 'eco');
    weather.setLowQuality(preset === 'eco');
    atmosphere.setLowQuality(preset === 'eco');
    if (env.sunLightEntity.light) {
      env.sunLightEntity.light.castShadows = preset !== 'eco';
      env.sunLightEntity.light.shadowResolution = preset === 'eco' ? 1024 : 1536;
    }
    app.resizeCanvas();
  };

  excavator.setTransferHost({
    isTruckBedInRange: (x, z) => {
      if (!heavyWorldReady) return false;
      haulTruck.getBedWorldCenter(bedCenterScratch);
      const exPos = excavator.getTransform().position;
      const tipToBed = Math.hypot(x - bedCenterScratch.x, z - bedCenterScratch.z);
      const cabToBed = Math.hypot(exPos.x - bedCenterScratch.x, exPos.z - bedCenterScratch.z);
      return tipToBed <= 6.2 && cabToBed <= 12.2;
    },
    getTruckUnloadTarget: (out) => {
      if (!heavyWorldReady) {
        return { center: bedCenterScratch.set(0, 0, 0), topY: 3, radius: 3.1 };
      }
      const target = haulTruck.getBedWorldCenter(out ?? bedCenterScratch);
      return {
        center: target,
        topY: haulTruck.getBedTopY(),
        radius: 3.1,
      };
    },
    isTruckFull: () => (heavyWorldReady ? haulTruck.isFull() : false),
    tryLoadNearbyTruck: (bx, by, bz, amountM3) => {
      if (!heavyWorldReady) return 0;
      const added = haulTruck.addLoadM3(amountM3);
      if (added > 0) {
        saveManager.markDirty();
        haulTruck.getBedWorldCenter(bedCenterScratch);
        particles.emitDirtChunk(
          bx,
          by,
          bz,
          (bedCenterScratch.x - bx) * 1.4,
          2.8,
          (bedCenterScratch.z - bz) * 1.4,
          0.95,
          0.6,
        );
      }
      return added;
    },
    onDirtMoved: (delta) => {
      dirtMovedM3 += delta;
      audio.playDigCrunch();
      saveManager.markDirty();
    },
    hasBreakableRockNear: (x, z) => Boolean(env.breakableRocks.hasRockNear(x, z, 2.2)),
    onBreakerStrike: (x, _y, z, dt) => {
      const res = env.breakableRocks.applyHammerDamage(x, z, 2.4, 0.54 * dt, particles);
      if (res.hitRock) {
        audio.playBreakerImpact(res.rockX, res.rockY, res.rockZ);
        if (res.shattered) {
          audio.playRockShatter(res.rockX, res.rockY, res.rockZ);
          saveManager.markDirty();
        }
      }
      return { hitRock: res.hitRock, shattered: res.shattered };
    },
    tryScoopBrokenRock: (x, z, radius, maxTakeM3) => {
      const taken = env.breakableRocks.scoopChunks(x, z, radius, maxTakeM3);
      if (taken > 0) saveManager.markDirty();
      return taken;
    },
  });

  const committedVehiclePaints = new Map<VehicleId, string | null>();
  let workshopPreviewColor: string | null | undefined = undefined;

  // Read lightweight saved preferences & check whether a save exists before rendering Landing Menu
  let activeSaveSnapshot: SaveStateV1 | null = await saveManager.load().catch(() => null);
  const saved = activeSaveSnapshot;
  if (saved) {
    try {
      quality = saved.settings.quality;
      muted = saved.settings.muted;
      bloodEffects = saved.settings.bloodEffects ?? true;
      showStats = saved.settings.showStats ?? false;
      if (typeof saved.settings.touchEnabled === 'boolean') {
        touchEnabled = saved.settings.touchEnabled;
      }
      if (saved.settings.keyBindings) {
        keyBindings = sanitizeKeyBindings(saved.settings.keyBindings);
      }
      if (saved.settings.volumes) {
        audio.setVolumes(saved.settings.volumes);
      }
      if (saved.characterAppearance) {
        characterAppearance = saved.characterAppearance;
        saveStoredCharacterAppearance(characterAppearance);
        player.applyAppearance(characterAppearance);
      }
    } catch (err) {
      console.warn('Ignored incompatible saved state; starting fresh:', err);
    }
  }

  const input = new InputManager(canvas);
  const resolvedTouchEnabled = touchEnabled ?? input.isTouchCapable;
  let activeTouchEnabled = resolvedTouchEnabled;
  input.setKeyBindings(keyBindings);
  const cameraCtrl = new CameraController(cameraEntity);
  const photoMode = new PhotoModeController();
  let morningFogOverride: number | null = null;
  let prePhotoWeatherSnap = weather.getSnapshot();
  let prePhotoTimeOfDay = timeOfDay;

  const syncPhotoVisualEffects = () => {
    if (photoMode.isActive()) {
      const s = photoMode.getSettings();
      canvas.style.filter = PHOTO_FILTER_CSS[s.filter] ?? 'none';
      hud.setPhotoModeUi(true, s, quality);
    } else {
      canvas.style.filter = 'none';
      hud.setPhotoModeUi(false, photoMode.getSettings(), quality);
    }
  };

  const togglePhotoMode = () => {
    if (!photoMode.isActive()) {
      const wSt = weather.getState();
      prePhotoWeatherSnap = weather.getSnapshot();
      prePhotoTimeOfDay = timeOfDay;
      const curFog = morningFogOverride ?? 0;
      const anchor = vehicleManager.getActive().getTransform().position;
      photoMode.enter(
        cameraEntity,
        anchor,
        cameraCtrl.getYawDeg(),
        cameraCtrl.getPitchDeg(),
        timeOfDay,
        wSt.phase,
        curFog,
        prePhotoWeatherSnap.overrideMode,
        morningFogOverride,
      );
      input.setAllowLeftDragOrbit(true);
      syncPhotoVisualEffects();
      hud.showToast('Photo Mode: Paused');
    } else {
      const snap = photoMode.exit(cameraEntity);
      if (snap) {
        timeOfDay = prePhotoTimeOfDay;
        weather.restoreSnapshot(prePhotoWeatherSnap);
        terrain.setWeatherState(prePhotoWeatherSnap.intensity, prePhotoWeatherSnap.wetness);
        morningFogOverride = snap.morningFogOverride;
      }
      syncPhotoVisualEffects();
    }
  };

  window.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open], .full-map-overlay.open, .settings-overlay.open')) return;
    if (hud.isListeningForRebind()) return;
    if (e.code === keyBindings.photo && !e.repeat) {
      e.preventDefault();
      togglePhotoMode();
    } else if (e.code === 'Escape' && photoMode.isActive()) {
      e.preventDefault();
      togglePhotoMode();
    }
  });

  const buildSaveSnapshot = (): SaveStateV1 => {
    const modifiedChunks = terrain.exportModifiedChunks();
    const vehicles: Partial<Record<VehicleId, VehicleSaveData>> = {};
    for (const v of vehicleManager.getAll()) {
      vehicles[v.id] = v.serialize();
    }
    return {
      schemaVersion: 1,
      savedAt: Date.now(),
      terrain: {
        cellSize: DEFAULT_CELL_SIZE === 1.5 ? terrain.cellSize : 2.0,
        modifiedChunks,
      },
      activeVehicle: vehicleManager.getActiveId(),
      vehicles,
      dirtMovedM3,
      timeOfDay,
      inventory: { ...inventory },
      breakableRocks: env.breakableRocks.serialize(),
      dugWater: env.dugWaterFlow.exportSaveData(),
      characterAppearance,
      settings: {
        quality,
        muted,
        bloodEffects,
        showStats,
        touchEnabled: activeTouchEnabled,
        keyBindings: { ...keyBindings },
        volumes: audio.getVolumes(),
      },
    };
  };

  const toggleActiveHeadlights = () => {
    if (!vehicleManager.isVehicleSeated()) return;
    const activeV = vehicleManager.getActive();
    if (!activeV.cycleLightMode) return;
    const next = activeV.cycleLightMode();
    saveManager.markDirty();
    const label = next === 'bright' ? 'Bright' : next === 'dim' ? 'Dim' : 'Off';
    hud.showToast(`${activeV.label} Lights (L): ${label}`);
  };

  const hud = new HudController(hudRoot, activeTouchEnabled, {
    onSelectVehicle: (id) => {
      if (vehicleManager.switchTo(id, terrain, collision)) saveManager.markDirty();
    },
    onCycleBike: () => {
      if (dirtBike.isNearBikeStand() || vehicleManager.getActiveId() === 'dirtBike') {
        const cfg = dirtBike.cycleVariant();
        saveManager.markDirty();
        hud.showToast(`Bike: ${cfg.name} (${cfg.description})`);
      }
    },
    onToggleParkingBrake: () => {
      const a = vehicleManager.getActive();
      if (a.toggleParkingBrake) {
        const engaged = a.toggleParkingBrake();
        saveManager.markDirty();
        hud.showToast(`Parking Brake: ${engaged ? 'ON' : 'OFF'}`);
      }
    },
    onToggleLights: toggleActiveHeadlights,
    onReturnToBase: () => {
      const a = vehicleManager.getActive();
      const home =
        a.id === 'excavator'
          ? [-15, -2]
          : a.id === 'haulTruck'
            ? [-6, -14]
            : a.id === 'wheelLoader'
              ? [-2, -23]
              : a.id === 'jeep'
                ? [8, -14]
                : a.id === 'dirtBike'
                  ? [-10.2, -12.6]
                  : [-10, -14];
      const pos = a.getTransform().position;
      pos.set(home[0], terrain.sampleHeight(home[0], home[1]), home[1]);
      a.resetUpright(terrain);
      cameraCtrl.resetBehindTarget(a.getCameraConfig().followYawDeg, a.getCameraConfig().pitchDeg);
      hud.showToast('Returned to Base Clearing');
    },
    onReturnToMainMenu: () => {
      void returnToMainMenu();
    },
    onToggleQuality: () => {
      applyQualityPreset(quality === 'high' ? 'eco' : 'high');
      saveManager.markDirty();
      hud.showToast(`Quality: ${quality === 'eco' ? 'Low (Mobile)' : 'High'}`);
    },
    onToggleMute: () => {
      muted = !muted;
      audio.setMuted(muted);
      saveManager.markDirty();
      hud.showToast(muted ? 'Sound muted' : 'Sound enabled');
    },
    onVolumeChange: (bus, val) => {
      audio.unlock();
      audio.setVolume(bus, val);
      saveManager.markDirty();
    },
    onToggleTouch: (enabled) => {
      activeTouchEnabled = enabled;
      saveManager.markDirty();
    },
    onToggleShowStats: (enabled) => {
      showStats = enabled;
      saveManager.markDirty();
    },
    onKeyBindingsChange: (next) => {
      keyBindings = { ...next };
      input.setKeyBindings(keyBindings);
      hud.setKeyBindings(keyBindings);
      mainMenu.setKeyBindings(keyBindings);
      saveManager.markDirty();
      hud.showToast('Updated key bindings');
    },
    onSettingsOpenChange: (open) => {
      mainMenu.setSettingsOpen(open);
      input.setKeyActionsPaused(open || inMainMenu);
      if (!open && !inMainMenu) {
        flushSaveIfDirty();
      }
    },
    onConfirmResetTerrain: () => {
      terrain.reset();
      env.breakableRocks.reset();
      trails.clear();
      collision.resetProps(terrain);
      for (const v of vehicleManager.getAll()) {
        v.resetUpright(terrain);
      }
      saveManager.markDirty();
      void saveManager.saveNow(buildSaveSnapshot);
      hud.showToast('Terrain reset');
    },
    onConfirmNewGame: () => {
      void startGameplaySession('new');
    },
    onTogglePhotoMode: () => togglePhotoMode(),
    onPhotoSettingsChange: (partial) => {
      photoMode.updateSettings(partial);
      const s = photoMode.getSettings();
      if (partial.timeOfDay !== undefined) timeOfDay = s.timeOfDay;
      if (partial.rain !== undefined) weather.setOverride(s.rain);
      if (partial.fog !== undefined) morningFogOverride = s.fog;
      if (partial.fov !== undefined && cameraEntity.camera) cameraEntity.camera.fov = s.fov;
      syncPhotoVisualEffects();
    },
    onPhotoCapturePng: () => {
      const s = photoMode.getSettings();
      const dofBlur = quality === 'high' ? s.dof : 0;
      const runCapture = () => {
        void exportCanvasSnapshotPng(canvas, PHOTO_FILTER_CSS[s.filter] ?? 'none', dofBlur).then(
          (how) => {
            hud.showToast(how === 'shared' ? 'Photo shared!' : 'Saved PNG snapshot');
          },
          () => {
            hud.showToast('Could not save PNG snapshot');
          },
        );
      };
      // Capture immediately after PlayCanvas finishes the frame render pass
      app.once('postrender', runCapture);
    },
    onWorkshopSelectAttachment: (att) => {
      excavator.startAttachmentSwap(att);
      env.setWorkshopRackAttachment(att);
      saveManager.markDirty();
      hud.showToast(att === 'breaker' ? 'Swapped to Hydraulic Breaker' : 'Swapped to Digging Bucket');
    },
    onWorkshopPreviewPaint: (hex) => {
      const active = vehicleManager.getActive();
      if (active.id === 'player') return;
      workshopPreviewColor = hex;
      active.setPaintColor?.(hex);
    },
    onWorkshopApplyPaint: () => {
      const active = vehicleManager.getActive();
      if (active.id === 'player') return;
      const chosen = workshopPreviewColor !== undefined ? workshopPreviewColor : (active.getPaintColor?.() ?? null);
      committedVehiclePaints.set(active.id, chosen);
      active.setPaintColor?.(chosen);
      workshopPreviewColor = undefined;
      saveManager.markDirty();
      hud.showToast(`Applied paint to ${active.label}`);
    },
    onWorkshopCancelPaint: () => {
      const active = vehicleManager.getActive();
      if (active.id === 'player') return;
      const prev = committedVehiclePaints.get(active.id) ?? null;
      active.setPaintColor?.(prev);
      workshopPreviewColor = undefined;
      hud.showToast('Cancelled paint preview');
    },
  });

  let inMainMenu = true;
  let heroTime = 0;
  let heroLeafTimer = 0;
  let charPreviewYawDeg = 18;
  let charFocusSection: CharacterFocusSection = 'full';
  let charCamPosX = -5.35;
  let charCamPosY = 1.15;
  let charCamPosZ = -5.95;
  let charCamLookX = -5.65;
  let charCamLookY = 0.92;
  let charCamLookZ = -9.2;

  const poseHeroTrio = () => {
    terrain.updateStreamingCenter(-6, -9);
    terrain.flushPendingMeshesIfDue(true);
    vehicleManager.switchImmediate('player');
    player.entity.enabled = true;
    excavator.entity.enabled = true;
    jeep.entity.enabled = true;
    if (heavyWorldReady) {
      haulTruck.entity.enabled = false;
      wheelLoader.entity.enabled = false;
      dirtBike.entity.enabled = false;
    }
    const excPaint = committedVehiclePaints.get('excavator');
    const jeepPaint = committedVehiclePaints.get('jeep');
    excavator.restore({
      x: -13.6,
      y: terrain.sampleHeight(-13.6, -4.2),
      z: -4.2,
      yaw: 48,
      extra: {
        cabYaw: 12,
        attachment: excavator.getAttachment(),
        ...(excPaint ? { paintColor: excPaint } : {}),
      },
    });
    jeep.restore({
      x: -2.8,
      y: terrain.sampleHeight(-2.8, -3.2),
      z: -3.2,
      yaw: -44,
      extra: {
        ...(jeepPaint ? { paintColor: jeepPaint } : {}),
      },
    });
    player.setWorldYawPosition(-6.4, terrain.sampleHeight(-6.4, -9.2), -9.2, 24, 'standing');
    player.applyAppearance(characterAppearance);
  };

  let lastWaterSaveVer = 0;

  const applySavedWorldSnapshot = (snap: SaveStateV1 | null) => {
    if (!snap) {
      terrain.reset();
      env.breakableRocks.reset();
      env.dugWaterFlow.reset();
      lastWaterSaveVer = env.dugWaterFlow.getActiveVersion();
      excavator.setAttachment('bucket');
      for (const v of vehicleManager.getAll()) {
        v.setPaintColor?.(null);
        committedVehiclePaints.set(v.id, null);
      }
      workshopPreviewColor = undefined;
      env.setWorkshopRackAttachment('bucket');
      trails.clear();
      collision.resetProps(terrain);
      for (const v of vehicleManager.getAll()) {
        v.resetUpright(terrain);
      }
      player.placeAt(-8.8, -5.8, 12, terrain);
      excavator.setBucketM3(0);
      haulTruck.setLoadM3(0);
      wheelLoader.setBucketM3(0);
      dirtBike.setVariant('scrambler');
      dirtMovedM3 = 0;
      timeOfDay = DEFAULT_TIME_OF_DAY;
      vehicleManager.switchImmediate('player');
      player.applyAppearance(characterAppearance);
      return;
    }
    if (snap.terrain.cellSize === terrain.cellSize && snap.terrain.modifiedChunks) {
      terrain.importModifiedChunks(snap.terrain.modifiedChunks);
    }
    if (snap.breakableRocks) {
      env.breakableRocks.restore(snap.breakableRocks);
    }
    env.dugWaterFlow.restoreSaveData(snap.dugWater);
    lastWaterSaveVer = env.dugWaterFlow.getActiveVersion();
    terrain.flushPendingMeshesIfDue(true);
    for (const v of vehicleManager.getAll()) {
      const vData = snap.vehicles[v.id];
      if (vData) v.restore(vData);
      committedVehiclePaints.set(v.id, v.getPaintColor?.() ?? null);
    }
    env.setWorkshopRackAttachment(excavator.getAttachment());
    vehicleManager.switchImmediate(snap.activeVehicle);
    vehicleManager.updateVisuals(0, terrain);
    dirtMovedM3 = snap.dirtMovedM3;
    if (typeof snap.timeOfDay === 'number') {
      timeOfDay = snap.timeOfDay;
      latestNightBeamStrength = Math.abs(timeOfDay - 0.5) > 0.24 ? 0.9 : 0;
    }
    Object.assign(inventory, snap.inventory);
    if (snap.characterAppearance) {
      characterAppearance = snap.characterAppearance;
      player.applyAppearance(characterAppearance);
    }
  };

  const startGameplaySession = async (mode: 'continue' | 'new') => {
    await ensureHeavyWorldAssets();
    if (mode === 'new') {
      await saveManager.clear();
      activeSaveSnapshot = null;
      applySavedWorldSnapshot(null);
      hud.showToast('Started new forest quarry');
    } else {
      activeSaveSnapshot = await saveManager.load().catch(() => activeSaveSnapshot);
      applySavedWorldSnapshot(activeSaveSnapshot);
      if (activeSaveSnapshot) hud.showToast('Resumed saved quarry');
    }
    for (const v of vehicleManager.getAll()) {
      if ('entity' in v && v.entity instanceof Entity) {
        v.entity.enabled = true;
      }
    }
    const startPos = vehicleManager.getActive().getTransform().position;
    terrain.updateStreamingCenter(startPos.x, startPos.z);
    terrain.flushPendingMeshesIfDue(true);
    env.update(0, 0, startPos.x, startPos.z, particles);
    vehicleManager.updateVisuals(0, terrain);

    inMainMenu = false;
    mainMenu.setOpen(false);
    hud.setInMainMenu(false);
    input.releaseAllInputs();
    input.setKeyActionsPaused(false);
    cameraCtrl.resetBehindTarget(
      vehicleManager.getActive().getCameraConfig().followYawDeg,
      vehicleManager.getActive().getCameraConfig().pitchDeg,
    );
    lastSavedActiveId = vehicleManager.getActiveId();
    lastSavedActivePos.copy(vehicleManager.getActive().getTransform().position);
  };

  const returnToMainMenu = async () => {
    if (heavyWorldReady) {
      await saveManager.saveNow(buildSaveSnapshot);
      activeSaveSnapshot = await saveManager.load().catch(() => activeSaveSnapshot);
    }
    inMainMenu = true;
    input.releaseAllInputs();
    input.setKeyActionsPaused(true);
    poseHeroTrio();
    mainMenu.syncSaveAvailability(Boolean(activeSaveSnapshot));
    mainMenu.setAppearance(characterAppearance);
    mainMenu.setOpen(true);
    hud.setInMainMenu(true);
  };

  const menuRoot = document.getElementById('menu-root') ?? document.body;
  const mainMenu = new MainMenuController(menuRoot, Boolean(saved), {
    onContinueGame: () => {
      void startGameplaySession('continue');
    },
    onStartNewGame: () => {
      void startGameplaySession('new');
    },
    onOpenSettings: () => {
      hud.setSettingsOpen(true);
    },
    onCharacterModeChange: (active) => {
      if (active) {
        charPreviewYawDeg = 16;
        charFocusSection = 'full';
      }
    },
    onCharacterFocusChange: (section) => {
      charFocusSection = section;
    },
    onCharacterPreviewChange: (appLook) => {
      player.applyAppearance(appLook);
    },
    onCharacterSave: (appLook) => {
      characterAppearance = { ...appLook };
      saveStoredCharacterAppearance(characterAppearance);
      player.applyAppearance(characterAppearance);
      if (heavyWorldReady) {
        saveManager.markDirty();
        void saveManager.saveNow(buildSaveSnapshot);
      }
    },
    onCharacterYawDrag: (dx) => {
      charPreviewYawDeg = (charPreviewYawDeg + dx * 0.65) % 360;
    },
    onHoverSfx: () => {
      audio.playUiHover();
    },
    onClickSfx: () => {
      audio.unlock();
      audio.playUiClick();
    },
    onLockedSfx: () => {
      audio.unlock();
      audio.playUiLocked();
    },
  });
  mainMenu.setKeyBindings(keyBindings);
  mainMenu.setAppearance(characterAppearance);

  hud.setMuteSupported(true);
  hud.setKeyBindings(keyBindings);
  hud.setTouchEnabled(activeTouchEnabled);
  hud.setInMainMenu(true);
  audio.setMuted(muted);
  input.attachTouchControls(hud.touchDom);
  input.setKeyActionsPaused(true);
  applyQualityPreset(quality, true);
  poseHeroTrio();
  markStage('menuAndPose');

  // Defer building heavy secondary vehicles + animals cleanly until after the first menu frame
  window.setTimeout(() => {
    void ensureHeavyWorldAssets();
  }, 180);

  const unlockFirstGesture = () => {
    audio.unlock();
    const pos = vehicleManager.getActive().getTransform().position;
    const riverPt = env.getNearestRiverPoint(pos.x, pos.z);
    audio.setRiverPosition(riverPt.x, riverPt.y, riverPt.z);
    audio.setWaterfallPosition(env.waterfallPos.x, env.waterfallPos.y, env.waterfallPos.z);
  };
  window.addEventListener('pointerdown', unlockFirstGesture, { capture: true, passive: true });
  window.addEventListener('touchstart', unlockFirstGesture, { capture: true, passive: true });
  window.addEventListener('touchend', unlockFirstGesture, { capture: true, passive: true });
  window.addEventListener('click', unlockFirstGesture, { capture: true, passive: true });
  window.addEventListener('keydown', unlockFirstGesture, { capture: true, passive: true });

  window.addEventListener('resize', () => {
    device.maxPixelRatio = quality === 'eco' ? 1.0 : Math.min(window.devicePixelRatio || 1, 1.5);
    app.resizeCanvas();
  });

  const flushSaveIfDirty = () => {
    if (saveManager.isDirty()) {
      void saveManager.saveNow(buildSaveSnapshot);
    }
  };

  let contextLost = false;
  let lowFpsStreak = 0;
  let autoDowngraded = false;
  let adaptiveWindowSec = 0;
  let adaptiveFrames = 0;

  const webglLostOverlay = document.getElementById('webgl-lost-overlay');
  const webglLostMsg = document.getElementById('webgl-lost-msg');
  document.getElementById('webgl-reload-btn')?.addEventListener('click', () => {
    window.location.reload();
  });

  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    contextLost = true;
    accumulator = 0;
    input.releaseAllInputs();
    audio.setBackgroundPaused(true);
    flushSaveIfDirty();
    if (webglLostMsg) {
      webglLostMsg.textContent = 'WebGL graphics context was interrupted. Waiting to restore automatically...';
    }
    webglLostOverlay?.classList.add('visible');
  });

  canvas.addEventListener('webglcontextrestored', () => {
    contextLost = false;
    webglLostOverlay?.classList.remove('visible');
    applyQualityPreset('eco');
    if (!document.hidden) {
      audio.setBackgroundPaused(false);
    }
    hud.showToast('Graphics restored (Low/Mobile mode)');
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      accumulator = 0;
      input.releaseAllInputs();
      audio.setBackgroundPaused(true);
      flushSaveIfDirty();
    } else if (!contextLost) {
      audio.setBackgroundPaused(false);
    }
  });
  window.addEventListener('blur', () => {
    accumulator = 0;
    input.releaseAllInputs();
  });
  window.addEventListener('pagehide', () => {
    input.releaseAllInputs();
    audio.setBackgroundPaused(true);
    flushSaveIfDirty();
  });

  // Prevent browser double-tap / gesture zoom on mobile shells
  document.addEventListener('gesturestart', (e) => e.preventDefault(), { passive: false });

  const rayOrigin = new Vec3();
  const rayEnd = new Vec3();
  const rayDir = new Vec3();
  const cursorHit: RaycastHit = { hit: false, x: 0, y: 0, z: 0, normal: new Vec3(0, 1, 0) };
  const normalScratch = new Vec3(0, 1, 0);

  let accumulator = 0;
  let simTime = 0;
  let autoSaveTimer = 0;
  let fpsAccum = 0;
  let fpsFrames = 0;
  let telemetryTimer = 0;

  let lastSavedActivePos = vehicleManager.getActive().getTransform().position.clone();
  let lastSavedActiveId = vehicleManager.getActiveId();
  let lastHudActiveId = lastSavedActiveId;
  let lastRayPointerX = -1;
  let lastRayPointerY = -1;

  let prevWaterDepth = 0;
  let wetTyreTimer = 0;
  let prevBikeStalled = false;
  let waterSplashTimer = 0;
  let prevStepSpeedMs = 0;
  const lastTrailPos = vehicleManager.getActive().getTransform().position.clone();

  let devInspectActive = false;

  app.on('update', (rawDt: number) => {
    if (document.hidden || contextLost) return;
    if (devInspectActive) {
      return;
    }
    const clampedDt = Math.min(Math.max(rawDt, 0), MAX_FRAME_DT);

    // Adaptive FPS guard: only evaluate after gameplay settles past shader warmup (simTime > 2.5s)
    if (!inMainMenu && simTime > 2.5 && quality === 'high' && !autoDowngraded && !photoMode.isActive()) {
      adaptiveWindowSec += rawDt;
      adaptiveFrames += 1;
      if (adaptiveWindowSec >= 2.0) {
        const rollingFps = adaptiveFrames / adaptiveWindowSec;
        lowFpsStreak = rollingFps < 30 ? lowFpsStreak + 1 : 0;
        adaptiveWindowSec = 0;
        adaptiveFrames = 0;
        if (lowFpsStreak >= 2) {
          autoDowngraded = true;
          applyQualityPreset('eco');
          saveManager.markDirty();
          hud.showToast('Auto-switched to Low Quality for 30+ FPS');
        }
      }
    }

    if (inMainMenu) {
      heroTime += clampedDt;
      const charCustom = mainMenu.isCharacterCustomizing();
      const gyWorker = terrain.sampleHeight(-6.4, -9.2);
      if (charCustom) {
        excavator.entity.enabled = false;
        jeep.entity.enabled = false;
        player.setWorldYawPosition(-6.4, gyWorker, -9.2, charPreviewYawDeg, 'standing');
        player.updateCharacterPreviewIdle(heroTime);

        const portrait = window.innerWidth <= 680;
        const focusTargets: Record<
          CharacterFocusSection,
          { dist: number; posY: number; lookY: number; portraitPosY: number; portraitLookY: number; sideScale: number }
        > = {
          full: { dist: 3.25, posY: 1.15, lookY: 0.92, portraitPosY: 1.18, portraitLookY: 0.56, sideScale: 1.0 },
          helmet: { dist: 1.38, posY: 1.62, lookY: 1.56, portraitPosY: 1.56, portraitLookY: 1.44, sideScale: 0.42 },
          face: { dist: 1.14, posY: 1.50, lookY: 1.47, portraitPosY: 1.48, portraitLookY: 1.39, sideScale: 0.35 },
          shirt: { dist: 1.85, posY: 1.24, lookY: 1.14, portraitPosY: 1.18, portraitLookY: 0.96, sideScale: 0.58 },
          pants: { dist: 1.85, posY: 0.62, lookY: 0.56, portraitPosY: 0.58, portraitLookY: 0.42, sideScale: 0.58 },
          boots: { dist: 1.38, posY: 0.24, lookY: 0.14, portraitPosY: 0.24, portraitLookY: 0.08, sideScale: 0.42 },
        };
        const focusTarget = focusTargets[charFocusSection];

        const desiredX = portrait ? -6.4 : -6.4 + 1.05 * focusTarget.sideScale;
        const desiredLookX = portrait ? -6.4 : -6.4 + 0.75 * focusTarget.sideScale;
        const desiredPosY = gyWorker + (portrait ? focusTarget.portraitPosY : focusTarget.posY);
        const desiredLookY = gyWorker + (portrait ? focusTarget.portraitLookY : focusTarget.lookY);
        const desiredZ = -9.2 + focusTarget.dist;
        const desiredLookZ = -9.2;

        const damp = 1 - Math.exp(-7.5 * clampedDt);
        charCamPosX += (desiredX - charCamPosX) * damp;
        charCamPosY += (desiredPosY - charCamPosY) * damp;
        charCamPosZ += (desiredZ - charCamPosZ) * damp;
        charCamLookX += (desiredLookX - charCamLookX) * damp;
        charCamLookY += (desiredLookY - charCamLookY) * damp;
        charCamLookZ += (desiredLookZ - charCamLookZ) * damp;

        cameraEntity.setPosition(charCamPosX, charCamPosY, charCamPosZ);
        cameraEntity.lookAt(charCamLookX, charCamLookY, charCamLookZ);
      } else {
        excavator.entity.enabled = true;
        jeep.entity.enabled = true;
        player.setWorldYawPosition(-6.4, gyWorker, -9.2, 24, 'standing');
        player.updateMenuHeroWave(heroTime);
        excavator.updateHeroIdle(heroTime);
        jeep.updateHeroIdle(heroTime);

        const driftX = Math.sin(heroTime * 0.22) * 1.35;
        const driftY = Math.cos(heroTime * 0.17) * 0.24;
        const camX = -2.2 + driftX;
        const camY = 3.6 + driftY;
        const camZ = -18.2;
        cameraEntity.setPosition(camX, camY, camZ);
        cameraEntity.lookAt(-9.5, 1.9, -6.2);
      }

      // Gentle drifting leaves/dust motes across the sunlit quarry background
      heroLeafTimer += clampedDt;
      if (heroLeafTimer >= (quality === 'eco' ? 0.35 : 0.18)) {
        heroLeafTimer = 0;
        particles.emitDust(
          -14 + Math.random() * 18,
          3.4 + Math.random() * 2.2,
          -14 + Math.random() * 12,
          0.9 + Math.random() * 0.6,
          -0.25,
          0.5 + Math.random() * 0.4,
          0.22,
          0.38,
        );
      }
      particles.step(clampedDt, terrain);

      const heroAtmo = atmosphere.update(
        0.295, // Warm golden morning sunlight + soft valley mist
        0,
        null,
        -6.4,
        gyWorker,
        -9.2,
        24,
        false,
        36,
        10,
        cameraEntity.getPosition().x,
        cameraEntity.getPosition().y,
        cameraEntity.getPosition().z,
      );
      const heroWind = windSystem.step(clampedDt, 0);
      jeep.setWind(heroWind.windVx, heroWind.windVz);
      env.update(
        heroTime,
        clampedDt,
        -6.4,
        -9.2,
        undefined,
        0,
        heroAtmo.nightFactor,
        heroAtmo.fogColor,
        heroWind,
      );
      cameraComp.clearColor = heroAtmo.skyHorizon;
      hud.tickToast(rawDt);
      return;
    }

    if (photoMode.isActive()) {
      const photoAnchorTf = vehicleManager.getActive().getTransform();
      const stepInput = input.consumeStepInput(cameraCtrl.getYawRad());
      const vertMove =
        (input.isKeyHeld('Space') || input.isKeyHeld('KeyE') || stepInput.bucketLiftHeld > 0 ? 1 : 0) -
        (input.isKeyHeld('ShiftLeft') || input.isKeyHeld('KeyQ') || stepInput.bucketLiftHeld < 0 ? 1 : 0);
      photoMode.stepFreeCamera(
        clampedDt,
        cameraEntity,
        terrain,
        stepInput.moveX,
        stepInput.moveZ,
        vertMove,
        stepInput.orbitDeltaX,
        stepInput.orbitDeltaY,
        stepInput.zoomDelta,
      );
      if (Math.abs(stepInput.zoomDelta) > 0.001) {
        hud.setPhotoModeUi(true, photoMode.getSettings(), quality);
      }

      const freePos = photoMode.getFreePos();
      weather.step(
        clampedDt,
        freePos.x,
        freePos.y,
        freePos.z,
        terrain,
        photoAnchorTf.position.x,
        photoAnchorTf.position.z,
      );
      const pWeather = weather.getState();
      terrain.setWeatherState(pWeather.intensity, pWeather.wetness);
      terrain.updateStreamingCenter(freePos.x, freePos.z);
      terrain.flushPendingMeshesIfDue(false);
      const activeWater = terrain.sampleWaterState(freePos.x, freePos.z);
      const pAtmo = atmosphere.update(
        photoMode.getSettings().timeOfDay,
        pWeather.intensity,
        morningFogOverride,
        freePos.x,
        freePos.y,
        freePos.z,
        cameraEntity.getEulerAngles().y,
        false,
        activeWater.distToRiver,
        Math.max(8, 12),
        freePos.x,
        freePos.y,
        freePos.z,
      );
      env.update(
        simTime + clampedDt,
        clampedDt,
        freePos.x,
        freePos.z,
        quality === 'eco' ? undefined : particles,
        pWeather.intensity,
        pAtmo.nightFactor,
        pAtmo.fogColor,
      );
      particles.step(clampedDt, terrain);
      cameraComp.clearColor = pAtmo.skyHorizon;
      updateViewCullState(
        viewCullState,
        cameraEntity.getPosition(),
        cameraEntity.forward,
        cameraComp,
        canvas.width || window.innerWidth,
        canvas.height || window.innerHeight,
        env.sunLightEntity.forward,
        env.sunLightEntity.light?.shadowDistance ?? 58,
        15,
      );
      env.updateViewCulling(viewCullState);
      wheelBatcher.flush(viewCullState);
      hud.tickToast(rawDt);
      return;
    }

    if (hud.isSettingsOpen()) {
      accumulator = 0;
      hud.tickToast(rawDt);
      const active = vehicleManager.getActive();
      const activeTf = active.getTransform();
      const activeWater = terrain.sampleWaterState(activeTf.position.x, activeTf.position.z);
      const atmoSample = atmosphere.update(
        timeOfDay,
        weather.getState().intensity,
        morningFogOverride,
        activeTf.position.x,
        activeTf.position.y,
        activeTf.position.z,
        cameraCtrl.getYawDeg() + 180,
        vehicleManager.isVehicleSeated(),
        activeWater.distToRiver,
        Math.max(8, 12),
        cameraEntity.getPosition().x,
        cameraEntity.getPosition().y,
        cameraEntity.getPosition().z,
      );
      const dc = app.stats.drawCalls;
      const hudState = active.getHudState();
      const markers = vehicleManager.getAll().map((v) => {
        const t = v.getTransform();
        return { id: v.id, x: t.position.x, z: t.position.z, yawDeg: t.yaw };
      });
      hud.update({
        fps: 0,
        totalDc: dc.total,
        forwardDc: dc.forward,
        shadowDc: dc.shadow,
        drawCallBudget: DRAW_CALL_BUDGET,
        movedM3: dirtMovedM3,
        activeId: hudState.id,
        speedKmh: 0,
        loadPercent: hudState.loadPercent,
        loadLabel: hudState.loadLabel,
        hint: hudState.hint,
        showActionBtn: false,
        actionBtnLabel: 'Dig',
        showBrakeBtn: active.isParkingBrakeOn !== undefined,
        showHornBtn: vehicleManager.isVehicleSeated() && active.id === 'haulTruck',
        showLightsBtn: vehicleManager.isVehicleSeated() && active.getHeadlightPose !== undefined,
        lightMode: vehicleManager.isVehicleSeated() ? (active.getLightMode?.() ?? 'off') : 'off',
        parkingBrakeOn: active.isParkingBrakeOn?.() ?? false,
        showLoaderArmBtns: false,
        showBikeTypeBtn: false,
        underwater: false,
        bikeName: dirtBike.getConfig().name,
        quality,
        muted,
        showStats,
        touchEnabled: activeTouchEnabled,
        keyBindings,
        volumes: audio.getVolumes(),
        clockText: atmoSample.clockText,
        phaseIcon: atmoSample.phaseIcon,
        weatherText: weather.getState().label,
        rainLensOpacity: 0,
        camLookYawDeg: cameraCtrl.getYawDeg() + 180,
        markers,
      });
      return;
    }

    accumulator += clampedDt;

    while (accumulator >= FIXED_DT) {
      simTime += FIXED_DT;
      timeOfDay = (timeOfDay + FIXED_DT / GAME_DAY_REAL_SECONDS) % 1;

      const stepInput = input.consumeStepInput(cameraCtrl.getYawRad());
      cameraCtrl.applyUserLook(
        stepInput.orbitDeltaX,
        stepInput.orbitDeltaY,
        stepInput.zoomDelta,
        stepInput.isOrbitDragging,
      );
      if (stepInput.resetCameraJustPressed) {
        const camCfg = vehicleManager.getActive().getCameraConfig();
        cameraCtrl.resetBehindTarget(camCfg.followYawDeg, camCfg.pitchDeg);
      }
      if (stepInput.debugCollidersJustPressed) {
        const on = colliderDebug.toggle();
        hud.showToast(`Colliders Debug (V): ${on ? 'ON' : 'OFF'}`);
      }
      if (stepInput.parkingBrakeJustPressed) {
        const act = vehicleManager.getActive();
        if (act.isParkingBrakeOn) {
          hud.showToast(`Parking Brake (B): ${act.isParkingBrakeOn() ? 'OFF' : 'ON'}`);
        }
      }
      if (stepInput.headlightsJustPressed && vehicleManager.isVehicleSeated()) {
        toggleActiveHeadlights();
      }

      const prevVariant = dirtBike.getVariantId();
      const { statusMessage } = vehicleManager.fixedUpdate(FIXED_DT, stepInput, terrain, collision);
      if (statusMessage) {
        hud.showToast(statusMessage);
        if (statusMessage.startsWith('Crashed')) {
          const crashPos = dirtBike.getTransform().position;
          audio.playImpact(0.95, crashPos.x, crashPos.y + 0.5, crashPos.z);
        }
        saveManager.markDirty();
      }
      if (dirtBike.getVariantId() !== prevVariant) {
        const cfg = dirtBike.getConfig();
        saveManager.markDirty();
        hud.showToast(`Bike: ${cfg.name} — ${cfg.description}`);
      }

      const active = vehicleManager.getActive();
      const activeTf = active.getTransform();
      input.setAllowLeftDragOrbit(
        !(active.id === 'excavator' && vehicleManager.isVehicleSeated()),
      );

      if (active.id !== lastSavedActiveId) {
        lastSavedActiveId = active.id;
        lastSavedActivePos.copy(activeTf.position);
        cameraCtrl.resetVehicleState();
        saveManager.markDirty();
      } else if (activeTf.position.distance(lastSavedActivePos) > 0.4) {
        lastSavedActivePos.copy(activeTf.position);
        saveManager.markDirty();
      }

      if (active.id === 'excavator' && vehicleManager.isVehicleSeated()) {
        const haulTf = haulTruck.getTransform();
        let hoverTruckDetected = false;
        let hoverDiggable = true;
        let hoverBreakableRock = false;

        if (stepInput.hasPointer) {
          const pointerMoved =
            stepInput.tapTriggered ||
            Boolean(stepInput.digJustPressed && stepInput.isMouseClick) ||
            Boolean(stepInput.dropJustPressed && stepInput.isMouseClick) ||
            Math.hypot(stepInput.pointerX - lastRayPointerX, stepInput.pointerY - lastRayPointerY) > 1.0 ||
            Math.abs(stepInput.orbitDeltaX) > 0.1 ||
            Math.abs(stepInput.orbitDeltaY) > 0.1 ||
            Math.abs(stepInput.moveZ) > 0.05 ||
            Math.abs(stepInput.moveX) > 0.05;
          if (pointerMoved || !cursorHit.hit) {
            const rawX =
              stepInput.tapTriggered ||
              ((stepInput.digJustPressed || stepInput.dropJustPressed) && stepInput.isMouseClick)
                ? (stepInput.clickScreenX ?? stepInput.pointerX)
                : stepInput.pointerX;
            const rawY =
              stepInput.tapTriggered ||
              ((stepInput.digJustPressed || stepInput.dropJustPressed) && stepInput.isMouseClick)
                ? (stepInput.clickScreenY ?? stepInput.pointerY)
                : stepInput.pointerY;
            lastRayPointerX = rawX;
            lastRayPointerY = rawY;
            const rect = canvas.getBoundingClientRect();
            const sx = rawX - rect.left;
            const sy = rawY - rect.top;
            cameraComp.screenToWorld(sx, sy, cameraComp.nearClip, rayOrigin);
            cameraComp.screenToWorld(sx, sy, 220, rayEnd);
            rayDir.sub2(rayEnd, rayOrigin).normalize();

            const truckHit = raycastHaulTruckBox(
              rayOrigin,
              rayDir,
              haulTf.position,
              haulTf.yaw,
              64,
            );
            const rockHit = env.breakableRocks.raycast(rayOrigin, rayDir, 64);
            terrain.raycast(rayOrigin, rayDir, 68, cursorHit);
            const terrainDist = cursorHit.hit
              ? Math.hypot(
                  cursorHit.x - rayOrigin.x,
                  cursorHit.y - rayOrigin.y,
                  cursorHit.z - rayOrigin.z,
                )
              : Infinity;

            if (truckHit.hit && truckHit.distance <= Math.min(terrainDist, rockHit.distance) + 0.35) {
              hoverTruckDetected = true;
              cursorHit.hit = true;
              cursorHit.x = truckHit.x;
              cursorHit.y = truckHit.y;
              cursorHit.z = truckHit.z;
              cursorHit.normal.set(0, 1, 0);
            } else if (rockHit.hit && rockHit.distance <= terrainDist + 0.35) {
              hoverBreakableRock = true;
              hoverDiggable = excavator.getAttachment() === 'breaker';
              cursorHit.hit = true;
              cursorHit.x = rockHit.x;
              cursorHit.y = rockHit.y;
              cursorHit.z = rockHit.z;
              cursorHit.normal.set(0, 1, 0);
            } else if (cursorHit.hit) {
              hoverBreakableRock = Boolean(
                env.breakableRocks.hasRockNear(cursorHit.x, cursorHit.z, 1.4),
              );
              const soilOk = terrain.isDiggableAt?.(cursorHit.x, cursorHit.z) ?? true;
              const waterCheck = terrain.sampleWaterState?.(cursorHit.x, cursorHit.z);
              hoverDiggable = soilOk && (!waterCheck || waterCheck.depth <= 0.45);
            }
          } else if (cursorHit.hit) {
            const truckHit = raycastHaulTruckBox(
              rayOrigin,
              rayDir,
              haulTf.position,
              haulTf.yaw,
              64,
            );
            const rockHit = env.breakableRocks.raycast(rayOrigin, rayDir, 64);
            if (truckHit.hit) {
              hoverTruckDetected = true;
            } else if (rockHit.hit) {
              hoverBreakableRock = true;
              hoverDiggable = excavator.getAttachment() === 'breaker';
            } else {
              const soilOk = terrain.isDiggableAt?.(cursorHit.x, cursorHit.z) ?? true;
              const waterCheck = terrain.sampleWaterState?.(cursorHit.x, cursorHit.z);
              hoverDiggable = soilOk && (!waterCheck || waterCheck.depth <= 0.45);
            }
          }
        } else {
          const cabYawRad =
            ((activeTf.yaw + excavator.getCabLocalYawDeg()) * Math.PI) / 180;
          cursorHit.x = activeTf.position.x + Math.sin(cabYawRad) * 5.2;
          cursorHit.z = activeTf.position.z + Math.cos(cabYawRad) * 5.2;
          cursorHit.y = terrain.sampleHeight(cursorHit.x, cursorHit.z);
          terrain.sampleNormal(cursorHit.x, cursorHit.z, normalScratch);
          cursorHit.normal.copy(normalScratch);
          cursorHit.hit = true;
          hoverBreakableRock = Boolean(env.breakableRocks.hasRockNear(cursorHit.x, cursorHit.z, 1.8));
          const soilOk = terrain.isDiggableAt?.(cursorHit.x, cursorHit.z) ?? true;
          const waterCheck = terrain.sampleWaterState?.(cursorHit.x, cursorHit.z);
          hoverDiggable = soilOk && (!waterCheck || waterCheck.depth <= 0.45);
        }

        excavator.setHoverTarget(
          cursorHit.x,
          cursorHit.y,
          cursorHit.z,
          cursorHit.hit,
          hoverTruckDetected,
          hoverDiggable,
          hoverBreakableRock,
        );
        const msg = excavator.handleAction(
          FIXED_DT,
          stepInput,
          terrain,
          vehicleManager.getProtectedFootprints(),
        );
        if (msg) hud.showToast(msg);

        cursorRing.updateReachRings(false, 0, 0, 0);
        const locked = excavator.getLockedTarget();
        cursorRing.updateLockedMarker(locked.active, locked.x, locked.y, locked.z, locked.kind);

        if (cursorHit.hit) {
          const inReach = excavator.isTargetInReach();
          const att = excavator.getAttachment();
          const breakerCanHit = att === 'breaker' && hoverBreakableRock && inReach;
          const bucketCanDigOrLoad =
            att === 'bucket' &&
            ((hoverTruckDetected && inReach) || (inReach && hoverDiggable && !hoverBreakableRock));
          const markerTone: CursorMarkerTone =
            att === 'bucket' && hoverTruckDetected && inReach
              ? 'blue'
              : breakerCanHit || bucketCanDigOrLoad
                ? 'green'
                : 'red';
          if (hoverTruckDetected) {
            haulTruck.getBedWorldCenter(bedCenterScratch);
            cursorRing.updatePose(
              bedCenterScratch.x,
              haulTruck.getBedTopY() + 0.14,
              bedCenterScratch.z,
              Vec3.UP,
              markerTone,
              1.0,
              false,
            );
          } else {
            // Show only the small marker dot cleanly without large brush/reach rings
            cursorRing.updatePose(
              cursorHit.x,
              cursorHit.y,
              cursorHit.z,
              cursorHit.normal,
              markerTone,
              EXCAVATOR_BRUSH_RADIUS,
              false,
            );
          }
          cursorRing.updateTruckOutline(false, 0, 0, 0, 0);
        } else {
          cursorRing.setVisible(false);
          cursorRing.updateTruckOutline(false, 0, 0, 0, 0);
        }
      } else {
        cursorRing.setVisible(false);
      }

      // Stream terrain chunks, river water & forest props around active vehicle + stamp tyre trails
      const curWeather = weather.getState();
      const windNow = windSystem.step(FIXED_DT, curWeather.intensity);
      jeep.setWind(windNow.windVx, windNow.windVz);
      env.update(
        simTime,
        FIXED_DT,
        activeTf.position.x,
        activeTf.position.z,
        quality === 'eco' ? undefined : particles,
        curWeather.intensity,
        undefined,
        undefined,
        windNow,
      );
      if (env.dugWaterFlow.getActiveVersion() !== lastWaterSaveVer) {
        lastWaterSaveVer = env.dugWaterFlow.getActiveVersion();
        saveManager.markDirty();
      }

      const waterSample = terrain.sampleWaterState(activeTf.position.x, activeTf.position.z);
      const wDepth = waterSample.depth;
      if (wDepth > 0.05) {
        wetTyreTimer = 6.0;
      } else if (wetTyreTimer > 0) {
        wetTyreTimer = Math.max(0, wetTyreTimer - FIXED_DT);
      }

      const bikeStalledNow = active.id === 'dirtBike' && dirtBike.isStalledInWater();
      if (bikeStalledNow && !prevBikeStalled) {
        hud.showToast('Dirt Bike stalled in deep water! Press R to recover to dry bank');
      }
      prevBikeStalled = bikeStalledNow;

      const movedTrailDist = Math.hypot(
        activeTf.position.x - lastTrailPos.x,
        activeTf.position.z - lastTrailPos.z,
      );
      if (movedTrailDist > 1.25 && (active.id !== 'player' || wDepth > 0.15)) {
        lastTrailPos.copy(activeTf.position);
        const w =
          active.id === 'excavator'
            ? 2.1
            : active.id === 'haulTruck' || active.id === 'wheelLoader'
              ? 3.1
              : active.id === 'jeep'
                ? 1.55
                : active.id === 'player'
                  ? 0.9
                  : 0.42;
        const trailKind: 'dirt' | 'wet' | 'wake' =
          wDepth > 0.06 ? 'wake' : wetTyreTimer > 0 || wDepth > 0.01 ? 'wet' : 'dirt';
        trails.stamp(
          activeTf.position.x,
          activeTf.position.z,
          activeTf.yaw,
          w,
          1.35,
          terrain,
          trailKind,
          waterSample.surfaceY,
        );
        if (active.id === 'jeep' && jeep.getDriftState().active && wDepth <= 0.05) {
          const [rwL, rwR] = jeep.getRearWheelWorldPositions();
          trails.stamp(rwL.x, rwL.z, activeTf.yaw, 0.44, 1.45, terrain, 'wet');
          trails.stamp(rwR.x, rwR.z, activeTf.yaw, 0.44, 1.45, terrain, 'wet');
        }
        if (wDepth > 0.08 && quality !== 'eco') {
          particles.emitSplash(
            activeTf.position.x,
            waterSample.surfaceY + 0.16,
            activeTf.position.z,
            (Math.random() - 0.5) * 2.4,
            1.4 + Math.random() * 1.1,
            (Math.random() - 0.5) * 2.4,
            0.45,
            1.45,
            0.55,
          );
        }
      }

      const curSpeedMs = activeTf.speedKmh / 3.6;
      const rainSt = weather.getState();
      terrain.setWeatherState(rainSt.intensity, rainSt.wetness);
      if (movedTrailDist > 1.25 && (rainSt.wetness > 0.35 || rainSt.intensity > 0.25)) {
        // Extra rain splash spray behind wheels on saturated ground
        if (quality !== 'eco' && active.id !== 'player') {
          particles.emitSplash(
            activeTf.position.x,
            activeTf.position.y + 0.25,
            activeTf.position.z,
            (Math.random() - 0.5) * 1.8,
            1.1,
            (Math.random() - 0.5) * 1.8,
            0.35,
            1.05,
            0.42,
          );
        }
      }
      if (wDepth > 0.05 && prevWaterDepth <= 0.05 && curSpeedMs > 1.2) {
        audio.playSplash(Math.min(1, 0.35 + curSpeedMs / 14), activeTf.position.x, activeTf.position.y, activeTf.position.z);
        if (quality !== 'eco') {
          for (let sp = 0; sp < 4; sp++) {
            particles.emitSplash(
              activeTf.position.x + (Math.random() - 0.5) * 1.2,
              waterSample.surfaceY + 0.2,
              activeTf.position.z + (Math.random() - 0.5) * 1.2,
              (Math.random() - 0.5) * 3.2,
              2.2 + Math.random() * 1.4,
              (Math.random() - 0.5) * 3.2,
              0.5,
              1.5,
              0.6,
            );
          }
        }
      } else if (wDepth > 0.05 && curSpeedMs > 3.2) {
        waterSplashTimer += FIXED_DT;
        if (waterSplashTimer >= 0.32) {
          waterSplashTimer = 0;
          audio.playSplash(Math.min(0.8, 0.25 + curSpeedMs / 18), activeTf.position.x, activeTf.position.y, activeTf.position.z);
        }
      }
      prevWaterDepth = wDepth;

      if (active.id === 'player' && player.consumeStepAudioEvent()) {
        audio.playFootstep(activeTf.position.x, activeTf.position.y, activeTf.position.z, wDepth > 0.05);
      }

      const speedDrop = prevStepSpeedMs - curSpeedMs;
      if (speedDrop > 5.2 && !stepInput.jumpHeld) {
        audio.playImpact(Math.min(1, speedDrop / 14), activeTf.position.x, activeTf.position.y + 0.5, activeTf.position.z);
      }
      prevStepSpeedMs = curSpeedMs;

      trails.stepAndFlush(FIXED_DT);
      collision.step(FIXED_DT, terrain);
      particles.step(FIXED_DT, terrain);

      const seatedNow = vehicleManager.isVehicleSeated();
      const animalThreats: AnimalThreatEntity[] = [];
      for (const v of vehicleManager.getAll()) {
        if (v.id === 'player' && seatedNow) continue;
        const tf = v.getTransform();
        const spdMs = tf.speedKmh / 3.6;
        const yawRad = (tf.yaw * Math.PI) / 180;
        const r =
          v.id === 'haulTruck'
            ? 2.7
            : v.id === 'excavator' || v.id === 'wheelLoader'
              ? 2.0
              : v.id === 'jeep'
                ? 1.35
                : v.id === 'dirtBike'
                  ? 0.78
                  : 0.48;
        animalThreats.push({
          x: tf.position.x,
          y: tf.position.y,
          z: tf.position.z,
          speedMs: spdMs,
          vx: Math.sin(yawRad) * spdMs,
          vz: Math.cos(yawRad) * spdMs,
          radius: r,
        });
      }
      const camPosStep = cameraEntity.getPosition();
      const camFwdStep = cameraEntity.forward;
      animals.step(
        FIXED_DT,
        terrain,
        animalThreats,
        camPosStep.x,
        camPosStep.z,
        camFwdStep.x,
        camFwdStep.z,
        quality === 'eco' ? undefined : particles,
        audio,
      );

      // Periodic 5-second dirty-flagged auto-save (never every frame)
      autoSaveTimer += FIXED_DT;
      if (autoSaveTimer >= AUTO_SAVE_INTERVAL_SEC) {
        autoSaveTimer = 0;
        flushSaveIfDirty();
      }

      accumulator -= FIXED_DT;
    }

    const active = vehicleManager.getActive();
    const activeTf = active.getTransform();
    terrain.flushPendingMeshesIfDue(false);
    vehicleManager.updateVisuals(rawDt, terrain);
    if (colliderDebug.isVisible()) {
      colliderDebug.update(
        collision,
        terrain,
        [
          ...player.getDynamicColliders(),
          ...excavator.getDynamicColliders(),
          ...haulTruck.getDynamicColliders(),
          ...wheelLoader.getDynamicColliders(),
          ...jeep.getDynamicColliders(),
          ...dirtBike.getDynamicColliders(),
        ],
        [
          ...excavator.getGroundContacts(),
          ...haulTruck.getGroundContacts(),
          ...wheelLoader.getGroundContacts(),
          ...jeep.getGroundContacts(),
          ...dirtBike.getGroundContacts(),
        ],
      );
    }
    cameraCtrl.update(
      rawDt,
      active.getCameraConfig(),
      terrain,
      activeTf.speedKmh,
      collision,
      vehicleManager.getOtherDynamicColliders(active.id),
      active.id,
    );
    const riverNear = env.getNearestRiverPoint(activeTf.position.x, activeTf.position.z);
    const camPosNow = cameraEntity.getPosition();
    updateViewCullState(
      viewCullState,
      camPosNow,
      cameraEntity.forward,
      cameraComp,
      canvas.width || window.innerWidth,
      canvas.height || window.innerHeight,
      env.sunLightEntity.forward,
      env.sunLightEntity.light?.shadowDistance ?? 58,
      15,
    );
    env.updateViewCulling(viewCullState);
    wheelBatcher.flush(viewCullState);
    const windRenderNow = windSystem.getState();
    weather.step(
      rawDt,
      camPosNow.x,
      camPosNow.y,
      camPosNow.z,
      terrain,
      activeTf.position.x,
      activeTf.position.z,
      windRenderNow,
    );
    const weatherNow = weather.getState();
    const insideWorkstation = isInsideWorkstationRoof(activeTf.position.x, activeTf.position.z);

    const activeWater = terrain.sampleWaterState(activeTf.position.x, activeTf.position.z);
    const activeSeated = vehicleManager.isVehicleSeated();
    const activeLightMode = activeSeated ? (active.getLightMode?.() ?? 'off') : 'off';
    const activeLightsOn = activeSeated && activeLightMode !== 'off';
    const activeLightPose = activeSeated ? (active.getHeadlightPose?.() ?? null) : null;
    const atmoSample = atmosphere.update(
      timeOfDay,
      weatherNow.intensity,
      morningFogOverride,
      activeTf.position.x,
      activeTf.position.y,
      activeTf.position.z,
      activeTf.yaw,
      activeSeated,
      activeWater.distToRiver,
      Math.max(8, 12),
      camPosNow.x,
      camPosNow.y,
      camPosNow.z,
      activeLightPose,
      activeLightsOn,
    );
    latestNightBeamStrength = Math.max(atmoSample.nightFactor, atmoSample.morningFogFactor * 0.85);
    env.setAtmosphereTint(atmoSample.nightFactor, atmoSample.fogColor);
    cheapBeamBatcher.beginFrame(latestNightBeamStrength);

    for (const v of vehicleManager.getAll()) {
      const isAct = v.id === active.id;
      const vt = v.getTransform();
      const dist = Math.hypot(vt.position.x - camPosNow.x, vt.position.z - camPosNow.z);
      if ('entity' in v && v.entity instanceof Entity) {
        const vRad =
          v.id === 'haulTruck'
            ? 6.5
            : v.id === 'excavator'
              ? 5.8
              : v.id === 'wheelLoader'
                ? 4.8
                : v.id === 'player'
                  ? 1.8
                  : 3.2;
        const inV =
          isAct ||
          (dist < 265 && isSphereInView(vt.position.x, vt.position.y + 1.5, vt.position.z, vRad, viewCullState));
        const needS =
          !inV &&
          quality !== 'eco' &&
          isShadowBoxNeeded(
            vt.position.x,
            vt.position.y + 1.5,
            vt.position.z,
            vRad * 0.75,
            2.6,
            vRad * 0.75,
            viewCullState,
          );
        v.entity.enabled = inV || needS;
      }
      if (v.updateLights) {
        const vMode = v.getLightMode?.() ?? 'off';
        const vLightsOn = vMode !== 'off';
        v.updateLights(vMode, isAct && activeSeated && vLightsOn, latestNightBeamStrength);
        if (vLightsOn && !(isAct && activeSeated) && dist < 120 && v.getHeadlightPose) {
          const pose = v.getHeadlightPose();
          const reach =
            pose.beamProfile?.cheapReach ??
            (v.id === 'haulTruck' ? 16 : v.id === 'dirtBike' ? 10 : 13);
          const width =
            pose.beamProfile?.cheapHalfW ??
            (v.id === 'haulTruck' ? 4.4 : v.id === 'dirtBike' ? 2.1 : 3.2);
          cheapBeamBatcher.pushBeam(pose.origin, pose.forward, reach, width);
        }
      }
    }
    cheapBeamBatcher.flush();
    cameraComp.clearColor = atmoSample.skyHorizon;
    audio.setRiverPosition(riverNear.x, riverNear.y, riverNear.z);
    audio.setWaterfallPosition(env.waterfallPos.x, env.waterfallPos.y, env.waterfallPos.z);
    audio.updateListener(cameraEntity.getPosition(), cameraEntity.forward, cameraEntity.up);

    const exAudio = excavator.getAudioState();
    const trAudio = haulTruck.getAudioState();
    const wlAudio = wheelLoader.getAudioState();
    const jpAudio = jeep.getAudioState();
    const bkAudio = dirtBike.getAudioState();
    const isSeated = vehicleManager.isVehicleSeated();
    const mudStrain = Math.min(0.55, terrain.sampleLooseDepth(activeTf.position.x, activeTf.position.z) * 0.32);

    const activeTele =
      active.id === 'excavator'
        ? {
            activeVehicleId: active.id,
            vehiclePos: activeTf.position,
            speedKmh: activeTf.speedKmh,
            signedSpeedMs: exAudio.signedSpeed,
            throttle: exAudio.throttle,
            loadStrain: Math.min(1, exAudio.loadStrain + mudStrain),
            isBike: false,
            isReversing: false,
            isSeated,
            excavatorHydRate: exAudio.hydRate,
            excavatorBucketScrape: exAudio.scraping,
            excavatorPouring: exAudio.pouring,
            truckBedLifting: false,
            truckDumping: false,
          }
        : active.id === 'haulTruck'
          ? {
              activeVehicleId: active.id,
              vehiclePos: activeTf.position,
              speedKmh: activeTf.speedKmh,
              signedSpeedMs: trAudio.signedSpeed,
              throttle: trAudio.throttle,
              loadStrain: Math.min(1, trAudio.loadStrain + mudStrain),
              isBike: false,
              isReversing: trAudio.isReversing,
              isSeated,
              excavatorHydRate: 0,
              excavatorBucketScrape: false,
              excavatorPouring: false,
              truckBedLifting: trAudio.bedLifting,
              truckDumping: trAudio.dumping,
            }
          : active.id === 'wheelLoader'
            ? {
                activeVehicleId: active.id,
                vehiclePos: activeTf.position,
                speedKmh: activeTf.speedKmh,
                signedSpeedMs: wlAudio.signedSpeed,
                throttle: wlAudio.throttle,
                loadStrain: Math.min(1, wlAudio.loadStrain + mudStrain),
                isBike: false,
                isReversing: wlAudio.signedSpeed < -0.45,
                isSeated,
                excavatorHydRate: wlAudio.hydRate,
                excavatorBucketScrape: wlAudio.scraping,
                excavatorPouring: wlAudio.pouring,
                truckBedLifting: false,
                truckDumping: false,
              }
            : active.id === 'jeep'
            ? {
                activeVehicleId: active.id,
                vehiclePos: activeTf.position,
                speedKmh: activeTf.speedKmh,
                signedSpeedMs: jpAudio.signedSpeed,
                throttle: jpAudio.throttle,
                loadStrain: Math.min(1, jpAudio.loadStrain + mudStrain),
                skidIntensity: jpAudio.skidIntensity,
                skidSurface: jpAudio.skidSurface,
                isBike: false,
                isReversing: jpAudio.signedSpeed < -0.45,
                isSeated,
                excavatorHydRate: 0,
                excavatorBucketScrape: false,
                excavatorPouring: false,
                truckBedLifting: false,
                truckDumping: false,
              }
            : active.id === 'dirtBike'
            ? {
                activeVehicleId: active.id,
                vehiclePos: activeTf.position,
                speedKmh: activeTf.speedKmh,
                signedSpeedMs: bkAudio.signedSpeed,
                throttle: bkAudio.throttle,
                loadStrain: Math.min(1, bkAudio.loadStrain + mudStrain),
                isBike: true,
                bikeToneScale: bkAudio.toneScale,
                isReversing: false,
                isSeated,
                excavatorHydRate: 0,
                excavatorBucketScrape: false,
                excavatorPouring: false,
                truckBedLifting: false,
                truckDumping: false,
              }
            : {
                activeVehicleId: active.id,
                vehiclePos: activeTf.position,
                speedKmh: activeTf.speedKmh,
                signedSpeedMs: activeTf.speedKmh / 3.6,
                throttle: 0,
                loadStrain: 0,
                isBike: false,
                isReversing: false,
                isSeated: false,
                excavatorHydRate: 0,
                excavatorBucketScrape: false,
                excavatorPouring: false,
                truckBedLifting: false,
                truckDumping: false,
              };
    audio.updateFrame(
      rawDt,
      activeTele,
      windRenderNow.audioFactor,
      weatherNow.intensity,
      insideWorkstation,
    );
    hud.tickToast(rawDt);

    fpsAccum += rawDt;
    fpsFrames += 1;
    telemetryTimer += rawDt;
    const activeHudNow = vehicleManager.getActiveId();
    if (activeHudNow !== lastHudActiveId) {
      lastHudActiveId = activeHudNow;
      telemetryTimer = 1.0;
    }
    if (telemetryTimer >= 0.2 && fpsAccum > 0) {
      const fps = fpsFrames / fpsAccum;
      const dc = app.stats.drawCalls;
      const hudState = active.getHudState();
      const seatedExcavator = vehicleManager.isVehicleSeated() && active.id === 'excavator';
      const seatedLoader = vehicleManager.isVehicleSeated() && active.id === 'wheelLoader';
      const seatedTruckWithLoad =
        vehicleManager.isVehicleSeated() && active.id === 'haulTruck' && haulTruck.getLoadM3() > 0.05;
      const showHornBtn = vehicleManager.isVehicleSeated() && active.id === 'haulTruck';
      const showBikeBtn = active.id === 'dirtBike' && dirtBike.isNearBikeStand();
      const brakeSupported = active.isParkingBrakeOn !== undefined;
      const inWorkshopBay =
        !photoMode.isActive() &&
        vehicleManager.isVehicleSeated() &&
        active.id !== 'player' &&
        activeTf.speedKmh <= 4.5 &&
        isVehicleInWorkshopBay(active.id, activeTf.position.x, activeTf.position.z);
      if (!inWorkshopBay && workshopPreviewColor !== undefined) {
        active.setPaintColor?.(committedVehiclePaints.get(active.id) ?? null);
        workshopPreviewColor = undefined;
      }
      const markers = vehicleManager.getAll().map((v) => {
        const t = v.getTransform();
        return { id: v.id, x: t.position.x, z: t.position.z, yawDeg: t.yaw };
      });
      const camPos = cameraEntity.getPosition();
      const camWater = terrain.sampleWaterState(camPos.x, camPos.z);
      const underwater =
        (camWater.depth > 0.2 && camPos.y < camWater.surfaceY + 0.1) ||
        (activeWater.depth > 0.85 && activeTf.position.y + 0.9 < activeWater.surfaceY);

      hud.update({
        fps,
        totalDc: dc.total,
        forwardDc: dc.forward,
        shadowDc: dc.shadow,
        drawCallBudget: DRAW_CALL_BUDGET,
        movedM3: dirtMovedM3,
        activeId: hudState.id,
        speedKmh: hudState.speedKmh,
        loadPercent: hudState.loadPercent,
        loadLabel: hudState.loadLabel,
        hint: vehicleManager.isControlLocked() ? 'Boarding vehicle...' : hudState.hint,
        showActionBtn: seatedExcavator || seatedLoader || seatedTruckWithLoad,
        actionBtnLabel: seatedTruckWithLoad
          ? 'Tip Bed (E)'
          : seatedLoader
            ? 'Scoop/Dump (E)'
            : 'Dig',
        showDropBtn: seatedExcavator,
        dropBtnLabel: 'Drop',
        showBrakeBtn: brakeSupported,
        showHornBtn,
        showDriftBtn: vehicleManager.isVehicleSeated() && active.id === 'jeep',
        showLightsBtn: vehicleManager.isVehicleSeated() && active.getHeadlightPose !== undefined,
        showJumpBtn: active.id === 'player' || active.id === 'dirtBike',
        lightMode: vehicleManager.isVehicleSeated() ? (active.getLightMode?.() ?? 'off') : 'off',
        parkingBrakeOn: active.isParkingBrakeOn?.() ?? false,
        showLoaderArmBtns: seatedLoader,
        showBikeTypeBtn: showBikeBtn,
        underwater,
        bikeName: dirtBike.getConfig().name,
        quality,
        muted,
        showStats,
        touchEnabled: activeTouchEnabled,
        keyBindings,
        volumes: audio.getVolumes(),
        clockText: atmoSample.clockText,
        phaseIcon: atmoSample.phaseIcon,
        weatherText: weatherNow.label,
        rainLensOpacity:
          !insideWorkstation && vehicleManager.isVehicleSeated() ? weatherNow.intensity * 0.72 : 0,
        camLookYawDeg: cameraCtrl.getYawDeg() + 180,
        markers,
        deformedCells: terrain.getModifiedCellsForMap(),
        inWorkshopBay,
        workshopVehicleLabel: active.label,
        workshopAttachment: excavator.getAttachment(),
        workshopPaintHex:
          workshopPreviewColor !== undefined
            ? workshopPreviewColor
            : (committedVehiclePaints.get(active.id) ?? active.getPaintColor?.() ?? null),
        workshopPaintDirty:
          workshopPreviewColor !== undefined &&
          workshopPreviewColor !== (committedVehiclePaints.get(active.id) ?? null),
      });
      fpsAccum = 0;
      fpsFrames = 0;
      telemetryTimer = 0;
    }
  });

  onProgress?.(96, 'Starting simulation...');
  app.start();
  markStage('appStart');
  bootStages.totalStartAppMs = Math.round(
    performance.now() - (timingInput?.bootStartMs ?? performance.now()),
  );
  onProgress?.(100, 'Ready!');

  const exposeInspect = import.meta.env.DEV || true;
  if (exposeInspect) {
    (window as unknown as Record<string, unknown>).__DEV_INSPECT__ = {
      async enterGameplayForTest(mode: 'continue' | 'new' = 'new') {
        await startGameplaySession(mode);
      },
      returnToMenuForTest() {
        void returnToMainMenu();
      },
      getMenuInfo() {
        return {
          inMainMenu,
          heavyWorldReady,
          characterCustomizing: mainMenu.isCharacterCustomizing(),
          appearance: player.getAppearance(),
          bootStages,
        };
      },
      setView(opts: {
        active: boolean;
        pos?: [number, number, number];
        lookAt?: [number, number, number];
        timeOfDay?: number;
        rain?: 'auto' | 'clear' | 'drizzle' | 'normal' | 'heavy';
        fog?: number | null;
        stepSec?: number;
        hideHud?: boolean;
      }) {
        devInspectActive = opts.active;
        if (!opts.active) {
          hudRoot.style.display = '';
          return null;
        }
        hudRoot.style.display = opts.hideHud ? 'none' : '';
        if (typeof opts.timeOfDay === 'number') timeOfDay = opts.timeOfDay;
        if (opts.rain) weather.setOverride(opts.rain);
        if (opts.fog !== undefined) morningFogOverride = opts.fog;
        const px = opts.pos ? opts.pos[0] : -836;
        const py = opts.pos ? opts.pos[1] : 22;
        const pz = opts.pos ? opts.pos[2] : -856;
        const stepDur = opts.stepSec ?? 0.6;
        terrain.updateStreamingCenter(px, pz);
        terrain.flushPendingMeshesIfDue(true);
        const dtChunk = 0.05;
        const ticks = Math.max(1, Math.round(stepDur / dtChunk));
        for (let i = 0; i < ticks; i++) {
          simTime += dtChunk;
          const wPre = weather.getState();
          const windDev = windSystem.step(dtChunk, wPre.intensity);
          weather.step(dtChunk, px, py, pz, terrain, px, pz, windDev);
          const wNow = weather.getState();
          terrain.setWeatherState(wNow.intensity, wNow.wetness);
          const wWater = terrain.sampleWaterState(px, pz);
          const aSample = atmosphere.update(
            timeOfDay,
            wNow.intensity,
            morningFogOverride,
            px,
            py,
            pz,
            0,
            false,
            wWater.distToRiver,
            Math.max(8, 12),
            px,
            py,
            pz,
          );
          env.update(
            simTime,
            dtChunk,
            px,
            pz,
            particles,
            wNow.intensity,
            aSample.nightFactor,
            aSample.fogColor,
            windDev,
          );
          particles.step(dtChunk, terrain);
          cameraComp.clearColor = aSample.skyHorizon;
        }
        if (!opts.hideHud) {
          telemetryTimer = 1.0;
          const act = vehicleManager.getActive();
          const actTf = act.getTransform();
          const inWs =
            vehicleManager.isVehicleSeated() &&
            act.id !== 'player' &&
            isVehicleInWorkshopBay(act.id, actTf.position.x, actTf.position.z);
          const hudSt = act.getHudState();
          hud.update({
            fps: 60,
            totalDc: app.stats.drawCalls.total,
            forwardDc: app.stats.drawCalls.forward,
            shadowDc: app.stats.drawCalls.shadow,
            drawCallBudget: DRAW_CALL_BUDGET,
            movedM3: dirtMovedM3,
            activeId: hudSt.id,
            speedKmh: 0,
            loadPercent: hudSt.loadPercent,
            loadLabel: hudSt.loadLabel,
            hint: hudSt.hint,
            showActionBtn: false,
            actionBtnLabel: 'Dig',
            showBrakeBtn: act.isParkingBrakeOn !== undefined,
            showHornBtn: false,
            showLightsBtn: false,
            parkingBrakeOn: act.isParkingBrakeOn?.() ?? false,
            showLoaderArmBtns: false,
            showBikeTypeBtn: false,
            underwater: false,
            bikeName: dirtBike.getConfig().name,
            quality,
            muted,
            showStats,
            touchEnabled: activeTouchEnabled,
            keyBindings,
            volumes: audio.getVolumes(),
            clockText: formatTimeOfDay(timeOfDay),
            phaseIcon: 'Day',
            weatherText: 'Clear',
            camLookYawDeg: cameraCtrl.getYawDeg() + 180,
            markers: vehicleManager.getAll().map((v) => {
              const t = v.getTransform();
              return { id: v.id, x: t.position.x, z: t.position.z, yawDeg: t.yaw };
            }),
            inWorkshopBay: inWs,
            workshopVehicleLabel: act.label,
            workshopAttachment: excavator.getAttachment(),
            workshopPaintHex:
              workshopPreviewColor !== undefined
                ? workshopPreviewColor
                : (committedVehiclePaints.get(act.id) ?? act.getPaintColor?.() ?? null),
            workshopPaintDirty:
              workshopPreviewColor !== undefined &&
              workshopPreviewColor !== (committedVehiclePaints.get(act.id) ?? null),
          });
        }
        cameraEntity.setPosition(px, py, pz);
        if (opts.lookAt) {
          cameraEntity.lookAt(opts.lookAt[0], opts.lookAt[1], opts.lookAt[2]);
        }
        updateViewCullState(
          viewCullState,
          cameraEntity.getPosition(),
          cameraEntity.forward,
          cameraComp,
          canvas.width || window.innerWidth,
          canvas.height || window.innerHeight,
          env.sunLightEntity.forward,
          env.sunLightEntity.light?.shadowDistance ?? 58,
          15,
        );
        env.updateViewCulling(viewCullState);
        wheelBatcher.flush(viewCullState);
        for (const v of vehicleManager.getAll()) {
          if ('entity' in v && v.entity instanceof Entity) {
            const vt = v.getTransform();
            const vRad =
              v.id === 'haulTruck'
                ? 6.5
                : v.id === 'excavator'
                  ? 5.8
                  : v.id === 'wheelLoader'
                    ? 4.8
                    : v.id === 'player'
                      ? 1.8
                      : 3.2;
            const inV = isSphereInView(vt.position.x, vt.position.y + 1.5, vt.position.z, vRad, viewCullState);
            const needS =
              !inV &&
              quality !== 'eco' &&
              isShadowBoxNeeded(
                vt.position.x,
                vt.position.y + 1.5,
                vt.position.z,
                vRad * 0.75,
                2.6,
                vRad * 0.75,
                viewCullState,
              );
            v.entity.enabled = inV || needS;
          }
        }
        const dc = app.stats.drawCalls;
        return {
          totalDc: dc.total,
          forwardDc: dc.forward,
          shadowDc: dc.shadow,
        };
      },
      getHudInfo() {
        return {
          visibleBtns: Array.from(hudRoot.querySelectorAll('.hud-btn')).filter(
            (el) => (el as HTMLElement).offsetParent !== null,
          ).length,
          statsVisible: document.getElementById('draw-telemetry')?.style.display !== 'none',
        };
      },
      setExcavatorAttachment(att: 'bucket' | 'breaker') {
        excavator.setAttachment(att);
        env.setWorkshopRackAttachment(att);
        excavator.updateVisuals();
      },
      digAtForTest(x: number, z: number, radius = 3.2, vol = 8.0, dumpX?: number, dumpZ?: number) {
        const beforeY = terrain.sampleHeight(x, z);
        const dug = terrain.digBrush(x, z, radius, vol);
        let dumped = 0;
        if (dug > 0 && typeof dumpX === 'number' && typeof dumpZ === 'number') {
          dumped = terrain.dumpBrush(dumpX, dumpZ, radius, dug);
        }
        terrain.flushPendingMeshesIfDue(true);
        env.update(simTime, 0, x, z, undefined, 0);
        return {
          beforeY,
          afterY: terrain.sampleHeight(x, z),
          dug,
          dumped,
          mapCells: terrain.getModifiedCellsForMap().length,
          exportedChunks: terrain.exportModifiedChunks().length,
        };
      },
      dumpAtForTest(x: number, z: number, radius = 2.5, vol = 8.0) {
        const beforeY = terrain.sampleHeight(x, z);
        const dumped = terrain.dumpBrush(x, z, radius, vol);
        terrain.flushPendingMeshesIfDue(true);
        env.update(simTime, 0.1, x, z, undefined, 0);
        return {
          beforeY,
          afterY: terrain.sampleHeight(x, z),
          dumped,
        };
      },
      stepWaterFlowForTest(seconds: number, rainIntensity = 0) {
        const steps = Math.max(1, Math.round(seconds / 0.1));
        for (let i = 0; i < steps; i++) {
          env.dugWaterFlow.step(0.1, rainIntensity);
        }
        terrain.flushPendingMeshesIfDue(true);
        return {
          activeVersion: env.dugWaterFlow.getActiveVersion(),
          mapCells: terrain.getModifiedCellsForMap().length,
          totalDc: app.stats.drawCalls.total,
        };
      },
      getWaterAtForTest(x: number, z: number) {
        const ws = terrain.sampleWaterState(x, z);
        return {
          groundY: terrain.sampleRawGroundHeight(x, z),
          depth: ws.depth,
          surfaceY: ws.surfaceY,
          flowSpeed: ws.flowSpeed,
          flowX: ws.flowX,
          flowZ: ws.flowZ,
        };
      },
      async moveActiveVehicle(id: VehicleId, x: number, z: number, yawDeg = 0, yOverride?: number) {
        if (inMainMenu) {
          await startGameplaySession('new');
        }
        await ensureHeavyWorldAssets();
        for (const v of vehicleManager.getAll()) {
          if (v.id === id) {
            vehicleManager.switchImmediate(id);
            const tf = v.getTransform();
            const targetY =
              typeof yOverride === 'number'
                ? yOverride
                : collision.queryGroundSurface(terrain, x, z, terrain.sampleHeight(x, z), 1.5).height;
            tf.position.set(x, targetY, z);
            v.restore({ x, y: targetY, z, yaw: yawDeg, extra: { ...(v.serialize().extra ?? {}) } });
            v.updateVisuals(0);
            break;
          }
        }
      },
      stepActiveForTest(moveZ: number, moveX: number, frames = 30) {
        const active = vehicleManager.getActive();
        const dt = 1 / 60;
        const baseIn = input.consumeStepInput(0);
        for (let i = 0; i < frames; i++) {
          active.fixedUpdate(
            dt,
            { ...baseIn, moveZ, moveX },
            terrain,
            collision,
            vehicleManager.getOtherDynamicColliders(active.id),
          );
        }
        active.updateVisuals(0);
        const tf = active.getTransform();
        return {
          id: active.id,
          x: tf.position.x,
          y: tf.position.y,
          z: tf.position.z,
          yaw: tf.yaw,
          inBay: isVehicleInWorkshopBay(active.id, tf.position.x, tf.position.z),
        };
      },
      stepJeepDriftDemo() {
        vehicleManager.switchImmediate('jeep');
        jeep.restore({ x: -8, y: terrain.sampleHeight(-8, -16), z: -16, yaw: 10 });
        jeep.enter();
        const dt = 1 / 60;
        const baseIn = input.consumeStepInput(0);
        for (let i = 0; i < 75; i++) {
          jeep.fixedUpdate(dt, { ...baseIn, moveZ: 1, moveX: 0, jumpHeld: false, driftHeld: false }, terrain, collision, []);
        }
        for (let i = 0; i < 32; i++) {
          jeep.fixedUpdate(dt, { ...baseIn, moveZ: 1, moveX: 1, jumpHeld: true, driftHeld: true }, terrain, collision, []);
          if (i % 3 === 0) {
            const [rwL, rwR] = jeep.getRearWheelWorldPositions();
            const yaw = jeep.getTransform().yaw;
            trails.stamp(rwL.x, rwL.z, yaw, 0.44, 1.45, terrain, 'wet');
            trails.stamp(rwR.x, rwR.z, yaw, 0.44, 1.45, terrain, 'wet');
          }
          particles.step(dt, terrain);
        }
        trails.stepAndFlush(dt);
        jeep.updateVisuals();
        const jTf = jeep.getTransform();
        return {
          pos: [jTf.position.x, jTf.position.y, jTf.position.z],
          yaw: jTf.yaw,
          drift: jeep.getDriftState(),
          totalDc: app.stats.drawCalls.total,
        };
      },
      getMobileDiagnostics() {
        const dc = app.stats.drawCalls;
        const f = app.stats.frame;
        const perfMem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
        return {
          totalDc: dc.total,
          forwardDc: dc.forward,
          shadowDc: dc.shadow,
          triangles: f.primitives,
          quality,
          dpr: device.maxPixelRatio,
          farClip: cameraComp.farClip,
          shadowsEnabled: Boolean(env.sunLightEntity.light?.castShadows),
          memMB: perfMem ? Math.round(perfMem.usedJSHeapSize / (1024 * 1024)) : null,
        };
      },
      getStats() {
        const dc = app.stats.drawCalls;
        return {
          totalDc: dc.total,
          forwardDc: dc.forward,
          shadowDc: dc.shadow,
          intactBreakableRocks: env.breakableRocks.getIntactCount(),
          brokenChunks: env.breakableRocks.getChunkCount(),
        };
      },
      toggleColliderDebug(force?: boolean) {
        if (typeof force === 'boolean' && colliderDebug.isVisible() !== force) {
          colliderDebug.toggle();
        } else if (force === undefined) {
          colliderDebug.toggle();
        }
        colliderDebug.update(collision, terrain, [
          ...player.getDynamicColliders(),
          ...excavator.getDynamicColliders(),
          ...haulTruck.getDynamicColliders(),
          ...wheelLoader.getDynamicColliders(),
          ...jeep.getDynamicColliders(),
          ...dirtBike.getDynamicColliders(),
        ]);
        return colliderDebug.isVisible();
      },
      getRockAuditReport() {
        // Sweep chunk streaming across quarry, waterfall, bike track, climb route, lake, and river
        const checkpoints: Array<[number, number]> = [
          [0, 0],
          [-860, -880],
          [-74, -84],
          [8, 58],
          [76, 0],
          [600, 620],
        ];
        const missingAll: Array<{ id: string; source: string; x: number; y: number; z: number; height: number }> = [];
        const seenMissing = new Set<string>();
        let totalStaticAndPeakStreamed = 0;
        for (const [cx, cz] of checkpoints) {
          env.update(simTime, 0.05, cx, cz, undefined, 0);
          const rep = collision.auditRocksWithoutColliders();
          totalStaticAndPeakStreamed = Math.max(totalStaticAndPeakStreamed, rep.totalVisualRocks);
          for (const m of rep.missingColliders) {
            if (!seenMissing.has(m.id)) {
              seenMissing.add(m.id);
              missingAll.push(m);
            }
          }
        }
        // Restore active player chunk streaming center
        const tf = vehicleManager.getActive().getTransform();
        env.update(simTime, 0.05, tf.position.x, tf.position.z, undefined, 0);
        return {
          totalVisualRocks: totalStaticAndPeakStreamed,
          missingCount: missingAll.length,
          missingColliders: missingAll,
          surfacePatches: collision.getSurfacePatches().map((p) => p.id),
        };
      },
      getSceneDebug() {
        const chunks: Array<{
          name: string;
          minX: number;
          maxX: number;
          minZ: number;
          maxZ: number;
          visible: boolean;
        }> = [];
        for (const ch of app.root.find((n) => n.name.startsWith('ForestStreamSubChunk_'))) {
          const e = ch as Entity;
          const b = e.render?.customAabb;
          const mi = e.render?.meshInstances?.[0];
          if (b) {
            chunks.push({
              name: e.name,
              minX: Math.round(b.center.x - b.halfExtents.x),
              maxX: Math.round(b.center.x + b.halfExtents.x),
              minZ: Math.round(b.center.z - b.halfExtents.z),
              maxZ: Math.round(b.center.z + b.halfExtents.z),
              visible: Boolean(mi?.visibleThisFrame),
            });
          }
        }
        return {
          chunks,
          hCamGround: terrain.sampleHeight(-785, -805),
          hEdge1: terrain.sampleHeight(-795, -820),
          hEdge2: terrain.sampleHeight(-770, -830),
        };
      },
    };
  }
}
