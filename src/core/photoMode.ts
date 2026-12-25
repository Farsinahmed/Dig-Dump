import { Entity, Vec3 } from 'playcanvas';
import type { TerrainSurface } from '../world/terrainTypes';
import type { RainGrade } from '../world/weatherSystem';
import { clampCameraToBounds } from './photoMath';

export type PhotoFilterId = 'none' | 'warmGold' | 'crispNoon' | 'vintage' | 'coolMist' | 'vivid';

export const PHOTO_FILTER_CSS: Record<PhotoFilterId, string> = {
  none: 'none',
  warmGold: 'sepia(0.22) saturate(1.22) brightness(1.04)',
  crispNoon: 'contrast(1.1) saturate(1.15) brightness(1.05)',
  vintage: 'sepia(0.42) contrast(0.96) saturate(0.88)',
  coolMist: 'hue-rotate(12deg) saturate(0.88) brightness(1.03)',
  vivid: 'contrast(1.18) saturate(1.32)',
};

export interface PhotoSnapshot {
  camPos: Vec3;
  camYawDeg: number;
  camPitchDeg: number;
  fov: number;
  timeOfDay: number;
  weatherOverride: 'auto' | RainGrade;
  morningFogOverride: number | null;
}

export interface PhotoSettings {
  timeOfDay: number;
  rain: RainGrade;
  fog: number;
  fov: number;
  dof: number;
  filter: PhotoFilterId;
}

const MAX_PHOTO_RADIUS_M = 95;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * Free-camera & snapshot controller for Photo Mode (`P` / mobile `Photo (P)` button).
 * Pauses game simulation, hides main HUD, clamps camera within 95m and above terrain,
 * allows live time/rain/fog/FOV/DoF/filter tuning, and cleanly restores prior state on exit.
 */
export class PhotoModeController {
  private active = false;
  private saved: PhotoSnapshot | null = null;
  private settings: PhotoSettings = {
    timeOfDay: 0.39,
    rain: 'clear',
    fog: 0,
    fov: 54,
    dof: 0,
    filter: 'none',
  };

  private readonly freePos = new Vec3();
  private readonly anchorPos = new Vec3();
  private freeYawDeg = 0;
  private freePitchDeg = -12;

  isActive(): boolean {
    return this.active;
  }

  getSettings(): PhotoSettings {
    return { ...this.settings };
  }

  getFreePos(): Vec3 {
    return this.freePos;
  }

  updateSettings(partial: Partial<PhotoSettings>): void {
    Object.assign(this.settings, partial);
  }

  enter(
    camEntity: Entity,
    anchor: Vec3,
    camYawDeg: number,
    camPitchDeg: number,
    timeOfDay: number,
    rain: RainGrade,
    fog: number,
    weatherOverride: 'auto' | RainGrade,
    morningFogOverride: number | null,
  ): void {
    if (this.active) return;
    this.active = true;
    const fov = camEntity.camera?.fov ?? 54;
    this.saved = {
      camPos: camEntity.getPosition().clone(),
      camYawDeg,
      camPitchDeg,
      fov,
      timeOfDay,
      weatherOverride,
      morningFogOverride,
    };

    this.anchorPos.copy(anchor);
    this.freePos.copy(this.saved.camPos);
    // Convert chase orbit angles into free-look Euler angles
    const eul = camEntity.getEulerAngles();
    this.freeYawDeg = eul.y;
    this.freePitchDeg = clamp(eul.x, -68, 68);

    this.settings = {
      timeOfDay,
      rain,
      fog,
      fov,
      dof: 0,
      filter: 'none',
    };
  }

  exit(camEntity: Entity): PhotoSnapshot | null {
    if (!this.active) return null;
    this.active = false;
    const snap = this.saved;
    this.saved = null;
    if (snap) {
      camEntity.setPosition(snap.camPos);
      if (camEntity.camera) camEntity.camera.fov = snap.fov;
    }
    return snap;
  }

  stepFreeCamera(
    dt: number,
    camEntity: Entity,
    terrain: TerrainSurface,
    moveX: number,
    moveZ: number,
    vertMove: number,
    orbitDeltaX: number,
    orbitDeltaY: number,
    zoomDelta: number,
  ): void {
    if (!this.active) return;

    this.freeYawDeg -= orbitDeltaX * 0.28;
    this.freePitchDeg = clamp(this.freePitchDeg - orbitDeltaY * 0.22, -68, 68);

    if (Math.abs(zoomDelta) > 0.001) {
      this.settings.fov = clamp(this.settings.fov + zoomDelta * 1.4, 28, 86);
    }

    const yawRad = (this.freeYawDeg * Math.PI) / 180;
    const fwdX = -Math.sin(yawRad);
    const fwdZ = -Math.cos(yawRad);
    const rightX = Math.cos(yawRad);
    const rightZ = -Math.sin(yawRad);

    const speed = 22 * dt;
    this.freePos.x += (fwdX * moveZ + rightX * moveX) * speed;
    this.freePos.z += (fwdZ * moveZ + rightZ * moveX) * speed;
    this.freePos.y += vertMove * 14 * dt;

    const clamped = clampCameraToBounds(
      this.freePos.x,
      this.freePos.y,
      this.freePos.z,
      this.anchorPos.x,
      this.anchorPos.z,
      MAX_PHOTO_RADIUS_M,
      terrain,
    );
    this.freePos.set(clamped.x, clamped.y, clamped.z);

    camEntity.setPosition(this.freePos);
    camEntity.setEulerAngles(this.freePitchDeg, this.freeYawDeg, 0);
    if (camEntity.camera) {
      camEntity.camera.fov = this.settings.fov;
    }
  }
}

/**
 * Composites the live WebGL canvas + active color filter into an offscreen 2D canvas
 * and triggers PNG download or Android Web Share sheet.
 */
export async function exportCanvasSnapshotPng(
  glCanvas: HTMLCanvasElement,
  filterCss: string,
  dofStrength: number,
): Promise<'shared' | 'downloaded'> {
  const outCanvas = document.createElement('canvas');
  outCanvas.width = glCanvas.width;
  outCanvas.height = glCanvas.height;
  const ctx = outCanvas.getContext('2d');
  if (ctx) {
    ctx.filter = filterCss === 'none' ? 'none' : filterCss;
    ctx.drawImage(glCanvas, 0, 0);
    ctx.filter = 'none';
    if (dofStrength > 0.05) {
      // Soft edge bokeh framing in saved PNG matching on-screen DoF feel
      const rOuter = Math.hypot(outCanvas.width, outCanvas.height) * 0.55;
      const grad = ctx.createRadialGradient(
        outCanvas.width * 0.5,
        outCanvas.height * 0.5,
        rOuter * 0.34,
        outCanvas.width * 0.5,
        outCanvas.height * 0.5,
        rOuter,
      );
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, `rgba(18, 22, 26, ${clamp(dofStrength * 0.28, 0, 0.32)})`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, outCanvas.width, outCanvas.height);
    }
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    outCanvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error('Canvas toBlob failed'));
    }, 'image/png');
  });

  const fileName = `forest-quarry-${Date.now()}.png`;
  const nav = navigator as Navigator & {
    canShare?: (data: ShareData) => boolean;
  };
  if (typeof File !== 'undefined' && nav.share && nav.canShare) {
    const file = new File([blob], fileName, { type: 'image/png' });
    if (nav.canShare({ files: [file] })) {
      try {
        await nav.share({ files: [file], title: 'Forest & Quarry Snapshot' });
        return 'shared';
      } catch {
        // User canceled share sheet -> fall back to download
      }
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  return 'downloaded';
}
