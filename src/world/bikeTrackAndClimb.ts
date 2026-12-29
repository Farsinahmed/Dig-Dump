/**
 * Deterministic procedural definitions for:
 * 1) The NW elevated Dirt Bike Track loop + NE Base-to-Track access road
 * 2) The South winding off-road climb route (implemented in Section 3)
 *
 * Pure math module (zero DOM/PlayCanvas dependencies) so terrain generation,
 * environment prop placement, mini-map/full-map rendering, and unit tests
 * all share exact world coordinates and elevations.
 */

export type BikeTrackSurfaceKind = 'none' | 'access' | 'dirt' | 'jump' | 'berm' | 'whoops' | 'rock_zone';

export interface BikeTrackSample {
  onTrack: boolean;
  trackFactor: number;
  pathFactor: number;
  bermFactor: number;
  targetHeight: number;
  hasHeightOverride: boolean;
  blendWeight: number;
  surfaceKind: BikeTrackSurfaceKind;
  diggable: boolean;
}

export interface BikeTrackLogProp {
  id: string;
  x: number;
  z: number;
  yawDeg: number;
  radius: number;
  length: number;
  crownAboveGround: number;
}

export interface BikeTrackRockProp {
  id: string;
  x: number;
  z: number;
  yawDeg: number;
  sx: number;
  sy: number;
  sz: number;
}

export interface BikeTrackTyreProp {
  x: number;
  z: number;
  stacked: boolean;
  colorIndex: number;
}

export interface OffRoadClimbSample {
  onRoute: boolean;
  routeFactor: number;
  mudFactor: number;
  rutFactor: number;
  targetHeight: number;
  blendWeight: number;
  diggable: boolean;
}

export interface WorldPoint2D {
  x: number;
  z: number;
}

interface ControlPoint3D {
  x: number;
  y: number;
  z: number;
}

