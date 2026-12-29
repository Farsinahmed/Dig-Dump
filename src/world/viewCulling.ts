import { BoundingBox, CameraComponent, Entity, Vec3 } from 'playcanvas';

const DEG2RAD = Math.PI / 180;

export interface FrustumPlane {
  nx: number;
  ny: number;
  nz: number;
}

export interface ViewCullState {
  camX: number;
  camY: number;
  camZ: number;
  fwdX: number;
  fwdY: number;
  fwdZ: number;
  rightX: number;
  rightY: number;
  rightZ: number;
  upX: number;
  upY: number;
  upZ: number;
  horizFwdX: number;
  horizFwdZ: number;
  horizFwdLen: number;
  halfVertFovRad: number;
  halfHorizFovRad: number;
  halfDiagFovRad: number;
  marginRad: number;
  farClip: number;
  shadowDistance: number;
  shadowAnchorX: number;
  shadowAnchorZ: number;
  sunToGroundX: number;
  sunToGroundZ: number;
  /** 4 side frustum plane inward normals passing through camera origin (Left+margin, Right+margin, Bottom+margin, Top+margin). */
  leftPlane: FrustumPlane;
  rightPlane: FrustumPlane;
  bottomPlane: FrustumPlane;
  topPlane: FrustumPlane;
}

function makePlane(nx = 0, ny = 0, nz = 1): FrustumPlane {
  return { nx, ny, nz };
}

export function createEmptyViewCullState(): ViewCullState {
  return {
    camX: 0,
    camY: 10,
    camZ: 0,
    fwdX: 0,
    fwdY: 0,
    fwdZ: 1,
    rightX: -1,
    rightY: 0,
    rightZ: 0,
    upX: 0,
    upY: 1,
    upZ: 0,
    horizFwdX: 0,
    horizFwdZ: 1,
    horizFwdLen: 1,
    halfVertFovRad: (27 * Math.PI) / 180,
    halfHorizFovRad: (42 * Math.PI) / 180,
    halfDiagFovRad: (48 * Math.PI) / 180,
    marginRad: 15 * DEG2RAD,
    farClip: 480,
    shadowDistance: 58,
    shadowAnchorX: 0,
    shadowAnchorZ: 20,
    sunToGroundX: 0.6,
    sunToGroundZ: 0.5,
    leftPlane: makePlane(0.7, 0, 0.7),
    rightPlane: makePlane(-0.7, 0, 0.7),
    bottomPlane: makePlane(0, 0.8, 0.6),
    topPlane: makePlane(0, -0.8, 0.6),
  };
}

function buildSidePlane(
  out: FrustumPlane,
  fx: number,
  fy: number,
  fz: number,
  ax: number,
  ay: number,
  az: number,
  halfAngleRad: number,
): void {
  // Plane inward normal pointing into view frustum: sin(a)*fwd + cos(a)*axis
  const c = Math.cos(halfAngleRad);
  const s = Math.sin(halfAngleRad);
  const nx = fx * s + ax * c;
  const ny = fy * s + ay * c;
  const nz = fz * s + az * c;
  const len = Math.hypot(nx, ny, nz) || 1;
  out.nx = nx / len;
  out.ny = ny / len;
  out.nz = nz / len;
}

/**
 * Computes exact 3D camera frustum planes expanded by +15° horizontal margin (and +8° vertical margin)
 * so nothing behind the camera renders while fast turns never pop in, plus nearby shadow anchor.
 */
