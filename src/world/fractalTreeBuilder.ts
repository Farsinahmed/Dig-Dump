import {
  BLEND_NONE,
  CULLFACE_NONE,
  Color,
  GraphicsDevice,
  Mesh,
  PRIMITIVE_TRIANGLES,
  SHADERLANGUAGE_GLSL,
  StandardMaterial,
} from 'playcanvas';
import type { ToonMaterialFactory } from '../core/toonMaterial';
import type { ProceduralTextureBank } from '../core/textureAtlas';
import type { WindState } from './windSystem';

export type TreeSpecies = 'pine' | 'oak' | 'birch';

export interface FractalTreeRawData {
  species: TreeSpecies;
  variantIndex: number;
  seed: number;
  trunkBaseRadius: number;
  maxHeight: number;
  branchLevelCount: number;
  rootCount: number;
  leafClusterCount: number;
  branchPositions: Float32Array;
  branchNormals: Float32Array;
  branchUvs: Float32Array;
  branchColors: Uint8Array;
  branchIndices: Uint16Array;
  leafPositions: Float32Array;
  leafNormals: Float32Array;
  leafUvs: Float32Array;
  leafColors: Uint8Array;
  leafIndices: Uint16Array;
}

export interface FractalTreeVariant {
  species: TreeSpecies;
  variantIndex: number;
  seed: number;
  trunkBaseRadius: number;
  maxHeight: number;
  mesh: Mesh;
}

export interface FractalTreeLibrary {
  variants: FractalTreeVariant[];
  variantsBySpecies: Record<TreeSpecies, FractalTreeVariant[]>;
  midMeshes: Record<TreeSpecies, Mesh>;
  billboardMeshes: Record<TreeSpecies, Mesh>;
  treeMat: StandardMaterial;
  billboardMat: StandardMaterial;
  updateWind: (timeSec: number, rainIntensity: number, wind?: WindState) => void;
  destroy: () => void;
}

function createRng(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Vec3Tuple {
  x: number;
  y: number;
  z: number;
}

function vNorm(x: number, y: number, z: number): Vec3Tuple {
  const l = Math.hypot(x, y, z) || 1;
  return { x: x / l, y: y / l, z: z / l };
}

function vCross(a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function buildOrthoFrame(dir: Vec3Tuple, twistRad: number): { right: Vec3Tuple; forward: Vec3Tuple } {
  const upRef: Vec3Tuple = Math.abs(dir.y) > 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
  const rawR = vNorm(
    vCross(upRef, dir).x,
    vCross(upRef, dir).y,
    vCross(upRef, dir).z,
  );
  const rawF = vNorm(
    vCross(dir, rawR).x,
    vCross(dir, rawR).y,
    vCross(dir, rawR).z,
  );
  const c = Math.cos(twistRad);
  const s = Math.sin(twistRad);
  return {
    right: {
      x: rawR.x * c + rawF.x * s,
      y: rawR.y * c + rawF.y * s,
      z: rawR.z * c + rawF.z * s,
    },
    forward: {
      x: rawF.x * c - rawR.x * s,
      y: rawF.y * c - rawR.y * s,
      z: rawF.z * c - rawR.z * s,
    },
  };
}

interface MeshAccumulator {
  pos: number[];
  norm: number[];
  uv: number[];
  col: number[];
  idx: number[];
}

function makeAccum(): MeshAccumulator {
  return { pos: [], norm: [], uv: [], col: [], idx: [] };
}

function pushColorHex(hex: string): [number, number, number] {
  const c = new Color().fromString(hex);
  return [Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255)];
}

/**
 * Emits a smooth continuously tapering multi-ring tube along control points
 * with Bark UVs mapped cleanly inside Tile (1,1) [0.53..0.97, 0.53..0.97]
 * so trunks, flared roots, branches, and twigs stay solid with zero bleed.
 */
function appendTaperedTube(
  acc: MeshAccumulator,
  points: readonly Vec3Tuple[],
  radii: readonly number[],
  radialSegs: number,
  colorRgb: readonly [number, number, number],
  tipColorRgb: readonly [number, number, number],
  uvScaleV: number,
  capTip = true,
): void {
  if (points.length < 2) return;
  const ringStride = radialSegs + 1;
  const baseV = acc.pos.length / 3;
  let arcV = 0;

  let prevRight: Vec3Tuple | null = null;
  let prevFwd: Vec3Tuple | null = null;

  for (let pIdx = 0; pIdx < points.length; pIdx++) {
    const p = points[pIdx];
    const next = points[Math.min(points.length - 1, pIdx + 1)];
    const prev = points[Math.max(0, pIdx - 1)];
    if (pIdx > 0) {
      arcV += Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z) * uvScaleV;
    }
    const tangent = vNorm(next.x - prev.x, next.y - prev.y, next.z - prev.z);

    let right: Vec3Tuple;
    let forward: Vec3Tuple;
    if (!prevRight || !prevFwd) {
      const f = buildOrthoFrame(tangent, 0);
      right = f.right;
      forward = f.forward;
    } else {
      const proj = tangent.x * prevRight.x + tangent.y * prevRight.y + tangent.z * prevRight.z;
      right = vNorm(
        prevRight.x - tangent.x * proj,
        prevRight.y - tangent.y * proj,
        prevRight.z - tangent.z * proj,
      );
      forward = vNorm(
        vCross(tangent, right).x,
        vCross(tangent, right).y,
        vCross(tangent, right).z,
      );
    }
    prevRight = right;
    prevFwd = forward;

    const r = radii[pIdx];
    const tFrac = pIdx / (points.length - 1);
    const cr = Math.round(colorRgb[0] + (tipColorRgb[0] - colorRgb[0]) * tFrac);
    const cg = Math.round(colorRgb[1] + (tipColorRgb[1] - colorRgb[1]) * tFrac);
    const cb = Math.round(colorRgb[2] + (tipColorRgb[2] - colorRgb[2]) * tFrac);
    const barkV = 0.53 + (0.5 - 0.5 * Math.cos(arcV * 2.2)) * 0.44;

    for (let s = 0; s <= radialSegs; s++) {
      const uRing = s / radialSegs;
      const barkU = 0.53 + (1 - Math.abs(uRing * 2 - 1)) * 0.44;
      const a = uRing * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const nx = right.x * ca + forward.x * sa;
      const ny = right.y * ca + forward.y * sa;
      const nz = right.z * ca + forward.z * sa;
      acc.pos.push(p.x + nx * r, p.y + ny * r, p.z + nz * r);
      acc.norm.push(nx, ny, nz);
      acc.uv.push(barkU, barkV);
      acc.col.push(cr, cg, cb, 255);
    }
  }

  for (let pIdx = 0; pIdx < points.length - 1; pIdx++) {
    for (let s = 0; s < radialSegs; s++) {
      const a = baseV + pIdx * ringStride + s;
      const b = a + 1;
      const c = a + ringStride;
      const d = c + 1;
      acc.idx.push(a, b, c, b, d, c);
    }
  }

  if (capTip && radii[radii.length - 1] > 0.015) {
    const tip = points[points.length - 1];
    const prev = points[points.length - 2];
    const tipTan = vNorm(tip.x - prev.x, tip.y - prev.y, tip.z - prev.z);
    const capApexIdx = acc.pos.length / 3;
    const capLen = radii[radii.length - 1] * 1.1;
    acc.pos.push(
      tip.x + tipTan.x * capLen,
      tip.y + tipTan.y * capLen,
      tip.z + tipTan.z * capLen,
    );
    acc.norm.push(tipTan.x, tipTan.y, tipTan.z);
    acc.uv.push(0.75, 0.75);
    acc.col.push(tipColorRgb[0], tipColorRgb[1], tipColorRgb[2], 255);

    const lastRingStart = baseV + (points.length - 1) * ringStride;
    for (let s = 0; s < radialSegs; s++) {
      acc.idx.push(lastRingStart + s, lastRingStart + s + 1, capApexIdx);
    }
  }
}

