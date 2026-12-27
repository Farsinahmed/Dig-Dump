import type { ControlInput, VehicleId } from '../vehicles/types';
import { createDefaultKeyBindings, type KeyBindingsMap } from './keyBindings';

export interface TouchControlsDom {
  root: HTMLElement;
  joystickZone: HTMLElement;
  joystickKnob: HTMLElement;
  btnAction: HTMLButtonElement;
  btnDrop?: HTMLButtonElement;
  btnEnterExit: HTMLButtonElement;
  btnJump: HTMLButtonElement;
  btnReset: HTMLButtonElement;
  btnSwitch: HTMLButtonElement;
  btnResetCamera?: HTMLButtonElement;
  btnBikeVariant?: HTMLButtonElement;
  btnBrake?: HTMLButtonElement;
  btnHorn?: HTMLButtonElement;
  btnLights?: HTMLButtonElement;
  btnDrift?: HTMLButtonElement;
  btnArmUp?: HTMLButtonElement;
  btnArmDown?: HTMLButtonElement;
}

const TAP_MAX_DIST_PX = 10;
const TAP_MAX_MS = 250;
const RIGHT_CLICK_MAX_DRAG_PX = 6;
const RIGHT_HOLD_POUR_MS = 220;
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
  private keyBindings: KeyBindingsMap = createDefaultKeyBindings();
  private customKeyActionsPaused = false;

  private pointerX = 0;
  private pointerY = 0;
  private hasPointer = false;
  private mouseLeftHeld = false;
  private rightMousePointerId: number | null = null;
  private rightDownX = 0;
  private rightDownY = 0;
  private rightDownTimeMs = 0;
  private rightOrbitStarted = false;
  private rightHoldDropStarted = false;
  private middleMousePointerId: number | null = null;
  private leftMousePointerId: number | null = null;
  private leftDownX = 0;
  private leftDownY = 0;
  private leftOrbitStarted = false;
  private allowLeftDragOrbit = true;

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
  private touchDropHeld = false;
  private touchJumpHeld = false;
  private touchDriftHeld = false;
  private touchArmUpHeld = false;
  private touchArmDownHeld = false;
  private touchDom: TouchControlsDom | null = null;

  // Edge-triggered queues consumed per fixed step
  private jumpQueued = false;
  private actionQueued = false;
  private digQueued = false;
  private dropQueued = false;
  private cancelJobQueued = false;
  private clickScreenX = 0;
  private clickScreenY = 0;
  private clickWasMouse = false;
  private enterExitQueued = false;
  private resetQueued = false;
  private resetCameraQueued = false;
  private debugCollidersQueued = false;
  private parkingBrakeQueued = false;
  private hornQueued = false;
  private headlightsQueued = false;
  private bucketLiftDeltaQueued = 0;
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

  setAllowLeftDragOrbit(allow: boolean): void {
    this.allowLeftDragOrbit = allow;
  }

  setKeyBindings(bindings: KeyBindingsMap): void {
    this.keyBindings = { ...bindings };
  }

  getKeyBindings(): KeyBindingsMap {
    return { ...this.keyBindings };
  }

  setKeyActionsPaused(paused: boolean): void {
    this.customKeyActionsPaused = paused;
  }

  releaseAllInputs(): void {
    this.keys.clear();
    this.canvasTouches.clear();
    this.lastPinchDist = null;
    this.joystickPointerId = null;
    this.joyX = 0;
    this.joyY = 0;
    this.touchActionHeld = false;
    this.touchDropHeld = false;
    this.touchJumpHeld = false;
    this.touchDriftHeld = false;
    this.touchArmUpHeld = false;
    this.touchArmDownHeld = false;
    this.mouseLeftHeld = false;
    this.rightMousePointerId = null;
    this.middleMousePointerId = null;
    this.leftMousePointerId = null;
    if (this.touchDom) {
      this.touchDom.joystickKnob.style.transform = 'translate(0px, 0px)';
      this.touchDom.root.querySelectorAll('.pressed').forEach((el) => el.classList.remove('pressed'));
    }
  }

  isKeyHeld(code: string): boolean {
    return this.keys.has(code);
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
      if (held && !this.touchActionHeld) {
        this.actionQueued = true;
        this.digQueued = true;
      }
      this.touchActionHeld = held;
    });
    if (dom.btnDrop) {
      this.bindHoldButton(dom.btnDrop, (held) => {
        if (held && !this.touchDropHeld) {
          this.dropQueued = true;
        }
        this.touchDropHeld = held;
      });
    }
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
    if (dom.btnResetCamera) {
      this.bindTapButton(dom.btnResetCamera, () => {
        this.resetCameraQueued = true;
      });
    }
    if (dom.btnBikeVariant) {
      this.bindTapButton(dom.btnBikeVariant, () => {
        this.bikeVariantQueued = true;
      });
    }
    if (dom.btnBrake) {
      this.bindTapButton(dom.btnBrake, () => {
        this.parkingBrakeQueued = true;
      });
    }
    if (dom.btnHorn) {
      this.bindTapButton(dom.btnHorn, () => {
        this.hornQueued = true;
      });
    }
    if (dom.btnLights) {
      this.bindTapButton(dom.btnLights, () => {
        this.headlightsQueued = true;
      });
    }
    if (dom.btnArmUp) {
      this.bindHoldButton(dom.btnArmUp, (held) => {
        this.touchArmUpHeld = held;
      });
    }
    if (dom.btnArmDown) {
      this.bindHoldButton(dom.btnArmDown, (held) => {
        this.touchArmDownHeld = held;
      });
    }
    if (dom.btnDrift) {
      this.bindHoldButton(dom.btnDrift, (held) => {
        this.touchDriftHeld = held;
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
    let activeId: number | null = null;
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (activeId !== null) return;
      activeId = e.pointerId;
      btn.setPointerCapture?.(e.pointerId);
      btn.classList.add('pressed');
      onTap();
    });
    const release = (e: PointerEvent) => {
      if (e.pointerId !== activeId) return;
      activeId = null;
      btn.classList.remove('pressed');
    };
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', release);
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
      // Do not hijack keys while native modal dialog, full-map overlay, or settings rebind listener is open
      if (
        this.customKeyActionsPaused ||
        document.querySelector('dialog[open], .full-map-overlay.open, .settings-overlay.open')
      ) {
        return;
      }

      if (e.code === 'Tab') {
        e.preventDefault();
        if (!e.repeat) this.cycleVehicleQueued = true;
        return;
      }
      const b = this.keyBindings;
      if (
        e.code === b.jump ||
        e.code === 'Space' ||
        e.code === 'PageUp' ||
        e.code === 'PageDown'
      ) {
        if (e.code === b.jump || e.code === 'PageUp' || e.code === 'PageDown') {
          e.preventDefault();
        }
        if (e.code === b.jump && !e.repeat) this.jumpQueued = true;
      }
      if (!e.repeat) {
        if (e.code === 'KeyE') {
          this.actionQueued = true;
          this.digQueued = true;
        }
        if (e.code === 'Escape') this.cancelJobQueued = true;
        if (e.code === b.enterExit) this.enterExitQueued = true;
        if (e.code === b.resetVehicle) this.resetQueued = true;
        if (e.code === b.camReset) this.resetCameraQueued = true;
        if (e.code === 'KeyV') this.debugCollidersQueued = true;
        if (e.code === b.brake) this.parkingBrakeQueued = true;
        if (e.code === b.horn) this.hornQueued = true;
        if (e.code === b.lights) this.headlightsQueued = true;
        if (e.code === 'KeyQ') this.bikeVariantQueued = true;
        if (e.code === 'Digit1') this.selectVehicleId = 'excavator';
        if (e.code === 'Digit2') this.selectVehicleId = 'haulTruck';
        if (e.code === 'Digit3') this.selectVehicleId = 'dirtBike';
        if (e.code === 'Digit4') this.selectVehicleId = 'player';
        if (e.code === 'Digit5') this.selectVehicleId = 'wheelLoader';
        if (e.code === 'Digit6') this.selectVehicleId = 'jeep';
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
      this.touchDropHeld = false;
      this.touchJumpHeld = false;
      this.rightMousePointerId = null;
      this.rightOrbitStarted = false;
      this.rightHoldDropStarted = false;
      this.middleMousePointerId = null;
      this.leftMousePointerId = null;
      this.leftOrbitStarted = false;
      this.canvasTouches.clear();
      this.lastPinchDist = null;
    });
  }

  private bindCanvasPointerEvents(): void {
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    this.canvas.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'mouse' && this.leftMousePointerId === null && this.rightMousePointerId === null) {
        this.hasPointer = false;
      }
    });

    this.canvas.addEventListener('pointerdown', (e) => {
      if (document.activeElement instanceof HTMLElement && document.activeElement !== this.canvas) {
        document.activeElement.blur();
      }
      this.pointerX = e.clientX;
      this.pointerY = e.clientY;
      this.hasPointer = true;

      if (e.pointerType === 'mouse') {
        if (e.button === 2) {
          this.rightMousePointerId = e.pointerId;
          this.rightDownX = e.clientX;
          this.rightDownY = e.clientY;
          this.rightDownTimeMs = performance.now();
          this.rightOrbitStarted = false;
          this.rightHoldDropStarted = false;
          this.canvas.setPointerCapture(e.pointerId);
        } else if (e.button === 1) {
          e.preventDefault();
          this.middleMousePointerId = e.pointerId;
          this.canvas.setPointerCapture(e.pointerId);
        } else if (e.button === 0) {
          this.leftMousePointerId = e.pointerId;
          this.leftDownX = e.clientX;
          this.leftDownY = e.clientY;
          this.leftOrbitStarted = e.shiftKey || e.altKey;
          if (!this.leftOrbitStarted && !this.allowLeftDragOrbit) {
            this.mouseLeftHeld = true;
            this.actionQueued = true;
            this.digQueued = true;
            this.clickScreenX = e.clientX;
            this.clickScreenY = e.clientY;
            this.clickWasMouse = true;
            this.tapQueued = true;
            this.tapX = e.clientX;
            this.tapY = e.clientY;
          } else {
            this.canvas.setPointerCapture(e.pointerId);
          }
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
        if (e.pointerId === this.rightMousePointerId) {
          if (!this.rightOrbitStarted) {
            if (Math.hypot(e.clientX - this.rightDownX, e.clientY - this.rightDownY) >= RIGHT_CLICK_MAX_DRAG_PX) {
              this.rightOrbitStarted = true;
            }
          }
          if (this.rightOrbitStarted) {
            this.orbitDeltaX += e.movementX;
            this.orbitDeltaY += e.movementY;
          }
        } else if (
          e.pointerId === this.middleMousePointerId ||
          (e.buttons & 4) !== 0
        ) {
          this.orbitDeltaX += e.movementX;
          this.orbitDeltaY += e.movementY;
        } else if (
          e.pointerId === this.leftMousePointerId &&
          (this.allowLeftDragOrbit || e.shiftKey || e.altKey)
        ) {
          if (!this.leftOrbitStarted) {
            if (Math.hypot(e.clientX - this.leftDownX, e.clientY - this.leftDownY) >= 6) {
              this.leftOrbitStarted = true;
            }
          }
          if (this.leftOrbitStarted) {
            this.orbitDeltaX += e.movementX;
            this.orbitDeltaY += e.movementY;
          }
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
          const rDist = Math.hypot(e.clientX - this.rightDownX, e.clientY - this.rightDownY);
          if (!this.rightOrbitStarted && rDist < RIGHT_CLICK_MAX_DRAG_PX && !this.rightHoldDropStarted) {
            this.dropQueued = true;
            this.clickScreenX = e.clientX;
            this.clickScreenY = e.clientY;
            this.clickWasMouse = true;
          }
          this.rightMousePointerId = null;
          this.rightOrbitStarted = false;
          this.rightHoldDropStarted = false;
        }
        if (e.pointerId === this.middleMousePointerId) {
          this.middleMousePointerId = null;
        }
        if (e.pointerId === this.leftMousePointerId) {
          if (this.allowLeftDragOrbit && !this.leftOrbitStarted) {
            this.tapQueued = true;
            this.tapX = e.clientX;
            this.tapY = e.clientY;
            this.actionQueued = true;
            this.digQueued = true;
            this.clickScreenX = e.clientX;
            this.clickScreenY = e.clientY;
            this.clickWasMouse = true;
          }
          this.leftMousePointerId = null;
          this.leftOrbitStarted = false;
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
      // Tap (<10px travel & <250ms) locks target on touch without triggering work on excavator
      if (touch.travel < TAP_MAX_DIST_PX && netDist < TAP_MAX_DIST_PX && dtMs < TAP_MAX_MS) {
        this.pointerX = e.clientX;
        this.pointerY = e.clientY;
        this.hasPointer = true;
        this.tapQueued = true;
        this.tapX = e.clientX;
        this.tapY = e.clientY;
        this.clickScreenX = e.clientX;
        this.clickScreenY = e.clientY;
        this.clickWasMouse = false;
        if (this.allowLeftDragOrbit) {
          this.actionQueued = true;
        }
      }
    };

    this.canvas.addEventListener('pointerup', endCanvasPointer);
    this.canvas.addEventListener('pointercancel', endCanvasPointer);

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        if (e.shiftKey) {
          this.bucketLiftDeltaQueued += -Math.sign(e.deltaY) * Math.min(2.5, Math.max(0.5, Math.abs(e.deltaY) * 0.015));
        } else {
          this.zoomDelta += e.deltaY * 0.02;
        }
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
    const b = this.keyBindings;
    if (this.keys.has(b.moveRight) || this.keys.has('ArrowRight')) kx += 1;
    if (this.keys.has(b.moveLeft) || this.keys.has('ArrowLeft')) kx -= 1;
    if (this.keys.has(b.moveForward) || this.keys.has('ArrowUp')) kz += 1;
    if (this.keys.has(b.moveBack) || this.keys.has('ArrowDown')) kz -= 1;

    if (kx !== 0 && kz !== 0) {
      const inv = 1 / Math.SQRT2;
      kx *= inv;
      kz *= inv;
    }

    const moveX = Math.max(-1, Math.min(1, kx + this.joyX));
    const moveZ = Math.max(-1, Math.min(1, kz + this.joyY));
    const kbHasMove = kx !== 0 || kz !== 0;
    const kbSprint =
      this.keys.has(b.sprint) || (b.sprint === 'ShiftLeft' && this.keys.has('ShiftRight'));
    const joyMag = Math.hypot(this.joyX, this.joyY);
    const sprintHeld = kbHasMove ? kbSprint : joyMag >= 0.68 ? true : kbSprint;

    // If user holds right mouse stationary (<6px) past orbit threshold in Excavator mode, trigger Drop + pour hold
    if (
      !this.allowLeftDragOrbit &&
      this.rightMousePointerId !== null &&
      !this.rightOrbitStarted &&
      !this.rightHoldDropStarted &&
      performance.now() - this.rightDownTimeMs >= RIGHT_HOLD_POUR_MS
    ) {
      this.rightHoldDropStarted = true;
      this.dropQueued = true;
      this.clickScreenX = this.rightDownX;
      this.clickScreenY = this.rightDownY;
      this.clickWasMouse = true;
    }

    const touchOrbitActive =
      this.canvasTouches.size >= 2 ||
      (this.canvasTouches.size === 1 &&
        (this.canvasTouches.values().next().value?.travel ?? 0) >= TAP_MAX_DIST_PX);
    const isOrbitDragging =
      (this.rightMousePointerId !== null && this.rightOrbitStarted) ||
      this.middleMousePointerId !== null ||
      this.leftOrbitStarted ||
      touchOrbitActive;

    let bucketLiftHeld = 0;
    if (this.keys.has('PageUp') || this.touchArmUpHeld) bucketLiftHeld += 1;
    if (this.keys.has('PageDown') || this.touchArmDownHeld) bucketLiftHeld -= 1;

    const rightMouseStationaryHeld =
      !this.allowLeftDragOrbit &&
      this.rightMousePointerId !== null &&
      !this.rightOrbitStarted &&
      this.rightHoldDropStarted;

    const snapshot: ControlInput = {
      moveX,
      moveZ,
      jumpHeld: this.keys.has(b.jump) || this.touchJumpHeld,
      driftHeld: this.keys.has(b.jump) || this.keys.has('Space') || this.touchDriftHeld,
      sprintHeld,
      jumpJustPressed: this.jumpQueued,
      actionHeld: this.keys.has('KeyE') || this.mouseLeftHeld || this.touchActionHeld,
      actionJustPressed: this.actionQueued,
      digJustPressed: this.digQueued,
      digHeld: this.keys.has('KeyE') || this.mouseLeftHeld || this.touchActionHeld,
      dropJustPressed: this.dropQueued,
      dropHeld: this.touchDropHeld || rightMouseStationaryHeld,
      cancelJobJustPressed: this.cancelJobQueued,
      clickScreenX: this.clickScreenX,
      clickScreenY: this.clickScreenY,
      isMouseClick: this.clickWasMouse,
      enterExitJustPressed: this.enterExitQueued,
      resetJustPressed: this.resetQueued,
      resetCameraJustPressed: this.resetCameraQueued,
      debugCollidersJustPressed: this.debugCollidersQueued,
      parkingBrakeJustPressed: this.parkingBrakeQueued,
      hornJustPressed: this.hornQueued,
      headlightsJustPressed: this.headlightsQueued,
      bucketLiftHeld,
      bucketLiftDelta: this.bucketLiftDeltaQueued,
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
      isOrbitDragging,
      cameraYawRad,
    };

    this.jumpQueued = false;
    this.actionQueued = false;
    this.digQueued = false;
    this.dropQueued = false;
    this.cancelJobQueued = false;
    this.enterExitQueued = false;
    this.resetQueued = false;
    this.resetCameraQueued = false;
    this.debugCollidersQueued = false;
    this.parkingBrakeQueued = false;
    this.hornQueued = false;
    this.headlightsQueued = false;
    this.bucketLiftDeltaQueued = 0;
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
