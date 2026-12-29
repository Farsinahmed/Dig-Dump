import {
  BoundingBox,
  Color,
  Entity,
  GraphicsDevice,
  Mesh,
  MeshInstance,
  PRIMITIVE_TRIANGLES,
  StandardMaterial,
  Vec3,
} from 'playcanvas';
import type {
  ModifiedMapCell,
  ModifiedTerrainChunkRecord,
  ProtectedFootprint,
  RaycastHit,
  TerrainStats,
  TerrainSurface,
  WaterSample,
} from './terrainTypes';
import { sampleBikeTrack, sampleOffRoadClimb, sampleSouthHillsideCorridor } from './bikeTrackAndClimb';
import { EXCAVATION_CONFIG } from '../vehicles/excavationConfig';
import { DugWaterFlowSystem, type DugWaterTerrainBridge } from './dugWaterFlow';
import type { ViewCullState } from './viewCulling';

export const FOREST_WORLD_SIZE = 2400;
export const FOREST_HALF_SIZE = 1200;
export const FOREST_CELL_SIZE = 2.0;
export const FOREST_CHUNK_CELLS = 40; // 80m x 80m chunks
export const FOREST_CHUNK_WORLD = FOREST_CELL_SIZE * FOREST_CHUNK_CELLS; // 80m
export const FOREST_CHUNKS_PER_SIDE = Math.round(FOREST_WORLD_SIZE / FOREST_CHUNK_WORLD); // 30
export const FOREST_STREAM_RADIUS = 1; // 3x3 = 9 active streamed chunks (240m x 240m)
export const FOREST_WATER_LEVEL = -0.35; // Reference level at bridge (z=0); water varies monotonically along river

export interface BridgeBounds {
  x: number;
  z: number;
  halfX: number;
  halfZ: number;
  deckY: number;
}

export const FOREST_BRIDGE: BridgeBounds = {
  x: 76,
  z: 0,
  halfX: 16.5,
  halfZ: 4.8,
  deckY: 2.35,
};

export const WATERFALL_POS = { x: -860, z: -880, topY: 46.0, poolY: 16.5 } as const;
export const WATERFALL_LIP = { x: -869.5, z: -889.5, surfaceY: 45.25 } as const;
export const LAKE_CENTER = { x: 840, z: 880, surfaceY: -9.5, radius: 78 } as const;
export const FOREST_FORD_CENTER = { x: 88, z: 70 } as const;

const NEIGHBOR_DX = [-1, 1, 0, 0, -1, 1, -1, 1] as const;
const NEIGHBOR_DZ = [0, 0, -1, 1, -1, -1, 1, 1] as const;
const NEIGHBOR_DIST = [1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2] as const;

const COLOR_GRASS_LUSH = new Color().fromString('#55A645');
const COLOR_GRASS_HIGH = new Color().fromString('#70B54B');
const COLOR_MOSSY_HIGHLAND = new Color().fromString('#467E39');
const COLOR_CLEARING = new Color().fromString('#DF964A');
const COLOR_BANK_GRAVEL = new Color().fromString('#C78446');
const COLOR_DUG = new Color().fromString('#9E3F18');
const COLOR_LOOSE = new Color().fromString('#CC6B28');
const COLOR_ROCK = new Color().fromString('#7D7F80');
const COLOR_QUARRY_GRAVEL = new Color().fromString('#8F918F');
const COLOR_TRACK_DIRT = new Color().fromString('#B86D35');
const COLOR_TRACK_BERM = new Color().fromString('#8A4A20');
const COLOR_CLIMB_TRAIL = new Color().fromString('#AD6E3E');
const COLOR_CLIMB_MUD = new Color().fromString('#553720');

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

function lerpColorBytes(
  a: Color,
  b: Color,
  t: number,
  out: Uint8Array,
  offset: number,
): void {
  const k = clamp(t, 0, 1);
  out[offset] = Math.round((a.r + (b.r - a.r) * k) * 255);
  out[offset + 1] = Math.round((a.g + (b.g - a.g) * k) * 255);
  out[offset + 2] = Math.round((a.b + (b.b - a.b) * k) * 255);
  out[offset + 3] = 255;
}

function isPointInFootprint(x: number, z: number, fp: ProtectedFootprint): boolean {
  if (fp.kind === 'circle') {
    const dx = x - fp.x;
    const dz = z - fp.z;
    return dx * dx + dz * dz <= fp.radius * fp.radius;
  }
  const dx = x - fp.x;
  const dz = z - fp.z;
  const cos = Math.cos(-fp.yawRad);
  const sin = Math.sin(-fp.yawRad);
  const lx = dx * cos - dz * sin;
  const lz = dx * sin + dz * cos;
  return Math.abs(lx) <= fp.halfWidth && Math.abs(lz) <= fp.halfLength;
}

function isCellProtected(x: number, z: number, footprints: readonly ProtectedFootprint[]): boolean {
  for (let i = 0; i < footprints.length; i++) {
    if (isPointInFootprint(x, z, footprints[i])) return true;
  }
  return false;
}

export interface RiverPathPoint {
  t: number;
  x: number;
  z: number;
  dirX: number;
  dirZ: number;
  surfaceY: number;
  halfWidth: number;
  bedDepth: number;
  flowSpeed: number;
}

const RIVER_STEPS = 96;
const RIVER_TABLE: RiverPathPoint[] = [];

function evalRawRiverXY(t: number): [number, number] {
  // Starts recessed inside plunge pool bowl flowing strictly SE (+dirX, +dirZ) through pool basin
  // before gently curving through bridge corridor (76, 0) at t=0.50 -> Lake (840, 880) at t=1.0
  const startX = WATERFALL_POS.x - Math.SQRT1_2 * 7.5;
  const startZ = WATERFALL_POS.z - Math.SQRT1_2 * 7.5;
  let x: number;
  let z: number;
  if (t <= 0.5) {
    const u = t / 0.5;
    const uCurve = u * u * (3 - 2 * u);
    const bridgeAlign = Math.sin(u * Math.PI);
    const curveX = lerp(startX, FOREST_BRIDGE.x, uCurve) - bridgeAlign * 65 * Math.sin(u * Math.PI * 2);
    const curveZ = lerp(startZ, 0, u) + bridgeAlign * 38;
    // Guide first 8% cleanly along canyon (+sqrt1_2, +sqrt1_2) axis so pool aligns flush with cliff
    const exitBlend = smoothstep(0.0, 0.16, t);
    const straightLen = t * 1850;
    const sx = startX + Math.SQRT1_2 * straightLen;
    const sz = startZ + Math.SQRT1_2 * straightLen;
    x = lerp(sx, curveX, exitBlend);
    z = lerp(sz, curveZ, exitBlend);
  } else {
    const v = (t - 0.5) / 0.5;
    const vEase = v * v;
    const meander = Math.sin(v * Math.PI * 2.2) * 58 * Math.sin(v * Math.PI);
    x = lerp(FOREST_BRIDGE.x, LAKE_CENTER.x, vEase) + meander;
    z = lerp(0, LAKE_CENTER.z, v);
  }
  return [x, z];
}

function evalRiverSurfaceY(t: number): number {
  // Level across the plunge pool basin (t <= 0.045), then strictly monotonic downhill to Lake
  if (t <= 0.045) {
    return WATERFALL_POS.poolY;
  }
  if (t <= 0.5) {
    const u = (t - 0.045) / (0.5 - 0.045);
    const eased = u * 0.8 + u * u * 0.2;
    return lerp(WATERFALL_POS.poolY, FOREST_WATER_LEVEL, eased);
  }
  if (t >= 0.9) {
    return LAKE_CENTER.surfaceY;
  }
  const v = (t - 0.5) / 0.4;
  return lerp(FOREST_WATER_LEVEL, LAKE_CENTER.surfaceY, v);
}

function initRiverTable(): void {
  if (RIVER_TABLE.length > 0) return;
  for (let i = 0; i <= RIVER_STEPS; i++) {
    const t = i / RIVER_STEPS;
    const [x, z] = evalRawRiverXY(t);
    const tPrev = Math.max(0, t - 0.004);
    const tNext = Math.min(1, t + 0.004);
    const [px, pz] = evalRawRiverXY(tPrev);
    const [nx, nz] = evalRawRiverXY(tNext);
    const dx = nx - px;
    const dz = nz - pz;
    const len = Math.hypot(dx, dz) || 1;
    const dirX = dx / len;
    const dirZ = dz / len;

    const surfaceY = evalRiverSurfaceY(t);

    // Vary width, depth, and flow speed naturally along the river
    let halfWidth = 12.5 + Math.sin(t * Math.PI * 7.0) * 2.8;
    let bedDepth = 1.45 + Math.sin(t * Math.PI * 9.0) * 0.45;
    let flowSpeed = 2.0;

    // Plunge pool widens naturally around waterfall base and blends downstream with zero seam
    if (t < 0.085) {
      const k = Math.pow(1 - t / 0.085, 1.35);
      halfWidth = lerp(halfWidth, 25.5, k);
      bedDepth = lerp(bedDepth, 3.4, k);
      flowSpeed = lerp(flowSpeed, 3.8, k);
    }
    // Narrow fast rapids (t ≈ 0.22 and t ≈ 0.68)
    const rapidA = Math.exp(-(((t - 0.22) / 0.055) ** 2));
    const rapidB = Math.exp(-(((t - 0.68) / 0.05) ** 2));
    const rapid = Math.max(rapidA, rapidB);
    halfWidth = lerp(halfWidth, 8.2, rapid);
    bedDepth = lerp(bedDepth, 0.72, rapid);
    flowSpeed = lerp(flowSpeed, 4.7, rapid);

    // Shallow rocky ford near bridge/base (t ≈ 0.54, z ≈ 68)
    const ford = Math.exp(-(((t - 0.54) / 0.028) ** 2));
    halfWidth = lerp(halfWidth, 14.5, ford);
    bedDepth = lerp(bedDepth, 0.36, ford);
    flowSpeed = lerp(flowSpeed, 1.4, ford);

    // Second deep pool downstream (t ≈ 0.78)
    const deepPool = Math.exp(-(((t - 0.78) / 0.04) ** 2));
    halfWidth = lerp(halfWidth, 19.5, deepPool);
    bedDepth = lerp(bedDepth, 2.75, deepPool);
    flowSpeed = lerp(flowSpeed, 0.9, deepPool);

    // Terminal Lake (t >= 0.88)
    if (t > 0.88) {
      const lk = smoothstep(0.88, 0.98, t);
      halfWidth = lerp(halfWidth, LAKE_CENTER.radius, lk);
      bedDepth = lerp(bedDepth, 3.4, lk);
      flowSpeed = lerp(flowSpeed, 0.25, lk);
    }

    RIVER_TABLE.push({
      t,
      x,
      z,
      dirX,
      dirZ,
      surfaceY,
      halfWidth,
      bedDepth,
      flowSpeed,
    });
  }
}

initRiverTable();

const UPPER_RIVER_STEPS = 36;
const UPPER_RIVER_TABLE: RiverPathPoint[] = [];

function evalUpperRiverXY(t: number): [number, number] {
  // Flows seamlessly from beyond far NW map corner (-1360, -1360) across elevated forested plateau
  // down a gentle winding meander straight onto the notched waterfall cliff overflow lip
  const startX = -1360;
  const startZ = -1360;
  const endX = WATERFALL_LIP.x;
  const endZ = WATERFALL_LIP.z;
  const meander = Math.sin(t * Math.PI * 2.1) * 34 * (1 - smoothstep(0.65, 1.0, t));
  const x = lerp(startX, endX, t) - meander * Math.SQRT1_2;
  const z = lerp(startZ, endZ, t) + meander * Math.SQRT1_2;
  return [x, z];
}

function initUpperRiverTable(): void {
  if (UPPER_RIVER_TABLE.length > 0) return;
  for (let i = 0; i <= UPPER_RIVER_STEPS; i++) {
    const t = i / UPPER_RIVER_STEPS;
    const [x, z] = evalUpperRiverXY(t);
    const [px, pz] = evalUpperRiverXY(Math.max(0, t - 0.006));
    const [nx, nz] = evalUpperRiverXY(Math.min(1, t + 0.006));
    const dx = nx - px;
    const dz = nz - pz;
    const len = Math.hypot(dx, dz) || 1;
    // Monotonically descends from 58.2 m highland stream down to 45.25 m overflow lip,
    // narrowing cleanly & accelerating toward the cliff edge!
    const steepTip = smoothstep(0.55, 1.0, t);
    const surfaceY = lerp(58.2, WATERFALL_LIP.surfaceY, t * 0.72 + steepTip * 0.28);
    // Tapers smoothly right into the notched waterfall sill width (~4.3m half-width)
    const halfWidth = lerp(12.2, 4.3, smoothstep(0.32, 1.0, t));
    const bedDepth = lerp(1.65, 0.85, smoothstep(0.65, 1.0, t));
    const flowSpeed = lerp(1.45, 5.85, steepTip * steepTip);
    UPPER_RIVER_TABLE.push({
      t,
      x,
      z,
      dirX: dx / len,
      dirZ: dz / len,
      surfaceY,
      halfWidth,
      bedDepth,
      flowSpeed,
    });
  }
}

