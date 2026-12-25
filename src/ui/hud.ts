import type { TouchControlsDom } from '../input/inputManager';
import type { AudioBus, AudioVolumeSettings } from '../core/audio';
import type { VehicleId } from '../vehicles/types';
import { BUILD_VERSION } from '../version';
import { FOREST_BRIDGE, LAKE_CENTER, WATERFALL_POS, getRiverPathPoints } from '../world/forestTerrain';

export type QualityPreset = 'high' | 'eco';

export interface HudCallbacks {
  onSelectVehicle: (id: VehicleId) => void;
  onCycleBike: () => void;
  onToggleParkingBrake: () => void;
  onReturnToBase: () => void;
  onToggleQuality: () => void;
  onToggleMute: () => void;
  onVolumeChange: (bus: AudioBus, value: number) => void;
  onConfirmResetTerrain: () => void;
  onConfirmNewGame: () => void;
}

export interface MinimapMarker {
  id: VehicleId;
  x: number;
  z: number;
  yawDeg: number;
}

export interface HudViewState {
  fps: number;
  totalDc: number;
  forwardDc: number;
  shadowDc: number;
  drawCallBudget: number;
  movedM3: number;
  activeId: VehicleId;
  speedKmh: number;
  loadPercent: number | null;
  loadLabel: string | null;
  hint: string;
  showActionBtn: boolean;
  actionBtnLabel: string;
  showBrakeBtn: boolean;
  parkingBrakeOn: boolean;
  showLoaderArmBtns: boolean;
  showBikeTypeBtn: boolean;
  underwater: boolean;
  bikeName: string;
  quality: QualityPreset;
  muted: boolean;
  volumes: AudioVolumeSettings;
  markers: readonly MinimapMarker[];
}

/**
 * Lightweight DOM HUD overlay with vehicle switcher pills, load %, m^3 counter,
 * 3-mission tracker, bold bottom-right speedometer, multi-touch controls, and
 * native `<dialog>` confirmations for destructive terrain/game resets.
 */
export class HudController {
  readonly touchDom: TouchControlsDom;

  private readonly vehButtons: HTMLButtonElement[];
  private readonly btnBike: HTMLButtonElement;
  private readonly btnBrake: HTMLButtonElement;
  private readonly tbtnBike: HTMLButtonElement;
  private readonly tbtnBrake: HTMLButtonElement;
  private readonly tbtnArmUp: HTMLButtonElement;
  private readonly tbtnArmDown: HTMLButtonElement;
  private readonly tbtnAction: HTMLButtonElement;
  private readonly btnQuality: HTMLButtonElement;
  private readonly btnMute: HTMLButtonElement;
  private readonly btnMixer: HTMLButtonElement;
  private readonly mixerPanel: HTMLElement;
  private readonly sliderMaster: HTMLInputElement;
  private readonly sliderEngine: HTMLInputElement;
  private readonly sliderSfx: HTMLInputElement;
  private readonly sliderAmbience: HTMLInputElement;
  private readonly btnTouch: HTMLButtonElement;
  private readonly touchLayer: HTMLElement;

  private readonly fpsEl: HTMLElement;
  private readonly dcTotalEl: HTMLElement;
  private readonly dcBreakEl: HTMLElement;
  private readonly movedM3El: HTMLElement;
  private readonly minimapCtx: CanvasRenderingContext2D | null;
  private readonly loadWrapEl: HTMLElement;
  private readonly loadLabelEl: HTMLElement;
  private readonly loadFillEl: HTMLElement;
  private readonly speedValEl: HTMLElement;
  private readonly hintEl: HTMLElement;
  private readonly toastEl: HTMLElement;
  private readonly underwaterEl: HTMLElement;

  private readonly confirmDialog: HTMLDialogElement;
  private readonly confirmTitle: HTMLElement;
  private readonly confirmBody: HTMLElement;
  private readonly confirmActionBtn: HTMLButtonElement;
  private pendingAction: 'resetTerrain' | 'newGame' | null = null;

  private touchVisible: boolean;
  private toastTimer = 0;

