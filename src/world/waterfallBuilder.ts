import {
  CULLFACE_NONE,
  Color,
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
  update: (timeSec: number, dt: number, playerX: number, playerZ: number, particles?: ParticlePool) => void;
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
      // Accelerating gravity curve: flat spill out over rock lip, fast steep drop into pool
      const fwd = t * s.dropDist + Math.sin(t * Math.PI) * 1.45;
      let y = s.startY - dropH * (t * 0.25 + t * t * 0.75);
      let extraPush = 0;
      if (s.stepBumpT !== undefined) {
        const ledgeDist = Math.exp(-(((t - s.stepBumpT) / 0.11) ** 2));
        y += ledgeDist * 1.15;
        extraPush += ledgeDist * 1.65;
      }

      const latCenter = s.lateralOffset + Math.sin(t * Math.PI * 0.85) * s.lateralDrift;
      const centerW = (s.topWidth + (s.botWidth - s.topWidth) * t) * widthScale;
      // Ragged thickness modulation from upper cascade down to frothy base
      const ragged = 1 + Math.sin(t * 17 + s.uvShift * 6) * 0.12;
      const halfW = centerW * 0.5 * ragged;

      // Tangent along flow curve for lighting normal
      const dt = 0.02;
      const tNext = Math.min(1, t + dt);
      const fwdNext = tNext * s.dropDist + Math.sin(tNext * Math.PI) * 1.45;
      const yNext = s.startY - dropH * (tNext * 0.25 + tNext * tNext * 0.75);
      const tanY = yNext - y;
      const tanFwd = Math.max(0.02, fwdNext - fwd);
      const invL = 1 / Math.hypot(tanY, tanFwd);
      const nOut = -tanY * invL;
      const nUp = tanFwd * invL;

      const nx = dirX * nOut;
      const ny = nUp;
      const nz = dirZ * nOut;

      // Accelerating vertical V coordinate
      const vCoord = (t * 0.45 + t * t * 1.65) * 3.2 + s.uvShift;

      for (let iu = 0; iu <= COLS_U; iu++) {
        const uNorm = (iu / COLS_U) * 2 - 1; // [-1 .. +1]
        const edgeFade = 1 - uNorm * uNorm;
        const archOut = edgeFade * (0.45 + t * 0.4);
        const wOffset = uNorm * halfW;

        const wx = lipWorldX + dirX * (fwd + extraPush + archOut) + rightX * (latCenter + wOffset);
        const wz = lipWorldZ + dirZ * (fwd + extraPush + archOut) + rightZ * (latCenter + wOffset);

        pos.push(wx, y, wz);
        norm.push(nx, ny, nz);
        uv.push((iu / COLS_U) * 1.6 + s.uvShift, vCoord);
        const alpha = Math.round((alphaEdge + (alphaCore - alphaEdge) * edgeFade) * 255);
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

  // Wavy multi-ring foam collar sitting seamlessly at poolY + 0.06..0.24
  const RINGS = 4;
  const SEGS = 28;
  const radii = [2.5, 7.5, 13.5, 20.5];
  const alphas = [245, 225, 145, 0];

  for (let r = 0; r < RINGS; r++) {
    for (let s = 0; s < SEGS; s++) {
      const ang = (s / SEGS) * Math.PI * 2;
      const lobe = 1 + 0.14 * Math.sin(ang * 5 + r * 1.1) + 0.08 * Math.cos(ang * 3);
      const rr = radii[r] * lobe;
      const x = poolX + Math.cos(ang) * rr;
      const z = poolZ + Math.sin(ang) * rr;
      const y = poolY + 0.06 + (r <= 1 ? 0.12 : 0.04) * (0.6 + 0.4 * Math.sin(ang * 4));
      pos.push(x, y, z);
      norm.push(0, 1, 0);
      uv.push(Math.cos(ang) * (r + 1) * 0.65, Math.sin(ang) * (r + 1) * 0.65);
      col.push(242, 252, 255, alphas[r]);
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
      mossAmount: wet < 0.4 ? 0.18 : 0,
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
      mossAmount: wet < 0.4 ? 0.18 : 0,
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

  // Full-height curved wet granite cliff face (`poolY - 2` up to `topY + 3`) backing the streams cleanly
  const amphitheaterSpecs: Array<[number, number, number, number, number, number, RockShapeKind, number]> = [
    [-16.2, -13.5, poolY - 2, 5.6, 18.2, 5.2, 'tallColumn', 0.8],
    [-15.8, -6.4, poolY - 2, 4.6, 16.8, 4.6, 'blockyBoulder', 0.92],
    [-15.5, 0.0, poolY - 2, 5.2, 16.0, 4.4, 'stackedSlabs', 0.95],
    [-15.8, 6.4, poolY - 2, 4.6, 17.2, 4.6, 'tallColumn', 0.92],
    [-16.2, 13.8, poolY - 2, 5.8, 18.0, 5.2, 'stackedSlabs', 0.8],
    [-12.5, -19.5, poolY - 2, 5.4, 15.0, 4.8, 'wideOutcrop', 0.62],
    [-12.0, 19.8, poolY - 2, 5.4, 14.8, 4.8, 'blockyBoulder', 0.62],
    [-5.5, -24.0, poolY - 2, 4.8, 11.2, 4.2, 'stackedSlabs', 0.42],
    [-5.0, 24.5, poolY - 2, 4.8, 11.0, 4.2, 'wideOutcrop', 0.42],
    // Stepped protruding wet rock ledges that split & deflect the falling water forward
    [-10.2, -3.2, poolY + 13.5, 3.0, 3.2, 2.8, 'flatSlab', 0.95],
    [-7.5, 3.8, poolY + 7.2, 3.1, 3.4, 2.8, 'sharpChunk', 0.95],
    [-5.8, -5.6, poolY + 4.0, 2.8, 2.8, 2.6, 'blockyBoulder', 0.92],
    // Narrow overflow lip rock shelf at top notch + towering upper rim boulders blocking top reach naturally
    [-15.2, 0.0, topY - 2.2, 4.2, 1.8, 3.6, 'flatSlab', 0.96],
    [-23.5, -18.5, topY - 3.5, 6.2, 7.2, 5.4, 'blockyBoulder', 0.3],
    [-24.5, -7.2, topY - 3.2, 5.4, 7.4, 5.0, 'tallColumn', 0.35],
    [-24.5, 7.2, topY - 3.2, 5.4, 7.2, 5.0, 'blockyBoulder', 0.35],
    [-23.0, 19.0, topY - 3.5, 6.2, 7.0, 5.4, 'wideOutcrop', 0.3],
    [-29.5, 0.0, topY - 2.8, 7.0, 8.0, 6.2, 'blockyBoulder', 0.25],
  ];

  for (let i = 0; i < amphitheaterSpecs.length; i++) {
    const [along, lat, yB, sx, sy, sz, kind, wet] = amphitheaterSpecs[i];
    placeCliffRock(along, lat, yB, sx, sy, sz, kind, 7000 + i * 53, wet, yB < topY - 8 ? false : true, 0.78);
  }
  // Natural lower/mid cliff wall blocking colliders (matching visible cliff base around plunge bowl)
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

  // Wet partially submerged plunge-pool boulders around the shoreline & splitting the lower splash zone
  const poolBoulderSpecs: Array<[number, number, number, number, number, RockShapeKind]> = [
    [-4.2, -13.5, 2.3, 1.8, 2.1, 'blockyBoulder'],
    [3.5, -17.2, 2.6, 1.9, 2.2, 'weatheredBoulder'],
    [-3.8, 14.5, 2.4, 1.8, 2.1, 'sharpChunk'],
    [4.4, 17.5, 2.2, 1.7, 2.0, 'blockyBoulder'],
    [11.5, -18.5, 2.1, 1.5, 1.9, 'flatSlab'],
    [12.2, 18.8, 2.1, 1.6, 1.9, 'sharpChunk'],
    [-6.0, -0.8, 1.85, 1.55, 1.75, 'sharpChunk'], // Split-boulder directly in impact spray!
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
    castShadows: true,
    receiveShadows: true,
  });

  // 2. Multi-stream Parabolic Accelerating Waterfall + Frothy Foam Layer + Plunge Pool Apron
  const streams: StreamDef[] = [
    // Main heavy cascade pouring cleanly out over lip & rock steps down into plunge pool (`along = -13.5 + 18.5 = +5.0`)
    {
      lateralOffset: 0.0,
      dropDist: 18.5,
      topWidth: 5.8,
      botWidth: 10.6,
      startY: topY - 1.1,
      endY: poolY - 0.6,
      stepBumpT: 0.45,
      lateralDrift: 0.5,
      uvShift: 0.0,
    },
    // Left split stream cascading around left mid-step boulder
    {
      lateralOffset: -3.4,
      dropDist: 17.5,
      topWidth: 2.5,
      botWidth: 4.5,
      startY: topY - 1.5,
      endY: poolY - 0.5,
      stepBumpT: 0.35,
      lateralDrift: -2.8,
      uvShift: 0.27,
    },
    // Right split stream winding past right rock outcrop
    {
      lateralOffset: 3.3,
      dropDist: 18.0,
      topWidth: 2.4,
      botWidth: 4.2,
      startY: topY - 1.6,
      endY: poolY - 0.5,
      stepBumpT: 0.62,
      lateralDrift: 2.6,
      uvShift: 0.53,
    },
    // Far left secondary side veil
    {
      lateralOffset: -5.8,
      dropDist: 15.8,
      topWidth: 1.5,
      botWidth: 3.1,
      startY: topY - 3.2,
      endY: poolY - 0.4,
      stepBumpT: 0.52,
      lateralDrift: -1.8,
      uvShift: 0.78,
    },
    // Upper cliff notch feeder spout feeding the lip cleanly from rock plateau
    {
      lateralOffset: 0.0,
      dropDist: 6.5,
      topWidth: 4.8,
      botWidth: 5.8,
      startY: topY - 0.3,
      endY: topY - 1.1,
      lateralDrift: 0,
      uvShift: 0.12,
    },
  ];

  // Shift lip backward slightly for feeder spout continuity
  const coreMesh = buildAcceleratingCascadeRibbonMesh(
    device,
    streams,
    lipX,
    lipZ,
    dirX,
    dirZ,
    '#52D6F5',
    1.0,
    0.45,
    0.9,
  );
  const foamStreaksMesh = buildAcceleratingCascadeRibbonMesh(
    device,
    streams,
    lipX + dirX * 0.26,
    lipZ + dirZ * 0.26,
    dirX,
    dirZ,
    '#FFFFFF',
    1.04,
    0.1,
    0.92,
  );
  const poolApronMesh = buildChurningPoolApronMesh(
    device,
    wfX + dirX * 1.5,
    poolY,
    wfZ + dirZ * 1.5,
  );

  const coreMat = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    emissive: '#38B8DC',
    emissiveIntensity: 0.22,
    diffuseMap: textures?.waterTex,
    tiling: [1.5, 2.2],
    gloss: 0.88,
    opacity: 0.84,
    depthWrite: false,
    keyTag: textures ? 'wf-core-tex' : 'wf-core',
  });
  coreMat.cull = CULLFACE_NONE;
  coreMat.update();

  const foamMat = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    emissive: '#D8F8FF',
    emissiveIntensity: 0.44,
    diffuseMap: textures?.waterfallFoamTex ?? textures?.waterTex,
    tiling: [1.8, 2.6],
    opacity: 0.86,
    depthWrite: false,
    keyTag: textures ? 'wf-foam-tex' : 'wf-foam',
  });
  foamMat.cull = CULLFACE_NONE;
  foamMat.update();

  const apronMat = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    emissive: '#D4F6FF',
    emissiveIntensity: 0.42,
    diffuseMap: textures?.waterfallFoamTex ?? textures?.waterTex,
    tiling: [2.5, 2.5],
    opacity: 0.88,
    depthWrite: false,
    keyTag: textures ? 'wf-apron-tex' : 'wf-apron',
  });
  apronMat.cull = CULLFACE_NONE;
  apronMat.update();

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
    update(timeSec: number, dt: number, playerX: number, playerZ: number, particles?: ParticlePool) {
      const mul = lowQuality ? 0.65 : 1.0;
      coreUv.set(0, -timeSec * 1.85 * mul);
      coreMat.diffuseMapOffset = coreUv;
      coreMat.update();

      foamUv.set(Math.sin(timeSec * 0.7) * 0.04, -timeSec * 2.95 * mul);
      foamMat.diffuseMapOffset = foamUv;
      foamMat.update();

      apronUv.set(Math.cos(timeSec * 0.8) * 0.16, Math.sin(timeSec * 0.9) * 0.16);
      apronMat.diffuseMapOffset = apronUv;
      apronMat.update();

      if (!particles) return;
      const dist = Math.hypot(playerX - wfX, playerZ - wfZ);
      if (dist > 340) return;

      sprayTimer += dt;
      const interval = lowQuality ? 0.24 : 0.065;
      if (sprayTimer < interval) return;
      sprayTimer = 0;

      // High-energy plunge pool splash spray + wide billowing mist clouds (visible far & near)
      const spread = 13.5;
      const sx = wfX - dirX * 2.8 + (Math.random() - 0.5) * spread;
      const sz = wfZ - dirZ * 2.8 + (Math.random() - 0.5) * spread;
      particles.emitSplash(
        sx,
        poolY + 0.5,
        sz,
        dirX * 2.2 + (Math.random() - 0.5) * 3.8,
        3.4 + Math.random() * 3.2,
        dirZ * 2.2 + (Math.random() - 0.5) * 3.8,
        0.78,
        2.35,
        0.75,
      );

      // Large drifting mist puff hovering above the pool basin
      if (!lowQuality || Math.random() > 0.5) {
        particles.emitSplash(
          wfX + (Math.random() - 0.5) * 18,
          poolY + 1.4 + Math.random() * 2.6,
          wfZ + (Math.random() - 0.5) * 18,
          dirX * 1.4 + (Math.random() - 0.5) * 1.6,
          1.35 + Math.random() * 1.1,
          dirZ * 1.4 + (Math.random() - 0.5) * 1.6,
          1.25,
          3.8,
          0.35,
        );
      }
    },
    destroy() {
      cliffMeshHi.destroy();
      cliffMeshLo.destroy();
      coreMesh.destroy();
      foamStreaksMesh.destroy();
      poolApronMesh.destroy();
      cliffEntity.destroy();
      waterEntity.destroy();
    },
  };
}
