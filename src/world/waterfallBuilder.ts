import {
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
} from 'playcanvas';
import type { ToonMaterialFactory } from '../core/toonMaterial';
import type { ProceduralTextureBank } from '../core/textureAtlas';
import { mergeGeometries, trsMatrix, type GeometryPart } from '../core/geometryBuilder';
import type { ParticlePool } from '../core/particlePool';
import { CollisionWorld } from './collisionWorld';
import { WATERFALL_POS, type ForestTerrain } from './forestTerrain';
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
  /** Lateral offset perpendicular to flow direction (positive = right looking downstream). */
  lateralOffset: number;
  /** Forward push distance from upper lip into plunge pool. */
  dropDist: number;
  /** Starting width at overflow lip & bottom width hitting plunge pool. */
  topWidth: number;
  botWidth: number;
  /** Elevation start & end around cliff. */
  startY: number;
  endY: number;
  /** Rock step deflects stream outward at these fractions [0..1]. */
  stepBumpT?: number;
  /** Lateral drift curvature while splitting around rocks. */
  lateralDrift: number;
  /** UV phase shift so side streams don't scroll in unison. */
  uvShift: number;
}

/**
 * Generates multi-segment accelerating parabolic cascade ribbons with wavy ragged edges,
 * ledge deflection bumps, and non-linear `t^1.55` vertical UV acceleration.
 */