interface LeafPalette {
  uvRect: readonly [number, number, number, number];
  colors: readonly [number, number, number][];
}

function getLeafPalette(species: TreeSpecies): LeafPalette {
  if (species === 'pine') {
    return {
      uvRect: [0.02, 0.02, 0.48, 0.48],
      colors: [
        pushColorHex('#2F7A36'),
        pushColorHex('#3D8E42'),
        pushColorHex('#4CA44B'),
        pushColorHex('#24632B'),
      ],
    };
  }
  if (species === 'oak') {
    return {
      uvRect: [0.52, 0.02, 0.98, 0.48],
      colors: [
        pushColorHex('#4D9F3E'),
        pushColorHex('#62B548'),
        pushColorHex('#76C64F'),
        pushColorHex('#3C8532'),
      ],
    };
  }
  return {
    uvRect: [0.02, 0.52, 0.48, 0.98],
    colors: [
      pushColorHex('#7BC043'),
      pushColorHex('#94D454'),
      pushColorHex('#ABD95E'),
      pushColorHex('#5FA538'),
    ],
  };
}

/**
 * Attaches crossed, gently cupped alpha-cutout leaf cards around twig endpoints
 * so foliage forms lively breathable volumetric clusters rather than solid blobs.
 */
function appendLeafCluster(
  acc: MeshAccumulator,
  center: Vec3Tuple,
  twigDir: Vec3Tuple,
  species: TreeSpecies,
  cardSize: number,
  cardCount: number,
  rng: () => number,
): void {
  const palette = getLeafPalette(species);
  const [u0, v0, u1, v1] = palette.uvRect;
  const um = (u0 + u1) * 0.5;
  const vm = (v0 + v1) * 0.5;

  for (let c = 0; c < cardCount; c++) {
    // 2 to 3 crossed/angled cards intersecting through the cluster center so silhouettes look organic from all 360° angles
    const yaw = (c / cardCount) * Math.PI + (rng() - 0.5) * 0.42;
    const pitch = (c % 2 === 0 ? 0.36 : -0.32) + (rng() - 0.5) * 0.35;
    const offsetR = cardSize * (0.06 + rng() * 0.2);

    const cx = center.x + twigDir.x * cardSize * 0.18 + Math.cos(yaw) * offsetR;
    const cy = center.y + twigDir.y * cardSize * 0.14 + Math.sin(pitch) * offsetR * 0.48;
    const cz = center.z + twigDir.z * cardSize * 0.18 + Math.sin(yaw) * offsetR;

    const dir = vNorm(
      Math.cos(yaw) * Math.cos(pitch),
      Math.sin(pitch) + 0.18,
      Math.sin(yaw) * Math.cos(pitch),
    );
    const frame = buildOrthoFrame(dir, (rng() - 0.5) * 1.15);
    const rx = frame.right;
    const ry = frame.forward;

    const hw = cardSize * (0.64 + rng() * 0.28);
    const hh = cardSize * (0.62 + rng() * 0.28);
    const cup = cardSize * 0.14;
    const shade = palette.colors[Math.floor(rng() * palette.colors.length)];
    const heightBoost = Math.min(1.16, 0.92 + center.y * 0.025);
    const rCol = Math.min(255, Math.round(shade[0] * heightBoost));
    const gCol = Math.min(255, Math.round(shade[1] * heightBoost));
    const bCol = Math.min(255, Math.round(shade[2] * heightBoost));

    const base = acc.pos.length / 3;
    const normal = dir;

    const pushV = (lx: number, ly: number, lz: number, u: number, v: number) => {
      acc.pos.push(cx + lx, cy + ly, cz + lz);
      acc.norm.push(normal.x, normal.y, normal.z);
      acc.uv.push(u, v);
      acc.col.push(rCol, gCol, bCol, 255);
    };

    pushV(-rx.x * hw - ry.x * hh, -rx.y * hw - ry.y * hh, -rx.z * hw - ry.z * hh, u0, v1);
    pushV(rx.x * hw - ry.x * hh, rx.y * hw - ry.y * hh, rx.z * hw - ry.z * hh, u1, v1);
    pushV(rx.x * hw + ry.x * hh, rx.y * hw + ry.y * hh, rx.z * hw + ry.z * hh, u1, v0);
    pushV(-rx.x * hw + ry.x * hh, -rx.y * hw + ry.y * hh, -rx.z * hw + ry.z * hh, u0, v0);
    pushV(normal.x * cup, normal.y * cup, normal.z * cup, um, vm);

    acc.idx.push(
      base + 0, base + 1, base + 4,
      base + 1, base + 2, base + 4,
      base + 2, base + 3, base + 4,
      base + 3, base + 0, base + 4,
    );
  }
}