interface LutSample {
  s: number;
  x: number;
  y: number;
  z: number;
  dirX: number;
  dirZ: number;
  outX: number;
  outZ: number;
  curvOut: number; // positive when curving inward (outer wall on +out side)
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function catmullRom1D(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

// Track centerline control points on the elevated NW plateau (strictly outside base r > 48m, clear of quarry & river)
const TRACK_CONTROL_POINTS: readonly ControlPoint3D[] = [
  { x: -30, y: 11.4, z: -55 }, // Start/East straight entrance (aligns with NE access road)
  { x: -60, y: 11.8, z: -54 }, // South straight mid (Small Jump)
  { x: -96, y: 12.4, z: -55 }, // South straight west (Medium Jump)
  { x: -128, y: 13.0, z: -61 }, // Entry Turn 1
  { x: -142, y: 13.8, z: -80 }, // Turn 1 Apex (SW wide banked corner)
  { x: -132, y: 14.6, z: -104 }, // Exit Turn 1
  { x: -102, y: 15.2, z: -120 }, // North straight west (Large Jump)
  { x: -64, y: 14.8, z: -124 }, // North straight mid -> Whoops entry
  { x: -30, y: 14.0, z: -116 }, // North straight east -> Whoops exit
  { x: -17, y: 13.2, z: -96 }, // Turn 2 Apex (NE banked corner)
  { x: -21, y: 12.2, z: -72 }, // East technical section (Rock Garden + Log Hops)
];

// Clear packed-dirt path from North-East quarry opening up onto NW Dirt Bike Track Start straight
const ACCESS_CONTROL_POINTS: readonly ControlPoint3D[] = [
  { x: 20, y: 0.3, z: -10 }, // Open NE edge of quarry clearing (clear of East bridge road & north quarry rocks)
  { x: 28, y: 1.9, z: -23 }, // Outside quarry wall (21.2, -26.4)
  { x: 24, y: 5.0, z: -38 }, // Climbing NW slope (~10 deg grade)
  { x: 5, y: 8.4, z: -49 }, // Approaching plateau crest
  { x: -16, y: 10.9, z: -55 }, // Plateau threshold
  { x: -30, y: 11.4, z: -55 }, // Smooth merge into track Start straight heading West
];

export const BIKE_TRACK_HALF_WIDTH = 4.6; // 9.2 m rideable deck — wide enough for 2+ bikes side by side
export const BIKE_ACCESS_HALF_WIDTH = 3.6; // 7.2 m access road
const LOOP_SAMPLES_PER_SEG = 24;
const ACCESS_SAMPLES_PER_SEG = 18;

const TRACK_LUT: LutSample[] = [];
const ACCESS_LUT: LutSample[] = [];
let TRACK_TOTAL_LENGTH = 0;

const LUT_CELL_SIZE = 20;
const LUT_PAD = 18;
type LutSpatialGrid = Map<number, number[]>;

function lutCellKey(ix: number, iz: number): number {
  return (ix + 512) * 1024 + (iz + 512);
}

function buildLutSpatialGrid(lut: readonly LutSample[], closed: boolean): LutSpatialGrid {
  const grid: LutSpatialGrid = new Map();
  const segCount = closed ? lut.length : lut.length - 1;
  for (let i = 0; i < segCount; i++) {
    const a = lut[i];
    const b = lut[(i + 1) % lut.length];
    const minIx = Math.floor((Math.min(a.x, b.x) - LUT_PAD) / LUT_CELL_SIZE);
    const maxIx = Math.floor((Math.max(a.x, b.x) + LUT_PAD) / LUT_CELL_SIZE);
    const minIz = Math.floor((Math.min(a.z, b.z) - LUT_PAD) / LUT_CELL_SIZE);
    const maxIz = Math.floor((Math.max(a.z, b.z) + LUT_PAD) / LUT_CELL_SIZE);
    for (let iz = minIz; iz <= maxIz; iz++) {
      for (let ix = minIx; ix <= maxIx; ix++) {
        const key = lutCellKey(ix, iz);
        let bucket = grid.get(key);
        if (!bucket) {
          bucket = [];
          grid.set(key, bucket);
        }
        bucket.push(i);
      }
    }
  }
  return grid;
}

function buildTrackLoopLut(): void {
  const n = TRACK_CONTROL_POINTS.length;
  const raw: Array<{ x: number; y: number; z: number }> = [];
  for (let i = 0; i < n; i++) {
    const p0 = TRACK_CONTROL_POINTS[(i - 1 + n) % n];
    const p1 = TRACK_CONTROL_POINTS[i];
    const p2 = TRACK_CONTROL_POINTS[(i + 1) % n];
    const p3 = TRACK_CONTROL_POINTS[(i + 2) % n];
    for (let j = 0; j < LOOP_SAMPLES_PER_SEG; j++) {
      const t = j / LOOP_SAMPLES_PER_SEG;
      raw.push({
        x: catmullRom1D(p0.x, p1.x, p2.x, p3.x, t),
        y: catmullRom1D(p0.y, p1.y, p2.y, p3.y, t),
        z: catmullRom1D(p0.z, p1.z, p2.z, p3.z, t),
      });
    }
  }

  let s = 0;
  const m = raw.length;
  const centroidX = -76;
  const centroidZ = -88;
  for (let i = 0; i < m; i++) {
    const prev = raw[(i - 1 + m) % m];
    const cur = raw[i];
    const next = raw[(i + 1) % m];
    if (i > 0) {
      s += Math.hypot(cur.x - prev.x, cur.z - prev.z);
    }
    const tx = next.x - prev.x;
    const tz = next.z - prev.z;
    const tLen = Math.hypot(tx, tz) || 1;
    const dirX = tx / tLen;
    const dirZ = tz / tLen;

    // Outward normal points away from interior (-76, -88) — clockwise loop has right-hand inward, left-hand outward
    let outX = -dirZ;
    let outZ = dirX;
    if (outX * (cur.x - centroidX) + outZ * (cur.z - centroidZ) < 0) {
      outX = -outX;
      outZ = -outZ;
    }

    // Approximate signed curvature for automatic corner berm banking
    const prev2 = raw[(i - 3 + m) % m];
    const next2 = raw[(i + 3) % m];
    const d1x = cur.x - prev2.x;
    const d1z = cur.z - prev2.z;
    const d2x = next2.x - cur.x;
    const d2z = next2.z - cur.z;
    const len1 = Math.hypot(d1x, d1z) || 1;
    const len2 = Math.hypot(d2x, d2z) || 1;
    const turnDotOut = ((d2x / len2 - d1x / len1) * outX + (d2z / len2 - d1z / len1) * outZ);
    const curvOut = clamp(-turnDotOut * 2.2, 0, 1.3);

    TRACK_LUT.push({
      s,
      x: cur.x,
      y: cur.y,
      z: cur.z,
      dirX,
      dirZ,
      outX,
      outZ,
      curvOut,
    });
  }
  const last = raw[m - 1];
  const first = raw[0];
  TRACK_TOTAL_LENGTH = s + Math.hypot(first.x - last.x, first.z - last.z);
}

function buildAccessPathLut(): void {
  const n = ACCESS_CONTROL_POINTS.length;
  const raw: Array<{ x: number; y: number; z: number }> = [];
  for (let i = 0; i < n - 1; i++) {
    const p0 = ACCESS_CONTROL_POINTS[Math.max(0, i - 1)];
    const p1 = ACCESS_CONTROL_POINTS[i];
    const p2 = ACCESS_CONTROL_POINTS[i + 1];
    const p3 = ACCESS_CONTROL_POINTS[Math.min(n - 1, i + 2)];
    const steps = i === n - 2 ? ACCESS_SAMPLES_PER_SEG + 1 : ACCESS_SAMPLES_PER_SEG;
    for (let j = 0; j < steps; j++) {
      const t = j / ACCESS_SAMPLES_PER_SEG;
      raw.push({
        x: catmullRom1D(p0.x, p1.x, p2.x, p3.x, t),
        y: catmullRom1D(p0.y, p1.y, p2.y, p3.y, t),
        z: catmullRom1D(p0.z, p1.z, p2.z, p3.z, t),
      });
    }
  }
  let s = 0;
  for (let i = 0; i < raw.length; i++) {
    const prev = raw[Math.max(0, i - 1)];
    const cur = raw[i];
    const next = raw[Math.min(raw.length - 1, i + 1)];
    if (i > 0) s += Math.hypot(cur.x - prev.x, cur.z - prev.z);
    const tx = next.x - prev.x;
    const tz = next.z - prev.z;
    const tLen = Math.hypot(tx, tz) || 1;
    const dirX = tx / tLen;
    const dirZ = tz / tLen;
    ACCESS_LUT.push({
      s,
      x: cur.x,
      y: cur.y,
      z: cur.z,
      dirX,
      dirZ,
      outX: -dirZ,
      outZ: dirX,
      curvOut: 0,
    });
  }
}

buildTrackLoopLut();
buildAccessPathLut();
const TRACK_GRID = buildLutSpatialGrid(TRACK_LUT, true);
const ACCESS_GRID = buildLutSpatialGrid(ACCESS_LUT, false);

export const BIKE_TRACK_TOTAL_LENGTH = TRACK_TOTAL_LENGTH;

// Track feature placement in normalized fraction [0..1] around loop (~335 m total)
// Evaluated via exact arc-length s so ramps align smoothly along straightaways and turns!
function computeJumpDelta(
  s: number,
  startS: number,
  upLen: number,
  crestLen: number,
  downLen: number,
  peakH: number,
): number {
  const endS = startS + upLen + crestLen + downLen;
  if (s < startS || s > endS) return 0;
  const local = s - startS;
  if (local <= upLen) {
    const u = local / upLen;
    // Gentle curved launch lip
    return peakH * Math.pow(smoothstep(0, 1, u), 1.05);
  }
  if (local <= upLen + crestLen) {
    return peakH;
  }
  const v = (local - upLen - crestLen) / downLen;
  return peakH * (1 - smoothstep(0, 1, v));
}

function evalTrackFeatureOffset(
  s: number,
  signedOut: number,
  absDist: number,
  curvOut: number,
): { heightOffset: number; isJump: boolean; isWhoops: boolean; isRockZone: boolean; bermFactor: number } {
  const L = TRACK_TOTAL_LENGTH;
  const frac = s / L;

  // 1) Small Jump (~0.06..0.095 -> ~11.5m), Medium Jump (~0.15..0.195 -> ~15m), Large Jump (~0.50..0.585 -> ~28m)
  const smallJumpS = L * 0.065;
  const medJumpS = L * 0.155;
  const largeJumpS = L * 0.505;

  const hSmall = computeJumpDelta(s, smallJumpS, 4.4, 1.8, 4.8, 1.15);
  const hMed = computeJumpDelta(s, medJumpS, 5.4, 2.2, 6.8, 1.85);
  const hLarge = computeJumpDelta(s, largeJumpS, 9.2, 2.6, 15.0, 2.75);
  const jumpH = Math.max(hSmall, hMed, hLarge);
  const isJump = jumpH > 0.04;

  // Fade jump across deck width so shoulders taper naturally onto outer rim
  const jumpLatMask = 1 - smoothstep(BIKE_TRACK_HALF_WIDTH * 0.85, BIKE_TRACK_HALF_WIDTH + 3.2, absDist);

  // 2) Whoops rhythm section (~0.625 .. 0.715, 5 smooth cosine rollers ~5.8m spacing)
  let whoopsH = 0;
  let isWhoops = false;
  const whoopStart = L * 0.625;
  const whoopLen = L * 0.088; // ~29 m
  if (s >= whoopStart && s <= whoopStart + whoopLen) {
    const u = (s - whoopStart) / whoopLen;
    const envelope = smoothstep(0, 0.12, u) * (1 - smoothstep(0.88, 1.0, u));
    const wave = 0.5 - 0.5 * Math.cos(u * Math.PI * 2 * 5);
    whoopsH = envelope * wave * 0.44 * jumpLatMask;
    isWhoops = absDist <= BIKE_TRACK_HALF_WIDTH + 1.0;
  }

  // 3) Banked Berm Corners + Natural Rim Lip
  // Outer curve berm rises smoothly from center/outer edge up to a catching wall lip at +4.6..+6.8 m
  let bermH = 0;
  let bermFactor = 0;
  if (signedOut > -1.0 && !isJump) {
    const bankCurveStrength = smoothstep(0.28, 0.9, curvOut);
    if (bankCurveStrength > 0.02) {
      // Smoothly dish outer half of corner track (+1.0 -> +5.2m rises up to +1.55m)
      const crossBank = smoothstep(-0.8, BIKE_TRACK_HALF_WIDTH + 0.9, signedOut);
      const outerDropoff = 1 - smoothstep(BIKE_TRACK_HALF_WIDTH + 1.2, BIKE_TRACK_HALF_WIDTH + 6.4, signedOut);
      bermH += bankCurveStrength * crossBank * outerDropoff * 1.55;
      bermFactor = clamp(bankCurveStrength * smoothstep(2.4, 5.2, signedOut) * outerDropoff, 0, 1);
    }
  }
  // Subtle natural outer/inner edge dirt berms along straights (~0.38m lip outside +/-4.6m)
  if (!isJump) {
    const edgeRing =
      smoothstep(BIKE_TRACK_HALF_WIDTH - 0.2, BIKE_TRACK_HALF_WIDTH + 1.1, absDist) *
      (1 - smoothstep(BIKE_TRACK_HALF_WIDTH + 1.4, BIKE_TRACK_HALF_WIDTH + 4.4, absDist));
    bermH += edgeRing * 0.42;
    bermFactor = Math.max(bermFactor, edgeRing * 0.7);
  }

  const isRockZone = frac >= 0.855 && frac <= 0.925 && absDist <= BIKE_TRACK_HALF_WIDTH + 1.0;

  return {
    heightOffset: jumpH * jumpLatMask + whoopsH + bermH,
    isJump,
    isWhoops,
    isRockZone,
    bermFactor,
  };
}

function queryClosestLut(
  lut: readonly LutSample[],
  closed: boolean,
  x: number,
  z: number,
  grid?: LutSpatialGrid,
): {
  sample: LutSample;
  dist: number;
  signedOut: number;
  s: number;
} {
  let candidateIndices: number[] | undefined;
  if (grid) {
    const ix = Math.floor(x / LUT_CELL_SIZE);
    const iz = Math.floor(z / LUT_CELL_SIZE);
    candidateIndices = grid.get(lutCellKey(ix, iz));
    if (!candidateIndices || candidateIndices.length === 0) {
      return {
        sample: lut[0],
        dist: 9999,
        signedOut: 9999,
        s: 0,
      };
    }
  }

  let bestIdx = 0;
  let bestDistSq = Infinity;
  let bestT = 0;
  let bestX = lut[0].x;
  let bestZ = lut[0].z;

  const segCount = closed ? lut.length : lut.length - 1;
  const loopLen = candidateIndices ? candidateIndices.length : segCount;
  for (let k = 0; k < loopLen; k++) {
    const i = candidateIndices ? candidateIndices[k] : k;
    const a = lut[i];
    const b = lut[(i + 1) % lut.length];
    const abx = b.x - a.x;
    const abz = b.z - a.z;
    const abLenSq = abx * abx + abz * abz || 1e-6;
    const t = clamp(((x - a.x) * abx + (z - a.z) * abz) / abLenSq, 0, 1);
    const px = a.x + abx * t;
    const pz = a.z + abz * t;
    const dSq = (x - px) * (x - px) + (z - pz) * (z - pz);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestIdx = i;
      bestT = t;
      bestX = px;
      bestZ = pz;
    }
  }

  const a = lut[bestIdx];
  const b = lut[(bestIdx + 1) % lut.length];
  const outX = lerp(a.outX, b.outX, bestT);
  const outZ = lerp(a.outZ, b.outZ, bestT);
  const dirX = lerp(a.dirX, b.dirX, bestT);
  const dirZ = lerp(a.dirZ, b.dirZ, bestT);
  const curvOut = lerp(a.curvOut, b.curvOut, bestT);
  const y = lerp(a.y, b.y, bestT);
  const segLen = Math.hypot(b.x - a.x, b.z - a.z);
  const s = a.s + bestT * segLen;

  const dx = x - bestX;
  const dz = z - bestZ;
  const dist = Math.sqrt(bestDistSq);
  const signedOut = dx * outX + dz * outZ;

  return {
    sample: { s, x: bestX, y, z: bestZ, dirX, dirZ, outX, outZ, curvOut },
    dist,
    signedOut,
    s,
  };
}

export function getBikeTrackPointAtFraction(frac: number): {
  s: number;
  x: number;
  y: number;
  z: number;
  dirX: number;
  dirZ: number;
  outX: number;
  outZ: number;
} {
  const f = ((frac % 1) + 1) % 1;
  const targetS = f * TRACK_TOTAL_LENGTH;
  for (let i = 0; i < TRACK_LUT.length; i++) {
    const a = TRACK_LUT[i];
    const b = TRACK_LUT[(i + 1) % TRACK_LUT.length];
    const nextS = i === TRACK_LUT.length - 1 ? TRACK_TOTAL_LENGTH : b.s;
    if (targetS >= a.s && targetS <= nextS) {
      const segLen = Math.max(1e-5, nextS - a.s);
      const t = (targetS - a.s) / segLen;
      return {
        s: targetS,
        x: lerp(a.x, b.x, t),
        y: lerp(a.y, b.y, t),
        z: lerp(a.z, b.z, t),
        dirX: lerp(a.dirX, b.dirX, t),
        dirZ: lerp(a.dirZ, b.dirZ, t),
        outX: lerp(a.outX, b.outX, t),
        outZ: lerp(a.outZ, b.outZ, t),
      };
    }
  }
  return TRACK_LUT[0];
}

export function sampleBikeTrack(x: number, z: number): BikeTrackSample {
  // Fast AABB reject outside track + access corridor bounding region
  if (x < -168 || x > 48 || z < -150 || z > 12) {
    return {
      onTrack: false,
      trackFactor: 0,
      pathFactor: 0,
      bermFactor: 0,
      targetHeight: 0,
      hasHeightOverride: false,
      blendWeight: 0,
      surfaceKind: 'none',
      diggable: true,
    };
  }

  const loopHit = queryClosestLut(TRACK_LUT, true, x, z, TRACK_GRID);
  const pathHit = queryClosestLut(ACCESS_LUT, false, x, z, ACCESS_GRID);

  // Track blend extends out 15 m from centerline for smooth transitions into forest hills
  const trackBlend = 1 - smoothstep(BIKE_TRACK_HALF_WIDTH + 3.2, BIKE_TRACK_HALF_WIDTH + 12.0, loopHit.dist);
  const pathBlend =
    (1 - smoothstep(BIKE_ACCESS_HALF_WIDTH + 2.5, BIKE_ACCESS_HALF_WIDTH + 10.0, pathHit.dist)) *
    // Fade smoothly near base clearing floor so base quarry remains level
    smoothstep(18, 25, Math.hypot(x, z));

  if (trackBlend <= 0.001 && pathBlend <= 0.001) {
    return {
      onTrack: false,
      trackFactor: 0,
      pathFactor: 0,
      bermFactor: 0,
      targetHeight: 0,
      hasHeightOverride: false,
      blendWeight: 0,
      surfaceKind: 'none',
      diggable: true,
    };
  }

  const trackFactor = 1 - smoothstep(BIKE_TRACK_HALF_WIDTH - 0.3, BIKE_TRACK_HALF_WIDTH + 1.8, loopHit.dist);
  const pathFactor =
    (1 - smoothstep(BIKE_ACCESS_HALF_WIDTH - 0.2, BIKE_ACCESS_HALF_WIDTH + 1.6, pathHit.dist)) *
    smoothstep(16, 22, Math.hypot(x, z));

  const feat = evalTrackFeatureOffset(
    loopHit.s,
    loopHit.signedOut,
    loopHit.dist,
    loopHit.sample.curvOut,
  );

  const trackY = loopHit.sample.y + feat.heightOffset;
  const accessY = pathHit.sample.y;

  let targetHeight = trackY;
  let blendWeight = trackBlend;
  if (trackBlend > 0.01 && pathBlend > 0.01) {
    const sum = trackBlend + pathBlend;
    targetHeight = (trackY * trackBlend + accessY * pathBlend) / sum;
    blendWeight = Math.max(trackBlend, pathBlend);
  } else if (pathBlend > trackBlend) {
    targetHeight = accessY;
    blendWeight = pathBlend;
  }

  let surfaceKind: BikeTrackSurfaceKind = 'none';
  if (trackFactor > 0.22) {
    if (feat.isJump) surfaceKind = 'jump';
    else if (feat.isWhoops) surfaceKind = 'whoops';
    else if (feat.isRockZone) surfaceKind = 'rock_zone';
    else if (feat.bermFactor > 0.35) surfaceKind = 'berm';
    else surfaceKind = 'dirt';
  } else if (feat.bermFactor > 0.25 && loopHit.dist <= BIKE_TRACK_HALF_WIDTH + 4.5) {
    surfaceKind = 'berm';
  } else if (pathFactor > 0.22) {
    surfaceKind = 'access';
  }

  const onTrack = trackFactor > 0.25 || pathFactor > 0.25;
  void loopHit;
  void pathHit;

  return {
    onTrack,
    trackFactor,
    pathFactor,
    bermFactor: feat.bermFactor,
    targetHeight,
    hasHeightOverride: blendWeight > 0.01,
    blendWeight,
    surfaceKind,
    diggable: true,
  };
}

export function getBikeTrackPolyline(step = 3): WorldPoint2D[] {
  const pts: WorldPoint2D[] = [];
  for (let i = 0; i < TRACK_LUT.length; i += step) {
    pts.push({ x: TRACK_LUT[i].x, z: TRACK_LUT[i].z });
  }
  return pts;
}

export function getBikeAccessPathPolyline(step = 3): WorldPoint2D[] {
  const pts: WorldPoint2D[] = [];
  for (let i = 0; i < ACCESS_LUT.length; i += step) {
    pts.push({ x: ACCESS_LUT[i].x, z: ACCESS_LUT[i].z });
  }
  const last = ACCESS_LUT[ACCESS_LUT.length - 1];
  pts.push({ x: last.x, z: last.z });
  return pts;
}

/**
 * Deterministic log-hop obstacles, short technical rock garden boulders, and corner tyre stacks.
 */
export function getBikeTrackStaticProps(sampleGroundHeight: (x: number, z: number) => number): {
  logs: BikeTrackLogProp[];
  rocks: BikeTrackRockProp[];
  tyres: BikeTrackTyreProp[];
} {
  const logs: BikeTrackLogProp[] = [];
  const rocks: BikeTrackRockProp[] = [];
  const tyres: BikeTrackTyreProp[] = [];

  // Two transverse hop logs along East return straight after technical rock garden
  for (let i = 0; i < 2; i++) {
    const frac = i === 0 ? 0.938 : 0.966;
    const pt = getBikeTrackPointAtFraction(frac);
    const yawDeg = (Math.atan2(pt.outX, pt.outZ) * 180) / Math.PI;
    logs.push({
      id: `bike-track-log-${i}`,
      x: pt.x,
      z: pt.z,
      yawDeg,
      radius: 0.27,
      length: BIKE_TRACK_HALF_WIDTH * 1.85,
      crownAboveGround: 0.29,
    });
  }

  // Short technical rock garden (7 low stepped climbable stones on East descent, frac 0.86..0.92)
  const rockOffsets: ReadonlyArray<{ frac: number; lat: number; sx: number; sy: number; sz: number; yaw: number }> = [
    { frac: 0.862, lat: -1.8, sx: 1.5, sy: 0.42, sz: 1.2, yaw: 18 },
    { frac: 0.871, lat: 1.6, sx: 1.4, sy: 0.36, sz: 1.5, yaw: 72 },
    { frac: 0.880, lat: -0.4, sx: 1.7, sy: 0.44, sz: 1.3, yaw: -35 },
    { frac: 0.891, lat: 2.3, sx: 1.3, sy: 0.34, sz: 1.1, yaw: 120 },
    { frac: 0.900, lat: -2.2, sx: 1.6, sy: 0.40, sz: 1.3, yaw: 44 },
    { frac: 0.910, lat: 0.5, sx: 1.5, sy: 0.38, sz: 1.4, yaw: -78 },
    { frac: 0.919, lat: -1.3, sx: 1.2, sy: 0.32, sz: 1.1, yaw: 155 },
  ];
  for (let i = 0; i < rockOffsets.length; i++) {
    const r = rockOffsets[i];
    const pt = getBikeTrackPointAtFraction(r.frac);
    rocks.push({
      id: `bike-track-rock-${i}`,
      x: pt.x + pt.outX * r.lat,
      z: pt.z + pt.outZ * r.lat,
      yawDeg: r.yaw,
      sx: r.sx,
      sy: r.sy,
      sz: r.sz,
    });
  }

  // Natural tyre stacks framing outside berms on Turn 1, Turn 2 & jump wings (no flags/banners)
  for (let i = 0; i < TRACK_LUT.length; i += 6) {
    const p = TRACK_LUT[i];
    if (p.curvOut > 0.32 || (i % 18 === 0)) {
      const lat = p.curvOut > 0.32 ? BIKE_TRACK_HALF_WIDTH + 1.5 : -(BIKE_TRACK_HALF_WIDTH + 1.1);
      const tx = p.x + p.outX * lat;
      const tz = p.z + p.outZ * lat;
      // Keep clear of access path merge zone
      if (Math.hypot(tx - -16, tz - -55) < 7.5) continue;
      void sampleGroundHeight(tx, tz);
      tyres.push({
        x: tx,
        z: tz,
        stacked: p.curvOut > 0.45 && i % 12 === 0,
        colorIndex: i % 3 === 0 ? 1 : 0,
      });
    }
  }

  return { logs, rocks, tyres };
}

// ---------------------------------------------------------------------------
// Section 3: Winding South Off-Road Climb Route Above Base (SE Quarry Mouth -> Summit)
// ---------------------------------------------------------------------------

export interface OffRoadClimbLogOrRootProp {
  id: string;
  x: number;
  z: number;
  yawDeg: number;
  radius: number;
  length: number;
  crownAboveGround: number;
}

export interface OffRoadClimbRockProp {
  id: string;
  x: number;
  z: number;
  yawDeg: number;
  sx: number;
  sy: number;
  sz: number;
  kind: 'flatSlab' | 'wideOutcrop' | 'sharpChunk';
  isLedge: boolean;
}

export const OFFROAD_SUMMIT_CENTER: Readonly<WorldPoint2D> = { x: 4, z: 94 };
export const OFFROAD_CLIMB_HALF_WIDTH = 4.4; // 8.8m trail width (+ flares at switchbacks)

const CLIMB_CONTROL_POINTS: readonly ControlPoint3D[] = [
  { x: 14, y: 0.3, z: 18 },   // SE Quarry mouth exit (flat base approach)
  { x: 18, y: 2.0, z: 26 },   // Entry transition ramp (~12 deg)
  { x: 26, y: 6.8, z: 35 },   // Pitch 1 climb (~21 deg)
  { x: 29, y: 11.3, z: 46 },  // Pitch 1b (~21.5 deg)
  { x: 24, y: 11.7, z: 54 },  // Switchback 1 Hairpin flat rest bay entry
  { x: 16, y: 12.2, z: 56 },  // Switchback 1 Hairpin flat rest bay exit (~3 deg across wide bend)
  { x: 4, y: 16.9, z: 59 },   // Leg 2 traverse (~21 deg) + Muddy Bog patch
  { x: -7, y: 21.8, z: 63 },  // Pitch 2 rocky climb (~22 deg)
  { x: -16, y: 22.2, z: 71 }, // Switchback 2 Hairpin flat rest bay entry
  { x: -12, y: 22.7, z: 78 }, // Switchback 2 Hairpin flat rest bay exit (~3 deg across wide bend)
  { x: -2, y: 28.1, z: 87 },  // Final Summit Push (~22 deg) + small rock ledges
  { x: 4, y: 29.0, z: 96 },   // Summit Overlook flat turnaround (~3 deg)
];

const CLIMB_LUT: Array<LutSample & { halfWidth: number; isRestPad: boolean }> = [];
let CLIMB_TOTAL_LENGTH = 0;

function buildClimbLut(): void {
  const n = CLIMB_CONTROL_POINTS.length;
  const raw: Array<{ x: number; y: number; z: number; segIdx: number }> = [];
  const segSteps = 18;
  for (let i = 0; i < n - 1; i++) {
    const p0 = CLIMB_CONTROL_POINTS[Math.max(0, i - 1)];
    const p1 = CLIMB_CONTROL_POINTS[i];
    const p2 = CLIMB_CONTROL_POINTS[i + 1];
    const p3 = CLIMB_CONTROL_POINTS[Math.min(n - 1, i + 2)];
    const count = i === n - 2 ? segSteps + 1 : segSteps;
    for (let j = 0; j < count; j++) {
      const t = j / segSteps;
      raw.push({
        x: catmullRom1D(p0.x, p1.x, p2.x, p3.x, t),
        y: catmullRom1D(p0.y, p1.y, p2.y, p3.y, t),
        z: catmullRom1D(p0.z, p1.z, p2.z, p3.z, t),
        segIdx: i + t,
      });
    }
  }
  let s = 0;
  for (let i = 0; i < raw.length; i++) {
    const prev = raw[Math.max(0, i - 1)];
    const cur = raw[i];
    const next = raw[Math.min(raw.length - 1, i + 1)];
    if (i > 0) s += Math.hypot(cur.x - prev.x, cur.z - prev.z);
    const tx = next.x - prev.x;
    const tz = next.z - prev.z;
    const tLen = Math.hypot(tx, tz) || 1;
    const dirX = tx / tLen;
    const dirZ = tz / tLen;
    // Widen cleanly at Switchback 1 (23, 53), Switchback 2 (-14, 70), and Summit (4, 94)
    const dSw1 = Math.hypot(cur.x - 23, cur.z - 53);
    const dSw2 = Math.hypot(cur.x + 14, cur.z - 70);
    const dSum = Math.hypot(cur.x - 4, cur.z - 94);
    const restBoost = Math.max(
      1 - smoothstep(4, 12, dSw1),
      1 - smoothstep(4, 12, dSw2),
      1 - smoothstep(5, 14, dSum),
    );
    const isRestPad = restBoost > 0.35 || Math.hypot(cur.x - 14, cur.z - 18) < 6;
    const halfWidth = OFFROAD_CLIMB_HALF_WIDTH + restBoost * 2.8;
    CLIMB_LUT.push({
      s,
      x: cur.x,
      y: cur.y,
      z: cur.z,
      dirX,
      dirZ,
      outX: -dirZ,
      outZ: dirX,
      curvOut: 0,
      halfWidth,
      isRestPad,
    });
  }
  CLIMB_TOTAL_LENGTH = s;
}

buildClimbLut();

export const OFFROAD_CLIMB_TOTAL_LENGTH = CLIMB_TOTAL_LENGTH;

export function getOffRoadClimbPointAtFraction(frac: number): {
  s: number;
  x: number;
  y: number;
  z: number;
  dirX: number;
  dirZ: number;
  outX: number;
  outZ: number;
  halfWidth: number;
} {
  const f = clamp(frac, 0, 1);
  const targetS = f * CLIMB_TOTAL_LENGTH;
  for (let i = 0; i < CLIMB_LUT.length - 1; i++) {
    const a = CLIMB_LUT[i];
    const b = CLIMB_LUT[i + 1];
    if (targetS >= a.s && targetS <= b.s) {
      const segLen = Math.max(1e-5, b.s - a.s);
      const t = (targetS - a.s) / segLen;
      return {
        s: targetS,
        x: lerp(a.x, b.x, t),
        y: lerp(a.y, b.y, t),
        z: lerp(a.z, b.z, t),
        dirX: lerp(a.dirX, b.dirX, t),
        dirZ: lerp(a.dirZ, b.dirZ, t),
        outX: lerp(a.outX, b.outX, t),
        outZ: lerp(a.outZ, b.outZ, t),
        halfWidth: lerp(a.halfWidth, b.halfWidth, t),
      };
    }
  }
  const last = CLIMB_LUT[CLIMB_LUT.length - 1];
  return last;
}

export function getOffRoadClimbWaypoints(): ControlPoint3D[] {
  return CLIMB_CONTROL_POINTS.map((p) => ({ ...p }));
}

export function getOffRoadClimbPolyline(step = 3): WorldPoint2D[] {
  const pts: WorldPoint2D[] = [];
  for (let i = 0; i < CLIMB_LUT.length; i += step) {
    pts.push({ x: CLIMB_LUT[i].x, z: CLIMB_LUT[i].z });
  }
  const last = CLIMB_LUT[CLIMB_LUT.length - 1];
  pts.push({ x: last.x, z: last.z });
  return pts;
}

/**
 * Evaluates the winding South climb surface height, twin ruts, muddy bog patch,
 * short steeper pitch undulations, and hillside blend mask.
 */
export function sampleOffRoadClimb(x: number, z: number): OffRoadClimbSample {
  if (x < -46 || x > 58 || z < 10 || z > 130) {
    return {
      onRoute: false,
      routeFactor: 0,
      mudFactor: 0,
      rutFactor: 0,
      targetHeight: 0,
      blendWeight: 0,
      diggable: true,
    };
  }

  let bestIdx = 0;
  let bestDistSq = Infinity;
  let bestT = 0;
  let bestX = CLIMB_LUT[0].x;
  let bestZ = CLIMB_LUT[0].z;

  for (let i = 0; i < CLIMB_LUT.length - 1; i++) {
    const a = CLIMB_LUT[i];
    const b = CLIMB_LUT[i + 1];
    const abx = b.x - a.x;
    const abz = b.z - a.z;
    const abLenSq = abx * abx + abz * abz || 1e-6;
    const t = clamp(((x - a.x) * abx + (z - a.z) * abz) / abLenSq, 0, 1);
    const px = a.x + abx * t;
    const pz = a.z + abz * t;
    const dSq = (x - px) * (x - px) + (z - pz) * (z - pz);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestIdx = i;
      bestT = t;
      bestX = px;
      bestZ = pz;
    }
  }

