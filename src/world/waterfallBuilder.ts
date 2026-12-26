import {
  ADDRESS_CLAMP_TO_EDGE,
  CULLFACE_NONE,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Entity,
  Geometry,
  GraphicsDevice,
  Mesh,
  MeshInstance,
  PRIMITIVE_TRIANGLES,
  StandardMaterial,
  Vec2,
  Vec3,
} from 'playcanvas';
import type { ToonMaterialFactory } from '../core/toonMaterial';
import type { ProceduralTextureBank } from '../core/textureAtlas';
import { mergeGeometries, trsMatrix, type GeometryPart } from '../core/geometryBuilder';
import type { ParticlePool } from '../core/particlePool';
import { CollisionWorld } from './collisionWorld';
import { WATERFALL_LIP, WATERFALL_POS, type ForestTerrain } from './forestTerrain';
import { buildFracturedRockGeometry, type RockShapeKind } from './rockGenerator';

export interface WaterfallSystem {
  cliffEntity: Entity;
  waterEntity: Entity;
  setLowQuality: (low: boolean) => void;
  update: (
    timeSec: number,
    dt: number,
    playerX: number,
    playerZ: number,
    particles?: ParticlePool,
    rainIntensity?: number,
  ) => void;
  destroy: () => void;
}

interface StreamDef {
  lateralOffset: number;
  startAlong: number;
  dropDist: number;
  topWidth: number;
  botWidth: number;
  startY: number;
  endY: number;
  stepBumpT?: number;
  lateralDrift: number;
  uvShift: number;
  archDepth: number;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / Math.max(1e-5, e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

function hash3(x: number, y: number, z: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453123;
  return n - Math.floor(n);
}

function valueNoise3D(x: number, y: number, z: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);

  const c000 = hash3(ix, iy, iz);
  const c100 = hash3(ix + 1, iy, iz);
  const c010 = hash3(ix, iy + 1, iz);
  const c110 = hash3(ix + 1, iy + 1, iz);
  const c001 = hash3(ix, iy, iz + 1);
  const c101 = hash3(ix + 1, iy, iz + 1);
  const c011 = hash3(ix, iy + 1, iz + 1);
  const c111 = hash3(ix + 1, iy + 1, iz + 1);

  const nx00 = c000 + (c100 - c000) * ux;
  const nx10 = c010 + (c110 - c010) * ux;
  const nx01 = c001 + (c101 - c001) * ux;
  const nx11 = c011 + (c111 - c011) * ux;
  const nxy0 = nx00 + (nx10 - nx00) * uy;
  const nxy1 = nx01 + (nx11 - nx01) * uy;
  return (nxy0 + (nxy1 - nxy0) * uz) * 2 - 1;
}

function fbm3D(x: number, y: number, z: number): number {
  return (
    valueNoise3D(x, y, z) * 0.56 +
    valueNoise3D(x * 2.13 + 3.7, y * 2.13 - 1.9, z * 2.13 + 5.2) * 0.3 +
    valueNoise3D(x * 4.41 - 6.1, y * 4.41 + 2.4, z * 4.41 - 3.3) * 0.14
  );
}

/**
 * Triplanar face UV projection at consistent world-space scale with slight irrational
 * angular rotation so steep granite cliffs never stretch vertically or tile noticeably.
 */
function projectTriplanarUv(
  wx: number,
  wy: number,
  wz: number,
  nx: number,
  ny: number,
  nz: number,
): [number, number] {
  const ax = Math.abs(nx);
  const ay = Math.abs(ny);
  const az = Math.abs(nz);
  const scale = 0.068;
  let u: number;
  let v: number;
  if (ay >= ax && ay >= az) {
    u = wx * scale;
    v = wz * scale;
  } else if (ax >= az) {
    u = wz * scale;
    v = wy * scale;
  } else {
    u = wx * scale;
    v = wy * scale;
  }
  const cosA = 0.927;
  const sinA = 0.375;
  return [u * cosA - v * sinA, u * sinA + v * cosA];
}

/**
 * Builds one continuous horseshoe-curved cracked granite amphitheater cliff mass
 * anchored deep beneath the plunge pool & tapered seamlessly back into the forested highland.
 * Zero gaps, zero floating slabs, natural protruding steps, moss shelves, wet dark chute stone.
 */
function buildContinuousCliffMesh(
  device: GraphicsDevice,
  terrain: ForestTerrain,
  wfX: number,
  wfZ: number,
  dirX: number,
  dirZ: number,
  rightX: number,
  rightZ: number,
  poolY: number,
  topY: number,
  lowDetail: boolean,
): Mesh {
  const NU = lowDetail ? 24 : 44;
  const NV_WALL = lowDetail ? 9 : 16;
  const NV_BACK = lowDetail ? 3 : 5;
  const NV = NV_WALL + NV_BACK;

  const gridPos = new Float32Array((NU + 1) * (NV + 1) * 3);
  const gridCrack = new Float32Array((NU + 1) * (NV + 1));
  const gridWet = new Float32Array((NU + 1) * (NV + 1));
  const maxLat = 48.0;

  for (let iu = 0; iu <= NU; iu++) {
    const uNorm = (iu / NU) * 2 - 1; // [-1 .. +1]
    const lat = uNorm * maxLat;
    const absLat = Math.abs(lat);
    const wingBlend = smoothstep(26, 48, absLat);
    const notchMask = 1 - smoothstep(4.6, 8.6, absLat);

    // Horseshoe gorge wraps forward into flanking canyon walls and rises higher on outer crags
    const ridgeHeight =
      topY -
      notchMask * 1.15 +
      (1 - notchMask) * (1.8 + Math.sin(lat * 0.14 + 0.5) * 2.8 + smoothstep(8, 30, absLat) * 4.5) -
      wingBlend * 6.5;

    for (let iv = 0; iv <= NV; iv++) {
      let wx: number;
      let wy: number;
      let wz: number;
      let crack = 0;
      let wet = 0;

      if (iv <= NV_WALL) {
        // Curved face from pool bed (v=0) up to rocky crest/lip (v=1)
        const v = iv / NV_WALL;
        // Horseshoe curve forward on sides + gentle natural forward batter at base
        const baseAlong = -13.6 + uNorm * uNorm * 14.5 + (1 - v) * 3.8 * (1 - wingBlend * 0.65);

        // Stepped organic ledges in rock face where waterfall streams split and rebound
        const ledge1 = Math.exp(-(((v - 0.34) / 0.11) ** 2)) * 2.45 * (0.7 + 0.3 * Math.cos(lat * 0.25));
        const ledge2 = Math.exp(-(((v - 0.68) / 0.1) ** 2)) * 1.95 * (0.7 + 0.3 * Math.sin(lat * 0.32));

        // Base coordinate for deterministic 3D displacement & irregular cracks
        const sampleX = wfX + dirX * baseAlong + rightX * lat;
        const sampleZ = wfZ + dirZ * baseAlong + rightZ * lat;
        const sampleY = (poolY - 5.2) + (ridgeHeight - (poolY - 5.2)) * v;

        const dispMacro = fbm3D(sampleX * 0.055, sampleY * 0.055, sampleZ * 0.055) * 2.6;
        const dispMed = fbm3D(sampleX * 0.16 + 4.1, sampleY * 0.16, sampleZ * 0.16 - 2.3) * 1.05;

        // Multi-directional irregular V-cut cracks
        const c1 = Math.abs(fbm3D(sampleX * 0.13 + sampleY * 0.04, sampleY * 0.07, sampleZ * 0.13));
        const c2 = Math.abs(fbm3D(sampleX * 0.19 - 2.2, sampleY * 0.24 + sampleZ * 0.05, sampleZ * 0.19));
        crack = smoothstep(0.16, 0.02, Math.min(c1, c2 * 1.15));

        const disp = (dispMacro + dispMed + ledge1 + ledge2 - crack * 1.15) * (1 - wingBlend * 0.45);
        // Push outward toward pool (+dir) on face, tuck slightly back right at central chute crest
        const lipNotchDip = v > 0.88 && absLat < 6.4 ? (v - 0.88) / 0.12 : 0;
        const finalAlong = baseAlong + disp * 0.85 - lipNotchDip * 1.2 * notchMask;
        const latWobble = lat + fbm3D(sampleX * 0.09, sampleY * 0.09, sampleZ * 0.09) * 1.4;

        wx = wfX + dirX * finalAlong + rightX * latWobble;
        wz = wfZ + dirZ * finalAlong + rightZ * latWobble;

        const terrainBase = terrain.sampleRawGroundHeight(wx, wz);
        // Top of notch dips cleanly beneath upper river channel floor (surfaceY - 0.45)
        const targetTopY =
          notchMask > 0.05
            ? Math.min(ridgeHeight, WATERFALL_LIP.surfaceY - 0.45 * notchMask)
            : Math.max(ridgeHeight, terrainBase + 1.5);
        const bottomAnchorY = Math.min(poolY - 5.2, terrainBase - 2.5);
        wy = bottomAnchorY + (targetTopY - bottomAnchorY) * v;
        if (iv === 0) wy = bottomAnchorY - 1.5;

        // Wing edges sink smoothly below surrounding forest slope so zero end caps ever show
        if (wingBlend > 0.01) {
          wy = wy * (1 - wingBlend * 0.72) + (terrainBase - 1.2) * (wingBlend * 0.72);
        }

        const chuteProx = 1 - smoothstep(4.5, 13.5, absLat);
        const poolSplash = 1 - smoothstep(0.0, 0.42, v);
        wet = clamp(Math.max(chuteProx * (0.4 + 0.6 * v), poolSplash * (1 - wingBlend)), 0, 1);
      } else {
        // Back plateau apron folds continuously backward into the highland terrain (`along = -14 -> -38`)
        const bFrac = (iv - NV_WALL) / NV_BACK;
        const backAlong = -14.2 + uNorm * uNorm * 11.5 - bFrac * 24.0;
        const latBack = lat * (1 + bFrac * 0.14);
        wx = wfX + dirX * backAlong + rightX * latBack;
        wz = wfZ + dirZ * backAlong + rightZ * latBack;
        const terrainY = terrain.sampleRawGroundHeight(wx, wz);
        const prevIdx = (iu * (NV + 1) + NV_WALL) * 3;
        const prevY = gridPos[prevIdx + 1];
        const buryOffset = bFrac * (notchMask > 0.25 ? 1.8 : 1.1);
        wy = prevY * (1 - bFrac) + (terrainY - buryOffset) * bFrac;
        crack = 0.25 * (1 - bFrac);
        wet = notchMask * (1 - bFrac * 0.6);
      }

      const idx3 = (iu * (NV + 1) + iv) * 3;
      gridPos[idx3] = wx;
      gridPos[idx3 + 1] = wy;
      gridPos[idx3 + 2] = wz;
      gridCrack[iu * (NV + 1) + iv] = crack;
      gridWet[iu * (NV + 1) + iv] = wet;
    }
  }

  // Convert into crisp flat-faceted granite triangles with world-space triplanar UVs & stone/moss/wet vertex colors
  const outPos: number[] = [];
  const outNorm: number[] = [];
  const outUv: number[] = [];
  const outCol: number[] = [];
  const outIdx: number[] = [];

  const cLight = new Color().fromString('#A7A8A6');
  const cMid = new Color().fromString('#7D7F80');
  const cDark = new Color().fromString('#55585B');
  const cMoss = new Color().fromString('#407036');
  const cWet = new Color().fromString('#2C3338');
  const cCrack = new Color().fromString('#26292D');

  const e1 = new Vec3();
  const e2 = new Vec3();
  const fn = new Vec3();

  const emitTri = (ia: number, ib: number, ic: number) => {
    const ax = gridPos[ia * 3];
    const ay = gridPos[ia * 3 + 1];
    const az = gridPos[ia * 3 + 2];
    const bx = gridPos[ib * 3];
    const by = gridPos[ib * 3 + 1];
    const bz = gridPos[ib * 3 + 2];
    const cx = gridPos[ic * 3];
    const cy = gridPos[ic * 3 + 1];
    const cz = gridPos[ic * 3 + 2];

    e1.set(bx - ax, by - ay, bz - az);
    e2.set(cx - ax, cy - ay, cz - az);
    fn.cross(e1, e2);
    const len = fn.length();
    if (len < 1e-6) return;
    fn.mulScalar(1 / len);

    const triBase = outPos.length / 3;
    const avgCrack = (gridCrack[ia] + gridCrack[ib] + gridCrack[ic]) / 3;
    const avgWet = (gridWet[ia] + gridWet[ib] + gridWet[ic]) / 3;

    const verts: Array<[number, number, number, number]> = [
      [ax, ay, az, ia],
      [bx, by, bz, ib],
      [cx, cy, cz, ic],
    ];
    for (let k = 0; k < 3; k++) {
      const [vx, vy, vz, gi] = verts[k];
      outPos.push(vx, vy, vz);
      outNorm.push(fn.x, fn.y, fn.z);
      const [u, v] = projectTriplanarUv(vx, vy, vz, fn.x, fn.y, fn.z);
      outUv.push(u, v);

      const grain = fbm3D(vx * 0.25, vy * 0.25, vz * 0.25) * 0.5 + 0.5;
      let r = cDark.r * (1 - grain) + cLight.r * grain;
      let g = cDark.g * (1 - grain) + cLight.g * grain;
      let b = cDark.b * (1 - grain) + cLight.b * grain;
      r = r * 0.55 + cMid.r * 0.45;
      g = g * 0.55 + cMid.g * 0.45;
      b = b * 0.55 + cMid.b * 0.45;

      // Darken inside irregular cracks
      const crk = Math.max(avgCrack * 0.65, gridCrack[gi]);
      if (crk > 0.05) {
        const ck = clamp(crk * 0.72, 0, 0.75);
        r = r * (1 - ck) + cCrack.r * ck;
        g = g * (1 - ck) + cCrack.g * ck;
        b = b * (1 - ck) + cCrack.b * ck;
      }

      // Moss on flatter upward rock shelves outside heavy water blast
      const wetVal = clamp(Math.max(avgWet * 0.5, gridWet[gi]), 0, 1);
      const mossW = clamp((fn.y - 0.35) * 1.45, 0, 1) * (1 - wetVal * 0.75);
      if (mossW > 0.02) {
        r = r * (1 - mossW) + cMoss.r * mossW;
        g = g * (1 - mossW) + cMoss.g * mossW;
        b = b * (1 - mossW) + cMoss.b * mossW;
      }

      // Wet darkened stone gloss near cascade & splash apron
      if (wetVal > 0.04) {
        const wk = wetVal * 0.68;
        r = r * (1 - wk) + cWet.r * wk;
        g = g * (1 - wk) + cWet.g * wk;
        b = b * (1 - wk) + cWet.b * wk;
      }

      outCol.push(
        Math.round(clamp(r, 0, 1) * 255),
        Math.round(clamp(g, 0, 1) * 255),
        Math.round(clamp(b, 0, 1) * 255),
        255,
      );
    }
    outIdx.push(triBase, triBase + 1, triBase + 2);
  };

  for (let iu = 0; iu < NU; iu++) {
    for (let iv = 0; iv < NV; iv++) {
      const a = iu * (NV + 1) + iv;
      const b = (iu + 1) * (NV + 1) + iv;
      const c = iu * (NV + 1) + iv + 1;
      const d = (iu + 1) * (NV + 1) + iv + 1;
      emitTri(a, b, c);
      emitTri(b, d, c);
    }
  }

  const geo = new Geometry();
  geo.positions = outPos;
  geo.normals = outNorm;
  geo.uvs = outUv;
  geo.colors = outCol;
  geo.indices = outIdx;

  const partMesh = new Mesh(device);
  partMesh.setPositions(new Float32Array(outPos));
  partMesh.setNormals(new Float32Array(outNorm));
  partMesh.setUvs(0, new Float32Array(outUv));
  partMesh.setColors32(new Uint8Array(outCol));
  partMesh.setIndices(new Uint32Array(outIdx));
  partMesh.update(PRIMITIVE_TRIANGLES);
  return partMesh;
}

/**
 * Builds volumetric 3D curved falling water streams starting seamlessly inside the
 * upper river lip (`startAlong = -16.8`) curving over the sill and splitting over ledges,
 * with rolled convex side thickness so the falls keep solid depth from side angles.
 */
function buildVolumetricCascadeMesh(
  device: GraphicsDevice,
  streams: readonly StreamDef[],
  wfX: number,
  wfZ: number,
  dirX: number,
  dirZ: number,
  colTintHex: string,
  widthScale: number,
  outwardOffset: number,
): Mesh {
  const rightX = -dirZ;
  const rightZ = dirX;

  const pos: number[] = [];
  const norm: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];