interface SpeciesProfile {
  trunkHeight: [number, number];
  trunkRadius: [number, number];
  barkBase: [number, number, number];
  barkTip: [number, number, number];
  leanStrength: number;
  rootCount: number;
  lvl1Branches: number;
  lvl2PerBranch: number;
  lvl3PerSub: number;
  lvl1AngleOut: [number, number];
  lvl1LengthFactor: number;
  lvl1RadiusFactor: number;
  lvl2LengthFactor: number;
  lvl3LengthFactor: number;
  branchBendUp: number;
  leafSize: number;
  leafCardsPerTwig: number;
}

function getSpeciesProfile(species: TreeSpecies): SpeciesProfile {
  if (species === 'pine') {
    return {
      trunkHeight: [8.4, 10.2],
      trunkRadius: [0.33, 0.4],
      barkBase: pushColorHex('#643E24'),
      barkTip: pushColorHex('#7F5435'),
      leanStrength: 0.08,
      rootCount: 5,
      lvl1Branches: 7,
      lvl2PerBranch: 2,
      lvl3PerSub: 2,
      lvl1AngleOut: [0.95, 1.28],
      lvl1LengthFactor: 0.36,
      lvl1RadiusFactor: 0.44,
      lvl2LengthFactor: 0.62,
      lvl3LengthFactor: 0.56,
      branchBendUp: -0.14,
      leafSize: 1.14,
      leafCardsPerTwig: 3,
    };
  }
  if (species === 'oak') {
    return {
      trunkHeight: [4.2, 5.2],
      trunkRadius: [0.42, 0.5],
      barkBase: pushColorHex('#5B3F28'),
      barkTip: pushColorHex('#735337'),
      leanStrength: 0.14,
      rootCount: 5,
      lvl1Branches: 5,
      lvl2PerBranch: 3,
      lvl3PerSub: 2,
      lvl1AngleOut: [0.55, 0.98],
      lvl1LengthFactor: 0.72,
      lvl1RadiusFactor: 0.56,
      lvl2LengthFactor: 0.62,
      lvl3LengthFactor: 0.58,
      branchBendUp: 0.18,
      leafSize: 1.32,
      leafCardsPerTwig: 3,
    };
  }
  return {
    trunkHeight: [6.4, 7.8],
    trunkRadius: [0.22, 0.28],
    barkBase: pushColorHex('#6B645A'),
    barkTip: pushColorHex('#EFE9DD'),
    leanStrength: 0.19,
    rootCount: 4,
    lvl1Branches: 5,
    lvl2PerBranch: 2,
    lvl3PerSub: 2,
    lvl1AngleOut: [0.38, 0.72],
    lvl1LengthFactor: 0.56,
    lvl1RadiusFactor: 0.52,
    lvl2LengthFactor: 0.6,
    lvl3LengthFactor: 0.55,
    branchBendUp: 0.22,
    leafSize: 1.1,
    leafCardsPerTwig: 3,
  };
}

/**
 * Generates deterministic 4-level fractal branching geometry (`Trunk+Roots -> Main -> Sub -> Twigs`)
 * and separate alpha-cutout leaf card clusters for one species variant.
 */
