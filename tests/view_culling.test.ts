import { describe, expect, it } from 'vitest';
import { BoundingBox, Vec3 } from 'playcanvas';
import {
  createEmptyViewCullState,
  fitMatrixBatchBounds,
  isBoxInView,
  isShadowBoxNeeded,
  isSphereInView,
  syncEntityBoundsFromMatrices,
  updateViewCullState,
} from '../src/world/viewCulling';

describe('Step 1: View-based frustum + 15-degree margin culling', () => {
  it('keeps forward targets and +15° margin targets visible, and culls targets behind the camera', () => {
    const view = createEmptyViewCullState();
    const camPos = new Vec3(0, 8, 0);
    const camFwd = new Vec3(0, -0.1, 1).normalize();
    const sunDir = new Vec3(-0.6, -0.7, -0.35).normalize();

    // 54° vFov at 16:9 (1280x720) -> halfHorizFov ~ 41.8°, plus 15° margin -> ~56.8°
    updateViewCullState(view, camPos, camFwd, { fov: 54, farClip: 420 } as never, 1280, 720, sunDir, 58, 15);

    // 1. Directly ahead (z = +50) -> visible
    expect(isSphereInView(0, 2, 50, 2, view)).toBe(true);

    // 2. Inside 15° safety margin just beyond normal FOV edge (~49° off center at dist 60) -> visible (no pop-in!)
    const marginRad = (49 * Math.PI) / 180;
    expect(isSphereInView(Math.sin(marginRad) * 60, 2, Math.cos(marginRad) * 60, 1.5, view)).toBe(true);

    // 3. Strictly behind camera (z = -45) -> culled
    expect(isSphereInView(0, 2, -45, 3, view)).toBe(false);
    expect(isBoxInView(0, 4, -55, 8, 8, 8, view)).toBe(false);

    // 4. Steeper side (> 78° off forward at dist 70) -> culled
    expect(isSphereInView(68, 2, 10, 2, view)).toBe(false);

    // 5. Rotate camera 180° toward -Z -> previously behind objects now become visible, +Z objects now culled!
    updateViewCullState(view, camPos, new Vec3(0, -0.1, -1).normalize(), { fov: 54, farClip: 420 } as never, 1280, 720, sunDir, 58, 15);
    expect(isSphereInView(0, 2, -45, 3, view)).toBe(true);
    expect(isSphereInView(0, 2, 50, 2, view)).toBe(false);
  });

  it('keeps nearby shadow casters just outside the view while excluding distant off-screen ones', () => {
    const view = createEmptyViewCullState();
    const camPos = new Vec3(0, 8, 0);
    const camFwd = new Vec3(0, -0.1, 1).normalize();
    const sunDir = new Vec3(-0.6, -0.7, -0.35).normalize();

    updateViewCullState(view, camPos, camFwd, { fov: 54, farClip: 420 } as never, 1280, 720, sunDir, 58, 15);

    // Object just outside right edge within nearby shadow zone (~26m from shadow anchor)
    expect(isSphereInView(26, 4, 2, 2, view)).toBe(false);
    expect(isShadowBoxNeeded(26, 4, 2, 3, 5, 3, view)).toBe(true);

    // Very far object behind camera (dist = 140m >> shadowDistance 58m) -> NOT needed for shadows
    expect(isShadowBoxNeeded(0, 4, -140, 4, 6, 4, view)).toBe(false);
  });

  it('fits tight dynamic AABB around instanced matrix buffers', () => {
    const mats = new Float32Array(32);
    mats[12] = 10; mats[13] = 2; mats[14] = -6;
    mats[28] = 20; mats[29] = 8; mats[30] = 4;
    const box = new BoundingBox();
    fitMatrixBatchBounds(mats, 2, box, 2, 3);
    expect(box.center.x).toBeCloseTo(15, 4);
    expect(box.center.y).toBeCloseTo(5, 4);
    expect(box.center.z).toBeCloseTo(-1, 4);
    expect(box.halfExtents.x).toBeCloseTo(7, 4);
    expect(box.halfExtents.y).toBeCloseTo(6, 4);
    expect(box.halfExtents.z).toBeCloseTo(7, 4);
  });

  it('invokes entity.render.customAabb setter whenever instanced matrices move so PlayCanvas clones updated bounds', () => {
    // Mirrors PlayCanvas MeshInstance.setCustomAabb which clones the assigned BoundingBox
    let clonedAabb: BoundingBox | null = null;
    const renderComp = {
      get customAabb() {
        return clonedAabb;
      },
      set customAabb(value: BoundingBox | null) {
        clonedAabb = value ? new BoundingBox(value.center.clone(), value.halfExtents.clone()) : null;
      },
    };
    const fakeEntity = { render: renderComp } as never;
    const sharedBox = new BoundingBox(new Vec3(0, 8, 0), new Vec3(40, 20, 40));
    renderComp.customAabb = sharedBox;

    // Move instances far away to (-160, 16, -140) and (-140, 18, -120)
    const mats = new Float32Array(32);
    mats[12] = -160; mats[13] = 16; mats[14] = -140;
    mats[28] = -140; mats[29] = 18; mats[30] = -120;

    syncEntityBoundsFromMatrices(fakeEntity, mats, 2, sharedBox, 3, 4);

    expect(clonedAabb).not.toBeNull();
    expect(clonedAabb!.center.x).toBeCloseTo(-150, 4);
    expect(clonedAabb!.center.y).toBeCloseTo(17, 4);
    expect(clonedAabb!.center.z).toBeCloseTo(-130, 4);
    expect(clonedAabb!.halfExtents.x).toBeCloseTo(13, 4);
    expect(clonedAabb!.halfExtents.y).toBeCloseTo(5, 4);
    expect(clonedAabb!.halfExtents.z).toBeCloseTo(13, 4);
  });
});
