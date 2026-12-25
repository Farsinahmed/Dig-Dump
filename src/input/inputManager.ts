import type { ControlInput, VehicleId } from '../vehicles/types';

export interface TouchControlsDom {
  root: HTMLElement;
  joystickZone: HTMLElement;
  joystickKnob: HTMLElement;
  btnAction: HTMLButtonElement;
  btnEnterExit: HTMLButtonElement;
  btnJump: HTMLButtonElement;
  btnReset: HTMLButtonElement;
  btnSwitch: HTMLButtonElement;
  btnBikeVariant?: HTMLButtonElement;
}

const TAP_MAX_DIST_PX = 10;
const TAP_MAX_MS = 250;
const JOYSTICK_MAX_RADIUS = 46;
const JOYSTICK_DEADZONE = 0.12;

/**
 * Unified PC (keyboard/mouse) and multi-touch (PointerEvent) input manager.
 * Distinguishes single-finger canvas tap (<10px, <250ms) from orbit drag (>=10px)
 * and isolates virtual joystick & buttons strictly by `pointerId`.
 */
export class InputManager {
  private readonly canvas: HTMLCanvasElement;
  private readonly keys = new Set<string>();

  private pointerX = 0;
  private pointerY = 0;
  private hasPointer = false;
  private mouseLeftHeld = false;
  private rightMousePointerId: number | null = null;
  private leftMousePointerId: number | null = null;

  // Touch canvas tracking (tap vs drag + 2-finger pinch)
  private readonly canvasTouches = new Map<
    number,
    { downX: number; downY: number; lastX: number; lastY: number; downTime: number; travel: number }
  >();
  private lastPinchDist: number | null = null;

  // Touch joystick & buttons
  private joystickPointerId: number | null = null;
  private joyCenterX = 0;
  private joyCenterY = 0;
  private joyX = 0;
  private joyY = 0;
  private touchActionHeld = false;
  private touchJumpHeld = false;
  private touchDom: TouchControlsDom | null = null;

  // Edge-triggered queues consumed per fixed step
  private jumpQueued = false;
  private actionQueued = false;
  private enterExitQueued = false;
  private resetQueued = false;
  private bikeVariantQueued = false;
  private cycleVehicleQueued = false;
  private selectVehicleId: VehicleId | null = null;
  private tapQueued = false;
  private tapX = 0;
  private tapY = 0;
  private orbitDeltaX = 0;
  private orbitDeltaY = 0;
  private zoomDelta = 0;

  readonly isTouchCapable: boolean;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.isTouchCapable =
      window.matchMedia('(pointer: coarse)').matches ||
      'ontouchstart' in window ||
      navigator.maxTouchPoints > 0;