  const a = CLIMB_LUT[bestIdx];
  const b = CLIMB_LUT[bestIdx + 1];
  const s = lerp(a.s, b.s, bestT);
  const frac = s / Math.max(1, CLIMB_TOTAL_LENGTH);
  const centerY = lerp(a.y, b.y, bestT);
  const outX = lerp(a.outX, b.outX, bestT);
  const outZ = lerp(a.outZ, b.outZ, bestT);
  const halfW = lerp(a.halfWidth, b.halfWidth, bestT);
  const dist = Math.sqrt(bestDistSq);
  const signedLat = (x - bestX) * outX + (z - bestZ) * outZ;

  // Summit turnaround disk at (4, 94) widens cleanly to radius 11 m
  const summitDist = Math.hypot(x - OFFROAD_SUMMIT_CENTER.x, z - OFFROAD_SUMMIT_CENTER.z);
  const effDist = Math.min(dist, Math.max(0, summitDist - 5.2));
  const blendWeight =
    (1 - smoothstep(halfW + 1.5, halfW + 12.0, effDist)) *
    smoothstep(14.5, 20.5, z);

  if (blendWeight <= 0.002) {
    return {
      onRoute: false,
      routeFactor: 0,
      mudFactor: 0,
      rutFactor: 0,
      targetHeight: 0,
      blendWeight: 0,
      diggable: true,
    };
  }