  constructor(root: HTMLElement, touchDefault: boolean, callbacks: HudCallbacks) {
    this.touchVisible = touchDefault;

    root.innerHTML = `
      <div class="hud-top">
        <div class="hud-group">
          <div class="hud-pills" role="group" aria-label="Vehicle switcher">
            <button type="button" class="hud-btn" data-veh="excavator">1 Excavator</button>
            <button type="button" class="hud-btn" data-veh="dumpTruck">2 Truck</button>
            <button type="button" class="hud-btn" data-veh="dirtBike">3 Bike</button>
            <button type="button" class="hud-btn active" data-veh="player">4 Foot</button>
            <button type="button" class="hud-btn" data-veh="wheelLoader">5 Loader</button>
          </div>
          <button type="button" class="hud-btn" id="btn-brake" style="display:none">Brake (B)</button>
          <button type="button" class="hud-btn" id="btn-bike-type" style="display:none">Q: Scrambler</button>
          <div class="hud-badge hud-meter" id="hud-load-wrap" style="display:none">
            <span id="hud-load-label">Load 0%</span>
            <div class="hud-meter-track"><div class="hud-meter-fill" id="hud-load-fill"></div></div>
          </div>
          <div class="hud-badge">Moved <strong id="hud-moved-m3">0.0</strong> m&sup3;</div>
          <button type="button" class="hud-btn" id="btn-return-base">Base</button>
        </div>

        <div class="hud-group hud-right-stack">
          <div class="hud-controls-row">
            <canvas id="hud-minimap" width="76" height="76" style="border-radius:12px;border:2px solid rgba(255,255,255,0.55);background:#2d5a2e;pointer-events:auto" aria-label="Forest mini-map"></canvas>
            <div class="hud-badge" id="hud-version">${BUILD_VERSION}</div>
            <div class="hud-badge hud-telemetry" id="draw-telemetry">
              FPS <strong id="hud-fps">60</strong>
              <span>|</span>
              DC <strong id="hud-dc-total">0</strong>
              <span id="hud-dc-breakdown">(M:0+S:0/80)</span>
            </div>
            <button type="button" class="hud-btn" id="btn-quality">High</button>
            <button type="button" class="hud-btn" id="btn-mute">Sound</button>
            <button type="button" class="hud-btn" id="btn-mixer" title="Volume sliders">Mix</button>
            <button type="button" class="hud-btn ${touchDefault ? 'active' : ''}" id="btn-touch-toggle">Touch</button>
            <button type="button" class="hud-btn warn" id="btn-reset-terrain">Reset Terrain</button>
            <button type="button" class="hud-btn warn" id="btn-new-game">New Game</button>
          </div>
          <div class="hud-mixer" id="hud-mixer" style="display:none" aria-label="Volume sliders">
            <label>Master <input type="range" id="vol-master" min="0" max="100" value="78" /></label>
            <label>Engine <input type="range" id="vol-engine" min="0" max="100" value="72" /></label>
            <label>SFX <input type="range" id="vol-sfx" min="0" max="100" value="85" /></label>
            <label>Ambience <input type="range" id="vol-ambience" min="0" max="100" value="62" /></label>
          </div>
        </div>
      </div>

      <div class="hud-underwater-tint" id="hud-underwater-tint" style="position:fixed;inset:0;pointer-events:none;background:radial-gradient(circle, rgba(28,148,184,0.32), rgba(10,68,96,0.62));opacity:0;transition:opacity 0.22s ease;z-index:1;"></div>
      <div class="hud-status-toast" id="hud-toast"></div>

      <div class="hud-bottom">
        <div class="hud-bottom-bar">
          <div class="hud-hint" id="hud-hint">
            WASD/Arrows move &bull; E dig/dump &bull; F board/exit &bull; R unstuck &bull; Tab switch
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
            <button type="button" class="touch-btn primary" id="tbtn-action" style="display:none">Dig/Dump</button>
            <button type="button" class="touch-btn" id="tbtn-arm-up" style="display:none">Arm &uarr;</button>
            <button type="button" class="touch-btn" id="tbtn-arm-down" style="display:none">Arm &darr;</button>
            <button type="button" class="touch-btn" id="tbtn-brake" style="display:none">Brake (B)</button>
            <button type="button" class="touch-btn" id="tbtn-jump">Jump</button>
            <button type="button" class="touch-btn" id="tbtn-enter">Board (F)</button>
            <button type="button" class="touch-btn" id="tbtn-reset">Reset (R)</button>
            <button type="button" class="touch-btn" id="tbtn-cam">Cam (C)</button>
            <button type="button" class="touch-btn" id="tbtn-switch">Switch</button>
            <button type="button" class="touch-btn" id="tbtn-bike" style="display:none">Bike (Q)</button>
          </div>
        </div>
      </div>

      <dialog id="hud-confirm-dialog" aria-labelledby="confirm-title">
        <h1 id="confirm-title">Confirm Action</h1>
        <p id="confirm-body">Are you sure?</p>
        <form method="dialog" class="dialog-actions">
          <button type="submit" value="cancel" class="hud-btn" autofocus>Cancel</button>
          <button type="submit" value="confirm" class="hud-btn warn" id="confirm-ok-btn">Confirm</button>
        </form>
      </dialog>
    `;

    this.vehButtons = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-veh]'));
    for (const btn of this.vehButtons) {
      btn.addEventListener('click', () => {
        btn.blur();
        callbacks.onSelectVehicle(btn.dataset.veh as VehicleId);
      });
    }
    root.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (target instanceof HTMLButtonElement) {
        target.blur();
      }
    });

    this.btnBike = document.getElementById('btn-bike-type') as HTMLButtonElement;
    this.btnBrake = document.getElementById('btn-brake') as HTMLButtonElement;
    this.tbtnBike = document.getElementById('tbtn-bike') as HTMLButtonElement;
    this.tbtnBrake = document.getElementById('tbtn-brake') as HTMLButtonElement;
    this.tbtnArmUp = document.getElementById('tbtn-arm-up') as HTMLButtonElement;
    this.tbtnArmDown = document.getElementById('tbtn-arm-down') as HTMLButtonElement;
    this.tbtnAction = document.getElementById('tbtn-action') as HTMLButtonElement;
    this.btnQuality = document.getElementById('btn-quality') as HTMLButtonElement;
    this.btnMute = document.getElementById('btn-mute') as HTMLButtonElement;
    this.btnMixer = document.getElementById('btn-mixer') as HTMLButtonElement;
    this.mixerPanel = document.getElementById('hud-mixer')!;
    this.sliderMaster = document.getElementById('vol-master') as HTMLInputElement;
    this.sliderEngine = document.getElementById('vol-engine') as HTMLInputElement;
    this.sliderSfx = document.getElementById('vol-sfx') as HTMLInputElement;
    this.sliderAmbience = document.getElementById('vol-ambience') as HTMLInputElement;
    this.btnTouch = document.getElementById('btn-touch-toggle') as HTMLButtonElement;
    this.touchLayer = document.getElementById('touch-layer')!;

    this.btnBike.addEventListener('click', callbacks.onCycleBike);
    this.btnBrake.addEventListener('click', callbacks.onToggleParkingBrake);
    document.getElementById('btn-return-base')!.addEventListener('click', callbacks.onReturnToBase);
    this.btnQuality.addEventListener('click', callbacks.onToggleQuality);
    this.btnMute.addEventListener('click', callbacks.onToggleMute);
    this.btnMixer.addEventListener('click', () => {
      const open = this.mixerPanel.style.display !== 'none';
      this.mixerPanel.style.display = open ? 'none' : 'flex';
      this.btnMixer.classList.toggle('active', !open);
    });
    const wireSlider = (el: HTMLInputElement, bus: AudioBus) => {
      el.addEventListener('input', () => {
        callbacks.onVolumeChange(bus, Number(el.value) / 100);
      });
    };
    wireSlider(this.sliderMaster, 'master');
    wireSlider(this.sliderEngine, 'engine');
    wireSlider(this.sliderSfx, 'sfx');
    wireSlider(this.sliderAmbience, 'ambience');
    this.btnTouch.addEventListener('click', () => {
      this.touchVisible = !this.touchVisible;
      this.touchLayer.classList.toggle('visible', this.touchVisible);
      this.btnTouch.classList.toggle('active', this.touchVisible);
    });

    this.confirmDialog = document.getElementById('hud-confirm-dialog') as HTMLDialogElement;
    this.confirmTitle = document.getElementById('confirm-title')!;
    this.confirmBody = document.getElementById('confirm-body')!;
    this.confirmActionBtn = document.getElementById('confirm-ok-btn') as HTMLButtonElement;

    document.getElementById('btn-reset-terrain')!.addEventListener('click', () => {
      this.openConfirm(
        'resetTerrain',
        'Reset terrain?',
        'This restores all dug pits and dumped piles to the default desert canyon while keeping your vehicles and score.',
        'Reset Terrain',
      );
    });

    document.getElementById('btn-new-game')!.addEventListener('click', () => {
      this.openConfirm(
        'newGame',
        'Start a new game?',
        'This resets terrain, vehicle positions, loads, missions, and score back to the beginning.',
        'New Game',
      );
    });

    this.confirmDialog.addEventListener('close', () => {
      const choice = this.confirmDialog.returnValue;
      this.confirmDialog.returnValue = '';
      const action = this.pendingAction;
      this.pendingAction = null;
      if (choice === 'confirm') {
        if (action === 'resetTerrain') callbacks.onConfirmResetTerrain();
        else if (action === 'newGame') callbacks.onConfirmNewGame();
      }
    });

    this.touchDom = {
      root: this.touchLayer,
      joystickZone: document.getElementById('touch-joystick')!,
      joystickKnob: document.getElementById('touch-joystick-knob')!,
      btnAction: document.getElementById('tbtn-action') as HTMLButtonElement,
      btnEnterExit: document.getElementById('tbtn-enter') as HTMLButtonElement,
      btnJump: document.getElementById('tbtn-jump') as HTMLButtonElement,
      btnReset: document.getElementById('tbtn-reset') as HTMLButtonElement,
      btnSwitch: document.getElementById('tbtn-switch') as HTMLButtonElement,
      btnResetCamera: document.getElementById('tbtn-cam') as HTMLButtonElement,
      btnBikeVariant: this.tbtnBike,
      btnBrake: this.tbtnBrake,
      btnArmUp: this.tbtnArmUp,
      btnArmDown: this.tbtnArmDown,
    };

    this.fpsEl = document.getElementById('hud-fps')!;
    this.dcTotalEl = document.getElementById('hud-dc-total')!;
    this.dcBreakEl = document.getElementById('hud-dc-breakdown')!;
    this.movedM3El = document.getElementById('hud-moved-m3')!;
    const miniCanvas = document.getElementById('hud-minimap') as HTMLCanvasElement | null;
    this.minimapCtx = miniCanvas ? miniCanvas.getContext('2d') : null;
    this.loadWrapEl = document.getElementById('hud-load-wrap')!;
    this.loadLabelEl = document.getElementById('hud-load-label')!;
    this.loadFillEl = document.getElementById('hud-load-fill')!;
    this.speedValEl = document.getElementById('hud-speed-val')!;
    this.hintEl = document.getElementById('hud-hint')!;
    this.toastEl = document.getElementById('hud-toast')!;
    this.underwaterEl = document.getElementById('hud-underwater-tint')!;
  }

  private openConfirm(
    action: 'resetTerrain' | 'newGame',
    title: string,
    body: string,
    confirmText: string,
  ): void {
    this.pendingAction = action;
    this.confirmTitle.textContent = title;
    this.confirmBody.textContent = body;
    this.confirmActionBtn.textContent = confirmText;
    this.confirmDialog.showModal();
  }

  setMuteSupported(visible: boolean): void {
    this.btnMute.style.display = visible ? 'inline-flex' : 'none';
  }

  showToast(msg: string): void {
    this.toastEl.textContent = msg;
    this.toastEl.classList.add('visible');
    this.toastTimer = 2.4;
  }

  tickToast(dt: number): void {
    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) {
        this.toastEl.classList.remove('visible');
      }
    }
  }

  update(state: HudViewState): void {
    this.fpsEl.textContent = String(Math.round(state.fps));
    this.dcTotalEl.textContent = String(state.totalDc);
    this.dcTotalEl.classList.toggle('budget-warn', state.totalDc >= state.drawCallBudget);
    this.dcBreakEl.textContent = `(M:${state.forwardDc}+S:${state.shadowDc}/${state.drawCallBudget})`;
    this.movedM3El.textContent = state.movedM3.toFixed(1);
    this.speedValEl.textContent = String(Math.round(state.speedKmh));
    this.hintEl.textContent = state.hint;

    this.btnQuality.textContent = state.quality === 'eco' ? 'Low' : 'High';
    this.btnQuality.classList.toggle('active', state.quality === 'eco');
    this.btnMute.textContent = state.muted ? 'Muted' : 'Sound';
    this.btnMute.classList.toggle('active', !state.muted);
    this.sliderMaster.value = String(Math.round(state.volumes.master * 100));
    this.sliderEngine.value = String(Math.round(state.volumes.engine * 100));
    this.sliderSfx.value = String(Math.round(state.volumes.sfx * 100));
    this.sliderAmbience.value = String(Math.round(state.volumes.ambience * 100));

    this.btnBike.style.display = state.showBikeTypeBtn ? 'inline-flex' : 'none';
    this.underwaterEl.style.opacity = state.underwater ? '1' : '0';
    this.tbtnBike.style.display = state.showBikeTypeBtn ? 'inline-flex' : 'none';
    this.btnBike.textContent = `Q: ${state.bikeName}`;
    this.btnBrake.style.display = state.showBrakeBtn ? 'inline-flex' : 'none';
    this.btnBrake.textContent = state.parkingBrakeOn ? 'Brake ON (B)' : 'Brake (B)';
    this.btnBrake.classList.toggle('active', state.parkingBrakeOn);
    this.tbtnBrake.style.display = state.showBrakeBtn ? 'inline-flex' : 'none';
    this.tbtnBrake.classList.toggle('active', state.parkingBrakeOn);
    this.tbtnArmUp.style.display = state.showLoaderArmBtns ? 'inline-flex' : 'none';
    this.tbtnArmDown.style.display = state.showLoaderArmBtns ? 'inline-flex' : 'none';
    this.tbtnAction.style.display = state.showActionBtn ? 'inline-flex' : 'none';
    this.tbtnAction.textContent = state.actionBtnLabel;

    this.renderMinimap(state.activeId, state.markers);

    for (const btn of this.vehButtons) {
      btn.classList.toggle('active', btn.dataset.veh === state.activeId);
    }

    if (state.loadPercent !== null && state.loadLabel) {
      this.loadWrapEl.style.display = 'inline-flex';
      this.loadLabelEl.textContent = state.loadLabel;
      this.loadFillEl.style.width = `${Math.max(0, Math.min(100, state.loadPercent))}%`;
      this.loadFillEl.style.background =
        state.activeId === 'dumpTruck'
          ? '#e8323c'
          : state.activeId === 'wheelLoader'
            ? '#f2a91a'
            : '#19c8c8';
    } else {
      this.loadWrapEl.style.display = 'none';
    }
  }

  private renderMinimap(activeId: VehicleId, markers: readonly MinimapMarker[]): void {
    const ctx = this.minimapCtx;
    if (!ctx) return;
    const size = 76;
    const half = size * 0.5;
    const active = markers.find((m) => m.id === activeId) ?? markers[0];
    const cx = active ? active.x : 0;
    const cz = active ? active.z : 0;
    // Map world scale: overview covers ~1.6 km around center/active
    const scale = size / 1450;

    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = '#2d5c2f';
    ctx.fillRect(0, 0, size, size);

    // Terminal Lake & Waterfall plunge pool
    const lakePx = half + (LAKE_CENTER.x - cx) * scale;
    const lakePz = half + (LAKE_CENTER.z - cz) * scale;
    ctx.fillStyle = '#1f8ea8';
    ctx.beginPath();
    ctx.arc(lakePx, lakePz, Math.max(4, LAKE_CENTER.radius * scale), 0, Math.PI * 2);
    ctx.fill();

    // River spline from Waterfall down to Lake
    const pts = getRiverPathPoints();
    ctx.strokeStyle = '#4fc7e8';
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    for (let i = 0; i < pts.length; i += 2) {
      const px = half + (pts[i].x - cx) * scale;
      const pz = half + (pts[i].z - cz) * scale;
      if (i === 0) ctx.moveTo(px, pz);
      else ctx.lineTo(px, pz);
    }
    ctx.stroke();

    // Waterfall cliff glow beacon
    const wfPx = half + (WATERFALL_POS.x - cx) * scale;
    const wfPz = half + (WATERFALL_POS.z - cz) * scale;
    ctx.fillStyle = '#dcf8ff';
    ctx.beginPath();
    ctx.arc(wfPx, wfPz, 4.2, 0, Math.PI * 2);
    ctx.fill();

    // Base clearing & timber bridge markers
    const bx = half + (0 - cx) * scale;
    const bz = half + (0 - cz) * scale;
    ctx.fillStyle = 'rgba(223, 150, 74, 0.85)';
    ctx.beginPath();
    ctx.arc(bx, bz, 4.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#d8a24a';
    ctx.fillRect(half + (FOREST_BRIDGE.x - cx) * scale - 3, half + (FOREST_BRIDGE.z - cz) * scale - 2, 6, 4);

    // Vehicle markers
    for (const m of markers) {
      const px = Math.max(4, Math.min(size - 4, half + (m.x - cx) * scale));
      const pz = Math.max(4, Math.min(size - 4, half + (m.z - cz) * scale));
      ctx.fillStyle =
        m.id === 'excavator'
          ? '#19c8c8'
          : m.id === 'dumpTruck'
            ? '#e8323c'
            : m.id === 'wheelLoader'
              ? '#f2a91a'
              : m.id === 'dirtBike'
                ? '#b788ff'
                : '#ffffff';
      ctx.beginPath();
      ctx.arc(px, pz, m.id === activeId ? 3.8 : 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}