    this.bindDesktopEvents();
    this.bindCanvasPointerEvents();
  }

  attachTouchControls(dom: TouchControlsDom): void {
    this.touchDom = dom;

    const { joystickZone, btnAction, btnEnterExit, btnJump, btnReset, btnSwitch } = dom;

    joystickZone.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this.joystickPointerId !== null) return;
      this.joystickPointerId = e.pointerId;
      const rect = joystickZone.getBoundingClientRect();
      this.joyCenterX = rect.left + rect.width * 0.5;
      this.joyCenterY = rect.top + rect.height * 0.5;
      joystickZone.setPointerCapture(e.pointerId);
      this.updateJoystickFromPointer(e.clientX, e.clientY);
    });

    joystickZone.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.joystickPointerId) return;
      e.stopPropagation();
      this.updateJoystickFromPointer(e.clientX, e.clientY);
    });

    const releaseJoy = (e: PointerEvent) => {
      if (e.pointerId !== this.joystickPointerId) return;
      e.stopPropagation();
      this.joystickPointerId = null;
      this.joyX = 0;
      this.joyY = 0;
      dom.joystickKnob.style.transform = 'translate(0px, 0px)';
    };
    joystickZone.addEventListener('pointerup', releaseJoy);
    joystickZone.addEventListener('pointercancel', releaseJoy);

    // Holdable buttons
    this.bindHoldButton(btnAction, (held) => {
      if (held && !this.touchActionHeld) this.actionQueued = true;
      this.touchActionHeld = held;
    });
    this.bindHoldButton(btnJump, (held) => {
      if (held && !this.touchJumpHeld) this.jumpQueued = true;
      this.touchJumpHeld = held;
    });

    // Edge-triggered action buttons
    this.bindTapButton(btnEnterExit, () => {
      this.enterExitQueued = true;
    });
    this.bindTapButton(btnReset, () => {
      this.resetQueued = true;
    });
    this.bindTapButton(btnSwitch, () => {
      this.cycleVehicleQueued = true;
    });
    if (dom.btnBikeVariant) {
      this.bindTapButton(dom.btnBikeVariant, () => {
        this.bikeVariantQueued = true;
      });
    }
  }

  private bindHoldButton(btn: HTMLButtonElement, onHoldChange: (held: boolean) => void): void {
    let activeId: number | null = null;
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      activeId = e.pointerId;
      btn.setPointerCapture(e.pointerId);
      btn.classList.add('pressed');
      onHoldChange(true);
    });
    const end = (e: PointerEvent) => {
      if (e.pointerId !== activeId) return;
      e.stopPropagation();
      activeId = null;
      btn.classList.remove('pressed');
      onHoldChange(false);
    };
    btn.addEventListener('pointerup', end);
    btn.addEventListener('pointercancel', end);
  }

  private bindTapButton(btn: HTMLButtonElement, onTap: () => void): void {
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      btn.classList.add('pressed');
      onTap();
    });
    const release = () => btn.classList.remove('pressed');
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', release);
    btn.addEventListener('pointerleave', release);
  }

  private updateJoystickFromPointer(clientX: number, clientY: number): void {
    const dx = clientX - this.joyCenterX;
    const dy = clientY - this.joyCenterY;
    const dist = Math.hypot(dx, dy);
    const clamped = Math.min(dist, JOYSTICK_MAX_RADIUS);
    const angle = Math.atan2(dy, dx);
    const px = Math.cos(angle) * clamped;
    const py = Math.sin(angle) * clamped;

    if (this.touchDom) {
      this.touchDom.joystickKnob.style.transform = `translate(${px.toFixed(1)}px, ${py.toFixed(1)}px)`;
    }

    const norm = clamped / JOYSTICK_MAX_RADIUS;
    if (norm < JOYSTICK_DEADZONE) {
      this.joyX = 0;
      this.joyY = 0;
    } else {
      const scaled = (norm - JOYSTICK_DEADZONE) / (1 - JOYSTICK_DEADZONE);
      this.joyX = (px / (clamped || 1)) * scaled;
      // Screen up is negative dy -> +1 forward
      this.joyY = -(py / (clamped || 1)) * scaled;
    }
  }

  private bindDesktopEvents(): void {
    window.addEventListener('keydown', (e) => {
      // Do not hijack keys while a native modal dialog is open
      if (document.querySelector('dialog[open]')) return;

      if (e.code === 'Tab') {
        e.preventDefault();
        if (!e.repeat) this.cycleVehicleQueued = true;
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        if (!e.repeat) this.jumpQueued = true;
      }
      if (!e.repeat) {
        if (e.code === 'KeyE') this.actionQueued = true;
        if (e.code === 'KeyF') this.enterExitQueued = true;
        if (e.code === 'KeyR') this.resetQueued = true;
        if (e.code === 'KeyQ') this.bikeVariantQueued = true;
        if (e.code === 'Digit1') this.selectVehicleId = 'excavator';
        if (e.code === 'Digit2') this.selectVehicleId = 'dumpTruck';
        if (e.code === 'Digit3') this.selectVehicleId = 'dirtBike';
        if (e.code === 'Digit4') this.selectVehicleId = 'player';
      }
      this.keys.add(e.code);
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this.keys.clear();
      this.mouseLeftHeld = false;
      this.touchActionHeld = false;
      this.touchJumpHeld = false;
      this.rightMousePointerId = null;
      this.leftMousePointerId = null;
      this.canvasTouches.clear();
      this.lastPinchDist = null;
    });
  }

  private bindCanvasPointerEvents(): void {
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    this.canvas.addEventListener('pointerdown', (e) => {
      this.pointerX = e.clientX;
      this.pointerY = e.clientY;
      this.hasPointer = true;

      if (e.pointerType === 'mouse') {
        if (e.button === 2) {
          this.rightMousePointerId = e.pointerId;
          this.canvas.setPointerCapture(e.pointerId);
        } else if (e.button === 0) {
          this.leftMousePointerId = e.pointerId;
          this.mouseLeftHeld = true;
          this.actionQueued = true;
          this.tapQueued = true;
          this.tapX = e.clientX;
          this.tapY = e.clientY;
        }
        return;
      }

      // Touch / pen on canvas
      this.canvasTouches.set(e.pointerId, {
        downX: e.clientX,
        downY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        downTime: performance.now(),
        travel: 0,
      });
      this.canvas.setPointerCapture(e.pointerId);
      if (this.canvasTouches.size === 2) {
        this.lastPinchDist = this.computePinchDist();
      }
    });

    this.canvas.addEventListener('pointermove', (e) => {
      this.pointerX = e.clientX;
      this.pointerY = e.clientY;
      this.hasPointer = true;

      if (e.pointerType === 'mouse') {
        if (e.pointerId === this.rightMousePointerId || (e.buttons & 2) !== 0) {
          this.orbitDeltaX += e.movementX;
          this.orbitDeltaY += e.movementY;
        }
        return;
      }

      const touch = this.canvasTouches.get(e.pointerId);
      if (!touch) return;
      const dx = e.clientX - touch.lastX;
      const dy = e.clientY - touch.lastY;
      touch.travel += Math.hypot(dx, dy);
      touch.lastX = e.clientX;
      touch.lastY = e.clientY;

      if (this.canvasTouches.size === 1 && touch.travel >= TAP_MAX_DIST_PX) {
        this.orbitDeltaX += dx;
        this.orbitDeltaY += dy;
      } else if (this.canvasTouches.size === 2) {
        const dist = this.computePinchDist();
        if (dist !== null && this.lastPinchDist !== null) {
          this.zoomDelta -= (dist - this.lastPinchDist) * 0.08;
        }
        this.lastPinchDist = dist;
      }
    });

    const endCanvasPointer = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') {
        if (e.pointerId === this.rightMousePointerId) {
          this.rightMousePointerId = null;
        }
        if (e.pointerId === this.leftMousePointerId) {
          this.leftMousePointerId = null;
          this.mouseLeftHeld = false;
        }
        return;
      }

      const touch = this.canvasTouches.get(e.pointerId);
      this.canvasTouches.delete(e.pointerId);
      if (this.canvasTouches.size < 2) {
        this.lastPinchDist = null;
      }
      if (!touch) return;

      const dtMs = performance.now() - touch.downTime;
      const netDist = Math.hypot(e.clientX - touch.downX, e.clientY - touch.downY);
      // Tap (<10px travel & <250ms) sets terrain target; drag (>=10px) orbits camera
      if (touch.travel < TAP_MAX_DIST_PX && netDist < TAP_MAX_DIST_PX && dtMs < TAP_MAX_MS) {
        this.pointerX = e.clientX;
        this.pointerY = e.clientY;
        this.hasPointer = true;
        this.tapQueued = true;
        this.tapX = e.clientX;
        this.tapY = e.clientY;
        this.actionQueued = true;
      }
    };

    this.canvas.addEventListener('pointerup', endCanvasPointer);
    this.canvas.addEventListener('pointercancel', endCanvasPointer);

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.zoomDelta += e.deltaY * 0.02;
      },
      { passive: false },
    );
  }

  private computePinchDist(): number | null {
    if (this.canvasTouches.size !== 2) return null;
    const it = this.canvasTouches.values();
    const a = it.next().value!;
    const b = it.next().value!;
    return Math.hypot(a.lastX - b.lastX, a.lastY - b.lastY);
  }

  /**
   * Produces a snapshot of current movement & edge-triggered action flags,
   * resetting edge triggers and accumulated camera deltas.
   */
  consumeStepInput(cameraYawRad: number): ControlInput {
    let kx = 0;
    let kz = 0;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) kx += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) kx -= 1;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) kz += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) kz -= 1;

    if (kx !== 0 && kz !== 0) {
      const inv = 1 / Math.SQRT2;
      kx *= inv;
      kz *= inv;
    }

    const moveX = Math.max(-1, Math.min(1, kx + this.joyX));
    const moveZ = Math.max(-1, Math.min(1, kz + this.joyY));

    const snapshot: ControlInput = {
      moveX,
      moveZ,
      jumpHeld: this.keys.has('Space') || this.touchJumpHeld,
      jumpJustPressed: this.jumpQueued,
      actionHeld: this.keys.has('KeyE') || this.mouseLeftHeld || this.touchActionHeld,
      actionJustPressed: this.actionQueued,
      enterExitJustPressed: this.enterExitQueued,
      resetJustPressed: this.resetQueued,
      bikeVariantJustPressed: this.bikeVariantQueued,
      cycleVehicleJustPressed: this.cycleVehicleQueued,
      selectVehicleId: this.selectVehicleId,
      pointerX: this.pointerX,
      pointerY: this.pointerY,
      hasPointer: this.hasPointer,
      tapTriggered: this.tapQueued,
      tapX: this.tapX,
      tapY: this.tapY,
      orbitDeltaX: this.orbitDeltaX,
      orbitDeltaY: this.orbitDeltaY,
      zoomDelta: this.zoomDelta,
      cameraYawRad,
    };

    this.jumpQueued = false;
    this.actionQueued = false;
    this.enterExitQueued = false;
    this.resetQueued = false;
    this.bikeVariantQueued = false;
    this.cycleVehicleQueued = false;
    this.selectVehicleId = null;
    this.tapQueued = false;
    this.orbitDeltaX = 0;
    this.orbitDeltaY = 0;
    this.zoomDelta = 0;

    return snapshot;
  }
}
