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
import { InputManager, type TouchControlsDom } from './input/inputManager';
import { DEFAULT_CELL_SIZE, TerrainField, type RaycastHit } from './world/terrain';
import { CursorRing } from './world/cursorRing';
import { CollisionWorld } from './world/collisionWorld';
import { buildDesertEnvironment } from './world/environment';
import { VehicleManager } from './vehicles/vehicleManager';
import { WorkerPlayer } from './vehicles/player';

const FIXED_DT = 1 / 60;
const MAX_FRAME_DT = 0.05;
const DRAW_CALL_BUDGET = 80;
const BRUSH_RADIUS = 2.8;
const WORKER_ACTION_REACH = 8.5;

type TestBrushMode = 'dig' | 'dump';

function buildPhase3Hud(
  touchDefault: boolean,
  onSetBrushMode: (mode: TestBrushMode) => void,
  onResetTerrain: () => void,
) {
  const root = document.getElementById('hud-root');
  if (!root) throw new Error('#hud-root element is missing');

  root.innerHTML = `
    <div class="hud-top">
      <div class="hud-group">
        <div class="hud-badge">
          <span>Phase 3</span>
          <strong id="hud-vehicle-label">On Foot</strong>
        </div>
        <button type="button" class="hud-btn active" id="btn-mode-dig">E: Dig</button>
        <button type="button" class="hud-btn" id="btn-mode-dump">E: Dump</button>
        <button type="button" class="hud-btn ${touchDefault ? 'active' : ''}" id="btn-touch-toggle">Touch UI</button>
        <button type="button" class="hud-btn warn" id="btn-reset">Reset Terrain</button>
      </div>
      <div class="hud-badge hud-telemetry" id="draw-telemetry">
        FPS <strong id="hud-fps">60</strong>
        <span>|</span>
        DC <strong id="hud-dc-total">0</strong>
        <span id="hud-dc-breakdown">(M:0+S:0/${DRAW_CALL_BUDGET})</span>
        <span>|</span>
        Pool <strong id="hud-pool-m3">0.0</strong> m&sup3;
      </div>
    </div>

    <div class="hud-status-toast" id="hud-toast"></div>

    <div class="hud-bottom">
      <div class="hud-bottom-bar">
        <div class="hud-hint" id="hud-hint">
          WASD/Arrows to run &bull; Space jump &bull; E/Tap dig/dump &bull; F board/exit &bull; R unstuck &bull; Right-drag orbit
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
        </div>
      </div>
    </div>
  `;

  const btnDig = document.getElementById('btn-mode-dig') as HTMLButtonElement;
  const btnDump = document.getElementById('btn-mode-dump') as HTMLButtonElement;
  const btnTouch = document.getElementById('btn-touch-toggle') as HTMLButtonElement;
  const btnReset = document.getElementById('btn-reset') as HTMLButtonElement;
  const touchLayer = document.getElementById('touch-layer')!;

  let touchVisible = touchDefault;
  btnDig.addEventListener('click', () => {
    btnDig.classList.add('active');
    btnDump.classList.remove('active');
    onSetBrushMode('dig');
  });
  btnDump.addEventListener('click', () => {
    btnDump.classList.add('active');
    btnDig.classList.remove('active');
    onSetBrushMode('dump');
  });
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
  };

  const fpsEl = document.getElementById('hud-fps')!;
  const dcTotalEl = document.getElementById('hud-dc-total')!;
  const dcBreakEl = document.getElementById('hud-dc-breakdown')!;
  const poolM3El = document.getElementById('hud-pool-m3')!;
  const speedValEl = document.getElementById('hud-speed-val')!;
  const vehicleLabelEl = document.getElementById('hud-vehicle-label')!;
  const hintEl = document.getElementById('hud-hint')!;
  const toastEl = document.getElementById('hud-toast')!;
  let toastTimer = 0;

  return {
    touchDom,
    showToast(msg: string) {
      toastEl.textContent = msg;
      toastEl.classList.add('visible');
      toastTimer = 2.2;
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
      poolM3: number,
      vehicleLabel: string,
      speedKmh: number,
      hint: string,
    ) {
      fpsEl.textContent = String(Math.round(fps));
      dcTotalEl.textContent = String(totalDc);
      dcTotalEl.classList.toggle('budget-warn', totalDc >= DRAW_CALL_BUDGET);
      dcBreakEl.textContent = `(M:${forwardDc}+S:${shadowDc}/${DRAW_CALL_BUDGET})`;
      poolM3El.textContent = poolM3.toFixed(1);
      vehicleLabelEl.textContent = vehicleLabel;
      speedValEl.textContent = String(Math.round(speedKmh));
      hintEl.textContent = hint;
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

  // Terrain cell size locked at 1.5 m (80 x 80 cells, 16 chunks)
  const terrain = new TerrainField({ cellSize: DEFAULT_CELL_SIZE }, device, terrainMat);
  app.root.addChild(terrain.getRootEntity()!);

  const collision = new CollisionWorld(56.5, device, materials);
  app.root.addChild(collision.getRootEntity()!);

  const env = buildDesertEnvironment(device, app.scene, materials, terrain, collision);
  app.root.addChild(env.root);

  const cursorRing = new CursorRing(device);
  app.root.addChild(cursorRing.root);

  const vehicleManager = new VehicleManager();
  const player = new WorkerPlayer(device, materials, terrain);
  app.root.addChild(player.entity);
  vehicleManager.register(player, true);

  const input = new InputManager(canvas);
  const cameraCtrl = new CameraController(cameraEntity);

  let brushMode: TestBrushMode = 'dig';
  let dirtPoolM3 = 12.0;

  const hud = buildPhase3Hud(
    input.isTouchCapable,
    (mode) => {
      brushMode = mode;
    },
    () => {
      terrain.reset();
      collision.resetProps(terrain);
      player.resetUpright(terrain);
      dirtPoolM3 = 12.0;
      hud.showToast('Terrain & props reset');
    },
  );
  input.attachTouchControls(hud.touchDom);

  // Sync initial camera pose immediately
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

      const { statusMessage } = vehicleManager.fixedUpdate(FIXED_DT, stepInput, terrain, collision);
      if (statusMessage) {
        hud.showToast(statusMessage);
      }

      // Raycast cursor onto terrain from mouse or last touch tap
      const activeTf = vehicleManager.getActive().getTransform();
      if (stepInput.hasPointer) {
        const rect = canvas.getBoundingClientRect();
        const sx = (stepInput.tapTriggered ? stepInput.tapX : stepInput.pointerX) - rect.left;
        const sy = (stepInput.tapTriggered ? stepInput.tapY : stepInput.pointerY) - rect.top;
        cameraComp.screenToWorld(sx, sy, cameraComp.nearClip, rayOrigin);
        cameraComp.screenToWorld(sx, sy, 220, rayEnd);
        rayDir.sub2(rayEnd, rayOrigin).normalize();
        terrain.raycast(rayOrigin, rayDir, 220, cursorHit);
      } else {
        // Fallback target 2.6 m ahead of worker when using touch buttons without tapping terrain
        const yawRad = (activeTf.yaw * Math.PI) / 180;
        cursorHit.x = activeTf.position.x + Math.sin(yawRad) * 2.6;
        cursorHit.z = activeTf.position.z + Math.cos(yawRad) * 2.6;
        cursorHit.y = terrain.sampleHeight(cursorHit.x, cursorHit.z);
        terrain.sampleNormal(cursorHit.x, cursorHit.z, normalScratch);
        cursorHit.normal.copy(normalScratch);
        cursorHit.hit = true;
      }

      if (cursorHit.hit) {
        const dist = Math.hypot(cursorHit.x - activeTf.position.x, cursorHit.z - activeTf.position.z);
        const inReach = dist <= WORKER_ACTION_REACH;
        cursorRing.updatePose(
          cursorHit.x,
          cursorHit.y,
          cursorHit.z,
          cursorHit.normal,
          inReach,
          BRUSH_RADIUS,
        );

        // Preserve Phase 2 terrain brush & footprint protection testing via E / tap
        if (inReach && (stepInput.tapTriggered || stepInput.actionHeld)) {
          const footprints = vehicleManager.getProtectedFootprints();
          const rate = stepInput.tapTriggered ? 1.8 : 4.5 * FIXED_DT;
          if (brushMode === 'dig') {
            dirtPoolM3 += terrain.digBrush(cursorHit.x, cursorHit.z, BRUSH_RADIUS, rate, footprints);
          } else {
            const want = Math.min(rate, dirtPoolM3);
            if (want > 0.005) {
              const added = terrain.dumpBrush(cursorHit.x, cursorHit.z, BRUSH_RADIUS, want, footprints);
              dirtPoolM3 = Math.max(0, dirtPoolM3 - added);
            }
          }
        }
      } else {
        cursorRing.setVisible(false);
      }

      env.updateFlags(simTime);
      collision.step(FIXED_DT, terrain);
      accumulator -= FIXED_DT;
    }

    const active = vehicleManager.getActive();
    const activeTf = active.getTransform();
    vehicleManager.updateVisuals(rawDt);
    cameraCtrl.update(rawDt, active.getCameraConfig(), terrain, activeTf.speedKmh);
    hud.tickToast(rawDt);

    fpsAccum += rawDt;
    fpsFrames += 1;
    telemetryTimer += rawDt;
    if (telemetryTimer >= 0.2 && fpsAccum > 0) {
      const fps = fpsFrames / fpsAccum;
      const dc = app.stats.drawCalls;
      const hudState = active.getHudState();
      hud.updateHud(
        fps,
        dc.total,
        dc.forward,
        dc.shadow,
        dirtPoolM3,
        hudState.label,
        hudState.speedKmh,
        hudState.hint,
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