  const cTint = new Color().fromString(colTintHex);
  const cR = Math.round(cTint.r * 255);
  const cG = Math.round(cTint.g * 255);
  const cB = Math.round(cTint.b * 255);

  const SEGS_V = 22;
  const COLS_U = 6; // 7 cross-section columns curving smoothly backward into side walls for real 3D volume

  for (const s of streams) {
    const baseV = pos.length / 3;
    const dropH = s.startY - s.endY;

    for (let iv = 0; iv <= SEGS_V; iv++) {
      const t = iv / SEGS_V;
      // Seamless upper river entry (-16.8 -> -13.5) for t <= 0.14, then parabolic waterfall arc into pool
      let fwd: number;
      let y: number;
      if (t <= 0.14) {
        const u = t / 0.14;
        fwd = s.startAlong + u * 3.4;
        y = s.startY - u * u * 0.65;
      } else {
        const f = (t - 0.14) / 0.86;
        fwd = s.startAlong + 3.4 + f * (s.dropDist - 3.4) * 0.8 + Math.sin(f * Math.PI * 0.62) * 2.25;
        y = (s.startY - 0.65) - (dropH - 0.65) * (f * 0.12 + f * f * 0.88);
      }

      let extraPush = 0;
      if (s.stepBumpT !== undefined) {
        const ledgeDist = Math.exp(-(((t - s.stepBumpT) / 0.11) ** 2));
        y += ledgeDist * 0.72;
        extraPush += ledgeDist * 1.55;
      }

      const latCenter = s.lateralOffset + Math.sin(Math.max(0, t - 0.1) * Math.PI * 0.88) * s.lateralDrift;
      const spreadT = Math.pow(t, 0.88);
      const centerW = (s.topWidth + (s.botWidth - s.topWidth) * spreadT) * widthScale;
      const ragged =
        1 +
        Math.sin(t * 15 + s.uvShift * 6.7) * 0.08 +
        Math.cos(t * 8 + s.uvShift * 4.1) * 0.05;
      const halfW = centerW * 0.5 * ragged;

      const dtStep = 0.018;
      const tNext = Math.min(1, t + dtStep);
      const fwdNext =
        tNext <= 0.14
          ? s.startAlong + (tNext / 0.14) * 3.4
          : s.startAlong +
            3.4 +
            ((tNext - 0.14) / 0.86) * (s.dropDist - 3.4) * 0.8 +
            Math.sin(((tNext - 0.14) / 0.86) * Math.PI * 0.62) * 2.25;
      const yNext =
        tNext <= 0.14
          ? s.startY - ((tNext / 0.14) ** 2) * 0.65
          : s.startY - 0.65 - (dropH - 0.65) * (((tNext - 0.14) / 0.86) * 0.12 + (((tNext - 0.14) / 0.86) ** 2) * 0.88);
      const tanY = yNext - y;
      const tanFwd = Math.max(0.02, fwdNext - fwd);
      const invL = 1 / Math.hypot(tanY, tanFwd);
      const nOut = -tanY * invL;
      const nUp = tanFwd * invL;

      // Accelerating V-coordinate down the drop so water noticeably speeds up toward the pool
      const vCoord = (t * 0.28 + t * t * 1.65) * 2.6 + s.uvShift;

      for (let iu = 0; iu <= COLS_U; iu++) {
        const uFrac = iu / COLS_U; // [0 .. 1] mapped straight onto feathered opacityMap U!
        const uNorm = uFrac * 2 - 1; // [-1 .. +1]

        // Rounded convex 3D cross-section: outer edges curve back toward cliff for solid side silhouette
        const edgeWrap = Math.pow(Math.max(0, 1 - uNorm * uNorm), 0.72);
        const sideThickness = s.archDepth * (0.28 + t * 0.72);
        const depthOffset = outwardOffset + (edgeWrap - 0.65) * sideThickness;
        const wOffset = uNorm * halfW;

        const wx = wfX + dirX * (fwd + extraPush + depthOffset) + rightX * (latCenter + wOffset);
        const wz = wfZ + dirZ * (fwd + extraPush + depthOffset) + rightZ * (latCenter + wOffset);

        // Rotate surface normal outward on curved side shoulders
        const nx = dirX * nOut * edgeWrap + rightX * uNorm * 0.62;
        const ny = nUp * edgeWrap;
        const nz = dirZ * nOut * edgeWrap + rightZ * uNorm * 0.62;
        const nLen = Math.hypot(nx, ny, nz) || 1;

        pos.push(wx, y, wz);
        norm.push(nx / nLen, ny / nLen, nz / nLen);
        uv.push(uFrac, vCoord);
        col.push(cR, cG, cB, 255);
      }
    }

    const rowStride = COLS_U + 1;
    for (let iv = 0; iv < SEGS_V; iv++) {
      for (let iu = 0; iu < COLS_U; iu++) {
        const a = baseV + iv * rowStride + iu;
        const b = a + 1;
        const c = a + rowStride;
        const d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    }
  }

  const mesh = new Mesh(device);
  mesh.setPositions(new Float32Array(pos));
  mesh.setNormals(new Float32Array(norm));
  mesh.setUvs(0, new Float32Array(uv));
  mesh.setColors32(new Uint8Array(col));
  mesh.setIndices(new Uint16Array(idx));
  mesh.update(PRIMITIVE_TRIANGLES);
  return mesh;
}

function buildChurningPoolApronMesh(
  device: GraphicsDevice,
  poolX: number,
  poolY: number,
  poolZ: number,
): Mesh {
  const pos: number[] = [];
  const norm: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];

