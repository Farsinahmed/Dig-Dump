import type { TouchControlsDom } from '../input/inputManager';
import {
  KEY_ACTION_LIST,
  applyBindingsToHint,
  applyKeyRebind,
  createDefaultKeyBindings,
  formatKeyCode,
  type KeyActionId,
  type KeyBindingsMap,
} from '../input/keyBindings';
import type { AudioBus, AudioVolumeSettings } from '../core/audio';
import type { PhotoFilterId, PhotoSettings } from '../core/photoMode';
import type { RainGrade } from '../world/weatherSystem';
import type { LightMode } from '../vehicles/vehicleLighting';
import type { VehicleId } from '../vehicles/types';
import { WORKSHOP_PAINTS } from '../world/workshopBay';
import { BUILD_VERSION } from '../version';
import { renderWorldMapCanvas, type MapVehicleMarker } from './mapRenderer';
import type { ModifiedMapCell } from '../world/terrainTypes';

import {
  normalizeQualityPreset,
  type QualityPreset,
} from '../core/graphicsConfig';
export type { QualityPreset };

export interface HudCallbacks {
  onSelectVehicle: (id: VehicleId) => void;
  onCycleBike: () => void;
  onToggleParkingBrake: () => void;
  onToggleLights: () => void;
  onReturnToBase: () => void;
  onReturnToMainMenu?: () => void;
  onSelectQuality: (preset: QualityPreset) => void;
  onToggleMute: () => void;
  onVolumeChange: (bus: AudioBus, value: number) => void;
  onToggleTouch: (enabled: boolean) => void;
  onToggleShowStats: (enabled: boolean) => void;
  onKeyBindingsChange: (bindings: KeyBindingsMap) => void;
  onSettingsOpenChange: (open: boolean) => void;
  onConfirmResetTerrain: () => void;
  onConfirmNewGame: () => void;
  onTogglePhotoMode: () => void;
  onPhotoSettingsChange: (partial: Partial<PhotoSettings>) => void;
  onPhotoCapturePng: () => void;
  onWorkshopSelectAttachment?: (att: 'bucket' | 'breaker') => void;
  onWorkshopPreviewPaint?: (hex: string | null) => void;
  onWorkshopApplyPaint?: () => void;
  onWorkshopCancelPaint?: () => void;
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
  showDriftBtn?: boolean;
  showJumpBtn?: boolean;
  lightMode?: LightMode;
  parkingBrakeOn: boolean;
  showLoaderArmBtns: boolean;
  showBikeTypeBtn: boolean;
  underwater: boolean;
  bikeName: string;
  quality: QualityPreset;
  muted: boolean;
  showStats: boolean;
  touchEnabled: boolean;
  keyBindings: KeyBindingsMap;
  volumes: AudioVolumeSettings;
  clockText: string;
  phaseIcon: string;
  weatherText?: string;
  rainLensOpacity?: number;
  camLookYawDeg: number;
  markers: readonly MinimapMarker[];
  deformedCells?: readonly ModifiedMapCell[];
  inWorkshopBay?: boolean;
  workshopVehicleLabel?: string;
  workshopAttachment?: 'bucket' | 'breaker';
  workshopPaintHex?: string | null;
  workshopPaintDirty?: boolean;
}

/**
 * Lightweight DOM HUD overlay with clean essential layout, consolidated Settings gear menu
 * (`Esc`), interactive Key Bindings rebinding, multi-touch controls, and native `<dialog>`
 * confirmations for destructive terrain/game resets.
 */
export class HudController {
  readonly touchDom: TouchControlsDom;

  private readonly vehButtons: HTMLButtonElement[];
  private readonly btnBike: HTMLButtonElement;
  private readonly btnSettings: HTMLButtonElement;
  private readonly settingsOverlay: HTMLElement;
  private readonly settingsLightsBtn: HTMLButtonElement;
  private readonly settingsLightsLabel: HTMLElement;
  private readonly settingsBrakeBtn: HTMLButtonElement;
  private readonly settingsQualityLowBtn: HTMLButtonElement;
  private readonly settingsQualityMedBtn: HTMLButtonElement;
  private readonly settingsQualityHighBtn: HTMLButtonElement;
  private readonly settingsMuteBtn: HTMLButtonElement;
  private readonly settingsTouchBtn: HTMLButtonElement;
  private readonly settingsStatsBtn: HTMLButtonElement;
  private readonly sliderMaster: HTMLInputElement;
  private readonly sliderEngine: HTMLInputElement;
  private readonly sliderSfx: HTMLInputElement;
  private readonly sliderAmbience: HTMLInputElement;
  private readonly bindButtons = new Map<KeyActionId, HTMLButtonElement>();
  private readonly bindConflictEl: HTMLElement;
  private readonly telemetryBadge: HTMLElement;