  const routeFactor =
    (1 - smoothstep(halfW - 0.3, halfW + 1.6, effDist)) *
    smoothstep(14.5, 20.0, z);

  // Subtle short steeper pitch waves (creates brief 26-29 deg pushes separated by gentler sections)
  // Suppressed on Switchback 1 (frac ~0.36), Switchback 2 (frac ~0.72), Summit (frac > 0.90), and entry (< 0.08)
  const restSuppress =
    1 -
    Math.max(
      1 - smoothstep(0.04, 0.10, frac),
      smoothstep(0.89, 0.95, frac),
      1 - smoothstep(0.04, 0.09, Math.abs(frac - 0.36)),
      1 - smoothstep(0.04, 0.09, Math.abs(frac - 0.72)),
    );
  const pitchWave = Math.sin(s * 0.22) * 0.22 * restSuppress;
  const trailBump = Math.sin(s * 0.55 + signedLat * 0.4) * 0.09 * restSuppress * routeFactor;

  // Twin wheel ruts offset around +/- 1.35 m along climbing stretches (subtle concave tracks)
  const rutEnvL = Math.exp(-((signedLat - 1.35) * (signedLat - 1.35)) / 0.42);
  const rutEnvR = Math.exp(-((signedLat + 1.35) * (signedLat + 1.35)) / 0.42);
  const rutRaw = Math.max(rutEnvL, rutEnvR) * restSuppress * routeFactor;
  const rutDepth = rutRaw * 0.17;