initUpperRiverTable();

export function getUpperRiverPathPoints(): readonly RiverPathPoint[] {
  return UPPER_RIVER_TABLE;
}

export function getRiverPathPoints(): readonly RiverPathPoint[] {
  return RIVER_TABLE;
}

function getClosestFromTable(
  table: readonly RiverPathPoint[],
  worldX: number,
  worldZ: number,
): RiverPathPoint & { dist: number } {
  const maxStep = table.length - 1;
  let bestSeg = 0;
  let bestS = 0;
  let bestDistSq = Infinity;

  let coarseIdx = 0;
  let coarseD2 = Infinity;
  for (let i = 0; i <= maxStep; i += 3) {
    const p = table[i];
    const d2 = (worldX - p.x) ** 2 + (worldZ - p.z) ** 2;
    if (d2 < coarseD2) {
      coarseD2 = d2;
      coarseIdx = i;
    }
  }

  const lo = Math.max(0, coarseIdx - 5);
  const hi = Math.min(maxStep - 1, coarseIdx + 5);
  for (let i = lo; i <= hi; i++) {
    const p0 = table[i];
    const p1 = table[i + 1];
    const sx = p1.x - p0.x;
    const sz = p1.z - p0.z;
    const lenSq = sx * sx + sz * sz || 1;
    const s = clamp(((worldX - p0.x) * sx + (worldZ - p0.z) * sz) / lenSq, 0, 1);
    const cx = p0.x + sx * s;
    const cz = p0.z + sz * s;
    const d2 = (worldX - cx) ** 2 + (worldZ - cz) ** 2;
    if (d2 < bestDistSq) {
      bestDistSq = d2;
      bestSeg = i;
      bestS = s;
    }
  }

  const a = table[bestSeg];
  const b = table[bestSeg + 1];
  const dirX = lerp(a.dirX, b.dirX, bestS);
  const dirZ = lerp(a.dirZ, b.dirZ, bestS);
  const dLen = Math.hypot(dirX, dirZ) || 1;
  return {
    t: lerp(a.t, b.t, bestS),
    x: lerp(a.x, b.x, bestS),
    z: lerp(a.z, b.z, bestS),
    dirX: dirX / dLen,
    dirZ: dirZ / dLen,
    surfaceY: lerp(a.surfaceY, b.surfaceY, bestS),
    halfWidth: lerp(a.halfWidth, b.halfWidth, bestS),
    bedDepth: lerp(a.bedDepth, b.bedDepth, bestS),
    flowSpeed: lerp(a.flowSpeed, b.flowSpeed, bestS),
    dist: Math.sqrt(bestDistSq),
  };
}

export function getClosestUpperRiverPoint(worldX: number, worldZ: number): RiverPathPoint & { dist: number } {
  return getClosestFromTable(UPPER_RIVER_TABLE, worldX, worldZ);
}

export function getClosestRiverPoint(worldX: number, worldZ: number): RiverPathPoint & { dist: number } {
  return getClosestFromTable(RIVER_TABLE, worldX, worldZ);
}

export function getRiverCenterX(z: number): number {
  let best = RIVER_TABLE[0];
  let bestDz = Math.abs(z - best.z);
  for (let i = 1; i < RIVER_TABLE.length; i++) {
    const dz = Math.abs(z - RIVER_TABLE[i].z);
    if (dz < bestDz) {
      bestDz = dz;
      best = RIVER_TABLE[i];
    }
  }
  return best.x;
}

export interface ProceduralSample {
  base: number;
  loose: number;
  diggable: boolean;
  clearingFactor: number;
  riverDist: number;
  riverHalfW: number;
  waterfallBlocked: boolean;
  meadowFactor: number;
  waterSurfaceY: number;
  trackFactor: number;
  trackBermFactor: number;
  trackBlend: number;
  climbRouteFactor: number;
  climbMudFactor: number;
  climbBlend: number;
  climbCorridor: number;
}

/**
 * Deterministic 2.4 km x 2.4 km forest landscape height/biome sampler with
 * waterfall cliff + plunge pool at (-860, -880), monotonic downhill river,
 * variable depth/width/speed, bridge crossing at (76, 0), ford at z≈68,
 * terminal lake at (840, 880), construction clearing at (0,0), and loose stockpiles.
 */
export function sampleProceduralForest(x: number, z: number): ProceduralSample {
  const rv = getClosestRiverPoint(x, z);
  const riverDist = rv.dist;
  const halfW = rv.halfWidth;

  // Rolling forest hills
  const hillMacro =
    Math.sin(x * 0.0072 + 0.4) * Math.cos(z * 0.0068 - 0.2) * 10.5 +
    Math.cos(x * 0.0041 - z * 0.0049) * 7.5;
  const hillMid =
    Math.sin(x * 0.022 + z * 0.019) * 3.2 +
    Math.cos(x * 0.038 - z * 0.031) * 1.3;
  let hill = Math.max(0, hillMacro + hillMid + 3.6);

  // Construction base clearing near (0, 0)
  const baseDist = Math.hypot(x, z);
  const clearingFactor = 1 - smoothstep(26, 46, baseDist);

  // Scattered forest clearings
  const mCell = Math.sin(x * 0.014) * Math.cos(z * 0.014);
  const meadowFactor = clamp(smoothstep(0.62, 0.9, mCell) * (1 - clearingFactor), 0, 1);

  // Blend surrounding hills smoothly down toward river valley elevation
  const valleyMask = 1 - smoothstep(halfW + 4, halfW + 46, riverDist);
  hill *= 1 - Math.max(clearingFactor, valleyMask * 0.94, meadowFactor * 0.72);

  // Elevation follows smooth baseline between 0.25 at clearing and local river elevation
  const regionalBaseline = lerp(0.25, rv.surfaceY + 2.2, smoothstep(55, 160, baseDist));
  let base = regionalBaseline + hill;

  // Carve lower river channel (monotonically following rv.surfaceY - rv.bedDepth)
  const riverCarve = 1 - smoothstep(Math.max(2, halfW * 0.35), halfW + 3.5, riverDist);
  const channelFloor = rv.surfaceY - rv.bedDepth;
  const bankShoulder = rv.surfaceY + 1.15;
  base = base * (1 - valleyMask * 0.85) + bankShoulder * (valleyMask * 0.85);
  base = base * (1 - riverCarve) + channelFloor * riverCarve;

  // Match horseshoe arch strictly behind buildContinuousCliffMesh (`wallFrontAlongBack`)
  // and flatten all hills inside the front plunge amphitheater so brown terrain NEVER pokes through rock!
  const relWfX = x - WATERFALL_POS.x;
  const relWfZ = z - WATERFALL_POS.z;
  const alongBack = -(relWfX * Math.SQRT1_2 + relWfZ * Math.SQRT1_2);
  const latEscarp = -relWfX * Math.SQRT1_2 + relWfZ * Math.SQRT1_2;
  let waterfallBlocked = false;
  let activeRiverDist = riverDist;
  let activeRiverHalfW = halfW;
  let activeWaterY = rv.surfaceY;

  const latNorm48 = clamp(Math.abs(latEscarp) / 48, 0, 1);
  const cliffEdgeCurve = 15.8 - latNorm48 * latNorm48 * 13.8;
  const amphDist = Math.hypot(relWfX, relWfZ);
  if (alongBack < cliffEdgeCurve + 2.0 && alongBack > -42 && Math.abs(latEscarp) < 54) {
    const bowlBlend =
      (1 - smoothstep(28, 54, Math.abs(latEscarp))) *
      smoothstep(-42, -22, alongBack) *
      (1 - smoothstep(cliffEdgeCurve - 1.5, cliffEdgeCurve + 2.0, alongBack));
    const poolFloor = rv.surfaceY - (riverCarve > 0.2 ? rv.bedDepth : 0.4);
    base = lerp(base, Math.min(base, poolFloor), clamp(bowlBlend + (amphDist < 34 ? 0.65 : 0), 0, 1));
  }

  const slopeSpreadRun = 9.0 + smoothstep(46, 320, Math.abs(latEscarp)) * 120.0;
  if (alongBack > cliffEdgeCurve - 1.0) {
    const behindWall = smoothstep(cliffEdgeCurve, cliffEdgeCurve + slopeSpreadRun, alongBack);
    const broadHighlandMask = smoothstep(1150, 260, Math.abs(latEscarp)) * behindWall;
    if (broadHighlandMask > 0.015) {
      const upRv = getClosestUpperRiverPoint(x, z);
      const ridgeH =
        Math.max(0, Math.sin(x * 0.011 + 0.7) * Math.cos(z * 0.009 - 0.3) * 7.8 + 5.2) +
        Math.sin(x * 0.028 - z * 0.022) * 2.2;
      const upValleyMask = 1 - smoothstep(upRv.halfWidth + 2.5, upRv.halfWidth + 32, upRv.dist);
      const plateauHeight = upRv.surfaceY + 2.4 + ridgeH * (1 - upValleyMask * 0.92);
      const upCarve = 1 - smoothstep(Math.max(1.8, upRv.halfWidth * 0.42), upRv.halfWidth + 3.2, upRv.dist);
      const upTarget = plateauHeight * (1 - upCarve) + (upRv.surfaceY - upRv.bedDepth) * upCarve;

      // Keep wall rise strictly recessed behind stone cliff until top lip
      const wallRecess = (1 - smoothstep(12, 46, Math.abs(latEscarp))) * (1 - behindWall);
      base = Math.max(base, lerp(rv.surfaceY - 0.6, upTarget - wallRecess * 4.2, broadHighlandMask));
      waterfallBlocked = behindWall > 0.005 && behindWall < 0.99 && Math.abs(latEscarp) < 120;
      if (behindWall > 0.42) {
        activeRiverDist = upRv.dist;
        activeRiverHalfW = upRv.halfWidth;
        activeWaterY = upRv.surfaceY;
      }
    }
  }

  // Construction yard quarry floor leveling + subtle uneven fractured stone undulations
  const isWorkstationPad = x >= -45.5 && x <= -9.5 && z >= -42.5 && z <= -3.5;
  const isVehicleBayApron = x >= -20 && x <= 12 && z >= -26 && z <= 4;
  const quarryMicro =
    clearingFactor > 0.2 && !isWorkstationPad && !isVehicleBayApron
      ? (Math.sin(x * 0.44 + z * 0.21) * Math.cos(z * 0.41 - x * 0.17) * 0.09 +
          Math.cos(x * 0.92 - z * 0.85) * 0.045) *
        clearingFactor
      : 0;
  base = base * (1 - clearingFactor) + (0.25 + quarryMicro) * clearingFactor;

  const isEastBridgeRoad = x > 14 && Math.abs(z) < 10.5;
  const nearWorkstation = x >= -42.8 && x <= -11.2 && z >= -38.5 && z <= -4.8;
  const southHill = sampleSouthHillsideCorridor(x, z);
  const onQuarryArc = (x < 16 || Math.abs(z) > 13) && !isEastBridgeRoad && !nearWorkstation;
  if (onQuarryArc && baseDist > 24 && baseDist < 48) {
    // Irregular broken quarry bench ledges (varied heights with natural rock shelves)
    const isRampGap = (x > 4 && z > 12 && z < 26) || (z > 14 && x > -24 && southHill.corridorWeight > 0.25);
    if (!isRampGap) {
      const shelfWave = 0.82 + 0.34 * Math.sin(x * 0.19 - z * 0.17);
      const bench1 = smoothstep(25.5, 29.0, baseDist) * (1 - smoothstep(42.5, 47.0, baseDist));
      const bench2 = smoothstep(32.5, 36.0, baseDist) * (1 - smoothstep(42.5, 47.0, baseDist));
      base = Math.max(base, 0.25 + (bench1 * 1.9 + bench2 * 2.15) * shelfWave);
    }
  }
  if (southHill.corridorWeight > 0.002) {
    base = lerp(base, southHill.hillTargetHeight, southHill.corridorWeight);
  }

  // Timber bridge East & West approach ramps at z = 0 (flush abutment into bridge deck ends, gentle side taper)
  const laneDistZ = Math.abs(z);
  const inBridgeLaneZ = 1 - smoothstep(4.6, 11.4, laneDistZ);
  if (inBridgeLaneZ > 0.001) {
    if (x >= 34 && x <= 62.5) {
      const rT = smoothstep(34, 59.8, x);
      const rampTarget = 0.25 + rT * (FOREST_BRIDGE.deckY - 0.28);
      const edgeWeight = x <= 60.2 ? inBridgeLaneZ : inBridgeLaneZ * (1 - smoothstep(60.2, 62.5, x));
      base = lerp(base, rampTarget, clamp(edgeWeight, 0, 1));
    } else if (x >= 89.5 && x <= 116) {
      const rT = 1 - smoothstep(92.2, 116, x);
      const rampTarget = 0.25 + rT * (FOREST_BRIDGE.deckY - 0.28);
      const edgeWeight = x >= 91.8 ? inBridgeLaneZ : inBridgeLaneZ * smoothstep(89.5, 91.8, x);
      base = lerp(base, rampTarget, clamp(edgeWeight, 0, 1));
    }
  }

  // Quarry dirt & gravel stockpiles leaving wide center apron (-18..+18) clear for driving & maneuvering
  const moundA = Math.hypot(x + 14, z - 14);
  const moundB = Math.hypot(x - 14, z - 18);
  const moundC = Math.hypot(x - 12, z + 24);
  const bankMudMask =
    riverDist >= halfW - 1.0 && riverDist <= halfW + 4.4 && clearingFactor < 0.25 && Math.abs(z) > 6
      ? Math.sin(riverDist * 0.7) * 0.1 + 0.3
      : 0;
  const loose =
    (moundA < 8.5 ? (1 - smoothstep(2.2, 8.5, moundA)) * 1.75 : 0) +
    (moundB < 8.0 ? (1 - smoothstep(2.0, 8.0, moundB)) * 1.45 : 0) +
    (moundC < 7.5 ? (1 - smoothstep(1.8, 7.5, moundC)) * 1.35 : 0) +
    Math.max(0, bankMudMask);

  // Sculpt NW elevated Dirt Bike Track loop & NE Base Access Path (outside quarry & river)
  const bikeTrack = sampleBikeTrack(x, z);
  if (bikeTrack.hasHeightOverride) {
    base = lerp(base, bikeTrack.targetHeight, bikeTrack.blendWeight);
  }

  // Sculpt Winding South Off-Road Climb Route above quarry base (18-25 deg + switchbacks + mud bog)
  const offRoadClimb = sampleOffRoadClimb(x, z);
  if (offRoadClimb.blendWeight > 0.002) {
    base = lerp(base, offRoadClimb.targetHeight, offRoadClimb.blendWeight);
  }

  // Flatten & cut hillside cleanly around the enlarged Garage, West ramp & Outdoor Paint Bay AFTER track/hill skirts
  const wsPadBlend =
    (1 - smoothstep(17.5, 23.5, Math.abs(x + 27.0))) *
    (1 - smoothstep(18.5, 24.5, Math.abs(z + 22.0)));
  if (wsPadBlend > 0.001) {
    base = lerp(base, 0.25, wsPadBlend);
  }

  // Concrete bridge abutments, garage slab/ramp, waterfall rock cliff, and deep riverbed cannot be dug;
  // ALL other soil across forest, hills, riverbanks, dirt bike track, off-road climb & slopes is diggable!
  const nearBridgeAbutment =
    Math.abs(z) < 7 && (Math.abs(x - 59.5) < 4.5 || Math.abs(x - 92.5) < 4.5);
  const isDeepRiverbed =
    activeRiverDist < Math.max(1.2, activeRiverHalfW * 0.52) && base < activeWaterY - 0.55;
  const isSolidCliff = waterfallBlocked;

  const finalLoose =
    offRoadClimb.mudFactor > 0.08
      ? offRoadClimb.mudFactor * 0.65
      : bikeTrack.blendWeight > 0.35 || offRoadClimb.blendWeight > 0.35
        ? 0
        : loose;

  return {
    base,
    loose: finalLoose,
    diggable:
      !nearBridgeAbutment &&
      !isDeepRiverbed &&
      !isSolidCliff &&
      !nearWorkstation,
    clearingFactor,
    riverDist: activeRiverDist,
    riverHalfW: activeRiverHalfW,
    waterfallBlocked,
    meadowFactor,
    waterSurfaceY: activeWaterY,
    trackFactor: Math.max(bikeTrack.trackFactor, bikeTrack.pathFactor),
    trackBermFactor: bikeTrack.bermFactor,
    trackBlend: bikeTrack.blendWeight,
    climbRouteFactor: offRoadClimb.routeFactor,
    climbMudFactor: offRoadClimb.mudFactor,
    climbBlend: offRoadClimb.blendWeight,
    climbCorridor: southHill.corridorWeight,
  };
}

