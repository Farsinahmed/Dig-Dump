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
  crackGrey: '#3E4144',
  mossGreen: '#63764D',
} as const;

export interface RockBuildOptions {
  kind: RockShapeKind;
  seed?: number;
  scaleX?: number;
  scaleY?: number;
  scaleZ?: number;
  /** Moss tint [0..1] applied ONLY on forest rocks near damp/shaded forest terrain. */
  mossAmount?: number;
}

export interface FracturedRockResult {
  geometry: Geometry;
  faceCount: number;
  distinctNormalCount: number;
  radius: number;
  height: number;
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

function buildSubdividedCubeData(
  subdiv: number,
  sx: number,
  sy: number,
  sz: number,
  cuts: readonly CutPlane[],
  noiseAmp: number,
  seed: number,
): { verts: Float32Array; indices: number[] } {
  const step = subdiv + 1;
  const rawPts: number[] = [];
  const indices: number[] = [];

  // 6 cube faces projected smoothly onto an angular-ellipsoid shell
  const axes: Array<[number, number, number, number, number, number, number, number, number]> = [
    // [normalX, normalY, normalZ, uAxisX, uAxisY, uAxisZ, vAxisX, vAxisY, vAxisZ]
    [0, 1, 0, 1, 0, 0, 0, 0, -1], // +Y
    [0, -1, 0, 1, 0, 0, 0, 0, 1], // -Y
    [1, 0, 0, 0, 0, -1, 0, 1, 0], // +X
    [-1, 0, 0, 0, 0, 1, 0, 1, 0], // -X
    [0, 0, 1, 1, 0, 0, 0, 1, 0], // +Z
    [0, 0, -1, -1, 0, 0, 0, 1, 0], // -Z
  ];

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

        // Soft spherify (0.58 blends blocky box corners with faceted rock shell — never pyramidal!)
        const len = Math.hypot(x, y, z) || 1;
        x = x * 0.42 + (x / len) * 0.58;
        y = y * 0.42 + (y / len) * 0.58;
        z = z * 0.42 + (z / len) * 0.58;

        // Seeded multi-frequency angular rock perturbation (deterministic per spatial coordinate!)
        const n1 =
          Math.sin(x * 3.7 + seed * 1.1) * Math.cos(y * 4.3 - seed * 0.7) * Math.sin(z * 3.9 + 0.5);
        const n2 = Math.cos(x * 7.1 - z * 6.3 + seed * 2.3) * 0.45;
        const disp = 1 + (n1 + n2) * noiseAmp;

        x *= sx * disp;
        y *= sy * disp;
        z *= sz * disp;

        // Apply planar fracture slices (`n · p > d` clipped flat!)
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

        // Flat-chipped underside so sunken base seats solidly on hills without floating spikes
        const bottomClip = -sy * 0.68;
        if (y < bottomClip) y = bottomClip;

        rawPts.push(x, y, z);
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

  // Shift vertically so rock base sits near y = 0 (with a slight belly below 0 to sink into terrain)
  let minY = Infinity;
  for (let i = 1; i < rawPts.length; i += 3) {
    if (rawPts[i] < minY) minY = rawPts[i];
  }
  const shiftY = -minY - sy * 0.14;
  for (let i = 1; i < rawPts.length; i += 3) {
    rawPts[i] += shiftY;
  }

  return { verts: new Float32Array(rawPts), indices };
}

function appendPolyhedronAsFlatFaces(
  verts: Float32Array,
  indices: number[],
  offsetX: number,
  offsetY: number,
  offsetZ: number,
  yawRad: number,
  tiltRad: number,
  seed: number,
  mossAmount: number,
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
  const cMoss = new Color().fromString(ROCK_PALETTE.mossGreen);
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
    const p0 = transformPt(indices[t]);
    const p1 = transformPt(indices[t + 1]);
    const p2 = transformPt(indices[t + 2]);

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
    const centY = (p0[1] + p1[1] + p2[1]) / 3;

    // Color stone grey: lighter weathered upper ledges, mid grey fracture faces, darker undersides & crack seams
    if (ny < -0.25 || (centY < 0.2 && ny < 0.25)) {
      cTmp.lerp(cCrack, cDark, triHash * 0.7);
    } else if (ny > 0.55) {
      cTmp.lerp(cMid, cLight, 0.35 + triHash * 0.65);
      if (mossAmount > 0 && triHash > 0.42 && ny > 0.68 && centY > 0.3) {
        cTmp.lerp(cTmp, cMoss, mossAmount * (0.45 + triHash * 0.45));
      }
    } else if (triHash < 0.16) {
      // Darker crack / shadow crevice planes
      cTmp.lerp(cDark, cCrack, 0.55);
    } else {
      cTmp.lerp(cDark, cLight, 0.25 + triHash * 0.58);
    }

    const r = Math.round(clamp(cTmp.r, 0, 1) * 255);
    const g = Math.round(clamp(cTmp.g, 0, 1) * 255);
    const b = Math.round(clamp(cTmp.b, 0, 1) * 255);

    const baseV = outPos.length / 3;
    const triPts = [p0, p1, p2];
    for (let k = 0; k < 3; k++) {
      const p = triPts[k];
      outPos.push(p[0], p[1], p[2]);
      outNorm.push(nx, ny, nz);
      // Triplanar projection UV so fractures & strata wrap naturally without stretching
      if (Math.abs(ny) > 0.65) {
        outUv.push(p[0] * 0.38, p[2] * 0.38);
      } else if (Math.abs(nx) > Math.abs(nz)) {
        outUv.push(p[2] * 0.38, p[1] * 0.38);
      } else {
        outUv.push(p[0] * 0.38, p[1] * 0.38);
      }
      outCol.push(r, g, b, 255);
    }
    outIdx.push(baseV, baseV + 1, baseV + 2);
  }
}