  // Muddy bog patch along Leg 2 (~frac 0.47 .. 0.57 near (9, 57))
  const mudLon = smoothstep(0.45, 0.49, frac) * (1 - smoothstep(0.55, 0.59, frac));
  const mudFactor = clamp(mudLon * (1 - smoothstep(halfW * 0.55, halfW + 0.8, dist)), 0, 1);
  const mudSag = mudFactor * 0.16;

  // Side shoulder camber lip (slight natural earth bank outer side)
  const targetHeight = centerY + pitchWave + trailBump - rutDepth - mudSag;
  void effDist;
  void halfW;

  return {
    onRoute: routeFactor > 0.25,
    routeFactor,
    mudFactor,
    rutFactor: clamp(rutRaw, 0, 1),
    targetHeight,
    blendWeight,
    diggable: true,
  };
}

/**
 * Computes broad hillside baseline mask for the South Climb corridor above base (z > 14),
 * converting the former 45-degree cliff wall into a natural 16-24 degree forested ridge.
 */
export function sampleSouthHillsideCorridor(x: number, z: number): {
  corridorWeight: number;
  hillTargetHeight: number;
} {
  if (z < 12 || z > 158 || x < -68 || x > 74) {
    return { corridorWeight: 0, hillTargetHeight: 0 };
  }
  const baseDist = Math.hypot(x, z);
  const latFactor =
    (1 - smoothstep(34, 72, Math.abs(x - 8))) *
    smoothstep(21.5, 29.5, z) *
    smoothstep(24, 30, baseDist) *
    (1 - smoothstep(110, 158, z));
  if (latFactor <= 0.002) {
    return { corridorWeight: 0, hillTargetHeight: 0 };
  }
  // Smooth continuous slope rising from 0.25 at z=16 to 29.3 at z=94 (Summit Overlook), tapering cleanly down to forest hills behind z=94..152
  const riseT = smoothstep(16, 94, z);
  const backFalloff = 1 - smoothstep(98, 154, z);
  const ridgeLat = 1 - smoothstep(20, 68, Math.abs(x - 7));
  const undulation = Math.sin(x * 0.08 + 0.5) * Math.cos(z * 0.07 - 0.3) * 1.1;
  const target = lerp(0.25, 28.8 * backFalloff + 15.8 * (1 - backFalloff), riseT * (0.45 + 0.55 * ridgeLat)) + undulation * riseT;
  return {
    corridorWeight: clamp(latFactor, 0, 1),
    hillTargetHeight: target,
  };
}