export function updateViewCullState(
  out: ViewCullState,
  camPos: Vec3,
  camFwd: Vec3,
  camera: CameraComponent | null | undefined,
  viewportWidth: number,
  viewportHeight: number,
  sunDir: Vec3 | null | undefined,
  shadowDistance = 58,
  marginDeg = 15,
): ViewCullState {
  const fLen = Math.hypot(camFwd.x, camFwd.y, camFwd.z) || 1;
  const fx = camFwd.x / fLen;
  const fy = camFwd.y / fLen;
  const fz = camFwd.z / fLen;

  out.camX = camPos.x;
  out.camY = camPos.y;
  out.camZ = camPos.z;
  out.fwdX = fx;
  out.fwdY = fy;
  out.fwdZ = fz;

  // Compute orthonormal camera Right = fwd x worldUp, Up = Right x fwd
  let rx = -fz;
  let ry = 0;
  let rz = fx;
  let rLen = Math.hypot(rx, ry, rz);
  if (rLen < 1e-4) {
    rx = 1;
    ry = 0;
    rz = 0;
    rLen = 1;
  }
  rx /= rLen;
  ry /= rLen;
  rz /= rLen;
  const ux = ry * fz - rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy - ry * fx;

  out.rightX = rx;
  out.rightY = ry;
  out.rightZ = rz;
  out.upX = ux;
  out.upY = uy;
  out.upZ = uz;

  const hLen = Math.hypot(fx, fz);
  out.horizFwdLen = hLen;
  if (hLen > 1e-4) {
    out.horizFwdX = fx / hLen;
    out.horizFwdZ = fz / hLen;
  } else {
    out.horizFwdX = 0;
    out.horizFwdZ = 1;
  }

  const aspect = viewportHeight > 0 ? Math.max(0.45, viewportWidth / viewportHeight) : 16 / 9;
  const vFovDeg = camera?.fov ?? 54;
  const tanHalfV = Math.tan(vFovDeg * 0.5 * DEG2RAD);
  const tanHalfH = tanHalfV * aspect;
  const tanHalfDiag = Math.hypot(tanHalfV, tanHalfH);

  out.halfVertFovRad = Math.atan(tanHalfV);
  out.halfHorizFovRad = Math.atan(tanHalfH);
  out.halfDiagFovRad = Math.atan(tanHalfDiag);
  out.marginRad = Math.max(0, marginDeg) * DEG2RAD;
  out.farClip = camera?.farClip ?? 480;
  out.shadowDistance = shadowDistance;

  const hHalfAngle = Math.min(Math.PI * 0.48, out.halfHorizFovRad + out.marginRad);
  const vHalfAngle = Math.min(Math.PI * 0.48, out.halfVertFovRad + Math.min(out.marginRad * 0.65, 10 * DEG2RAD));

  buildSidePlane(out.leftPlane, fx, fy, fz, rx, ry, rz, hHalfAngle);
  buildSidePlane(out.rightPlane, fx, fy, fz, -rx, -ry, -rz, hHalfAngle);
  buildSidePlane(out.bottomPlane, fx, fy, fz, ux, uy, uz, vHalfAngle);
  buildSidePlane(out.topPlane, fx, fy, fz, -ux, -uy, -uz, vHalfAngle);

  const forwardBias = Math.min(shadowDistance * 0.42, 22);
  out.shadowAnchorX = out.camX + out.horizFwdX * forwardBias;
  out.shadowAnchorZ = out.camZ + out.horizFwdZ * forwardBias;

  if (sunDir) {
    const sLen = Math.hypot(sunDir.x, sunDir.z) || 1;
    out.sunToGroundX = sunDir.x / sLen;
    out.sunToGroundZ = sunDir.z / sLen;
  }
  return out;
}

function sphereInsidePlane(
  dx: number,
  dy: number,
  dz: number,
  radius: number,
  p: FrustumPlane,
  extraSlack = 0,
): boolean {
  return dx * p.nx + dy * p.ny + dz * p.nz >= -(radius + extraSlack);
}

/**
 * Exact sphere test against camera +15° expanded frustum planes (culls behind & far outside view).
 */
export function isSphereInView(
  x: number,
  y: number,
  z: number,
  radius: number,
  view: ViewCullState,
  extraMarginRad = 0,
): boolean {
  const dx = x - view.camX;
  const dy = y - view.camY;
  const dz = z - view.camZ;
  const distSq = dx * dx + dy * dy + dz * dz;
  const maxD = view.farClip + radius;
  if (distSq > maxD * maxD) return false;

  // Immediate player/vehicle safety bubble around camera
  if (distSq <= (4.5 + radius) * (4.5 + radius)) return true;

  // Must not be behind near plane (beyond sphere radius)
  const fwdDist = dx * view.fwdX + dy * view.fwdY + dz * view.fwdZ;
  if (fwdDist < -(radius + 1.5)) return false;

  const extra = extraMarginRad > 0 ? Math.sqrt(distSq) * extraMarginRad : 0;
  return (
    sphereInsidePlane(dx, dy, dz, radius, view.leftPlane, extra) &&
    sphereInsidePlane(dx, dy, dz, radius, view.rightPlane, extra) &&
    sphereInsidePlane(dx, dy, dz, radius, view.bottomPlane, extra) &&
    sphereInsidePlane(dx, dy, dz, radius, view.topPlane, extra)
  );
}

function boxInsidePlane(
  dx: number,
  dy: number,
  dz: number,
  hx: number,
  hy: number,
  hz: number,
  p: FrustumPlane,
  extra = 0,
): boolean {
  const projR = Math.abs(p.nx) * hx + Math.abs(p.ny) * hy + Math.abs(p.nz) * hz;
  return dx * p.nx + dy * p.ny + dz * p.nz + projR + extra >= 0;
}

/**
 * Exact positive-vertex AABB vs expanded frustum planes (zero bounding-sphere cone inflation).
 */
