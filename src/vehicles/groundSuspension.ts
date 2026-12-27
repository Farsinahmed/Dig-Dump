import { Quat, Vec3 } from 'playcanvas';
import { GRAVITY_VECTOR_Y } from './physicsConfig';

export interface WheelContactSpec {
  localX: number;
  localZ: number;
  radius: number;
  halfWidth: number;
  /** Optional override world XZ when wheel sits on an articulated sub-frame. */
  worldX?: number;
  worldZ?: number;
  isFront?: boolean;
}

export interface HullClearanceSpec {
  localX: number;
  localZ: number;
  clearanceM: number;
  worldX?: number;
  worldZ?: number;
}

export interface GroundContactDebugPoint {
  x: number;
  y: number;
  z: number;
  radius: number;
  grounded: boolean;
}

export interface GroundSuspensionConfig {
  wheelbaseM: number;
  trackWidthM: number;
  maxCompressionM: number;
  maxDroopM: number;
  cargoSagM: number;
  pitchClampDeg: number;
  rollClampDeg: number;
  rollScale?: number;
  springK: number;
  damperC: number;
  rotSpringK: number;
  rotDamperC: number;
  gravity?: number;
  allowAirborne?: boolean;
}

export interface GroundSuspensionState {
  posY: number;
  verticalVel: number;
  pitchDeg: number;
  rollDeg: number;
  pitchVel: number;
  rollVel: number;
  grounded: boolean;
  wheelGroundY: number[];
  wheelBottomY: number[];
  wheelCompressionM: number[];
  wheelContacts: GroundContactDebugPoint[];
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

const qScratch = new Quat();
const qHeadingScratch = new Quat();
const qTiltScratch = new Quat();
const vLocal = new Vec3();
const vRot = new Vec3();
const planePtsScratch: Array<{ lx: number; lz: number; gy: number }> = [];
const planeNormOut = new Vec3();
const planeFitOut = { pitchDeg: 0, rollDeg: 0, normalLocal: planeNormOut };

/**
 * Composes world vehicle orientation cleanly in `Heading (World Y) * LocalTilt (Pitch X, Roll Z)`
 * order so PlayCanvas `setFromEulerAngles` never turns Roll around world Z at 90°/180°/270° headings.
 * - `pitchDeg < 0` raises front (+Z_local) nose UP.
 * - `rollDeg > 0` raises left (+X_local) side UP and leans body right with the slope normal.
 */
export function setSlopeRotationQuat(
  out: Quat,
  yawDeg: number,
  pitchDeg: number,
  rollDeg: number,
): Quat {
  qHeadingScratch.setFromEulerAngles(0, yawDeg, 0);
  qTiltScratch.setFromEulerAngles(pitchDeg, 0, rollDeg);
  return out.mul2(qHeadingScratch, qTiltScratch);
}

/**
 * Computes exact `(pitchDeg, rollDeg)` from a set of world ground contact points
 * `(lx, lz, gy)` in the vehicle's horizontal heading frame via least-squares plane fitting.
 */
export function fitPitchRollFromContacts(
  contacts: readonly { lx: number; lz: number; gy: number }[],
  wheelbaseFallbackM: number,
): { pitchDeg: number; rollDeg: number; normalLocal: Vec3 } {
  const n = contacts.length;
  if (n < 2) {
    return { pitchDeg: 0, rollDeg: 0, normalLocal: new Vec3(0, 1, 0) };
  }

  let meanX = 0;
  let meanZ = 0;
  let meanY = 0;
  for (let i = 0; i < n; i++) {
    meanX += contacts[i].lx;
    meanZ += contacts[i].lz;
    meanY += contacts[i].gy;
  }
  meanX /= n;
  meanZ /= n;
  meanY /= n;

  let sxx = 0;
  let szz = 0;
  let sxz = 0;
  let sxy = 0;
  let szy = 0;
  for (let i = 0; i < n; i++) {
    const dx = contacts[i].lx - meanX;
    const dz = contacts[i].lz - meanZ;
    const dy = contacts[i].gy - meanY;
    sxx += dx * dx;
    szz += dz * dz;
    sxz += dx * dz;
    sxy += dx * dy;
    szy += dz * dy;
  }

  const det = sxx * szz - sxz * sxz;
  let sx = 0;
  let sz = 0;
  if (Math.abs(det) > 1e-4) {
    sx = (szz * sxy - sxz * szy) / det;
    sz = (sxx * szy - sxz * sxy) / det;
  } else {
    // Co-linear (e.g. 2-wheel dirt bike): compute forward slope only
    sz = szz > 1e-4 ? szy / szz : (contacts[0].gy - contacts[n - 1].gy) / Math.max(0.4, wheelbaseFallbackM);
  }

  // Surface tangent basis: tX = (1, sx, 0), tZ = (0, sz, 1) -> upward normal N_local = normalize(-sx, 1, -sz)
  const nLen = Math.hypot(sx, 1, sz) || 1;
  const nx = -sx / nLen;
  const ny = 1 / nLen;
  const nz = -sz / nLen;

  // Match `Rx(pitch) * Rz(roll) * (0,1,0) = (-sin(roll)*cos(pitch), cos(roll)*cos(pitch), sin(pitch))` to `(nx, ny, nz)`
  const pitchRad = Math.asin(clamp(nz, -0.98, 0.98));
  const rollRad = Math.atan2(-nx, ny);
  planeFitOut.pitchDeg = (pitchRad * 180) / Math.PI;
  planeFitOut.rollDeg = (rollRad * 180) / Math.PI;
  planeNormOut.set(nx, ny, nz);
  return planeFitOut;
}

/**
 * Shared non-sinking suspension & ground-contact solver.
 * - Samples ground height under every individual wheel AND underside/bumper clearance point.
 * - Pitches/rolls chassis to match terrain slope (front rises first on climbs).
 * - Clamps chassis height & attitude so no wheel ever exceeds `maxCompressionM`
 *   and no underside belly or bumper point ever penetrates crests or rocks.
 * - Computes exact wheel bottom Y & tilted effective hub height so tyre meshes rest flush on top.
 */
export function solveGroundSuspensionStep(
  dt: number,
  posX: number,
  posZ: number,
  yawDeg: number,
  wheels: readonly WheelContactSpec[],
  hullPoints: readonly HullClearanceSpec[],
  cfg: GroundSuspensionConfig,
  state: GroundSuspensionState,
  sampleGround: (wx: number, wz: number, refY: number) => number,
): void {
  const n = wheels.length;
  while (state.wheelGroundY.length < n) {
    state.wheelGroundY.push(state.posY);
    state.wheelBottomY.push(state.posY);
    state.wheelCompressionM.push(0);
  }
  while (state.wheelContacts.length < n) {
    state.wheelContacts.push({ x: posX, y: state.posY, z: posZ, radius: 0.5, grounded: true });
  }
  while (planePtsScratch.length < n) {
    planePtsScratch.push({ lx: 0, lz: 0, gy: 0 });
  }

  const yawRad = (yawDeg * Math.PI) / 180;
  const fwdX = Math.sin(yawRad);
  const fwdZ = Math.cos(yawRad);
  const rightX = Math.cos(yawRad);
  const rightZ = -Math.sin(yawRad);
  const sag = clamp(cfg.cargoSagM, 0, cfg.maxCompressionM * 0.72);

  // 1. Query ground height directly underneath every wheel and fit plane normal (zero allocation)
  planePtsScratch.length = n;
  let wheelAvgY = 0;

  for (let i = 0; i < n; i++) {
    const w = wheels[i];
    const wx = w.worldX ?? (posX + fwdX * w.localZ + rightX * w.localX);
    const wz = w.worldZ ?? (posZ + fwdZ * w.localZ + rightZ * w.localX);
    const gy = sampleGround(wx, wz, state.posY);
    state.wheelGroundY[i] = gy;
    wheelAvgY += gy;

    const c = state.wheelContacts[i];
    c.x = wx;
    c.z = wz;
    c.radius = w.radius;

    const pt = planePtsScratch[i];
    pt.lx = w.worldX !== undefined && w.worldZ !== undefined
      ? rightX * (wx - posX) + rightZ * (wz - posZ)
      : w.localX;
    pt.lz = w.worldX !== undefined && w.worldZ !== undefined
      ? fwdX * (wx - posX) + fwdZ * (wz - posZ)
      : w.localZ;
    pt.gy = gy;
  }
  wheelAvgY /= Math.max(1, n);

  const fit = fitPitchRollFromContacts(planePtsScratch, cfg.wheelbaseM);
  const targetPitch = clamp(fit.pitchDeg, -cfg.pitchClampDeg, cfg.pitchClampDeg);
  const targetRoll = clamp(
    fit.rollDeg * (cfg.rollScale ?? 1),
    -cfg.rollClampDeg,
    cfg.rollClampDeg,
  );

  // 2. Smooth angular spring response, plus immediate catch-up if slope angle jumped sharply
  state.pitchVel +=
    ((targetPitch - state.pitchDeg) * cfg.rotSpringK - state.pitchVel * cfg.rotDamperC) * dt;
  state.rollVel +=
    ((targetRoll - state.rollDeg) * cfg.rotSpringK - state.rollVel * cfg.rotDamperC) * dt;
  state.pitchDeg = clamp(state.pitchDeg + state.pitchVel * dt, -cfg.pitchClampDeg, cfg.pitchClampDeg);
  state.rollDeg = clamp(state.rollDeg + state.rollVel * dt, -cfg.rollClampDeg, cfg.rollClampDeg);

  // Prevent angular spring lag from forcing wheels past travel limits on sudden climb toes/banks
  const maxLagPitchDeg = 4.5;
  if (Math.abs(targetPitch - state.pitchDeg) > maxLagPitchDeg) {
    state.pitchDeg =
      targetPitch - Math.sign(targetPitch - state.pitchDeg) * maxLagPitchDeg;
  }
  const maxLagRollDeg = 4.5;
  if (Math.abs(targetRoll - state.rollDeg) > maxLagRollDeg) {
    state.rollDeg =
      targetRoll - Math.sign(targetRoll - state.rollDeg) * maxLagRollDeg;
  }

  // 3. Build heading-invariant chassis rotation (World Yaw * Local Pitch * Local Roll)
  setSlopeRotationQuat(qScratch, yawDeg, state.pitchDeg, state.rollDeg);

  let minChassisY = -Infinity;
  for (let i = 0; i < n; i++) {
    const w = wheels[i];
    if (w.worldX !== undefined && w.worldZ !== undefined) {
      const dxw = w.worldX - posX;
      const dzw = w.worldZ - posZ;
      vLocal.set(
        rightX * dxw + rightZ * dzw,
        0,
        fwdX * dxw + fwdZ * dzw,
      );
      qScratch.transformVector(vLocal, vRot);
    } else {
      vLocal.set(w.localX, 0, w.localZ);
      qScratch.transformVector(vLocal, vRot);
    }
    const reqY = state.wheelGroundY[i] - cfg.maxCompressionM - vRot.y;
    if (reqY > minChassisY) minChassisY = reqY;
  }

  // Check underside belly & front/rear bumper crest points so body never clips peaks
  for (let k = 0; k < hullPoints.length; k++) {
    const hp = hullPoints[k];
    const hx = hp.worldX ?? (posX + fwdX * hp.localZ + rightX * hp.localX);
    const hz = hp.worldZ ?? (posZ + fwdZ * hp.localZ + rightZ * hp.localX);
    const gy = sampleGround(hx, hz, state.posY);
    if (hp.worldX !== undefined && hp.worldZ !== undefined) {
      vLocal.set(
        rightX * (hp.worldX - posX) + rightZ * (hp.worldZ - posZ),
        0,
        fwdX * (hp.worldX - posX) + fwdZ * (hp.worldZ - posZ),
      );
    } else {
      vLocal.set(hp.localX, 0, hp.localZ);
    }
    qScratch.transformVector(vLocal, vRot);
    const reqBellyY = gy - hp.clearanceM - vRot.y;
    if (reqBellyY > minChassisY) minChassisY = reqBellyY;
  }

  // 4. Vertical integration: ballistic if airborne, damped coil spring when supported, hard stop at travel limit
  const targetRideY = Math.max(wheelAvgY - sag, minChassisY);
  const gravity = cfg.gravity ?? GRAVITY_VECTOR_Y;

  if (cfg.allowAirborne && state.posY > targetRideY + cfg.maxDroopM + 0.025) {
    state.grounded = false;
    state.verticalVel += gravity * dt;
    state.posY += state.verticalVel * dt;
  } else {
    state.grounded = true;
    const springF = (targetRideY - state.posY) * cfg.springK - state.verticalVel * cfg.damperC;
    state.verticalVel += springF * dt;
    state.posY = state.posY + state.verticalVel * dt;
  }

  // Hard non-sinking clamp: wheels & underside NEVER pierce surface past bump stop
  if (state.posY < minChassisY) {
    state.posY = minChassisY;
    if (state.verticalVel < 0) state.verticalVel = 0;
    state.grounded = true;
  }

  // 5. Solve per-wheel resting bottom Y strictly within [-maxDroopM, +maxCompressionM]
  let anyGrounded = false;
  for (let i = 0; i < n; i++) {
    const w = wheels[i];
    if (w.worldX !== undefined && w.worldZ !== undefined) {
      vLocal.set(
        rightX * (w.worldX - posX) + rightZ * (w.worldZ - posZ),
        0,
        fwdX * (w.worldX - posX) + fwdZ * (w.worldZ - posZ),
      );
    } else {
      vLocal.set(w.localX, 0, w.localZ);
    }
    qScratch.transformVector(vLocal, vRot);

    const mountBottomY = state.posY + vRot.y;
    const groundY = state.wheelGroundY[i];
    const desiredTravel = groundY - mountBottomY;
    const clampedTravel = clamp(desiredTravel, -cfg.maxDroopM, cfg.maxCompressionM);
    const wheelBottom = Math.max(groundY, mountBottomY + clampedTravel);

    state.wheelCompressionM[i] = wheelBottom - mountBottomY;
    state.wheelBottomY[i] = wheelBottom;

    const groundedWheel = desiredTravel >= -cfg.maxDroopM + 0.015;
    if (groundedWheel) anyGrounded = true;

    const c = state.wheelContacts[i];
    c.y = wheelBottom;
    c.grounded = groundedWheel;
  }
  state.grounded = anyGrounded || state.posY <= minChassisY + 0.02;
}

const axScratch = new Vec3();
const ayScratch = new Vec3();
const azScratch = new Vec3();

/**
 * Computes exact vertical hub offset above the wheel bottom contact so even on
 * banked slopes / rolls, no tyre tread edge or sidewall clips below ground.
 */
export function computeTiltedWheelHubOffsetY(
  wheelRot: Quat,
  radius: number,
  halfWidth: number,
): number {
  wheelRot.transformVector(Vec3.RIGHT, axScratch);
  wheelRot.transformVector(Vec3.UP, ayScratch);
  wheelRot.transformVector(Vec3.FORWARD, azScratch);
  return halfWidth * Math.abs(axScratch.y) + radius * Math.hypot(ayScratch.y, azScratch.y);
}