/**
 * Deterministic embedded climb rocks, exposed gnarled tree roots, and small stepped rock ledges
 * along the South off-road climb route (keeping main driving line passable for Loader & Excavator).
 */
export function getOffRoadClimbStaticProps(): {
  roots: OffRoadClimbLogOrRootProp[];
  rocks: OffRoadClimbRockProp[];
} {
  const roots: OffRoadClimbLogOrRootProp[] = [];
  const rocks: OffRoadClimbRockProp[] = [];

  // Exposed gnarled tree roots along wooded trail shoulders
  const rootDefs: ReadonlyArray<{ frac: number; lat: number; yawOff: number; len: number; rad: number }> = [
    { frac: 0.19, lat: -2.4, yawOff: 58, len: 3.1, rad: 0.17 },
    { frac: 0.30, lat: 2.3, yawOff: -52, len: 3.4, rad: 0.19 },
    { frac: 0.55, lat: -2.1, yawOff: 64, len: 3.2, rad: 0.18 },
    { frac: 0.65, lat: 2.2, yawOff: -68, len: 3.0, rad: 0.17 },
    { frac: 0.80, lat: -2.0, yawOff: 55, len: 3.5, rad: 0.2 },
  ];
  for (let i = 0; i < rootDefs.length; i++) {
    const rd = rootDefs[i];
    const pt = getOffRoadClimbPointAtFraction(rd.frac);
    const trailYaw = (Math.atan2(pt.dirX, pt.dirZ) * 180) / Math.PI;
    roots.push({
      id: `climb-root-${i}`,
      x: pt.x + pt.outX * rd.lat,
      z: pt.z + pt.outZ * rd.lat,
      yawDeg: trailYaw + rd.yawOff,
      radius: rd.rad,
      length: rd.len,
      crownAboveGround: rd.rad * 1.12,
    });
  }

  // Embedded side rocks + 3 small stepped climbable ledges on steeper rock pitches
  const rockDefs: ReadonlyArray<{
    frac: number;
    lat: number;
    sx: number;
    sy: number;
    sz: number;
    yawOff: number;
    kind: 'flatSlab' | 'wideOutcrop' | 'sharpChunk';
    isLedge: boolean;
  }> = [
    // Small climbable rock ledges (step height <= 0.32m so Jeep, Bikes, Loader, Excavator climb smoothly)
    { frac: 0.25, lat: 0.3, sx: 3.2, sy: 0.34, sz: 1.5, yawOff: 8, kind: 'flatSlab', isLedge: true },
    { frac: 0.61, lat: -0.2, sx: 3.4, sy: 0.36, sz: 1.6, yawOff: -6, kind: 'flatSlab', isLedge: true },
    { frac: 0.85, lat: 0.2, sx: 3.3, sy: 0.38, sz: 1.7, yawOff: 5, kind: 'flatSlab', isLedge: true },
    // Embedded boulder ribs along sides of trail
    { frac: 0.14, lat: 2.9, sx: 1.6, sy: 0.38, sz: 1.3, yawOff: 35, kind: 'wideOutcrop', isLedge: false },
    { frac: 0.34, lat: -2.8, sx: 1.7, sy: 0.42, sz: 1.4, yawOff: -42, kind: 'sharpChunk', isLedge: false },
    { frac: 0.44, lat: 2.6, sx: 1.5, sy: 0.36, sz: 1.3, yawOff: 19, kind: 'wideOutcrop', isLedge: false },
    { frac: 0.68, lat: 2.7, sx: 1.8, sy: 0.44, sz: 1.4, yawOff: -28, kind: 'sharpChunk', isLedge: false },
    { frac: 0.77, lat: -2.6, sx: 1.6, sy: 0.38, sz: 1.3, yawOff: 65, kind: 'wideOutcrop', isLedge: false },
    { frac: 0.91, lat: 2.8, sx: 1.7, sy: 0.40, sz: 1.5, yawOff: -55, kind: 'wideOutcrop', isLedge: false },
  ];

  for (let i = 0; i < rockDefs.length; i++) {
    const rk = rockDefs[i];
    const pt = getOffRoadClimbPointAtFraction(rk.frac);
    const trailYaw = (Math.atan2(pt.dirX, pt.dirZ) * 180) / Math.PI;
    rocks.push({
      id: rk.isLedge ? `climb-ledge-${i}` : `climb-rock-${i}`,
      x: pt.x + pt.outX * rk.lat,
      z: pt.z + pt.outZ * rk.lat,
      yawDeg: trailYaw + rk.yawOff,
      sx: rk.sx,
      sy: rk.sy,
      sz: rk.sz,
      kind: rk.kind,
      isLedge: rk.isLedge,
    });
  }

  return { roots, rocks };
}