export function isBoxInView(
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  view: ViewCullState,
  extraMarginRad = 0,
): boolean {
  const clX = Math.max(cx - hx, Math.min(view.camX, cx + hx));
  const clY = Math.max(cy - hy, Math.min(view.camY, cy + hy));
  const clZ = Math.max(cz - hz, Math.min(view.camZ, cz + hz));
  const nearDistSq = (clX - view.camX) ** 2 + (clY - view.camY) ** 2 + (clZ - view.camZ) ** 2;
  if (nearDistSq > view.farClip * view.farClip) return false;
  if (nearDistSq <= 4.0 * 4.0) return true;

  const dx = cx - view.camX;
  const dy = cy - view.camY;
  const dz = cz - view.camZ;
  const projFwd = Math.abs(view.fwdX) * hx + Math.abs(view.fwdY) * hy + Math.abs(view.fwdZ) * hz;
  if (dx * view.fwdX + dy * view.fwdY + dz * view.fwdZ + projFwd + 1.5 < 0) return false;

  const extra = extraMarginRad > 0 ? Math.sqrt(nearDistSq) * extraMarginRad : 0;
  return (
    boxInsidePlane(dx, dy, dz, hx, hy, hz, view.leftPlane, extra) &&
    boxInsidePlane(dx, dy, dz, hx, hy, hz, view.rightPlane, extra) &&
    boxInsidePlane(dx, dy, dz, hx, hy, hz, view.bottomPlane, extra) &&
    boxInsidePlane(dx, dy, dz, hx, hy, hz, view.topPlane, extra)
  );
}

export function isBoundingBoxInView(
  box: BoundingBox,
  view: ViewCullState,
  extraMarginRad = 0,
): boolean {
  return isBoxInView(
    box.center.x,
    box.center.y,
    box.center.z,
    box.halfExtents.x,
    box.halfExtents.y,
    box.halfExtents.z,
    view,
    extraMarginRad,
  );
}

/**
 * Keeps nearby shadow casters just outside the camera frustum so shadows fall into view,
 * while culling shadow passes when looking straight up at empty sky or far outside shadow reach.
 */
export function isShadowBoxNeeded(
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  view: ViewCullState,
): boolean {
  if (isBoxInView(cx, cy, cz, hx, hy, hz, view, 0.08)) {
    return true;
  }
  // If looking steeply upward into empty sky, ground shadows are off-screen below
  if (view.fwdY > 0.48) return false;

  const radXZ = Math.hypot(hx, hz);
  const dx = cx - view.shadowAnchorX;
  const dz = cz - view.shadowAnchorZ;
  const dist = Math.hypot(dx, dz);
  const maxShadowReach = view.shadowDistance + radXZ + 10;
  if (dist > maxShadowReach) return false;
  if (Math.abs(cy - view.camY) > 48 + hy) return false;

  // Only keep off-screen casters right behind camera if very close or sun casts their shadow toward view
  if (dist <= 9 + radXZ) return true;
  const dirToAnchorX = -dx / (dist || 1);
  const dirToAnchorZ = -dz / (dist || 1);
  return dirToAnchorX * view.sunToGroundX + dirToAnchorZ * view.sunToGroundZ > -0.2;
}

/**
 * Tightens an existing `BoundingBox` to tightly enclose `count` transform matrices (stride 16).
 */
export function fitMatrixBatchBounds(
  matrices: Float32Array,
  count: number,
  outBox: BoundingBox,
  padXZ = 4,
  padY = 6,
): void {
  if (count <= 0) {
    outBox.center.set(0, -100, 0);
    outBox.halfExtents.set(0.5, 0.5, 0.5);
    return;
  }
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < count; i++) {
    const off = i * 16;
    const x = matrices[off + 12];
    const y = matrices[off + 13];
    const z = matrices[off + 14];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  outBox.center.set((minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5);
  outBox.halfExtents.set(
    (maxX - minX) * 0.5 + padXZ,
    (maxY - minY) * 0.5 + padY,
    (maxZ - minZ) * 0.5 + padXZ,
  );
}

/**
 * Updates `outBox` from `count` instance matrices and re-assigns `entity.render.customAabb`
 * so PlayCanvas's setter updates `mi._customAabb` and invalidates `_aabbVer` for frustum culling.
 */
export function syncEntityBoundsFromMatrices(
  entity: Entity | null | undefined,
  matrices: Float32Array,
  count: number,
  outBox: BoundingBox,
  padXZ = 4,
  padY = 6,
): void {
  fitMatrixBatchBounds(matrices, count, outBox, padXZ, padY);
  if (entity?.render) {
    entity.render.customAabb = outBox;
  }
}
