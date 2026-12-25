import './ui/styles.css';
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
import { CameraController } from './core/cameraController';
import { ParticlePool } from './core/particlePool';
import { InputManager, type TouchControlsDom } from './input/inputManager';
import { DEFAULT_CELL_SIZE, TerrainField, type RaycastHit } from './world/terrain';
import { CursorRing } from './world/cursorRing';
import { CollisionWorld } from './world/collisionWorld';
import { buildDesertEnvironment } from './world/environment';
import {
  MISSION_1_TARGET_M3,
  MISSION_2_TARGET_M3,
  MISSION_3_PAR_SEC,
  MissionManager,
  type MissionProgressSnapshot,
} from './world/missions';
import { VehicleManager } from './vehicles/vehicleManager';
import { WorkerPlayer } from './vehicles/player';
import { Excavator } from './vehicles/excavator';
import { DumpTruck } from './vehicles/dumpTruck';
import { DirtBike } from './vehicles/dirtBike';
import { WheelBatcher } from './vehicles/wheelBatcher';
import type { VehicleId } from './vehicles/types';

const FIXED_DT = 1 / 60;
const MAX_FRAME_DT = 0.05;
const DRAW_CALL_BUDGET = 80;
const EXCAVATOR_BRUSH_RADIUS = 2.2;
const WORKER_BRUSH_RADIUS = 2.8;
const WORKER_ACTION_REACH = 8.5;

