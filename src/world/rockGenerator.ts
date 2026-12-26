import { Color, Geometry } from 'playcanvas';

export type RockShapeKind =
  | 'blockyBoulder'
  | 'flatSlab'
  | 'stackedSlabs'
  | 'tallColumn'
  | 'wideOutcrop'
  | 'weatheredBoulder'
  | 'sharpChunk'
  | 'rubbleCluster';

export const ALL_ROCK_SHAPES: readonly RockShapeKind[] = [
  'blockyBoulder',
  'flatSlab',
  'stackedSlabs',
  'tallColumn',
  'wideOutcrop',
  'weatheredBoulder',
  'sharpChunk',
  'rubbleCluster',
] as const;

export const ROCK_PALETTE = {
  lightGrey: '#A7A8A6',
  midGrey: '#7D7F80',
  darkGrey: '#55585B',
  crackGrey: '#36383B',
  wetDarkGrey: '#2C2F33',
  mossGreen: '#63764D',
  mineralGold: '#FFA81E',
  mineralCrackGlow: '#FF4E1A',
} as const;

export interface RockBuildOptions {
  kind: RockShapeKind;
  seed?: number;
  scaleX?: number;
  scaleY?: number;
  scaleZ?: number;
  /** Moss tint [0..1] applied ONLY on forest rocks near damp/shaded forest terrain. */
  mossAmount?: number;
  /** Fraction [0..1] controlling deep multi-directional fracture carving (~75% heavy, ~25% smoother contrast). */
  crackAmount?: number;
  /** Darker wet-stone tint [0..1] for splash zones near waterfall & riverbanks. */
  wetAmount?: number;
  /** Bright mineral vein highlight [0..1] identifying breakable quarry boulders. */
  breakableVein?: number;
  /** Damage fraction [0..1] darkens/widens visible fracture lines as breaker hammers rock. */
  damageAmount?: number;
  /** Mesh detail level ('high' or 'low' for distant/mobile LOD). */
  detailLevel?: 'high' | 'low';
}

export interface RockColliderProfile {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  maxY: number;
  gridRes: number;
  /** Displaced top height at each `(iz * gridRes + ix)` cell in object local space (-Infinity outside silhouette). */
  heightGrid: Float32Array;
}

export interface FracturedRockResult {
  geometry: Geometry;
  faceCount: number;
  distinctNormalCount: number;
  radius: number;
  height: number;
  profile: RockColliderProfile;
}