interface SparseChunkData {
  cx: number;
  cz: number;
  key: string;
  base: Float32Array;
  loose: Float32Array;
  initialBase: Float32Array;
  initialLoose: Float32Array;
  diggable: Uint8Array;
  dirtyMesh: boolean;
}

interface TerrainSubChunk {
  qx: number;
  qz: number;
  mesh: Mesh;
  entity: Entity;
  bounds: BoundingBox;
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  colors: Uint8Array;
}

interface PooledChunkMesh {
  assignedKey: string | null;
  cx: number;
  cz: number;
  entity: Entity;
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  colors: Uint8Array;
  cachedBase: Float32Array;
  cachedLoose: Float32Array;
  cachedDiggable: Uint8Array;
  subChunks: TerrainSubChunk[];
}

interface HorizonWingMesh {
  edgeIdx: number;
  entity: Entity;
  mesh: Mesh;
  bounds: BoundingBox;
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  colors: Uint8Array;
}

/**
 * Streamed 2.4 km x 2.4 km (~6 km²) deformable forest terrain with sparse chunk storage,
 * two-layer volume conservation, waterfall cliff, monotonic river, bridge, ford, lake,
 * and distant low-draw-call horizon skirt.
 */
export class ForestTerrain implements TerrainSurface, DugWaterTerrainBridge {
  readonly worldSize = FOREST_WORLD_SIZE;
  readonly halfSize = FOREST_HALF_SIZE;
  readonly cellSize = FOREST_CELL_SIZE;
  readonly cellArea = FOREST_CELL_SIZE * FOREST_CELL_SIZE;
  readonly chunkCells = FOREST_CHUNK_CELLS;
  readonly vertsPerChunkSide = FOREST_CHUNK_CELLS + 1;
  readonly chunkCountPerSide = FOREST_CHUNKS_PER_SIDE;
  readonly angleOfReposeSlope = EXCAVATION_CONFIG.terrain.angleOfReposeSlope;
  readonly maxDigDepth = EXCAVATION_CONFIG.terrain.maxDigDepthM;
  readonly maxPileHeight = EXCAVATION_CONFIG.terrain.maxPileHeightM;

  private readonly modifiedChunks = new Map<string, SparseChunkData>();
  private readonly chunkPool: PooledChunkMesh[] = [];
  private readonly chunkByKey = new Map<string, PooledChunkMesh>();
  private readonly horizonWings: HorizonWingMesh[] = [];
  private readonly rootEntity: Entity | null;
  private horizonEntity: Entity | null = null;
  private readonly device: GraphicsDevice | null;

  private streamCenterCx = Math.floor(FOREST_HALF_SIZE / FOREST_CHUNK_WORLD);
  private streamCenterCz = Math.floor(FOREST_HALF_SIZE / FOREST_CHUNK_WORLD);
  private rainLevelBoost = 0;
  private wetnessFactor = 0;
  private lastRebuildMs = 0;
  private lastDirtyChunks = 0;
  private lastMeshFlushMs = 0;
  private hasPendingMeshFlush = false;
  private maxDirtyPerFrame = 3;
  private deformationRevision = 0;
  private modifiedMapCacheRev = -1;
  private modifiedMapWaterVer = -1;
  private modifiedMapCache: ModifiedMapCell[] = [];
  private waterFlow: DugWaterFlowSystem | null = null;

  private readonly normalScratch = new Vec3();
  private readonly relaxExcesses = new Float64Array(8);
  private readonly relaxNeighborIds: Array<{ key: string; ix: number; iz: number } | null> =
    new Array(8).fill(null);
  private readonly relaxNeighborCaps = new Float64Array(8);

  constructor(
    device: GraphicsDevice | null = null,
    material: StandardMaterial | null = null,
    initialCenterX?: number,
    initialCenterZ?: number,
  ) {
    this.device = device;
    this.rootEntity = device ? new Entity('ForestTerrainRoot') : null;
    if (typeof initialCenterX === 'number' && typeof initialCenterZ === 'number') {
      this.streamCenterCx = clamp(
        this.worldToChunkCoord(initialCenterX),
        FOREST_STREAM_RADIUS,
        this.chunkCountPerSide - 1 - FOREST_STREAM_RADIUS,
      );
      this.streamCenterCz = clamp(
        this.worldToChunkCoord(initialCenterZ),
        FOREST_STREAM_RADIUS,
        this.chunkCountPerSide - 1 - FOREST_STREAM_RADIUS,
      );
    }

    if (device && material && this.rootEntity) {
      this.initChunkPool(device, material);
      this.horizonEntity = this.buildHorizonSkirt(device, material);
      this.rootEntity.addChild(this.horizonEntity);
      this.rebuildVisiblePool();
    }
  }

  getRootEntity(): Entity | null {
    return this.rootEntity;
  }

  getStats(): TerrainStats {
    const activeChunks = (FOREST_STREAM_RADIUS * 2 + 1) ** 2;
    return {
      cellSize: this.cellSize,
      cellsPerSide: Math.round(this.worldSize / this.cellSize),
      totalTriangles: activeChunks * FOREST_CHUNK_CELLS * FOREST_CHUNK_CELLS * 2,
      chunkCount: activeChunks,
      lastRebuildMs: this.lastRebuildMs,
      lastDirtyChunks: this.lastDirtyChunks,
    };
  }

  private chunkKey(cx: number, cz: number): string {
    return `${cx},${cz}`;
  }

  private worldToChunkCoord(w: number): number {
    return clamp(Math.floor((w + this.halfSize) / FOREST_CHUNK_WORLD), 0, this.chunkCountPerSide - 1);
  }

  private getOrCreateSparseChunk(cx: number, cz: number): SparseChunkData {
    const key = this.chunkKey(cx, cz);
    const existing = this.modifiedChunks.get(key);
    if (existing) return existing;

    const side = this.vertsPerChunkSide;
    const count = side * side;
    const base = new Float32Array(count);
    const loose = new Float32Array(count);
    const initialBase = new Float32Array(count);
    const initialLoose = new Float32Array(count);
    const diggable = new Uint8Array(count);

    const originX = -this.halfSize + cx * FOREST_CHUNK_WORLD;
    const originZ = -this.halfSize + cz * FOREST_CHUNK_WORLD;

    for (let lz = 0; lz < side; lz++) {
      const wz = originZ + lz * this.cellSize;
      for (let lx = 0; lx < side; lx++) {
        const wx = originX + lx * this.cellSize;
        const s = sampleProceduralForest(wx, wz);
        const i = lz * side + lx;
        base[i] = s.base;
        initialBase[i] = s.base;
        loose[i] = s.loose;
        initialLoose[i] = s.loose;
        diggable[i] = s.diggable ? 1 : 0;
      }
    }

    const chunk: SparseChunkData = {
      cx,
      cz,
      key,
      base,
      loose,
      initialBase,
      initialLoose,
      diggable,
      dirtyMesh: true,
    };
    this.modifiedChunks.set(key, chunk);
    return chunk;
  }

  private sampleVertexAtGrid(gx: number, gz: number): { base: number; loose: number; diggable: boolean; dugDepth: number } {
    const cx = clamp(Math.floor(gx / this.chunkCells), 0, this.chunkCountPerSide - 1);
    const cz = clamp(Math.floor(gz / this.chunkCells), 0, this.chunkCountPerSide - 1);
    const lx = gx - cx * this.chunkCells;
    const lz = gz - cz * this.chunkCells;
    const key = this.chunkKey(cx, cz);
    const sparse = this.modifiedChunks.get(key);
    if (sparse) {
      const idx = lz * this.vertsPerChunkSide + lx;
      return {
        base: sparse.base[idx],
        loose: sparse.loose[idx],
        diggable: sparse.diggable[idx] === 1,
        dugDepth: Math.max(0, sparse.initialBase[idx] - sparse.base[idx]),
      };
    }
    const pooled = this.chunkByKey.get(key);
    if (pooled) {
      const idx = lz * this.vertsPerChunkSide + lx;
      return {
        base: pooled.cachedBase[idx],
        loose: pooled.cachedLoose[idx],
        diggable: pooled.cachedDiggable[idx] === 1,
        dugDepth: 0,
      };
    }
    const wx = -this.halfSize + gx * this.cellSize;
    const wz = -this.halfSize + gz * this.cellSize;
    const s = sampleProceduralForest(wx, wz);
    return { base: s.base, loose: s.loose, diggable: s.diggable, dugDepth: 0 };
  }