export function buildFractalTreeRawData(
  species: TreeSpecies,
  variantIndex: number,
  seed: number,
): FractalTreeRawData {
  const rng = createRng(seed);
  const spec = getSpeciesProfile(species);
  const branchAcc = makeAccum();
  const leafAcc = makeAccum();

  const trunkH = spec.trunkHeight[0] + rng() * (spec.trunkHeight[1] - spec.trunkHeight[0]);
  const trunkR = spec.trunkRadius[0] + rng() * (spec.trunkRadius[1] - spec.trunkRadius[0]);
  const leanX = (rng() - 0.5) * spec.leanStrength * 2;
  const leanZ = (rng() - 0.5) * spec.leanStrength * 2;

  // Level 0A: Flared Roots anchored deep into ground (`-0.22m`) and merging smoothly into trunk base
  for (let r = 0; r < spec.rootCount; r++) {
    const a = (r / spec.rootCount) * Math.PI * 2 + (rng() - 0.5) * 0.45;
    const dx = Math.cos(a);
    const dz = Math.sin(a);
    const rootOut = trunkR * (1.85 + rng() * 0.9);
    const pts: Vec3Tuple[] = [
      { x: dx * trunkR * 0.35, y: trunkH * 0.11, z: dz * trunkR * 0.35 },
      { x: dx * rootOut * 0.65, y: 0.22, z: dz * rootOut * 0.65 },
      { x: dx * rootOut, y: -0.22, z: dz * rootOut },
    ];
    const radii = [trunkR * 0.58, trunkR * 0.4, trunkR * 0.18];
    appendTaperedTube(branchAcc, pts, radii, 5, spec.barkBase, spec.barkBase, 0.7, false);
  }

  // Level 0B: Gently curved tapering trunk spline
  const trunkSegs = 6;
  const trunkPts: Vec3Tuple[] = [];
  const trunkRadii: number[] = [];
  for (let i = 0; i <= trunkSegs; i++) {
    const t = i / trunkSegs;
    const flare = i === 0 ? 1.32 : i === 1 ? 1.06 : 1.0;
    const r = trunkR * flare * (1 - t * (species === 'pine' ? 0.78 : 0.62));
    const swayCurve = Math.sin(t * Math.PI * 0.85) * 0.45;
    trunkPts.push({
      x: leanX * t * trunkH + swayCurve * (variantIndex - 1) * 0.35,
      y: -0.15 + t * (trunkH + 0.15),
      z: leanZ * t * trunkH,
    });
    trunkRadii.push(Math.max(0.05, r));
  }
  appendTaperedTube(branchAcc, trunkPts, trunkRadii, 7, spec.barkBase, spec.barkTip, 0.55, true);

  let leafClusterCount = 0;
  let maxHeight = trunkH;

  if (species === 'pine') {
    const topTip = trunkPts[trunkPts.length - 1];
    appendLeafCluster(leafAcc, topTip, { x: 0, y: 1, z: 0 }, species, spec.leafSize * 0.95, 5, rng);
    leafClusterCount++;
  }

  const spawnChildSpline = (
    startPt: Vec3Tuple,
    dir: Vec3Tuple,
    length: number,
    rStart: number,
    rEnd: number,
    bendUp: number,
    segs: number,
    radialSegs: number,
    cStart: readonly [number, number, number],
    cEnd: readonly [number, number, number],
  ): Vec3Tuple[] => {
    const pts: Vec3Tuple[] = [
      {
        x: startPt.x - dir.x * rStart * 0.35,
        y: startPt.y - dir.y * rStart * 0.35,
        z: startPt.z - dir.z * rStart * 0.35,
      },
    ];
    const radii: number[] = [rStart];
    let cur = { ...startPt };
    const stepLen = length / segs;
    let curDir = { ...dir };
    for (let s = 1; s <= segs; s++) {
      const f = s / segs;
      curDir = vNorm(
        curDir.x,
        curDir.y + bendUp * (0.45 + f * 0.55),
        curDir.z,
      );
      cur = {
        x: cur.x + curDir.x * stepLen,
        y: cur.y + curDir.y * stepLen,
        z: cur.z + curDir.z * stepLen,
      };
      pts.push(cur);
      radii.push(Math.max(0.018, rStart + (rEnd - rStart) * f));
      if (cur.y > maxHeight) maxHeight = cur.y;
    }
    appendTaperedTube(branchAcc, pts, radii, radialSegs, cStart, cEnd, 0.75, true);
    return pts;
  };

  for (let b = 0; b < spec.lvl1Branches; b++) {
    const tAttach =
      species === 'pine'
        ? 0.28 + (b / Math.max(1, spec.lvl1Branches - 1)) * 0.65
        : 0.56 + (b / Math.max(1, spec.lvl1Branches - 1)) * 0.4;

    const segFloat = tAttach * trunkSegs;
    const sIdx = Math.min(trunkSegs - 1, Math.floor(segFloat));
    const sFrac = segFloat - sIdx;
    const attachPt: Vec3Tuple = {
      x: trunkPts[sIdx].x + (trunkPts[sIdx + 1].x - trunkPts[sIdx].x) * sFrac,
      y: trunkPts[sIdx].y + (trunkPts[sIdx + 1].y - trunkPts[sIdx].y) * sFrac,
      z: trunkPts[sIdx].z + (trunkPts[sIdx + 1].z - trunkPts[sIdx].z) * sFrac,
    };
    const parentR = trunkRadii[sIdx] + (trunkRadii[sIdx + 1] - trunkRadii[sIdx]) * sFrac;
    const bAzimuth = b * 2.399963 + variantIndex * 1.15 + (rng() - 0.5) * 0.42;
    const angleOut = spec.lvl1AngleOut[0] + rng() * (spec.lvl1AngleOut[1] - spec.lvl1AngleOut[0]);
    const dir1 = vNorm(
      Math.cos(bAzimuth) * Math.sin(angleOut),
      Math.cos(angleOut),
      Math.sin(bAzimuth) * Math.sin(angleOut),
    );
    const tierScale = species === 'pine' ? 1.15 - tAttach * 0.68 : 0.92 + rng() * 0.26;
    const len1 = trunkH * spec.lvl1LengthFactor * tierScale;
    const r1Start = Math.max(0.055, parentR * spec.lvl1RadiusFactor);
    const r1End = r1Start * 0.48;
    const pts1 = spawnChildSpline(
      attachPt,
      dir1,
      len1,
      r1Start,
      r1End,
      spec.branchBendUp,
      3,
      5,
      spec.barkTip,
      spec.barkTip,
    );

    for (let s = 0; s < spec.lvl2PerBranch; s++) {
      const f2 = 0.44 + (s / Math.max(1, spec.lvl2PerBranch - 1)) * 0.48;
      const pIdx2 = Math.min(pts1.length - 1, Math.round(f2 * (pts1.length - 1)));
      const anchor2 = pts1[pIdx2];
      const r2Start = Math.max(0.032, (r1Start + (r1End - r1Start) * f2) * 0.65);
      const r2End = r2Start * 0.5;
      const sideSign = s % 2 === 0 ? 1 : -1;
      const twist2 = bAzimuth + sideSign * (0.68 + rng() * 0.48);
      const elev2 = Math.max(-0.2, Math.min(0.85, dir1.y + (rng() - 0.3) * 0.5));
      const dir2 = vNorm(Math.cos(twist2), elev2, Math.sin(twist2));
      const len2 = len1 * spec.lvl2LengthFactor * (0.85 + rng() * 0.3);

      const pts2 = spawnChildSpline(
        anchor2,
        dir2,
        len2,
        r2Start,
        r2End,
        spec.branchBendUp * 0.65,
        2,
        4,
        spec.barkTip,
        spec.barkTip,
      );

      for (let tw = 0; tw < spec.lvl3PerSub; tw++) {
        const f3 = tw === 0 ? 0.58 : 0.96;
        const pIdx3 = Math.min(pts2.length - 1, Math.round(f3 * (pts2.length - 1)));
        const anchor3 = pts2[pIdx3];
        const r3Start = Math.max(0.018, (r2Start + (r2End - r2Start) * f3) * 0.65);
        const r3End = Math.max(0.012, r3Start * 0.46);
        const twist3 = twist2 + (tw === 0 ? -0.65 : 0.65) + (rng() - 0.5) * 0.45;
        const dir3 = vNorm(
          Math.cos(twist3),
          Math.max(-0.15, Math.min(0.9, dir2.y + (rng() - 0.25) * 0.55)),
          Math.sin(twist3),
        );
        const len3 = len2 * spec.lvl3LengthFactor * (0.82 + rng() * 0.34);

        const pts3 = spawnChildSpline(
          anchor3,
          dir3,
          len3,
          r3Start,
          r3End,
          0.08,
          2,
          3,
          spec.barkTip,
          spec.barkTip,
        );

        const twigTip = pts3[pts3.length - 1];
        if (twigTip.y + spec.leafSize * 0.5 > maxHeight) {
          maxHeight = twigTip.y + spec.leafSize * 0.5;
        }
        appendLeafCluster(
          leafAcc,
          twigTip,
          dir3,
          species,
          spec.leafSize * (0.88 + rng() * 0.26),
          spec.leafCardsPerTwig,
          rng,
        );
        leafClusterCount++;
      }
    }

    const tip1 = pts1[pts1.length - 1];
    appendLeafCluster(leafAcc, tip1, dir1, species, spec.leafSize * 0.95, 3, rng);
    leafClusterCount++;
  }

  return {
    species,
    variantIndex,
    seed,
    trunkBaseRadius: trunkR,
    maxHeight,
    branchLevelCount: 4,
    rootCount: spec.rootCount,
    leafClusterCount,
    branchPositions: new Float32Array(branchAcc.pos),
    branchNormals: new Float32Array(branchAcc.norm),
    branchUvs: new Float32Array(branchAcc.uv),
    branchColors: new Uint8Array(branchAcc.col),
    branchIndices: new Uint16Array(branchAcc.idx),
    leafPositions: new Float32Array(leafAcc.pos),
    leafNormals: new Float32Array(leafAcc.norm),
    leafUvs: new Float32Array(leafAcc.uv),
    leafColors: new Uint8Array(leafAcc.col),
    leafIndices: new Uint16Array(leafAcc.idx),
  };
}

