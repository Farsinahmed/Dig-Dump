import {
  ADDRESS_CLAMP_TO_EDGE,
  AppBase,
  CULLFACE_NONE,
  Color,
  CylinderGeometry,
  Entity,
  GraphicsDevice,
  Mesh,
  MeshInstance,
  PRIMITIVE_TRIANGLES,
  SphereGeometry,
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

function evalCliffWallAlong(lat: number, v: number): number {
  const maxLat = 50.0;
  const uNorm = clamp(lat / maxLat, -1, 1);
  const wingBlend = smoothstep(28, 50, Math.abs(lat));
  return -13.4 + uNorm * uNorm * 14.8 + (1 - v) * 4.1 * (1 - wingBlend * 0.65);
}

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

function evalCascadePoint(s: StreamDef, t: number): { fwd: number; y: number } {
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
 * deep under the ground/pool bed and folded seamlessly into the forested upper plateau.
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
): { mesh: Mesh; positions: Float32Array; indices: Uint32Array } {
  const NU = lowDetail ? 28 : 56;
  const NV_WALL = lowDetail ? 10 : 20;
  const NV_BACK = lowDetail ? 4 : 7;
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
      wingBlend * 5.2;

    for (let iv = 0; iv <= NV; iv++) {
      let wx: number;
      let wy: number;
      let wz: number;
      let crack = 0;
      let wet = 0;

      if (iv <= NV_WALL) {
        const v = iv / NV_WALL;
        const baseAlong = evalCliffWallAlong(lat, v);

        const ledge1 =
          Math.exp(-(((v - 0.36) / 0.105) ** 2)) * 2.25 * (0.72 + 0.28 * Math.cos(lat * 0.25));
        const ledge2 =
          Math.exp(-(((v - 0.69) / 0.095) ** 2)) * 1.8 * (0.72 + 0.28 * Math.sin(lat * 0.31));
        const overhang =
          Math.exp(-(((v - 0.88) / 0.08) ** 2)) * 0.85 * (1 - notchMask * 0.45);

        const sampleX = wfX + dirX * baseAlong + rightX * lat;
        const sampleZ = wfZ + dirZ * baseAlong + rightZ * lat;
        const sampleY = poolY - 5.2 + (ridgeHeight - (poolY - 5.2)) * v;

        const dispMacro = fbm3D(sampleX * 0.055, sampleY * 0.055, sampleZ * 0.055) * 2.65;
        const dispMed = fbm3D(sampleX * 0.16 + 4.1, sampleY * 0.16, sampleZ * 0.16 - 2.3) * 1.05;

        const c1 = Math.abs(fbm3D(sampleX * 0.13 + sampleY * 0.04, sampleY * 0.07, sampleZ * 0.13));
        const c2 = Math.abs(fbm3D(sampleX * 0.21 - 2.2, sampleY * 0.25 + sampleZ * 0.05, sampleZ * 0.2));
        crack = smoothstep(0.17, 0.02, Math.min(c1, c2 * 1.12));

        const disp =
          (dispMacro + dispMed + ledge1 + ledge2 + overhang - crack * 1.15) * (1 - wingBlend * 0.45);
        const lipNotchDip = v > 0.86 && absLat < 6.0 ? (v - 0.86) / 0.14 : 0;
        const finalAlong = baseAlong + disp * 0.82 - lipNotchDip * 1.35 * notchMask;
        const latWobble = lat + fbm3D(sampleX * 0.09, sampleY * 0.09, sampleZ * 0.09) * 1.35;

        wx = wfX + dirX * finalAlong + rightX * latWobble;
        wz = wfZ + dirZ * finalAlong + rightZ * latWobble;

        const terrainBase = terrain.sampleRawGroundHeight(wx, wz);
        const targetTopY =
          notchMask > 0.05
            ? Math.min(ridgeHeight, WATERFALL_LIP.surfaceY - 0.62 * notchMask)
            : Math.max(ridgeHeight, terrainBase + 1.8);
        // Anchor base deeply below grass/pool terrain so cliff walls never hover above ground
        const bottomAnchorY = Math.min(poolY - 5.8, terrainBase - 3.6);
        wy = bottomAnchorY + (targetTopY - bottomAnchorY) * v;
        if (iv === 0) wy = bottomAnchorY - 2.5;

        if (wingBlend > 0.01) {
          wy = wy * (1 - wingBlend * 0.88) + (terrainBase - 2.6) * (wingBlend * 0.88);
        }

        // Restrict wet sheen strictly to the narrow splash chute so flanking granite stays crisp grey
        const chuteProx = 1 - smoothstep(4.2, 8.8, absLat);
        const poolSplash = 1 - smoothstep(0.0, 0.18, v);
        wet = clamp(Math.max(chuteProx * (0.45 + 0.55 * v), poolSplash * 0.65 * (1 - wingBlend)), 0, 1);
      } else {
        const bFrac = (iv - NV_WALL) / NV_BACK;
        const backAlong = -14.0 + uNorm * uNorm * 11.4 - bFrac * 26.0;
        const latBack = lat * (1 + bFrac * 0.14);
        wx = wfX + dirX * backAlong + rightX * latBack;
        wz = wfZ + dirZ * backAlong + rightZ * latBack;
        const terrainY = terrain.sampleRawGroundHeight(wx, wz);
        const prevIdx = (iu * (NV + 1) + NV_WALL) * 3;
        const prevY = gridPos[prevIdx + 1];
        const buryOffset = bFrac * (notchMask > 0.25 ? 2.4 : 1.8);
        wy = prevY * (1 - bFrac) + (terrainY - buryOffset) * bFrac;
        crack = 0.22 * (1 - bFrac);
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

  const outPos: number[] = [];
  const outNorm: number[] = [];
  const outUv: number[] = [];
  const outCol: number[] = [];
  const outIdx: number[] = [];

  // Multiplicative sRGB vertex colors layered over rockTex (#E0E1DF) so granite matches boulders (#A7A8A6..#55585B)
  const cLight = new Color().fromString('#FFFFFF');
  const cMid = new Color().fromString('#E3E5E4');
  const cDark = new Color().fromString('#B5B9BC');
  const cMoss = new Color().fromString('#68A355');
  const cWet = new Color().fromString('#707E87');
  const cCrack = new Color().fromString('#52565B');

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
      r = r * 0.52 + cMid.r * 0.48;
      g = g * 0.52 + cMid.g * 0.48;
      b = b * 0.52 + cMid.b * 0.48;

      const crk = Math.max(avgCrack * 0.65, gridCrack[gi]);
      if (crk > 0.05) {
        const ck = clamp(crk * 0.72, 0, 0.74);
        r = r * (1 - ck) + cCrack.r * ck;
        g = g * (1 - ck) + cCrack.g * ck;
        b = b * (1 - ck) + cCrack.b * ck;
      }

      // Moss clings only to flatter upward shelves away from heavy splash
      const wetVal = clamp(Math.max(avgWet * 0.45, gridWet[gi]), 0, 1);
      const mossW = clamp((fn.y - 0.68) * 1.4, 0, 0.55) * (1 - wetVal * 0.85);
      if (mossW > 0.02) {
        r = r * (1 - mossW) + cMoss.r * mossW;
        g = g * (1 - mossW) + cMoss.g * mossW;
        b = b * (1 - mossW) + cMoss.b * mossW;
      }

      if (wetVal > 0.04) {
        const wk = wetVal * 0.55;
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
      // Outward (+dir / +up) winding: (c - a) x (b - a) = (+up) x (+right) = +dir!
      emitTri(a, c, b);
      emitTri(b, c, d);
    }
  }

  const partMesh = new Mesh(device);
  const posArr = new Float32Array(outPos);
  const idxArr = new Uint32Array(outIdx);
  partMesh.setPositions(posArr);
  partMesh.setNormals(new Float32Array(outNorm));
  partMesh.setUvs(0, new Float32Array(outUv));
  partMesh.setColors32(new Uint8Array(outCol));
  partMesh.setIndices(idxArr);
  partMesh.update(PRIMITIVE_TRIANGLES);
  return { mesh: partMesh, positions: posArr, indices: idxArr };
}

/**
 * High-subdivision curved 3D cascade ribbon (`SEGS_V=36`, `COLS_U=10`) with smooth vertex
 * alpha feathering across lateral shoulders (`0 -> alpha -> 0`) so there are zero sawtooth
 * triangle borders, zero muddy overlap artifacts, and crisp directional speed buildup.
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
  maxAlpha: number,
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

  const SEGS_V = 36;
  const COLS_U = 10;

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
      const halfW = centerW * 0.5;

      const tNext = Math.min(1, t + 0.015);
      const nxt = evalCascadePoint(s, tNext);
      const tanY = nxt.y - y;
      const tanFwd = Math.max(0.02, nxt.fwd - fwd);
      const invL = 1 / Math.hypot(tanY, tanFwd);
      const nOut = -tanY * invL;
      const nUp = tanFwd * invL;

      const vCoord = (t * 0.25 + t * t * 1.95) * 2.5 + s.uvShift;
      // Softly dissolve bottom 12% of cascade directly into the churning plunge-pool boil with zero hard line
      const verticalFade =
        (t0 > 0.05 ? smoothstep(t0, t0 + 0.16, t) : 1.0) * (1 - smoothstep(0.88, 1.0, t) * 0.85);

      for (let iu = 0; iu <= COLS_U; iu++) {
        const uFrac = iu / COLS_U;
        const uNorm = uFrac * 2 - 1;
        const edgeWrap = Math.pow(Math.max(0, 1 - uNorm * uNorm), 0.75);
        const sideThickness = s.archDepth * (0.3 + t * 0.7);
        const depthOffset = outwardOffset + (edgeWrap - 0.65) * sideThickness;
        const wOffset = uNorm * halfW;

        const wx = wfX + dirX * (fwd + depthOffset) + rightX * (latCenter + wOffset);
        const wz = wfZ + dirZ * (fwd + depthOffset) + rightZ * (latCenter + wOffset);

        const nx = dirX * nOut * edgeWrap + rightX * uNorm * 0.58;
        const ny = nUp * edgeWrap;
        const nz = dirZ * nOut * edgeWrap + rightZ * uNorm * 0.58;
        const nLen = Math.hypot(nx, ny, nz) || 1;

        // Smooth bell alpha laterally (`0` at outer edge -> `maxAlpha` in stream core)
        const latAlpha = Math.pow(Math.sin(clamp(uFrac, 0, 1) * Math.PI), 0.68);
        const aByte = Math.round(clamp(maxAlpha * latAlpha * verticalFade, 0, 1) * 255);

        pos.push(wx, y, wz);
        norm.push(nx / nLen, ny / nLen, nz / nLen);
        uv.push(uFrac, vCoord);
        col.push(cR, cG, cB, aByte);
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
 * 3D churning white foam boil collar right at the waterfall strike base (`r = 0..17m`),
 * rising up into frothy splash crests so the cascade crashes convincingly into the pool
 * instead of cutting off along a flat horizontal line.
 */
function buildChurningPoolBoilMesh(
  device: GraphicsDevice,
  poolX: number,
  poolY: number,
  poolZ: number,
  dirX: number,
  dirZ: number,
): Mesh {
  const pos: number[] = [];
  const norm: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];

  const RINGS = 5;
  const SEGS = 36;
  const radii = [2.4, 5.4, 9.4, 13.8, 18.5];
  const ringHeights = [1.18, 0.88, 0.52, 0.22, 0.04];
  const ringAlphas = [252, 240, 200, 125, 0];

  pos.push(poolX, poolY + 1.32, poolZ);
  norm.push(0, 1, 0);
  uv.push(0.5, 0.5);
  col.push(252, 254, 255, 252);

  for (let r = 0; r < RINGS; r++) {
    for (let s = 0; s < SEGS; s++) {
      const ang = (s / SEGS) * Math.PI * 2;
      const forwardBias = 1 + (Math.cos(ang) * dirX + Math.sin(ang) * dirZ) * 0.18;
      const lobe = 1 + 0.12 * Math.sin(ang * 5 + r * 1.4) + 0.07 * Math.cos(ang * 8 - r);
      const rr = radii[r] * lobe * forwardBias;
      const lx = Math.cos(ang) * rr;
      const lz = Math.sin(ang) * rr;
      const wave = 0.08 * Math.sin(ang * 7 + r * 2.1);
      const y = poolY + Math.max(0.03, ringHeights[r] + wave);
      pos.push(poolX + lx, y, poolZ + lz);
      norm.push(0, 1, 0);
      uv.push(0.5 + lx / 38, 0.5 + lz / 38);
      col.push(244, 251, 254, ringAlphas[r]);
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
    const y = water.surfaceY + 0.05;
    const halfW = clamp(10.5 - f * 6.2, 3.2, 10.5);
    const vCoord = f * 3.0;

    for (let j = 0; j < 3; j++) {
      const uFrac = j === 0 ? 0.0 : j === 1 ? 0.5 : 1.0;
      const lat = (j - 1) * halfW;
      pos.push(sx + rightX * lat, y, sz + rightZ * lat);
      norm.push(0, 1, 0);
      uv.push(uFrac, vCoord);
      const centerAlpha = j === 1 ? 1 : 0;
      const fade = Math.round(clamp(Math.pow(1 - f, 1.35) * centerAlpha, 0, 1) * 145);
      col.push(238, 250, 254, fade);
    }
  }

  for (let i = 0; i < STEPS; i++) {
    const a = i * 3;
    idx.push(a, a + 1, a + 3, a + 1, a + 4, a + 3);
    idx.push(a + 1, a + 2, a + 4, a + 2, a + 5, a + 4);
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
  const SEGS = 36;
  const radii = [0.76, 0.89, 1.02];
  const alphas = [0, 225, 0];

  for (let s = 0; s < SEGS; s++) {
    const a = (s / SEGS) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    for (let k = 0; k < 3; k++) {
      pos.push(ca * radii[k], 0, sa * radii[k]);
      norm.push(0, 1, 0);
      uv.push(k * 0.5, (s / SEGS) * 4);
      col.push(242, 251, 254, alphas[k]);
    }
  }
  for (let s = 0; s < SEGS; s++) {
    const next = (s + 1) % SEGS;
    const i0 = s * 3;
    const i1 = next * 3;
    idx.push(i0, i1, i0 + 1, i1, i1 + 1, i0 + 1);
    idx.push(i0 + 1, i1 + 1, i0 + 2, i1 + 1, i1 + 2, i0 + 2);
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
  collision.registerSurfacePatch('wf-cliff', cliffHiCore.positions, cliffHiCore.indices);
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

  // Every wall, ledge, lip, and pool boulder is explicitly anchored to cliffWallAlong or terrain ground
  const buildMergedBoulders = (lowDetail: boolean): GeometryPart[] => {
    const parts: GeometryPart[] = [];
    // Mode: 'ground' | 'lip' | 'wall'
    type PlacementMode = 'ground' | 'lip' | 'wall';
    const specs: Array<{
      along?: number;
      vFrac?: number;
      lat: number;
      sx: number;
      sy: number;
      sz: number;
      kind: RockShapeKind;
      addCol: boolean;
      mode: PlacementMode;
    }> = [
      // Upper river rapid stones grounded in upper channel
      { along: -28.0, lat: -2.0, sx: 1.3, sy: 0.95, sz: 1.2, kind: 'weatheredBoulder', addCol: true, mode: 'lip' },
      { along: -22.5, lat: 2.1, sx: 1.2, sy: 0.85, sz: 1.15, kind: 'blockyBoulder', addCol: true, mode: 'lip' },
      { along: -18.6, lat: -0.6, sx: 1.05, sy: 0.78, sz: 1.0, kind: 'weatheredBoulder', addCol: true, mode: 'lip' },
      // Lip splitter boulders right on cliff sill dividing the overflowing streams
      { along: -13.6, lat: -2.85, sx: 1.45, sy: 1.1, sz: 1.3, kind: 'tallColumn', addCol: true, mode: 'lip' },
      { along: -13.3, lat: 2.65, sx: 1.35, sy: 1.0, sz: 1.25, kind: 'blockyBoulder', addCol: true, mode: 'lip' },
      { along: -12.9, lat: -5.2, sx: 1.25, sy: 0.95, sz: 1.15, kind: 'sharpChunk', addCol: true, mode: 'lip' },
      // Mid-cliff solid blocky ledge outcrops embedded deeply into granite wall (no paper-thin shelves)
      { vFrac: 0.42, lat: -5.4, sx: 1.75, sy: 1.7, sz: 1.65, kind: 'blockyBoulder', addCol: true, mode: 'wall' },
      { vFrac: 0.38, lat: 5.1, sx: 1.65, sy: 1.6, sz: 1.6, kind: 'blockyBoulder', addCol: true, mode: 'wall' },
      { vFrac: 0.54, lat: -13.0, sx: 3.1, sy: 2.5, sz: 2.7, kind: 'tallColumn', addCol: true, mode: 'wall' },
      { vFrac: 0.52, lat: 13.4, sx: 3.0, sy: 2.4, sz: 2.6, kind: 'blockyBoulder', addCol: true, mode: 'wall' },
      { vFrac: 0.35, lat: -21.5, sx: 3.4, sy: 2.6, sz: 2.8, kind: 'stackedSlabs', addCol: true, mode: 'wall' },
      { vFrac: 0.35, lat: 22.0, sx: 3.3, sy: 2.5, sz: 2.7, kind: 'stackedSlabs', addCol: true, mode: 'wall' },
      // Cliff foot & pool shoreline boulders seated deeply into pool bed / banks
      { along: -6.8, lat: -14.0, sx: 2.45, sy: 1.8, sz: 2.2, kind: 'weatheredBoulder', addCol: true, mode: 'ground' },
      { along: 2.6, lat: -18.5, sx: 2.65, sy: 1.9, sz: 2.3, kind: 'weatheredBoulder', addCol: true, mode: 'ground' },
      { along: -5.4, lat: 15.0, sx: 2.45, sy: 1.75, sz: 2.2, kind: 'weatheredBoulder', addCol: true, mode: 'ground' },
      { along: 3.8, lat: 18.4, sx: 2.3, sy: 1.65, sz: 2.1, kind: 'weatheredBoulder', addCol: true, mode: 'ground' },
      { along: 11.4, lat: -19.0, sx: 2.2, sy: 1.45, sz: 2.0, kind: 'blockyBoulder', addCol: true, mode: 'ground' },
      { along: 12.2, lat: 19.0, sx: 2.1, sy: 1.5, sz: 1.95, kind: 'weatheredBoulder', addCol: true, mode: 'ground' },
      { along: -8.5, lat: -1.2, sx: 2.0, sy: 1.55, sz: 1.9, kind: 'weatheredBoulder', addCol: true, mode: 'ground' },
      { along: -10.0, lat: 6.2, sx: 1.95, sy: 1.75, sz: 1.85, kind: 'weatheredBoulder', addCol: true, mode: 'ground' },
      { along: 22.5, lat: -14.8, sx: 1.8, sy: 1.15, sz: 1.7, kind: 'weatheredBoulder', addCol: true, mode: 'ground' },
      { along: 28.0, lat: 14.5, sx: 1.7, sy: 1.1, sz: 1.6, kind: 'weatheredBoulder', addCol: true, mode: 'ground' },
    ];

    for (let i = 0; i < specs.length; i++) {
      const sp = specs[i];
      let along: number;
      let gy: number;
      if (sp.mode === 'wall') {
        const vf = sp.vFrac ?? 0.5;
        along = evalCliffWallAlong(sp.lat, vf) - Math.max(0.85, sp.sz * 0.45);
        gy = poolY - 1.0 + (topY - poolY) * vf;
      } else {
        along = sp.along ?? 0;
        const wxTmp = wfX + dirX * along + rightX * sp.lat;
        const wzTmp = wfZ + dirZ * along + rightZ * sp.lat;
        const th = terrain.sampleRawGroundHeight(wxTmp, wzTmp);
        gy =
          sp.mode === 'lip'
            ? Math.max(WATERFALL_LIP.surfaceY - 0.9, th - 0.45)
            : Math.max(poolY - 1.45, th - sp.sy * 0.32);
      }

      const wx = wfX + dirX * along + rightX * sp.lat;
      const wz = wfZ + dirZ * along + rightZ * sp.lat;
      const yaw = ((7700 + i * 31) * 41) % 360;
      const built = buildFracturedRockGeometry({
        kind: sp.kind,
        seed: 7700 + i * 31,
        scaleX: sp.sx,
        scaleY: sp.sy,
        scaleZ: sp.sz,
        mossAmount: sp.mode === 'lip' ? 0.35 : 0.22,
        wetAmount: sp.mode === 'wall' ? 0.55 : 0.85,
        crackAmount: 0.78,
        detailLevel: lowDetail ? 'low' : 'high',
      });
      parts.push({ geometry: built.geometry, transform: trsMatrix(wx, gy, wz, 0, yaw, 0) });
      if (!lowDetail && sp.addCol) {
        const rockId = `wf-rock-${i}`;
        collision.addStaticObstacle(
          CollisionWorld.createRockObbObstacle(
            rockId,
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
            sp.mode === 'lip' && sp.kind !== 'tallColumn',
          ),
        );
        collision.registerVisualRock({
          id: rockId,
          source: 'waterfall',
          x: wx,
          y: gy,
          z: wz,
          height: built.height,
        });
      }
    }
    return parts;
  };

  const bouldersHiMesh = mergeGeometries(device, buildMergedBoulders(false), true);
  const bouldersLoMesh = mergeGeometries(device, buildMergedBoulders(true), true);

  for (let i = 0; i < 18; i++) {
    const uNorm = -1 + (i / 17) * 2;
    const lat = uNorm * 34;
    const along = -13.6 + uNorm * uNorm * 12.2 - 1.2;
    const bx = wfX + dirX * along + rightX * lat;
    const bz = wfZ + dirZ * along + rightZ * lat;
    const flankFade = 1 - smoothstep(0.65, 1.0, Math.abs(uNorm));
    collision.addStaticObstacle({
      id: `wf-wall-block-${i}`,
      kind: 'circle',
      x: bx,
      z: bz,
      radius: 3.4,
      minY: poolY - 3.5,
      maxY: poolY + 4 + (topY - poolY - 4.2) * flankFade,
    });
  }

  const hasApp = Boolean(AppBase.getApplication());
  const cliffMi = new MeshInstance(cliffHiCore.mesh, rockMat);
  const bouldersMi = new MeshInstance(bouldersHiMesh, rockMat);
  const cliffEntity = new Entity('WaterfallCliffRocks');
  if (hasApp) {
    cliffEntity.addComponent('render', {
      meshInstances: [cliffMi, bouldersMi],
      castShadows: false,
      receiveShadows: true,
    });
  }

  // Highland organic rounded pine clusters behind the gorge cliff (zero harsh pyramid cones)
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
    [-36, -38, 1.24],
    [-52, -46, 1.3],
    [-86, -18, 1.3],
    [-88, 18, 1.28],
  ];
  for (let i = 0; i < crestSpecs.length; i++) {
    const [along, lat, sc] = crestSpecs[i];
    const tx = wfX + dirX * along + rightX * lat;
    const tz = wfZ + dirZ * along + rightZ * lat;
    const ty = terrain.sampleRawGroundHeight(tx, tz) - 0.2;
    crestTreeParts.push(
      {
        geometry: new CylinderGeometry({ radius: 0.3 * sc, height: 3.4 * sc, capSegments: 6 }),
        transform: trsMatrix(tx, ty + 1.6 * sc, tz),
        colorHex: '#684429',
      },
      {
        geometry: new SphereGeometry({ radius: 2.1 * sc, latitudeBands: 4, longitudeBands: 6 }),
        transform: trsMatrix(tx, ty + 4.2 * sc, tz, 8 * (i % 3), i * 37, 0),
        colorHex: '#2F7434',
      },
      {
        geometry: new SphereGeometry({ radius: 1.55 * sc, latitudeBands: 4, longitudeBands: 6 }),
        transform: trsMatrix(tx + 0.5 * sc, ty + 5.7 * sc, tz - 0.4 * sc, -6, i * 51, 0),
        colorHex: '#3E8A3F',
      },
    );
  }
  const crestTreeEntity = new Entity('HighlandCrestTrees');
  if (hasApp) {
    crestTreeEntity.addComponent('render', {
      meshInstances: [
        new MeshInstance(
          mergeGeometries(device, crestTreeParts, true),
          materials.getToonMaterial({
            color: '#FFFFFF',
            flatShading: true,
            vertexColors: true,
            keyTag: 'wf-crest-trees-v2',
          }),
        ),
      ],
      castShadows: false,
      receiveShadows: true,
    });
  }
  cliffEntity.addChild(crestTreeEntity);

  // 2. Smooth 3D Volumetric Multi-Stream Cascade with Vertex Alpha Feathering
  const streams: StreamDef[] = [
    {
      lateralOffset: 0.0,
      startAlong: -16.8,
      dropDist: 14.8,
      topWidth: 8.6,
      botWidth: 12.6,
      startY: WATERFALL_LIP.surfaceY + 0.01,
      endY: poolY - 0.6,
      stepBumpT: 0.48,
      lateralDrift: 0.25,
      uvShift: 0.0,
      archDepth: 1.55,
    },
    {
      lateralOffset: -3.9,
      startAlong: -15.4,
      dropDist: 13.8,
      topWidth: 2.4,
      botWidth: 4.5,
      startY: WATERFALL_LIP.surfaceY - 0.2,
      endY: poolY - 0.5,
      stepBumpT: 0.39,
      lateralDrift: -2.0,
      uvShift: 0.33,
      archDepth: 0.92,
    },
    {
      lateralOffset: 3.8,
      startAlong: -15.4,
      dropDist: 13.9,
      topWidth: 2.3,
      botWidth: 4.3,
      startY: WATERFALL_LIP.surfaceY - 0.24,
      endY: poolY - 0.5,
      stepBumpT: 0.61,
      lateralDrift: 1.9,
      uvShift: 0.67,
      archDepth: 0.9,
    },
    {
      lateralOffset: -6.1,
      startAlong: -14.0,
      dropDist: 12.6,
      topWidth: 1.5,
      botWidth: 3.0,
      startY: WATERFALL_LIP.surfaceY - 1.5,
      endY: poolY - 0.45,
      stepBumpT: 0.55,
      lateralDrift: -1.2,
      uvShift: 0.89,
      archDepth: 0.72,
    },
  ];

  const lowerSprayStreams: StreamDef[] = streams.map((s) => ({
    ...s,
    tStart: 0.44,
    botWidth: s.botWidth * 1.16,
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
    '#7EE5F5',
    1.0,
    0.0,
    0.96,
  );
  const foamVeilMesh = buildVolumetricCascadeMesh(
    device,
    streams,
    wfX,
    wfZ,
    dirX,
    dirZ,
    '#FFFFFF',
    0.97,
    0.3,
    0.96,
  );
  const lowerSprayMesh = buildVolumetricCascadeMesh(
    device,
    lowerSprayStreams,
    wfX,
    wfZ,
    dirX,
    dirZ,
    '#FFFFFF',
    1.08,
    0.58,
    0.88,
  );
  // Center frothy boil directly on the cascade landing arc (`along = +0.1`)
  const poolBoilMesh = buildChurningPoolBoilMesh(
    device,
    wfX + dirX * 0.1,
    poolY,
    wfZ + dirZ * 0.1,
    dirX,
    dirZ,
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
    emissive: '#58CCE4',
    emissiveIntensity: 0.22,
    diffuseMap: textures?.waterTex,
    tiling: [1.3, 1.4],
    gloss: 0.85,
    opacity: 0.95,
    depthWrite: false,
    keyTag: textures ? 'wf-smooth-core-v5' : 'wf-smooth-core-plain-v5',
  });
  coreMat.cull = CULLFACE_NONE;
  coreMat.update();

  const foamMat = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    emissive: '#FFFFFF',
    emissiveIntensity: 0.24,
    diffuseMap: textures?.waterfallFoamTex ?? textures?.waterTex,
    tiling: [1.4, 2.0],
    opacity: 0.94,
    depthWrite: false,
    keyTag: textures ? 'wf-smooth-foam-v5' : 'wf-smooth-foam-plain-v5',
  });
  foamMat.cull = CULLFACE_NONE;
  foamMat.update();

  const sprayMat = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    emissive: '#FFFFFF',
    emissiveIntensity: 0.2,
    diffuseMap: textures?.waterfallFoamTex ?? textures?.waterTex,
    tiling: [1.8, 2.4],
    opacity: 0.88,
    depthWrite: false,
    keyTag: textures ? 'wf-smooth-spray-v5' : 'wf-smooth-spray-plain-v5',
  });
  sprayMat.cull = CULLFACE_NONE;
  sprayMat.update();

  const boilMat = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    emissive: '#FFFFFF',
    emissiveIntensity: 0.2,
    diffuseMap: textures?.waterfallFoamTex ?? textures?.waterTex,
    tiling: [2.2, 2.2],
    opacity: 0.96,
    depthWrite: false,
    keyTag: textures ? 'wf-boil-v5' : 'wf-boil-plain-v5',
  });
  boilMat.cull = CULLFACE_NONE;
  boilMat.update();

  const downstreamMat = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    diffuseMap: textures?.waterfallFoamTex ?? textures?.waterTex,
    tiling: [1.4, 2.4],
    opacity: 0.34,
    depthWrite: false,
    keyTag: textures ? 'wf-downstream-foam-v5' : 'wf-downstream-foam-plain-v5',
  });
  downstreamMat.cull = CULLFACE_NONE;
  downstreamMat.update();

  const rippleMatA = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    emissive: '#B6E3EF',
    emissiveIntensity: 0.03,
    opacity: 0.62,
    depthWrite: false,
    keyTag: 'wf-ripple-v3-a',
  });
  rippleMatA.cull = CULLFACE_NONE;
  rippleMatA.update();

  const rippleMatB = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    emissive: '#B6E3EF',
    emissiveIntensity: 0.03,
    opacity: 0.52,
    depthWrite: false,
    keyTag: 'wf-ripple-v3-b',
  });
  rippleMatB.cull = CULLFACE_NONE;
  rippleMatB.update();

  const coreMi = new MeshInstance(coreMesh, coreMat);
  const foamMi = new MeshInstance(foamVeilMesh, foamMat);
  const sprayMi = new MeshInstance(lowerSprayMesh, sprayMat);
  const boilMi = new MeshInstance(poolBoilMesh, boilMat);
  const downstreamMi = new MeshInstance(downstreamFoamMesh, downstreamMat);

  const waterEntity = new Entity('ForestWaterfall');
  const rippleEntityA = new Entity('WaterfallPoolRippleA');
  const rippleEntityB = new Entity('WaterfallPoolRippleB');
  if (hasApp) {
    waterEntity.addComponent('render', {
      meshInstances: [coreMi, foamMi, sprayMi, boilMi, downstreamMi],
      castShadows: false,
      receiveShadows: false,
    });
    rippleEntityA.addComponent('render', {
      meshInstances: [new MeshInstance(poolRippleMesh, rippleMatA)],
      castShadows: false,
      receiveShadows: false,
    });
    rippleEntityB.addComponent('render', {
      meshInstances: [new MeshInstance(poolRippleMesh, rippleMatB)],
      castShadows: false,
      receiveShadows: false,
    });
  }
  rippleEntityA.setLocalPosition(wfX - dirX * 1.8, poolY + 0.07, wfZ - dirZ * 1.8);
  waterEntity.addChild(rippleEntityA);
  rippleEntityB.setLocalPosition(wfX - dirX * 1.8, poolY + 0.065, wfZ - dirZ * 1.8);
  waterEntity.addChild(rippleEntityB);

  const coreUv = new Vec2(0, 0);
  const foamUv = new Vec2(0, 0);
  const sprayUv = new Vec2(0, 0);
  const boilUv = new Vec2(0, 0);
  const downUv = new Vec2(0, 0);
  const coreTint = new Color(1, 1, 1, 1);
  const foamTint = new Color(1, 1, 1, 1);

  let sprayTimer = 0;
  let lowQuality = false;

  return {
    cliffEntity,
    waterEntity,
    setLowQuality(low: boolean) {
      lowQuality = low;
      cliffMi.mesh = low ? cliffLoCore.mesh : cliffHiCore.mesh;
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
      const mul = (lowQuality ? 0.65 : 1.0) * (1 + rainBoost * 0.65);

      coreUv.set(0, -timeSec * 0.85 * mul);
      coreMat.diffuseMapOffset = coreUv;
      coreMat.opacity = clamp(0.9 + rainBoost * 0.06, 0.84, 0.97);

      foamUv.set(Math.sin(timeSec * 0.32) * 0.03, -timeSec * 1.52 * mul);
      foamMat.diffuseMapOffset = foamUv;
      foamMat.opacity = clamp(0.84 + rainBoost * 0.1, 0.78, 0.96);

      sprayUv.set(Math.cos(timeSec * 0.45) * 0.04, -timeSec * 2.4 * mul);
      sprayMat.diffuseMapOffset = sprayUv;
      sprayMat.opacity = clamp(0.7 + rainBoost * 0.18, 0.64, 0.92);

      boilUv.set(Math.cos(timeSec * 0.55) * 0.14, Math.sin(timeSec * 0.55) * 0.14);
      boilMat.diffuseMapOffset = boilUv;

      downUv.set(0, -timeSec * 0.45 * mul);
      downstreamMat.diffuseMapOffset = downUv;
      downstreamMat.opacity = clamp(0.3 + rainBoost * 0.16, 0.24, 0.48);

      // Strong realistic day -> moonlit-night & morning-fog shading without glowing neon cyan at midnight
      const nf = clamp(nightFactor, 0, 1);
      const dayLit = 1 - nf * 0.72;
      const foamLit = 1 - nf * 0.62;
      if (fogColor) {
        coreTint.set(
          dayLit * 0.8 + fogColor.r * 0.2,
          dayLit * 0.82 + fogColor.g * 0.2,
          clamp(dayLit * 0.86 + fogColor.b * 0.22 + nf * 0.05, 0, 1),
        );
        foamTint.set(
          foamLit * 0.82 + fogColor.r * 0.18,
          foamLit * 0.84 + fogColor.g * 0.18,
          clamp(foamLit * 0.88 + fogColor.b * 0.2 + nf * 0.06, 0, 1),
        );
      } else {
        coreTint.set(dayLit, dayLit * 1.02, clamp(dayLit + nf * 0.08, 0, 1));
        foamTint.set(foamLit, foamLit * 1.02, clamp(foamLit + nf * 0.08, 0, 1));
      }
      coreMat.diffuse.copy(coreTint);
      foamMat.diffuse.copy(foamTint);
      sprayMat.diffuse.copy(foamTint);
      boilMat.diffuse.copy(foamTint);
      downstreamMat.diffuse.copy(foamTint);
      rippleMatA.diffuse.copy(foamTint);
      rippleMatB.diffuse.copy(foamTint);

      const emScale = Math.pow(1 - nf, 2.2);
      coreMat.emissiveIntensity = 0.22 * emScale;
      foamMat.emissiveIntensity = 0.24 * emScale;
      sprayMat.emissiveIntensity = 0.2 * emScale;
      boilMat.emissiveIntensity = 0.2 * emScale;
      rippleMatA.emissiveIntensity = 0.08 * emScale;
      rippleMatB.emissiveIntensity = 0.08 * emScale;

      const ripPhaseA = (timeSec * (0.34 + rainBoost * 0.16)) % 1;
      const ripRadA = 9.0 + ripPhaseA * (17.0 + rainBoost * 3.0);
      rippleEntityA.setLocalScale(ripRadA, 1, ripRadA);
      rippleMatA.opacity = (1 - ripPhaseA) * (0.58 + rainBoost * 0.16);

      if (!lowQuality) {
        const ripPhaseB = (ripPhaseA + 0.5) % 1;
        const ripRadB = 9.0 + ripPhaseB * (17.0 + rainBoost * 3.0);
        rippleEntityB.setLocalScale(ripRadB, 1, ripRadB);
        rippleMatB.opacity = (1 - ripPhaseB) * (0.52 + rainBoost * 0.14);
      }

      if (!particles || dist > 340) return;

      sprayTimer += dt;
      const interval = (lowQuality ? 0.16 : 0.045) / (1 + rainBoost * 0.65);
      if (sprayTimer < interval) return;
      sprayTimer = 0;

      // Dense churning plunge pool splashes radiating away from impact boil
      for (let k = 0; k < (lowQuality ? 1 : 2); k++) {
        const sx = wfX - dirX * 2.2 + (Math.random() - 0.5) * 12.5;
        const sz = wfZ - dirZ * 2.2 + (Math.random() - 0.5) * 12.5;
        particles.emitSplash(
          sx,
          poolY + 0.45,
          sz,
          dirX * (1.6 + rainBoost * 0.9) + (Math.random() - 0.5) * 2.8,
          2.1 + Math.random() * 1.9,
          dirZ * (1.6 + rainBoost * 0.9) + (Math.random() - 0.5) * 2.8,
          0.65,
          1.35,
          0.48,
        );
      }

      if (!lowQuality || Math.random() > 0.5) {
        // Low drifting mist cloud over boil
        particles.emitSplash(
          wfX + (Math.random() - 0.5) * 16,
          poolY + 0.7 + Math.random() * 1.5,
          wfZ + (Math.random() - 0.5) * 16,
          dirX * 0.9 + (Math.random() - 0.5) * 1.2,
          0.55 + Math.random() * 0.45,
          dirZ * 0.9 + (Math.random() - 0.5) * 1.2,
          1.6,
          3.4,
          0.22,
        );

        // Edge drops & spray breaking away mid-fall
        const midLat = (Math.random() - 0.5) * 9.5;
        particles.emitSplash(
          wfX - dirX * 4.5 + rightX * midLat,
          poolY + 6 + Math.random() * 14,
          wfZ - dirZ * 4.5 + rightZ * midLat,
          dirX * 1.5 + (Math.random() - 0.5) * 1.2,
          -1.8 - Math.random() * 1.5,
          dirZ * 1.5 + (Math.random() - 0.5) * 1.2,
          0.35,
          0.75,
          0.42,
        );
      }
    },
    destroy() {
      cliffHiCore.mesh.destroy();
      cliffLoCore.mesh.destroy();
      bouldersHiMesh.destroy();
      bouldersLoMesh.destroy();
      poolRippleMesh.destroy();
      coreMesh.destroy();
      foamVeilMesh.destroy();
      lowerSprayMesh.destroy();
      poolBoilMesh.destroy();
      downstreamFoamMesh.destroy();
      cliffEntity.destroy();
      waterEntity.destroy();
    },
  };
}