  private setVertexAtGrid(gx: number, gz: number, baseVal: number, looseVal: number): void {
    const baseCx = clamp(Math.floor(gx / this.chunkCells), 0, this.chunkCountPerSide - 1);
    const baseCz = clamp(Math.floor(gz / this.chunkCells), 0, this.chunkCountPerSide - 1);
    const modX = gx % this.chunkCells;
    const modZ = gz % this.chunkCells;

    const candidates: Array<[number, number, number, number]> = [
      [baseCx, baseCz, gx - baseCx * this.chunkCells, gz - baseCz * this.chunkCells],
    ];
    if (modX === 0 && baseCx > 0) {
      candidates.push([baseCx - 1, baseCz, this.chunkCells, gz - baseCz * this.chunkCells]);
    }
    if (modZ === 0 && baseCz > 0) {
      candidates.push([baseCx, baseCz - 1, gx - baseCx * this.chunkCells, this.chunkCells]);
    }
    if (modX === 0 && modZ === 0 && baseCx > 0 && baseCz > 0) {
      candidates.push([baseCx - 1, baseCz - 1, this.chunkCells, this.chunkCells]);
    }

    let changed = false;
    for (const [cx, cz, lx, lz] of candidates) {
      const ch = this.getOrCreateSparseChunk(cx, cz);
      const idx = lz * this.vertsPerChunkSide + lx;
      if (Math.abs(ch.base[idx] - baseVal) > 1e-6 || Math.abs(ch.loose[idx] - looseVal) > 1e-6) {
        changed = true;
      }
      ch.base[idx] = baseVal;
      ch.loose[idx] = looseVal;
      ch.dirtyMesh = true;
    }

    if (changed) {
      this.deformationRevision++;
      // Keep normals seamless across adjacent chunks when editing within 1 cell of a border
      if (modX <= 1 && baseCx > 0) {
        const nb = this.modifiedChunks.get(this.chunkKey(baseCx - 1, baseCz));
        if (nb) nb.dirtyMesh = true;
      } else if (modX >= this.chunkCells - 1 && baseCx + 1 < this.chunkCountPerSide) {
        const nb = this.modifiedChunks.get(this.chunkKey(baseCx + 1, baseCz));
        if (nb) nb.dirtyMesh = true;
      }
      if (modZ <= 1 && baseCz > 0) {
        const nb = this.modifiedChunks.get(this.chunkKey(baseCx, baseCz - 1));
        if (nb) nb.dirtyMesh = true;
      } else if (modZ >= this.chunkCells - 1 && baseCz + 1 < this.chunkCountPerSide) {
        const nb = this.modifiedChunks.get(this.chunkKey(baseCx, baseCz + 1));
        if (nb) nb.dirtyMesh = true;
      }
    }
  }

  getDeformationRevision(): number {
    return this.deformationRevision;
  }

  isDiggableAt(worldX: number, worldZ: number): boolean {
    const maxG = this.chunkCountPerSide * this.chunkCells;
    const ix = clamp(Math.round((worldX + this.halfSize) / this.cellSize), 0, maxG);
    const iz = clamp(Math.round((worldZ + this.halfSize) / this.cellSize), 0, maxG);
    return this.sampleVertexAtGrid(ix, iz).diggable;
  }

  isSoilDisturbedAt(worldX: number, worldZ: number, radius = 1.6): boolean {
    if (this.modifiedChunks.size === 0) return false;
    const maxG = this.chunkCountPerSide * this.chunkCells;
    const minIx = clamp(Math.floor((worldX - radius + this.halfSize) / this.cellSize), 0, maxG);
    const maxIx = clamp(Math.ceil((worldX + radius + this.halfSize) / this.cellSize), 0, maxG);
    const minIz = clamp(Math.floor((worldZ - radius + this.halfSize) / this.cellSize), 0, maxG);
    const maxIz = clamp(Math.ceil((worldZ + radius + this.halfSize) / this.cellSize), 0, maxG);
    const rSq = radius * radius;

    for (let gz = minIz; gz <= maxIz; gz++) {
      const wz = -this.halfSize + gz * this.cellSize;
      const dz = wz - worldZ;
      for (let gx = minIx; gx <= maxIx; gx++) {
        const wx = -this.halfSize + gx * this.cellSize;
        const dx = wx - worldX;
        if (dx * dx + dz * dz > rSq) continue;
        const cx = clamp(Math.floor(gx / this.chunkCells), 0, this.chunkCountPerSide - 1);
        const cz = clamp(Math.floor(gz / this.chunkCells), 0, this.chunkCountPerSide - 1);
        const sparse = this.modifiedChunks.get(this.chunkKey(cx, cz));
        if (!sparse) continue;
        const lx = gx - cx * this.chunkCells;
        const lz = gz - cz * this.chunkCells;
        const idx = lz * this.vertsPerChunkSide + lx;
        const dug = sparse.initialBase[idx] - sparse.base[idx];
        const pile = Math.abs(sparse.loose[idx] - sparse.initialLoose[idx]);
        if (dug > 0.08 || pile > 0.16) return true;
      }
    }
    return false;
  }

  attachWaterFlow(flow: DugWaterFlowSystem | null): void {
    this.waterFlow = flow;
    this.modifiedMapWaterVer = -1;
  }

  getWaterFlow(): DugWaterFlowSystem | null {
    return this.waterFlow;
  }

  getModifiedChunkCoords(): Array<{ cx: number; cz: number }> {
    const out: Array<{ cx: number; cz: number }> = [];
    for (const ch of this.modifiedChunks.values()) {
      out.push({ cx: ch.cx, cz: ch.cz });
    }
    return out;
  }

  sampleGridCellForWater(
    gx: number,
    gz: number,
  ): { groundY: number; dugDepth: number; diggable: boolean } {
    const maxG = this.chunkCountPerSide * this.chunkCells;
    const cx = clamp(gx, 0, maxG);
    const cz = clamp(gz, 0, maxG);
    const v = this.sampleVertexAtGrid(cx, cz);
    return {
      groundY: v.base + v.loose,
      dugDepth: v.dugDepth,
      diggable: v.diggable,
    };
  }

  sampleProceduralRiverForWater(worldX: number, worldZ: number) {
    const alongBack =
      -(worldX - WATERFALL_POS.x) * Math.SQRT1_2 - (worldZ - WATERFALL_POS.z) * Math.SQRT1_2;
    const isUpper = alongBack > 14 && worldX < WATERFALL_POS.x + 80 && worldZ < WATERFALL_POS.z + 80;
    const rv = isUpper
      ? getClosestUpperRiverPoint(worldX, worldZ)
      : getClosestRiverPoint(worldX, worldZ);
    return {
      dist: rv.dist,
      halfWidth: rv.halfWidth,
      surfaceY: rv.surfaceY,
      dirX: rv.dirX,
      dirZ: rv.dirZ,
      flowSpeed: rv.flowSpeed,
      t: rv.t,
    };
  }

  markChunkDirtyAtGrid(gx: number, gz: number): void {
    const maxG = this.chunkCountPerSide * this.chunkCells;
    const cGx = clamp(gx, 0, maxG);
    const cGz = clamp(gz, 0, maxG);
    const cx = clamp(Math.floor(cGx / this.chunkCells), 0, this.chunkCountPerSide - 1);
    const cz = clamp(Math.floor(cGz / this.chunkCells), 0, this.chunkCountPerSide - 1);
    const lx = cGx - cx * this.chunkCells;
    const lz = cGz - cz * this.chunkCells;
    const mark = (mcx: number, mcz: number) => {
      if (mcx < 0 || mcx >= this.chunkCountPerSide || mcz < 0 || mcz >= this.chunkCountPerSide) return;
      const key = this.chunkKey(mcx, mcz);
      const existing = this.modifiedChunks.get(key);
      if (existing) {
        existing.dirtyMesh = true;
        this.hasPendingMeshFlush = true;
      } else {
        // Also refresh streamed chunk slots that show unmodified ground adjacent to flooded trench edges
        for (const slot of this.chunkPool) {
          if (slot.assignedKey === key) {
            const sparse = this.getOrCreateSparseChunk(mcx, mcz);
            sparse.dirtyMesh = true;
            this.hasPendingMeshFlush = true;
            break;
          }
        }
      }
    };
    mark(cx, cz);
    if (lx === 0 && cx > 0) mark(cx - 1, cz);
    if (lz === 0 && cz > 0) mark(cx, cz - 1);
  }

  getModifiedCellsForMap(): readonly ModifiedMapCell[] {
    const waterVer = this.waterFlow?.getActiveVersion() ?? 0;
    if (this.modifiedMapCacheRev === this.deformationRevision && this.modifiedMapWaterVer === waterVer) {
      return this.modifiedMapCache;
    }
    this.modifiedMapCacheRev = this.deformationRevision;
    this.modifiedMapWaterVer = waterVer;
    const cells: ModifiedMapCell[] = [];
    const side = this.vertsPerChunkSide;
    for (const ch of this.modifiedChunks.values()) {
      const originX = -this.halfSize + ch.cx * FOREST_CHUNK_WORLD;
      const originZ = -this.halfSize + ch.cz * FOREST_CHUNK_WORLD;
      for (let lz = 0; lz < this.chunkCells; lz += 2) {
        for (let lx = 0; lx < this.chunkCells; lx += 2) {
          const idx = lz * side + lx;
          const deltaH = ch.base[idx] + ch.loose[idx] - (ch.initialBase[idx] + ch.initialLoose[idx]);
          if (Math.abs(deltaH) > 0.14) {
            const wx = originX + lx * this.cellSize;
            const wz = originZ + lz * this.cellSize;
            const floodDepth = this.waterFlow?.sampleFloodWaterState(wx, wz)?.depth ?? 0;
            cells.push({
              x: wx,
              z: wz,
              deltaH,
              flooded: floodDepth > 0.025,
            });
          }
        }
      }
    }
    this.modifiedMapCache = cells;
    return cells;
  }

  sampleRawGroundHeight(worldX: number, worldZ: number): number {
    const maxG = this.chunkCountPerSide * this.chunkCells;
    const gx = clamp((worldX + this.halfSize) / this.cellSize, 0, maxG);
    const gz = clamp((worldZ + this.halfSize) / this.cellSize, 0, maxG);

    const ix0 = Math.floor(gx);
    const iz0 = Math.floor(gz);
    const ix1 = Math.min(ix0 + 1, maxG);
    const iz1 = Math.min(iz0 + 1, maxG);

    const tx = gx - ix0;
    const tz = gz - iz0;

    const v00 = this.sampleVertexAtGrid(ix0, iz0);
    const v10 = this.sampleVertexAtGrid(ix1, iz0);
    const v01 = this.sampleVertexAtGrid(ix0, iz1);
    const v11 = this.sampleVertexAtGrid(ix1, iz1);

    const h0 = (v00.base + v00.loose) * (1 - tx) + (v10.base + v10.loose) * tx;
    const h1 = (v01.base + v01.loose) * (1 - tx) + (v11.base + v11.loose) * tx;
    return h0 * (1 - tz) + h1 * tz;
  }

  sampleHeight(worldX: number, worldZ: number): number {
    const ground = this.sampleRawGroundHeight(worldX, worldZ);
    if (
      Math.abs(worldX - FOREST_BRIDGE.x) <= FOREST_BRIDGE.halfX &&
      Math.abs(worldZ - FOREST_BRIDGE.z) <= FOREST_BRIDGE.halfZ
    ) {
      return Math.max(ground, FOREST_BRIDGE.deckY);
    }
    return ground;
  }

  sampleNormal(worldX: number, worldZ: number, out = new Vec3()): Vec3 {
    const eps = this.cellSize * 0.5;
    const hL = this.sampleHeight(worldX - eps, worldZ);
    const hR = this.sampleHeight(worldX + eps, worldZ);
    const hD = this.sampleHeight(worldX, worldZ - eps);
    const hU = this.sampleHeight(worldX, worldZ + eps);
    out.set(hL - hR, eps * 2, hD - hU).normalize();
    return out;
  }

  sampleLooseDepth(worldX: number, worldZ: number): number {
    const maxG = this.chunkCountPerSide * this.chunkCells;
    const ix = clamp(Math.round((worldX + this.halfSize) / this.cellSize), 0, maxG);
    const iz = clamp(Math.round((worldZ + this.halfSize) / this.cellSize), 0, maxG);
    return this.sampleVertexAtGrid(ix, iz).loose;
  }

  setWeatherState(rainIntensity: number, wetness: number): void {
    this.rainLevelBoost = clamp(rainIntensity, 0, 1);
    this.wetnessFactor = clamp(wetness, 0, 1);
  }

  setMaxDirtyMeshesPerFrame(maxDirty: number): void {
    this.maxDirtyPerFrame = Math.max(1, Math.round(maxDirty));
  }

  getWeatherGripFactor(): number {
    return clamp(1 - this.wetnessFactor * 0.24 - this.rainLevelBoost * 0.12, 0.64, 1.0);
  }