function buildPhase5bHud(
  touchDefault: boolean,
  onSelectVehicle: (id: VehicleId) => void,
  onCycleBike: () => void,
  onResetTerrain: () => void,
) {
  const root = document.getElementById('hud-root');
  if (!root) throw new Error('#hud-root element is missing');

  root.innerHTML = `
    <div class="hud-top">
      <div class="hud-group">
        <button type="button" class="hud-btn" data-veh="excavator">1 Excavator</button>
        <button type="button" class="hud-btn" data-veh="dumpTruck">2 Truck</button>
        <button type="button" class="hud-btn" data-veh="dirtBike">3 Bike</button>
        <button type="button" class="hud-btn active" data-veh="player">4 On Foot</button>
        <button type="button" class="hud-btn" id="btn-bike-type" style="display:none">Q: Scrambler</button>
        <div class="hud-badge hud-meter" id="hud-load-wrap" style="display:none">
          <span id="hud-load-label">Load 0%</span>
          <div class="hud-meter-track"><div class="hud-meter-fill" id="hud-load-fill"></div></div>
        </div>
        <div class="hud-badge">Moved <strong id="hud-moved-m3">0.0</strong> m&sup3;</div>
        <div class="hud-badge">Score <strong id="hud-score">0</strong></div>
      </div>
      <div class="hud-group">
        <div class="hud-missions-mini" id="hud-missions"></div>
        <div class="hud-badge hud-telemetry" id="draw-telemetry">
          FPS <strong id="hud-fps">60</strong>
          <span>|</span>
          DC <strong id="hud-dc-total">0</strong>
          <span id="hud-dc-breakdown">(M:0+S:0/${DRAW_CALL_BUDGET})</span>
        </div>
        <button type="button" class="hud-btn ${touchDefault ? 'active' : ''}" id="btn-touch-toggle">Touch UI</button>
        <button type="button" class="hud-btn warn" id="btn-reset">Reset</button>
      </div>
    </div>

    <div class="hud-status-toast" id="hud-toast"></div>

    <div class="hud-bottom">
      <div class="hud-bottom-bar">
        <div class="hud-hint" id="hud-hint">
          WASD/Joystick move &bull; F board/exit &bull; 1-4/Tab switch &bull; Q at stand bike type &bull; R unstuck
        </div>
        <div class="hud-speed">
          <span class="hud-speed-value" id="hud-speed-val">0</span>
          <span class="hud-speed-unit">KM/H</span>
        </div>
      </div>

      <div class="touch-layer ${touchDefault ? 'visible' : ''}" id="touch-layer">
        <div class="touch-joystick" id="touch-joystick" aria-label="Movement joystick">
          <div class="touch-joystick-knob" id="touch-joystick-knob"></div>
        </div>
        <div class="touch-actions">
          <button type="button" class="touch-btn primary" id="tbtn-action">Dig/Dump</button>
          <button type="button" class="touch-btn" id="tbtn-jump">Jump</button>
          <button type="button" class="touch-btn" id="tbtn-enter">Board (F)</button>
          <button type="button" class="touch-btn" id="tbtn-reset">Reset (R)</button>
          <button type="button" class="touch-btn" id="tbtn-switch">Switch</button>
          <button type="button" class="touch-btn" id="tbtn-bike" style="display:none">Bike (Q)</button>
        </div>
      </div>
    </div>
  `;

  const vehButtons = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-veh]'));
  for (const btn of vehButtons) {
    btn.addEventListener('click', () => {
      onSelectVehicle(btn.dataset.veh as VehicleId);
    });
  }

  const btnBike = document.getElementById('btn-bike-type') as HTMLButtonElement;
  const tbtnBike = document.getElementById('tbtn-bike') as HTMLButtonElement;
  const btnTouch = document.getElementById('btn-touch-toggle') as HTMLButtonElement;
  const btnReset = document.getElementById('btn-reset') as HTMLButtonElement;
  const touchLayer = document.getElementById('touch-layer')!;

  btnBike.addEventListener('click', onCycleBike);

  let touchVisible = touchDefault;
  btnTouch.addEventListener('click', () => {
    touchVisible = !touchVisible;
    touchLayer.classList.toggle('visible', touchVisible);
    btnTouch.classList.toggle('active', touchVisible);
  });
  btnReset.addEventListener('click', onResetTerrain);

  const touchDom: TouchControlsDom = {
    root: touchLayer,
    joystickZone: document.getElementById('touch-joystick')!,
    joystickKnob: document.getElementById('touch-joystick-knob')!,
    btnAction: document.getElementById('tbtn-action') as HTMLButtonElement,
    btnEnterExit: document.getElementById('tbtn-enter') as HTMLButtonElement,
    btnJump: document.getElementById('tbtn-jump') as HTMLButtonElement,
    btnReset: document.getElementById('tbtn-reset') as HTMLButtonElement,
    btnSwitch: document.getElementById('tbtn-switch') as HTMLButtonElement,
    btnBikeVariant: tbtnBike,
  };

  const fpsEl = document.getElementById('hud-fps')!;
  const dcTotalEl = document.getElementById('hud-dc-total')!;
  const dcBreakEl = document.getElementById('hud-dc-breakdown')!;
  const movedM3El = document.getElementById('hud-moved-m3')!;
  const scoreEl = document.getElementById('hud-score')!;
  const missionsEl = document.getElementById('hud-missions')!;
  const loadWrapEl = document.getElementById('hud-load-wrap')!;
  const loadLabelEl = document.getElementById('hud-load-label')!;
  const loadFillEl = document.getElementById('hud-load-fill')!;
  const speedValEl = document.getElementById('hud-speed-val')!;
  const hintEl = document.getElementById('hud-hint')!;
  const toastEl = document.getElementById('hud-toast')!;
  let toastTimer = 0;

  return {
    touchDom,
    showToast(msg: string) {
      toastEl.textContent = msg;
      toastEl.classList.add('visible');
      toastTimer = 2.4;
    },
    tickToast(dt: number) {
      if (toastTimer > 0) {
        toastTimer -= dt;
        if (toastTimer <= 0) {
          toastEl.classList.remove('visible');
        }
      }
    },
    updateHud(
      fps: number,
      totalDc: number,
      forwardDc: number,
      shadowDc: number,
      movedM3: number,
      missions: MissionProgressSnapshot,
      activeId: VehicleId,
      speedKmh: number,
      loadPercent: number | null,
      loadLabel: string | null,
      hint: string,
      showBikeTypeBtn: boolean,
      bikeName: string,
    ) {
      fpsEl.textContent = String(Math.round(fps));
      dcTotalEl.textContent = String(totalDc);
      dcTotalEl.classList.toggle('budget-warn', totalDc >= DRAW_CALL_BUDGET);
      dcBreakEl.textContent = `(M:${forwardDc}+S:${shadowDc}/${DRAW_CALL_BUDGET})`;
      movedM3El.textContent = movedM3.toFixed(1);
      scoreEl.textContent = String(missions.score);
      speedValEl.textContent = String(Math.round(speedKmh));
      hintEl.textContent = hint;

      btnBike.style.display = showBikeTypeBtn ? 'inline-flex' : 'none';
      tbtnBike.style.display = showBikeTypeBtn ? 'inline-flex' : 'none';
      btnBike.textContent = `Q: ${bikeName}`;

      const m1Text = `1. Load Truck: ${Math.min(MISSION_1_TARGET_M3, missions.truckLoadedM3).toFixed(1)}/${MISSION_1_TARGET_M3.toFixed(0)} m³`;
      const m2Text = `2. Deliver: ${Math.min(MISSION_2_TARGET_M3, missions.deliveredM3).toFixed(1)}/${MISSION_2_TARGET_M3.toFixed(0)} m³`;
      const m3Text = missions.trialActive
        ? `3. Flag Trial: ${missions.trialCheckpointsHit}/${missions.trialTotalCheckpoints} (${missions.trialElapsedSec.toFixed(1)}s / ${MISSION_3_PAR_SEC}s)`
        : `3. Flag Trial (<${MISSION_3_PAR_SEC}s)${missions.trialBestSec !== null ? ` Best ${missions.trialBestSec.toFixed(1)}s` : ''}`;

      missionsEl.innerHTML = `
        <span class="${missions.mission1Done ? 'hud-mission-done' : ''}">${missions.mission1Done ? '✓' : '○'} ${m1Text}</span>
        <span class="${missions.mission2Done ? 'hud-mission-done' : ''}">${missions.mission2Done ? '✓' : '○'} ${m2Text}</span>
        <span class="${missions.mission3Done ? 'hud-mission-done' : ''}">${missions.mission3Done ? '✓' : '○'} ${m3Text}</span>
      `;

      for (const btn of vehButtons) {
        btn.classList.toggle('active', btn.dataset.veh === activeId);
      }

      if (loadPercent !== null && loadLabel) {
        loadWrapEl.style.display = 'inline-flex';
        loadLabelEl.textContent = loadLabel;
        loadFillEl.style.width = `${Math.max(0, Math.min(100, loadPercent))}%`;
      } else {
        loadWrapEl.style.display = 'none';
      }
    },
  };
}

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
  if (!canvas) throw new Error('#game-canvas element is missing');

  const device = await createGraphicsDevice(canvas, {
    deviceTypes: [DEVICETYPE_WEBGL2],
    antialias: true,
    powerPreference: 'high-performance',
  });
  device.maxPixelRatio = Math.min(window.devicePixelRatio || 1, 2);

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
    farClip: 340,
    gammaCorrection: GAMMA_SRGB,
    toneMapping: TONEMAP_NEUTRAL,
  });
  app.root.addChild(cameraEntity);
  const cameraComp = cameraEntity.camera!;

  const materials = new ToonMaterialFactory();
  const terrainMat = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
  });

  const terrain = new TerrainField({ cellSize: DEFAULT_CELL_SIZE }, device, terrainMat);
  app.root.addChild(terrain.getRootEntity()!);

  const collision = new CollisionWorld(56.5, device, materials);
  app.root.addChild(collision.getRootEntity()!);

  const env = buildDesertEnvironment(device, app.scene, materials, terrain, collision);
  app.root.addChild(env.root);

  const particles = new ParticlePool(device, materials);
  app.root.addChild(particles.root);

  const wheelBatcher = new WheelBatcher(device, materials);
  app.root.addChild(wheelBatcher.entity);

  const cursorRing = new CursorRing(device);
  app.root.addChild(cursorRing.root);

  const missions = new MissionManager(env.zones.trialCheckpoints.length);
  const vehicleManager = new VehicleManager();
  const player = new WorkerPlayer(device, materials, terrain);
  const excavator = new Excavator(device, materials, terrain, particles);
  const dumpTruck = new DumpTruck(device, materials, terrain, particles, wheelBatcher);
  const dirtBike = new DirtBike(
    device,
    materials,
    terrain,
    particles,
    wheelBatcher,
    env.zones.bikeStandPos,
  );
  app.root.addChild(player.entity);
  app.root.addChild(excavator.entity);
  app.root.addChild(dumpTruck.entity);
  app.root.addChild(dirtBike.entity);

  let dirtMovedM3 = 0;
  const bedCenterScratch = new Vec3();

  excavator.setTransferHost({
    isTruckBedInRange: (x, z) => {
      dumpTruck.getBedWorldCenter(bedCenterScratch);
      const exPos = excavator.getTransform().position;
      const tipToBed = Math.hypot(x - bedCenterScratch.x, z - bedCenterScratch.z);
      const cabToBed = Math.hypot(exPos.x - bedCenterScratch.x, exPos.z - bedCenterScratch.z);
      return tipToBed <= 4.8 && cabToBed <= 10.5;
    },
    tryLoadNearbyTruck: (bx, by, bz, amountM3) => {
      const added = dumpTruck.addLoadM3(amountM3);
      if (added > 0) {
        dumpTruck.getBedWorldCenter(bedCenterScratch);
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
        if (missions.recordTruckLoaded(added)) {
          hud.showToast('Mission 1 Complete: Truck Loaded!');
        }
      }
      return added;
    },
    onDirtMoved: (delta) => {
      dirtMovedM3 += delta;
    },
  });

  dumpTruck.setDeliveryHost({
    isInsideDropOffZone: (x, z) => {
      const dc = env.zones.dropOffCenter;
      const hs = env.zones.dropOffHalfSize;
      return Math.abs(x - dc.x) <= hs && Math.abs(z - dc.z) <= hs;
    },
    onTruckDumped: (dumpedM3, insideDropOff) => {
      dirtMovedM3 += dumpedM3;
      if (insideDropOff) {
        const res = missions.recordDelivery(dumpedM3);
        if (res.completedMission2) {
          hud.showToast('Mission 2 Complete: Drop-Off Delivered!');
        }
      }
    },
  });

  vehicleManager.register(excavator, false);
  vehicleManager.register(dumpTruck, false);
  vehicleManager.register(dirtBike, false);
  vehicleManager.register(player, true);

  const input = new InputManager(canvas);
  const cameraCtrl = new CameraController(cameraEntity);

  const hud = buildPhase5bHud(
    input.isTouchCapable,
    (id) => {
      vehicleManager.switchTo(id);
    },
    () => {
      if (dirtBike.isNearBikeStand() || vehicleManager.getActiveId() === 'dirtBike') {
        const cfg = dirtBike.cycleVariant();
        hud.showToast(`Bike: ${cfg.name} (${cfg.description})`);
      }
    },
    () => {
      terrain.reset();
      collision.resetProps(terrain);
      player.resetUpright(terrain);
      excavator.resetUpright(terrain);
      excavator.setBucketM3(0);
      dumpTruck.resetUpright(terrain);
      dumpTruck.setLoadM3(0);
      dirtBike.resetUpright(terrain);
      missions.resetAll();
      env.setActiveCheckpoint(0);
      dirtMovedM3 = 0;
      hud.showToast('Terrain & missions reset');
    },
  );
  input.attachTouchControls(hud.touchDom);
  cameraCtrl.update(0.016, player.getCameraConfig(), terrain, 0);

  window.addEventListener('resize', () => {
    device.maxPixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    app.resizeCanvas();
  });

  const rayOrigin = new Vec3();
  const rayEnd = new Vec3();
  const rayDir = new Vec3();
  const cursorHit: RaycastHit = { hit: false, x: 0, y: 0, z: 0, normal: new Vec3(0, 1, 0) };
  const normalScratch = new Vec3(0, 1, 0);

  let accumulator = 0;
  let simTime = 0;
  let fpsAccum = 0;
  let fpsFrames = 0;
  let telemetryTimer = 0;

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) accumulator = 0;
  });

  app.on('update', (rawDt: number) => {
    if (document.hidden) return;
    const clampedDt = Math.min(Math.max(rawDt, 0), MAX_FRAME_DT);
    accumulator += clampedDt;

    while (accumulator >= FIXED_DT) {
      simTime += FIXED_DT;

      const stepInput = input.consumeStepInput(cameraCtrl.getYawRad());
      cameraCtrl.applyUserLook(stepInput.orbitDeltaX, stepInput.orbitDeltaY, stepInput.zoomDelta);

      const prevVariant = dirtBike.getVariantId();
      const { statusMessage } = vehicleManager.fixedUpdate(FIXED_DT, stepInput, terrain, collision);
      if (statusMessage) {
        hud.showToast(statusMessage);
      }
      if (dirtBike.getVariantId() !== prevVariant) {
        const cfg = dirtBike.getConfig();
        hud.showToast(`Bike: ${cfg.name} — ${cfg.description}`);
      }

      const active = vehicleManager.getActive();
      const activeTf = active.getTransform();

      if (stepInput.hasPointer) {
        const rect = canvas.getBoundingClientRect();
        const sx = (stepInput.tapTriggered ? stepInput.tapX : stepInput.pointerX) - rect.left;
        const sy = (stepInput.tapTriggered ? stepInput.tapY : stepInput.pointerY) - rect.top;
        cameraComp.screenToWorld(sx, sy, cameraComp.nearClip, rayOrigin);
        cameraComp.screenToWorld(sx, sy, 220, rayEnd);
        rayDir.sub2(rayEnd, rayOrigin).normalize();
        terrain.raycast(rayOrigin, rayDir, 220, cursorHit);
      } else {
        const yawRad = (activeTf.yaw * Math.PI) / 180;
        const reachFallback = active.id === 'excavator' ? 5.2 : 2.6;
        cursorHit.x = activeTf.position.x + Math.sin(yawRad) * reachFallback;
        cursorHit.z = activeTf.position.z + Math.cos(yawRad) * reachFallback;
        cursorHit.y = terrain.sampleHeight(cursorHit.x, cursorHit.z);
        terrain.sampleNormal(cursorHit.x, cursorHit.z, normalScratch);
        cursorHit.normal.copy(normalScratch);
        cursorHit.hit = true;
      }

      if (active.id === 'excavator') {
        excavator.setTargetPoint(cursorHit.x, cursorHit.y, cursorHit.z, cursorHit.hit);
        const msg = excavator.handleAction(
          FIXED_DT,
          stepInput,
          terrain,
          vehicleManager.getProtectedFootprints(),
        );
        if (msg) hud.showToast(msg);

        if (cursorHit.hit) {
          cursorRing.updatePose(
            cursorHit.x,
            cursorHit.y,
            cursorHit.z,
            cursorHit.normal,
            excavator.isTargetInReach(),
            EXCAVATOR_BRUSH_RADIUS,
          );
        } else {
          cursorRing.setVisible(false);
        }
      } else if (active.id === 'player') {
        if (cursorHit.hit) {
          const dist = Math.hypot(cursorHit.x - activeTf.position.x, cursorHit.z - activeTf.position.z);
          const inReach = dist <= WORKER_ACTION_REACH;
          cursorRing.updatePose(
            cursorHit.x,
            cursorHit.y,
            cursorHit.z,
            cursorHit.normal,
            inReach,
            WORKER_BRUSH_RADIUS,
          );
          if (inReach && (stepInput.tapTriggered || stepInput.actionHeld)) {
            const dug = terrain.digBrush(
              cursorHit.x,
              cursorHit.z,
              WORKER_BRUSH_RADIUS,
              stepInput.tapTriggered ? 1.0 : 2.5 * FIXED_DT,
              vehicleManager.getProtectedFootprints(),
            );
            dirtMovedM3 += dug;
          }
        } else {
          cursorRing.setVisible(false);
        }
      } else {
        cursorRing.setVisible(false);
      }

      // Dirt Bike Time Trial Flag Checkpoints (Mission 3)
      if (active.id === 'dirtBike') {
        const snap = missions.getSnapshot();
        const targetCpIdx = snap.trialActive ? snap.trialCheckpointsHit : 0;
        const cp = env.zones.trialCheckpoints[targetCpIdx];
        if (cp && Math.hypot(activeTf.position.x - cp.x, activeTf.position.z - cp.z) <= 3.8) {
          const res = missions.advanceTrialCheckpoint(targetCpIdx);
          if (res.started) {
            hud.showToast(`Time Trial Started! Hit all ${snap.trialTotalCheckpoints} flags!`);
          } else if (res.finished) {
            hud.showToast(
              res.beatPar
                ? `Mission 3 Complete! ${res.finishTimeSec.toFixed(1)}s`
                : `Trial Finished in ${res.finishTimeSec.toFixed(1)}s (Par < ${MISSION_3_PAR_SEC}s)`,
            );
          }
        }
      }

      const nextSnap = missions.getSnapshot();
      env.setActiveCheckpoint(nextSnap.trialActive ? nextSnap.trialCheckpointsHit : 0);

      missions.step(FIXED_DT);
      env.updateFlags(simTime);
      collision.step(FIXED_DT, terrain);
      particles.step(FIXED_DT, terrain);
      accumulator -= FIXED_DT;
    }

    const active = vehicleManager.getActive();
    const activeTf = active.getTransform();
    vehicleManager.updateVisuals(rawDt);
    wheelBatcher.flush();
    cameraCtrl.update(rawDt, active.getCameraConfig(), terrain, activeTf.speedKmh);
    hud.tickToast(rawDt);

    fpsAccum += rawDt;
    fpsFrames += 1;
    telemetryTimer += rawDt;
    if (telemetryTimer >= 0.2 && fpsAccum > 0) {
      const fps = fpsFrames / fpsAccum;
      const dc = app.stats.drawCalls;
      const hudState = active.getHudState();
      const showBikeBtn = active.id === 'dirtBike' && dirtBike.isNearBikeStand();
      hud.updateHud(
        fps,
        dc.total,
        dc.forward,
        dc.shadow,
        dirtMovedM3,
        missions.getSnapshot(),
        hudState.id,
        hudState.speedKmh,
        hudState.loadPercent,
        hudState.loadLabel,
        hudState.hint,
        showBikeBtn,
        dirtBike.getConfig().name,
      );
      fpsAccum = 0;
      fpsFrames = 0;
      telemetryTimer = 0;
    }
  });

  app.start();
}

bootstrap().catch((err) => {
  console.error('Failed to start Desert Excavation Sandbox:', err);
});