function makeRng(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

interface CutPlane {
  nx: number;
  ny: number;
  nz: number;
  d: number;
}

/**
 * Deterministic 3-scale 3D rock height & irregular multi-directional fissure displacement field:
 * - Scale 1: macro angular bulges and eroded concave hollows
 * - Scale 2: medium broken granite chunks & protruding ledges
 * - Scale 3: deep multi-directional V-shaped fracture cracks + ambient occlusion factor
 */
function sample3DRockField(
  x: number,
  y: number,
  z: number,
  seed: number,
  crackWeight: number,
): { disp: number; crackDepth: number; ao: number } {
  const s1 = seed * 0.173;
  const s2 = seed * 0.317;
  const s3 = seed * 0.521;

  // Domain warp coordinates slightly so fissures twist organically instead of forming straight lines
  const warpX = x + Math.sin(y * 2.1 + z * 1.9 + s1) * 0.24;
  const warpY = y + Math.cos(z * 2.3 - x * 1.8 + s2) * 0.22;
  const warpZ = z + Math.sin(x * 2.0 + y * 2.2 - s3) * 0.24;

  // Scale 1: Macro bulges & deep hollows
  const macro =
    Math.sin(warpX * 1.85 + s1) * Math.cos(warpY * 1.65 - s2) * 0.55 +
    Math.cos(warpZ * 1.95 + warpX * 1.1 + s3) * 0.45;

  // Scale 2: Medium angular rock chunks (sharp ridged waves)
  const ridgeA = 1 - Math.abs(Math.sin(warpX * 3.9 + warpZ * 2.4 + s2));
  const ridgeB = 1 - Math.abs(Math.cos(warpY * 4.2 - warpX * 2.7 + s1));
  const chunk = (ridgeA * ridgeB - 0.32) * 0.9;

  // Scale 3: Deep irregular cracks running across oblique/steep directions (never uniform grid slices)
  const f1 = warpX * 3.4 + warpY * 2.1 - warpZ * 2.9 + s1 * 2.1;
  const f2 = warpX * 2.3 - warpY * 3.8 + warpZ * 3.1 - s2 * 1.7;
  const f3 = -warpX * 2.8 + warpY * 1.9 + warpZ * 3.6 + s3 * 1.4;
  const c1 = clamp(1 - Math.abs(Math.sin(f1)) * 5.2, 0, 1);
  const c2 = clamp(1 - Math.abs(Math.sin(f2)) * 5.6, 0, 1);
  const c3 = clamp(1 - Math.abs(Math.sin(f3)) * 6.0, 0, 1);
  const crackDepth = clamp(Math.max(c1, Math.max(c2, c3)) * crackWeight, 0, 1);

  const disp = macro * 0.2 + chunk * 0.16 - crackDepth * 0.22;
  const hollowOcc = macro < -0.15 ? clamp((-macro - 0.15) * 0.55, 0, 0.3) : 0;
  const ao = clamp(1.0 - crackDepth * 0.58 - hollowOcc, 0.32, 1.0);

  return { disp, crackDepth, ao };
}

function buildDisplacedRockData(
  subdiv: number,
  sx: number,
  sy: number,
  sz: number,
  cuts: readonly CutPlane[],
  noiseAmp: number,
  crackWeight: number,
  overhangBias: number,
  seed: number,
): { verts: Float32Array; crackDepths: Float32Array; aoFactors: Float32Array; indices: number[] } {
  const step = subdiv + 1;
  const rawPts: number[] = [];
  const crackDepths: number[] = [];
  const aoFactors: number[] = [];
  const indices: number[] = [];

  const axes: Array<[number, number, number, number, number, number, number, number, number]> = [
    [0, 1, 0, 1, 0, 0, 0, 0, -1],
    [0, -1, 0, 1, 0, 0, 0, 0, 1],
    [1, 0, 0, 0, 0, -1, 0, 1, 0],
    [-1, 0, 0, 0, 0, 1, 0, 1, 0],
    [0, 0, 1, 1, 0, 0, 0, 1, 0],
    [0, 0, -1, -1, 0, 0, 0, 1, 0],
  ];

  const oAng = ((seed * 47) % 360) * (Math.PI / 180);
  const oDirX = Math.cos(oAng);
  const oDirZ = Math.sin(oAng);

  for (let f = 0; f < 6; f++) {
    const [fnx, fny, fnz, ux, uy, uz, vx, vy, vz] = axes[f];
    const baseVertexOffset = rawPts.length / 3;

    for (let j = 0; j < step; j++) {
      const v = (j / subdiv) * 2 - 1;
      for (let i = 0; i < step; i++) {
        const u = (i / subdiv) * 2 - 1;
        let x = fnx + u * ux + v * vx;
        let y = fny + u * uy + v * vy;
        let z = fnz + u * uz + v * vz;

        // Spherified shell (consistent along shared cube edges so zero cracks/gaps split faces apart)
        const len = Math.hypot(x, y, z) || 1;
        const nx = x / len;
        const ny = y / len;
        const nz = z / len;

        // Blend rounded shell with blocky angular facets
        x = x * 0.34 + nx * 0.66;
        y = y * 0.34 + ny * 0.66;
        z = z * 0.34 + nz * 0.66;

        // 3-scale normal displacement (same continuous 3D lookup -> identical on shared edges!)
        const field = sample3DRockField(nx, ny, nz, seed, crackWeight);
        const radialPush = field.disp * noiseAmp;

        x = (x + nx * radialPush) * sx;
        y = (y + ny * radialPush) * sy;
        z = (z + nz * radialPush) * sz;

        // Optional asymmetric upper cliff overhang bulge
        if (overhangBias > 0.01 && ny > 0.12) {
          const outProj = Math.max(0, nx * oDirX + nz * oDirZ);
          const shelf = (ny - 0.12) * overhangBias * (0.4 + 0.6 * outProj);
          x += oDirX * shelf * sx;
          z += oDirZ * shelf * sz;
        }

        // Crisp planar cleavage fracture cuts (`n · p > d`)
        for (let c = 0; c < cuts.length; c++) {
          const cut = cuts[c];
          const proj = x * cut.nx + y * cut.ny + z * cut.nz;
          if (proj > cut.d) {
            const excess = proj - cut.d;
            x -= cut.nx * excess;
            y -= cut.ny * excess;
            z -= cut.nz * excess;
          }
        }

        // Flat-seated base underside so sunk rocks seat naturally on uneven ground
        const bottomClip = -sy * 0.64;
        if (y < bottomClip) y = bottomClip;

        rawPts.push(x, y, z);
        crackDepths.push(field.crackDepth);
        aoFactors.push(field.ao);
      }
    }

    for (let j = 0; j < subdiv; j++) {
      for (let i = 0; i < subdiv; i++) {
        const a = baseVertexOffset + j * step + i;
        const b = a + 1;
        const c = a + step;
        const d = c + 1;
        indices.push(a, b, d, a, d, c);
      }
    }
  }

  let minY = Infinity;
  for (let i = 1; i < rawPts.length; i += 3) {
    if (rawPts[i] < minY) minY = rawPts[i];
  }
  const shiftY = -minY - sy * 0.16;
  for (let i = 1; i < rawPts.length; i += 3) {
    rawPts[i] += shiftY;
  }

  return {
    verts: new Float32Array(rawPts),
    crackDepths: new Float32Array(crackDepths),
    aoFactors: new Float32Array(aoFactors),
    indices,
  };
}

function appendPolyhedronAsFlatFaces(
  verts: Float32Array,
  crackDepths: Float32Array,
  aoFactors: Float32Array,
  indices: number[],
  offsetX: number,
  offsetY: number,
  offsetZ: number,
  yawRad: number,
  tiltRad: number,
  seed: number,
  mossAmount: number,
  wetAmount: number,
  breakableVein: number,
  damageAmount: number,
  outPos: number[],
  outNorm: number[],
  outUv: number[],
  outCol: number[],
  outIdx: number[],
  distinctNormals: Set<string>,
): void {
  const cMid = new Color().fromString(ROCK_PALETTE.midGrey);
  const cLight = new Color().fromString(ROCK_PALETTE.lightGrey);
  const cDark = new Color().fromString(ROCK_PALETTE.darkGrey);
  const cCrack = new Color().fromString(ROCK_PALETTE.crackGrey);
  const cWet = new Color().fromString(ROCK_PALETTE.wetDarkGrey);
  const cMoss = new Color().fromString(ROCK_PALETTE.mossGreen);
  const cGold = new Color().fromString(ROCK_PALETTE.mineralGold);
  const cDmg = new Color().fromString(ROCK_PALETTE.mineralCrackGlow);
  const cTmp = new Color();

  const cosY = Math.cos(yawRad);
  const sinY = Math.sin(yawRad);
  const cosT = Math.cos(tiltRad);
  const sinT = Math.sin(tiltRad);

  const transformPt = (ix: number): [number, number, number] => {
    const px = verts[ix * 3];
    const py0 = verts[ix * 3 + 1];
    const pz0 = verts[ix * 3 + 2];
    const py = py0 * cosT - pz0 * sinT;
    const pz = py0 * sinT + pz0 * cosT;
    const rx = px * cosY + pz * sinY;
    const rz = -px * sinY + pz * cosY;
    return [rx + offsetX, py + offsetY, rz + offsetZ];
  };

  for (let t = 0; t < indices.length; t += 3) {
    const i0 = indices[t];
    const i1 = indices[t + 1];
    const i2 = indices[t + 2];
    const p0 = transformPt(i0);
    const p1 = transformPt(i1);
    const p2 = transformPt(i2);

    const e1x = p1[0] - p0[0];
    const e1y = p1[1] - p0[1];
    const e1z = p1[2] - p0[2];
    const e2x = p2[0] - p0[0];
    const e2y = p2[1] - p0[1];
    const e2z = p2[2] - p0[2];

    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen < 1e-5) continue;
    nx /= nLen;
    ny /= nLen;
    nz /= nLen;

    const qKey = `${Math.round(nx * 5)},${Math.round(ny * 5)},${Math.round(nz * 5)}`;
    distinctNormals.add(qKey);

    const triHash = Math.abs(Math.sin((t + 1) * 12.9898 + seed * 78.233) * 43758.5453) % 1;
    const centX = (p0[0] + p1[0] + p2[0]) / 3;
    const centY = (p0[1] + p1[1] + p2[1]) / 3;
    const centZ = (p0[2] + p1[2] + p2[2]) / 3;
    const avgCrack = (crackDepths[i0] + crackDepths[i1] + crackDepths[i2]) / 3;
    const avgAo = (aoFactors[i0] + aoFactors[i1] + aoFactors[i2]) / 3;

    if (ny < -0.22 || (centY < 0.2 && ny < 0.22)) {
      cTmp.lerp(cCrack, cDark, triHash * 0.65);
    } else if (ny > 0.56) {
      cTmp.lerp(cMid, cLight, 0.28 + triHash * 0.68);
      if (mossAmount > 0 && triHash > 0.44 && ny > 0.66 && centY > 0.28) {
        cTmp.lerp(cTmp, cMoss, mossAmount * (0.4 + triHash * 0.42));
      }
    } else {
      cTmp.lerp(cDark, cLight, 0.22 + triHash * 0.54);
    }

    // Darken deep displaced fissures and apply crevice ambient occlusion
    if (avgCrack > 0.14) {
      cTmp.lerp(cTmp, cCrack, clamp(avgCrack * 0.85, 0, 0.88));
    }
    if (breakableVein > 0.02) {
      // Darker ore matrix + crisp diagonal golden-amber quartz veins make breakable boulders obvious
      cTmp.lerp(cTmp, cDark, 0.42 * breakableVein);
      const veinWave = Math.abs(Math.sin(centX * 2.25 + centY * 1.95 - centZ * 1.8 + seed * 0.13));
      const veinHit = veinWave < 0.34 || avgCrack > 0.12;
      if (veinHit) {
        const veinBlend = clamp(breakableVein * (veinWave < 0.24 ? 0.94 : 0.72), 0, 0.96);
        cTmp.lerp(cTmp, cGold, veinBlend);
      }
      if (damageAmount > 0.05) {
        const dmgBand = veinHit || avgCrack > 0.08 ? 0.95 : 0.38;
        cTmp.lerp(cTmp, cDmg, clamp(damageAmount * dmgBand, 0, 0.94));
      }
    }
    const aoMul = clamp(avgAo - damageAmount * 0.16, 0.38, 1.0);
    cTmp.r *= aoMul;
    cTmp.g *= aoMul;
    cTmp.b *= aoMul;

    if (wetAmount > 0.02) {
      cTmp.lerp(cTmp, cWet, clamp(wetAmount * 0.7, 0, 0.78));
    }

    const r = Math.round(clamp(cTmp.r, 0, 1) * 255);
    const g = Math.round(clamp(cTmp.g, 0, 1) * 255);
    const b = Math.round(clamp(cTmp.b, 0, 1) * 255);

    // Triplanar projection UV so steep cliff faces & overhangs never stretch vertically
    const ax = Math.abs(nx);
    const ay = Math.abs(ny);
    const az = Math.abs(nz);

    const baseV = outPos.length / 3;
    const triPts = [p0, p1, p2];
    for (let k = 0; k < 3; k++) {
      const p = triPts[k];
      outPos.push(p[0], p[1], p[2]);
      outNorm.push(nx, ny, nz);
      if (ay >= ax && ay >= az) {
        outUv.push(p[0] * 0.34, p[2] * 0.34);
      } else if (ax >= az) {
        outUv.push(p[2] * 0.34, p[1] * 0.34);
      } else {
        outUv.push(p[0] * 0.34, p[1] * 0.34);
      }
      outCol.push(r, g, b, 255);
    }
    outIdx.push(baseV, baseV + 1, baseV + 2);
  }
}