function buildAcceleratingCascadeRibbonMesh(
  device: GraphicsDevice,
  streams: readonly StreamDef[],
  lipWorldX: number,
  lipWorldZ: number,
  dirX: number,
  dirZ: number,
  colTintHex: string,
  widthScale: number,
  alphaEdge: number,
  alphaCore: number,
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

  const SEGS_V = 16;
  const COLS_U = 4; // 5 vertices across width -> soft ragged edges & slight cross-section arch

  for (const s of streams) {
    const baseV = pos.length / 3;
    const dropH = s.startY - s.endY;

    for (let iv = 0; iv <= SEGS_V; iv++) {
      const t = iv / SEGS_V;
      // Smooth gravity curve: gently arches out from overflow lip then accelerates cleanly downward
      const fwd = t * s.dropDist * 0.72 + Math.sin(t * Math.PI * 0.65) * 2.1;
      let y = s.startY - dropH * (t * 0.16 + t * t * 0.84);
      let extraPush = 0;
      if (s.stepBumpT !== undefined) {
        const ledgeDist = Math.exp(-(((t - s.stepBumpT) / 0.12) ** 2));
        y += ledgeDist * 0.85;
        extraPush += ledgeDist * 1.45;
      }

      const latCenter = s.lateralOffset + Math.sin(t * Math.PI * 0.85) * s.lateralDrift;
      const spreadT = Math.pow(t, 0.82);
      const centerW = (s.topWidth + (s.botWidth - s.topWidth) * spreadT) * widthScale;
      const ragged = 1 + Math.sin(t * 13 + s.uvShift * 6.7) * 0.09 + Math.cos(t * 7 + s.uvShift * 4.1) * 0.06;
      const halfW = centerW * 0.5 * ragged;

      // Tangent along gravity trajectory for natural lit water normal
      const dtStep = 0.02;
      const tNext = Math.min(1, t + dtStep);
      const fwdNext = tNext * s.dropDist * 0.72 + Math.sin(tNext * Math.PI * 0.65) * 2.1;
      const yNext = s.startY - dropH * (tNext * 0.16 + tNext * tNext * 0.84);
      const tanY = yNext - y;
      const tanFwd = Math.max(0.02, fwdNext - fwd);
      const invL = 1 / Math.hypot(tanY, tanFwd);
      const nOut = -tanY * invL;
      const nUp = tanFwd * invL;

      const nx = dirX * nOut;
      const ny = nUp;
      const nz = dirZ * nOut;

      // Non-repeating vertical UV acceleration + top/bottom edge opacity taper
      const vCoord = (t * 0.35 + t * t * 1.35) * 2.3 + s.uvShift;
      const endTaper = (1 - Math.max(0, (t - 0.84) / 0.16) * 0.45) * (t < 0.05 ? 0.5 + (t / 0.05) * 0.5 : 1);

      for (let iu = 0; iu <= COLS_U; iu++) {
        const uNorm = (iu / COLS_U) * 2 - 1; // [-1 .. +1]
        const edgeFade = Math.pow(Math.max(0, 1 - uNorm * uNorm), 1.35);
        const archOut = edgeFade * (0.38 + t * 0.35);
        const wOffset = uNorm * halfW;

        const wx = lipWorldX + dirX * (fwd + extraPush + archOut) + rightX * (latCenter + wOffset);
        const wz = lipWorldZ + dirZ * (fwd + extraPush + archOut) + rightZ * (latCenter + wOffset);

        pos.push(wx, y, wz);
        norm.push(nx, ny, nz);
        uv.push((iu / COLS_U) * 1.15 + s.uvShift * 1.37, vCoord);
        const alpha = Math.round((alphaEdge + (alphaCore - alphaEdge) * edgeFade) * endTaper * 255);
        col.push(cR, cG, cB, alpha);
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

  // Wavy multi-ring foam collar sitting seamlessly at poolY + 0.04..0.16, fading gently into dark pool water
  const RINGS = 4;
  const SEGS = 28;
  const radii = [2.2, 6.2, 11.4, 17.8];
  const alphas = [205, 165, 82, 0];

  for (let r = 0; r < RINGS; r++) {
    for (let s = 0; s < SEGS; s++) {
      const ang = (s / SEGS) * Math.PI * 2;
      const lobe = 1 + 0.14 * Math.sin(ang * 5 + r * 1.1) + 0.08 * Math.cos(ang * 3);
      const rr = radii[r] * lobe;
      const x = poolX + Math.cos(ang) * rr;
      const z = poolZ + Math.sin(ang) * rr;
      const y = poolY + 0.05 + (r <= 1 ? 0.09 : 0.03) * (0.6 + 0.4 * Math.sin(ang * 4));
      pos.push(x, y, z);
      norm.push(0, 1, 0);
      uv.push(Math.cos(ang) * (r + 1) * 0.65, Math.sin(ang) * (r + 1) * 0.65);
      col.push(234, 246, 250, alphas[r]);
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
  const SEGS = 28;
  const rInner = 0.84;
  const rOuter = 1.0;

  for (let s = 0; s < SEGS; s++) {
    const a = (s / SEGS) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    pos.push(ca * rInner, 0, sa * rInner);
    pos.push(ca * rOuter, 0, sa * rOuter);
    norm.push(0, 1, 0, 0, 1, 0);
    uv.push(s / SEGS, 0, s / SEGS, 1);
    col.push(225, 244, 248, 0, 232, 248, 252, 115);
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
 * Replaces the legacy box-sheet waterfall with a dramatic curved wet cracked cliff,
 * stepped uneven rock ledges, narrow overflow lip, multi-stream accelerating chutes,
 * dual scrolling foam/water layers, churning plunge pool, spray & seamless river feed.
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

  // River leaves plunge pool heading South-East (+0.707, +0.707)
  const dirX = Math.SQRT1_2;
  const dirZ = Math.SQRT1_2;
  const rightX = -dirZ;
  const rightZ = dirX;

  // Upstream cliff lip right in front of back rock wall (`along = -13.5`)
  const lipDist = 13.5;
  const lipX = wfX - dirX * lipDist;
  const lipZ = wfZ - dirZ * lipDist;

  // 1. Curved Stepped Cracked Wet Cliff Amphitheater + Narrow Overflow Lip + Pool Boulders
  const cliffHiParts: GeometryPart[] = [];
  const cliffLoParts: GeometryPart[] = [];

  const placeCliffRock = (
    alongDir: number,
    lateral: number,
    yBase: number,
    sx: number,
    sy: number,
    sz: number,
    kind: RockShapeKind,
    seed: number,
    wet: number,
    addCollider: boolean,
    collScale = 0.76,
  ) => {
    const wx = wfX + dirX * alongDir + rightX * lateral;
    const wz = wfZ + dirZ * alongDir + rightZ * lateral;
    const hi = buildFracturedRockGeometry({
      kind,
      seed,
      scaleX: sx,
      scaleY: sy,
      scaleZ: sz,
    mossAmount: wet < 0.4 ? 0.38 : 0.14,
      wetAmount: wet,
      crackAmount: 0.94,
      detailLevel: 'high',
    });
    const lo = buildFracturedRockGeometry({
      kind,
      seed,
      scaleX: sx,
      scaleY: sy,
      scaleZ: sz,
    mossAmount: wet < 0.4 ? 0.38 : 0.14,
      wetAmount: wet,
      crackAmount: 0.94,
      detailLevel: 'low',
    });
    const yaw = (seed * 41) % 360;
    cliffHiParts.push({
      geometry: hi.geometry,
      transform: trsMatrix(wx, yBase, wz, 0, yaw, 0),
    });
    cliffLoParts.push({
      geometry: lo.geometry,
      transform: trsMatrix(wx, yBase, wz, 0, yaw, 0),
    });
    if (addCollider) {
      void collScale;
      collision.addStaticObstacle(
        CollisionWorld.createRockObbObstacle(
          `wf-rock-${seed}`,
          wx,
          yBase,
          wz,
          yaw,
          0,
          0,
          1,
          1,
          1,
          hi.profile,
          false,
        ),
      );
    }
  };

  // Curved wet dark cracked granite amphitheater + mossy ledges + narrow notched lip
  const amphitheaterSpecs: Array<[number, number, number, number, number, number, RockShapeKind, number]> = [
    [-16.2, -13.5, poolY - 2, 5.6, 18.2, 5.2, 'tallColumn', 0.85],
    [-15.8, -6.4, poolY - 2, 4.6, 16.8, 4.6, 'blockyBoulder', 0.96],
    [-15.5, 0.0, poolY - 2, 5.2, 16.0, 4.4, 'stackedSlabs', 0.98],
    [-15.8, 6.4, poolY - 2, 4.6, 17.2, 4.6, 'tallColumn', 0.96],
    [-16.2, 13.8, poolY - 2, 5.8, 18.0, 5.2, 'stackedSlabs', 0.85],
    [-12.5, -19.5, poolY - 2, 5.4, 15.0, 4.8, 'wideOutcrop', 0.45],
    [-12.0, 19.8, poolY - 2, 5.4, 14.8, 4.8, 'blockyBoulder', 0.45],
    [-10.0, -28.0, poolY + 3.0, 6.2, 12.2, 5.6, 'wideOutcrop', 0.25],
    [-10.5, 29.0, poolY + 2.5, 6.4, 12.6, 5.8, 'blockyBoulder', 0.25],
    [-8.0, 38.5, poolY + 5.5, 6.6, 11.4, 6.2, 'wideOutcrop', 0.12],
    [-5.5, -24.0, poolY - 2, 4.8, 11.2, 4.2, 'stackedSlabs', 0.3],
    [-5.0, 24.5, poolY - 2, 4.8, 11.0, 4.2, 'wideOutcrop', 0.3],
    // Stepped wet mossy ledges recessed near wall so shadows don't form a dark blob on pool center
    [-12.2, -3.5, poolY + 13.5, 2.2, 2.8, 2.1, 'flatSlab', 0.96],
    [-11.2, 3.9, poolY + 7.4, 2.3, 3.0, 2.2, 'weatheredBoulder', 0.96],
    [-9.8, -5.8, poolY + 4.1, 2.2, 2.4, 2.1, 'weatheredBoulder', 0.94],
    // Overflow lip shelf framing narrow upper channel exit + natural upper gorge boulders keeping top unreachable
    [-15.2, -5.8, topY - 2.6, 3.4, 2.8, 3.4, 'weatheredBoulder', 0.35],
    [-15.2, 5.8, topY - 2.6, 3.4, 2.8, 3.4, 'blockyBoulder', 0.35],
    [-23.5, -20.5, topY - 3.5, 6.2, 7.2, 5.4, 'blockyBoulder', 0.2],
    [-23.0, 21.0, topY - 3.5, 6.2, 7.0, 5.4, 'wideOutcrop', 0.2],
  ];

  for (let i = 0; i < amphitheaterSpecs.length; i++) {
    const [along, lat, yB, sx, sy, sz, kind, wet] = amphitheaterSpecs[i];
    placeCliffRock(along, lat, yB, sx, sy, sz, kind, 7000 + i * 53, wet, yB < topY - 8 ? false : true, 0.78);
  }
  // Natural escarpment cliff wall blocking colliders matching curved wet rock amphitheater
  for (let i = 0; i < 8; i++) {
    const a = -0.95 + (i / 7) * 1.9;
    const along = -19.5 + Math.abs(Math.sin(a)) * 8.5;
    const lat = Math.sin(a) * 21.5;
    collision.addStaticObstacle({
      id: `wf-wall-block-${i}`,
      kind: 'circle',
      x: wfX + dirX * along + rightX * lat,
      z: wfZ + dirZ * along + rightZ * lat,
      radius: 4.5,
      minY: poolY - 2,
      maxY: topY + 6,
    });
  }

  // Rounded weathered boulders framing the clear deep emerald-to-blue plunge pool
  const poolBoulderSpecs: Array<[number, number, number, number, number, RockShapeKind]> = [
    [-4.2, -13.8, 2.3, 1.7, 2.1, 'weatheredBoulder'],
    [3.5, -17.4, 2.6, 1.85, 2.2, 'weatheredBoulder'],
    [-3.8, 14.8, 2.4, 1.7, 2.1, 'weatheredBoulder'],
    [4.4, 17.6, 2.2, 1.6, 2.0, 'weatheredBoulder'],
    [11.5, -18.8, 2.2, 1.45, 2.0, 'flatSlab'],
    [12.2, 18.8, 2.1, 1.5, 1.95, 'weatheredBoulder'],
    [-6.2, -0.8, 1.85, 1.4, 1.75, 'weatheredBoulder'],
  ];
  for (let i = 0; i < poolBoulderSpecs.length; i++) {
    const [along, lat, sx, sy, sz, kind] = poolBoulderSpecs[i];
    const wx = wfX + dirX * along + rightX * lat;
    const wz = wfZ + dirZ * along + rightZ * lat;
    const gy = Math.max(poolY - 1.2, terrain.sampleRawGroundHeight(wx, wz) - 0.35);
    placeCliffRock(along, lat, gy, sx, sy, sz, kind, 7700 + i * 31, 0.88, true, 0.72);
  }

  const cliffMeshHi = mergeGeometries(device, cliffHiParts, true);
  const cliffMeshLo = mergeGeometries(device, cliffLoParts, true);
  const cliffMi = new MeshInstance(cliffMeshHi, rockMat);
  const cliffEntity = new Entity('WaterfallCliffRocks');
  cliffEntity.addComponent('render', {
    meshInstances: [cliffMi],
    castShadows: false,
    receiveShadows: true,
  });

  // Distant permanent forested highland tree clusters crowning the upper plateau above the cliff (1 MI)
  const crestTreeParts: GeometryPart[] = [];
  const crestSpecs: Array<[number, number, number]> = [
    [-28, -28, 1.15],
    [-34, -18, 1.3],
    [-46, -24, 1.25],
    [-58, -14, 1.35],
    [-32, 26, 1.18],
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
        materials.getToonMaterial({ color: '#FFFFFF', flatShading: true, vertexColors: true, keyTag: 'wf-crest-trees' }),
      ),
    ],
    castShadows: false,
    receiveShadows: true,
  });
  cliffEntity.addChild(crestTreeEntity);

  // 2. Calm, heavy gravity-curved main stream + 3 slender side streams (soft feathered edges)
  const streams: StreamDef[] = [
    {
      lateralOffset: 0.0,
      dropDist: 18.2,
      topWidth: 6.4,
      botWidth: 10.2,
      startY: topY - 0.75,
      endY: poolY - 0.5,
      stepBumpT: 0.48,
      lateralDrift: 0.35,
      uvShift: 0.0,
    },
    {
      lateralOffset: -3.2,
      dropDist: 17.6,
      topWidth: 2.1,
      botWidth: 3.9,
      startY: topY - 0.9,
      endY: poolY - 0.45,
      stepBumpT: 0.36,
      lateralDrift: -2.4,
      uvShift: 0.31,
    },
    {
      lateralOffset: 3.1,
      dropDist: 17.8,
      topWidth: 1.9,
      botWidth: 3.5,
      startY: topY - 0.95,
      endY: poolY - 0.45,
      stepBumpT: 0.62,
      lateralDrift: 2.2,
      uvShift: 0.67,
    },
    {
      lateralOffset: -5.4,
      dropDist: 16.0,
      topWidth: 1.35,
      botWidth: 2.6,
      startY: topY - 2.6,
      endY: poolY - 0.35,
      stepBumpT: 0.54,
      lateralDrift: -1.4,
      uvShift: 0.89,
    },
  ];

  // Layered lit translucent shaders (reacts naturally to sunlight, night, rain, & fog; zero artificial glow stripes)
  const coreMesh = buildAcceleratingCascadeRibbonMesh(
    device,
    streams,
    lipX,
    lipZ,
    dirX,
    dirZ,
    '#3F9596',
    1.0,
    0.0,
    0.82,
  );
  const foamStreaksMesh = buildAcceleratingCascadeRibbonMesh(
    device,
    streams,
    lipX + dirX * 0.24,
    lipZ + dirZ * 0.24,
    dirX,
    dirZ,
    '#ECF7FA',
    0.96,
    0.0,
    0.62,
  );
  const poolApronMesh = buildChurningPoolApronMesh(
    device,
    wfX + dirX * 1.5,
    poolY,
    wfZ + dirZ * 1.5,
  );
  const poolRippleMesh = buildPoolRippleRingsMesh(device);

  const coreMat = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    emissive: '#1E5466',
    emissiveIntensity: 0.04,
    diffuseMap: textures?.waterTex,
    tiling: [0.92, 1.37],
    gloss: 0.88,
    opacity: 0.86,
    depthWrite: false,
    keyTag: textures ? 'wf-core-calm-tex' : 'wf-core-calm',
  });
  coreMat.cull = CULLFACE_NONE;
  coreMat.update();

  const foamMat = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    emissive: '#B8DCE6',
    emissiveIntensity: 0.05,
    diffuseMap: textures?.waterfallFoamTex ?? textures?.waterTex,
    tiling: [1.37, 2.13],
    opacity: 0.72,
    depthWrite: false,
    keyTag: textures ? 'wf-foam-calm-tex' : 'wf-foam-calm',
  });
  foamMat.cull = CULLFACE_NONE;
  foamMat.update();

  const apronMat = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    emissive: '#A8D2DF',
    emissiveIntensity: 0.05,
    diffuseMap: textures?.waterfallFoamTex ?? textures?.waterTex,
    tiling: [2.3, 2.3],
    opacity: 0.78,
    depthWrite: false,
    keyTag: textures ? 'wf-apron-calm-tex' : 'wf-apron-calm',
  });
  apronMat.cull = CULLFACE_NONE;
  apronMat.update();

  const rippleMat = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    emissive: '#A4D8E6',
    emissiveIntensity: 0.04,
    opacity: 0.55,
    depthWrite: false,
    keyTag: 'wf-ripple-ring',
  });
  rippleMat.cull = CULLFACE_NONE;
  rippleMat.update();

  const waterEntity = new Entity('ForestWaterfall');
  waterEntity.addComponent('render', {
    meshInstances: [
      new MeshInstance(coreMesh, coreMat),
      new MeshInstance(foamStreaksMesh, foamMat),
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
  rippleEntity.setLocalPosition(wfX + dirX * 1.6, poolY + 0.06, wfZ + dirZ * 1.6);
  waterEntity.addChild(rippleEntity);

  const coreUv = new Vec2(0, 0);
  const foamUv = new Vec2(0, 0);
  const apronUv = new Vec2(0, 0);
  let sprayTimer = 0;
  let lowQuality = false;

  return {
    cliffEntity,
    waterEntity,
    setLowQuality(low: boolean) {
      lowQuality = low;
      cliffMi.mesh = low ? cliffMeshLo : cliffMeshHi;
    },
    update(
      timeSec: number,
      dt: number,
      playerX: number,
      playerZ: number,
      particles?: ParticlePool,
      rainIntensity = 0,
    ) {
      const mul = (lowQuality ? 0.65 : 1.0) * (1 + rainIntensity * 0.55);
      coreUv.set(0, -timeSec * 0.85 * mul);
      coreMat.diffuseMapOffset = coreUv;
      coreMat.update();

      foamUv.set(Math.sin(timeSec * 0.35) * 0.05, -timeSec * 1.42 * mul);
      foamMat.diffuseMapOffset = foamUv;
      foamMat.update();

      apronUv.set(Math.cos(timeSec * 0.5) * 0.14, Math.sin(timeSec * 0.55) * 0.14);
      apronMat.diffuseMapOffset = apronUv;
      apronMat.update();

      // Expanding outer pool ripple fading cleanly as radius expands into plunge pool
      const ripPhase = (timeSec * (0.28 + rainIntensity * 0.12)) % 1;
      const ripRadius = 7.5 + ripPhase * 15.5;
      rippleEntity.setLocalScale(ripRadius, 1, ripRadius);
      rippleMat.opacity = (1 - ripPhase) * 0.42;
      rippleMat.update();

      if (!particles) return;
      const dist = Math.hypot(playerX - wfX, playerZ - wfZ);
      if (dist > 340) return;

      sprayTimer += dt;
      const interval = (lowQuality ? 0.24 : 0.09) / (1 + rainIntensity * 0.45);
      if (sprayTimer < interval) return;
      sprayTimer = 0;

      // Small natural plunge splashes + calm low drifting mist hovering softly over the pool
      const spread = 11.5;
      const sx = wfX - dirX * 2.4 + (Math.random() - 0.5) * spread;
      const sz = wfZ - dirZ * 2.4 + (Math.random() - 0.5) * spread;
      particles.emitSplash(
        sx,
        poolY + 0.3,
        sz,
        dirX * 1.1 + (Math.random() - 0.5) * 1.8,
        1.6 + Math.random() * 1.4,
        dirZ * 1.1 + (Math.random() - 0.5) * 1.8,
        0.55,
        0.95,
        0.38,
      );

      if (!lowQuality || Math.random() > 0.5) {
        particles.emitSplash(
          wfX + (Math.random() - 0.5) * 15,
          poolY + 0.7 + Math.random() * 1.2,
          wfZ + (Math.random() - 0.5) * 15,
          dirX * 0.75 + (Math.random() - 0.5) * 0.9,
          0.55 + Math.random() * 0.45,
          dirZ * 0.75 + (Math.random() - 0.5) * 0.9,
          1.35,
          2.8,
          0.16,
        );
      }
    },
    destroy() {
      cliffMeshHi.destroy();
      cliffMeshLo.destroy();
      poolRippleMesh.destroy();
      coreMesh.destroy();
      foamStreaksMesh.destroy();
      poolApronMesh.destroy();
      cliffEntity.destroy();
      waterEntity.destroy();
    },
  };
}