  private readonly tbtnBike: HTMLButtonElement;
  private readonly tbtnBrake: HTMLButtonElement;
  private readonly tbtnHorn: HTMLButtonElement;
  private readonly tbtnLights: HTMLButtonElement;
  private readonly tbtnDrift: HTMLButtonElement;
  private readonly tbtnJump: HTMLButtonElement;
  private readonly tbtnArmUp: HTMLButtonElement;
  private readonly tbtnArmDown: HTMLButtonElement;
  private readonly tbtnAction: HTMLButtonElement;
  private readonly tbtnDrop: HTMLButtonElement;
  private readonly tbtnEnter: HTMLButtonElement;
  private readonly tbtnReset: HTMLButtonElement;
  private readonly tbtnCam: HTMLButtonElement;
  private readonly tbtnMap: HTMLButtonElement;
  private readonly tbtnPhoto: HTMLButtonElement;
  private readonly btnMainMenu: HTMLButtonElement;
  private readonly touchLayer: HTMLElement;
  private readonly hudRootEl: HTMLElement;

  private readonly fpsEl: HTMLElement;
  private readonly dcTotalEl: HTMLElement;
  private readonly dcBreakEl: HTMLElement;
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
  private readonly workshopPanelEl: HTMLElement;
  private readonly workshopTitleEl: HTMLElement;
  private readonly workshopAttachRowEl: HTMLElement;
  private readonly workshopBtnBucket: HTMLButtonElement;
  private readonly workshopBtnBreaker: HTMLButtonElement;
  private readonly workshopPaintRowEl: HTMLElement;
  private readonly workshopApplyBtn: HTMLButtonElement;
  private readonly workshopCancelBtn: HTMLButtonElement;
  private readonly workshopSwatchBtns: Array<{ btn: HTMLButtonElement; hex: string | null }> = [];
  private fullMapOpen = false;
  private settingsOpen = false;
  private listeningAction: KeyActionId | null = null;
  private keyBindings: KeyBindingsMap = createDefaultKeyBindings();
  private fullMapSpanMeters = 2450;
  private fullMapCenterX = 0;
  private fullMapCenterZ = 0;
  private fullMapFollowMe = false;

  private readonly confirmDialog: HTMLDialogElement;
  private readonly confirmTitle: HTMLElement;
  private readonly confirmBody: HTMLElement;
  private readonly confirmActionBtn: HTMLButtonElement;
  private pendingAction: 'resetTerrain' | 'newGame' | null = null;
  private readonly callbacks: HudCallbacks;

  private touchVisible: boolean;
  private toastTimer = 0;