  sampleWaterState(worldX: number, worldZ: number): WaterSample {
    const alongBack =
      -(worldX - WATERFALL_POS.x) * Math.SQRT1_2 - (worldZ - WATERFALL_POS.z) * Math.SQRT1_2;
    const isUpper = alongBack > 14 && worldX < WATERFALL_POS.x + 80 && worldZ < WATERFALL_POS.z + 80;
    const rv = isUpper
      ? getClosestUpperRiverPoint(worldX, worldZ)
      : getClosestRiverPoint(worldX, worldZ);
    const rainSurfaceRise = this.rainLevelBoost * 0.34;
    const effectiveSurfaceY = rv.surfaceY + rainSurfaceRise;
    const rainFlowBoost = 1 + this.rainLevelBoost * 0.48;

    if (
      Math.abs(worldX - FOREST_BRIDGE.x) <= FOREST_BRIDGE.halfX &&
      Math.abs(worldZ - FOREST_BRIDGE.z) <= FOREST_BRIDGE.halfZ
    ) {
      return {
        depth: 0,
        flowX: 0,
        flowZ: 0,
        flowSpeed: 0,
        surfaceY: effectiveSurfaceY,
        distToRiver: rv.dist,
        tNorm: rv.t,
      };
    }

    const flood = this.waterFlow?.sampleFloodWaterState(worldX, worldZ) ?? null;

    if (rv.dist > rv.halfWidth + 4) {
      if (flood) {
        return {
          ...flood,
          distToRiver: rv.dist,
          tNorm: rv.t,
        };
      }
      return {
        depth: 0,
        flowX: 0,
        flowZ: 0,
        flowSpeed: 0,
        surfaceY: effectiveSurfaceY,
        distToRiver: rv.dist,
        tNorm: rv.t,
      };
    }

    const ground = this.sampleRawGroundHeight(worldX, worldZ);
    let depth = ground < effectiveSurfaceY ? effectiveSurfaceY - ground : 0;
    let outSurfaceY = effectiveSurfaceY;
    if (flood && flood.depth > depth) {
      depth = flood.depth;
      outSurfaceY = Math.max(effectiveSurfaceY, flood.surfaceY);
    }
    const depthFactor = clamp(depth / 1.15, 0.22, 1.35);
    const widthFactor = clamp(12.5 / Math.max(6.5, rv.halfWidth), 0.22, 1.55);
    const flowScale = depth > 0.02 ? clamp(depthFactor * widthFactor, 0.18, 1.65) : 0;

    let flowX = rv.dirX;
    let flowZ = rv.dirZ;
    let flowSpeed = rv.flowSpeed * rainFlowBoost * flowScale;

    // Inside waterfall plunge pool impact zone, push floating objects and vehicles outward from impact center
    if (!isUpper && depth > 0.02) {
      const impactX = WATERFALL_POS.x - Math.SQRT1_2 * 2.2;
      const impactZ = WATERFALL_POS.z - Math.SQRT1_2 * 2.2;
      const dxImp = worldX - impactX;
      const dzImp = worldZ - impactZ;
      const distImp = Math.hypot(dxImp, dzImp);
      if (distImp < 23) {
        const impW = (1 - smoothstep(4, 23, distImp)) * (depth > 0.12 ? 1 : 0.4);
        const outX = distImp > 0.2 ? dxImp / distImp : Math.SQRT1_2;
        const outZ = distImp > 0.2 ? dzImp / distImp : Math.SQRT1_2;
        const bx = flowX * (1 - impW * 0.82) + outX * (impW * 0.82);
        const bz = flowZ * (1 - impW * 0.82) + outZ * (impW * 0.82);
        const bLen = Math.hypot(bx, bz) || 1;
        flowX = bx / bLen;
        flowZ = bz / bLen;
        flowSpeed = Math.max(flowSpeed, (3.2 + impW * 2.8) * rainFlowBoost);
      }
    }

    return {
      depth,
      flowX,
      flowZ,
      flowSpeed,
      surfaceY: outSurfaceY,
      distToRiver: rv.dist,
      tNorm: rv.t,
    };
  }

  sampleWaterDepth(worldX: number, worldZ: number): number {
    return this.sampleWaterState(worldX, worldZ).depth;
  }

  /**
   * Finds the nearest dry spot on the riverbank (outside water & off bridge cliffs).
   */
  findNearestDryBank(worldX: number, worldZ: number, out = new Vec3()): Vec3 {
    const rv = getClosestRiverPoint(worldX, worldZ);
    const sideX = -rv.dirZ;
    const sideZ = rv.dirX;
    const toTarget = (worldX - rv.x) * sideX + (worldZ - rv.z) * sideZ >= 0 ? 1 : -1;
    const bankDist = rv.halfWidth + 6.5;
    const bx = clamp(rv.x + sideX * toTarget * bankDist, -this.halfSize + 15, this.halfSize - 15);
    const bz = clamp(rv.z + sideZ * toTarget * bankDist, -this.halfSize + 15, this.halfSize - 15);
    out.set(bx, this.sampleHeight(bx, bz), bz);
    return out;
  }

  raycast(origin: Vec3, direction: Vec3, maxDist = 220, outHit?: RaycastHit): RaycastHit {
    const result: RaycastHit = outHit ?? {
      hit: false,
      x: 0,
      y: 0,
      z: 0,
      normal: new Vec3(0, 1, 0),
    };
    result.hit = false;

    const step = this.cellSize * 0.65;
    let prevT = 0;
    let prevDiff = origin.y - this.sampleRawGroundHeight(origin.x, origin.z);

    for (let t = step; t <= maxDist; t += step) {
      const px = origin.x + direction.x * t;
      const py = origin.y + direction.y * t;
      const pz = origin.z + direction.z * t;
      if (Math.abs(px) > this.halfSize || Math.abs(pz) > this.halfSize) break;

      const hy = this.sampleRawGroundHeight(px, pz);
      const diff = py - hy;
      if (diff <= 0 && prevDiff >= 0) {
        let lo = prevT;
        let hi = t;
        for (let iter = 0; iter < 6; iter++) {
          const mid = (lo + hi) * 0.5;
          const mx = origin.x + direction.x * mid;
          const my = origin.y + direction.y * mid;
          const mz = origin.z + direction.z * mid;
          if (my - this.sampleRawGroundHeight(mx, mz) > 0) lo = mid;
          else hi = mid;
        }
        const hitT = (lo + hi) * 0.5;
        const hx = clamp(origin.x + direction.x * hitT, -this.halfSize, this.halfSize);
        const hz = clamp(origin.z + direction.z * hitT, -this.halfSize, this.halfSize);
        result.hit = true;
        result.x = hx;
        result.y = this.sampleRawGroundHeight(hx, hz);
        result.z = hz;
        this.sampleNormal(hx, hz, result.normal);
        return result;
      }
      prevT = t;
      prevDiff = diff;
    }
    return result;
  }

  digBrush(
    worldX: number,
    worldZ: number,
    radius: number,
    maxVolumeM3: number,
    protectedFootprints: readonly ProtectedFootprint[] = [],
  ): number {
    if (maxVolumeM3 <= 0 || radius <= 0) return 0;

    const maxG = this.chunkCountPerSide * this.chunkCells;
    const minIx = clamp(Math.floor((worldX - radius + this.halfSize) / this.cellSize), 0, maxG);
    const maxIx = clamp(Math.ceil((worldX + radius + this.halfSize) / this.cellSize), 0, maxG);
    const minIz = clamp(Math.floor((worldZ - radius + this.halfSize) / this.cellSize), 0, maxG);
    const maxIz = clamp(Math.ceil((worldZ + radius + this.halfSize) / this.cellSize), 0, maxG);

    const rSq = radius * radius;
    const cands: Array<{ gx: number; gz: number; weight: number; avail: number; base: number; loose: number }> = [];

    for (let gz = minIz; gz <= maxIz; gz++) {
      const cz = -this.halfSize + gz * this.cellSize;
      const dz = cz - worldZ;
      for (let gx = minIx; gx <= maxIx; gx++) {
        const cx = -this.halfSize + gx * this.cellSize;
        const dx = cx - worldX;
        const dSq = dx * dx + dz * dz;
        if (dSq >= rSq) continue;
        if (isCellProtected(cx, cz, protectedFootprints)) continue;

        const v = this.sampleVertexAtGrid(gx, gz);
        if (!v.diggable) continue;
        const baseMin = sampleProceduralForest(cx, cz).base - this.maxDigDepth;
        const avail = Math.max(0, v.base - baseMin) + v.loose;
        if (avail <= 1e-6) continue;

        const t = Math.sqrt(dSq) / radius;
        const weight = Math.pow(Math.max(0, 1 - t), EXCAVATION_CONFIG.terrain.coneWeightExponent);
        if (weight <= 1e-5) continue;

        cands.push({ gx, gz, weight, avail, base: v.base, loose: v.loose });
      }
    }

    if (cands.length === 0) return 0;

    let remainingVol = maxVolumeM3;
    let removedVol = 0;

    for (let pass = 0; pass < 3 && remainingVol > 1e-6; pass++) {
      let weightSum = 0;
      for (const c of cands) {
        if (c.avail > 1e-6) weightSum += c.weight;
      }
      if (weightSum <= 1e-6) break;

      const targetH = remainingVol / this.cellArea;
      let passRemoved = 0;
      for (const c of cands) {
        if (c.avail <= 1e-6) continue;
        const wantDh = targetH * (c.weight / weightSum);
        const dh = Math.min(wantDh, c.avail);
        const fromLoose = Math.min(c.loose, dh);
        c.loose -= fromLoose;
        const fromBase = dh - fromLoose;
        if (fromBase > 0) c.base -= fromBase;
        c.avail -= dh;

        this.setVertexAtGrid(c.gx, c.gz, c.base, c.loose);
        const dVol = dh * this.cellArea;
        passRemoved += dVol;
        removedVol += dVol;
      }
      remainingVol -= passRemoved;
      if (passRemoved <= 1e-7) break;
    }

    if (removedVol > 0) {
      this.relaxLocalLoose(
        minIx - 3,
        maxIx + 3,
        minIz - 3,
        maxIz + 3,
        protectedFootprints,
        EXCAVATION_CONFIG.terrain.relaxPassesDig,
      );
      this.flushDirtyPooledMeshes(false);
    }
    return removedVol;
  }

  /**
   * Scrapes ONLY loose surface soil (leaves packed base ground & riverbed untouched)
   * for wheel loader push mode, returning exact scraped m3 volume.
   */
  scrapeLooseBrush(
    worldX: number,
    worldZ: number,
    radius: number,
    maxVolumeM3: number,
    protectedFootprints: readonly ProtectedFootprint[] = [],
  ): number {
    if (maxVolumeM3 <= 0 || radius <= 0) return 0;

    const maxG = this.chunkCountPerSide * this.chunkCells;
    const minIx = clamp(Math.floor((worldX - radius + this.halfSize) / this.cellSize), 0, maxG);
    const maxIx = clamp(Math.ceil((worldX + radius + this.halfSize) / this.cellSize), 0, maxG);
    const minIz = clamp(Math.floor((worldZ - radius + this.halfSize) / this.cellSize), 0, maxG);
    const maxIz = clamp(Math.ceil((worldZ + radius + this.halfSize) / this.cellSize), 0, maxG);

    const rSq = radius * radius;
    const cands: Array<{ gx: number; gz: number; weight: number; loose: number; base: number }> = [];

    for (let gz = minIz; gz <= maxIz; gz++) {
      const cz = -this.halfSize + gz * this.cellSize;
      const dz = cz - worldZ;
      for (let gx = minIx; gx <= maxIx; gx++) {
        const cx = -this.halfSize + gx * this.cellSize;
        const dx = cx - worldX;
        const dSq = dx * dx + dz * dz;
        if (dSq >= rSq) continue;
        if (isCellProtected(cx, cz, protectedFootprints)) continue;

        const v = this.sampleVertexAtGrid(gx, gz);
        if (!v.diggable || v.loose <= 1e-6) continue;

        const t = Math.sqrt(dSq) / radius;
        const weight = (1 - t * t) * (1 - t * t);
        if (weight <= 1e-5) continue;

        cands.push({ gx, gz, weight, loose: v.loose, base: v.base });
      }
    }

    if (cands.length === 0) return 0;

    let remainingVol = maxVolumeM3;
    let removedVol = 0;
    for (let pass = 0; pass < 3 && remainingVol > 1e-6; pass++) {
      let weightSum = 0;
      for (const c of cands) {
        if (c.loose > 1e-6) weightSum += c.weight;
      }
      if (weightSum <= 1e-6) break;

      const targetH = remainingVol / this.cellArea;
      let passRemoved = 0;
      for (const c of cands) {
        if (c.loose <= 1e-6) continue;
        const dh = Math.min(targetH * (c.weight / weightSum), c.loose);
        c.loose -= dh;
        this.setVertexAtGrid(c.gx, c.gz, c.base, c.loose);
        const dVol = dh * this.cellArea;
        passRemoved += dVol;
        removedVol += dVol;
      }
      remainingVol -= passRemoved;
      if (passRemoved <= 1e-7) break;
    }

    if (removedVol > 0) {
      this.flushDirtyPooledMeshes(false);
    }
    return removedVol;
  }

