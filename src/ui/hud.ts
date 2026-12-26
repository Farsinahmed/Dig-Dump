import type { TouchControlsDom } from '../input/inputManager';
import type { AudioBus, AudioVolumeSettings } from '../core/audio';
import type { PhotoFilterId, PhotoSettings } from '../core/photoMode';
import type { RainGrade } from '../world/weatherSystem';
import type { VehicleId } from '../vehicles/types';
import { BUILD_VERSION } from '../version';
import { renderWorldMapCanvas, type MapVehicleMarker } from './mapRenderer';

export type QualityPreset = 'high' | 'eco';

export interface HudCallbacks {
  onSelectVehicle: (id: VehicleId) => void;
  onCycleBike: () => void;
  onToggleParkingBrake: () => void;
  onToggleLights: () => void;
  onToggleAutoNightLights: () => void;
  onReturnToBase: () => void;
  onToggleQuality: () => void;
  onToggleMute: () => void;
  onVolumeChange: (bus: AudioBus, value: number) => void;
  onConfirmResetTerrain: () => void;
  onConfirmNewGame: () => void;
  onTogglePhotoMode: () => void;
  onPhotoSettingsChange: (partial: Partial<PhotoSettings>) => void;
  onPhotoCapturePng: () => void;
}

export type MinimapMarker = MapVehicleMarker;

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
  showDropBtn?: boolean;
  dropBtnLabel?: string;
  showBrakeBtn: boolean;
  showHornBtn?: boolean;
  showLightsBtn?: boolean;
  lightsOn?: boolean;
  autoNightLights?: boolean;
  parkingBrakeOn: boolean;
  showLoaderArmBtns: boolean;
  showBikeTypeBtn: boolean;
  underwater: boolean;
  bikeName: string;
  quality: QualityPreset;
  muted: boolean;
  volumes: AudioVolumeSettings;
  clockText: string;
  phaseIcon: string;
  weatherText?: string;
  rainLensOpacity?: number;
  camLookYawDeg: number;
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
  private readonly btnLights: HTMLButtonElement;
  private readonly btnAutoLights: HTMLButtonElement;
  private readonly tbtnBike: HTMLButtonElement;
  private readonly tbtnBrake: HTMLButtonElement;
  private readonly tbtnHorn: HTMLButtonElement;
  private readonly tbtnLights: HTMLButtonElement;
  private readonly tbtnArmUp: HTMLButtonElement;
  private readonly tbtnArmDown: HTMLButtonElement;
  private readonly tbtnAction: HTMLButtonElement;
  private readonly tbtnDrop: HTMLButtonElement;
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
  private readonly clockEl: HTMLElement;
  private readonly minimapCtx: CanvasRenderingContext2D | null;
  private readonly loadWrapEl: HTMLElement;
  private readonly loadLabelEl: HTMLElement;
  private readonly loadFillEl: HTMLElement;
  private readonly speedValEl: HTMLElement;
  private readonly hintEl: HTMLElement;
  private readonly toastEl: HTMLElement;
  private readonly underwaterEl: HTMLElement;
  private readonly rainLensEl: HTMLElement;
  private readonly hudTopEl: HTMLElement;
  private readonly hudBottomEl: HTMLElement;
  private readonly photoDofEl: HTMLElement;
  private readonly photoPanelEl: HTMLElement;
  private readonly photoTimeEl: HTMLInputElement;
  private readonly photoRainEl: HTMLSelectElement;
  private readonly photoFogEl: HTMLInputElement;
  private readonly photoFovEl: HTMLInputElement;
  private readonly photoDofElInput: HTMLInputElement;
  private readonly photoDofRowEl: HTMLElement;
  private readonly photoFilterEl: HTMLSelectElement;
  private readonly fullMapOverlay: HTMLElement;
  private readonly fullMapCanvas: HTMLCanvasElement;
  private readonly fullMapCtx: CanvasRenderingContext2D | null;
  private readonly fullMapZoomLabel: HTMLElement;
  private fullMapOpen = false;
  private fullMapSpanMeters = 2450;
  private fullMapCenterX = 0;
  private fullMapCenterZ = 0;
  private fullMapFollowMe = false;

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
            <button type="button" class="hud-btn" data-veh="haulTruck">2 Haul Truck</button>
            <button type="button" class="hud-btn" data-veh="dirtBike">3 Bike</button>
            <button type="button" class="hud-btn active" data-veh="player">4 Foot</button>
            <button type="button" class="hud-btn" data-veh="wheelLoader">5 Loader</button>
            <button type="button" class="hud-btn" data-veh="jeep">6 Jeep</button>
          </div>
          <button type="button" class="hud-btn" id="btn-brake" style="display:none">Brake (B)</button>
          <button type="button" class="hud-btn" id="btn-lights" style="display:none">Lights (L)</button>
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
            <canvas id="hud-minimap" width="96" height="96" title="Click or press X for Full Map" style="border-radius:14px;border:2px solid rgba(255,255,255,0.65);background:#29552b;pointer-events:auto;cursor:pointer" aria-label="Rotating forest mini-map"></canvas>
            <div class="hud-badge" id="hud-clock">09:20 Day</div>
            <div class="hud-badge" id="hud-version">${BUILD_VERSION}</div>
            <div class="hud-badge hud-telemetry" id="draw-telemetry">
              FPS <strong id="hud-fps">60</strong>
              <span>|</span>
              DC <strong id="hud-dc-total">0</strong>
              <span id="hud-dc-breakdown">(M:0+S:0/80)</span>
            </div>
            <button type="button" class="hud-btn" id="btn-quality">High</button>
            <button type="button" class="hud-btn active" id="btn-auto-lights" title="Auto headlights at night">Auto Lights</button>
            <button type="button" class="hud-btn" id="btn-mute">Sound</button>
            <button type="button" class="hud-btn" id="btn-mixer" title="Volume sliders">Mix</button>
            <button type="button" class="hud-btn" id="btn-photo" title="Photo Mode (P)">Photo (P)</button>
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
      <div id="hud-rain-lens" style="position:fixed;inset:0;pointer-events:none;background:radial-gradient(circle at 18% 22%, rgba(220,244,255,0.22) 0 4px, transparent 5px),radial-gradient(circle at 78% 18%, rgba(220,244,255,0.2) 0 3px, transparent 4px),radial-gradient(circle at 86% 74%, rgba(220,244,255,0.22) 0 4px, transparent 5px),radial-gradient(circle at 12% 78%, rgba(220,244,255,0.18) 0 3px, transparent 4px);opacity:0;transition:opacity 0.35s ease;z-index:2;"></div>
      <div id="hud-photo-dof"></div>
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
            <button type="button" class="touch-btn primary" id="tbtn-action" style="display:none">Dig</button>
            <button type="button" class="touch-btn" id="tbtn-drop" style="display:none">Drop</button>
            <button type="button" class="touch-btn" id="tbtn-arm-up" style="display:none">Arm &uarr;</button>
            <button type="button" class="touch-btn" id="tbtn-arm-down" style="display:none">Arm &darr;</button>
            <button type="button" class="touch-btn" id="tbtn-brake" style="display:none">Brake (B)</button>
            <button type="button" class="touch-btn" id="tbtn-lights" style="display:none">Lights (L)</button>
            <button type="button" class="touch-btn" id="tbtn-horn" style="display:none">Horn (H)</button>
            <button type="button" class="touch-btn" id="tbtn-jump">Jump</button>
            <button type="button" class="touch-btn" id="tbtn-enter">Board (F)</button>
            <button type="button" class="touch-btn" id="tbtn-reset">Reset (R)</button>
            <button type="button" class="touch-btn" id="tbtn-cam">Cam (C)</button>
            <button type="button" class="touch-btn" id="tbtn-map">Map (X)</button>
            <button type="button" class="touch-btn" id="tbtn-photo">Photo (P)</button>
            <button type="button" class="touch-btn" id="tbtn-switch">Switch</button>
            <button type="button" class="touch-btn" id="tbtn-bike" style="display:none">Bike (Q)</button>
          </div>
        </div>
      </div>

      <div class="full-map-overlay" id="full-map-overlay" role="dialog" aria-label="Full world map">
        <div class="full-map-card">
          <div class="full-map-header">
            <strong>Forest & Quarry World Map (2.4 &times; 2.4 km)</strong>
            <div class="full-map-tools">
              <button type="button" class="hud-btn" id="fmap-zoom-in">+</button>
              <span class="hud-badge" id="fmap-zoom-label">1.0x</span>
              <button type="button" class="hud-btn" id="fmap-zoom-out">-</button>
              <button type="button" class="hud-btn" id="fmap-me">Me</button>
              <button type="button" class="hud-btn" id="fmap-all">All</button>
              <button type="button" class="hud-btn warn" id="fmap-close">Close (X)</button>
            </div>
          </div>
          <canvas id="full-map-canvas" width="520" height="460"></canvas>
          <div class="full-map-legend">
            <span><i style="background:#2ab6dc"></i>River &amp; Rapids</span>
            <span><i style="background:#dcfaff"></i>Waterfall</span>
            <span><i style="background:#1b89aa"></i>Lake</span>
            <span><i style="background:#d8a24a"></i>Bridge</span>
            <span><i style="background:#df964a"></i>Quarry Base</span>
            <span><i style="background:#19c8c8"></i>Excavator</span>
            <span><i style="background:#f2ae1a"></i>Haul Truck</span>
            <span><i style="background:#f2a91a"></i>Wheel Loader</span>
            <span><i style="background:#b788ff"></i>Dirt Bike</span>
            <span><i style="background:#39b54a"></i>Jeep</span>
            <span><i style="background:#ffffff"></i>On Foot</span>
          </div>
        </div>
      </div>

      <div class="photo-panel" id="photo-panel" aria-label="Photo mode controls">
        <div class="photo-panel-head">
          <strong>Photo Mode</strong>
          <div style="display:flex;gap:6px">
            <button type="button" class="hud-btn active" id="photo-snap-btn">Snap PNG</button>
            <button type="button" class="hud-btn warn" id="photo-exit-btn">Exit (P)</button>
          </div>
        </div>
        <label class="photo-row">Time of Day <input type="range" id="photo-time" min="0" max="1000" value="390" /></label>
        <label class="photo-row">Rain
          <select id="photo-rain">
            <option value="clear">Clear</option>
            <option value="drizzle">Drizzle</option>
            <option value="normal">Normal</option>
            <option value="heavy">Heavy Storm</option>
          </select>
        </label>
        <label class="photo-row">Morning Fog <input type="range" id="photo-fog" min="0" max="100" value="0" /></label>
        <label class="photo-row">FOV <input type="range" id="photo-fov" min="28" max="86" value="54" /></label>
        <label class="photo-row" id="photo-dof-row">Depth of Field <input type="range" id="photo-dof" min="0" max="100" value="0" /></label>
        <label class="photo-row">Filter
          <select id="photo-filter">
            <option value="none">Natural</option>
            <option value="warmGold">Warm Gold</option>
            <option value="crispNoon">Crisp Noon</option>
            <option value="vintage">Vintage Film</option>
            <option value="coolMist">Cool Mist</option>
            <option value="vivid">Vivid</option>
          </select>
        </label>
        <div class="photo-hint">WASD move &bull; E/Q or Space/Shift up/down &bull; Drag orbit &bull; Scroll FOV &bull; P/Esc exit</div>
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
    this.btnLights = document.getElementById('btn-lights') as HTMLButtonElement;
    this.btnAutoLights = document.getElementById('btn-auto-lights') as HTMLButtonElement;
    this.tbtnBike = document.getElementById('tbtn-bike') as HTMLButtonElement;
    this.tbtnBrake = document.getElementById('tbtn-brake') as HTMLButtonElement;
    this.tbtnLights = document.getElementById('tbtn-lights') as HTMLButtonElement;
    this.tbtnHorn = document.getElementById('tbtn-horn') as HTMLButtonElement;
    this.tbtnArmUp = document.getElementById('tbtn-arm-up') as HTMLButtonElement;
    this.tbtnArmDown = document.getElementById('tbtn-arm-down') as HTMLButtonElement;
    this.tbtnAction = document.getElementById('tbtn-action') as HTMLButtonElement;
    this.tbtnDrop = document.getElementById('tbtn-drop') as HTMLButtonElement;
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
    this.btnLights.addEventListener('click', callbacks.onToggleLights);
    this.btnAutoLights.addEventListener('click', callbacks.onToggleAutoNightLights);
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
      btnDrop: this.tbtnDrop,
      btnEnterExit: document.getElementById('tbtn-enter') as HTMLButtonElement,
      btnJump: document.getElementById('tbtn-jump') as HTMLButtonElement,
      btnReset: document.getElementById('tbtn-reset') as HTMLButtonElement,
      btnSwitch: document.getElementById('tbtn-switch') as HTMLButtonElement,
      btnResetCamera: document.getElementById('tbtn-cam') as HTMLButtonElement,
      btnBikeVariant: this.tbtnBike,
      btnBrake: this.tbtnBrake,
      btnHorn: this.tbtnHorn,
      btnLights: this.tbtnLights,
      btnArmUp: this.tbtnArmUp,
      btnArmDown: this.tbtnArmDown,
    };

    this.fpsEl = document.getElementById('hud-fps')!;
    this.dcTotalEl = document.getElementById('hud-dc-total')!;
    this.dcBreakEl = document.getElementById('hud-dc-breakdown')!;
    this.movedM3El = document.getElementById('hud-moved-m3')!;
    this.clockEl = document.getElementById('hud-clock')!;
    const miniCanvas = document.getElementById('hud-minimap') as HTMLCanvasElement | null;
    this.minimapCtx = miniCanvas ? miniCanvas.getContext('2d') : null;
    this.loadWrapEl = document.getElementById('hud-load-wrap')!;
    this.loadLabelEl = document.getElementById('hud-load-label')!;
    this.loadFillEl = document.getElementById('hud-load-fill')!;
    this.speedValEl = document.getElementById('hud-speed-val')!;
    this.hintEl = document.getElementById('hud-hint')!;
    this.toastEl = document.getElementById('hud-toast')!;
    this.underwaterEl = document.getElementById('hud-underwater-tint')!;
    this.rainLensEl = document.getElementById('hud-rain-lens')!;
    this.hudTopEl = root.querySelector('.hud-top') as HTMLElement;
    this.hudBottomEl = root.querySelector('.hud-bottom') as HTMLElement;
    this.photoDofEl = document.getElementById('hud-photo-dof')!;
    this.photoPanelEl = document.getElementById('photo-panel')!;
    this.photoTimeEl = document.getElementById('photo-time') as HTMLInputElement;
    this.photoRainEl = document.getElementById('photo-rain') as HTMLSelectElement;
    this.photoFogEl = document.getElementById('photo-fog') as HTMLInputElement;
    this.photoFovEl = document.getElementById('photo-fov') as HTMLInputElement;
    this.photoDofElInput = document.getElementById('photo-dof') as HTMLInputElement;
    this.photoDofRowEl = document.getElementById('photo-dof-row')!;
    this.photoFilterEl = document.getElementById('photo-filter') as HTMLSelectElement;

    document.getElementById('btn-photo')?.addEventListener('click', callbacks.onTogglePhotoMode);
    document.getElementById('tbtn-photo')?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      callbacks.onTogglePhotoMode();
    });
    document.getElementById('photo-exit-btn')?.addEventListener('click', callbacks.onTogglePhotoMode);
    document.getElementById('photo-snap-btn')?.addEventListener('click', callbacks.onPhotoCapturePng);
    this.photoTimeEl.addEventListener('input', () => {
      callbacks.onPhotoSettingsChange({ timeOfDay: Number(this.photoTimeEl.value) / 1000 });
    });
    this.photoRainEl.addEventListener('change', () => {
      callbacks.onPhotoSettingsChange({ rain: this.photoRainEl.value as RainGrade });
    });
    this.photoFogEl.addEventListener('input', () => {
      callbacks.onPhotoSettingsChange({ fog: Number(this.photoFogEl.value) / 100 });
    });
    this.photoFovEl.addEventListener('input', () => {
      callbacks.onPhotoSettingsChange({ fov: Number(this.photoFovEl.value) });
    });
    this.photoDofElInput.addEventListener('input', () => {
      callbacks.onPhotoSettingsChange({ dof: Number(this.photoDofElInput.value) / 100 });
    });
    this.photoFilterEl.addEventListener('change', () => {
      callbacks.onPhotoSettingsChange({ filter: this.photoFilterEl.value as PhotoFilterId });
    });
    this.fullMapOverlay = document.getElementById('full-map-overlay')!;
    this.fullMapCanvas = document.getElementById('full-map-canvas') as HTMLCanvasElement;
    this.fullMapCtx = this.fullMapCanvas.getContext('2d');
    this.fullMapZoomLabel = document.getElementById('fmap-zoom-label')!;

    miniCanvas?.addEventListener('click', () => this.toggleFullMap());
    document.getElementById('tbtn-map')?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.toggleFullMap();
    });
    document.getElementById('fmap-close')?.addEventListener('click', () => this.setFullMapOpen(false));
    document.getElementById('fmap-zoom-in')?.addEventListener('click', () => {
      this.fullMapSpanMeters = Math.max(260, this.fullMapSpanMeters * 0.68);
    });
    document.getElementById('fmap-zoom-out')?.addEventListener('click', () => {
      this.fullMapSpanMeters = Math.min(2550, this.fullMapSpanMeters / 0.68);
    });
    document.getElementById('fmap-me')?.addEventListener('click', () => {
      this.fullMapFollowMe = true;
      this.fullMapSpanMeters = Math.min(this.fullMapSpanMeters, 680);
    });
    document.getElementById('fmap-all')?.addEventListener('click', () => {
      this.fullMapFollowMe = false;
      this.fullMapCenterX = 0;
      this.fullMapCenterZ = 0;
      this.fullMapSpanMeters = 2450;
    });

    // Wheel zoom & drag pan inside full map canvas
    let panDragId: number | null = null;
    let panLastX = 0;
    let panLastY = 0;
    this.fullMapCanvas.addEventListener('pointerdown', (e) => {
      panDragId = e.pointerId;
      panLastX = e.clientX;
      panLastY = e.clientY;
      this.fullMapCanvas.setPointerCapture(e.pointerId);
    });
    this.fullMapCanvas.addEventListener('pointermove', (e) => {
      if (e.pointerId !== panDragId) return;
      this.fullMapFollowMe = false;
      const rect = this.fullMapCanvas.getBoundingClientRect();
      const pxPerM = Math.min(rect.width, rect.height) / Math.max(40, this.fullMapSpanMeters);
      // North-up (mapUpYawDeg = 180): +canvasX -> +worldX, +canvasY -> +worldZ
      this.fullMapCenterX = Math.max(-1200, Math.min(1200, this.fullMapCenterX - (e.clientX - panLastX) / pxPerM));
      this.fullMapCenterZ = Math.max(-1200, Math.min(1200, this.fullMapCenterZ - (e.clientY - panLastY) / pxPerM));
      panLastX = e.clientX;
      panLastY = e.clientY;
    });
    const endPan = (e: PointerEvent) => {
      if (e.pointerId === panDragId) panDragId = null;
    };
    this.fullMapCanvas.addEventListener('pointerup', endPan);
    this.fullMapCanvas.addEventListener('pointercancel', endPan);
    this.fullMapCanvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = e.deltaY > 0 ? 1.18 : 0.84;
        this.fullMapSpanMeters = Math.max(240, Math.min(2550, this.fullMapSpanMeters * factor));
      },
      { passive: false },
    );

    window.addEventListener('keydown', (e) => {
      if (document.querySelector('dialog[open]')) return;
      if (e.code === 'KeyX' && !e.repeat) {
        e.preventDefault();
        this.toggleFullMap();
      } else if (e.code === 'Escape' && this.fullMapOpen) {
        e.preventDefault();
        this.setFullMapOpen(false);
      }
    });
  }

  isFullMapOpen(): boolean {
    return this.fullMapOpen;
  }

  setFullMapOpen(open: boolean): void {
    this.fullMapOpen = open;
    this.fullMapOverlay.classList.toggle('open', open);
    if (!open) {
      this.fullMapFollowMe = false;
    }
  }

  setPhotoModeUi(open: boolean, settings: PhotoSettings, quality: QualityPreset): void {
    this.hudTopEl.style.display = open ? 'none' : 'flex';
    this.hudBottomEl.style.display = open ? 'none' : 'flex';
    this.photoPanelEl.classList.toggle('open', open);
    if (open) {
      this.photoTimeEl.value = String(Math.round(settings.timeOfDay * 1000));
      this.photoRainEl.value = settings.rain;
      this.photoFogEl.value = String(Math.round(settings.fog * 100));
      this.photoFovEl.value = String(Math.round(settings.fov));
      this.photoDofElInput.value = String(Math.round(settings.dof * 100));
      this.photoFilterEl.value = settings.filter;
      const dofAllowed = quality === 'high';
      this.photoDofRowEl.style.display = dofAllowed ? 'flex' : 'none';
      const blurPx = dofAllowed ? settings.dof * 5.5 : 0;
      this.photoDofEl.style.backdropFilter = blurPx > 0.1 ? `blur(${blurPx.toFixed(1)}px)` : 'none';
      this.photoDofEl.style.opacity = blurPx > 0.1 ? '1' : '0';
    } else {
      this.photoDofEl.style.backdropFilter = 'none';
      this.photoDofEl.style.opacity = '0';
    }
  }

  toggleFullMap(): void {
    this.setFullMapOpen(!this.fullMapOpen);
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
    this.clockEl.textContent = state.weatherText
      ? `${state.clockText} ${state.phaseIcon} • ${state.weatherText}`
      : `${state.clockText} ${state.phaseIcon}`;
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
    this.rainLensEl.style.opacity = String(state.rainLensOpacity ?? 0);
    this.tbtnBike.style.display = state.showBikeTypeBtn ? 'inline-flex' : 'none';
    this.btnBike.textContent = `Q: ${state.bikeName}`;
    this.btnBrake.style.display = state.showBrakeBtn ? 'inline-flex' : 'none';
    this.btnBrake.textContent = state.parkingBrakeOn ? 'Brake ON (B)' : 'Brake (B)';
    this.btnBrake.classList.toggle('active', state.parkingBrakeOn);
    this.tbtnBrake.style.display = state.showBrakeBtn ? 'inline-flex' : 'none';
    this.tbtnBrake.classList.toggle('active', state.parkingBrakeOn);
    this.tbtnHorn.style.display = state.showHornBtn ? 'inline-flex' : 'none';
    const showLights = Boolean(state.showLightsBtn);
    const lightsOn = Boolean(state.lightsOn);
    this.btnLights.style.display = showLights ? 'inline-flex' : 'none';
    this.btnLights.textContent = lightsOn ? 'Lights ON (L)' : 'Lights (L)';
    this.btnLights.classList.toggle('active', lightsOn);
    this.tbtnLights.style.display = showLights ? 'inline-flex' : 'none';
    this.tbtnLights.textContent = lightsOn ? 'Lights ON (L)' : 'Lights (L)';
    this.tbtnLights.classList.toggle('active', lightsOn);
    this.btnAutoLights.classList.toggle('active', state.autoNightLights !== false);
    this.btnAutoLights.textContent =
      state.autoNightLights !== false ? 'Auto Lights: ON' : 'Auto Lights: OFF';
    this.tbtnArmUp.style.display = state.showLoaderArmBtns ? 'inline-flex' : 'none';
    this.tbtnArmDown.style.display = state.showLoaderArmBtns ? 'inline-flex' : 'none';
    this.tbtnAction.style.display = state.showActionBtn ? 'inline-flex' : 'none';
    this.tbtnAction.textContent = state.actionBtnLabel;
    this.tbtnDrop.style.display = state.showDropBtn ? 'inline-flex' : 'none';
    this.tbtnDrop.textContent = state.dropBtnLabel ?? 'Drop';

    this.renderMinimap(state.activeId, state.camLookYawDeg, state.markers);
    if (this.fullMapOpen) {
      this.renderFullMap(state.activeId, state.markers);
    }

    for (const btn of this.vehButtons) {
      btn.classList.toggle('active', btn.dataset.veh === state.activeId);
    }

    if (state.loadPercent !== null && state.loadLabel) {
      this.loadWrapEl.style.display = 'inline-flex';
      this.loadLabelEl.textContent = state.loadLabel;
      this.loadFillEl.style.width = `${Math.max(0, Math.min(100, state.loadPercent))}%`;
      this.loadFillEl.style.background =
        state.activeId === 'haulTruck'
          ? '#f2ae1a'
          : state.activeId === 'wheelLoader'
            ? '#f2a91a'
            : '#19c8c8';
    } else {
      this.loadWrapEl.style.display = 'none';
    }
  }

  private renderFullMap(activeId: VehicleId, markers: readonly MinimapMarker[]): void {
    const ctx = this.fullMapCtx;
    if (!ctx) return;
    if (this.fullMapFollowMe) {
      const act = markers.find((m) => m.id === activeId);
      if (act) {
        this.fullMapCenterX = act.x;
        this.fullMapCenterZ = act.z;
      }
    }
    const zoomScale = 2450 / this.fullMapSpanMeters;
    this.fullMapZoomLabel.textContent = `${zoomScale.toFixed(1)}x`;
    renderWorldMapCanvas({
      ctx,
      width: this.fullMapCanvas.width,
      height: this.fullMapCanvas.height,
      centerX: this.fullMapCenterX,
      centerZ: this.fullMapCenterZ,
      viewSpanMeters: this.fullMapSpanMeters,
      mapUpYawDeg: 180, // North-up topographic world view (-Z up, +X right)
      activeId,
      markers,
      showLabels: true,
      showGrid: true,
    });
  }

  private renderMinimap(
    activeId: VehicleId,
    camLookYawDeg: number,
    markers: readonly MinimapMarker[],
  ): void {
    const ctx = this.minimapCtx;
    if (!ctx) return;
    const active = markers.find((m) => m.id === activeId) ?? markers[0];
    const cx = active ? active.x : 0;
    const cz = active ? active.z : 0;
    renderWorldMapCanvas({
      ctx,
      width: 96,
      height: 96,
      centerX: cx,
      centerZ: cz,
      viewSpanMeters: 380,
      mapUpYawDeg: camLookYawDeg,
      activeId,
      markers,
      showLabels: false,
      showGrid: false,
    });
  }
}