function createMeshFromRaw(
  device: GraphicsDevice,
  positions: Float32Array,
  normals: Float32Array,
  uvs: Float32Array,
  colors: Uint8Array,
  indices: Uint16Array,
): Mesh {
  const mesh = new Mesh(device);
  mesh.setPositions(positions);
  mesh.setNormals(normals);
  mesh.setUvs(0, uvs);
  mesh.setColors32(colors);
  mesh.setIndices(indices);
  mesh.update(PRIMITIVE_TRIANGLES);
  return mesh;
}

function createMergedVariantMesh(device: GraphicsDevice, raw: FractalTreeRawData): Mesh {
  const bVerts = raw.branchPositions.length / 3;
  const pos = new Float32Array(raw.branchPositions.length + raw.leafPositions.length);
  pos.set(raw.branchPositions, 0);
  pos.set(raw.leafPositions, raw.branchPositions.length);

  const norm = new Float32Array(raw.branchNormals.length + raw.leafNormals.length);
  norm.set(raw.branchNormals, 0);
  norm.set(raw.leafNormals, raw.branchNormals.length);

  const uv = new Float32Array(raw.branchUvs.length + raw.leafUvs.length);
  uv.set(raw.branchUvs, 0);
  uv.set(raw.leafUvs, raw.branchUvs.length);

  const col = new Uint8Array(raw.branchColors.length + raw.leafColors.length);
  col.set(raw.branchColors, 0);
  col.set(raw.leafColors, raw.branchColors.length);

  const idx = new Uint16Array(raw.branchIndices.length + raw.leafIndices.length);
  idx.set(raw.branchIndices, 0);
  for (let i = 0; i < raw.leafIndices.length; i++) {
    idx[raw.branchIndices.length + i] = raw.leafIndices[i] + bVerts;
  }

  return createMeshFromRaw(device, pos, norm, uv, col, idx);
}