  dumpBrush(
    worldX: number,
    worldZ: number,
    radius: number,
    volumeM3: number,
    protectedFootprints: readonly ProtectedFootprint[] = [],
  ): number {
    if (volumeM3 <= 0 || radius <= 0) return 0;

    const maxG = this.chunkCountPerSide * this.chunkCells;
    const minIx = clamp(Math.floor((worldX - radius + this.halfSize) / this.cellSize), 0, maxG);
    const maxIx = clamp(Math.ceil((worldX + radius + this.halfSize) / this.cellSize), 0, maxG);
    const minIz = clamp(Math.floor((worldZ - radius + this.halfSize) / this.cellSize), 0, maxG);
    const maxIz = clamp(Math.ceil((worldZ + radius + this.halfSize) / this.cellSize), 0, maxG);

    const rSq = radius * radius;
    const cands: Array<{ gx: number; gz: number; weight: number; headroom: number; base: number; loose: number }> = [];

    for (let gz = minIz; gz <= maxIz; gz++) {
      const cz = -this.halfSize + gz * this.cellSize;
      const dz = cz - worldZ;
      for (let gx = minIx; gx <= maxIx; gx++) {
        const cx = -this.halfSize + gx * this.cellSize;
        const dx = cx - worldX;
        const dSq = dx * dx + dz * dz;
        if (dSq >= rSq) continue;
        if (isCellProtected(cx, cz, protectedFootprints)) continue;

        const v = this.sampleVertexAtGrid(gx, gz);
        if (!v.diggable) continue;
        const proc = sampleProceduralForest(cx, cz);
        const maxH = proc.base + proc.loose + this.maxPileHeight;
        const headroom = Math.max(0, maxH - (v.base + v.loose));
        if (headroom <= 1e-6) continue;

        const t = Math.sqrt(dSq) / radius;
        // Conical radial falloff so dumped dirt forms a sharp rising cone heap rather than spreading flat
        const weight = Math.pow(Math.max(0, 1 - t), EXCAVATION_CONFIG.terrain.coneWeightExponent);
        if (weight <= 1e-5) continue;

        cands.push({ gx, gz, weight, headroom, base: v.base, loose: v.loose });
      }
    }

    if (cands.length === 0) return 0;

    let remainingVol = volumeM3;
    let addedVol = 0;

    for (let pass = 0; pass < 3 && remainingVol > 1e-6; pass++) {
      let weightSum = 0;
      for (const c of cands) {
        if (c.headroom > 1e-6) weightSum += c.weight;
      }
      if (weightSum <= 1e-6) break;

      const targetH = remainingVol / this.cellArea;
      let passAdded = 0;
      for (const c of cands) {
        if (c.headroom <= 1e-6) continue;
        const wantDh = targetH * (c.weight / weightSum);
        const dh = Math.min(wantDh, c.headroom);
        c.loose += dh;
        c.headroom -= dh;

        this.setVertexAtGrid(c.gx, c.gz, c.base, c.loose);
        const dVol = dh * this.cellArea;
        passAdded += dVol;
        addedVol += dVol;
      }
      remainingVol -= passAdded;
      if (passAdded <= 1e-7) break;
    }

    if (addedVol > 0) {
      this.relaxLocalLoose(
        minIx - 3,
        maxIx + 3,
        minIz - 3,
        maxIz + 3,
        protectedFootprints,
        EXCAVATION_CONFIG.terrain.relaxPassesDump,
      );
      this.flushDirtyPooledMeshes(false);
    }
    return addedVol;
  }

  private relaxLocalLoose(
    rMinIx: number,
    rMaxIx: number,
    rMinIz: number,
    rMaxIz: number,
    protectedFootprints: readonly ProtectedFootprint[],
    iterations: number,
  ): void {
    const maxG = this.chunkCountPerSide * this.chunkCells;
    const minIx = clamp(rMinIx, 0, maxG);
    const maxIx = clamp(rMaxIx, 0, maxG);
    const minIz = clamp(rMinIz, 0, maxG);
    const maxIz = clamp(rMaxIz, 0, maxG);

    for (let it = 0; it < iterations; it++) {
      const updates: Array<{ gx: number; gz: number; dLoose: number }> = [];

      for (let gz = minIz; gz <= maxIz; gz++) {
        const cz = -this.halfSize + gz * this.cellSize;
        for (let gx = minIx; gx <= maxIx; gx++) {
          const cx = -this.halfSize + gx * this.cellSize;
          const self = this.sampleVertexAtGrid(gx, gz);
          if (self.loose <= 1e-4) continue;
          if (isCellProtected(cx, cz, protectedFootprints)) continue;

          const hSelf = self.base + self.loose;
          let totalExcess = 0;
          let maxExcess = 0;

          for (let n = 0; n < 8; n++) {
            this.relaxExcesses[n] = 0;
            this.relaxNeighborIds[n] = null;
            const nx = gx + NEIGHBOR_DX[n];
            const nz = gz + NEIGHBOR_DZ[n];
            if (nx < 0 || nx > maxG || nz < 0 || nz > maxG) continue;

            const nwx = -this.halfSize + nx * this.cellSize;
            const nwz = -this.halfSize + nz * this.cellSize;
            if (isCellProtected(nwx, nwz, protectedFootprints)) continue;

            const nb = this.sampleVertexAtGrid(nx, nz);
            if (!nb.diggable) continue;
            const hNb = nb.base + nb.loose;
            const maxDrop = this.angleOfReposeSlope * NEIGHBOR_DIST[n] * this.cellSize;
            const excess = hSelf - hNb - maxDrop;
            if (excess > 1e-4) {
              const procN = sampleProceduralForest(nwx, nwz);
              const capN = Math.max(0, procN.base + procN.loose + this.maxPileHeight - hNb);
              if (capN > 1e-6) {
                this.relaxExcesses[n] = excess;
                this.relaxNeighborIds[n] = { key: `${nx},${nz}`, ix: nx, iz: nz };
                this.relaxNeighborCaps[n] = capN;
                totalExcess += excess;
                if (excess > maxExcess) maxExcess = excess;
              }
            }
          }

          if (totalExcess <= 0) continue;
          const budget = Math.min(self.loose, maxExcess * 0.42);
          for (let n = 0; n < 8; n++) {
            const nbRef = this.relaxNeighborIds[n];
            if (!nbRef || this.relaxExcesses[n] <= 0) continue;
            const amt = Math.min(budget * (this.relaxExcesses[n] / totalExcess), this.relaxNeighborCaps[n]);
            if (amt > 0) {
              updates.push({ gx, gz, dLoose: -amt });
              updates.push({ gx: nbRef.ix, gz: nbRef.iz, dLoose: amt });
            }
          }
        }
      }

      if (updates.length === 0) break;
      const merged = new Map<string, { gx: number; gz: number; d: number }>();
      for (const u of updates) {
        const k = `${u.gx},${u.gz}`;
        const prev = merged.get(k);
        if (prev) prev.d += u.dLoose;
        else merged.set(k, { gx: u.gx, gz: u.gz, d: u.dLoose });
      }
      for (const m of merged.values()) {
        const cur = this.sampleVertexAtGrid(m.gx, m.gz);
        this.setVertexAtGrid(m.gx, m.gz, cur.base, Math.max(0, cur.loose + m.d));
      }
    }
  }

  updateStreamingCenter(playerX: number, playerZ: number): boolean {
    const cx = clamp(
      this.worldToChunkCoord(playerX),
      FOREST_STREAM_RADIUS,
      this.chunkCountPerSide - 1 - FOREST_STREAM_RADIUS,
    );
    const cz = clamp(
      this.worldToChunkCoord(playerZ),
      FOREST_STREAM_RADIUS,
      this.chunkCountPerSide - 1 - FOREST_STREAM_RADIUS,
    );
    if (cx === this.streamCenterCx && cz === this.streamCenterCz) {
      return false;
    }
    this.streamCenterCx = cx;
    this.streamCenterCz = cz;
    this.rebuildVisiblePool();
    return true;
  }

  private isChunkActuallyChanged(ch: SparseChunkData): boolean {
    const len = ch.base.length;
    for (let i = 0; i < len; i++) {
      if (
        Math.abs(ch.base[i] - ch.initialBase[i]) > 1e-4 ||
        Math.abs(ch.loose[i] - ch.initialLoose[i]) > 1e-4
      ) {
        return true;
      }
    }
    return false;
  }

  exportModifiedChunks(): ModifiedTerrainChunkRecord[] {
    const out: ModifiedTerrainChunkRecord[] = [];
    for (const [key, ch] of this.modifiedChunks.entries()) {
      if (!this.isChunkActuallyChanged(ch)) {
        this.modifiedChunks.delete(key);
        continue;
      }
      out.push({
        cx: ch.cx,
        cz: ch.cz,
        base: new Float32Array(ch.base),
        loose: new Float32Array(ch.loose),
      });
    }
    return out;
  }

  importModifiedChunks(records: readonly ModifiedTerrainChunkRecord[]): boolean {
    if (!Array.isArray(records)) return false;
    const expectedLen = this.vertsPerChunkSide * this.vertsPerChunkSide;
    this.modifiedChunks.clear();
    this.deformationRevision++;

    for (const rec of records) {
      if (
        !rec ||
        typeof rec.cx !== 'number' ||
        typeof rec.cz !== 'number' ||
        !(rec.base instanceof Float32Array) ||
        !(rec.loose instanceof Float32Array) ||
        rec.base.length !== expectedLen ||
        rec.loose.length !== expectedLen
      ) {
        this.modifiedChunks.clear();
        return false;
      }
      const baseRef = this.getOrCreateSparseChunk(rec.cx, rec.cz);
      baseRef.base.set(rec.base);
      baseRef.loose.set(rec.loose);

      // Protect strictly non-diggable structures (concrete buildings, bridge abutments, waterfall cliff, deep channel)
      const side = this.vertsPerChunkSide;
      const originX = -this.halfSize + rec.cx * FOREST_CHUNK_WORLD;
      const originZ = -this.halfSize + rec.cz * FOREST_CHUNK_WORLD;
      for (let lz = 0; lz < side; lz++) {
        const wz = originZ + lz * this.cellSize;
        for (let lx = 0; lx < side; lx++) {
          const wx = originX + lx * this.cellSize;
          const idx = lz * side + lx;
          const proc = sampleProceduralForest(wx, wz);
          if (!proc.diggable) {
            baseRef.base[idx] = proc.base;
            baseRef.initialBase[idx] = proc.base;
            baseRef.diggable[idx] = 0;
            baseRef.loose[idx] = proc.loose;
            baseRef.initialLoose[idx] = proc.loose;
          }
        }
      }
      baseRef.dirtyMesh = true;
    }
    this.rebuildVisiblePool(true);
    return true;
  }

  reset(): void {
    this.modifiedChunks.clear();
    this.deformationRevision++;
    this.modifiedMapWaterVer = -1;
    this.waterFlow?.reset();
    this.rebuildVisiblePool(true);
  }

  /**
   * Keeps all active 40m x 40m terrain sub-chunks and directional horizon wings enabled so
   * PlayCanvas built-in frustum culling handles active-camera visibility cleanly without angle hiding.
   */
  updateViewCulling(_view?: ViewCullState): void {
    for (let i = 0; i < this.chunkPool.length; i++) {
      const slot = this.chunkPool[i];
      if (!slot.assignedKey) continue;
      for (let q = 0; q < slot.subChunks.length; q++) {
        slot.subChunks[q].entity.enabled = true;
      }
    }
    for (let w = 0; w < this.horizonWings.length; w++) {
      this.horizonWings[w].entity.enabled = true;
    }
  }