/**
 * Generates irregular, displacement-mapped cracked grey rock geometry (12+ faces,
 * 3-scale noise displacement along normals, irregular fissures + AO crevices, triplanar UVs,
 * zero parallel cake lines or pyramids/cones).
 */
export function buildFracturedRockGeometry(opts: RockBuildOptions): FracturedRockResult {
  const seed = opts.seed ?? 101;
  const rng = makeRng(seed);
  const sx = opts.scaleX ?? 1;
  const sy = opts.scaleY ?? 1;
  const sz = opts.scaleZ ?? 1;
  const moss = clamp(opts.mossAmount ?? 0, 0, 1);
  const wet = clamp(opts.wetAmount ?? 0, 0, 1);
  const vein = clamp(opts.breakableVein ?? 0, 0, 1);
  const damage = clamp(opts.damageAmount ?? 0, 0, 1);
  const detailLow = opts.detailLevel === 'low';

  // ~78% of rocks heavily cracked; ~22% kept smoother for natural stone contrast
  const defaultCrack = ((seed * 31) % 100) < 78 ? 0.88 + rng() * 0.22 : 0.22;
  const crackWeight = opts.crackAmount ?? defaultCrack;

  const outPos: number[] = [];
  const outNorm: number[] = [];
  const outUv: number[] = [];
  const outCol: number[] = [];
  const outIdx: number[] = [];
  const distinctNormals = new Set<string>();

  const randomCut = (minDist: number, maxDist: number, tiltUpBias = 0): CutPlane => {
    const a = rng() * Math.PI * 2;
    const ny = clamp((rng() - 0.5) * 1.4 + tiltUpBias, -0.92, 0.92);
    const h = Math.sqrt(Math.max(0.05, 1 - ny * ny));
    return {
      nx: Math.cos(a) * h,
      ny,
      nz: Math.sin(a) * h,
      d: minDist + rng() * (maxDist - minDist),
    };
  };

  if (opts.kind === 'stackedSlabs') {
    // Stepped irregular craggy buttress cluster (varying heights, angles & overhangs — no uniform cake layers)
    const count = detailLow ? 2 : 3;
    for (let s = 0; s < count; s++) {
      const tierS = 1 - s * (0.14 + rng() * 0.14);
      const cuts = [
        randomCut(0.45 * sy, 0.82 * sy, 0.65),
        randomCut(0.7 * sx * tierS, 1.05 * sx * tierS, 0.15),
        randomCut(0.65 * sz * tierS, 1.0 * sz * tierS, -0.15),
      ];
      const slab = buildDisplacedRockData(
        detailLow ? 2 : 3,
        1.42 * sx * tierS * (0.86 + rng() * 0.28),
        (0.55 + rng() * 0.35) * sy,
        1.15 * sz * tierS * (0.84 + rng() * 0.32),
        cuts,
        1.05,
        crackWeight,
        0.22,
        seed + s * 43,
      );
      appendPolyhedronAsFlatFaces(
        slab.verts,
        slab.crackDepths,
        slab.aoFactors,
        slab.indices,
        (rng() - 0.5) * 0.72 * sx,
        s * (0.42 + rng() * 0.24) * sy,
        (rng() - 0.5) * 0.68 * sz,
        rng() * Math.PI * 1.4,
        (rng() - 0.5) * 0.28,
        seed + s * 43,
        moss,
        wet,
        vein,
        damage,
        outPos,
        outNorm,
        outUv,
        outCol,
        outIdx,
        distinctNormals,
      );
    }
  } else if (opts.kind === 'rubbleCluster') {
    const count = detailLow ? 3 : 5;
    for (let r = 0; r < count; r++) {
      const ang = (r / count) * Math.PI * 2 + rng() * 0.7;
      const radDist = r === 0 ? 0.1 : (0.5 + rng() * 0.68) * Math.max(sx, sz);
      const rScale = 0.34 + rng() * 0.34;
      const cuts = [randomCut(0.26, 0.48, 0.3), randomCut(0.26, 0.46, -0.15)];
      const piece = buildDisplacedRockData(
        detailLow ? 1 : 2,
        rScale * sx * (0.85 + rng() * 0.45),
        rScale * sy * (0.62 + rng() * 0.5),
        rScale * sz * (0.85 + rng() * 0.45),
        cuts,
        0.95,
        crackWeight,
        0.08,
        seed + r * 19,
      );
      appendPolyhedronAsFlatFaces(
        piece.verts,
        piece.crackDepths,
        piece.aoFactors,
        piece.indices,
        Math.cos(ang) * radDist,
        0,
        Math.sin(ang) * radDist,
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.34,
        seed + r * 19,
        moss,
        wet,
        vein,
        damage,
        outPos,
        outNorm,
        outUv,
        outCol,
        outIdx,
        distinctNormals,
      );
    }
  } else {
    let subdiv = detailLow ? 2 : 4;
    let bx = 1.28 * sx;
    let by = 1.05 * sy;
    let bz = 1.18 * sz;
    let noiseAmp = 1.05;
    let overhang = 0.18;
    const cuts: CutPlane[] = [];

    if (opts.kind === 'blockyBoulder') {
      bx = 1.38 * sx;
      by = 1.15 * sy;
      bz = 1.28 * sz;
      noiseAmp = 1.12;
      overhang = 0.24;
      cuts.push({ nx: (rng() - 0.5) * 0.4, ny: 0.92, nz: (rng() - 0.5) * 0.4, d: 0.92 * by });
      cuts.push(randomCut(0.78 * bx, 1.12 * bx, 0.18));
      cuts.push(randomCut(0.78 * bz, 1.12 * bz, -0.15));
      cuts.push(randomCut(0.76 * bx, 1.15 * bx, 0.2));
    } else if (opts.kind === 'flatSlab') {
      subdiv = detailLow ? 2 : 3;
      bx = 1.75 * sx;
      by = 0.42 * sy;
      bz = 1.35 * sz;
      noiseAmp = 0.92;
      overhang = 0.12;
      cuts.push({ nx: 0.14, ny: 0.96, nz: -0.12, d: 0.36 * by });
      cuts.push(randomCut(1.05 * bx, 1.48 * bx, 0.08));
    } else if (opts.kind === 'tallColumn') {
      bx = 0.96 * sx;
      by = 1.92 * sy;
      bz = 0.92 * sz;
      noiseAmp = 1.18;
      overhang = 0.28;
      cuts.push({ nx: -0.28, ny: 0.9, nz: 0.24, d: 0.78 * by });
      cuts.push(randomCut(0.66 * bx, 0.92 * bx, 0.1));
      cuts.push(randomCut(0.66 * bx, 0.92 * bx, -0.1));
      cuts.push(randomCut(0.66 * bz, 0.92 * bz, 0.05));
    } else if (opts.kind === 'wideOutcrop') {
      bx = 2.08 * sx;
      by = 0.85 * sy;
      bz = 1.32 * sz;
      noiseAmp = 1.15;
      overhang = 0.32;
      cuts.push({ nx: 0.2, ny: 0.9, nz: -0.32, d: 0.65 * by });
      cuts.push(randomCut(1.1 * bx, 1.55 * bx, 0.22));
      cuts.push(randomCut(0.8 * bz, 1.15 * bz, -0.15));
    } else if (opts.kind === 'weatheredBoulder') {
      bx = 1.3 * sx;
      by = 0.98 * sy;
      bz = 1.22 * sz;
      noiseAmp = 0.78;
      overhang = 0.1;
      cuts.push({ nx: -0.14, ny: 0.96, nz: 0.14, d: 0.84 * by });
      cuts.push(randomCut(0.92 * bx, 1.18 * bx, 0.15));
    } else if (opts.kind === 'sharpChunk') {
      bx = 1.18 * sx;
      by = 0.96 * sy;
      bz = 0.98 * sz;
      noiseAmp = 1.2;
      overhang = 0.25;
      cuts.push({ nx: 0.44, ny: 0.86, nz: -0.22, d: 0.64 * by });
      cuts.push({ nx: -0.62, ny: 0.6, nz: 0.45, d: 0.68 * bx });
      cuts.push(randomCut(0.58 * bx, 0.92 * bx, 0.15));
      cuts.push(randomCut(0.58 * bz, 0.92 * bz, -0.15));
      cuts.push(randomCut(0.66 * bx, 0.96 * bx, 0.0));
    }

    const poly = buildDisplacedRockData(
      subdiv,
      bx,
      by,
      bz,
      cuts,
      noiseAmp,
      crackWeight,
      overhang,
      seed,
    );
    appendPolyhedronAsFlatFaces(
      poly.verts,
      poly.crackDepths,
      poly.aoFactors,
      poly.indices,
      0,
      0,
      0,
      rng() * 0.5,
      (rng() - 0.5) * 0.14,
      seed,
      moss,
      wet,
      vein,
      damage,
      outPos,
      outNorm,
      outUv,
      outCol,
      outIdx,
      distinctNormals,
    );
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let maxRadSq = 0;
  let maxY = 0;
  for (let i = 0; i < outPos.length; i += 3) {
    const px = outPos[i];
    const py = outPos[i + 1];
    const pz = outPos[i + 2];
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (pz < minZ) minZ = pz;
    if (pz > maxZ) maxZ = pz;
    const d2 = px * px + pz * pz;
    if (d2 > maxRadSq) maxRadSq = d2;
    if (py > maxY) maxY = py;
  }

  const profile = extractRockColliderProfile(outPos, outIdx, minX, maxX, minZ, maxZ, maxY);

  const geometry = new Geometry();
  geometry.positions = outPos;
  geometry.normals = outNorm;
  geometry.uvs = outUv;
  geometry.colors = outCol;
  geometry.indices = outIdx;

  return {
    geometry,
    faceCount: Math.floor(outIdx.length / 3),
    distinctNormalCount: distinctNormals.size,
    radius: Math.sqrt(maxRadSq),
    height: maxY,
    profile,
  };
}

function pointInTriHeightXZ(
  px: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
): number {
  const v0x = cx - ax;
  const v0z = cz - az;
  const v1x = bx - ax;
  const v1z = bz - az;
  const v2x = px - ax;
  const v2z = pz - az;

  const dot00 = v0x * v0x + v0z * v0z;
  const dot01 = v0x * v1x + v0z * v1z;
  const dot02 = v0x * v2x + v0z * v2z;
  const dot11 = v1x * v1x + v1z * v1z;
  const dot12 = v1x * v2x + v1z * v2z;

  const denom = dot00 * dot11 - dot01 * dot01;
  if (Math.abs(denom) < 1e-8) return -Infinity;
  const inv = 1 / denom;
  const u = (dot11 * dot02 - dot01 * dot12) * inv;
  const v = (dot00 * dot12 - dot01 * dot02) * inv;
  const tol = -0.025;
  if (u < tol || v < tol || u + v > 1 - tol) return -Infinity;
  const uc = clamp(u, 0, 1);
  const vc = clamp(v, 0, 1);
  const wc = Math.max(0, 1 - uc - vc);
  const sum = uc + vc + wc || 1;
  return (ay * wc + by * vc + cy * uc) / sum;
}

function extractRockColliderProfile(
  pos: readonly number[],
  idx: readonly number[],
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  maxY: number,
  gridRes = 14,
): RockColliderProfile {
  const heightGrid = new Float32Array(gridRes * gridRes);
  heightGrid.fill(-Infinity);
  const spanX = Math.max(0.05, maxX - minX);
  const spanZ = Math.max(0.05, maxZ - minZ);

  for (let t = 0; t < idx.length; t += 3) {
    const i0 = idx[t] * 3;
    const i1 = idx[t + 1] * 3;
    const i2 = idx[t + 2] * 3;
    const ax = pos[i0];
    const ay = pos[i0 + 1];
    const az = pos[i0 + 2];
    const bx = pos[i1];
    const by = pos[i1 + 1];
    const bz = pos[i1 + 2];
    const cx = pos[i2];
    const cy = pos[i2 + 1];
    const cz = pos[i2 + 2];

    const minTx = Math.min(ax, bx, cx);
    const maxTx = Math.max(ax, bx, cx);
    const minTz = Math.min(az, bz, cz);
    const maxTz = Math.max(az, bz, cz);

    const gMinX = Math.max(0, Math.floor(((minTx - minX) / spanX) * (gridRes - 1)));
    const gMaxX = Math.min(gridRes - 1, Math.ceil(((maxTx - minX) / spanX) * (gridRes - 1)));
    const gMinZ = Math.max(0, Math.floor(((minTz - minZ) / spanZ) * (gridRes - 1)));
    const gMaxZ = Math.min(gridRes - 1, Math.ceil(((maxTz - minZ) / spanZ) * (gridRes - 1)));

    for (let iz = gMinZ; iz <= gMaxZ; iz++) {
      const pz = minZ + (iz / (gridRes - 1)) * spanZ;
      for (let ix = gMinX; ix <= gMaxX; ix++) {
        const px = minX + (ix / (gridRes - 1)) * spanX;
        const h = pointInTriHeightXZ(px, pz, ax, ay, az, bx, by, bz, cx, cy, cz);
        if (h > heightGrid[iz * gridRes + ix]) {
          heightGrid[iz * gridRes + ix] = h;
        }
      }
    }
  }

  return { minX, maxX, minZ, maxZ, maxY, gridRes, heightGrid };
}
