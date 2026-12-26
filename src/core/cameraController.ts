import { Entity, Vec3 } from 'playcanvas';
import type { TerrainSurface } from '../world/terrainTypes';
import type { CollisionWorld, DynamicVehicleCollider } from '../world/collisionWorld';
import type { CameraTargetConfig } from '../vehicles/types';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/** Wraps any angle in degrees into `[-180, 180)`. */
export function wrapAngleDeg(deg: number): number {
  return ((((deg % 360) + 540) % 360) - 180);
}

/**
 * Low chase camera with shortest-angle auto-follow, 1-second continuous-reverse
 * swing, on-foot anti-feedback-loop damping, Excavator JCB-cycle hold,
 * 2-second manual orbit pause, `C`/button reset, and terrain/obstacle clipping.
 */
export class CameraController {
  readonly entity: Entity;
  private yawDeg = 180;
  private pitchDeg = 16;
  private userDistanceOffset = 0;
  private currentFov = 54;
  private currentDist = 8.5;
  private clipDistRatio = 1.0;

  private readonly smoothedTarget = new Vec3();
  private initialized = false;

  // Manual orbit pause & state timers
  private isUserDragging = false;
  private manualPauseTimer = 0;
  private reverseHoldTimer = 0;
  private reverseViewActive = false;
  private resetBlendTimer = 0;
  private targetResetPitchDeg = 16;

  constructor(cameraEntity: Entity) {
    this.entity = cameraEntity;
  }

  getYawDeg(): number {
    return this.yawDeg;
  }

  getPitchDeg(): number {
    return this.pitchDeg;
  }

  getYawRad(): number {
    return (this.yawDeg * Math.PI) / 180;
  }

  isReverseCameraActive(): boolean {
    return this.reverseViewActive;
  }

  isAutoFollowPaused(): boolean {
    return this.manualPauseTimer > 0;
  }

  resetVehicleState(): void {
    this.reverseHoldTimer = 0;
    this.reverseViewActive = false;
    this.resetBlendTimer = 0.42;
  }

  /** Resets the camera smoothly behind the active target's heading (`C` / mobile `Cam`). */
  resetBehindTarget(followYawDeg?: number, defaultPitchDeg?: number): void {
    this.manualPauseTimer = 0;
    this.reverseHoldTimer = 0;
    this.reverseViewActive = false;
    this.userDistanceOffset = 0;
    this.resetBlendTimer = 0.45;
    if (defaultPitchDeg !== undefined) {
      this.targetResetPitchDeg = defaultPitchDeg;
    }
    if (followYawDeg !== undefined && !this.initialized) {
      this.yawDeg = wrapAngleDeg(followYawDeg + 180);
    }
  }

  applyUserLook(
    orbitDeltaX: number,
    orbitDeltaY: number,
    zoomDelta: number,
    isOrbitDragging = false,
  ): void {
    this.isUserDragging = isOrbitDragging;
    if (isOrbitDragging || Math.abs(orbitDeltaX) > 0.01 || Math.abs(orbitDeltaY) > 0.01) {
      this.manualPauseTimer = 2.0;
      this.resetBlendTimer = 0;
    }
    if (orbitDeltaX !== 0 || orbitDeltaY !== 0) {
      this.yawDeg = wrapAngleDeg(this.yawDeg - orbitDeltaX * 0.34);
      this.pitchDeg = clamp(this.pitchDeg + orbitDeltaY * 0.24, 6, 58);
    }
    if (zoomDelta !== 0) {
      this.userDistanceOffset = clamp(this.userDistanceOffset + zoomDelta * 0.65, -3.5, 16);
    }
  }