/**
 * Simplified 2-level mid-distance mesh (`~48..112 m`) with real trunk, scaffold limbs,
 * and alpha-cutout leaf cards on the same unified tree atlas (1 DC per species).
 */
function buildMidLodMesh(device: GraphicsDevice, species: TreeSpecies): Mesh {
  const acc = makeAccum();
  const rng = createRng(species === 'pine' ? 911 : species === 'oak' ? 922 : 933);
  const spec = getSpeciesProfile(species);

  const trunkH = (spec.trunkHeight[0] + spec.trunkHeight[1]) * 0.5;
  const trunkR = (spec.trunkRadius[0] + spec.trunkRadius[1]) * 0.5;

  appendTaperedTube(
    acc,
    [
      { x: 0, y: -0.15, z: 0 },
      { x: 0, y: trunkH * 0.55, z: 0 },
      { x: 0, y: trunkH, z: 0 },
    ],
    [trunkR * 1.25, trunkR * 0.85, trunkR * 0.3],
    5,
    spec.barkBase,
    spec.barkTip,
    0.5,
    true,
  );

  if (species === 'pine') {
    appendLeafCluster(acc, { x: 0, y: trunkH + 0.35, z: 0 }, { x: 0, y: 1, z: 0 }, species, 1.55, 4, rng);
  }

  const branchCount = species === 'pine' ? 5 : 4;
  for (let i = 0; i < branchCount; i++) {
    const tAttach = species === 'pine' ? 0.32 + (i / (branchCount - 1)) * 0.58 : 0.62 + (i / branchCount) * 0.32;
    const attachY = trunkH * tAttach;
    const az = i * 2.399963;
    const angleOut = (spec.lvl1AngleOut[0] + spec.lvl1AngleOut[1]) * 0.5;
    const dir = vNorm(Math.cos(az) * Math.sin(angleOut), Math.cos(angleOut), Math.sin(az) * Math.sin(angleOut));
    const len = trunkH * spec.lvl1LengthFactor * (species === 'pine' ? 1.1 - tAttach * 0.6 : 0.98);
    const tip: Vec3Tuple = { x: dir.x * len, y: attachY + dir.y * len, z: dir.z * len };

    appendTaperedTube(
      acc,
      [{ x: 0, y: attachY, z: 0 }, tip],
      [trunkR * 0.52, trunkR * 0.2],
      4,
      spec.barkTip,
      spec.barkTip,
      0.6,
      true,
    );
    appendLeafCluster(acc, tip, dir, species, spec.leafSize * 1.7, 5, rng);
    const midPt: Vec3Tuple = { x: tip.x * 0.6, y: attachY + (tip.y - attachY) * 0.6, z: tip.z * 0.6 };
    appendLeafCluster(acc, midPt, dir, species, spec.leafSize * 1.45, 4, rng);
  }

  return createMeshFromRaw(
    device,
    new Float32Array(acc.pos),
    new Float32Array(acc.norm),
    new Float32Array(acc.uv),
    new Uint8Array(acc.col),
    new Uint16Array(acc.idx),
  );
}

/**
 * Builds crossed-card far billboard (`112..260 m`) sampling 1 column of `treeBillboardAtlas`.
 */
function buildFarBillboardMesh(device: GraphicsDevice, species: TreeSpecies): Mesh {
  const colIdx = species === 'pine' ? 0 : species === 'oak' ? 1 : 2;
  const u0 = colIdx / 3 + 0.015;
  const u1 = (colIdx + 1) / 3 - 0.015;
  const h = species === 'pine' ? 10.6 : species === 'oak' ? 8.8 : 9.4;
  const hw = species === 'oak' ? 4.4 : 3.6;

  const pos: number[] = [];
  const norm: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];

  for (const ang of [0, Math.PI / 3, (Math.PI * 2) / 3]) {
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const b = pos.length / 3;
    pos.push(-ca * hw, -0.2, -sa * hw);
    pos.push(ca * hw, -0.2, sa * hw);
    pos.push(ca * hw, h, sa * hw);
    pos.push(-ca * hw, h, -sa * hw);
    for (let k = 0; k < 4; k++) {
      norm.push(-sa, 0.35, ca);
      col.push(255, 255, 255, 255);
    }
    uv.push(u0, 1, u1, 1, u1, 0, u0, 0);
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }

  return createMeshFromRaw(
    device,
    new Float32Array(pos),
    new Float32Array(norm),
    new Float32Array(uv),
    new Uint8Array(col),
    new Uint16Array(idx),
  );
}

