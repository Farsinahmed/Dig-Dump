import { BUILD_VERSION } from '../version';
import { formatKeyCode, type KeyBindingsMap } from '../input/keyBindings';
import {
  BACKPACK_COLORS,
  BACKPACK_STYLES,
  BOOT_COLORS,
  BOOT_OPTIONS,
  DEFAULT_CHARACTER_APPEARANCE,
  EYE_COLORS,
  FACIAL_HAIR_STYLES,
  GLASSES_STYLES,
  GLOVE_COLORS,
  GLOVE_STYLES,
  HAIR_COLORS,
  HAIR_STYLES,
  HELMET_COLORS,
  HELMET_STYLES,
  OUTFIT_PRESETS,
  PANT_COLORS,
  SHIRT_COLORS,
  SKIN_TONES,
  randomizeCharacterAppearance,
  sanitizeCharacterAppearance,
  type CharacterAppearance,
  type CharacterFocusSection,
} from '../vehicles/characterAppearance';

export interface MainMenuCallbacks {
  onContinueGame: () => void;
  onStartNewGame: () => void;
  onOpenSettings: () => void;
  onCharacterModeChange: (active: boolean) => void;
  onCharacterFocusChange?: (section: CharacterFocusSection) => void;
  onCharacterPreviewChange: (appearance: CharacterAppearance) => void;
  onCharacterSave: (appearance: CharacterAppearance) => void;
  onCharacterYawDrag: (deltaX: number) => void;
  onHoverSfx: () => void;
  onClickSfx: () => void;
  onLockedSfx: () => void;
}

export const DIG_DUMP_LOGO_SVG = `
<svg class="dd-logo-svg" viewBox="0 0 460 128" role="img" aria-label="Dig and Dump" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="ddPlateGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#354638"/>
      <stop offset="52%" stop-color="#223125"/>
      <stop offset="100%" stop-color="#172219"/>
    </linearGradient>
    <linearGradient id="ddYellowMetal" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#FFE066"/>
      <stop offset="55%" stop-color="#F4C430"/>
      <stop offset="100%" stop-color="#C68814"/>
    </linearGradient>
    <linearGradient id="ddSteel" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#8FA1A6"/>
      <stop offset="100%" stop-color="#48565A"/>
    </linearGradient>
  </defs>
  <!-- Heavy stamped steel backing plate -->
  <path d="M18 18 L434 12 L448 44 L436 108 L26 116 L10 82 Z" fill="url(#ddPlateGrad)" stroke="#F4C430" stroke-width="5"/>
  <!-- Corner steel rivets -->
  <circle cx="30" cy="30" r="4.5" fill="#7D8C85" stroke="#111A14" stroke-width="2"/>
  <circle cx="422" cy="24" r="4.5" fill="#7D8C85" stroke="#111A14" stroke-width="2"/>
  <circle cx="34" cy="100" r="4.5" fill="#7D8C85" stroke="#111A14" stroke-width="2"/>
  <circle cx="424" cy="96" r="4.5" fill="#7D8C85" stroke="#111A14" stroke-width="2"/>
  <!-- Dirt splatter / mud marks across lower metal border -->
  <ellipse cx="96" cy="104" rx="22" ry="6" fill="#7E421B" opacity="0.88"/>
  <circle cx="128" cy="101" r="4.5" fill="#9E5220" opacity="0.85"/>
  <ellipse cx="328" cy="99" rx="26" ry="7" fill="#6F3816" opacity="0.9"/>
  <circle cx="362" cy="94" r="5" fill="#9E5220" opacity="0.8"/>
  <circle cx="64" cy="26" r="4" fill="#8C491E" opacity="0.65"/>
  <!-- Heavy excavator bucket tooth biting into left flank -->
  <path d="M4 44 L48 36 L68 58 L54 88 L8 78 Z" fill="#19C8C8" stroke="#112426" stroke-width="4"/>
  <path d="M48 36 L82 48 L72 64 L54 88 L64 60 Z" fill="url(#ddSteel)" stroke="#111A14" stroke-width="3"/>
  <rect x="16" y="50" width="22" height="22" rx="4" fill="#F4C430" opacity="0.92"/>
  <!-- Industrial Stamped Title -->
  <text x="248" y="64" text-anchor="middle" font-family="Bahnschrift, Impact, 'Arial Narrow', sans-serif" font-weight="900" font-size="45" letter-spacing="2" fill="url(#ddYellowMetal)" stroke="#111A14" stroke-width="3.5">DIG &amp; DUMP</text>
  <rect x="92" y="77" width="312" height="22" rx="4" fill="#2A4B2E" stroke="#8CE04B" stroke-width="2"/>
  <text x="248" y="93" text-anchor="middle" font-family="Bahnschrift, 'Arial Narrow', sans-serif" font-weight="800" font-size="13" letter-spacing="3.5" fill="#E8F8DC">FOREST QUARRY SANDBOX</text>
</svg>
`;

type SubPanel = 'none' | 'singlePlayer' | 'character' | 'howToPlay' | 'credits';

