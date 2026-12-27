import type { Entity, Vec3 } from 'playcanvas';
import type { TerrainSurface, ProtectedFootprint } from '../world/terrainTypes';
import type { CollisionWorld, DynamicVehicleCollider } from '../world/collisionWorld';
import type { GroundContactDebugPoint } from './groundSuspension';
import type { LightMode, VehicleLightingState } from './vehicleLighting';

export type VehicleId = 'excavator' | 'haulTruck' | 'wheelLoader' | 'jeep' | 'dirtBike' | 'player';

export type BoardingState =
  | 'onFoot'
  | 'walkingToVehicle'
  | 'entering'
  | 'seated'
  | 'exiting';

export interface BoardingMountInfo {
  entryPos: Vec3;
  seatPos: Vec3;
  seatYawDeg: number;
  seatPitchDeg: number;
  seatRollDeg: number;
  pose: 'cab' | 'bike';
  seatNode: Entity;
}

export interface ControlInput {
  /** Strafe / steer input in [-1, 1] (+1 = right). */
  moveX: number;
  /** Throttle / forward input in [-1, 1] (+1 = forward). */
  moveZ: number;
  /** True while Space / Jump button is held. */
  jumpHeld: boolean;
  /** True while Space / Handbrake / mobile Drift button is held for Jeep drifting. */
  driftHeld?: boolean;
  /** True while Sprint (rebindable Shift) is held or mobile joystick is pushed past run threshold. */
  sprintHeld?: boolean;
  /** Edge-triggered jump press for the current fixed step. */
  jumpJustPressed: boolean;
  /** True while E / Dig button / primary pointer hold is active. */
  actionHeld: boolean;
  /** Edge-triggered E / Dig press. */
  actionJustPressed: boolean;
  /** Edge-triggered Left mouse click (or Mobile Dig) when starting a dig job. */
  digJustPressed?: boolean;
  /** Held Left mouse button / KeyE / Mobile Dig for hold-to-repeat digging. */
  digHeld?: boolean;
  /** Edge-triggered Right mouse click (<6px) / Mobile Drop for dropping or loading truck. */
  dropJustPressed?: boolean;
  /** Held Right mouse button (still) / Mobile Drop to finish pour cleanly. */
  dropHeld?: boolean;
  /** Edge-triggered Esc key to cancel active excavator job safely. */
  cancelJobJustPressed?: boolean;
  /** Screen coordinates captured at click/tap time. */
  clickScreenX?: number;
  clickScreenY?: number;
  /** True when click/tap originated from mouse (vs touch tap-to-lock). */
  isMouseClick?: boolean;
  /** Edge-triggered F / Enter-Exit vehicle press. */
  enterExitJustPressed: boolean;
  /** Edge-triggered R / Reset stuck vehicle press. */
  resetJustPressed: boolean;
  /** Edge-triggered C / Reset camera behind me press. */
  resetCameraJustPressed: boolean;
  /** Edge-triggered V / Toggle collider wireframe debug view. */
  debugCollidersJustPressed: boolean;
  /** Edge-triggered B / Toggle parking brake press. */
  parkingBrakeJustPressed: boolean;
  /** Edge-triggered H / Vehicle air horn press. */
  hornJustPressed?: boolean;
  /** Edge-triggered L / Toggle vehicle headlights. */
  headlightsJustPressed?: boolean;
  /** Held bucket/arm lift control [-1..1] (+1 PageUp/ArmUp, -1 PageDown/ArmDown). */
  bucketLiftHeld: number;
  /** Accumulated mouse-wheel bucket lift impulse (+ up, - down) when Shift+wheel is used. */
  bucketLiftDelta: number;
  /** Edge-triggered Q / Bike variant switch press. */
  bikeVariantJustPressed: boolean;
  /** Edge-triggered Tab / Switch vehicle press. */
  cycleVehicleJustPressed: boolean;
  /** Direct vehicle selection ('1'-'5') or null. */
  selectVehicleId: VehicleId | null;
  /** Screen coordinates for pointer/tap raycast. */
  pointerX: number;
  pointerY: number;
  hasPointer: boolean;
  /** True on a frame when user clicked/tapped the 3D canvas (not dragged). */
  tapTriggered: boolean;
  tapX: number;
  tapY: number;
  /** Accumulated camera orbit deltas in pixels since last read. */
  orbitDeltaX: number;
  orbitDeltaY: number;
  /** Accumulated camera zoom delta since last read. */
  zoomDelta: number;
  /** True while user is actively holding a mouse/touch orbit drag or pinch. */
  isOrbitDragging: boolean;
  /** Camera yaw in radians (used for camera-relative worker movement). */
  cameraYawRad: number;
}