/**
 * Generates irregular, flat-fractured grey stone geometry (12+ uneven faces, flat fracture planes,
 * chipped edges, zero pyramids/cones/smooth domes). Works identically in browser and Vitest.
 */
export function buildFracturedRockGeometry(opts: RockBuildOptions): FracturedRockResult {
  const seed = opts.seed ?? 101;
  const rng = makeRng(seed);
  const sx = opts.scaleX ?? 1;
  const sy = opts.scaleY ?? 1;
  const sz = opts.scaleZ ?? 1;
  const moss = clamp(opts.mossAmount ?? 0, 0, 1);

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
    for (let s = 0; s < 3; s++) {
      const tierS = 1 - s * 0.16;
      const cuts = [
        { nx: 0.12, ny: 0.98, nz: -0.1, d: 0.32 * sy },
        randomCut(0.75 * sx * tierS, 1.05 * sx * tierS, 0.1),
        randomCut(0.75 * sx * tierS, 1.05 * sx * tierS, -0.1),
      ];
      const slab = buildSubdividedCubeData(
        1,
        1.45 * sx * tierS,
        0.34 * sy,
        1.1 * sz * tierS,
        cuts,
        0.16,
        seed + s * 31,
      );
      appendPolyhedronAsFlatFaces(
        slab.verts,
        slab.indices,
        (rng() - 0.5) * 0.35 * sx,
        s * 0.5 * sy,
        (rng() - 0.5) * 0.3 * sz,
        rng() * 0.9,
        (rng() - 0.5) * 0.16,
        seed + s * 31,
        moss,
        outPos,
        outNorm,
        outUv,
        outCol,
        outIdx,
        distinctNormals,
      );
    }
  } else if (opts.kind === 'rubbleCluster') {
    const count = 5;
    for (let r = 0; r < count; r++) {
      const ang = (r / count) * Math.PI * 2 + rng() * 0.6;
      const radDist = r === 0 ? 0.1 : (0.55 + rng() * 0.65) * Math.max(sx, sz);
      const rScale = (0.36 + rng() * 0.28);
      const cuts = [randomCut(0.28, 0.48, 0.35), randomCut(0.28, 0.48, -0.1)];
      const piece = buildSubdividedCubeData(
        1,
        rScale * sx * (0.9 + rng() * 0.4),
        rScale * sy * (0.65 + rng() * 0.45),
        rScale * sz * (0.85 + rng() * 0.4),
        cuts,
        0.24,
        seed + r * 17,
      );
      appendPolyhedronAsFlatFaces(
        piece.verts,
        piece.indices,
        Math.cos(ang) * radDist,
        0,
        Math.sin(ang) * radDist,
        rng() * Math.PI,
        (rng() - 0.5) * 0.3,
        seed + r * 17,
        moss,
        outPos,
        outNorm,
        outUv,
        outCol,
        outIdx,
        distinctNormals,
      );
    }
  } else {
    let subdiv = 2;
    let bx = 1.25 * sx;
    let by = 1.0 * sy;
    let bz = 1.15 * sz;
    let noiseAmp = 0.2;
    const cuts: CutPlane[] = [];

    if (opts.kind === 'blockyBoulder') {
      bx = 1.35 * sx;
      by = 1.12 * sy;
      bz = 1.25 * sz;
      noiseAmp = 0.18;
      // Clip broad angular quarry shelf faces so top stays flat/tabled, never conical
      cuts.push({ nx: 0.16, ny: 0.96, nz: -0.18, d: 0.95 * by });
      cuts.push(randomCut(0.85 * bx, 1.15 * bx, 0.15));
      cuts.push(randomCut(0.85 * bz, 1.15 * bz, -0.1));
      cuts.push(randomCut(0.82 * bx, 1.18 * bx, 0.2));
    } else if (opts.kind === 'flatSlab') {
      subdiv = 2;
      bx = 1.75 * sx;
      by = 0.36 * sy;
      bz = 1.35 * sz;
      noiseAmp = 0.14;
      cuts.push({ nx: 0.08, ny: 0.99, nz: 0.06, d: 0.3 * by });
      cuts.push(randomCut(1.15 * bx, 1.5 * bx, 0.05));
    } else if (opts.kind === 'tallColumn') {
      subdiv = 2;
      bx = 0.9 * sx;
      by = 1.85 * sy;
      bz = 0.88 * sz;
      noiseAmp = 0.16;
      // Flat broken basalt plateau top — NOT pointed like a cone!
      cuts.push({ nx: -0.22, ny: 0.95, nz: 0.18, d: 0.72 * by });
      cuts.push(randomCut(0.68 * bx, 0.88 * bx, 0.05));
      cuts.push(randomCut(0.68 * bx, 0.88 * bx, -0.05));
      cuts.push(randomCut(0.68 * bz, 0.88 * bz, 0.02));
    } else if (opts.kind === 'wideOutcrop') {
      subdiv = 2;
      bx = 2.05 * sx;
      by = 0.68 * sy;
      bz = 1.25 * sz;
      noiseAmp = 0.22;
      cuts.push({ nx: 0.14, ny: 0.94, nz: -0.26, d: 0.52 * by });
      cuts.push(randomCut(1.2 * bx, 1.65 * bx, 0.2));
      cuts.push(randomCut(0.85 * bz, 1.15 * bz, -0.1));
    } else if (opts.kind === 'weatheredBoulder') {
      subdiv = 3;
      bx = 1.28 * sx;
      by = 0.96 * sy;
      bz = 1.2 * sz;
      noiseAmp = 0.14;
      cuts.push({ nx: -0.12, ny: 0.98, nz: 0.12, d: 0.82 * by });
      cuts.push(randomCut(0.95 * bx, 1.2 * bx, 0.15));
    } else if (opts.kind === 'sharpChunk') {
      subdiv = 2;
      bx = 1.15 * sx;
      by = 0.92 * sy;
      bz = 0.95 * sz;
      noiseAmp = 0.22;
      // 5 crisp planar cleavage slices
      cuts.push({ nx: 0.42, ny: 0.88, nz: -0.2, d: 0.62 * by });
      cuts.push({ nx: -0.65, ny: 0.62, nz: 0.42, d: 0.7 * bx });
      cuts.push(randomCut(0.62 * bx, 0.95 * bx, 0.15));
      cuts.push(randomCut(0.62 * bz, 0.95 * bz, -0.15));
      cuts.push(randomCut(0.68 * bx, 0.98 * bx, 0.0));
    }

    const poly = buildSubdividedCubeData(subdiv, bx, by, bz, cuts, noiseAmp, seed);
    appendPolyhedronAsFlatFaces(
      poly.verts,
      poly.indices,
      0,
      0,
      0,
      rng() * 0.4,
      (rng() - 0.5) * 0.08,
      seed,
      moss,
      outPos,
      outNorm,
      outUv,
      outCol,
      outIdx,
      distinctNormals,
    );
  }

  let maxRadSq = 0;
  let maxY = 0;
  for (let i = 0; i < outPos.length; i += 3) {
    const d2 = outPos[i] * outPos[i] + outPos[i + 2] * outPos[i + 2];
    if (d2 > maxRadSq) maxRadSq = d2;
    if (outPos[i + 1] > maxY) maxY = outPos[i + 1];
  }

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
  };
}