  update(
    dt: number,
    config: CameraTargetConfig,
    terrain: TerrainSurface,
    speedKmh: number,
    collision?: CollisionWorld,
    dynamicColliders?: readonly DynamicVehicleCollider[],
    selfId?: string,
  ): void {
    const smooth = 1 - Math.exp(-10 * dt);
    if (!this.initialized) {
      this.smoothedTarget.copy(config.target);
      this.pitchDeg = config.pitchDeg;
      this.targetResetPitchDeg = config.pitchDeg;
      this.currentDist = config.distance;
      if (config.followYawDeg !== undefined) {
        this.yawDeg = wrapAngleDeg(config.followYawDeg + 180);
      }
      this.initialized = true;
    } else {
      this.smoothedTarget.lerp(this.smoothedTarget, config.target, smooth);
    }

    // Countdown 2s orbit pause only AFTER the user releases mouse/touch drag
    if (this.isUserDragging) {
      this.manualPauseTimer = 2.0;
    } else if (this.manualPauseTimer > 0) {
      this.manualPauseTimer = Math.max(0, this.manualPauseTimer - dt);
    }

    if (this.resetBlendTimer > 0) {
      this.resetBlendTimer = Math.max(0, this.resetBlendTimer - dt);
      this.pitchDeg += (this.targetResetPitchDeg - this.pitchDeg) * (1 - Math.exp(-10 * dt));
    }

    // Auto-follow chase yaw update (shortest-angle damping)
    const followYawDeg = config.followYawDeg;
    if (followYawDeg !== undefined && !config.freezeAutoFollow) {
      const mode = config.mode ?? 'vehicle';
      const signedSpeed = config.signedSpeedMs ?? speedKmh / 3.6;
      const throttle = config.throttleInput ?? 0;
      const steer = config.steerInput ?? 0;

      if (mode === 'player') {
        // On-foot worker: move gradually behind head only when walking generally away from camera;
        // ZERO rotation while walking toward camera, WEAK rotation while strafing.
        const camLookYaw = wrapAngleDeg(this.yawDeg + 180);
        const relDeg = wrapAngleDeg(followYawDeg - camLookYaw);
        const forwardDot = Math.cos((relDeg * Math.PI) / 180);
        const behindYaw = wrapAngleDeg(followYawDeg + 180);

        let playerRate = 0;
        if (this.resetBlendTimer > 0) {
          playerRate = 13.5;
        } else if (this.manualPauseTimer <= 0 && Math.abs(signedSpeed) > 0.75) {
          const walkingTowardCam = throttle < -0.12 || forwardDot < -0.15;
          if (!walkingTowardCam) {
            const absSteer = Math.abs(steer);
            const absThrottle = Math.abs(throttle);
            if (absSteer > 0.2 && absThrottle < 0.35) {
              // Pure/mostly strafing: weak auto-follow avoids circular feedback loop
              playerRate = 0.42;
            } else if (absSteer > 0.2 && throttle >= 0.35) {
              playerRate = 0.9 * clamp((forwardDot + 0.2) / 1.2, 0.25, 1.0);
            } else {
              playerRate = 2.0 * clamp((forwardDot + 0.1) / 1.1, 0.15, 1.0);
            }
          }
        }

        if (playerRate > 0) {
          const diff = wrapAngleDeg(behindYaw - this.yawDeg);
          this.yawDeg = wrapAngleDeg(this.yawDeg + diff * (1 - Math.exp(-playerRate * dt)));
        }
      } else {
        // Vehicles & Excavator: ~1s continuous reverse swings camera to direction of travel
        const isReversing =
          signedSpeed < -0.45 || (throttle < -0.15 && signedSpeed < -0.08);
        if (isReversing) {
          this.reverseHoldTimer += dt;
          if (this.reverseHoldTimer >= 1.0) {
            this.reverseViewActive = true;
          }
        } else {
          this.reverseHoldTimer = 0;
          if (signedSpeed > 0.5 || throttle > 0.12) {
            this.reverseViewActive = false;
          }
        }

        const driftSlip = config.driftSlipDeg ?? 0;
        const desiredYaw = wrapAngleDeg(
          (this.reverseViewActive ? followYawDeg : followYawDeg + 180) + driftSlip * 0.28,
        );

        let chaseRate = 0;
        const moving =
          Math.abs(signedSpeed) > 0.25 ||
          Math.abs(throttle) > 0.08 ||
          (mode === 'excavator' && Boolean(config.isRotatingCab));

        if (this.resetBlendTimer > 0) {
          chaseRate = 13.5;
        } else if (this.manualPauseTimer <= 0 && moving) {
          const baseRate = mode === 'excavator' ? 4.4 : 5.6;
          chaseRate = Math.abs(driftSlip) > 4 ? baseRate * 0.46 : baseRate;
        }

        if (chaseRate > 0) {
          let diff = wrapAngleDeg(desiredYaw - this.yawDeg);
          // Symmetrically break exact 180° reverse flip using current steer direction
          if (Math.abs(Math.abs(diff) - 180) < 0.7) {
            diff = (steer >= 0 ? 1 : -1) * 179.2;
          }
          this.yawDeg = wrapAngleDeg(this.yawDeg + diff * (1 - Math.exp(-chaseRate * dt)));
        }
      }
    }

    const speedNorm = clamp(speedKmh / 45, 0, 1);
    const desiredDist = clamp(
      config.distance + this.userDistanceOffset + config.speedPullback * speedNorm,
      4.2,
      36,
    );
    this.currentDist += (desiredDist - this.currentDist) * (1 - Math.exp(-7 * dt));

    const desiredFov = 54 + config.fovBoost * speedNorm;
    this.currentFov += (desiredFov - this.currentFov) * (1 - Math.exp(-6 * dt));
    if (this.entity.camera) {
      this.entity.camera.fov = this.currentFov;
    }

    const yawRad = this.getYawRad();
    const pitchRad = (this.pitchDeg * Math.PI) / 180;
    const horiz = Math.cos(pitchRad) * this.currentDist;

    const focusX = this.smoothedTarget.x;
    const focusY = this.smoothedTarget.y + config.height * 0.55;
    const focusZ = this.smoothedTarget.z;

    const maxBound = terrain.halfSize - 2.5;
    const rawCamX = clamp(focusX + Math.sin(yawRad) * horiz, -maxBound, maxBound);
    const rawCamZ = clamp(focusZ + Math.cos(yawRad) * horiz, -maxBound, maxBound);
    const rawCamY = this.smoothedTarget.y + config.height + Math.sin(pitchRad) * this.currentDist;

    // Prevent camera from clipping through terrain ridges, canyon walls/trees, or other vehicles
    let targetRatio = 1.0;
    if (collision) {
      targetRatio = collision.sampleCameraRayClearT(
        focusX,
        focusY,
        focusZ,
        rawCamX,
        rawCamY,
        rawCamZ,
        terrain,
        dynamicColliders,
        selfId,
      );
    }
    const clipRate = targetRatio < this.clipDistRatio ? 18 : 6;
    this.clipDistRatio += (targetRatio - this.clipDistRatio) * (1 - Math.exp(-clipRate * dt));

    const camX = focusX + (rawCamX - focusX) * this.clipDistRatio;
    const camZ = focusZ + (rawCamZ - focusZ) * this.clipDistRatio;
    const groundAtCam = terrain.sampleHeight(camX, camZ) + 1.05;
    const camY = Math.max(groundAtCam, focusY + (rawCamY - focusY) * this.clipDistRatio);

    this.entity.setPosition(camX, camY, camZ);
    this.entity.lookAt(focusX, focusY, focusZ);
  }
}
