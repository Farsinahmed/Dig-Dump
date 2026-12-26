import {
  ADDRESS_CLAMP_TO_EDGE,
  CULLFACE_NONE,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Entity,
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
    nightFactor?: number,
    fogColor?: Color,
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
  tStart?: number;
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
 * Triplanar UV projection rotated by an irrational angle so granite cliff faces
 * never tile visibly or stretch down near-vertical rock chutes.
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
  const scale = 0.062;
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
 * Smooth C^1-continuous waterfall drop trajectory curve: glides smoothly from upper
 * river lip along the notched sill (`smoothstep` pitch bend) and accelerates under gravity.
 */
function evalCascadePoint(
  s: StreamDef,
  t: number,
): { fwd: number; y: number } {
  const uClip = t;
  const lipBend = smoothstep(0.0, 0.24, uClip);
  const dropPhase = smoothstep(0.12, 1.0, uClip);
  const gravityDrop = uClip * 0.08 * (1 - lipBend) + Math.pow(dropPhase, 1.65) * 0.92;
  const y = s.startY - (s.startY - s.endY) * gravityDrop;
  const parabola = Math.sin(dropPhase * Math.PI * 0.56) * 2.15;
  let fwd = s.startAlong + dropPhase * s.dropDist + parabola;
  if (s.stepBumpT !== undefined) {
    const ledgeDist = Math.exp(-(((uClip - s.stepBumpT) / 0.105) ** 2));
    fwd += ledgeDist * 1.45;
  }
  return { fwd, y };
}

/**
 * Builds one continuous horseshoe-curved cracked granite gorge amphitheater firmly anchored
 * under the plunge pool bed and folded continuously into the upper forested highland plateau.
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
  const NU = lowDetail ? 26 : 56;
  const NV_WALL = lowDetail ? 10 : 20;
  const NV_BACK = lowDetail ? 4 : 6;
  const NV = NV_WALL + NV_BACK;

  const gridPos = new Float32Array((NU + 1) * (NV + 1) * 3);
  const gridCrack = new Float32Array((NU + 1) * (NV + 1));
  const gridWet = new Float32Array((NU + 1) * (NV + 1));
  const maxLat = 50.0;

  for (let iu = 0; iu <= NU; iu++) {
    const uNorm = (iu / NU) * 2 - 1;
    const lat = uNorm * maxLat;
    const absLat = Math.abs(lat);
    const wingBlend = smoothstep(28, 50, absLat);
    const notchMask = 1 - smoothstep(4.2, 8.8, absLat);

    const ridgeHeight =
      topY -
      notchMask * 1.2 +
      (1 - notchMask) * (2.2 + Math.sin(lat * 0.14 + 0.5) * 3.1 + smoothstep(8, 32, absLat) * 4.8) -
      wingBlend * 6.8;

    for (let iv = 0; iv <= NV; iv++) {
      let wx: number;
      let wy: number;
      let wz: number;
      let crack = 0;
      let wet = 0;

      if (iv <= NV_WALL) {
        const v = iv / NV_WALL;
        // Overhanging upper sill around central notch (tucked slightly back at v=1, bulging mid-wall)
        const baseAlong = -13.4 + uNorm * uNorm * 14.8 + (1 - v) * 4.1 * (1 - wingBlend * 0.65);

        const ledge1 =
          Math.exp(-(((v - 0.36) / 0.105) ** 2)) * 2.35 * (0.72 + 0.28 * Math.cos(lat * 0.25));
        const ledge2 =
          Math.exp(-(((v - 0.69) / 0.095) ** 2)) * 1.85 * (0.72 + 0.28 * Math.sin(lat * 0.31));
        const overhang =
          Math.exp(-(((v - 0.88) / 0.08) ** 2)) * 0.9 * (1 - notchMask * 0.45);

        const sampleX = wfX + dirX * baseAlong + rightX * lat;
        const sampleZ = wfZ + dirZ * baseAlong + rightZ * lat;
        const sampleY = poolY - 5.2 + (ridgeHeight - (poolY - 5.2)) * v;

        const dispMacro = fbm3D(sampleX * 0.055, sampleY * 0.055, sampleZ * 0.055) * 2.75;
        const dispMed = fbm3D(sampleX * 0.16 + 4.1, sampleY * 0.16, sampleZ * 0.16 - 2.3) * 1.1;

        const c1 = Math.abs(fbm3D(sampleX * 0.13 + sampleY * 0.04, sampleY * 0.07, sampleZ * 0.13));
        const c2 = Math.abs(fbm3D(sampleX * 0.21 - 2.2, sampleY * 0.25 + sampleZ * 0.05, sampleZ * 0.2));
        crack = smoothstep(0.17, 0.02, Math.min(c1, c2 * 1.12));

        const disp =
          (dispMacro + dispMed + ledge1 + ledge2 + overhang - crack * 1.2) * (1 - wingBlend * 0.45);
        const lipNotchDip = v > 0.86 && absLat < 6.0 ? (v - 0.86) / 0.14 : 0;
        const finalAlong = baseAlong + disp * 0.82 - lipNotchDip * 1.35 * notchMask;
        const latWobble = lat + fbm3D(sampleX * 0.09, sampleY * 0.09, sampleZ * 0.09) * 1.45;

        wx = wfX + dirX * finalAlong + rightX * latWobble;
        wz = wfZ + dirZ * finalAlong + rightZ * latWobble;

        const terrainBase = terrain.sampleRawGroundHeight(wx, wz);
        const targetTopY =
          notchMask > 0.05
            ? Math.min(ridgeHeight, WATERFALL_LIP.surfaceY - 0.62 * notchMask)
            : Math.max(ridgeHeight, terrainBase + 1.65);
        const bottomAnchorY = Math.min(poolY - 5.5, terrainBase - 2.6);
        wy = bottomAnchorY + (targetTopY - bottomAnchorY) * v;
        if (iv === 0) wy = bottomAnchorY - 1.6;

        if (wingBlend > 0.01) {
          wy = wy * (1 - wingBlend * 0.72) + (terrainBase - 1.3) * (wingBlend * 0.72);
        }

        const chuteProx = 1 - smoothstep(4.6, 14.5, absLat);
        const poolSplash = 1 - smoothstep(0.0, 0.45, v);
        wet = clamp(Math.max(chuteProx * (0.45 + 0.55 * v), poolSplash * (1 - wingBlend)), 0, 1);
      } else {
        const bFrac = (iv - NV_WALL) / NV_BACK;
        const backAlong = -14.0 + uNorm * uNorm * 11.2 - bFrac * 24.5;
        const latBack = lat * (1 + bFrac * 0.14);
        wx = wfX + dirX * backAlong + rightX * latBack;
        wz = wfZ + dirZ * backAlong + rightZ * latBack;
        const terrainY = terrain.sampleRawGroundHeight(wx, wz);
        const prevIdx = (iu * (NV + 1) + NV_WALL) * 3;
        const prevY = gridPos[prevIdx + 1];
        const buryOffset = bFrac * (notchMask > 0.25 ? 2.0 : 1.15);
        wy = prevY * (1 - bFrac) + (terrainY - buryOffset) * bFrac;
        crack = 0.22 * (1 - bFrac);
        wet = notchMask * (1 - bFrac * 0.55);
      }

      const idx3 = (iu * (NV + 1) + iv) * 3;
      gridPos[idx3] = wx;
      gridPos[idx3 + 1] = wy;
      gridPos[idx3 + 2] = wz;
      gridCrack[iu * (NV + 1) + iv] = crack;
      gridWet[iu * (NV + 1) + iv] = wet;
    }
  }

  const outPos: number[] = [];
  const outNorm: number[] = [];
  const outUv: number[] = [];
  const outCol: number[] = [];
  const outIdx: number[] = [];

  const cLight = new Color().fromString('#A7A8A6');
  const cMid = new Color().fromString('#7D7F80');
  const cDark = new Color().fromString('#55585B');
  const cMoss = new Color().fromString('#407036');
  const cWet = new Color().fromString('#252C31');
  const cCrack = new Color().fromString('#222529');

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

      const crk = Math.max(avgCrack * 0.65, gridCrack[gi]);
      if (crk > 0.05) {
        const ck = clamp(crk * 0.74, 0, 0.76);
        r = r * (1 - ck) + cCrack.r * ck;
        g = g * (1 - ck) + cCrack.g * ck;
        b = b * (1 - ck) + cCrack.b * ck;
      }

      const wetVal = clamp(Math.max(avgWet * 0.5, gridWet[gi]), 0, 1);
      const mossW = clamp((fn.y - 0.34) * 1.45, 0, 1) * (1 - wetVal * 0.78);
      if (mossW > 0.02) {
        r = r * (1 - mossW) + cMoss.r * mossW;
        g = g * (1 - mossW) + cMoss.g * mossW;
        b = b * (1 - mossW) + cMoss.b * mossW;
      }

      if (wetVal > 0.04) {
        const wk = wetVal * 0.72;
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
 * upper river lip (`startAlong = -16.8`) curving over the sill and splitting around
 * lip/ledge rocks, with rolled convex side thickness so the fall holds volume from every angle.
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

  const SEGS_V = 24;
  const COLS_U = 6;

  for (const s of streams) {
    const baseV = pos.length / 3;
    const t0 = s.tStart ?? 0.0;

    for (let iv = 0; iv <= SEGS_V; iv++) {
      const t = t0 + (iv / SEGS_V) * (1 - t0);
      const { fwd, y } = evalCascadePoint(s, t);
      const latCenter =
        s.lateralOffset + Math.sin(Math.max(0, t - 0.1) * Math.PI * 0.88) * s.lateralDrift;
      const spreadT = Math.pow(t, 0.9);
      const centerW = (s.topWidth + (s.botWidth - s.topWidth) * spreadT) * widthScale;
      const ragged =
        1 +
        Math.sin(t * 16 + s.uvShift * 6.7) * 0.075 +
        Math.cos(t * 9 + s.uvShift * 4.1) * 0.05;
      const halfW = centerW * 0.5 * ragged;

      const tNext = Math.min(1, t + 0.015);
      const nxt = evalCascadePoint(s, tNext);
      const tanY = nxt.y - y;
      const tanFwd = Math.max(0.02, nxt.fwd - fwd);
      const invL = 1 / Math.hypot(tanY, tanFwd);
      const nOut = -tanY * invL;
      const nUp = tanFwd * invL;

      const vCoord = (t * 0.25 + t * t * 1.85) * 2.55 + s.uvShift;

      for (let iu = 0; iu <= COLS_U; iu++) {
        const uFrac = iu / COLS_U;
        const uNorm = uFrac * 2 - 1;
        const edgeWrap = Math.pow(Math.max(0, 1 - uNorm * uNorm), 0.72);
        const sideThickness = s.archDepth * (0.28 + t * 0.72);
        const depthOffset = outwardOffset + (edgeWrap - 0.65) * sideThickness;
        const wOffset = uNorm * halfW;

        const wx = wfX + dirX * (fwd + depthOffset) + rightX * (latCenter + wOffset);
        const wz = wfZ + dirZ * (fwd + depthOffset) + rightZ * (latCenter + wOffset);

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

/**
 * Radial plunge-pool churning foam blanket with filled strike core (`r = 0`) so
 * looking directly into the impact from above reveals dense frothing white water.
 */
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
  const maxR = 20.5;
  const radii = [2.6, 7.6, 13.8, maxR];

  // Center vertex (0) inside strike boil
  pos.push(poolX, poolY + 0.14, poolZ);
  norm.push(0, 1, 0);
  uv.push(0.5, 0.5);
  col.push(250, 253, 255, 255);

  for (let r = 0; r < RINGS; r++) {
    for (let s = 0; s < SEGS; s++) {
      const ang = (s / SEGS) * Math.PI * 2;
      const lobe = 1 + 0.11 * Math.sin(ang * 5 + r * 1.2) + 0.06 * Math.cos(ang * 3);
      const rr = radii[r] * lobe;
      const lx = Math.cos(ang) * rr;
      const lz = Math.sin(ang) * rr;
      const y = poolY + 0.045 + (r === 0 ? 0.095 : r === 1 ? 0.06 : 0.015);
      pos.push(poolX + lx, y, poolZ + lz);
      norm.push(0, 1, 0);
      uv.push(0.5 + lx / (maxR * 2.12), 0.5 + lz / (maxR * 2.12));
      col.push(242, 250, 253, 255);
    }
  }

  for (let s = 0; s < SEGS; s++) {
    const nextS = (s + 1) % SEGS;
    idx.push(0, 1 + nextS, 1 + s);
  }
  for (let r = 0; r < RINGS - 1; r++) {
    const rOff = 1 + r * SEGS;
    const nOff = 1 + (r + 1) * SEGS;
    for (let s = 0; s < SEGS; s++) {
      const nextS = (s + 1) % SEGS;
      const a = rOff + s;
      const b = rOff + nextS;
      const c = nOff + s;
      const d = nOff + nextS;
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

/**
 * Animated drifting downstream foam trail connecting the plunge pool seamlessly
 * into the lower flowing river channel (`along = 6..58 m`).
 */
function buildDownstreamFoamTrailMesh(
  device: GraphicsDevice,
  terrain: ForestTerrain,
  poolX: number,
  poolZ: number,
  dirX: number,
  dirZ: number,
  rightX: number,
  rightZ: number,
): Mesh {
  const pos: number[] = [];
  const norm: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];

  const STEPS = 14;
  for (let i = 0; i <= STEPS; i++) {
    const f = i / STEPS;
    const along = 6.0 + f * 52.0;
    const sx = poolX + dirX * along;
    const sz = poolZ + dirZ * along;
    const water = terrain.sampleWaterState(sx, sz);
    const y = water.surfaceY + 0.04;
    const halfW = clamp(12.5 - f * 4.5, 5.5, 13.5);
    const vCoord = f * 3.4;

    for (let j = 0; j < 2; j++) {
      const uFrac = j === 0 ? 0.05 : 0.95;
      const lat = (j === 0 ? -1 : 1) * halfW;
      pos.push(sx + rightX * lat, y, sz + rightZ * lat);
      norm.push(0, 1, 0);
      uv.push(uFrac, vCoord);
      const fade = Math.round(clamp(1 - f * 0.72, 0.25, 1) * 245);
      col.push(235, 249, 253, fade);
    }
  }

  for (let i = 0; i < STEPS; i++) {
    const a = i * 2;
    idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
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
  const rInner = 0.78;
  const rOuter = 1.0;

  for (let s = 0; s < SEGS; s++) {
    const a = (s / SEGS) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    pos.push(ca * rInner, 0, sa * rInner);
    pos.push(ca * rOuter, 0, sa * rOuter);
    norm.push(0, 1, 0, 0, 1, 0);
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

  // Surrounding rocks: upper rapid stones, lip splitters, mid-ledge splitters, wall slabs & pool shoreline boulders
  const buildMergedBoulders = (lowDetail: boolean): GeometryPart[] => {
    const parts: GeometryPart[] = [];
    const specs: Array<[number, number, number, number, number, RockShapeKind, boolean]> = [
      // Upper river rapid stones
      [-28.0, -2.1, 1.35, 0.95, 1.25, 'weatheredBoulder', false],
      [-22.5, 2.3, 1.2, 0.85, 1.15, 'blockyBoulder', false],
      [-18.8, -0.6, 1.1, 0.78, 1.05, 'weatheredBoulder', false],
      // Lip splitter boulders right on cliff crest dividing the main & side strands
      [-13.7, -2.9, 1.45, 1.15, 1.35, 'tallColumn', true],
      [-13.4, 2.65, 1.35, 1.05, 1.3, 'blockyBoulder', true],
      [-13.1, -5.25, 1.25, 1.0, 1.2, 'sharpChunk', true],
      // Mid-cliff ledge rocks splitting secondary strands
      [-10.2, -5.5, 1.65, 1.15, 1.5, 'flatSlab', false],
      [-9.8, 5.2, 1.55, 1.1, 1.45, 'flatSlab', false],
      // Gorge flanking crag slabs & cliff-foot rubble
      [-10.5, -13.5, 3.2, 2.5, 2.8, 'tallColumn', false],
      [-9.5, 13.8, 3.1, 2.4, 2.7, 'blockyBoulder', false],
      [-4.2, -21.0, 3.4, 2.7, 2.9, 'stackedSlabs', false],
      [-3.5, 21.5, 3.2, 2.5, 2.8, 'stackedSlabs', false],
      // Half-submerged pool perimeter boulders & downstream cobbles
      [-6.8, -14.0, 2.45, 1.8, 2.2, 'weatheredBoulder', true],
      [2.6, -18.5, 2.65, 1.9, 2.3, 'weatheredBoulder', true],
      [-5.4, 15.0, 2.45, 1.75, 2.2, 'weatheredBoulder', true],
      [3.8, 18.4, 2.3, 1.65, 2.1, 'weatheredBoulder', true],
      [11.4, -19.0, 2.2, 1.45, 2.0, 'blockyBoulder', true],
      [12.2, 19.0, 2.1, 1.5, 1.95, 'weatheredBoulder', true],
      [-8.5, -1.2, 2.0, 1.55, 1.9, 'weatheredBoulder', true],
      [-10.0, 6.2, 1.95, 1.75, 1.85, 'weatheredBoulder', true],
      [22.5, -14.8, 1.8, 1.15, 1.7, 'weatheredBoulder', true],
      [28.0, 14.5, 1.7, 1.1, 1.6, 'weatheredBoulder', true],
    ];

    for (let i = 0; i < specs.length; i++) {
      const [along, lat, sx, sy, sz, kind, addCol] = specs[i];
      const wx = wfX + dirX * along + rightX * lat;
      const wz = wfZ + dirZ * along + rightZ * lat;
      const terrainH = terrain.sampleRawGroundHeight(wx, wz);
      // Lip/mid rocks anchor relative to chute elevation; pool rocks anchor to pool bed
      const gy =
        along < -12
          ? Math.max(WATERFALL_LIP.surfaceY - 0.75, terrainH - 0.45)
          : along < -8
            ? poolY + (topY - poolY) * 0.45
            : Math.max(poolY - 1.35, terrainH - 0.45);
      const yaw = ((7700 + i * 31) * 41) % 360;
      const built = buildFracturedRockGeometry({
        kind,
        seed: 7700 + i * 31,
        scaleX: sx,
        scaleY: sy,
        scaleZ: sz,
        mossAmount: along < -12 ? 0.35 : 0.2,
        wetAmount: 0.92,
        crackAmount: 0.86,
        detailLevel: lowDetail ? 'low' : 'high',
      });
      parts.push({ geometry: built.geometry, transform: trsMatrix(wx, gy, wz, 0, yaw, 0) });
      if (!lowDetail && addCol) {
        collision.addStaticObstacle(
          CollisionWorld.createRockObbObstacle(
            `wf-rock-${i}`,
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

  const bouldersHiMesh = mergeGeometries(device, buildMergedBoulders(false), true);
  const bouldersLoMesh = mergeGeometries(device, buildMergedBoulders(true), true);

  // Curved cliff & gorge rim colliders so top stays strictly unreachable from all ground approaches
  for (let i = 0; i < 14; i++) {
    const uNorm = -1 + (i / 13) * 2;
    const lat = uNorm * 40;
    const along = -13.4 + uNorm * uNorm * 14.8 - 1.2;
    collision.addStaticObstacle({
      id: `wf-wall-block-${i}`,
      kind: 'circle',
      x: wfX + dirX * along + rightX * lat,
      z: wfZ + dirZ * along + rightZ * lat,
      radius: 4.8,
      minY: poolY - 3.5,
      maxY: topY + 8,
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

  // Highland forested crown clusters behind the gorge cliff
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

  // 2. Seamless Upper River -> Notched Sill -> Split Volumetric Multi-Speed Chutes -> Pool
  const streams: StreamDef[] = [
    {
      lateralOffset: 0.0,
      startAlong: -16.8,
      dropDist: 14.8,
      topWidth: 8.6,
      botWidth: 12.8,
      startY: WATERFALL_LIP.surfaceY + 0.01,
      endY: poolY - 0.65,
      stepBumpT: 0.48,
      lateralDrift: 0.25,
      uvShift: 0.0,
      archDepth: 1.65,
    },
    {
      lateralOffset: -3.9,
      startAlong: -15.4,
      dropDist: 13.8,
      topWidth: 2.4,
      botWidth: 4.5,
      startY: WATERFALL_LIP.surfaceY - 0.2,
      endY: poolY - 0.55,
      stepBumpT: 0.39,
      lateralDrift: -2.2,
      uvShift: 0.33,
      archDepth: 0.98,
    },
    {
      lateralOffset: 3.8,
      startAlong: -15.4,
      dropDist: 13.9,
      topWidth: 2.3,
      botWidth: 4.3,
      startY: WATERFALL_LIP.surfaceY - 0.24,
      endY: poolY - 0.55,
      stepBumpT: 0.61,
      lateralDrift: 2.1,
      uvShift: 0.67,
      archDepth: 0.94,
    },
    {
      lateralOffset: -6.2,
      startAlong: -14.0,
      dropDist: 12.6,
      topWidth: 1.5,
      botWidth: 3.1,
      startY: WATERFALL_LIP.surfaceY - 1.5,
      endY: poolY - 0.5,
      stepBumpT: 0.55,
      lateralDrift: -1.35,
      uvShift: 0.89,
      archDepth: 0.74,
    },
  ];

  // Lower fast-accelerating outer spray mist veil starting mid-drop down into the boil
  const lowerSprayStreams: StreamDef[] = streams.map((s) => ({
    ...s,
    tStart: 0.42,
    botWidth: s.botWidth * 1.18,
  }));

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
    0.96,
    0.34,
  );
  const lowerSprayMesh = buildVolumetricCascadeMesh(
    device,
    lowerSprayStreams,
    wfX,
    wfZ,
    dirX,
    dirZ,
    '#FFFFFF',
    1.06,
    0.66,
  );
  const poolApronMesh = buildChurningPoolApronMesh(
    device,
    wfX - dirX * 2.2,
    poolY,
    wfZ - dirZ * 2.2,
  );
  const downstreamFoamMesh = buildDownstreamFoamTrailMesh(
    device,
    terrain,
    wfX - dirX * 2.0,
    wfZ - dirZ * 2.0,
    dirX,
    dirZ,
    rightX,
    rightZ,
  );
  const poolRippleMesh = buildPoolRippleRingsMesh(device);

  const coreMat = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    emissive: '#1E5B6B',
    emissiveIntensity: 0.04,
    diffuseMap: textures?.waterTex,
    tiling: [1.3, 1.4],
    opacityMap: textures?.waterfallAlphaTex,
    opacityMapChannel: 'r',
    opacityTiling: [1.0, 1.35],
    gloss: 0.88,
    opacity: 0.86,
    depthWrite: false,
    keyTag: textures ? 'wf-vol-core-tex-v2' : 'wf-vol-core-v2',
  });
  coreMat.cull = CULLFACE_NONE;
  coreMat.update();

  const foamMat = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    emissive: '#BEE4EE',
    emissiveIntensity: 0.04,
    diffuseMap: textures?.waterfallFoamTex ?? textures?.waterTex,
    tiling: [1.45, 2.0],
    opacityMap: textures?.waterfallAlphaTex,
    opacityMapChannel: 'r',
    opacityTiling: [1.0, 1.75],
    opacity: 0.8,
    depthWrite: false,
    keyTag: textures ? 'wf-vol-foam-tex-v2' : 'wf-vol-foam-v2',
  });
  foamMat.cull = CULLFACE_NONE;
  foamMat.update();

  const sprayMat = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    emissive: '#D8F1F8',
    emissiveIntensity: 0.03,
    diffuseMap: textures?.waterfallFoamTex ?? textures?.waterTex,
    tiling: [1.8, 2.4],
    opacityMap: textures?.waterfallAlphaTex,
    opacityMapChannel: 'r',
    opacityTiling: [1.0, 2.1],
    opacity: 0.68,
    depthWrite: false,
    keyTag: textures ? 'wf-vol-spray-tex-v2' : 'wf-vol-spray-v2',
  });
  sprayMat.cull = CULLFACE_NONE;
  sprayMat.update();

  const apronMat = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    emissive: '#B6DBE6',
    emissiveIntensity: 0.04,
    diffuseMap: textures?.waterfallFoamTex ?? textures?.waterTex,
    tiling: [2.6, 2.6],
    opacityMap: textures?.waterfallPoolAlphaTex,
    opacityMapChannel: 'r',
    opacityTiling: [1.0, 1.0],
    opacity: 0.86,
    depthWrite: false,
    keyTag: textures ? 'wf-vol-apron-tex-v2' : 'wf-vol-apron-v2',
  });
  apronMat.cull = CULLFACE_NONE;
  apronMat.update();

  const downstreamMat = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    diffuseMap: textures?.waterfallFoamTex ?? textures?.waterTex,
    tiling: [1.2, 2.0],
    opacityMap: textures?.waterfallAlphaTex,
    opacityMapChannel: 'r',
    opacityTiling: [1.0, 1.5],
    opacity: 0.48,
    depthWrite: false,
    keyTag: textures ? 'wf-downstream-foam-v2' : 'wf-downstream-foam-plain',
  });
  downstreamMat.cull = CULLFACE_NONE;
  downstreamMat.update();

  const rippleMatA = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    emissive: '#9CD2E2',
    emissiveIntensity: 0.03,
    opacityMap: textures?.waterfallAlphaTex,
    opacityMapChannel: 'r',
    opacityTiling: [1.0, 1.0],
    opacity: 0.54,
    depthWrite: false,
    keyTag: 'wf-vol-ripple-ring-a',
  });
  rippleMatA.cull = CULLFACE_NONE;
  rippleMatA.update();

  const rippleMatB = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    emissive: '#9CD2E2',
    emissiveIntensity: 0.03,
    opacityMap: textures?.waterfallAlphaTex,
    opacityMapChannel: 'r',
    opacityTiling: [1.0, 1.0],
    opacity: 0.48,
    depthWrite: false,
    keyTag: 'wf-vol-ripple-ring-b',
  });
  rippleMatB.cull = CULLFACE_NONE;
  rippleMatB.update();

  const coreMi = new MeshInstance(coreMesh, coreMat);
  const foamMi = new MeshInstance(foamVeilMesh, foamMat);
  const sprayMi = new MeshInstance(lowerSprayMesh, sprayMat);
  const apronMi = new MeshInstance(poolApronMesh, apronMat);
  const downstreamMi = new MeshInstance(downstreamFoamMesh, downstreamMat);

  const waterEntity = new Entity('ForestWaterfall');
  waterEntity.addComponent('render', {
    meshInstances: [coreMi, foamMi, sprayMi, apronMi, downstreamMi],
    castShadows: false,
    receiveShadows: false,
  });

  const rippleEntityA = new Entity('WaterfallPoolRippleA');
  rippleEntityA.addComponent('render', {
    meshInstances: [new MeshInstance(poolRippleMesh, rippleMatA)],
    castShadows: false,
    receiveShadows: false,
  });
  rippleEntityA.setLocalPosition(wfX - dirX * 1.6, poolY + 0.055, wfZ - dirZ * 1.6);
  waterEntity.addChild(rippleEntityA);

  const rippleEntityB = new Entity('WaterfallPoolRippleB');
  rippleEntityB.addComponent('render', {
    meshInstances: [new MeshInstance(poolRippleMesh, rippleMatB)],
    castShadows: false,
    receiveShadows: false,
  });
  rippleEntityB.setLocalPosition(wfX - dirX * 1.6, poolY + 0.05, wfZ - dirZ * 1.6);
  waterEntity.addChild(rippleEntityB);

  const coreUv = new Vec2(0, 0);
  const coreOpUv = new Vec2(0, 0);
  const foamUv = new Vec2(0, 0);
  const foamOpUv = new Vec2(0, 0);
  const sprayUv = new Vec2(0, 0);
  const sprayOpUv = new Vec2(0, 0);
  const apronUv = new Vec2(0, 0);
  const downUv = new Vec2(0, 0);
  const tintCol = new Color(1, 1, 1, 1);

  let sprayTimer = 0;
  let lowQuality = false;

  return {
    cliffEntity,
    waterEntity,
    setLowQuality(low: boolean) {
      lowQuality = low;
      cliffMi.mesh = low ? cliffLoCore : cliffHiCore;
      bouldersMi.mesh = low ? bouldersLoMesh : bouldersHiMesh;
      sprayMi.visible = !low;
      downstreamMi.visible = !low;
      rippleEntityB.enabled = !low;
    },
    update(
      timeSec: number,
      dt: number,
      playerX: number,
      playerZ: number,
      particles?: ParticlePool,
      rainIntensity = 0,
      nightFactor = 0,
      fogColor?: Color,
    ) {
      const dist = Math.hypot(playerX - wfX, playerZ - wfZ);
      const inRange = dist <= 520;
      cliffEntity.enabled = inRange;
      waterEntity.enabled = inRange;
      if (!inRange) return;

      const rainBoost = clamp(rainIntensity, 0, 1);
      const mul = (lowQuality ? 0.65 : 1.0) * (1 + rainBoost * 0.62);
      // Rain swells the flow width subtly without mesh regeneration
      const widthSwelling = 1 + rainBoost * 0.16;
      coreMi.node.setLocalScale(1, 1, 1);
      waterEntity.setLocalScale(1, 1, 1);
      coreUv.set(0, -timeSec * 0.82 * mul);
      coreOpUv.set(0, -timeSec * 0.56 * mul);
      coreMat.diffuseMapOffset = coreUv;
      coreMat.opacityMapOffset = coreOpUv;
      coreMat.opacity = clamp(0.84 + rainBoost * 0.1, 0.78, 0.95);

      foamUv.set(Math.sin(timeSec * 0.35) * 0.04, -timeSec * 1.48 * mul * widthSwelling);
      foamOpUv.set(0, -timeSec * 1.15 * mul);
      foamMat.diffuseMapOffset = foamUv;
      foamMat.opacityMapOffset = foamOpUv;
      foamMat.opacity = clamp(0.76 + rainBoost * 0.16, 0.7, 0.93);

      // Faster lower-half accelerating spray
      sprayUv.set(Math.cos(timeSec * 0.5) * 0.05, -timeSec * 2.35 * mul);
      sprayOpUv.set(0, -timeSec * 1.95 * mul);
      sprayMat.diffuseMapOffset = sprayUv;
      sprayMat.opacityMapOffset = sprayOpUv;
      sprayMat.opacity = clamp(0.62 + rainBoost * 0.22, 0.55, 0.9);

      apronUv.set(Math.cos(timeSec * 0.48) * 0.15, Math.sin(timeSec * 0.52) * 0.15);
      apronMat.diffuseMapOffset = apronUv;

      // Drifting foam patches carried downstream from pool into river
      downUv.set(0, -timeSec * 0.42 * mul);
      downstreamMat.diffuseMapOffset = downUv;
      downstreamMat.opacity = clamp(0.42 + rainBoost * 0.22, 0.36, 0.68);

      // Moonlight & fog color modulation without costly StandardMaterial.update()
      const nightDim = 1 - clamp(nightFactor, 0, 1) * 0.58;
      if (fogColor) {
        tintCol.set(
          fogColor.r * 0.22 + nightDim * 0.78,
          fogColor.g * 0.24 + nightDim * 0.78,
          fogColor.b * 0.28 + nightDim * 0.82,
        );
      } else {
        tintCol.set(nightDim, nightDim, clamp(nightDim + nightFactor * 0.12, 0, 1));
      }
      coreMat.diffuse.copy(tintCol);
      foamMat.diffuse.copy(tintCol);
      sprayMat.diffuse.copy(tintCol);
      apronMat.diffuse.copy(tintCol);
      downstreamMat.diffuse.copy(tintCol);
      coreMat.emissiveIntensity = 0.04 * (1 - nightFactor * 0.85);
      foamMat.emissiveIntensity = 0.04 * (1 - nightFactor * 0.85);
      sprayMat.emissiveIntensity = 0.03 * (1 - nightFactor * 0.85);
      apronMat.emissiveIntensity = 0.04 * (1 - nightFactor * 0.85);

      const ripPhaseA = (timeSec * (0.32 + rainBoost * 0.16)) % 1;
      const ripRadA = 8.5 + ripPhaseA * (17.5 + rainBoost * 3.0);
      rippleEntityA.setLocalScale(ripRadA, 1, ripRadA);
      rippleMatA.opacity = (1 - ripPhaseA) * (0.46 + rainBoost * 0.16);

      if (!lowQuality) {
        const ripPhaseB = (ripPhaseA + 0.5) % 1;
        const ripRadB = 8.5 + ripPhaseB * (17.5 + rainBoost * 3.0);
        rippleEntityB.setLocalScale(ripRadB, 1, ripRadB);
        rippleMatB.opacity = (1 - ripPhaseB) * (0.4 + rainBoost * 0.14);
      }

      if (!particles || dist > 340) return;

      sprayTimer += dt;
      const interval = (lowQuality ? 0.22 : 0.075) / (1 + rainBoost * 0.65);
      if (sprayTimer < interval) return;
      sprayTimer = 0;

      // Plunge pool impact splashes radiating outward
      const sx = wfX - dirX * 2.6 + (Math.random() - 0.5) * 13.5;
      const sz = wfZ - dirZ * 2.6 + (Math.random() - 0.5) * 13.5;
      particles.emitSplash(
        sx,
        poolY + 0.34,
        sz,
        dirX * (1.4 + rainBoost * 0.8) + (Math.random() - 0.5) * 2.2,
        1.8 + Math.random() * 1.6,
        dirZ * (1.4 + rainBoost * 0.8) + (Math.random() - 0.5) * 2.2,
        0.58,
        1.1,
        0.42,
      );

      if (!lowQuality || Math.random() > 0.5) {
        // Low drifting mist cloud over boil
        particles.emitSplash(
          wfX + (Math.random() - 0.5) * 16,
          poolY + 0.65 + Math.random() * 1.3,
          wfZ + (Math.random() - 0.5) * 16,
          dirX * 0.8 + (Math.random() - 0.5) * 1.0,
          0.5 + Math.random() * 0.45,
          dirZ * 0.8 + (Math.random() - 0.5) * 1.0,
          1.45,
          2.9,
          0.18,
        );

        // Edge drops & spray breaking away mid-fall
        const midLat = (Math.random() - 0.5) * 9.5;
        particles.emitSplash(
          wfX - dirX * 4.5 + rightX * midLat,
          poolY + 6 + Math.random() * 14,
          wfZ - dirZ * 4.5 + rightZ * midLat,
          dirX * 1.4 + (Math.random() - 0.5) * 1.2,
          -1.8 - Math.random() * 1.5,
          dirZ * 1.4 + (Math.random() - 0.5) * 1.2,
          0.32,
          0.65,
          0.38,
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
      lowerSprayMesh.destroy();
      poolApronMesh.destroy();
      downstreamFoamMesh.destroy();
      cliffEntity.destroy();
      waterEntity.destroy();
    },
  };
}