export class MainMenuController {
  private readonly root: HTMLElement;
  private readonly callbacks: MainMenuCallbacks;
  private readonly overlayEl: HTMLElement;
  private readonly navListEl: HTMLElement;
  private readonly singleDrawerEl: HTMLElement;
  private readonly btnContinue: HTMLButtonElement;
  private readonly btnNewGame: HTMLButtonElement;
  private readonly spBackBtn: HTMLButtonElement;
  private readonly multiSignEl: HTMLElement;
  private readonly btnMulti: HTMLButtonElement;

  private readonly charPanelEl: HTMLElement;
  private readonly charRotatePadEl: HTMLElement;
  private readonly howToPanelEl: HTMLElement;
  private readonly howToGridEl: HTMLElement;
  private readonly creditsPanelEl: HTMLElement;
  private readonly spConfirmEl: HTMLElement;
  private readonly spConfirmOk: HTMLButtonElement;
  private readonly spConfirmCancel: HTMLButtonElement;

  private open = true;
  private hasSave = false;
  private subPanel: SubPanel = 'none';
  private settingsOpen = false;
  private draftAppearance: CharacterAppearance = { ...DEFAULT_CHARACTER_APPEARANCE };
  private committedAppearance: CharacterAppearance = { ...DEFAULT_CHARACTER_APPEARANCE };
  private keyBindings: KeyBindingsMap | null = null;