const WIND_TRANSFORM_VS = /* glsl */ `
uniform float uWindTime;
uniform float uWindStrength;
uniform float uLeafFlutter;
uniform vec2 uWindDir;
#ifdef PIXELSNAP
uniform vec4 screen_size;
#endif
#ifdef SCREENSPACE
uniform float projectionFlipY;
#endif
vec4 evalWorldPosition(vec3 vertexPosition, mat4 modelMatrix) {
	vec3 localPos = getLocalPosition(vertexPosition);
	#ifdef NINESLICED
		localPos.xz *= outerScale;
		vec2 positiveUnitOffset = clamp(vertexPosition.xz, vec2(0.0), vec2(1.0));
		vec2 negativeUnitOffset = clamp(-vertexPosition.xz, vec2(0.0), vec2(1.0));
		localPos.xz += (-positiveUnitOffset * innerOffset.xy + negativeUnitOffset * innerOffset.zw) * vertex_texCoord0.xy;
		vTiledUv = (localPos.xz - outerScale + innerOffset.xy) * -0.5 + 1.0;
		localPos.xz *= -0.5;
		localPos = localPos.xzy;
	#endif

	// Procedural wind sway: thicker base trunk stays steady while upper branches & twigs bend downwind
	vec3 instRoot = modelMatrix[3].xyz;
	float treePhase = dot(instRoot.xz, vec2(0.17, 0.29));
	float hNorm = clamp(localPos.y / 10.5, 0.0, 1.15);
	float crownFactor = smoothstep(0.12, 1.0, hNorm);
	float twigReach = clamp(length(localPos.xz) * 0.24 + crownFactor * 0.42, 0.0, 1.6);
	float swayAmp = pow(crownFactor, 1.35) * twigReach * uWindStrength;
	float steadyLean = pow(crownFactor, 1.55) * uWindStrength * 0.42;
	float gust = sin(uWindTime * 1.45 + treePhase + hNorm * 0.85)
		+ 0.42 * sin(uWindTime * 3.25 + treePhase * 1.7 + localPos.x * 0.6);
	vec2 perpDir = vec2(-uWindDir.y, uWindDir.x);
	localPos.xz += uWindDir * (steadyLean + gust * swayAmp * 0.82) + perpDir * (gust * swayAmp * 0.28);

	// Bark resides strictly inside tile (1,1): uv.x >= 0.5 && uv.y >= 0.5; leaf cards flutter independently
	#ifdef UV0
	if (uLeafFlutter > 0.005 && (vertex_texCoord0.x < 0.5 || vertex_texCoord0.y < 0.5)) {
		float flutter = sin(uWindTime * 6.8 + dot(localPos.xyz, vec3(3.1, 2.7, 3.9)) + treePhase) * uLeafFlutter;
		localPos.y += flutter * 0.7;
		localPos.xz += perpDir * flutter + uWindDir * abs(flutter) * 0.55;
	}
	#endif

	vec4 posW = modelMatrix * vec4(localPos, 1.0);
	#ifdef SCREENSPACE
		#ifdef REVERSE_Z
			posW.zw = vec2(1.0, 1.0);
		#else
			posW.zw = vec2(0.0, 1.0);
		#endif
	#endif
	return posW;
}
vec4 getPosition() {
	dModelMatrix = getModelMatrix();
	vec4 posW = evalWorldPosition(vertex_position.xyz, dModelMatrix);
	dPositionW = posW.xyz;
	vec4 screenPos;
	#ifdef UV1LAYOUT
		screenPos = vec4(vertex_texCoord1.xy * 2.0 - 1.0, 0.5, 1);
		#ifdef WEBGPU
			screenPos.y *= -1.0;
		#endif
	#else
		#ifdef SCREENSPACE
			screenPos = posW;
			screenPos.y *= projectionFlipY;
		#else
			screenPos = matrix_viewProjection * posW;
		#endif
		#ifdef PIXELSNAP
			screenPos.xy = (screenPos.xy * 0.5) + 0.5;
			screenPos.xy *= screen_size.xy;
			screenPos.xy = floor(screenPos.xy);
			screenPos.xy *= screen_size.zw;
			screenPos.xy = (screenPos.xy * 2.0) - 1.0;
		#endif
	#endif
	return screenPos;
}
vec3 getWorldPosition() {
	return dPositionW;
}
`;

function applyWindShader(mat: StandardMaterial): void {
  const chunks = mat.getShaderChunks(SHADERLANGUAGE_GLSL);
  chunks.set('transformVS', WIND_TRANSFORM_VS);
  mat.shaderChunksVersion = '2.25';
  mat.setParameter('uWindTime', 0);
  mat.setParameter('uWindStrength', 0.24);
  mat.setParameter('uLeafFlutter', 0);
  mat.setParameter('uWindDir', [0.86, 0.51]);
  mat.update();
}