  private initChunkPool(device: GraphicsDevice, material: StandardMaterial): void {
    const vSide = this.vertsPerChunkSide;
    const vertCount = vSide * vSide;
    const subCellsX = this.chunkCells;
    const subCellsZ = this.chunkCells;
    const subVSideX = subCellsX + 1;
    const subVSideZ = subCellsZ + 1;
    const subVertCount = subVSideX * subVSideZ;
    const subTriCount = subCellsX * subCellsZ * 2;
    const subIndices = new Uint16Array(subTriCount * 3);

    let ii = 0;
    for (let lz = 0; lz < subCellsZ; lz++) {
      const r0 = lz * subVSideX;
      const r1 = (lz + 1) * subVSideX;
      for (let lx = 0; lx < subCellsX; lx++) {
        const i0 = r0 + lx;
        const i1 = i0 + 1;
        const i2 = r1 + lx;
        const i3 = i2 + 1;
        subIndices[ii++] = i0;
        subIndices[ii++] = i2;
        subIndices[ii++] = i1;
        subIndices[ii++] = i1;
        subIndices[ii++] = i2;
        subIndices[ii++] = i3;
      }
    }

    const poolSize = (FOREST_STREAM_RADIUS * 2 + 1) ** 2;
    for (let p = 0; p < poolSize; p++) {
      const positions = new Float32Array(vertCount * 3);
      const normals = new Float32Array(vertCount * 3);
      const uvs = new Float32Array(vertCount * 2);
      const colors = new Uint8Array(vertCount * 4);
      const cachedBase = new Float32Array(vertCount);
      const cachedLoose = new Float32Array(vertCount);
      const cachedDiggable = new Uint8Array(vertCount);

      const entity = new Entity(`ForestStreamChunk_${p}`);
      this.rootEntity!.addChild(entity);

      const subChunks: TerrainSubChunk[] = [];
      const sPos = new Float32Array(subVertCount * 3);
      const sNorm = new Float32Array(subVertCount * 3);
      const sUv = new Float32Array(subVertCount * 2);
      const sCol = new Uint8Array(subVertCount * 4);
      const subMesh = new Mesh(device);
      subMesh.setPositions(sPos);
      subMesh.setNormals(sNorm);
      subMesh.setUvs(0, sUv);
      subMesh.setColors32(sCol);
      subMesh.setIndices(subIndices);
      subMesh.update(PRIMITIVE_TRIANGLES);

      const mi = new MeshInstance(subMesh, material);
      const subEnt = new Entity(`ForestStreamSubChunk_${p}_0`);
      subEnt.addComponent('render', {
        meshInstances: [mi],
        castShadows: false,
        receiveShadows: true,
      });
      const bounds = new BoundingBox(new Vec3(0, 4, 0), new Vec3(42, 32, 42));
      if (subEnt.render) {
        subEnt.render.customAabb = bounds;
      }
      entity.addChild(subEnt);
      subChunks.push({
        qx: 0,
        qz: 0,
        mesh: subMesh,
        entity: subEnt,
        bounds,
        positions: sPos,
        normals: sNorm,
        uvs: sUv,
        colors: sCol,
      });

      this.chunkPool.push({
        assignedKey: null,
        cx: -1,
        cz: -1,
        entity,
        positions,
        normals,
        uvs,
        colors,
        cachedBase,
        cachedLoose,
        cachedDiggable,
        subChunks,
      });
    }
  }

  private buildHorizonSkirt(device: GraphicsDevice, material: StandardMaterial): Entity {
    const PER_EDGE = 12; // Exact perimeter segments per side -> 13 vertices per edge
    const EDGE_VERTS = PER_EDGE + 1;
    const RING_COUNT = 4; // 0 = exact active chunk grid outer seam, 1..3 flare outward to +/-1480m
    const vertCount = EDGE_VERTS * RING_COUNT;
    const indices = new Uint16Array((RING_COUNT - 1) * PER_EDGE * 6);

    let ii = 0;
    for (let rIdx = 0; rIdx < RING_COUNT - 1; rIdx++) {
      for (let s = 0; s < PER_EDGE; s++) {
        const a = rIdx * EDGE_VERTS + s;
        const b = a + 1;
        const c = (rIdx + 1) * EDGE_VERTS + s;
        const d = c + 1;
        // Clockwise XZ perimeter -> (b-a) x (c-a) = tangent x outward = +Y upward
        indices[ii++] = a;
        indices[ii++] = b;
        indices[ii++] = c;
        indices[ii++] = b;
        indices[ii++] = d;
        indices[ii++] = c;
      }
    }

    const root = new Entity('ForestHorizonSkirt');
    const wingNames = ['North', 'East', 'South', 'West'];
    for (let edgeIdx = 0; edgeIdx < 4; edgeIdx++) {
      const positions = new Float32Array(vertCount * 3);
      const normals = new Float32Array(vertCount * 3);
      const uvs = new Float32Array(vertCount * 2);
      const colors = new Uint8Array(vertCount * 4);
      for (let rIdx = 0; rIdx < RING_COUNT; rIdx++) {
        for (let s = 0; s < EDGE_VERTS; s++) {
          const i = rIdx * EDGE_VERTS + s;
          normals[i * 3 + 1] = 1;
          uvs[i * 2] = s / PER_EDGE;
          uvs[i * 2 + 1] = rIdx * 3;
        }
      }
      const mesh = new Mesh(device);
      mesh.setPositions(positions);
      mesh.setNormals(normals);
      mesh.setUvs(0, uvs);
      mesh.setColors32(colors);
      mesh.setIndices(indices);
      mesh.update(PRIMITIVE_TRIANGLES, false);

      const ent = new Entity(`ForestHorizonSkirt_${wingNames[edgeIdx]}`);
      const bounds = new BoundingBox(new Vec3(0, 6, 0), new Vec3(400, 90, 400));
      ent.addComponent('render', {
        meshInstances: [new MeshInstance(mesh, material)],
        castShadows: false,
        receiveShadows: true,
      });
      if (ent.render) {
        ent.render.customAabb = bounds;
      }
      root.addChild(ent);
      this.horizonWings.push({
        edgeIdx,
        entity: ent,
        mesh,
        bounds,
        positions,
        normals,
        uvs,
        colors,
      });
    }
    return root;
  }