export interface CameraTargetConfig {
  target: Vec3;
  distance: number;
  height: number;
  pitchDeg: number;
  fovBoost: number;
  speedPullback: number;
  /** World heading yaw in degrees (+Z = 0) of the target cab/vehicle/worker. */
  followYawDeg?: number;
  /** Signed forward velocity in m/s (negative when reversing). */
  signedSpeedMs?: number;
  /** Forward/reverse throttle input [-1..1]. */
  throttleInput?: number;
  /** Strafe/steer input [-1..1]. */
  steerInput?: number;
  /** Behavior mode for chase camera damping & feedback-loop prevention. */
  mode?: 'vehicle' | 'excavator' | 'player';
  /** True while Excavator automatic JCB cycle or vehicle boarding locks auto-follow. */
  freezeAutoFollow?: boolean;
  /** True when Excavator cab is actively rotating under user aim/steer. */
  isRotatingCab?: boolean;
  /** Active Jeep drift slip angle in degrees for slight camera lag feel. */
  driftSlipDeg?: number;
}

export interface VehicleHudState {
  id: VehicleId;
  label: string;
  speedKmh: number;
  loadPercent: number | null;
  loadLabel: string | null;
  hint: string;
  bikeVariantLabel?: string;
}

export interface VehicleSaveData {
  x: number;
  y: number;
  z: number;
  yaw: number;
  extra?: Record<string, number | string | boolean>;
}

/**
 * Shared contract implemented by every drivable vehicle and the on-foot worker.
 */
export interface IVehicle {
  readonly id: VehicleId;
  readonly label: string;
  getCollider(): ProtectedFootprint;
  getDynamicColliders(): readonly DynamicVehicleCollider[];
  getBoardingMountInfo?(terrain: TerrainSurface): BoardingMountInfo;
  enter(): void;
  exit(): void;
  resetUpright(terrain: TerrainSurface): void;
  fixedUpdate(
    dt: number,
    input: ControlInput,
    terrain: TerrainSurface,
    collision: CollisionWorld,
    otherColliders: readonly DynamicVehicleCollider[],
  ): void;
  /** Passive physics step when unoccupied (slope roll, water current, settling). */
  passiveUpdate?(
    dt: number,
    terrain: TerrainSurface,
    collision: CollisionWorld,
    otherColliders: readonly DynamicVehicleCollider[],
  ): void;
  /** Parking brake state if supported by this vehicle. */
  isParkingBrakeOn?(): boolean;
  toggleParkingBrake?(): boolean;
  /** World-space wheel / track contact points for debug visualization & ground tests. */
  getGroundContacts?(): readonly GroundContactDebugPoint[];
  /** Per-vehicle custom paint override (`null` = factory paint). */
  getPaintColor?(): string | null;
  setPaintColor?(hex: string | null): void;
  /** Per-vehicle headlight mode ('off' | 'dim' | 'bright'). */
  getLightMode?(): LightMode;
  setLightMode?(mode: LightMode): void;
  cycleLightMode?(): LightMode;
  /** World-space forward headlight beam origin, direction, and brake state. */
  getHeadlightPose?(): VehicleLightingState;
  updateLights?(mode: LightMode, isRealLightActive: boolean, ambientBeamStrength: number): void;
  /** Total vehicle/character operating mass in kg (curb weight + current dirt load). */
  getTotalMassKg?: () => number;
  /** Current horizontal world velocity in m/s (for pairwise momentum collisions). */
  getHorizontalVelocity?: () => { vx: number; vz: number };
  /** Separates horizontal overlap proportionally by inverse mass (prevents interpenetration). */
  applyDepenetration?: (dx: number, dz: number) => void;
  /** Applies horizontal momentum impulse from colliding vehicle (never launches skyward). */
  applyMomentumImpulse?: (
    dvx: number,
    dvz: number,
    impactSpeedMs: number,
    hitterMassKg: number,
  ) => void;
  updateVisuals(dt: number): void;
  getTransform(): { position: Vec3; yaw: number; speedKmh: number };
  getCameraConfig(): CameraTargetConfig;
  getHudState(): VehicleHudState;
  serialize(): VehicleSaveData;
  restore(data: VehicleSaveData): void;
}