  const RINGS = 4;
  const SEGS = 32;
  const maxR = 19.5;
  const radii = [2.4, 7.2, 13.0, maxR];

  for (let r = 0; r < RINGS; r++) {
    for (let s = 0; s < SEGS; s++) {
      const ang = (s / SEGS) * Math.PI * 2;
      const lobe = 1 + 0.1 * Math.sin(ang * 5 + r * 1.2) + 0.06 * Math.cos(ang * 3);
      const rr = radii[r] * lobe;
      const lx = Math.cos(ang) * rr;
      const lz = Math.sin(ang) * rr;
      const y = poolY + 0.045 + (r <= 1 ? 0.075 : 0.02) * (0.6 + 0.4 * Math.sin(ang * 4));
      pos.push(poolX + lx, y, poolZ + lz);
      norm.push(0, 1, 0);
      // Radial UV centered at (0.5, 0.5) inside CLAMP_TO_EDGE pool alpha mask
      uv.push(0.5 + lx / (maxR * 2.15), 0.5 + lz / (maxR * 2.15));
      col.push(242, 250, 253, 255);
    }
  }

  for (let r = 0; r < RINGS - 1; r++) {
    for (let s = 0; s < SEGS; s++) {
      const nextS = (s + 1) % SEGS;
      const a = r * SEGS + s;
      const b = r * SEGS + nextS;
      const c = (r + 1) * SEGS + s;
      const d = (r + 1) * SEGS + nextS;
      idx.push(a, b, c, b, d, c);
    }
  }