  /**
   * Aligns all 4 directional horizon skirt wings to the active chunk grid border so
   * zero skirt triangles ever overlap or poke up above active chunks while off-screen wings cull cleanly.
   */
  private updateHorizonSkirtGeometry(): void {
    if (this.horizonWings.length === 0) return;
    const minCx = this.streamCenterCx - FOREST_STREAM_RADIUS;
    const maxCx = this.streamCenterCx + FOREST_STREAM_RADIUS;
    const minCz = this.streamCenterCz - FOREST_STREAM_RADIUS;
    const maxCz = this.streamCenterCz + FOREST_STREAM_RADIUS;

    const boxMinX = -this.halfSize + minCx * FOREST_CHUNK_WORLD;
    const boxMaxX = -this.halfSize + (maxCx + 1) * FOREST_CHUNK_WORLD;
    const boxMinZ = -this.halfSize + minCz * FOREST_CHUNK_WORLD;
    const boxMaxZ = -this.halfSize + (maxCz + 1) * FOREST_CHUNK_WORLD;
    const boxCx = (boxMinX + boxMaxX) * 0.5;
    const boxCz = (boxMinZ + boxMaxZ) * 0.5;

    const PER_EDGE = 12;
    const EDGE_VERTS = PER_EDGE + 1;
    const outDistances = [0, 90, 320, 1400];

    for (let e = 0; e < this.horizonWings.length; e++) {
      const wing = this.horizonWings[e];
      let minX = Infinity;
      let minY = Infinity;
      let minZ = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let maxZ = -Infinity;

      for (let rIdx = 0; rIdx < outDistances.length; rIdx++) {
        const expand = outDistances[rIdx];
        const rMinX = boxMinX - expand;
        const rMaxX = boxMaxX + expand;
        const rMinZ = boxMinZ - expand;
        const rMaxZ = boxMaxZ + expand;

        for (let s = 0; s < EDGE_VERTS; s++) {
          const u = s / PER_EDGE;
          let wx: number;
          let wz: number;
          if (e === 0) {
            wx = lerp(rMinX, rMaxX, u);
            wz = rMinZ;
          } else if (e === 1) {
            wx = rMaxX;
            wz = lerp(rMinZ, rMaxZ, u);
          } else if (e === 2) {
            wx = lerp(rMaxX, rMinX, u);
            wz = rMaxZ;
          } else {
            wx = rMinX;
            wz = lerp(rMaxZ, rMinZ, u);
          }

          let wy: number;
          if (rIdx === 0) {
            wy = this.sampleRawGroundHeight(wx, wz);
          } else {
            const cxClamped = clamp(wx, -this.halfSize, this.halfSize);
            const czClamped = clamp(wz, -this.halfSize, this.halfSize);
            const baseY = sampleProceduralForest(cxClamped, czClamped).base;
            const nwHighlandGain =
              wx < -780 && wz < -780
                ? smoothstep(0, 1200, expand) * (10 + 8 * Math.abs(Math.sin(wx * 0.005 + wz * 0.004)))
                : 0;
            const radOffset = (rIdx === 1 ? -0.45 : rIdx === 2 ? -0.85 : -1.5) + nwHighlandGain;
            wy = Math.max(-14.0, baseY + radOffset);
          }

          if (rIdx > 0) {
            const dx = wx - boxCx;
            const dz = wz - boxCz;
            const dLen = Math.hypot(dx, dz) || 1;
            if (wx > boxMinX && wx < boxMaxX && wz > boxMinZ && wz < boxMaxZ) {
              wx = boxCx + (dx / dLen) * 160;
              wz = boxCz + (dz / dLen) * 160;
            }
          }

          if (wx < minX) minX = wx;
          if (wy < minY) minY = wy;
          if (wz < minZ) minZ = wz;
          if (wx > maxX) maxX = wx;
          if (wy > maxY) maxY = wy;
          if (wz > maxZ) maxZ = wz;

          const vIdx = rIdx * EDGE_VERTS + s;
          wing.positions[vIdx * 3] = wx;
          wing.positions[vIdx * 3 + 1] = wy;
          wing.positions[vIdx * 3 + 2] = wz;

          const proc = sampleProceduralForest(
            clamp(wx, -this.halfSize, this.halfSize),
            clamp(wz, -this.halfSize, this.halfSize),
          );
          if (proc.riverDist < proc.riverHalfW + 4) {
            lerpColorBytes(
              COLOR_BANK_GRAVEL,
              COLOR_GRASS_LUSH,
              smoothstep(proc.riverHalfW, proc.riverHalfW + 4, proc.riverDist),
              wing.colors,
              vIdx * 4,
            );
          } else {
            lerpColorBytes(COLOR_GRASS_LUSH, COLOR_GRASS_HIGH, clamp(wy / 16, 0, 1), wing.colors, vIdx * 4);
          }
        }
      }

      wing.mesh.setPositions(wing.positions);
      wing.mesh.setColors32(wing.colors);
      wing.mesh.update(PRIMITIVE_TRIANGLES, false);
      wing.bounds.center.set((minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5);
      wing.bounds.halfExtents.set(
        (maxX - minX) * 0.5 + 4,
        (maxY - minY) * 0.5 + 6,
        (maxZ - minZ) * 0.5 + 4,
      );
      if (wing.entity.render) {
        wing.entity.render.customAabb = wing.bounds;
      }
    }
  }

  private rebuildVisiblePool(forceAll = false): void {
    if (!this.device) return;
    const t0 = performance.now();
    const wanted: Array<{ cx: number; cz: number; key: string }> = [];

    for (let dz = -FOREST_STREAM_RADIUS; dz <= FOREST_STREAM_RADIUS; dz++) {
      for (let dx = -FOREST_STREAM_RADIUS; dx <= FOREST_STREAM_RADIUS; dx++) {
        const cx = this.streamCenterCx + dx;
        const cz = this.streamCenterCz + dz;
        wanted.push({ cx, cz, key: this.chunkKey(cx, cz) });
      }
    }

    const wantedSet = new Set(wanted.map((w) => w.key));
    const alreadyAssigned = new Set<string>();
    const freeSlots: PooledChunkMesh[] = [];

    for (const slot of this.chunkPool) {
      if (!forceAll && slot.assignedKey && wantedSet.has(slot.assignedKey)) {
        const sparse = this.modifiedChunks.get(slot.assignedKey);
        if (sparse && sparse.dirtyMesh) {
          this.populatePooledChunk(slot, slot.cx, slot.cz);
          sparse.dirtyMesh = false;
        }
        alreadyAssigned.add(slot.assignedKey);
      } else {
        if (slot.assignedKey && this.chunkByKey.get(slot.assignedKey) === slot) {
          this.chunkByKey.delete(slot.assignedKey);
        }
        slot.assignedKey = null;
        freeSlots.push(slot);
      }
    }

    let rebuilt = 0;
    for (const target of wanted) {
      if (alreadyAssigned.has(target.key)) continue;
      const slot = freeSlots.pop();
      if (!slot) break;
      this.populatePooledChunk(slot, target.cx, target.cz);
      const sparse = this.modifiedChunks.get(target.key);
      if (sparse) sparse.dirtyMesh = false;
      rebuilt++;
    }

    this.updateHorizonSkirtGeometry();
    this.lastRebuildMs = performance.now() - t0;
    this.lastDirtyChunks = rebuilt;
  }

  flushPendingMeshesIfDue(force = false): void {
    if (!this.hasPendingMeshFlush || !this.device) return;
    this.flushDirtyPooledMeshes(force);
  }

  private flushDirtyPooledMeshes(force = true): void {
    if (!this.device) return;
    const now = performance.now();
    if (!force && now - this.lastMeshFlushMs < 36) {
      this.hasPendingMeshFlush = true;
      return;
    }
    this.lastMeshFlushMs = now;
    this.hasPendingMeshFlush = false;
    const minCx = this.streamCenterCx - FOREST_STREAM_RADIUS;
    const maxCx = this.streamCenterCx + FOREST_STREAM_RADIUS;
    const minCz = this.streamCenterCz - FOREST_STREAM_RADIUS;
    const maxCz = this.streamCenterCz + FOREST_STREAM_RADIUS;
    let rebuilt = 0;
    let remainingDirty = false;
    let touchedPerimeter = false;
    const rebuiltCoords: Array<{ cx: number; cz: number }> = [];
    for (const slot of this.chunkPool) {
      if (!slot.assignedKey) continue;
      const sparse = this.modifiedChunks.get(slot.assignedKey);
      if (sparse && sparse.dirtyMesh) {
        const sharesSeam =
          rebuiltCoords.some((rc) => Math.abs(rc.cx - slot.cx) <= 1 && Math.abs(rc.cz - slot.cz) <= 1);
        if (!force && rebuilt >= this.maxDirtyPerFrame && !sharesSeam) {
          remainingDirty = true;
          continue;
        }
        this.populatePooledChunk(slot, slot.cx, slot.cz);
        sparse.dirtyMesh = false;
        rebuilt++;
        rebuiltCoords.push({ cx: slot.cx, cz: slot.cz });
        if (slot.cx === minCx || slot.cx === maxCx || slot.cz === minCz || slot.cz === maxCz) {
          touchedPerimeter = true;
        }
      }
    }
    this.hasPendingMeshFlush = remainingDirty;
    if (touchedPerimeter) {
      this.updateHorizonSkirtGeometry();
    }
    this.lastRebuildMs = performance.now() - now;
    this.lastDirtyChunks = rebuilt;
  }

  private populatePooledChunk(slot: PooledChunkMesh, cx: number, cz: number): void {
    if (slot.assignedKey && this.chunkByKey.get(slot.assignedKey) === slot) {
      this.chunkByKey.delete(slot.assignedKey);
    }
    slot.cx = cx;
    slot.cz = cz;
    const key = this.chunkKey(cx, cz);
    slot.assignedKey = key;
    const vSide = this.vertsPerChunkSide;
    const startGx = cx * this.chunkCells;
    const startGz = cz * this.chunkCells;
    const eps = this.cellSize;
    const sparse = this.modifiedChunks.get(key);

    // Pass 1: populate all cached vertex heights BEFORE registering in chunkByKey
    // so Pass 2 neighbor normal queries never read uninitialized zeros.
    for (let lz = 0; lz < vSide; lz++) {
      const gz = startGz + lz;
      const wz = -this.halfSize + gz * this.cellSize;
      for (let lx = 0; lx < vSide; lx++) {
        const gx = startGx + lx;
        const wx = -this.halfSize + gx * this.cellSize;
        const lIdx = lz * vSide + lx;
        if (sparse) {
          slot.cachedBase[lIdx] = sparse.base[lIdx];
          slot.cachedLoose[lIdx] = sparse.loose[lIdx];
          slot.cachedDiggable[lIdx] = sparse.diggable[lIdx];
        } else {
          const s = sampleProceduralForest(wx, wz);
          slot.cachedBase[lIdx] = s.base;
          slot.cachedLoose[lIdx] = s.loose;
          slot.cachedDiggable[lIdx] = s.diggable ? 1 : 0;
        }
      }
    }
    this.chunkByKey.set(key, slot);

    // Pass 2: compute positions, normals, UVs, and terrain vertex colors
    for (let lz = 0; lz < vSide; lz++) {
      const gz = startGz + lz;
      const wz = -this.halfSize + gz * this.cellSize;
      for (let lx = 0; lx < vSide; lx++) {
        const gx = startGx + lx;
        const wx = -this.halfSize + gx * this.cellSize;

        const lIdx = lz * vSide + lx;
        const bVal = slot.cachedBase[lIdx];
        const lVal = slot.cachedLoose[lIdx];
        const dFlag = slot.cachedDiggable[lIdx];
        const dugD = sparse ? Math.max(0, sparse.initialBase[lIdx] - bVal) : 0;
        const v = {
          base: bVal,
          loose: lVal,
          diggable: dFlag === 1,
          dugDepth: dugD,
        };
        const h = bVal + lVal;
        const hL = this.sampleRawGroundHeight(wx - eps, wz);
        const hR = this.sampleRawGroundHeight(wx + eps, wz);
        const hD = this.sampleRawGroundHeight(wx, wz - eps);
        const hU = this.sampleRawGroundHeight(wx, wz + eps);
        this.normalScratch.set(hL - hR, eps * 2, hD - hU).normalize();

        const l2 = lIdx * 2;
        const l3 = lIdx * 3;
        const l4 = lIdx * 4;

        slot.positions[l3] = wx;
        slot.positions[l3 + 1] = h;
        slot.positions[l3 + 2] = wz;

        slot.normals[l3] = this.normalScratch.x;
        slot.normals[l3 + 1] = this.normalScratch.y;
        slot.normals[l3 + 2] = this.normalScratch.z;

        slot.uvs[l2] = (wx + this.halfSize) / 16;
        slot.uvs[l2 + 1] = (wz + this.halfSize) / 16;

        const slope = 1 - this.normalScratch.y;
        const proc = sampleProceduralForest(wx, wz);

        if (v.dugDepth > 0.14) {
          lerpColorBytes(COLOR_CLEARING, COLOR_DUG, smoothstep(0.1, 1.0, v.dugDepth), slot.colors, l4);
        } else if (proc.climbMudFactor > 0.16) {
          lerpColorBytes(COLOR_CLIMB_TRAIL, COLOR_CLIMB_MUD, clamp(proc.climbMudFactor * 1.25, 0, 1), slot.colors, l4);
        } else if (proc.climbRouteFactor > 0.15) {
          lerpColorBytes(COLOR_GRASS_LUSH, COLOR_CLIMB_TRAIL, clamp(proc.climbRouteFactor * 1.1, 0, 1), slot.colors, l4);
        } else if (v.loose > 0.2) {
          lerpColorBytes(COLOR_CLEARING, COLOR_LOOSE, smoothstep(0.15, 1.2, v.loose), slot.colors, l4);
        } else if (proc.trackBermFactor > 0.18 || proc.trackFactor > 0.16) {
          const dirtHue = clamp(proc.trackFactor * 1.15, 0, 1);
          const edgeBlend = Math.max(proc.trackFactor, proc.trackBermFactor);
          lerpColorBytes(COLOR_GRASS_LUSH, COLOR_TRACK_DIRT, dirtHue, slot.colors, l4);
          if (proc.trackBermFactor > 0.15) {
            lerpColorBytes(COLOR_TRACK_DIRT, COLOR_TRACK_BERM, clamp(proc.trackBermFactor, 0, 1), slot.colors, l4);
          } else if (edgeBlend < 0.85) {
            lerpColorBytes(COLOR_GRASS_LUSH, COLOR_TRACK_DIRT, edgeBlend, slot.colors, l4);
          }
        } else if (proc.waterfallBlocked) {
          lerpColorBytes(COLOR_MOSSY_HIGHLAND, COLOR_ROCK, smoothstep(0.08, 0.34, slope), slot.colors, l4);
        } else if (!v.diggable) {
          if (h > 30 && proc.riverDist > proc.riverHalfW + 2.5 && slope < 0.36) {
            lerpColorBytes(COLOR_MOSSY_HIGHLAND, COLOR_GRASS_HIGH, clamp((h - 42) / 18, 0, 1), slot.colors, l4);
          } else {
            lerpColorBytes(COLOR_MOSSY_HIGHLAND, COLOR_ROCK, smoothstep(0.12, 0.42, slope), slot.colors, l4);
          }
        } else if (proc.riverDist < proc.riverHalfW + 5) {
          lerpColorBytes(COLOR_BANK_GRAVEL, COLOR_GRASS_LUSH, smoothstep(proc.riverHalfW - 2, proc.riverHalfW + 5, proc.riverDist), slot.colors, l4);
        } else if (proc.clearingFactor > 0.35 || proc.meadowFactor > 0.6) {
          const factor = Math.max(proc.clearingFactor, proc.meadowFactor * 0.7);
          const dBase = Math.hypot(wx, wz);
          if (proc.clearingFactor > 0.32 && dBase < 42) {
            // Rocky crushed-stone & gravel quarry floor with darker stone seams and dusty haul paths
            const gravelPatch =
              0.5 + 0.5 * Math.sin(wx * 0.28 + Math.cos(wz * 0.23) * 1.4);
            const isMainHaulLane =
              (wx >= -12 && wx <= 42 && Math.abs(wz + 6) < 6.5) ||
              (wx >= -20 && wx <= 10 && wz >= -24 && wz <= 0);
            if (slope > 0.14) {
              lerpColorBytes(COLOR_QUARRY_GRAVEL, COLOR_ROCK, smoothstep(0.14, 0.36, slope), slot.colors, l4);
            } else if (isMainHaulLane && gravelPatch < 0.65) {
              lerpColorBytes(COLOR_QUARRY_GRAVEL, COLOR_BANK_GRAVEL, 0.38 * gravelPatch, slot.colors, l4);
            } else {
              lerpColorBytes(COLOR_ROCK, COLOR_QUARRY_GRAVEL, 0.35 + gravelPatch * 0.65, slot.colors, l4);
            }
          } else {
            lerpColorBytes(COLOR_GRASS_LUSH, COLOR_CLEARING, smoothstep(0.3, 0.9, factor), slot.colors, l4);
          }
        } else if (slope > 0.22) {
          lerpColorBytes(COLOR_GRASS_LUSH, COLOR_ROCK, smoothstep(0.2, 0.48, slope), slot.colors, l4);
        } else {
          lerpColorBytes(COLOR_GRASS_LUSH, COLOR_GRASS_HIGH, smoothstep(2.0, 16.0, h), slot.colors, l4);
        }

        const wet = this.waterFlow?.getWetnessAtGrid(gx, gz) ?? 0;
        if (wet > 0.03) {
          const mul = 1 - wet * 0.44;
          slot.colors[l4] = Math.round(slot.colors[l4] * mul * 0.94);
          slot.colors[l4 + 1] = Math.round(slot.colors[l4 + 1] * mul * 0.88);
          slot.colors[l4 + 2] = Math.round(slot.colors[l4 + 2] * mul * 0.78);
        }
      }
    }

    const subCellsX = this.chunkCells;
    const subCellsZ = this.chunkCells;
    const subVSideX = subCellsX + 1;
    const subVSideZ = subCellsZ + 1;
    for (let q = 0; q < slot.subChunks.length; q++) {
      const sub = slot.subChunks[q];
      const offX = sub.qx * subCellsX;
      const offZ = sub.qz * subCellsZ;
      let minX = Infinity;
      let minY = Infinity;
      let minZ = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let maxZ = -Infinity;

      for (let sz = 0; sz < subVSideZ; sz++) {
        const srcRow = (offZ + sz) * vSide + offX;
        const dstRow = sz * subVSideX;
        for (let sx = 0; sx < subVSideX; sx++) {
          const srcIdx = srcRow + sx;
          const dstIdx = dstRow + sx;
          const px = slot.positions[srcIdx * 3];
          const py = slot.positions[srcIdx * 3 + 1];
          const pz = slot.positions[srcIdx * 3 + 2];
          if (px < minX) minX = px;
          if (py < minY) minY = py;
          if (pz < minZ) minZ = pz;
          if (px > maxX) maxX = px;
          if (py > maxY) maxY = py;
          if (pz > maxZ) maxZ = pz;

          sub.positions[dstIdx * 3] = px;
          sub.positions[dstIdx * 3 + 1] = py;
          sub.positions[dstIdx * 3 + 2] = pz;
          sub.normals[dstIdx * 3] = slot.normals[srcIdx * 3];
          sub.normals[dstIdx * 3 + 1] = slot.normals[srcIdx * 3 + 1];
          sub.normals[dstIdx * 3 + 2] = slot.normals[srcIdx * 3 + 2];
          sub.uvs[dstIdx * 2] = slot.uvs[srcIdx * 2];
          sub.uvs[dstIdx * 2 + 1] = slot.uvs[srcIdx * 2 + 1];
          sub.colors[dstIdx * 4] = slot.colors[srcIdx * 4];
          sub.colors[dstIdx * 4 + 1] = slot.colors[srcIdx * 4 + 1];
          sub.colors[dstIdx * 4 + 2] = slot.colors[srcIdx * 4 + 2];
          sub.colors[dstIdx * 4 + 3] = slot.colors[srcIdx * 4 + 3];
        }
      }

      sub.mesh.setPositions(sub.positions);
      sub.mesh.setNormals(sub.normals);
      sub.mesh.setUvs(0, sub.uvs);
      sub.mesh.setColors32(sub.colors);
      sub.mesh.update(PRIMITIVE_TRIANGLES, false);

      sub.bounds.center.set((minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5);
      sub.bounds.halfExtents.set(
        (maxX - minX) * 0.5 + 0.8,
        (maxY - minY) * 0.5 + 1.2,
        (maxZ - minZ) * 0.5 + 0.8,
      );
      if (sub.entity.render) {
        sub.entity.render.customAabb = sub.bounds;
      }
    }
  }

  destroy(): void {
    this.chunkByKey.clear();
    for (const slot of this.chunkPool) {
      for (const sub of slot.subChunks) {
        sub.mesh.destroy();
      }
    }
    this.chunkPool.length = 0;
    for (const wing of this.horizonWings) {
      wing.mesh.destroy();
    }
    this.horizonWings.length = 0;
    this.horizonEntity?.destroy();
    this.rootEntity?.destroy();
  }
}
