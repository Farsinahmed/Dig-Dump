import { Entity, Vec3 } from 'playcanvas';
import type { TerrainField } from '../world/terrain';
import type { CameraTargetConfig } from '../vehicles/types';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * Low chase camera with smooth target follow, right-drag / touch-drag orbit,
 * scroll/pinch zoom, speed FOV + pull-back scaling, and terrain clearance clamping.
 */
export class CameraController {
  readonly entity: Entity;
  private yawDeg = 180;
  private pitchDeg = 16;
  private userDistanceOffset = 0;
  private currentFov = 54;
  private currentDist = 8.5;
  private readonly smoothedTarget = new Vec3();
  private initialized = false;

  constructor(cameraEntity: Entity) {
    this.entity = cameraEntity;
  }

  getYawRad(): number {
    return (this.yawDeg * Math.PI) / 180;
  }

  applyUserLook(orbitDeltaX: number, orbitDeltaY: number, zoomDelta: number): void {
    if (orbitDeltaX !== 0 || orbitDeltaY !== 0) {
      this.yawDeg -= orbitDeltaX * 0.34;
      this.pitchDeg = clamp(this.pitchDeg + orbitDeltaY * 0.24, 6, 58);
    }
    if (zoomDelta !== 0) {
      this.userDistanceOffset = clamp(this.userDistanceOffset + zoomDelta * 0.65, -3.5, 16);
    }
  }

  update(dt: number, config: CameraTargetConfig, terrain: TerrainField, speedKmh: number): void {
    const smooth = 1 - Math.exp(-10 * dt);
    if (!this.initialized) {
      this.smoothedTarget.copy(config.target);
      this.pitchDeg = config.pitchDeg;
      this.currentDist = config.distance;
      this.initialized = true;
    } else {
      this.smoothedTarget.lerp(this.smoothedTarget, config.target, smooth);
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

    let camX = this.smoothedTarget.x + Math.sin(yawRad) * horiz;
    let camZ = this.smoothedTarget.z + Math.cos(yawRad) * horiz;
    camX = clamp(camX, -57.5, 57.5);
    camZ = clamp(camZ, -57.5, 57.5);

    const groundAtCam = terrain.sampleHeight(camX, camZ) + 1.15;
    const desiredY = this.smoothedTarget.y + config.height + Math.sin(pitchRad) * this.currentDist;
    const camY = Math.max(groundAtCam, desiredY);

    this.entity.setPosition(camX, camY, camZ);
    this.entity.lookAt(
      this.smoothedTarget.x,
      this.smoothedTarget.y + config.height * 0.55,
      this.smoothedTarget.z,
    );
  }
}