  const mesh = new Mesh(device);
  mesh.setPositions(new Float32Array(pos));
  mesh.setNormals(new Float32Array(norm));
  mesh.setUvs(0, new Float32Array(uv));
  mesh.setColors32(new Uint8Array(col));
  mesh.setIndices(new Uint16Array(idx));
  mesh.update(PRIMITIVE_TRIANGLES);
  return mesh;
}

function buildPoolRippleRingsMesh(device: GraphicsDevice): Mesh {
  const pos: number[] = [];
  const norm: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const SEGS = 32;
  const rInner = 0.8;
  const rOuter = 1.0;

  for (let s = 0; s < SEGS; s++) {
    const a = (s / SEGS) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    pos.push(ca * rInner, 0, sa * rInner);
    pos.push(ca * rOuter, 0, sa * rOuter);
    norm.push(0, 1, 0, 0, 1, 0);
    // U spans [0.05 .. 0.95] across radial thickness -> waterfallAlphaTex fades smoothly at both inner & outer rings!
    uv.push(0.05, (s / SEGS) * 4, 0.95, (s / SEGS) * 4);
    col.push(234, 249, 253, 255, 234, 249, 253, 255);
  }
  for (let s = 0; s < SEGS; s++) {
    const next = (s + 1) % SEGS;
    const i0 = s * 2;
    const i1 = next * 2;
    idx.push(i0, i1, i0 + 1, i1, i1 + 1, i0 + 1);
  }

  const mesh = new Mesh(device);
  mesh.setPositions(new Float32Array(pos));
  mesh.setNormals(new Float32Array(norm));
  mesh.setUvs(0, new Float32Array(uv));
  mesh.setColors32(new Uint8Array(col));
  mesh.setIndices(new Uint16Array(idx));
  mesh.update(PRIMITIVE_TRIANGLES);
  return mesh;
}