export function createFractalTreeLibrary(
  device: GraphicsDevice,
  _materials: ToonMaterialFactory,
  textures?: ProceduralTextureBank,
): FractalTreeLibrary {
  const speciesList: readonly TreeSpecies[] = ['pine', 'oak', 'birch'];
  const variants: FractalTreeVariant[] = [];
  const variantsBySpecies: Record<TreeSpecies, FractalTreeVariant[]> = {
    pine: [],
    oak: [],
    birch: [],
  };

  for (let sIdx = 0; sIdx < speciesList.length; sIdx++) {
    const species = speciesList[sIdx];
    for (let vIdx = 0; vIdx < 3; vIdx++) {
      const seed = 3100 + sIdx * 97 + vIdx * 31;
      const raw = buildFractalTreeRawData(species, vIdx, seed);
      const mesh = createMergedVariantMesh(device, raw);
      const entry: FractalTreeVariant = {
        species,
        variantIndex: vIdx,
        seed,
        trunkBaseRadius: raw.trunkBaseRadius,
        maxHeight: raw.maxHeight,
        mesh,
      };
      variants.push(entry);
      variantsBySpecies[species].push(entry);
    }
  }

  const toonPs = /* glsl */ `
float getLightDiffuse(vec3 worldNormal, vec3 viewDir, vec3 lightDirNorm) {
  float ndl = dot(normalize(worldNormal), -lightDirNorm);
  float midBand = smoothstep(-0.14, 0.06, ndl);
  float highBand = smoothstep(0.38, 0.54, ndl);
  return mix(0.22, mix(0.66, 1.0, highBand), midBand);
}
`;

  const treeMat = new StandardMaterial();
  treeMat.diffuse = new Color(1, 1, 1);
  treeMat.useMetalness = false;
  treeMat.specular = new Color(0.02, 0.02, 0.02);
  treeMat.gloss = 0.08;
  treeMat.useFog = true;
  treeMat.flatShading = false;
  treeMat.diffuseVertexColor = true;
  treeMat.vertexColorGamma = true;
  treeMat.cull = CULLFACE_NONE;
  treeMat.blendType = BLEND_NONE;
  treeMat.alphaTest = 0.4;
  if (textures?.leafCardAtlas) {
    treeMat.diffuseMap = textures.leafCardAtlas;
    treeMat.opacityMap = textures.leafCardAtlas;
    treeMat.opacityMapChannel = 'a';
  }
  treeMat.getShaderChunks(SHADERLANGUAGE_GLSL).set('lightDiffuseLambertPS', toonPs);
  applyWindShader(treeMat);

  const billboardMat = new StandardMaterial();
  billboardMat.diffuse = new Color(1, 1, 1);
  billboardMat.useMetalness = false;
  billboardMat.specular = new Color(0, 0, 0);
  billboardMat.gloss = 0.04;
  billboardMat.useFog = true;
  billboardMat.cull = CULLFACE_NONE;
  billboardMat.blendType = BLEND_NONE;
  billboardMat.alphaTest = 0.36;
  if (textures?.treeBillboardAtlas) {
    billboardMat.diffuseMap = textures.treeBillboardAtlas;
    billboardMat.opacityMap = textures.treeBillboardAtlas;
    billboardMat.opacityMapChannel = 'a';
  }
  billboardMat.getShaderChunks(SHADERLANGUAGE_GLSL).set('lightDiffuseLambertPS', toonPs);
  billboardMat.shaderChunksVersion = '2.25';
  billboardMat.update();

  const midMeshes: Record<TreeSpecies, Mesh> = {
    pine: buildMidLodMesh(device, 'pine'),
    oak: buildMidLodMesh(device, 'oak'),
    birch: buildMidLodMesh(device, 'birch'),
  };
  const billboardMeshes: Record<TreeSpecies, Mesh> = {
    pine: buildFarBillboardMesh(device, 'pine'),
    oak: buildFarBillboardMesh(device, 'oak'),
    birch: buildFarBillboardMesh(device, 'birch'),
  };

  return {
    variants,
    variantsBySpecies,
    midMeshes,
    billboardMeshes,
    treeMat,
    billboardMat,
    updateWind(timeSec: number, rainIntensity: number, wind?: WindState) {
      const windStr = wind ? wind.strength * 0.62 : 0.2 + rainIntensity * 0.44;
      const leafFlutter = wind
        ? 0.035 + wind.strength * 0.085 + wind.gust * 0.045
        : 0.042 + rainIntensity * 0.075;
      treeMat.setParameter('uWindTime', timeSec);
      treeMat.setParameter('uWindStrength', windStr);
      treeMat.setParameter('uLeafFlutter', leafFlutter);
      if (wind) {
        treeMat.setParameter('uWindDir', [wind.dirX, wind.dirZ]);
      }
    },
    destroy() {
      for (const v of variants) {
        v.mesh.destroy();
      }
      midMeshes.pine.destroy();
      midMeshes.oak.destroy();
      midMeshes.birch.destroy();
      billboardMeshes.pine.destroy();
      billboardMeshes.oak.destroy();
      billboardMeshes.birch.destroy();
      treeMat.destroy();
      billboardMat.destroy();
    },
  };
}