  constructor(hostRoot: HTMLElement, hasSave: boolean, callbacks: MainMenuCallbacks) {
    this.root = hostRoot;
    this.hasSave = hasSave;
    this.callbacks = callbacks;

    this.root.innerHTML = `
      <div class="mm-overlay open" id="mm-overlay" role="main" aria-label="Dig and Dump Main Menu">
        <div class="mm-vignette"></div>

        <div class="mm-main-column" id="mm-main-column">
          <div class="mm-logo-wrap">
            ${DIG_DUMP_LOGO_SVG}
          </div>

          <nav class="mm-nav" id="mm-nav" aria-label="Main menu">
            <button type="button" class="mm-btn mm-btn-primary" id="mm-btn-sp">
              <span class="mm-btn-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor" d="M4 17h16v3H4zm3-2 2-9h6l2 9zm3-11h4v2h-4z"/></svg>
              </span>
              <span>Single Player</span>
            </button>

            <div class="mm-sp-drawer" id="mm-sp-drawer" style="display:none">
              <button type="button" class="mm-btn mm-btn-lime" id="mm-btn-continue">
                <span>Continue Quarry</span>
              </button>
              <button type="button" class="mm-btn mm-btn-amber" id="mm-btn-newgame">
                <span>New Game</span>
              </button>
              <button type="button" class="mm-btn mm-btn-ghost" id="mm-btn-sp-back">Back</button>
            </div>

            <div class="mm-multi-wrap">
              <div class="mm-hazard-sign" id="mm-multi-sign" aria-hidden="true">
                <span class="mm-hazard-wire left"></span>
                <span class="mm-hazard-wire right"></span>
                <span class="mm-hazard-board">COMING SOON</span>
              </div>
              <button type="button" class="mm-btn mm-btn-locked" id="mm-btn-multi" aria-disabled="true">
                <span class="mm-btn-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M17 9V7a5 5 0 0 0-10 0v2H5v12h14V9zm-8 0V7a3 3 0 0 1 6 0v2z"/></svg>
                </span>
                <span>Multiplayer</span>
              </button>
            </div>

            <div class="mm-secondary-grid">
              <button type="button" class="mm-btn mm-btn-wood" id="mm-btn-character">
                <span class="mm-btn-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M12 4a5 5 0 0 0-5 5v2H5v2h14v-2h-2V9a5 5 0 0 0-5-5zm-5 11a5 5 0 0 0 10 0z"/></svg>
                </span>
                <span>Character</span>
              </button>
              <button type="button" class="mm-btn mm-btn-wood" id="mm-btn-settings">
                <span class="mm-btn-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M19.4 13a7.8 7.8 0 0 0 0-2l2-1.5-2-3.4-2.3.9a7.3 7.3 0 0 0-1.7-1l-.4-2.5h-4l-.4 2.5a7.3 7.3 0 0 0-1.7 1l-2.3-.9-2 3.4 2 1.5a7.8 7.8 0 0 0 0 2l-2 1.5 2 3.4 2.3-.9a7.3 7.3 0 0 0 1.7 1l.4 2.5h4l.4-2.5a7.3 7.3 0 0 0 1.7-1l2.3.9 2-3.4zM12 15a3 3 0 1 1 0-6 3 3 0 0 1 0 6z"/></svg>
                </span>
                <span>Settings</span>
              </button>
              <button type="button" class="mm-btn mm-btn-wood" id="mm-btn-howto">How to Play</button>
              <button type="button" class="mm-btn mm-btn-wood" id="mm-btn-credits">Credits</button>
            </div>
          </nav>
        </div>

        <div class="mm-hero-caption">
          <span>Quarry Base &bull; Live 3D World</span>
        </div>

        <div class="mm-version">${BUILD_VERSION}</div>

        <!-- Character Customization Screen -->
        <section class="mm-char-screen" id="mm-char-screen" aria-label="Character customization" style="display:none">
          <div class="mm-char-rotate-pad" id="mm-char-rotate-pad" aria-label="Drag left or right to rotate worker">
            <div class="mm-char-drag-badge">Drag to Rotate Worker</div>
          </div>
          <div class="mm-char-panel">
            <div class="mm-panel-head">
              <h2>Crew Outfitter</h2>
              <button type="button" class="mm-btn mm-btn-ghost mm-btn-sm" id="mm-char-back">Back</button>
            </div>
            <div class="mm-chip-row mm-focus-row" id="mm-char-focus-row" role="group" aria-label="Camera focus">
              <button type="button" class="mm-chip selected" data-focus-section="full">Full Body</button>
              <button type="button" class="mm-chip" data-focus-section="helmet">Helmet</button>
              <button type="button" class="mm-chip" data-focus-section="face">Face &amp; Skin</button>
              <button type="button" class="mm-chip" data-focus-section="shirt">Outfit</button>
              <button type="button" class="mm-chip" data-focus-section="pants">Pants</button>
              <button type="button" class="mm-chip" data-focus-section="boots">Boots</button>
            </div>

            <div class="mm-char-scroll" id="mm-char-scroll">
              <div class="mm-cust-group" data-focus-anchor="helmet">
                <div class="mm-cust-label">Helmet Style</div>
                <div class="mm-chip-row" id="mm-helmet-styles"></div>
              </div>
              <div class="mm-cust-group">
                <div class="mm-cust-label">Helmet Color</div>
                <div class="mm-swatch-row" id="mm-helmet-colors"></div>
              </div>
              <div class="mm-cust-group" data-focus-anchor="face">
                <div class="mm-cust-label">Skin Tone</div>
                <div class="mm-swatch-row" id="mm-skin-tones"></div>
              </div>
              <div class="mm-cust-group">
                <div class="mm-cust-label">Hair Style</div>
                <div class="mm-chip-row" id="mm-hair-styles"></div>
              </div>
              <div class="mm-cust-group">
                <div class="mm-cust-label">Hair Color</div>
                <div class="mm-swatch-row" id="mm-hair-colors"></div>
              </div>
              <div class="mm-cust-group">
                <div class="mm-cust-label">Facial Hair</div>
                <div class="mm-chip-row" id="mm-facial-styles"></div>
              </div>
              <div class="mm-cust-group">
                <div class="mm-cust-label">Eye Color</div>
                <div class="mm-swatch-row" id="mm-eye-colors"></div>
              </div>
              <div class="mm-cust-group">
                <div class="mm-cust-label">Glasses &amp; Goggles</div>
                <div class="mm-chip-row" id="mm-glasses-styles"></div>
              </div>
              <div class="mm-cust-group" data-focus-anchor="shirt">
                <div class="mm-cust-label">Outfit Style</div>
                <div class="mm-chip-row" id="mm-outfit-list"></div>
              </div>
              <div class="mm-cust-group">
                <div class="mm-cust-label">Shirt Color</div>
                <div class="mm-swatch-row" id="mm-shirt-colors"></div>
              </div>
              <div class="mm-cust-group">
                <div class="mm-cust-label">Gloves Style</div>
                <div class="mm-chip-row" id="mm-glove-styles"></div>
              </div>
              <div class="mm-cust-group">
                <div class="mm-cust-label">Glove Color</div>
                <div class="mm-swatch-row" id="mm-glove-colors"></div>
              </div>
              <div class="mm-cust-group">
                <div class="mm-cust-label">Backpack Style</div>
                <div class="mm-chip-row" id="mm-pack-styles"></div>
              </div>
              <div class="mm-cust-group">
                <div class="mm-cust-label">Backpack Color</div>
                <div class="mm-swatch-row" id="mm-pack-colors"></div>
              </div>
              <div class="mm-cust-group">
                <div class="mm-cust-label">Field Gear &amp; Accessories</div>
                <div class="mm-chip-row" id="mm-acc-list"></div>
              </div>
              <div class="mm-cust-group" data-focus-anchor="pants">
                <div class="mm-cust-label">Work Pants</div>
                <div class="mm-swatch-row" id="mm-pant-colors"></div>
              </div>
              <div class="mm-cust-group" data-focus-anchor="boots">
                <div class="mm-cust-label">Boot Style</div>
                <div class="mm-chip-row" id="mm-boot-list"></div>
              </div>
              <div class="mm-cust-group">
                <div class="mm-cust-label">Boot Color</div>
                <div class="mm-swatch-row" id="mm-boot-colors"></div>
              </div>
            </div>

            <div class="mm-char-footer">
              <button type="button" class="mm-btn mm-btn-wood mm-btn-sm" id="mm-char-random">Randomize</button>
              <button type="button" class="mm-btn mm-btn-ghost mm-btn-sm" id="mm-char-reset">Reset</button>
              <button type="button" class="mm-btn mm-btn-lime mm-btn-sm" id="mm-char-save">Save Look</button>
            </div>
          </div>
        </section>

        <!-- New Game Overwrite Confirmation Modal -->
        <div class="mm-modal" id="mm-sp-confirm" role="dialog" aria-modal="true" aria-label="Overwrite saved quarry?" style="display:none">
          <div class="mm-modal-card mm-modal-compact">
            <div class="mm-panel-head">
              <h2>Start Fresh Quarry?</h2>
            </div>
            <p class="mm-modal-text">Starting a New Game will replace your saved terrain, dug stockpiles, and vehicle progress. Your saved crew outfit stays intact.</p>
            <div class="mm-char-footer">
              <button type="button" class="mm-btn mm-btn-ghost mm-btn-sm" id="mm-confirm-cancel">Cancel</button>
              <button type="button" class="mm-btn mm-btn-danger mm-btn-sm" id="mm-confirm-ok">Overwrite &amp; Start</button>
            </div>
          </div>
        </div>

        <!-- How to Play Modal -->
        <div class="mm-modal" id="mm-howto-modal" role="dialog" aria-modal="true" aria-label="How to Play" style="display:none">
          <div class="mm-modal-card">
            <div class="mm-panel-head">
              <h2>How to Play</h2>
              <button type="button" class="mm-btn mm-btn-ghost mm-btn-sm" id="mm-howto-close">Close</button>
            </div>
            <div class="mm-howto-grid" id="mm-howto-grid"></div>
          </div>
        </div>

        <!-- Credits Modal -->
        <div class="mm-modal" id="mm-credits-modal" role="dialog" aria-modal="true" aria-label="Credits & Asset Licenses" style="display:none">
          <div class="mm-modal-card">
            <div class="mm-panel-head">
              <h2>Credits &amp; Licenses</h2>
              <button type="button" class="mm-btn mm-btn-ghost mm-btn-sm" id="mm-credits-close">Close</button>
            </div>
            <div class="mm-credits-body">
              <div class="mm-credit-block">
                <strong>Dig &amp; Dump — Forest Quarry Sandbox (${BUILD_VERSION})</strong>
                <p>Built with PlayCanvas Engine v2, TypeScript, Vite PWA, and IndexedDB (<code>idb</code>).</p>
              </div>
              <div class="mm-credit-block">
                <strong>Procedural 3D World &amp; Vehicles (Repo Source / MIT)</strong>
                <p>Chunked 2.4 &times; 2.4 km terrain with two-layer soil volume conservation, displaced fractured rock cliffs, 3-species fractal branching trees, continuous river &amp; multi-stream waterfall, Dirt Bike track, and 5 heavy/off-road vehicles.</p>
              </div>
              <div class="mm-credit-block">
                <strong>Procedural Textures &amp; Web Audio Soundscape (ASSETS.md)</strong>
                <p>All surface textures, mipmapped foliage cutouts, multi-harmonic engines, hydraulics, rain, and 3D positional river audio are synthesized in-browser with zero external copyrighted assets. Optional <code>public/audio/*.ogg</code> CC0 drop-in slots are documented in <code>ASSETS.md</code>.</p>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    this.overlayEl = document.getElementById('mm-overlay')!;
    this.navListEl = document.getElementById('mm-nav')!;
    this.singleDrawerEl = document.getElementById('mm-sp-drawer')!;
    this.btnContinue = document.getElementById('mm-btn-continue') as HTMLButtonElement;
    this.btnNewGame = document.getElementById('mm-btn-newgame') as HTMLButtonElement;
    this.spBackBtn = document.getElementById('mm-btn-sp-back') as HTMLButtonElement;
    this.multiSignEl = document.getElementById('mm-multi-sign')!;
    this.btnMulti = document.getElementById('mm-btn-multi') as HTMLButtonElement;
    this.charPanelEl = document.getElementById('mm-char-screen')!;
    this.charRotatePadEl = document.getElementById('mm-char-rotate-pad')!;
    this.howToPanelEl = document.getElementById('mm-howto-modal')!;
    this.howToGridEl = document.getElementById('mm-howto-grid')!;
    this.creditsPanelEl = document.getElementById('mm-credits-modal')!;
    this.spConfirmEl = document.getElementById('mm-sp-confirm')!;
    this.spConfirmOk = document.getElementById('mm-confirm-ok') as HTMLButtonElement;
    this.spConfirmCancel = document.getElementById('mm-confirm-cancel') as HTMLButtonElement;

    this.bindButtonAudio();
    this.bindMenuEvents();
    this.buildCharacterControls();
    this.syncSaveAvailability(hasSave);
    this.renderHowToPlay();
  }

  private bindButtonAudio(): void {
    this.overlayEl.addEventListener('pointerenter', (e) => {
      if (e.target instanceof HTMLButtonElement) {
        this.callbacks.onHoverSfx();
      }
    }, { capture: true });
    this.overlayEl.addEventListener('click', (e) => {
      if (e.target instanceof HTMLButtonElement) {
        if (e.target.id === 'mm-btn-multi') {
          this.callbacks.onLockedSfx();
        } else {
          this.callbacks.onClickSfx();
        }
      }
    });
  }

  private bindMenuEvents(): void {
    const spMainBtn = document.getElementById('mm-btn-sp')!;
    spMainBtn.addEventListener('click', () => {
      this.setSubPanel(this.subPanel === 'singlePlayer' ? 'none' : 'singlePlayer');
    });
    this.spBackBtn.addEventListener('click', () => this.setSubPanel('none'));

    this.btnContinue.addEventListener('click', () => {
      if (!this.hasSave) return;
      this.callbacks.onContinueGame();
    });

    this.btnNewGame.addEventListener('click', () => {
      if (this.hasSave) {
        this.spConfirmEl.style.display = 'flex';
        this.spConfirmCancel.focus();
      } else {
        this.callbacks.onStartNewGame();
      }
    });
    this.spConfirmCancel.addEventListener('click', () => {
      this.spConfirmEl.style.display = 'none';
      this.btnNewGame.focus();
    });
    this.spConfirmOk.addEventListener('click', () => {
      this.spConfirmEl.style.display = 'none';
      this.callbacks.onStartNewGame();
    });

    let shakeTimer = 0;
    this.btnMulti.addEventListener('click', () => {
      this.multiSignEl.classList.remove('shaking');
      void this.multiSignEl.offsetWidth;
      this.multiSignEl.classList.add('shaking');
      window.clearTimeout(shakeTimer);
      shakeTimer = window.setTimeout(() => {
        this.multiSignEl.classList.remove('shaking');
      }, 650);
    });

    document.getElementById('mm-btn-character')!.addEventListener('click', () => {
      this.draftAppearance = { ...this.committedAppearance };
      this.syncCharacterControlSelections();
      this.setCharacterFocus('full');
      this.setSubPanel('character');
    });
    document.getElementById('mm-char-back')!.addEventListener('click', () => {
      this.callbacks.onCharacterPreviewChange({ ...this.committedAppearance });
      this.setCharacterFocus('full');
      this.setSubPanel('none');
    });
    document.getElementById('mm-char-random')!.addEventListener('click', () => {
      this.draftAppearance = randomizeCharacterAppearance();
      this.syncCharacterControlSelections();
      this.setCharacterFocus('full');
      this.callbacks.onCharacterPreviewChange({ ...this.draftAppearance });
    });
    document.getElementById('mm-char-reset')!.addEventListener('click', () => {
      this.draftAppearance = { ...DEFAULT_CHARACTER_APPEARANCE };
      this.syncCharacterControlSelections();
      this.setCharacterFocus('full');
      this.callbacks.onCharacterPreviewChange({ ...this.draftAppearance });
    });
    document.getElementById('mm-char-save')!.addEventListener('click', () => {
      this.committedAppearance = sanitizeCharacterAppearance(this.draftAppearance);
      this.callbacks.onCharacterSave({ ...this.committedAppearance });
      this.setCharacterFocus('full');
      this.setSubPanel('none');
    });

    // Drag-to-rotate preview pad
    let dragPtrId: number | null = null;
    let dragLastX = 0;
    this.charRotatePadEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      dragPtrId = e.pointerId;
      dragLastX = e.clientX;
      this.charRotatePadEl.setPointerCapture?.(e.pointerId);
    });
    this.charRotatePadEl.addEventListener('pointermove', (e) => {
      if (e.pointerId !== dragPtrId) return;
      const dx = e.clientX - dragLastX;
      dragLastX = e.clientX;
      this.callbacks.onCharacterYawDrag(dx);
    });
    const endDrag = (e: PointerEvent) => {
      if (e.pointerId === dragPtrId) dragPtrId = null;
    };
    this.charRotatePadEl.addEventListener('pointerup', endDrag);
    this.charRotatePadEl.addEventListener('pointercancel', endDrag);

    document.getElementById('mm-btn-settings')!.addEventListener('click', () => {
      this.callbacks.onOpenSettings();
    });
    document.getElementById('mm-btn-howto')!.addEventListener('click', () => {
      this.renderHowToPlay();
      this.setSubPanel('howToPlay');
    });
    document.getElementById('mm-howto-close')!.addEventListener('click', () => this.setSubPanel('none'));
    document.getElementById('mm-btn-credits')!.addEventListener('click', () => {
      this.setSubPanel('credits');
    });
    document.getElementById('mm-credits-close')!.addEventListener('click', () => this.setSubPanel('none'));

    // Desktop keyboard navigation inside main menu & modals
    window.addEventListener('keydown', (e) => {
      if (!this.open || this.settingsOpen) return;
      if (e.code === 'Escape') {
        if (this.spConfirmEl.style.display !== 'none') {
          this.spConfirmEl.style.display = 'none';
          e.preventDefault();
          return;
        }
        if (this.subPanel !== 'none') {
          if (this.subPanel === 'character') {
            this.callbacks.onCharacterPreviewChange({ ...this.committedAppearance });
          }
          this.setSubPanel('none');
          e.preventDefault();
          return;
        }
      }
      if (
        this.subPanel === 'none' ||
        this.subPanel === 'singlePlayer'
      ) {
        if (e.code === 'ArrowDown' || e.code === 'ArrowUp' || e.code === 'ArrowRight' || e.code === 'ArrowLeft') {
          const focusables = Array.from(
            this.navListEl.querySelectorAll<HTMLButtonElement>('button'),
          ).filter((el) => el.offsetParent !== null);
          if (focusables.length === 0) return;
          e.preventDefault();
          const curIdx = focusables.indexOf(document.activeElement as HTMLButtonElement);
          const dir = e.code === 'ArrowDown' || e.code === 'ArrowRight' ? 1 : -1;
          const nextIdx =
            curIdx < 0 ? 0 : (curIdx + dir + focusables.length) % focusables.length;
          focusables[nextIdx].focus();
          this.callbacks.onHoverSfx();
        }
      }
    });
  }

  private setCharacterFocus(section: CharacterFocusSection, scrollToGroup = false): void {
    this.charPanelEl.querySelectorAll<HTMLButtonElement>('[data-focus-section]').forEach((b) => {
      b.classList.toggle('selected', b.dataset.focusSection === section);
    });
    if (scrollToGroup && section !== 'full') {
      const anchor = this.charPanelEl.querySelector<HTMLElement>(
        `[data-focus-anchor="${section}"]`,
      );
      anchor?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    this.callbacks.onCharacterFocusChange?.(section);
  }

  private buildCharacterControls(): void {
    const focusRow = document.getElementById('mm-char-focus-row')!;
    const styleWrap = document.getElementById('mm-helmet-styles')!;
    const hColorWrap = document.getElementById('mm-helmet-colors')!;
    const skinWrap = document.getElementById('mm-skin-tones')!;
    const hairWrap = document.getElementById('mm-hair-styles')!;
    const hairColorWrap = document.getElementById('mm-hair-colors')!;
    const facialWrap = document.getElementById('mm-facial-styles')!;
    const eyeWrap = document.getElementById('mm-eye-colors')!;
    const glassesWrap = document.getElementById('mm-glasses-styles')!;
    const outfitWrap = document.getElementById('mm-outfit-list')!;
    const shirtColorWrap = document.getElementById('mm-shirt-colors')!;
    const gloveWrap = document.getElementById('mm-glove-styles')!;
    const gloveColorWrap = document.getElementById('mm-glove-colors')!;
    const packWrap = document.getElementById('mm-pack-styles')!;
    const packColorWrap = document.getElementById('mm-pack-colors')!;
    const pantWrap = document.getElementById('mm-pant-colors')!;
    const bootWrap = document.getElementById('mm-boot-list')!;
    const bootColorWrap = document.getElementById('mm-boot-colors')!;
    const accWrap = document.getElementById('mm-acc-list')!;

    focusRow.querySelectorAll<HTMLButtonElement>('[data-focus-section]').forEach((b) => {
      b.addEventListener('click', () => {
        const sec = (b.dataset.focusSection ?? 'full') as CharacterFocusSection;
        this.setCharacterFocus(sec, true);
      });
    });

    const addChip = (
      parent: HTMLElement,
      attrName: string,
      val: string,
      label: string,
      focus: CharacterFocusSection,
      onPick: () => void,
    ) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'mm-chip';
      b.dataset[attrName] = val;
      b.textContent = label;
      b.addEventListener('click', () => {
        onPick();
        this.syncCharacterControlSelections();
        this.setCharacterFocus(focus);
        this.callbacks.onCharacterPreviewChange({ ...this.draftAppearance });
      });
      parent.appendChild(b);
    };

    const addSwatch = (
      parent: HTMLElement,
      attrName: string,
      val: string,
      label: string,
      bgCss: string,
      focus: CharacterFocusSection,
      onPick: () => void,
    ) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'mm-swatch';
      b.dataset[attrName] = val;
      b.title = label;
      b.setAttribute('aria-label', label);
      b.style.background = bgCss;
      b.addEventListener('click', () => {
        onPick();
        this.syncCharacterControlSelections();
        this.setCharacterFocus(focus);
        this.callbacks.onCharacterPreviewChange({ ...this.draftAppearance });
      });
      parent.appendChild(b);
    };

    for (const s of HELMET_STYLES) {
      addChip(styleWrap, 'hstyle', s.id, s.label, 'helmet', () => {
        this.draftAppearance.helmetStyle = s.id;
      });
    }
    for (const c of HELMET_COLORS) {
      addSwatch(hColorWrap, 'hcolor', c.id, c.label, c.hex, 'helmet', () => {
        this.draftAppearance.helmetColorId = c.id;
      });
    }

    for (const sk of SKIN_TONES) {
      addSwatch(skinWrap, 'skin', sk.id, sk.label, sk.hex, 'face', () => {
        this.draftAppearance.skinToneId = sk.id;
      });
    }
    for (const hr of HAIR_STYLES) {
      addChip(hairWrap, 'hair', hr.id, hr.label, 'face', () => {
        this.draftAppearance.hairStyleId = hr.id;
      });
    }
    for (const hc of HAIR_COLORS) {
      addSwatch(hairColorWrap, 'hcol', hc.id, hc.label, hc.hex, 'face', () => {
        this.draftAppearance.hairColorId = hc.id;
      });
    }
    for (const fh of FACIAL_HAIR_STYLES) {
      addChip(facialWrap, 'facial', fh.id, fh.label, 'face', () => {
        this.draftAppearance.facialHairId = fh.id;
      });
    }
    for (const ec of EYE_COLORS) {
      addSwatch(eyeWrap, 'eye', ec.id, ec.label, ec.hex, 'face', () => {
        this.draftAppearance.eyeColorId = ec.id;
      });
    }
    for (const gl of GLASSES_STYLES) {
      addChip(glassesWrap, 'glasses', gl.id, gl.label, 'face', () => {
        this.draftAppearance.glassesStyleId = gl.id;
        this.draftAppearance.glasses = gl.id !== 'none';
      });
    }

    for (const o of OUTFIT_PRESETS) {
      addChip(outfitWrap, 'outfit', o.id, o.label, 'shirt', () => {
        this.draftAppearance.outfitId = o.id;
      });
    }
    for (const sc of SHIRT_COLORS) {
      addSwatch(
        shirtColorWrap,
        'shcolor',
        sc.id,
        sc.label,
        sc.id === 'shirtDefault' ? 'linear-gradient(135deg, #19C8C8 50%, #FF8C25 50%)' : sc.hex,
        'shirt',
        () => {
          this.draftAppearance.shirtColorId = sc.id;
        },
      );
    }

    for (const gs of GLOVE_STYLES) {
      addChip(gloveWrap, 'glove', gs.id, gs.label, 'shirt', () => {
        this.draftAppearance.gloveStyleId = gs.id;
        this.draftAppearance.gloves = gs.id !== 'none';
      });
    }
    for (const gc of GLOVE_COLORS) {
      addSwatch(
        gloveColorWrap,
        'glcolor',
        gc.id,
        gc.label,
        gc.id === 'gloveDefault' ? 'linear-gradient(135deg, #B87A3C 50%, #2B2F36 50%)' : gc.hex,
        'shirt',
        () => {
          this.draftAppearance.gloveColorId = gc.id;
        },
      );
    }

    for (const pk of BACKPACK_STYLES) {
      addChip(packWrap, 'pack', pk.id, pk.label, 'shirt', () => {
        this.draftAppearance.backpackStyleId = pk.id;
        this.draftAppearance.backpack = pk.id !== 'none';
      });
    }
    for (const pc of BACKPACK_COLORS) {
      addSwatch(packColorWrap, 'pkcolor', pc.id, pc.label, pc.hex, 'shirt', () => {
        this.draftAppearance.backpackColorId = pc.id;
      });
    }

    for (const p of PANT_COLORS) {
      addSwatch(pantWrap, 'pant', p.id, p.label, p.hex, 'pants', () => {
        this.draftAppearance.pantColorId = p.id;
      });
    }
    for (const bt of BOOT_OPTIONS) {
      addChip(bootWrap, 'boot', bt.id, bt.label, 'boots', () => {
        this.draftAppearance.bootStyleId = bt.id;
      });
    }
    for (const bc of BOOT_COLORS) {
      addSwatch(
        bootColorWrap,
        'btcolor',
        bc.id,
        bc.label,
        bc.id === 'bootDefault' ? 'linear-gradient(135deg, #242426 50%, #B66F36 50%)' : bc.hex,
        'boots',
        () => {
          this.draftAppearance.bootColorId = bc.id;
        },
      );
    }

    const gearToggles: Array<{
      key: 'toolBelt' | 'radioClip' | 'chestLight' | 'kneePads';
      label: string;
      focus: CharacterFocusSection;
    }> = [
      { key: 'toolBelt', label: 'Tool Belt', focus: 'shirt' },
      { key: 'radioClip', label: 'Walkie-Talkie', focus: 'shirt' },
      { key: 'chestLight', label: 'Chest Beacon', focus: 'shirt' },
      { key: 'kneePads', label: 'Knee Pads', focus: 'pants' },
    ];
    for (const gear of gearToggles) {
      addChip(accWrap, 'gear', gear.key, gear.label, gear.focus, () => {
        this.draftAppearance[gear.key] = !this.draftAppearance[gear.key];
      });
    }
  }

  private syncCharacterControlSelections(): void {
    const a = sanitizeCharacterAppearance(this.draftAppearance);
    const mark = (attr: string, val: string) => {
      this.charPanelEl.querySelectorAll<HTMLButtonElement>(`[${attr}]`).forEach((b) => {
        const key = Object.keys(b.dataset)[0];
        b.classList.toggle('selected', b.dataset[key] === val);
      });
    };
    mark('data-hstyle', a.helmetStyle);
    mark('data-hcolor', a.helmetColorId);
    mark('data-skin', a.skinToneId!);
    mark('data-hair', a.hairStyleId!);
    mark('data-hcol', a.hairColorId!);
    mark('data-facial', a.facialHairId!);
    mark('data-eye', a.eyeColorId!);
    mark('data-glasses', a.glassesStyleId!);
    mark('data-outfit', a.outfitId);
    mark('data-shcolor', a.shirtColorId ?? 'shirtDefault');
    mark('data-glove', a.gloveStyleId!);
    mark('data-glcolor', a.gloveColorId ?? 'gloveDefault');
    mark('data-pack', a.backpackStyleId!);
    mark('data-pkcolor', a.backpackColorId ?? 'packOlive');
    mark('data-pant', a.pantColorId);
    mark('data-boot', a.bootStyleId);
    mark('data-btcolor', a.bootColorId ?? 'bootDefault');
    this.charPanelEl.querySelectorAll<HTMLButtonElement>('[data-gear]').forEach((b) => {
      const k = b.dataset.gear as 'toolBelt' | 'radioClip' | 'chestLight' | 'kneePads';
      b.classList.toggle('selected', Boolean(a[k]));
    });
  }

  private renderHowToPlay(): void {
    const kb = this.keyBindings;
    const k = (id: keyof KeyBindingsMap, fallback: string) =>
      kb ? formatKeyCode(kb[id]) : fallback;
    this.howToGridEl.innerHTML = `
      <div class="mm-howto-col">
        <h3>PC Controls</h3>
        <ul>
          <li><strong>Move / Drive:</strong> ${k('moveForward', 'W')}/${k('moveBack', 'S')}/${k('moveLeft', 'A')}/${k('moveRight', 'D')} or Arrows</li>
          <li><strong>Excavator Work:</strong> Left-Click ground to Dig (hold repeat) &bull; Right-Click ground or Haul Truck to Drop &bull; ${k('moveForward', 'W')}/${k('moveBack', 'S')} cancels &amp; drives</li>
          <li><strong>Loader / Truck / Jeep:</strong> <code>E</code> Scoop/Dump/Tip &bull; <code>PgUp/PgDn</code> Loader Arm &bull; ${k('jump', 'Space')}+Steer Jeep Drift &bull; ${k('brake', 'B')} Brake</li>
          <li><strong>Board / Switch / Utility:</strong> ${k('enterExit', 'F')} Board/Exit &bull; <code>1-6</code> or <code>Tab</code> Switch &bull; ${k('lights', 'L')} Lights &bull; ${k('map', 'X')} Full Map &bull; ${k('photo', 'P')} Photo Mode &bull; ${k('camReset', 'C')} Reset Cam</li>
        </ul>
      </div>
      <div class="mm-howto-col">
        <h3>Mobile Touch Controls</h3>
        <ul>
          <li><strong>Drive / Walk:</strong> Left virtual thumbstick + Drag screen to orbit camera (pinch to zoom)</li>
          <li><strong>Excavator Work:</strong> Tap ground or Haul Truck to aim marker, then tap <strong>Dig</strong> or <strong>Drop</strong></li>
          <li><strong>Vehicle Actions:</strong> Context buttons appear on the right (<strong>Brake</strong>, <strong>Drift</strong>, <strong>Lights</strong>, <strong>Arm &uarr;/&darr;</strong>, <strong>Board/Exit</strong>, <strong>Map</strong>, <strong>Photo</strong>)</li>
          <li><strong>Quarry Workshop:</strong> Drive any vehicle into the workshop bay to paint it or swap between Bucket &amp; Hydraulic Breaker</li>
        </ul>
      </div>
    `;
  }

  private setSubPanel(panel: SubPanel): void {
    const prev = this.subPanel;
    this.subPanel = panel;
    const spBtn = document.getElementById('mm-btn-sp')!;
    this.singleDrawerEl.style.display = panel === 'singlePlayer' ? 'flex' : 'none';
    spBtn.classList.toggle('active', panel === 'singlePlayer');

    this.charPanelEl.style.display = panel === 'character' ? 'flex' : 'none';
    this.overlayEl.classList.toggle('mm-char-open', panel === 'character');
    this.howToPanelEl.style.display = panel === 'howToPlay' ? 'flex' : 'none';
    this.creditsPanelEl.style.display = panel === 'credits' ? 'flex' : 'none';

    const mainCol = document.getElementById('mm-main-column')!;
    mainCol.style.display = panel === 'character' ? 'none' : 'flex';

    if (prev !== 'character' && panel === 'character') {
      this.callbacks.onCharacterModeChange(true);
    } else if (prev === 'character' && panel !== 'character') {
      this.callbacks.onCharacterModeChange(false);
    }
  }

  setAppearance(appearance: CharacterAppearance): void {
    this.committedAppearance = sanitizeCharacterAppearance(appearance);
    this.draftAppearance = { ...this.committedAppearance };
    this.syncCharacterControlSelections();
  }

  syncSaveAvailability(hasSave: boolean): void {
    this.hasSave = hasSave;
    this.btnContinue.style.display = hasSave ? 'inline-flex' : 'none';
  }

  setKeyBindings(bindings: KeyBindingsMap): void {
    this.keyBindings = { ...bindings };
    if (this.subPanel === 'howToPlay') {
      this.renderHowToPlay();
    }
  }

  setSettingsOpen(open: boolean): void {
    this.settingsOpen = open;
  }

  isOpen(): boolean {
    return this.open;
  }

  isCharacterCustomizing(): boolean {
    return this.open && this.subPanel === 'character';
  }

  setOpen(open: boolean): void {
    this.open = open;
    this.overlayEl.classList.toggle('open', open);
    this.overlayEl.style.display = open ? 'flex' : 'none';
    if (open) {
      this.setSubPanel('none');
      const spBtn = document.getElementById('mm-btn-sp') as HTMLButtonElement | null;
      window.setTimeout(() => spBtn?.focus(), 40);
    } else {
      this.spConfirmEl.style.display = 'none';
      this.setSubPanel('none');
    }
  }
}