/**
 * Rebuilt Forest Waterfall (Section 4):
 * - Single continuous horseshoe curved cracked granite cliff firmly seated in the ground
 *   (zero seams, zero through-cliff sky holes, zero boxy blocks, triplanar UVs, moss & wet zones)
 * - Upper river joins lip seamlessly and bends over the sill into 3D volumetric multi-strand chutes
 * - Soft feathered opacity-masked blue-green & sunlit white layers accelerating vertically
 * - Churning radial foam collar, splashes, low mist, expanding soft ripples & rounded pool boulders
 */
export function buildForestWaterfall(
  device: GraphicsDevice,
  materials: ToonMaterialFactory,
  terrain: ForestTerrain,
  collision: CollisionWorld,
  textures: ProceduralTextureBank | undefined,
  rockMat: StandardMaterial,
): WaterfallSystem {
  const wfX = WATERFALL_POS.x;
  const wfZ = WATERFALL_POS.z;
  const poolY = WATERFALL_POS.poolY;
  const topY = WATERFALL_POS.topY;

  const dirX = Math.SQRT1_2;
  const dirZ = Math.SQRT1_2;
  const rightX = -dirZ;
  const rightZ = dirX;

  // 1. Continuous curved cliff meshes (Hi + Lo LOD) + rounded pool perimeter boulders
  const cliffHiCore = buildContinuousCliffMesh(
    device,
    terrain,
    wfX,
    wfZ,
    dirX,
    dirZ,
    rightX,
    rightZ,
    poolY,
    topY,
    false,
  );
  const cliffLoCore = buildContinuousCliffMesh(
    device,
    terrain,
    wfX,
    wfZ,
    dirX,
    dirZ,
    rightX,
    rightZ,
    poolY,
    topY,
    true,
  );

  // Convert continuous mesh + natural pool boulders cleanly into merged Hi/Lo cliff Renderables
  const buildMergedBoulders = (lowDetail: boolean): GeometryPart[] => {
    const parts: GeometryPart[] = [];
    const poolBoulderSpecs: Array<[number, number, number, number, number, RockShapeKind]> = [
      [-6.5, -14.2, 2.5, 1.85, 2.2, 'weatheredBoulder'],
      [2.8, -18.5, 2.7, 1.9, 2.3, 'weatheredBoulder'],
      [-5.2, 15.2, 2.5, 1.75, 2.2, 'weatheredBoulder'],
      [3.9, 18.4, 2.3, 1.65, 2.1, 'weatheredBoulder'],
      [11.2, -19.2, 2.2, 1.45, 2.0, 'blockyBoulder'],
      [12.0, 19.2, 2.1, 1.5, 1.95, 'weatheredBoulder'],
      [-8.5, -1.2, 2.1, 1.6, 2.0, 'weatheredBoulder'],
      [-10.2, 6.2, 2.0, 1.8, 1.9, 'weatheredBoulder'],
    ];
    for (let i = 0; i < poolBoulderSpecs.length; i++) {
      const [along, lat, sx, sy, sz, kind] = poolBoulderSpecs[i];
      const wx = wfX + dirX * along + rightX * lat;
      const wz = wfZ + dirZ * along + rightZ * lat;
      const gy = Math.max(poolY - 1.35, terrain.sampleRawGroundHeight(wx, wz) - 0.45);
      const yaw = (7700 + i * 31) * 41;
      const built = buildFracturedRockGeometry({
        kind,
        seed: 7700 + i * 31,
        scaleX: sx,
        scaleY: sy,
        scaleZ: sz,
        mossAmount: 0.2,
        wetAmount: 0.9,
        crackAmount: 0.85,
        detailLevel: lowDetail ? 'low' : 'high',
      });
      parts.push({ geometry: built.geometry, transform: trsMatrix(wx, gy, wz, 0, yaw, 0) });
      if (!lowDetail) {
        collision.addStaticObstacle(
          CollisionWorld.createRockObbObstacle(
            `wf-pool-rock-${i}`,
            wx,
            gy,
            wz,
            yaw,
            0,
            0,
            1,
            1,
            1,
            built.profile,
            false,
          ),
        );
      }
    }
    return parts;
  };

  const hiBoulders = buildMergedBoulders(false);
  const loBoulders = buildMergedBoulders(true);
  const bouldersHiMesh = mergeGeometries(device, hiBoulders, true);
  const bouldersLoMesh = mergeGeometries(device, loBoulders, true);

  // Natural curving cliff wall colliders closely matching the continuous amphitheater face
  for (let i = 0; i < 10; i++) {
    const uNorm = -1 + (i / 9) * 2;
    const lat = uNorm * 32;
    const along = -13.6 + uNorm * uNorm * 14.5 - 1.2;
    collision.addStaticObstacle({
      id: `wf-wall-block-${i}`,
      kind: 'circle',
      x: wfX + dirX * along + rightX * lat,
      z: wfZ + dirZ * along + rightZ * lat,
      radius: 4.4,
      minY: poolY - 3,
      maxY: topY + 6,
    });
  }

  const cliffMi = new MeshInstance(cliffHiCore, rockMat);
  const bouldersMi = new MeshInstance(bouldersHiMesh, rockMat);
  const cliffEntity = new Entity('WaterfallCliffRocks');
  cliffEntity.addComponent('render', {
    meshInstances: [cliffMi, bouldersMi],
    castShadows: false,
    receiveShadows: true,
  });

  // Highland forested crown clusters framed behind upper gorge plateau
  const crestTreeParts: GeometryPart[] = [];
  const crestSpecs: Array<[number, number, number]> = [
    [-26, -26, 1.15],
    [-34, -18, 1.3],
    [-46, -24, 1.25],
    [-58, -14, 1.35],
    [-30, 25, 1.18],
    [-42, 16, 1.28],
    [-54, 24, 1.22],
    [-68, -28, 1.4],
    [-72, 28, 1.35],
    [-38, 38, 1.25],
    [-50, 46, 1.32],
    [-64, 52, 1.28],
    [-36, -38, 1.24],
    [-52, -46, 1.3],
    [-86, -18, 1.3],
    [-88, 18, 1.28],
  ];
  for (let i = 0; i < crestSpecs.length; i++) {
    const [along, lat, sc] = crestSpecs[i];
    const tx = wfX + dirX * along + rightX * lat;
    const tz = wfZ + dirZ * along + rightZ * lat;
    const ty = terrain.sampleRawGroundHeight(tx, tz) - 0.15;
    crestTreeParts.push(
      {
        geometry: new CylinderGeometry({ radius: 0.32 * sc, height: 3.4 * sc, capSegments: 6 }),
        transform: trsMatrix(tx, ty + 1.6 * sc, tz),
        colorHex: '#684429',
      },
      {
        geometry: new ConeGeometry({ baseRadius: 2.3 * sc, height: 4.4 * sc, capSegments: 6 }),
        transform: trsMatrix(tx, ty + 4.2 * sc, tz),
        colorHex: '#2E7234',
      },
      {
        geometry: new ConeGeometry({ baseRadius: 1.65 * sc, height: 3.5 * sc, capSegments: 6 }),
        transform: trsMatrix(tx, ty + 6.4 * sc, tz),
        colorHex: '#3B893E',
      },
    );
  }
  const crestTreeEntity = new Entity('HighlandCrestTrees');
  crestTreeEntity.addComponent('render', {
    meshInstances: [
      new MeshInstance(
        mergeGeometries(device, crestTreeParts, true),
        materials.getToonMaterial({
          color: '#FFFFFF',
          flatShading: true,
          vertexColors: true,
          keyTag: 'wf-crest-trees',
        }),
      ),
    ],
    castShadows: false,
    receiveShadows: true,
  });
  cliffEntity.addChild(crestTreeEntity);

  // 2. Seamless Upper River -> Lip Overhang -> Volumetric Multi-Strand Chutes -> Plunge Pool
  const streams: StreamDef[] = [
    {
      lateralOffset: 0.0,
      startAlong: -16.8,
      dropDist: 17.5,
      topWidth: 8.6,
      botWidth: 12.6,
      startY: WATERFALL_LIP.surfaceY + 0.04,
      endY: poolY - 0.65,
      stepBumpT: 0.5,
      lateralDrift: 0.3,
      uvShift: 0.0,
      archDepth: 1.55,
    },
    {
      lateralOffset: -3.8,
      startAlong: -15.4,
      dropDist: 16.5,
      topWidth: 2.4,
      botWidth: 4.4,
      startY: WATERFALL_LIP.surfaceY - 0.25,
      endY: poolY - 0.55,
      stepBumpT: 0.37,
      lateralDrift: -2.4,
      uvShift: 0.33,
      archDepth: 0.95,
    },
    {
      lateralOffset: 3.7,
      startAlong: -15.4,
      dropDist: 16.6,
      topWidth: 2.2,
      botWidth: 4.1,
      startY: WATERFALL_LIP.surfaceY - 0.3,
      endY: poolY - 0.55,
      stepBumpT: 0.64,
      lateralDrift: 2.3,
      uvShift: 0.67,
      archDepth: 0.9,
    },
    {
      lateralOffset: -6.3,
      startAlong: -14.0,
      dropDist: 14.8,
      topWidth: 1.5,
      botWidth: 3.0,
      startY: WATERFALL_LIP.surfaceY - 1.8,
      endY: poolY - 0.5,
      stepBumpT: 0.55,
      lateralDrift: -1.4,
      uvShift: 0.89,
      archDepth: 0.72,
    },
  ];

  // Ensure alpha U=0..1 clamps cleanly so right edge never bleeds into left edge
  if (textures?.waterfallAlphaTex) {
    textures.waterfallAlphaTex.addressU = ADDRESS_CLAMP_TO_EDGE;
  }

  const coreMesh = buildVolumetricCascadeMesh(
    device,
    streams,
    wfX,
    wfZ,
    dirX,
    dirZ,
    '#52B5C2',
    1.0,
    0.0,
  );
  const foamVeilMesh = buildVolumetricCascadeMesh(
    device,
    streams,
    wfX,
    wfZ,
    dirX,
    dirZ,
    '#F2FBFE',
    0.95,
    0.34,
  );
  const poolApronMesh = buildChurningPoolApronMesh(
    device,
    wfX - dirX * 2.2,
    poolY,
    wfZ - dirZ * 2.2,
  );
  const poolRippleMesh = buildPoolRippleRingsMesh(device);

  const coreMat = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    emissive: '#226C7B',
    emissiveIntensity: 0.05,
    diffuseMap: textures?.waterTex,
    tiling: [1.3, 1.4],
    opacityMap: textures?.waterfallAlphaTex,
    opacityMapChannel: 'r',
    opacityTiling: [1.0, 1.35],
    gloss: 0.88,
    opacity: 0.86,
    depthWrite: false,
    keyTag: textures ? 'wf-vol-core-tex' : 'wf-vol-core',
  });
  coreMat.cull = CULLFACE_NONE;
  coreMat.update();

  const foamMat = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    emissive: '#CEEAF2',
    emissiveIntensity: 0.06,
    diffuseMap: textures?.waterfallFoamTex ?? textures?.waterTex,
    tiling: [1.45, 2.0],
    opacityMap: textures?.waterfallAlphaTex,
    opacityMapChannel: 'r',
    opacityTiling: [1.0, 1.75],
    opacity: 0.8,
    depthWrite: false,
    keyTag: textures ? 'wf-vol-foam-tex' : 'wf-vol-foam',
  });
  foamMat.cull = CULLFACE_NONE;
  foamMat.update();

  const apronMat = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    emissive: '#C2E3ED',
    emissiveIntensity: 0.05,
    diffuseMap: textures?.waterfallFoamTex ?? textures?.waterTex,
    tiling: [2.6, 2.6],
    opacityMap: textures?.waterfallPoolAlphaTex,
    opacityMapChannel: 'r',
    opacityTiling: [1.0, 1.0],
    opacity: 0.84,
    depthWrite: false,
    keyTag: textures ? 'wf-vol-apron-tex' : 'wf-vol-apron',
  });
  apronMat.cull = CULLFACE_NONE;
  apronMat.update();

  const rippleMat = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    emissive: '#AEDEEB',
    emissiveIntensity: 0.04,
    opacityMap: textures?.waterfallAlphaTex,
    opacityMapChannel: 'r',
    opacityTiling: [1.0, 1.0],
    opacity: 0.56,
    depthWrite: false,
    keyTag: 'wf-vol-ripple-ring',
  });
  rippleMat.cull = CULLFACE_NONE;
  rippleMat.update();

  const waterEntity = new Entity('ForestWaterfall');
  waterEntity.addComponent('render', {
    meshInstances: [
      new MeshInstance(coreMesh, coreMat),
      new MeshInstance(foamVeilMesh, foamMat),
      new MeshInstance(poolApronMesh, apronMat),
    ],
    castShadows: false,
    receiveShadows: false,
  });

  const rippleEntity = new Entity('WaterfallPoolRipple');
  rippleEntity.addComponent('render', {
    meshInstances: [new MeshInstance(poolRippleMesh, rippleMat)],
    castShadows: false,
    receiveShadows: false,
  });
  rippleEntity.setLocalPosition(wfX - dirX * 1.6, poolY + 0.055, wfZ - dirZ * 1.6);
  waterEntity.addChild(rippleEntity);

  const coreUv = new Vec2(0, 0);
  const coreOpUv = new Vec2(0, 0);
  const foamUv = new Vec2(0, 0);
  const foamOpUv = new Vec2(0, 0);
  const apronUv = new Vec2(0, 0);
  let sprayTimer = 0;
  let lowQuality = false;

  return {
    cliffEntity,
    waterEntity,
    setLowQuality(low: boolean) {
      lowQuality = low;
      cliffMi.mesh = low ? cliffLoCore : cliffHiCore;
      bouldersMi.mesh = low ? bouldersLoMesh : bouldersHiMesh;
    },
    update(
      timeSec: number,
      dt: number,
      playerX: number,
      playerZ: number,
      particles?: ParticlePool,
      rainIntensity = 0,
    ) {
      // Distance-cull entire waterfall cliff & water meshes when completely beyond far clip (~520m)
      const dist = Math.hypot(playerX - wfX, playerZ - wfZ);
      const inRange = dist <= 520;
      cliffEntity.enabled = inRange;
      waterEntity.enabled = inRange;
      if (!inRange) return;

      const mul = (lowQuality ? 0.65 : 1.0) * (1 + rainIntensity * 0.6);
      coreUv.set(0, -timeSec * 0.84 * mul);
      coreOpUv.set(0, -timeSec * 0.55 * mul);
      coreMat.diffuseMapOffset = coreUv;
      coreMat.opacityMapOffset = coreOpUv;
      coreMat.opacity = clamp(0.84 + rainIntensity * 0.08, 0.78, 0.94);

      foamUv.set(Math.sin(timeSec * 0.35) * 0.04, -timeSec * 1.48 * mul);
      foamOpUv.set(0, -timeSec * 1.12 * mul);
      foamMat.diffuseMapOffset = foamUv;
      foamMat.opacityMapOffset = foamOpUv;
      foamMat.opacity = clamp(0.76 + rainIntensity * 0.14, 0.7, 0.92);

      apronUv.set(Math.cos(timeSec * 0.48) * 0.14, Math.sin(timeSec * 0.52) * 0.14);
      apronMat.diffuseMapOffset = apronUv;

      const ripPhase = (timeSec * (0.3 + rainIntensity * 0.14)) % 1;
      const ripRadius = 8.5 + ripPhase * 16.5;
      rippleEntity.setLocalScale(ripRadius, 1, ripRadius);
      rippleMat.opacity = (1 - ripPhase) * (0.44 + rainIntensity * 0.15);

      if (!particles || dist > 340) return;

      sprayTimer += dt;
      const interval = (lowQuality ? 0.24 : 0.085) / (1 + rainIntensity * 0.55);
      if (sprayTimer < interval) return;
      sprayTimer = 0;

      const sx = wfX - dirX * 2.8 + (Math.random() - 0.5) * 13.0;
      const sz = wfZ - dirZ * 2.8 + (Math.random() - 0.5) * 13.0;
      particles.emitSplash(
        sx,
        poolY + 0.32,
        sz,
        dirX * 1.2 + (Math.random() - 0.5) * 1.9,
        1.7 + Math.random() * 1.5,
        dirZ * 1.2 + (Math.random() - 0.5) * 1.9,
        0.55,
        1.05,
        0.4,
      );

      if (!lowQuality || Math.random() > 0.5) {
        particles.emitSplash(
          wfX + (Math.random() - 0.5) * 16,
          poolY + 0.65 + Math.random() * 1.25,
          wfZ + (Math.random() - 0.5) * 16,
          dirX * 0.75 + (Math.random() - 0.5) * 0.9,
          0.5 + Math.random() * 0.45,
          dirZ * 0.75 + (Math.random() - 0.5) * 0.9,
          1.45,
          2.9,
          0.17,
        );
      }
    },
    destroy() {
      cliffHiCore.destroy();
      cliffLoCore.destroy();
      bouldersHiMesh.destroy();
      bouldersLoMesh.destroy();
      poolRippleMesh.destroy();
      coreMesh.destroy();
      foamVeilMesh.destroy();
      poolApronMesh.destroy();
      cliffEntity.destroy();
      waterEntity.destroy();
    },
  };
}