  constructor(root: HTMLElement, touchDefault: boolean, callbacks: HudCallbacks) {
    this.hudRootEl = root;
    this.touchVisible = touchDefault;
    this.callbacks = callbacks;

    const bindRowsHtml = KEY_ACTION_LIST.map(
      (meta) => `
        <div class="settings-bind-item">
          <span>${meta.label}</span>
          <button type="button" class="settings-bind-btn" data-bind-action="${meta.id}">${formatKeyCode(meta.defaultCode)}</button>
        </div>
      `,
    ).join('');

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
          <button type="button" class="hud-btn" id="btn-bike-type" style="display:none">Q: Scrambler</button>
          <div class="hud-badge hud-meter" id="hud-load-wrap" style="display:none">
            <span id="hud-load-label">Load 0%</span>
            <div class="hud-meter-track"><div class="hud-meter-fill" id="hud-load-fill"></div></div>
          </div>
        </div>

        <div class="hud-group hud-right-stack">
          <div class="hud-controls-row">
            <canvas id="hud-minimap" width="96" height="96" title="Click or press X for Full Map" style="border-radius:14px;border:2px solid rgba(255,255,255,0.65);background:#29552b;pointer-events:auto;cursor:pointer" aria-label="Rotating forest mini-map"></canvas>
            <div class="hud-badge" id="hud-clock">09:20 Day</div>
            <div class="hud-badge hud-telemetry" id="draw-telemetry" style="display:none">
              FPS <strong id="hud-fps">60</strong>
              <span>|</span>
              DC <strong id="hud-dc-total">0</strong>
              <span id="hud-dc-breakdown">(M:0+S:0/80)</span>
            </div>
            <button type="button" class="hud-btn hud-gear-btn" id="btn-settings" title="Settings (Esc)" aria-label="Open Settings">&#9881;</button>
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
        </div>

        <div class="touch-layer ${touchDefault ? 'visible' : ''}" id="touch-layer">
          <div class="touch-joystick" id="touch-joystick" aria-label="Movement joystick">
            <div class="touch-joystick-knob" id="touch-joystick-knob"></div>
          </div>
          <div class="hud-bottom-right">
            <div class="hud-speed">
              <span class="hud-speed-value" id="hud-speed-val">0</span>
              <span class="hud-speed-unit">KM/H</span>
            </div>
            <div class="touch-actions">
              <button type="button" class="touch-btn primary" id="tbtn-action" style="display:none">Dig</button>
              <button type="button" class="touch-btn" id="tbtn-drop" style="display:none">Drop</button>
              <button type="button" class="touch-btn" id="tbtn-arm-up" style="display:none">Arm &uarr;</button>
              <button type="button" class="touch-btn" id="tbtn-arm-down" style="display:none">Arm &darr;</button>
              <button type="button" class="touch-btn" id="tbtn-brake" style="display:none">Brake</button>
              <button type="button" class="touch-btn" id="tbtn-lights" style="display:none">Lights</button>
              <button type="button" class="touch-btn" id="tbtn-horn" style="display:none">Horn</button>
              <button type="button" class="touch-btn" id="tbtn-drift" style="display:none">Drift</button>
              <button type="button" class="touch-btn" id="tbtn-jump">Jump</button>
              <button type="button" class="touch-btn" id="tbtn-enter">Board</button>
              <button type="button" class="touch-btn" id="tbtn-reset">Reset</button>
              <button type="button" class="touch-btn" id="tbtn-cam">Cam</button>
              <button type="button" class="touch-btn" id="tbtn-map">Map</button>
              <button type="button" class="touch-btn" id="tbtn-photo">Photo</button>
              <button type="button" class="touch-btn" id="tbtn-switch">Next</button>
              <button type="button" class="touch-btn" id="tbtn-bike" style="display:none">Bike</button>
            </div>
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
            <span><i style="background:#e89c52"></i>Bike Track</span>
            <span><i style="background:#cd8650"></i>Off-Road Climb</span>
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

      <div class="workshop-panel" id="workshop-bay-panel" role="region" aria-label="Workshop Service Bay">
        <div class="workshop-head">
          <strong id="workshop-bay-title">Workshop Service Bay</strong>
          <span class="workshop-sub">Parked Inside</span>
        </div>
        <div id="workshop-attach-section" style="display:none">
          <div class="workshop-sub" style="margin-bottom:4px">Excavator Tool Attachment</div>
          <div class="workshop-btn-row">
            <button type="button" class="hud-btn" id="ws-btn-bucket">Digging Bucket</button>
            <button type="button" class="hud-btn" id="ws-btn-breaker">Rock Breaker</button>
          </div>
        </div>
        <div id="workshop-paint-section">
          <div class="workshop-sub" style="margin-bottom:5px">Vehicle Paint (Live Preview)</div>
          <div class="workshop-swatches" id="workshop-paint-swatches">
            ${WORKSHOP_PAINTS.map(
              (sw, idx) =>
                `<button type="button" class="workshop-swatch" data-ws-paint-idx="${idx}" title="${sw.label}" style="background:${sw.previewHex}" aria-label="${sw.label}"></button>`,
            ).join('')}
          </div>
          <div class="workshop-btn-row" style="margin-top:8px">
            <button type="button" class="hud-btn active" id="ws-btn-paint-apply">Apply</button>
            <button type="button" class="hud-btn" id="ws-btn-paint-cancel">Cancel</button>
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

      <div class="settings-overlay" id="settings-overlay" role="dialog" aria-modal="true" aria-label="Game Settings">
        <div class="settings-card">
          <div class="settings-head">
            <h2>&#9881; Settings</h2>
            <button type="button" class="hud-btn" id="settings-close-btn">Close (Esc)</button>
          </div>

          <div class="settings-section">
            <div class="settings-section-title">Vehicle &amp; World</div>
            <div class="settings-row">
              <span id="settings-lights-label">Headlights: Off</span>
              <div class="settings-btn-row">
                <button type="button" class="hud-btn" id="btn-lights">Cycle Lights</button>
                <button type="button" class="hud-btn" id="btn-brake">Brake</button>
              </div>
            </div>
            <div class="settings-row">
              <span>Tools &amp; Camera</span>
              <div class="settings-btn-row">
                <button type="button" class="hud-btn" id="btn-photo">Photo Mode</button>
                <button type="button" class="hud-btn" id="btn-return-base">Return to Base</button>
                <button type="button" class="hud-btn" id="btn-main-menu">Main Menu</button>
              </div>
            </div>
          </div>

          <div class="settings-section">
            <div class="settings-section-title">Sound &amp; Mix</div>
            <div class="settings-row">
              <span>Master Audio</span>
              <button type="button" class="hud-btn" id="btn-mute">Sound</button>
            </div>
            <div class="settings-slider-grid" aria-label="Volume sliders">
              <label>Master <input type="range" id="vol-master" min="0" max="100" value="78" /></label>
              <label>Engine <input type="range" id="vol-engine" min="0" max="100" value="72" /></label>
              <label>SFX <input type="range" id="vol-sfx" min="0" max="100" value="85" /></label>
              <label>Ambience <input type="range" id="vol-ambience" min="0" max="100" value="62" /></label>
            </div>
          </div>

          <div class="settings-section">
            <div class="settings-section-title">Graphics &amp; Display</div>
            <div class="settings-row">
              <span>Quality Preset</span>
              <div class="settings-btn-row" role="group" aria-label="Graphics Quality">
                <button type="button" class="hud-btn" id="btn-quality-low" data-quality="low">Low</button>
                <button type="button" class="hud-btn" id="btn-quality-medium" data-quality="medium">Medium</button>
                <button type="button" class="hud-btn" id="btn-quality-high" data-quality="high">High</button>
              </div>
            </div>
            <div class="settings-row">
              <span>Touch Controls</span>
              <button type="button" class="hud-btn ${touchDefault ? 'active' : ''}" id="btn-touch-toggle">${touchDefault ? 'On' : 'Off'}</button>
            </div>
            <div class="settings-row">
              <span>Show FPS &amp; Draw Calls</span>
              <button type="button" class="hud-btn" id="btn-show-stats">Off</button>
            </div>
          </div>

          <div class="settings-section">
            <div class="settings-row">
              <span class="settings-section-title">Key Bindings</span>
              <button type="button" class="hud-btn" id="btn-restore-keys">Restore Defaults</button>
            </div>
            <div class="settings-conflict-warn" id="settings-bind-conflict"></div>
            <div class="settings-bind-list" id="settings-bind-list">${bindRowsHtml}</div>
          </div>

          <div class="settings-section settings-danger">
            <div class="settings-section-title">Danger Zone</div>
            <div class="settings-btn-row">
              <button type="button" class="hud-btn warn" id="btn-reset-terrain">Reset Terrain</button>
              <button type="button" class="hud-btn warn" id="btn-new-game">New Game</button>
            </div>
          </div>

          <div class="settings-footer">
            <span>Version ${BUILD_VERSION}</span>
            <span>Game paused while Settings is open</span>
          </div>
        </div>
      </div>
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
    this.btnSettings = document.getElementById('btn-settings') as HTMLButtonElement;
    this.settingsOverlay = document.getElementById('settings-overlay')!;
    this.settingsLightsBtn = document.getElementById('btn-lights') as HTMLButtonElement;
    this.settingsLightsLabel = document.getElementById('settings-lights-label')!;
    this.settingsBrakeBtn = document.getElementById('btn-brake') as HTMLButtonElement;
    this.settingsQualityLowBtn = document.getElementById('btn-quality-low') as HTMLButtonElement;
    this.settingsQualityMedBtn = document.getElementById('btn-quality-medium') as HTMLButtonElement;
    this.settingsQualityHighBtn = document.getElementById('btn-quality-high') as HTMLButtonElement;
    this.settingsMuteBtn = document.getElementById('btn-mute') as HTMLButtonElement;
    this.settingsTouchBtn = document.getElementById('btn-touch-toggle') as HTMLButtonElement;
    this.settingsStatsBtn = document.getElementById('btn-show-stats') as HTMLButtonElement;
    this.sliderMaster = document.getElementById('vol-master') as HTMLInputElement;
    this.sliderEngine = document.getElementById('vol-engine') as HTMLInputElement;
    this.sliderSfx = document.getElementById('vol-sfx') as HTMLInputElement;
    this.sliderAmbience = document.getElementById('vol-ambience') as HTMLInputElement;
    this.bindConflictEl = document.getElementById('settings-bind-conflict')!;
    this.telemetryBadge = document.getElementById('draw-telemetry')!;

    this.tbtnBike = document.getElementById('tbtn-bike') as HTMLButtonElement;
    this.tbtnBrake = document.getElementById('tbtn-brake') as HTMLButtonElement;
    this.tbtnLights = document.getElementById('tbtn-lights') as HTMLButtonElement;
    this.tbtnHorn = document.getElementById('tbtn-horn') as HTMLButtonElement;
    this.tbtnDrift = document.getElementById('tbtn-drift') as HTMLButtonElement;
    this.tbtnJump = document.getElementById('tbtn-jump') as HTMLButtonElement;
    this.tbtnArmUp = document.getElementById('tbtn-arm-up') as HTMLButtonElement;
    this.tbtnArmDown = document.getElementById('tbtn-arm-down') as HTMLButtonElement;
    this.tbtnAction = document.getElementById('tbtn-action') as HTMLButtonElement;
    this.tbtnDrop = document.getElementById('tbtn-drop') as HTMLButtonElement;
    this.tbtnEnter = document.getElementById('tbtn-enter') as HTMLButtonElement;
    this.tbtnReset = document.getElementById('tbtn-reset') as HTMLButtonElement;
    this.tbtnCam = document.getElementById('tbtn-cam') as HTMLButtonElement;
    this.tbtnMap = document.getElementById('tbtn-map') as HTMLButtonElement;
    this.tbtnPhoto = document.getElementById('tbtn-photo') as HTMLButtonElement;
    this.btnMainMenu = document.getElementById('btn-main-menu') as HTMLButtonElement;
    this.touchLayer = document.getElementById('touch-layer')!;

    this.btnBike.addEventListener('click', callbacks.onCycleBike);
    this.settingsBrakeBtn.addEventListener('click', callbacks.onToggleParkingBrake);
    this.settingsLightsBtn.addEventListener('click', callbacks.onToggleLights);
    this.btnSettings.addEventListener('click', () => this.setSettingsOpen(!this.settingsOpen));
    document
      .getElementById('settings-close-btn')!
      .addEventListener('click', () => this.setSettingsOpen(false));
    this.settingsOverlay.addEventListener('click', (e) => {
      if (e.target === this.settingsOverlay) this.setSettingsOpen(false);
    });

    document.getElementById('btn-return-base')!.addEventListener('click', () => {
      this.setSettingsOpen(false);
      callbacks.onReturnToBase();
    });
    this.btnMainMenu.addEventListener('click', () => {
      this.setSettingsOpen(false);
      callbacks.onReturnToMainMenu?.();
    });
    this.settingsQualityLowBtn.addEventListener('click', () => callbacks.onSelectQuality('low'));
    this.settingsQualityMedBtn.addEventListener('click', () => callbacks.onSelectQuality('medium'));
    this.settingsQualityHighBtn.addEventListener('click', () => callbacks.onSelectQuality('high'));
    this.settingsMuteBtn.addEventListener('click', callbacks.onToggleMute);
    const wireSlider = (el: HTMLInputElement, bus: AudioBus) => {
      el.addEventListener('input', () => {
        callbacks.onVolumeChange(bus, Number(el.value) / 100);
      });
    };
    wireSlider(this.sliderMaster, 'master');
    wireSlider(this.sliderEngine, 'engine');
    wireSlider(this.sliderSfx, 'sfx');
    wireSlider(this.sliderAmbience, 'ambience');
    this.settingsTouchBtn.addEventListener('click', () => {
      this.touchVisible = !this.touchVisible;
      this.touchLayer.classList.toggle('visible', this.touchVisible);
      this.settingsTouchBtn.classList.toggle('active', this.touchVisible);
      this.settingsTouchBtn.textContent = this.touchVisible ? 'On' : 'Off';
      callbacks.onToggleTouch(this.touchVisible);
    });
    this.settingsStatsBtn.addEventListener('click', () => {
      const next = this.telemetryBadge.style.display === 'none';
      this.telemetryBadge.style.display = next ? 'inline-flex' : 'none';
      this.settingsStatsBtn.classList.toggle('active', next);
      this.settingsStatsBtn.textContent = next ? 'On' : 'Off';
      callbacks.onToggleShowStats(next);
    });

    root.querySelectorAll<HTMLButtonElement>('[data-bind-action]').forEach((btn) => {
      const action = btn.dataset.bindAction as KeyActionId;
      this.bindButtons.set(action, btn);
      btn.addEventListener('click', () => {
        this.bindConflictEl.classList.remove('visible');
        this.bindConflictEl.textContent = '';
        this.setListeningAction(action);
      });
    });

    document.getElementById('btn-restore-keys')!.addEventListener('click', () => {
      this.setListeningAction(null);
      this.bindConflictEl.classList.remove('visible');
      this.bindConflictEl.textContent = '';
      const defaults = createDefaultKeyBindings();
      this.setKeyBindings(defaults);
      callbacks.onKeyBindingsChange(defaults);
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
      btnDrift: this.tbtnDrift,
      btnArmUp: this.tbtnArmUp,
      btnArmDown: this.tbtnArmDown,
    };

    this.fpsEl = document.getElementById('hud-fps')!;
    this.dcTotalEl = document.getElementById('hud-dc-total')!;
    this.dcBreakEl = document.getElementById('hud-dc-breakdown')!;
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

    this.workshopPanelEl = document.getElementById('workshop-bay-panel')!;
    this.workshopTitleEl = document.getElementById('workshop-bay-title')!;
    this.workshopAttachRowEl = document.getElementById('workshop-attach-section')!;
    this.workshopBtnBucket = document.getElementById('ws-btn-bucket') as HTMLButtonElement;
    this.workshopBtnBreaker = document.getElementById('ws-btn-breaker') as HTMLButtonElement;
    this.workshopPaintRowEl = document.getElementById('workshop-paint-section')!;
    this.workshopApplyBtn = document.getElementById('ws-btn-paint-apply') as HTMLButtonElement;
    this.workshopCancelBtn = document.getElementById('ws-btn-paint-cancel') as HTMLButtonElement;

    this.workshopBtnBucket.addEventListener('click', () => {
      callbacks.onWorkshopSelectAttachment?.('bucket');
    });
    this.workshopBtnBreaker.addEventListener('click', () => {
      callbacks.onWorkshopSelectAttachment?.('breaker');
    });
    root.querySelectorAll<HTMLButtonElement>('[data-ws-paint-idx]').forEach((btn) => {
      const idx = Number(btn.dataset.wsPaintIdx);
      const swatch = WORKSHOP_PAINTS[idx];
      if (!swatch) return;
      this.workshopSwatchBtns.push({ btn, hex: swatch.hex });
      btn.addEventListener('click', () => {
        callbacks.onWorkshopPreviewPaint?.(swatch.hex);
      });
    });
    this.workshopApplyBtn.addEventListener('click', () => {
      callbacks.onWorkshopApplyPaint?.();
    });
    this.workshopCancelBtn.addEventListener('click', () => {
      callbacks.onWorkshopCancelPaint?.();
    });

    document.getElementById('btn-photo')?.addEventListener('click', () => {
      this.setSettingsOpen(false);
      callbacks.onTogglePhotoMode();
    });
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

      if (this.listeningAction) {
        e.preventDefault();
        e.stopPropagation();
        if (e.code === 'Escape') {
          this.setListeningAction(null);
          return;
        }
        const target = this.listeningAction;
        this.setListeningAction(null);
        const res = applyKeyRebind(this.keyBindings, target, e.code);
        this.setKeyBindings(res.bindings);
        if (res.conflictWarning) {
          this.bindConflictEl.textContent = res.conflictWarning;
          this.bindConflictEl.classList.add('visible');
        } else {
          this.bindConflictEl.textContent = '';
          this.bindConflictEl.classList.remove('visible');
        }
        this.callbacks.onKeyBindingsChange(res.bindings);
        return;
      }

      if (e.code === this.keyBindings.map && !e.repeat && !this.settingsOpen) {
        e.preventDefault();
        this.toggleFullMap();
      } else if (e.code === 'Escape' && !e.repeat) {
        if (this.fullMapOpen) {
          e.preventDefault();
          this.setFullMapOpen(false);
        } else if (this.settingsOpen) {
          e.preventDefault();
          this.setSettingsOpen(false);
        } else if (!this.photoPanelEl.classList.contains('open')) {
          e.preventDefault();
          this.setSettingsOpen(true);
        }
      }
    });
  }

  private setListeningAction(action: KeyActionId | null): void {
    this.listeningAction = action;
    for (const [id, btn] of this.bindButtons) {
      const listening = id === action;
      btn.classList.toggle('listening', listening);
      btn.textContent = listening ? 'Press key...' : formatKeyCode(this.keyBindings[id]);
    }
  }

  setKeyBindings(bindings: KeyBindingsMap): void {
    this.keyBindings = { ...bindings };
    for (const [id, btn] of this.bindButtons) {
      if (this.listeningAction !== id) {
        btn.textContent = formatKeyCode(this.keyBindings[id]);
      }
    }
    this.tbtnEnter.textContent = `Board (${formatKeyCode(bindings.enterExit)})`;
    this.tbtnReset.textContent = `Reset (${formatKeyCode(bindings.resetVehicle)})`;
    this.tbtnCam.textContent = `Cam (${formatKeyCode(bindings.camReset)})`;
    this.tbtnMap.textContent = this.touchVisible ? 'Map' : `Map (${formatKeyCode(bindings.map)})`;
    this.tbtnPhoto.textContent = this.touchVisible ? 'Photo' : `Photo (${formatKeyCode(bindings.photo)})`;
    this.tbtnHorn.textContent = `Horn (${formatKeyCode(bindings.horn)})`;
  }

  setTouchEnabled(enabled: boolean): void {
    this.touchVisible = enabled;
    this.touchLayer.classList.toggle('visible', enabled);
    this.settingsTouchBtn.classList.toggle('active', enabled);
    this.settingsTouchBtn.textContent = enabled ? 'On' : 'Off';
  }

  isListeningForRebind(): boolean {
    return this.listeningAction !== null;
  }

  isSettingsOpen(): boolean {
    return this.settingsOpen;
  }

  setSettingsOpen(open: boolean): void {
    if (this.settingsOpen === open) return;
    this.settingsOpen = open;
    if (!open) {
      this.setListeningAction(null);
    }
    this.settingsOverlay.classList.toggle('open', open);
    this.btnSettings.classList.toggle('active', open);
    this.callbacks.onSettingsOpenChange(open);
  }

  setInMainMenu(inMenu: boolean): void {
    this.hudRootEl.classList.toggle('in-main-menu', inMenu);
    this.btnMainMenu.style.display = inMenu ? 'none' : 'inline-flex';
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
      const dofAllowed = normalizeQualityPreset(quality) === 'high';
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
    this.settingsMuteBtn.style.display = visible ? 'inline-flex' : 'none';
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
    if (this.keyBindings !== state.keyBindings) {
      this.setKeyBindings(state.keyBindings);
    }
    this.telemetryBadge.style.display = state.showStats ? 'inline-flex' : 'none';
    this.fpsEl.textContent = String(Math.round(state.fps));
    this.dcTotalEl.textContent = String(state.totalDc);
    this.dcTotalEl.classList.toggle('budget-warn', state.totalDc >= state.drawCallBudget);
    this.dcBreakEl.textContent = `(M:${state.forwardDc}+S:${state.shadowDc}/${state.drawCallBudget})`;
    this.clockEl.textContent = state.weatherText
      ? `${state.clockText} ${state.phaseIcon} • ${state.weatherText}`
      : `${state.clockText} ${state.phaseIcon}`;
    this.speedValEl.textContent = String(Math.round(state.speedKmh));
    this.hintEl.textContent = applyBindingsToHint(state.hint, this.keyBindings);

    const normQual = normalizeQualityPreset(state.quality);
    this.settingsQualityLowBtn.classList.toggle('active', normQual === 'low');
    this.settingsQualityMedBtn.classList.toggle('active', normQual === 'medium');
    this.settingsQualityHighBtn.classList.toggle('active', normQual === 'high');
    this.settingsMuteBtn.textContent = state.muted ? 'Muted' : 'Sound: On';
    this.settingsMuteBtn.classList.toggle('active', !state.muted);
    this.settingsTouchBtn.textContent = state.touchEnabled ? 'On' : 'Off';
    this.settingsTouchBtn.classList.toggle('active', state.touchEnabled);
    this.settingsStatsBtn.textContent = state.showStats ? 'On' : 'Off';
    this.settingsStatsBtn.classList.toggle('active', state.showStats);
    this.sliderMaster.value = String(Math.round(state.volumes.master * 100));
    this.sliderEngine.value = String(Math.round(state.volumes.engine * 100));
    this.sliderSfx.value = String(Math.round(state.volumes.sfx * 100));
    this.sliderAmbience.value = String(Math.round(state.volumes.ambience * 100));

    this.btnBike.style.display = state.showBikeTypeBtn ? 'inline-flex' : 'none';
    this.underwaterEl.style.opacity = state.underwater ? '1' : '0';
    this.rainLensEl.style.opacity = String(state.rainLensOpacity ?? 0);
    this.tbtnBike.style.display = state.showBikeTypeBtn ? 'inline-flex' : 'none';
    this.btnBike.textContent = `Q: ${state.bikeName}`;
    this.settingsBrakeBtn.disabled = !state.showBrakeBtn;
    this.settingsBrakeBtn.textContent = state.showBrakeBtn
      ? state.parkingBrakeOn
        ? `Brake ON (${formatKeyCode(this.keyBindings.brake)})`
        : `Brake (${formatKeyCode(this.keyBindings.brake)})`
      : 'Brake (N/A on foot)';
    this.settingsBrakeBtn.classList.toggle('active', state.showBrakeBtn && state.parkingBrakeOn);
    this.tbtnBrake.style.display = state.showBrakeBtn ? 'inline-flex' : 'none';
    this.tbtnBrake.textContent = state.parkingBrakeOn ? 'Brake ON' : 'Brake';
    this.tbtnBrake.classList.toggle('active', state.parkingBrakeOn);
    this.tbtnHorn.style.display = state.showHornBtn ? 'inline-flex' : 'none';
    const showLights = Boolean(state.showLightsBtn);
    const mode: LightMode = state.lightMode ?? 'off';
    const lightsOn = mode !== 'off';
    const modeLabel = mode === 'bright' ? 'Bright' : mode === 'dim' ? 'Dim' : 'Off';
    this.settingsLightsBtn.disabled = !showLights;
    this.settingsLightsLabel.textContent = showLights
      ? `Headlights (${formatKeyCode(this.keyBindings.lights)}): ${modeLabel}`
      : 'Headlights: Enter vehicle';
    this.settingsLightsBtn.textContent = showLights ? `Cycle (${modeLabel})` : 'Unavailable';
    this.settingsLightsBtn.classList.toggle('active', showLights && lightsOn);
    this.tbtnLights.style.display = showLights ? 'inline-flex' : 'none';
    this.tbtnLights.textContent = mode === 'off' ? 'Lights' : `Lights:${modeLabel[0]}`;
    this.tbtnLights.classList.toggle('active', lightsOn);
    this.tbtnJump.style.display = state.showJumpBtn === false ? 'none' : 'inline-flex';
    this.tbtnJump.textContent = state.activeId === 'dirtBike' ? 'Hop' : 'Jump';
    this.tbtnArmUp.style.display = state.showLoaderArmBtns ? 'inline-flex' : 'none';
    this.tbtnArmDown.style.display = state.showLoaderArmBtns ? 'inline-flex' : 'none';
    this.tbtnDrift.style.display = state.showDriftBtn ? 'inline-flex' : 'none';
    this.tbtnAction.style.display = state.showActionBtn ? 'inline-flex' : 'none';
    this.tbtnAction.textContent = state.actionBtnLabel;
    this.tbtnDrop.style.display = state.showDropBtn ? 'inline-flex' : 'none';
    this.tbtnDrop.textContent = state.dropBtnLabel ?? 'Drop';
    this.tbtnEnter.textContent = state.activeId === 'player' ? 'Board' : 'Exit';

    const showWs = Boolean(state.inWorkshopBay);
    this.workshopPanelEl.classList.toggle('open', showWs);
    if (showWs) {
      this.workshopTitleEl.textContent = `Workshop: ${state.workshopVehicleLabel ?? 'Vehicle'}`;
      const isExc = state.activeId === 'excavator';
      this.workshopAttachRowEl.style.display = isExc ? 'block' : 'none';
      if (isExc) {
        const att = state.workshopAttachment ?? 'bucket';
        this.workshopBtnBucket.classList.toggle('active', att === 'bucket');
        this.workshopBtnBreaker.classList.toggle('active', att === 'breaker');
      }
      this.workshopPaintRowEl.style.display = 'block';
      const curHex = state.workshopPaintHex ?? null;
      for (const sw of this.workshopSwatchBtns) {
        sw.btn.classList.toggle('selected', sw.hex === curHex);
      }
      const dirtyPaint = Boolean(state.workshopPaintDirty);
      this.workshopApplyBtn.disabled = !dirtyPaint;
      this.workshopCancelBtn.disabled = !dirtyPaint;
    }

    this.renderMinimap(state.activeId, state.camLookYawDeg, state.markers, state.deformedCells);
    if (this.fullMapOpen) {
      this.renderFullMap(state.activeId, state.markers, state.deformedCells);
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

  private renderFullMap(
    activeId: VehicleId,
    markers: readonly MinimapMarker[],
    deformedCells?: readonly ModifiedMapCell[],
  ): void {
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
      deformedCells,
      showLabels: true,
      showGrid: true,
    });
  }

  private renderMinimap(
    activeId: VehicleId,
    camLookYawDeg: number,
    markers: readonly MinimapMarker[],
    deformedCells?: readonly ModifiedMapCell[],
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
      deformedCells,
      showLabels: false,
      showGrid: false,
    });
  }
}
