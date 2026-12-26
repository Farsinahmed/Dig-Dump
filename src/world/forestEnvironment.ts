import {
  BUFFER_DYNAMIC,
  BoundingBox,
  BoxGeometry,
  CULLFACE_NONE,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Entity,
  FOG_LINEAR,
  GraphicsDevice,
  Mat4,
  Mesh,
  MeshInstance,
  PRIMITIVE_TRIANGLES,
  Quat,
  RoundedBoxGeometry,
  SHADOW_PCF1_16F,
  SHADOW_PCF3_16F,
  ShaderMaterial,
  SphereGeometry,
  Vec2,
  Vec3,
  VertexBuffer,
  VertexFormat,
} from 'playcanvas';
import { PALETTE, hexColor } from '../core/palette';
import { ToonMaterialFactory } from '../core/toonMaterial';
import type { ProceduralTextureBank } from '../core/textureAtlas';
import { mergeGeometries, trsMatrix, type GeometryPart } from '../core/geometryBuilder';
import type { ParticlePool } from '../core/particlePool';
import { CollisionWorld, type StaticObstacle } from './collisionWorld';
import { buildFracturedRockGeometry, type RockShapeKind } from './rockGenerator';
import { createFractalTreeLibrary, type TreeSpecies } from './fractalTreeBuilder';
import { buildForestWaterfall } from './waterfallBuilder';
import { setSlopeRotationQuat } from '../vehicles/groundSuspension';
import {
  FOREST_BRIDGE,
  FOREST_CHUNKS_PER_SIDE,
  FOREST_CHUNK_WORLD,
  FOREST_FORD_CENTER,
  FOREST_HALF_SIZE,
  FOREST_STREAM_RADIUS,
  ForestTerrain,
  LAKE_CENTER,
  WATERFALL_POS,
  getClosestRiverPoint,
  getRiverPathPoints,
  getUpperRiverPathPoints,
  sampleProceduralForest,
} from './forestTerrain';

export interface ForestEnvironment {
  root: Entity;
  sunLightEntity: Entity;
  skyEntity: Entity;
  skyMaterial: ShaderMaterial;
  bridgeCenter: Vec3;
  fordCenter: Vec3;
  waterfallPos: Vec3;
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
  setAtmosphereTint: (nightFactor: number, fogColor: Color) => void;
  setWaterLowQuality: (low: boolean) => void;
  getNearestRiverPoint: (x: number, z: number, out?: Vec3) => Vec3;
  destroy: () => void;
}

function hash2d(ix: number, iz: number, salt: number): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + Math.imul(salt, 1442695041);
  n = (n ^ (n >>> 13)) | 0;
  n = Math.imul(n, 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function makeInstancedEntity(
  device: GraphicsDevice,
  name: string,
  mesh: Mesh,
  mat: ReturnType<ToonMaterialFactory['getToonMaterial']>,
  maxCount: number,
  castShadows: boolean,
): { entity: Entity; vb: VertexBuffer; mi: MeshInstance; matrices: Float32Array } {
  const matrices = new Float32Array(maxCount * 16);
  const format = VertexFormat.getDefaultInstancingFormat(device);
  const vb = new VertexBuffer(device, format, maxCount, {
    data: matrices.buffer as ArrayBuffer,
    usage: BUFFER_DYNAMIC,
  });
  const mi = new MeshInstance(mesh, mat);
  mi.setInstancing(vb, true);
  mi.instancingCount = 0;

  const entity = new Entity(name);
  entity.addComponent('render', {
    meshInstances: [mi],
    castShadows,
    receiveShadows: true,
  });
  if (entity.render) {
    entity.render.customAabb = new BoundingBox(new Vec3(0, 8, 0), new Vec3(1350, 80, 1350));
  }
  return { entity, vb, mi, matrices };
}

function uploadMatrixBatch(
  vb: VertexBuffer,
  mi: MeshInstance,
  matrices: Float32Array,
  count: number,
  entity?: Entity,
  padXZ = 8,
  padY = 14,
): void {
  mi.instancingCount = count;
  if (count <= 0) return;
  const locked = vb.lock() as ArrayBuffer;
  new Float32Array(locked).set(matrices.subarray(0, count * 16));
  vb.unlock();

  if (entity?.render?.customAabb) {
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < count; i++) {
      const off = i * 16;
      const x = matrices[off + 12];
      const y = matrices[off + 13];
      const z = matrices[off + 14];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5 + padY * 0.35;
    const cz = (minZ + maxZ) * 0.5;
    entity.render.customAabb.center.set(cx, cy, cz);
    entity.render.customAabb.halfExtents.set(
      (maxX - minX) * 0.5 + padXZ,
      (maxY - minY) * 0.5 + padY,
      (maxZ - minZ) * 0.5 + padXZ,
    );
  }
}

/**
 * Builds the 2.4 km x 2.4 km open Forest World with:
 * - Monotonic downhill winding River, Waterfall cliff + plunge pool + foam/mist, and Lake
 * - Varied instanced Pine/Oak/Birch trees, bushes, grass, riverbank reeds, boulders & logs
 * - Timber bridge at (76, 0) + shallow rocky ford crossing
 */
export function buildForestEnvironment(
  device: GraphicsDevice,
  scene: {
    ambientLight: Color;
    exposure: number;
    fog: { type: string; color: Color; start: number; end: number };
  },
  materials: ToonMaterialFactory,
  terrain: ForestTerrain,
  collision: CollisionWorld,
  textures?: ProceduralTextureBank,
): ForestEnvironment {
  const root = new Entity('ForestEnvironmentRoot');
  let lowWaterMode = false;
  let mistTimer = 0;

  // 1. Warm sunny sky + crisp green-preserving forest ambience & mist
  scene.ambientLight = new Color(0.46, 0.5, 0.42);
  scene.exposure = 1.02;
  scene.fog.type = FOG_LINEAR;
  scene.fog.color = new Color(0.76, 0.87, 0.91);
  scene.fog.start = 85;
  scene.fog.end = 275;

  // 2. Single shadow-casting directional sun (16-bit PCF depth buffer cuts GPU shadow bandwidth in half)
  const sunLightEntity = new Entity('DirectionalSun');
  sunLightEntity.addComponent('light', {
    type: 'directional',
    color: hexColor(PALETTE.sunLight),
    intensity: 1.55,
    castShadows: true,
    shadowResolution: 1536,
    shadowDistance: 58,
    shadowType: SHADOW_PCF3_16F,
    shadowBias: 0.25,
    normalOffsetBias: 0.05,
  });
  sunLightEntity.setPosition(38, 52, 32);
  sunLightEntity.lookAt(Vec3.ZERO);
  root.addChild(sunLightEntity);

  const sunDir = sunLightEntity.forward.clone().mulScalar(-1).normalize();

  // 3. Sky Dome
  const skyEntity = new Entity('SkyDome');
  const skyMaterial = materials.createSkyDomeMaterial(sunDir);
  const skyMesh = Mesh.fromGeometry(
    device,
    new SphereGeometry({ radius: 360, latitudeBands: 16, longitudeBands: 24 }),
  );
  skyEntity.addComponent('render', {
    meshInstances: [new MeshInstance(skyMesh, skyMaterial)],
    castShadows: false,
    receiveShadows: false,
  });
  root.addChild(skyEntity);

  // 4. Timber & Steel River Bridge + Guardrails + Underwater Piers
  const bridgeParts: GeometryPart[] = [
    {
      geometry: new RoundedBoxGeometry({
        halfExtents: new Vec3(FOREST_BRIDGE.halfX, 0.22, FOREST_BRIDGE.halfZ),
        radius: 0.06,
      }),
      transform: trsMatrix(FOREST_BRIDGE.x, FOREST_BRIDGE.deckY - 0.22, FOREST_BRIDGE.z),
      colorHex: '#8C5B35',
      atlasTile: [0, 0, 2, 2],
      uvScale: 4,
    },
    {
      geometry: new RoundedBoxGeometry({
        halfExtents: new Vec3(FOREST_BRIDGE.halfX, 0.35, 0.22),
        radius: 0.05,
      }),
      transform: trsMatrix(
        FOREST_BRIDGE.x,
        FOREST_BRIDGE.deckY + 0.55,
        FOREST_BRIDGE.z - FOREST_BRIDGE.halfZ + 0.18,
      ),
      colorHex: '#5E3D23',
      atlasTile: [0, 1, 2, 2],
    },
    {
      geometry: new RoundedBoxGeometry({
        halfExtents: new Vec3(FOREST_BRIDGE.halfX, 0.35, 0.22),
        radius: 0.05,
      }),
      transform: trsMatrix(
        FOREST_BRIDGE.x,
        FOREST_BRIDGE.deckY + 0.55,
        FOREST_BRIDGE.z + FOREST_BRIDGE.halfZ - 0.18,
      ),
      colorHex: '#5E3D23',
      atlasTile: [0, 1, 2, 2],
    },
  ];
  for (const px of [-14, -7, 0, 7, 14]) {
    bridgeParts.push(
      {
        geometry: new CylinderGeometry({ radius: 0.28, height: 5.2, capSegments: 8 }),
        transform: trsMatrix(FOREST_BRIDGE.x + px, -0.35, FOREST_BRIDGE.z - (FOREST_BRIDGE.halfZ - 0.8)),
        colorHex: '#4F4A46',
        atlasTile: [0, 1, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.28, height: 5.2, capSegments: 8 }),
        transform: trsMatrix(FOREST_BRIDGE.x + px, -0.35, FOREST_BRIDGE.z + (FOREST_BRIDGE.halfZ - 0.8)),
        colorHex: '#4F4A46',
        atlasTile: [0, 1, 2, 2],
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.18, 0.55, 0.18) }),
        transform: trsMatrix(
          FOREST_BRIDGE.x + px,
          FOREST_BRIDGE.deckY + 0.35,
          FOREST_BRIDGE.z - FOREST_BRIDGE.halfZ + 0.18,
        ),
        colorHex: '#D8A24A',
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.18, 0.55, 0.18) }),
        transform: trsMatrix(
          FOREST_BRIDGE.x + px,
          FOREST_BRIDGE.deckY + 0.35,
          FOREST_BRIDGE.z + FOREST_BRIDGE.halfZ - 0.18,
        ),
        colorHex: '#D8A24A',
      },
    );
  }
  const bridgeMat = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    diffuseMap: textures?.barkTex,
    keyTag: textures ? 'bridge-timber-tex' : 'bridge-timber',
  });
  const bridgeEntity = new Entity('ForestRiverBridge');
  bridgeEntity.addComponent('render', {
    meshInstances: [new MeshInstance(mergeGeometries(device, bridgeParts, true), bridgeMat)],
    castShadows: true,
    receiveShadows: true,
  });
  root.addChild(bridgeEntity);

  collision.addStaticObstacle({
    id: 'bridge-rail-north',
    kind: 'obb',
    x: FOREST_BRIDGE.x,
    z: FOREST_BRIDGE.z - FOREST_BRIDGE.halfZ + 0.18,
    halfWidth: FOREST_BRIDGE.halfX - 0.25,
    halfLength: 0.22,
    yawRad: 0,
    minY: FOREST_BRIDGE.deckY + 0.08,
    maxY: FOREST_BRIDGE.deckY + 1.5,
  });
  collision.addStaticObstacle({
    id: 'bridge-rail-south',
    kind: 'obb',
    x: FOREST_BRIDGE.x,
    z: FOREST_BRIDGE.z + FOREST_BRIDGE.halfZ - 0.18,
    halfWidth: FOREST_BRIDGE.halfX - 0.25,
    halfLength: 0.22,
    yawRad: 0,
    minY: FOREST_BRIDGE.deckY + 0.08,
    maxY: FOREST_BRIDGE.deckY + 1.5,
  });
  for (const px of [-14, -7, 0, 7, 14]) {
    collision.addStaticObstacle({
      id: `bridge-pier-n-${px}`,
      kind: 'circle',
      x: FOREST_BRIDGE.x + px,
      z: FOREST_BRIDGE.z - (FOREST_BRIDGE.halfZ - 1.05),
      radius: 0.29,
      minY: -3.0,
      maxY: FOREST_BRIDGE.deckY - 0.42,
    });
    collision.addStaticObstacle({
      id: `bridge-pier-s-${px}`,
      kind: 'circle',
      x: FOREST_BRIDGE.x + px,
      z: FOREST_BRIDGE.z + (FOREST_BRIDGE.halfZ - 1.05),
      radius: 0.29,
      minY: -3.0,
      maxY: FOREST_BRIDGE.deckY - 0.42,
    });
  }

  // 5. Monotonic Upper Highland Channel + Lower Winding River + Terminal Lake Mesh (shallow green -> deep blue)
  const pts = getRiverPathPoints();
  const upPts = getUpperRiverPathPoints();
  const LAKE_SEGS = 24;
  const POOL_SEGS = 24;
  const upperRibbonVerts = upPts.length * 3;
  const lowerRibbonVerts = pts.length * 3;
  const poolBaseVert = upperRibbonVerts + lowerRibbonVerts + 1 + LAKE_SEGS;
  const riverVerts = poolBaseVert + 1 + POOL_SEGS;
  const riverPos = new Float32Array(riverVerts * 3);
  const riverNorm = new Float32Array(riverVerts * 3);
  const riverUv = new Float32Array(riverVerts * 2);
  const riverColors = new Uint8Array(riverVerts * 4);
  const riverIdx = new Uint16Array(
    (upPts.length - 1) * 12 + (pts.length - 1) * 12 + LAKE_SEGS * 3 + POOL_SEGS * 3,
  );

  const shallowCol = new Color().fromString('#489F82');
  const midCol = new Color().fromString('#247282');
  const deepCol = new Color().fromString('#15446B');
  const rapidCol = new Color().fromString('#BFE4EB');

  const writeRibbon = (
    ribbon: readonly (typeof pts)[number][],
    baseVertex: number,
    rOff: number,
    isUpperRibbon = false,
  ): number => {
    let distAccum = 0;
    for (let i = 0; i < ribbon.length; i++) {
      const p = ribbon[i];
      if (i > 0) {
        distAccum += Math.hypot(p.x - ribbon[i - 1].x, p.z - ribbon[i - 1].z);
      }
      const rightX = -p.dirZ;
      const rightZ = p.dirX;
      // Taper upper river end cleanly right into notched waterfall lip without overhanging wings
      const lipTaper =
        isUpperRibbon && i >= ribbon.length - 4
          ? 1 - (i - (ribbon.length - 4)) / 3
          : 1;
      const hw = p.halfWidth + 0.8 + 1.5 * lipTaper;
      const coords: Array<[number, number]> = [
        [p.x - rightX * hw, p.z - rightZ * hw],
        [p.x, p.z],
        [p.x + rightX * hw, p.z + rightZ * hw],
      ];
      const centerColor =
        p.flowSpeed > 3.6
          ? rapidCol
          : p.bedDepth > 2.2
            ? deepCol
            : p.bedDepth < 0.75
              ? shallowCol
              : midCol;

      for (let s = 0; s < 3; s++) {
        const vIdx = baseVertex + i * 3 + s;
        riverPos[vIdx * 3] = coords[s][0];
        riverPos[vIdx * 3 + 1] = p.surfaceY;
        riverPos[vIdx * 3 + 2] = coords[s][1];
        riverNorm[vIdx * 3 + 1] = 1;
        riverUv[vIdx * 2] = s * 1.1;
        riverUv[vIdx * 2 + 1] = distAccum / 14;

        const c = s === 1 ? centerColor : shallowCol;
        riverColors[vIdx * 4] = Math.round(c.r * 255);
        riverColors[vIdx * 4 + 1] = Math.round(c.g * 255);
        riverColors[vIdx * 4 + 2] = Math.round(c.b * 255);
        riverColors[vIdx * 4 + 3] = s === 1 ? 225 : 145;
      }
    }

    for (let i = 0; i < ribbon.length - 1; i++) {
      const a0 = baseVertex + i * 3;
      const a1 = a0 + 1;
      const a2 = a0 + 2;
      const b0 = a0 + 3;
      const b1 = a0 + 4;
      const b2 = a0 + 5;
      riverIdx[rOff++] = a0;
      riverIdx[rOff++] = a1;
      riverIdx[rOff++] = b0;
      riverIdx[rOff++] = a1;
      riverIdx[rOff++] = b1;
      riverIdx[rOff++] = b0;

      riverIdx[rOff++] = a1;
      riverIdx[rOff++] = a2;
      riverIdx[rOff++] = b1;
      riverIdx[rOff++] = a2;
      riverIdx[rOff++] = b2;
      riverIdx[rOff++] = b1;
    }
    return rOff;
  };

  let rIi = writeRibbon(upPts, 0, 0, true);
  rIi = writeRibbon(pts, upperRibbonVerts, rIi, false);

  // Add full circular Terminal Lake water disc at (LAKE_CENTER.x, LAKE_CENTER.z)
  const lakeCenterIdx = upperRibbonVerts + lowerRibbonVerts;
  riverPos[lakeCenterIdx * 3] = LAKE_CENTER.x;
  riverPos[lakeCenterIdx * 3 + 1] = LAKE_CENTER.surfaceY;
  riverPos[lakeCenterIdx * 3 + 2] = LAKE_CENTER.z;
  riverNorm[lakeCenterIdx * 3 + 1] = 1;
  riverUv[lakeCenterIdx * 2] = 0.5;
  riverUv[lakeCenterIdx * 2 + 1] = 0.5;
  riverColors[lakeCenterIdx * 4] = Math.round(deepCol.r * 255);
  riverColors[lakeCenterIdx * 4 + 1] = Math.round(deepCol.g * 255);
  riverColors[lakeCenterIdx * 4 + 2] = Math.round(deepCol.b * 255);
  riverColors[lakeCenterIdx * 4 + 3] = 235;

  const lakeRad = LAKE_CENTER.radius + 6;
  for (let s = 0; s < LAKE_SEGS; s++) {
    const ang = (s / LAKE_SEGS) * Math.PI * 2;
    const vi = lakeCenterIdx + 1 + s;
    riverPos[vi * 3] = LAKE_CENTER.x + Math.cos(ang) * lakeRad;
    riverPos[vi * 3 + 1] = LAKE_CENTER.surfaceY;
    riverPos[vi * 3 + 2] = LAKE_CENTER.z + Math.sin(ang) * lakeRad;
    riverNorm[vi * 3 + 1] = 1;
    riverUv[vi * 2] = Math.cos(ang) * 4;
    riverUv[vi * 2 + 1] = Math.sin(ang) * 4;
    riverColors[vi * 4] = Math.round(shallowCol.r * 255);
    riverColors[vi * 4 + 1] = Math.round(shallowCol.g * 255);
    riverColors[vi * 4 + 2] = Math.round(shallowCol.b * 255);
    riverColors[vi * 4 + 3] = 175;
  }
  for (let s = 0; s < LAKE_SEGS; s++) {
    const next = (s + 1) % LAKE_SEGS;
    riverIdx[rIi++] = lakeCenterIdx;
    riverIdx[rIi++] = lakeCenterIdx + 1 + next;
    riverIdx[rIi++] = lakeCenterIdx + 1 + s;
  }

  // Circular Plunge Pool basin disc seamlessly joining lower river start (`pts[0]`) at poolY
  const poolCx = WATERFALL_POS.x - Math.SQRT1_2 * 3.5;
  const poolCz = WATERFALL_POS.z - Math.SQRT1_2 * 3.5;
  riverPos[poolBaseVert * 3] = poolCx;
  riverPos[poolBaseVert * 3 + 1] = WATERFALL_POS.poolY;
  riverPos[poolBaseVert * 3 + 2] = poolCz;
  riverNorm[poolBaseVert * 3 + 1] = 1;
  riverUv[poolBaseVert * 2] = 0.5;
  riverUv[poolBaseVert * 2 + 1] = 0.5;
  riverColors[poolBaseVert * 4] = Math.round(deepCol.r * 255);
  riverColors[poolBaseVert * 4 + 1] = Math.round(deepCol.g * 255);
  riverColors[poolBaseVert * 4 + 2] = Math.round(deepCol.b * 255);
  riverColors[poolBaseVert * 4 + 3] = 235;

  const poolRad = 24.5;
  for (let s = 0; s < POOL_SEGS; s++) {
    const ang = (s / POOL_SEGS) * Math.PI * 2;
    const vi = poolBaseVert + 1 + s;
    riverPos[vi * 3] = poolCx + Math.cos(ang) * poolRad;
    riverPos[vi * 3 + 1] = WATERFALL_POS.poolY;
    riverPos[vi * 3 + 2] = poolCz + Math.sin(ang) * poolRad;
    riverNorm[vi * 3 + 1] = 1;
    riverUv[vi * 2] = Math.cos(ang) * 2.2;
    riverUv[vi * 2 + 1] = Math.sin(ang) * 2.2;
    riverColors[vi * 4] = Math.round(shallowCol.r * 255);
    riverColors[vi * 4 + 1] = Math.round(shallowCol.g * 255);
    riverColors[vi * 4 + 2] = Math.round(shallowCol.b * 255);
    riverColors[vi * 4 + 3] = 180;
  }
  for (let s = 0; s < POOL_SEGS; s++) {
    const next = (s + 1) % POOL_SEGS;
    riverIdx[rIi++] = poolBaseVert;
    riverIdx[rIi++] = poolBaseVert + 1 + next;
    riverIdx[rIi++] = poolBaseVert + 1 + s;
  }

  const riverMesh = new Mesh(device);
  riverMesh.setPositions(riverPos);
  riverMesh.setNormals(riverNorm);
  riverMesh.setUvs(0, riverUv);
  riverMesh.setColors32(riverColors);
  riverMesh.setIndices(riverIdx);
  riverMesh.update(PRIMITIVE_TRIANGLES);

  const waterMat = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    diffuseMap: textures?.waterTex,
    tiling: [1.5, 2.2],
    gloss: 0.92,
    opacity: 0.84,
    depthWrite: false,
    keyTag: textures ? 'forest-river-tex-v2' : 'forest-river-v2',
  });
  waterMat.cull = CULLFACE_NONE;
  waterMat.update();
  const riverEntity = new Entity('ForestRiverAndLake');
  riverEntity.addComponent('render', {
    meshInstances: [new MeshInstance(riverMesh, waterMat)],
    castShadows: false,
    receiveShadows: true,
  });
  if (riverEntity.render) {
    riverEntity.render.customAabb = new BoundingBox(new Vec3(0, 6, 0), new Vec3(1300, 60, 1300));
  }
  root.addChild(riverEntity);

  // 6. Stepped Curved Cracked Cliff + Multi-Stream Accelerating Waterfall + Churning Plunge Pool
  const boulderMat = materials.getToonMaterial({
    color: '#FFFFFF',
    flatShading: true,
    vertexColors: true,
    diffuseMap: textures?.rockTex,
    normalMap: textures?.rockNormalTex,
    bumpiness: 0.85,
    tiling: [0.48, 0.48],
    keyTag: textures ? 'forest-rock-grey-tex-v2' : 'forest-rock-grey-v2',
  });
  const waterfallSys = buildForestWaterfall(device, materials, terrain, collision, textures, boulderMat);
  root.addChild(waterfallSys.cliffEntity);
  root.addChild(waterfallSys.waterEntity);

  // 6b. Rugged Displaced Quarry Cliff Walls (no regular cake slices — varied heights, depths & overhangs)
  const quarryWallParts: GeometryPart[] = [];
  const quarryWallLowParts: GeometryPart[] = [];
  const quarryRubbleParts: GeometryPart[] = [];

  // Overlapping asymmetrical crags, buttresses & broken rock shelves framing West / NW / SW quarry arc
  const quarryWalls: Array<{
    x: number;
    z: number;
    yawDeg: number;
    pitchDeg: number;
    sx: number;
    sy: number;
    sz: number;
    kind: RockShapeKind;
    crack: number;
  }> = [
    { x: -34.2, z: -26.5, yawDeg: 32, pitchDeg: 4, sx: 3.9, sy: 4.9, sz: 2.7, kind: 'blockyBoulder', crack: 0.95 },
    { x: -37.2, z: -20.5, yawDeg: 64, pitchDeg: -6, sx: 3.1, sy: 6.4, sz: 2.9, kind: 'tallColumn', crack: 0.92 },
    { x: -35.8, z: -13.0, yawDeg: 82, pitchDeg: 5, sx: 4.3, sy: 4.2, sz: 3.1, kind: 'wideOutcrop', crack: 0.88 },
    { x: -40.4, z: -10.5, yawDeg: 71, pitchDeg: -4, sx: 3.8, sy: 7.4, sz: 3.2, kind: 'blockyBoulder', crack: 0.98 },
    { x: -36.8, z: -4.2, yawDeg: 103, pitchDeg: 6, sx: 3.5, sy: 5.8, sz: 2.8, kind: 'stackedSlabs', crack: 0.25 },
    { x: -41.2, z: 0.5, yawDeg: 89, pitchDeg: -5, sx: 4.2, sy: 8.1, sz: 3.4, kind: 'tallColumn', crack: 0.96 },
    { x: -35.5, z: 5.8, yawDeg: 112, pitchDeg: 3, sx: 4.0, sy: 4.7, sz: 2.9, kind: 'sharpChunk', crack: 0.9 },
    { x: -39.5, z: 10.4, yawDeg: 108, pitchDeg: -7, sx: 3.6, sy: 6.9, sz: 3.1, kind: 'wideOutcrop', crack: 0.94 },
    { x: -35.4, z: 15.6, yawDeg: 124, pitchDeg: 4, sx: 3.2, sy: 5.2, sz: 2.6, kind: 'weatheredBoulder', crack: 0.24 },
    { x: -31.8, z: 22.8, yawDeg: 148, pitchDeg: -4, sx: 4.1, sy: 5.6, sz: 2.8, kind: 'stackedSlabs', crack: 0.92 },
    { x: -25.2, z: 29.6, yawDeg: 162, pitchDeg: 5, sx: 3.5, sy: 4.5, sz: 2.5, kind: 'blockyBoulder', crack: 0.96 },
    { x: -17.4, z: 32.8, yawDeg: 179, pitchDeg: -5, sx: 4.4, sy: 5.2, sz: 2.7, kind: 'wideOutcrop', crack: 0.88 },
    { x: -9.5, z: 34.4, yawDeg: 194, pitchDeg: 6, sx: 3.1, sy: 6.1, sz: 2.6, kind: 'tallColumn', crack: 0.95 },
    { x: -1.8, z: 33.8, yawDeg: 205, pitchDeg: -4, sx: 3.7, sy: 3.9, sz: 2.4, kind: 'sharpChunk', crack: 0.22 },
    { x: -23.0, z: -31.5, yawDeg: 18, pitchDeg: 5, sx: 3.9, sy: 5.4, sz: 2.7, kind: 'wideOutcrop', crack: 0.93 },
    { x: -14.2, z: -33.2, yawDeg: 4, pitchDeg: -6, sx: 3.5, sy: 6.3, sz: 2.6, kind: 'blockyBoulder', crack: 0.96 },
    { x: -5.4, z: -33.4, yawDeg: -14, pitchDeg: 4, sx: 4.1, sy: 4.4, sz: 2.5, kind: 'stackedSlabs', crack: 0.9 },
    { x: 3.2, z: -31.8, yawDeg: -28, pitchDeg: -5, sx: 3.0, sy: 4.8, sz: 2.4, kind: 'weatheredBoulder', crack: 0.24 },
    { x: 14.5, z: -29.2, yawDeg: -42, pitchDeg: 4, sx: 3.6, sy: 4.1, sz: 2.3, kind: 'sharpChunk', crack: 0.94 },
    { x: 21.2, z: -26.4, yawDeg: -55, pitchDeg: -5, sx: 3.1, sy: 3.6, sz: 2.2, kind: 'tallColumn', crack: 0.92 },
  ];

  for (let i = 0; i < quarryWalls.length; i++) {
    const w = quarryWalls[i];
    const wy = terrain.sampleRawGroundHeight(w.x, w.z);
    const builtHi = buildFracturedRockGeometry({
      kind: w.kind,
      seed: 2100 + i * 71,
      scaleX: w.sx,
      scaleY: w.sy,
      scaleZ: w.sz,
      mossAmount: 0,
      crackAmount: w.crack,
      detailLevel: 'high',
    });
    const builtLo = buildFracturedRockGeometry({
      kind: w.kind,
      seed: 2100 + i * 71,
      scaleX: w.sx,
      scaleY: w.sy,
      scaleZ: w.sz,
      mossAmount: 0,
      crackAmount: w.crack,
      detailLevel: 'low',
    });
    quarryWallParts.push({
      geometry: builtHi.geometry,
      transform: trsMatrix(w.x, wy - 0.75, w.z, w.pitchDeg, w.yawDeg, 0),
    });
    quarryWallLowParts.push({
      geometry: builtLo.geometry,
      transform: trsMatrix(w.x, wy - 0.75, w.z, w.pitchDeg, w.yawDeg, 0),
    });
    collision.addStaticObstacle(
      CollisionWorld.createRockObbObstacle(
        `quarry-wall-${i}`,
        w.x,
        wy - 0.75,
        w.z,
        w.yawDeg,
        w.pitchDeg,
        0,
        1,
        1,
        1,
        builtHi.profile,
        false,
      ),
    );
  }

  // Irregular fallen boulder piles & angular chunks at cliff feet (clear of bays, routes & workstation)
  const quarryBoulders: Array<{
    x: number;
    z: number;
    sx: number;
    sy: number;
    sz: number;
    yaw: number;
    kind: RockShapeKind;
    crack: number;
  }> = [
    { x: -31.8, z: -7.5, sx: 1.7, sy: 1.45, sz: 1.5, yaw: 28, kind: 'blockyBoulder', crack: 0.94 },
    { x: -30.2, z: -3.2, sx: 1.25, sy: 1.15, sz: 1.15, yaw: 112, kind: 'sharpChunk', crack: 0.98 },
    { x: -31.0, z: 16.5, sx: 1.65, sy: 1.35, sz: 1.45, yaw: 52, kind: 'weatheredBoulder', crack: 0.24 },
    { x: -29.0, z: 19.8, sx: 1.2, sy: 1.25, sz: 1.1, yaw: 195, kind: 'sharpChunk', crack: 0.92 },
    { x: -11.5, z: 28.4, sx: 1.7, sy: 1.05, sz: 1.35, yaw: 80, kind: 'flatSlab', crack: 0.85 },
    { x: -7.5, z: 29.0, sx: 1.28, sy: 1.55, sz: 1.15, yaw: 140, kind: 'tallColumn', crack: 0.96 },
    { x: 18.0, z: 25.4, sx: 1.7, sy: 1.38, sz: 1.48, yaw: 35, kind: 'blockyBoulder', crack: 0.9 },
    { x: 20.6, z: 22.8, sx: 1.18, sy: 0.95, sz: 1.1, yaw: 210, kind: 'sharpChunk', crack: 0.94 },
    { x: 20.8, z: -21.2, sx: 1.52, sy: 1.25, sz: 1.4, yaw: 68, kind: 'wideOutcrop', crack: 0.25 },
    { x: 18.2, z: -23.6, sx: 1.18, sy: 1.32, sz: 1.12, yaw: 160, kind: 'blockyBoulder', crack: 0.95 },
    { x: -17.0, z: -28.4, sx: 1.45, sy: 1.2, sz: 1.3, yaw: 245, kind: 'weatheredBoulder', crack: 0.88 },
    { x: -29.2, z: -23.5, sx: 1.4, sy: 1.3, sz: 1.25, yaw: 44, kind: 'sharpChunk', crack: 0.95 },
    { x: -28.5, z: 11.2, sx: 1.32, sy: 1.18, sz: 1.22, yaw: 132, kind: 'blockyBoulder', crack: 0.92 },
    { x: 4.5, z: -27.6, sx: 1.45, sy: 1.1, sz: 1.28, yaw: 302, kind: 'flatSlab', crack: 0.88 },
  ];

  for (let i = 0; i < quarryBoulders.length; i++) {
    const b = quarryBoulders[i];
    const by = terrain.sampleRawGroundHeight(b.x, b.z);
    const builtHi = buildFracturedRockGeometry({
      kind: b.kind,
      seed: 3300 + i * 43,
      scaleX: b.sx,
      scaleY: b.sy,
      scaleZ: b.sz,
      mossAmount: 0,
      crackAmount: b.crack,
      detailLevel: 'high',
    });
    const builtLo = buildFracturedRockGeometry({
      kind: b.kind,
      seed: 3300 + i * 43,
      scaleX: b.sx,
      scaleY: b.sy,
      scaleZ: b.sz,
      mossAmount: 0,
      crackAmount: b.crack,
      detailLevel: 'low',
    });
    quarryWallParts.push({
      geometry: builtHi.geometry,
      transform: trsMatrix(b.x, by - 0.3, b.z, 0, b.yaw, 0),
    });
    quarryWallLowParts.push({
      geometry: builtLo.geometry,
      transform: trsMatrix(b.x, by - 0.3, b.z, 0, b.yaw, 0),
    });
    collision.addStaticObstacle(
      CollisionWorld.createRockObbObstacle(
        `quarry-boulder-${i}`,
        b.x,
        by - 0.3,
        b.z,
        b.yaw,
        0,
        0,
        1,
        1,
        1,
        builtHi.profile,
      ),
    );
  }

  // Scattered low flat slabs, embedded rock ledges, chipped rubble & floor stones across quarry base
  const quarryRubbleSpots: Array<[number, number, number, RockShapeKind, number]> = [
    [-29.5, -10.5, 1.15, 'flatSlab', 18],
    [-29, 2.5, 1.25, 'rubbleCluster', 85],
    [-27.5, 12, 1.1, 'rubbleCluster', 140],
    [-24, 24.5, 1.35, 'flatSlab', 220],
    [-19, 26, 1.2, 'rubbleCluster', 40],
    [-3.5, 27, 1.25, 'flatSlab', 110],
    [14.5, 23.5, 1.1, 'rubbleCluster', 290],
    [17, -18, 1.15, 'rubbleCluster', 65],
    [22.5, -17, 1.25, 'flatSlab', 155],
    [-13, -27.5, 1.1, 'rubbleCluster', 250],
    [-28.5, -15, 0.95, 'sharpChunk', 310],
    [-21, 9, 0.95, 'rubbleCluster', 75],
    [-24.5, -2.5, 1.35, 'flatSlab', 105],
    [-26.2, 6.2, 1.2, 'flatSlab', 240],
    [-22.5, -10.0, 0.9, 'rubbleCluster', 35],
    [-16.5, 22.8, 1.15, 'flatSlab', 62],
    [-5.0, 23.5, 1.2, 'rubbleCluster', 148],
    [4.2, 22.0, 1.3, 'flatSlab', 185],
    [21.8, 16.5, 1.1, 'rubbleCluster', 274],
    [24.5, -10.2, 1.25, 'flatSlab', 330],
    [12.0, -25.8, 1.1, 'rubbleCluster', 92],
    [-4.5, -26.2, 1.15, 'flatSlab', 12],
    [-29.0, -20.5, 1.0, 'rubbleCluster', 202],
  ];
  for (let i = 0; i < quarryRubbleSpots.length; i++) {
    const [rx, rz, rs, rKind, rYaw] = quarryRubbleSpots[i];
    const ry = terrain.sampleRawGroundHeight(rx, rz);
    const built = buildFracturedRockGeometry({
      kind: rKind,
      seed: 4400 + i * 29,
      scaleX: rs,
      scaleY: rs * 0.48,
      scaleZ: rs,
      mossAmount: 0,
      crackAmount: 0.9,
    });
    quarryRubbleParts.push({
      geometry: built.geometry,
      transform: trsMatrix(rx, ry - 0.16, rz, 0, rYaw, 0),
    });
    collision.addStaticObstacle(
      CollisionWorld.createRockObbObstacle(
        `quarry-rubble-${i}`,
        rx,
        ry - 0.16,
        rz,
        rYaw,
        0,
        0,
        1,
        1,
        1,
        built.profile,
        true,
      ),
    );
  }

  // Hardware-instanced cluster & scattered quarry stones (~64 stones, 1 draw call, clear of bays/paths/dig piles)
  const quarryScatterBase = buildFracturedRockGeometry({
    kind: 'sharpChunk',
    seed: 5511,
    scaleX: 0.72,
    scaleY: 0.56,
    scaleZ: 0.68,
    mossAmount: 0,
    crackAmount: 0.94,
    detailLevel: 'low',
  });
  const quarryScatterMesh = mergeGeometries(device, [{ geometry: quarryScatterBase.geometry }], true);
  const MAX_QUARRY_SCATTER = 72;
  const quarryScatter = makeInstancedEntity(
    device,
    'QuarryScatteredRocks',
    quarryScatterMesh,
    boulderMat,
    MAX_QUARRY_SCATTER,
    false,
  );
  const qsPos = new Vec3();
  const qsRot = new Quat();
  const qsScl = new Vec3();
  const qsMat = new Mat4();
  let nQuarryScatter = 0;
  for (let i = 0; i < 120 && nQuarryScatter < MAX_QUARRY_SCATTER; i++) {
    const ang = hash2d(i, 19, 1) * Math.PI * 2;
    const rad = 18.5 + hash2d(i, 23, 2) * 19.5;
    const wx = Math.cos(ang) * rad;
    const wz = Math.sin(ang) * rad;
    // Keep vehicle parking bays, workstation doorway, east bridge road, SE ramp, and dig stockpiles clear
    if (wx >= -21 && wx <= 13 && wz >= -27 && wz <= 5) continue;
    if (Math.hypot(wx + 24, wz + 19.5) < 7.2) continue;
    if (wx > 10 && Math.abs(wz) < 10.2) continue;
    if (wx > 3 && wz > 9.5 && wz < 27) continue;
    if (Math.hypot(wx + 14, wz - 14) < 9.2 || Math.hypot(wx - 14, wz - 18) < 8.8 || Math.hypot(wx - 12, wz + 24) < 8.2) continue;

    const wy = terrain.sampleRawGroundHeight(wx, wz);
    const sRoll = hash2d(i, 41, 3);
    const sx = 0.52 + sRoll * 1.15;
    const sy = 0.36 + hash2d(i, 43, 4) * 0.92;
    const sz = 0.52 + hash2d(i, 47, 5) * 1.1;
    const qPitch = (hash2d(i, 53, 6) - 0.5) * 18;
    const qYaw = hash2d(i, 59, 7) * 360;
    const qRoll = (hash2d(i, 61, 8) - 0.5) * 16;
    qsPos.set(wx, wy - 0.12 * sy, wz);
    setSlopeRotationQuat(qsRot, qYaw, qPitch, qRoll);
    qsScl.set(sx, sy, sz);
    qsMat.setTRS(qsPos, qsRot, qsScl);
    quarryScatter.matrices.set(qsMat.data, nQuarryScatter++ * 16);

    const estH = quarryScatterBase.height * sy * 0.85;
    if (estH >= 0.22) {
      collision.addStaticObstacle(
        CollisionWorld.createRockObbObstacle(
          `quarry-scatter-${nQuarryScatter}`,
          wx,
          wy - 0.12 * sy,
          wz,
          qYaw,
          qPitch,
          qRoll,
          sx,
          sy,
          sz,
          quarryScatterBase.profile,
        ),
      );
    }
  }
  uploadMatrixBatch(quarryScatter.vb, quarryScatter.mi, quarryScatter.matrices, nQuarryScatter, quarryScatter.entity, 6, 4);
  root.addChild(quarryScatter.entity);

  const quarryWallMeshHi = mergeGeometries(device, quarryWallParts, true);
  const quarryWallMeshLo = mergeGeometries(device, quarryWallLowParts, true);
  const quarryWallMi = new MeshInstance(quarryWallMeshHi, boulderMat);
  const quarryWallsEntity = new Entity('QuarryWallsAndBoulders');
  quarryWallsEntity.addComponent('render', {
    meshInstances: [quarryWallMi],
    castShadows: true,
    receiveShadows: true,
  });
  root.addChild(quarryWallsEntity);

  const quarryRubbleEntity = new Entity('QuarryFloorSlabsAndRubble');
  quarryRubbleEntity.addComponent('render', {
    meshInstances: [new MeshInstance(mergeGeometries(device, quarryRubbleParts, true), boulderMat)],
    castShadows: false,
    receiveShadows: true,
  });
  root.addChild(quarryRubbleEntity);

  // 6c. Enterable Quarry Workstation Shed at (-24, -20) with Workbench, Tools, Fuel Drums & Lights
  const wsX = -24;
  const wsZ = -20;
  const wsFloorY = 0.34;
  const wsParts: GeometryPart[] = [
    // Concrete pad
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(2.8, 0.14, 2.3) }),
      transform: trsMatrix(wsX, 0.25, wsZ),
      colorHex: '#94989E',
    },
    // Back wall (-Z)
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(2.75, 1.4, 0.14) }),
      transform: trsMatrix(wsX, wsFloorY + 1.4, wsZ - 2.16),
      colorHex: '#D8CFC2',
    },
    // Left wall (-X) & Right wall (+X)
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(0.14, 1.4, 2.2) }),
      transform: trsMatrix(wsX - 2.66, wsFloorY + 1.4, wsZ),
      colorHex: '#D8CFC2',
    },
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(0.14, 1.4, 2.2) }),
      transform: trsMatrix(wsX + 2.66, wsFloorY + 1.4, wsZ),
      colorHex: '#D8CFC2',
    },
    // Front door piers (wide 2.4m walk-in doorway centered at wsX)
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(0.76, 1.4, 0.14) }),
      transform: trsMatrix(wsX - 1.98, wsFloorY + 1.4, wsZ + 2.16),
      colorHex: '#19C8C8',
    },
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(0.76, 1.4, 0.14) }),
      transform: trsMatrix(wsX + 1.98, wsFloorY + 1.4, wsZ + 2.16),
      colorHex: '#19C8C8',
    },
    // Door header beam + sloped corrugated metal roof & front awning
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(1.25, 0.28, 0.15) }),
      transform: trsMatrix(wsX, wsFloorY + 2.55, wsZ + 2.16),
      colorHex: '#E8323C',
    },
    {
      geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(3.15, 0.1, 2.85), radius: 0.04 }),
      transform: trsMatrix(wsX, wsFloorY + 2.95, wsZ + 0.15, 6, 0, 0),
      colorHex: '#3D4852',
    },
    // Interior Workbench along back wall
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(1.35, 0.08, 0.42) }),
      transform: trsMatrix(wsX + 0.3, wsFloorY + 0.88, wsZ - 1.6),
      colorHex: '#8C5B35',
    },
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(0.1, 0.42, 0.36) }),
      transform: trsMatrix(wsX - 0.85, wsFloorY + 0.44, wsZ - 1.6),
      colorHex: '#383E46',
    },
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(0.1, 0.42, 0.36) }),
      transform: trsMatrix(wsX + 1.45, wsFloorY + 0.44, wsZ - 1.6),
      colorHex: '#383E46',
    },
    // Red Toolbox + Bench Vice + Wall Tools Rack (shovel, pickaxe, wrench silhouettes)
    {
      geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.32, 0.16, 0.18), radius: 0.03 }),
      transform: trsMatrix(wsX - 0.25, wsFloorY + 1.1, wsZ - 1.62),
      colorHex: PALETTE.truckRed,
    },
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(0.12, 0.12, 0.12) }),
      transform: trsMatrix(wsX + 0.95, wsFloorY + 1.06, wsZ - 1.42),
      colorHex: '#4E5763',
    },
    // Pegboard & hung tools on back/right wall
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(1.15, 0.42, 0.04) }),
      transform: trsMatrix(wsX + 0.3, wsFloorY + 1.55, wsZ - 1.98),
      colorHex: '#4B525B',
    },
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(0.05, 0.48, 0.05) }),
      transform: trsMatrix(wsX + 2.38, wsFloorY + 0.9, wsZ - 0.4, 0, 0, 8),
      colorHex: '#8A5A32',
    },
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(0.16, 0.22, 0.04) }),
      transform: trsMatrix(wsX + 2.36, wsFloorY + 0.34, wsZ - 0.4),
      colorHex: '#A7B1BC',
    },
    // Fuel Drums inside back-left & beside entrance
    {
      geometry: new CylinderGeometry({ radius: 0.34, height: 0.96, capSegments: 12 }),
      transform: trsMatrix(wsX - 1.85, wsFloorY + 0.48, wsZ - 1.45),
      colorHex: PALETTE.truckRed,
    },
    {
      geometry: new CylinderGeometry({ radius: 0.34, height: 0.96, capSegments: 12 }),
      transform: trsMatrix(wsX - 1.85, wsFloorY + 0.48, wsZ - 0.55),
      colorHex: '#F2A91A',
    },
    {
      geometry: new CylinderGeometry({ radius: 0.34, height: 0.96, capSegments: 12 }),
      transform: trsMatrix(wsX + 3.2, wsFloorY + 0.48, wsZ + 1.3),
      colorHex: PALETTE.truckRed,
    },
  ];
  const wsMat = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    diffuseMap: textures?.vehicleAtlas,
    keyTag: textures ? 'workstation-atlas' : 'workstation-notex',
  });
  const wsLightsMesh = mergeGeometries(
    device,
    [
      // Ceiling work light tube + exterior porch lamp above door
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.95, 0.06, 0.14) }),
        transform: trsMatrix(wsX, wsFloorY + 2.66, wsZ - 0.2),
        colorHex: '#FFF6CA',
      },
      {
        geometry: new SphereGeometry({ radius: 0.14, latitudeBands: 6, longitudeBands: 8 }),
        transform: trsMatrix(wsX, wsFloorY + 2.48, wsZ + 2.42),
        colorHex: '#FFE27A',
      },
    ],
    false,
  );
  const workstationEntity = new Entity('QuarryWorkstation');
  workstationEntity.addComponent('render', {
    meshInstances: [
      new MeshInstance(mergeGeometries(device, wsParts, true), wsMat),
      new MeshInstance(wsLightsMesh, materials.getGlowingLightMaterial('#FFF4B8', 1.5)),
    ],
    castShadows: true,
    receiveShadows: true,
  });
  root.addChild(workstationEntity);

  // Wall & furniture colliders (leaving the 2.4m front doorway & center floor completely walkable!)
  collision.addStaticObstacle({
    id: 'ws-wall-back',
    kind: 'obb',
    x: wsX,
    z: wsZ - 2.16,
    halfWidth: 2.8,
    halfLength: 0.35,
    yawRad: 0,
    minY: 0,
    maxY: 3.6,
  });
  collision.addStaticObstacle({
    id: 'ws-wall-left',
    kind: 'obb',
    x: wsX - 2.66,
    z: wsZ,
    halfWidth: 0.32,
    halfLength: 2.25,
    yawRad: 0,
    minY: 0,
    maxY: 3.6,
  });
  collision.addStaticObstacle({
    id: 'ws-wall-right',
    kind: 'obb',
    x: wsX + 2.66,
    z: wsZ,
    halfWidth: 0.32,
    halfLength: 2.25,
    yawRad: 0,
    minY: 0,
    maxY: 3.6,
  });
  collision.addStaticObstacle({
    id: 'ws-pier-fl',
    kind: 'obb',
    x: wsX - 1.98,
    z: wsZ + 2.16,
    halfWidth: 0.8,
    halfLength: 0.3,
    yawRad: 0,
    minY: 0,
    maxY: 3.6,
  });
  collision.addStaticObstacle({
    id: 'ws-pier-fr',
    kind: 'obb',
    x: wsX + 1.98,
    z: wsZ + 2.16,
    halfWidth: 0.8,
    halfLength: 0.3,
    yawRad: 0,
    minY: 0,
    maxY: 3.6,
  });
  collision.addStaticObstacle({
    id: 'ws-workbench',
    kind: 'obb',
    x: wsX + 0.3,
    z: wsZ - 1.6,
    halfWidth: 1.38,
    halfLength: 0.45,
    yawRad: 0,
    minY: 0,
    maxY: 1.6,
  });
  collision.addStaticObstacle({
    id: 'ws-drum-out',
    kind: 'circle',
    x: wsX + 3.2,
    z: wsZ + 1.3,
    radius: 0.42,
    minY: 0,
    maxY: 1.5,
  });

  // 7. Varied Instanced Forest Vegetation, Reeds, Rocks & Fallen Logs (streamed per 48m chunk)
  const treeTexMat = materials.getToonMaterial({
    color: '#FFFFFF',
    flatShading: true,
    vertexColors: true,
    diffuseMap: textures?.barkTex,
    tiling: [1, 2],
    keyTag: textures ? 'forest-bark' : 'forest-bark-notex',
  });
  const leafTexMat = materials.getToonMaterial({
    color: '#FFFFFF',
    flatShading: true,
    vertexColors: true,
    diffuseMap: textures?.leafTex,
    tiling: [2, 2],
    keyTag: textures ? 'forest-leaves' : 'forest-leaves-notex',
  });

  const fractalTrees = createFractalTreeLibrary(device, materials, textures);
  const bushMesh = mergeGeometries(
    device,
    [
      {
        geometry: new SphereGeometry({ radius: 0.85, latitudeBands: 5, longitudeBands: 7 }),
        transform: trsMatrix(0, 0.55, 0, 0, 0, 0, 1.25, 0.8, 1.15),
        colorHex: '#4E993E',
      },
      {
        geometry: new SphereGeometry({ radius: 0.62, latitudeBands: 4, longitudeBands: 6 }),
        transform: trsMatrix(0.55, 0.45, 0.35),
        colorHex: '#63B04B',
      },
    ],
    true,
  );
  const grassMesh = mergeGeometries(
    device,
    [
      {
        geometry: new ConeGeometry({ baseRadius: 0.32, height: 0.75, capSegments: 4 }),
        transform: trsMatrix(0, 0.36, 0, 10, 0, 12),
        colorHex: '#67BC45',
      },
      {
        geometry: new ConeGeometry({ baseRadius: 0.26, height: 0.62, capSegments: 4 }),
        transform: trsMatrix(0.16, 0.3, -0.1, -12, 45, -14),
        colorHex: '#84CE52',
      },
    ],
    true,
  );
  const reedMesh = mergeGeometries(
    device,
    [
      {
        geometry: new CylinderGeometry({ radius: 0.04, height: 1.65, capSegments: 5 }),
        transform: trsMatrix(-0.14, 0.8, 0, 5, 0, 8),
        colorHex: '#6C9B44',
      },
      {
        geometry: new CylinderGeometry({ radius: 0.04, height: 1.45, capSegments: 5 }),
        transform: trsMatrix(0.16, 0.72, 0.1, -6, 0, -7),
        colorHex: '#7DAA4E',
      },
      {
        geometry: new CylinderGeometry({ radius: 0.075, height: 0.28, capSegments: 6 }),
        transform: trsMatrix(-0.22, 1.52, -0.05, 5, 0, 8),
        colorHex: '#7D4E2D',
      },
    ],
    true,
  );
  // 3 distinct fractured grey forest rock pools (weathered/blocky mossy boulders, slabs/outcrops, sharp rubble)
  const builtForestBoulder = buildFracturedRockGeometry({
    kind: 'weatheredBoulder',
    seed: 6101,
    scaleX: 1.05,
    scaleY: 0.95,
    scaleZ: 1.0,
    mossAmount: 0.45,
  });
  const builtForestSlab = buildFracturedRockGeometry({
    kind: 'stackedSlabs',
    seed: 6202,
    scaleX: 1.0,
    scaleY: 0.9,
    scaleZ: 0.95,
    mossAmount: 0.35,
  });
  const builtForestChunk = buildFracturedRockGeometry({
    kind: 'sharpChunk',
    seed: 6303,
    scaleX: 0.82,
    scaleY: 0.72,
    scaleZ: 0.78,
    mossAmount: 0.25,
  });

  const rockBoulderMesh = mergeGeometries(device, [{ geometry: builtForestBoulder.geometry }], true);
  const rockSlabMesh = mergeGeometries(device, [{ geometry: builtForestSlab.geometry }], true);
  const rockChunkMesh = mergeGeometries(device, [{ geometry: builtForestChunk.geometry }], true);

  const logMesh = mergeGeometries(
    device,
    [
      {
        geometry: new CylinderGeometry({ radius: 0.36, height: 4.2, capSegments: 8 }),
        transform: trsMatrix(0, 0.32, 0, 90, 0, 0),
        colorHex: '#7A5130',
        uvScale: 2,
      },
      {
        geometry: new CylinderGeometry({ radius: 0.16, height: 1.1, capSegments: 6 }),
        transform: trsMatrix(0.35, 0.48, 0.8, 25, 0, -55),
        colorHex: '#664326',
      },
    ],
    true,
  );

  const MAX_NEAR_VARIANT = 36;
  const MAX_MID_SPECIES = 160;
  const MAX_FAR_BILLBOARD = 260;
  const MAX_BUSHES = 220;
  const MAX_GRASS = 320;
  const MAX_REEDS = 150;
  const MAX_ROCK_BOULDERS = 65;
  const MAX_ROCK_SLABS = 45;
  const MAX_ROCK_CHUNKS = 55;
  const MAX_LOGS = 80;

  const nearTreePools = fractalTrees.variants.map((v) => {
    const batch = makeInstancedEntity(
      device,
      `FractalTree-${v.species}-${v.variantIndex}`,
      v.mesh,
      fractalTrees.treeMat,
      MAX_NEAR_VARIANT,
      v.variantIndex === 0,
    );
    root.addChild(batch.entity);
    return batch;
  });
  const speciesOrder: readonly TreeSpecies[] = ['pine', 'oak', 'birch'];
  const midTreePools: Record<TreeSpecies, ReturnType<typeof makeInstancedEntity>> = {
    pine: makeInstancedEntity(device, 'FractalTreeMid-pine', fractalTrees.midMeshes.pine, fractalTrees.treeMat, MAX_MID_SPECIES, false),
    oak: makeInstancedEntity(device, 'FractalTreeMid-oak', fractalTrees.midMeshes.oak, fractalTrees.treeMat, MAX_MID_SPECIES, false),
    birch: makeInstancedEntity(device, 'FractalTreeMid-birch', fractalTrees.midMeshes.birch, fractalTrees.treeMat, MAX_MID_SPECIES, false),
  };
  const billboardTreePools: Record<TreeSpecies, ReturnType<typeof makeInstancedEntity>> = {
    pine: makeInstancedEntity(device, 'FractalTreeBillboard-pine', fractalTrees.billboardMeshes.pine, fractalTrees.billboardMat, MAX_FAR_BILLBOARD, false),
    oak: makeInstancedEntity(device, 'FractalTreeBillboard-oak', fractalTrees.billboardMeshes.oak, fractalTrees.billboardMat, MAX_FAR_BILLBOARD, false),
    birch: makeInstancedEntity(device, 'FractalTreeBillboard-birch', fractalTrees.billboardMeshes.birch, fractalTrees.billboardMat, MAX_FAR_BILLBOARD, false),
  };
  for (const sp of speciesOrder) {
    root.addChild(midTreePools[sp].entity);
    root.addChild(billboardTreePools[sp].entity);
  }

  const bushes = makeInstancedEntity(device, 'ForestBushes', bushMesh, leafTexMat, MAX_BUSHES, false);
  const grass = makeInstancedEntity(device, 'ForestGrass', grassMesh, leafTexMat, MAX_GRASS, false);
  const reeds = makeInstancedEntity(device, 'RiverBankReeds', reedMesh, leafTexMat, MAX_REEDS, false);
  const rockBoulders = makeInstancedEntity(device, 'ForestRockBoulders', rockBoulderMesh, boulderMat, MAX_ROCK_BOULDERS, false);
  const rockSlabs = makeInstancedEntity(device, 'ForestRockSlabs', rockSlabMesh, boulderMat, MAX_ROCK_SLABS, false);
  const rockChunks = makeInstancedEntity(device, 'ForestRockChunks', rockChunkMesh, boulderMat, MAX_ROCK_CHUNKS, false);
  const logs = makeInstancedEntity(device, 'ForestLogs', logMesh, treeTexMat, MAX_LOGS, false);

  root.addChild(bushes.entity);
  root.addChild(grass.entity);
  root.addChild(reeds.entity);
  root.addChild(rockBoulders.entity);
  root.addChild(rockSlabs.entity);
  root.addChild(rockChunks.entity);
  root.addChild(logs.entity);

  const tmpMat = new Mat4();
  const tmpPos = new Vec3();
  const tmpRot = new Quat();
  const tmpScl = new Vec3();
  const tmpNorm = new Vec3();
  const waterOffset = new Vec2(0, 0);
  const rapidFoamSpots: Array<{ x: number; y: number; z: number }> = [];

  interface TreePlacement {
    wx: number;
    wy: number;
    wz: number;
    scale: number;
    yaw: number;
    speciesIdx: number;
    variantIndex: number;
    matrix16: Float32Array;
  }
  const treePlacements: TreePlacement[] = [];
  const nearCounts = new Array<number>(fractalTrees.variants.length).fill(0);
  const midCounts: Record<TreeSpecies, number> = { pine: 0, oak: 0, birch: 0 };
  const farCounts: Record<TreeSpecies, number> = { pine: 0, oak: 0, birch: 0 };

  let currentTileX = Number.NaN;
  let currentTileZ = Number.NaN;
  let lastLodX = Number.NaN;
  let lastLodZ = Number.NaN;

  const updateTreeLodBuckets = (focusX: number, focusZ: number) => {
    nearCounts.fill(0);
    midCounts.pine = 0;
    midCounts.oak = 0;
    midCounts.birch = 0;
    farCounts.pine = 0;
    farCounts.oak = 0;
    farCounts.birch = 0;

    // Keep quarry clearing crisp and comfortably below 80 DCs even with all vehicles in view
    const inQuarryZone = Math.hypot(focusX, focusZ) < 60;
    const nearRadius = inQuarryZone ? 0 : lowWaterMode ? 24 : 42;
    const midRadius = lowWaterMode ? 70 : 108;
    const nearRadiusSq = nearRadius * nearRadius;
    const midRadiusSq = midRadius * midRadius;

    for (let i = 0; i < treePlacements.length; i++) {
      const tp = treePlacements[i];
      const dx = tp.wx - focusX;
      const dz = tp.wz - focusZ;
      const distSq = dx * dx + dz * dz;
      const sp = speciesOrder[tp.speciesIdx];

      if (distSq <= nearRadiusSq) {
        const poolIdx = tp.speciesIdx * 3 + tp.variantIndex;
        const n = nearCounts[poolIdx];
        if (n < MAX_NEAR_VARIANT) {
          nearTreePools[poolIdx].matrices.set(tp.matrix16, n * 16);
          nearCounts[poolIdx] = n + 1;
          continue;
        }
      }

      if (distSq <= midRadiusSq && midCounts[sp] < MAX_MID_SPECIES) {
        midTreePools[sp].matrices.set(tp.matrix16, midCounts[sp]++ * 16);
      } else if (farCounts[sp] < MAX_FAR_BILLBOARD) {
        billboardTreePools[sp].matrices.set(tp.matrix16, farCounts[sp]++ * 16);
      }
    }

    for (let i = 0; i < fractalTrees.variants.length; i++) {
      uploadMatrixBatch(
        nearTreePools[i].vb,
        nearTreePools[i].mi,
        nearTreePools[i].matrices,
        nearCounts[i],
        nearTreePools[i].entity,
        8,
        14,
      );
    }
    for (const sp of speciesOrder) {
      uploadMatrixBatch(
        midTreePools[sp].vb,
        midTreePools[sp].mi,
        midTreePools[sp].matrices,
        midCounts[sp],
        midTreePools[sp].entity,
        10,
        14,
      );
      uploadMatrixBatch(
        billboardTreePools[sp].vb,
        billboardTreePools[sp].mi,
        billboardTreePools[sp].matrices,
        farCounts[sp],
        billboardTreePools[sp].entity,
        10,
        14,
      );
    }
    lastLodX = focusX;
    lastLodZ = focusZ;
  };

  const populateNearbyProps = (centerTileX: number, centerTileZ: number, focusX = 0, focusZ = 0) => {
    treePlacements.length = 0;
    let nBush = 0;
    let nGrass = 0;
    let nReed = 0;
    let nRockBoulders = 0;
    let nRockSlabs = 0;
    let nRockChunks = 0;
    let nLog = 0;
    rapidFoamSpots.length = 0;
    const streamedObstacles: StaticObstacle[] = [];

    for (let dz = -FOREST_STREAM_RADIUS; dz <= FOREST_STREAM_RADIUS; dz++) {
      for (let dx = -FOREST_STREAM_RADIUS; dx <= FOREST_STREAM_RADIUS; dx++) {
        const cx = centerTileX + dx;
        const cz = centerTileZ + dz;
        if (cx < 0 || cx >= FOREST_CHUNKS_PER_SIDE || cz < 0 || cz >= FOREST_CHUNKS_PER_SIDE) continue;

        const baseWx = -FOREST_HALF_SIZE + cx * FOREST_CHUNK_WORLD;
        const baseWz = -FOREST_HALF_SIZE + cz * FOREST_CHUNK_WORLD;

        for (let i = 0; i < 8; i++) {
          const rx = hash2d(cx, cz, 10 + i * 3);
          const rz = hash2d(cx, cz, 11 + i * 3);
          const wx = baseWx + rx * FOREST_CHUNK_WORLD;
          const wz = baseWz + rz * FOREST_CHUNK_WORLD;
          const proc = sampleProceduralForest(wx, wz);

          if (proc.clearingFactor > 0.22 || proc.riverDist < proc.riverHalfW + 4.5 || proc.waterfallBlocked) continue;
          if (Math.abs(wz) < 11.0 && wx > 32 && wx < 118) continue;
          if (proc.meadowFactor > 0.72 && hash2d(cx, cz, 99 + i) > 0.35) continue;

          const wy = terrain.sampleRawGroundHeight(wx, wz);
          terrain.sampleNormal(wx, wz, tmpNorm);
          if (tmpNorm.y < 0.72) continue;
          const scale = 0.8 + hash2d(cx, cz, 50 + i) * 0.65;
          const yaw = hash2d(cx, cz, 80 + i) * 360;
          const kindRoll = hash2d(cx, cz, 120 + i);
          const varRoll = hash2d(cx, cz, 145 + i);

          tmpPos.set(wx, wy - 0.1, wz);
          tmpRot.setFromEulerAngles(0, yaw, 0);
          tmpScl.set(scale, scale, scale);
          tmpMat.setTRS(tmpPos, tmpRot, tmpScl);

          const speciesIdx = kindRoll < 0.44 ? 0 : kindRoll < 0.76 ? 1 : 2;
          const variantIndex = Math.min(2, Math.floor(varRoll * 3));
          const trunkBaseR = fractalTrees.variants[speciesIdx * 3 + variantIndex].trunkBaseRadius;

          treePlacements.push({
            wx,
            wy,
            wz,
            scale,
            yaw,
            speciesIdx,
            variantIndex,
            matrix16: new Float32Array(tmpMat.data),
          });

          // Collide with trunk only, never branches or leaf canopy
          streamedObstacles.push({
            id: `${speciesOrder[speciesIdx]}-${cx}-${cz}-${i}`,
            kind: 'circle',
            x: wx,
            z: wz,
            radius: Math.max(0.24, trunkBaseR * 0.96 * scale),
            minY: wy,
            maxY: wy + 3.8 * scale,
          });
        }

        // Bushes, Grass & Riverbank Reeds
        for (let i = 0; i < 12; i++) {
          const wx = baseWx + hash2d(cx, cz, 200 + i * 2) * FOREST_CHUNK_WORLD;
          const wz = baseWz + hash2d(cx, cz, 201 + i * 2) * FOREST_CHUNK_WORLD;
          const proc = sampleProceduralForest(wx, wz);

          // Reeds grow right along moist riverbanks & plunge pool edges
          if (
            proc.riverDist >= proc.riverHalfW - 0.5 &&
            proc.riverDist <= proc.riverHalfW + 5.5 &&
            nReed < MAX_REEDS
          ) {
            const rwy = terrain.sampleRawGroundHeight(wx, wz);
            tmpPos.set(wx, rwy - 0.08, wz);
            tmpRot.setFromEulerAngles(0, hash2d(cx, cz, 240 + i) * 360, 0);
            const rScl = 0.8 + hash2d(cx, cz, 250 + i) * 0.5;
            tmpScl.set(rScl, rScl, rScl);
            tmpMat.setTRS(tmpPos, tmpRot, tmpScl);
            reeds.matrices.set(tmpMat.data, nReed++ * 16);
            continue;
          }

          if (proc.clearingFactor > 0.6 || proc.riverDist < proc.riverHalfW + 3.2 || proc.waterfallBlocked) continue;
          if (Math.abs(wz) < 6.5 && wx > 32 && wx < 116) continue;

          const wy = terrain.sampleRawGroundHeight(wx, wz);
          if (wy <= proc.waterSurfaceY + 0.16) continue;
          terrain.sampleNormal(wx, wz, tmpNorm);
          if (tmpNorm.y < 0.78) continue;

          const scl = 0.75 + hash2d(cx, cz, 260 + i) * 0.6;
          tmpPos.set(wx, wy - 0.14, wz);
          tmpRot.setFromEulerAngles(0, hash2d(cx, cz, 290 + i) * 360, 0);
          tmpScl.set(scl, scl, scl);
          tmpMat.setTRS(tmpPos, tmpRot, tmpScl);
          if (nGrass < MAX_GRASS) grass.matrices.set(tmpMat.data, nGrass++ * 16);

          if (i < 6 && proc.clearingFactor < 0.3 && tmpNorm.y > 0.88 && nBush < MAX_BUSHES) {
            bushes.matrices.set(tmpMat.data, nBush++ * 16);
          }
        }

        // Varied fractured grey forest rocks & river rapid boulders (non-conical)
        for (let i = 0; i < 4; i++) {
          const wx = baseWx + hash2d(cx, cz, 340 + i * 2) * FOREST_CHUNK_WORLD;
          const wz = baseWz + hash2d(cx, cz, 341 + i * 2) * FOREST_CHUNK_WORLD;
          const proc = sampleProceduralForest(wx, wz);
          if (proc.clearingFactor > 0.35 || proc.waterfallBlocked) continue;
          if (Math.abs(wz) < 11.0 && wx > 32 && wx < 118) continue;

          const wy = terrain.sampleRawGroundHeight(wx, wz);
          const inWaterEdge = proc.riverDist < proc.riverHalfW + 1.5 && i === 0;
          if (!inWaterEdge && proc.riverDist < proc.riverHalfW + 2.5) continue;

          const roll = hash2d(cx, cz, 360 + i);
          const sclX = (inWaterEdge ? 0.65 : 0.85) + hash2d(cx, cz, 380 + i) * 0.75;
          const sclY = (inWaterEdge ? 0.6 : 0.75) + hash2d(cx, cz, 385 + i) * 0.65;
          const sclZ = (inWaterEdge ? 0.65 : 0.85) + hash2d(cx, cz, 390 + i) * 0.75;
          const pitchTilt = (hash2d(cx, cz, 395 + i) - 0.5) * 14;
          const rockYaw = hash2d(cx, cz, 400 + i) * 360;
          tmpPos.set(wx, wy - 0.24, wz);
          setSlopeRotationQuat(tmpRot, rockYaw, pitchTilt, 0);
          tmpScl.set(sclX, sclY, sclZ);
          tmpMat.setTRS(tmpPos, tmpRot, tmpScl);

          let rockProfile = builtForestBoulder.profile;
          if (roll < 0.45 && nRockBoulders < MAX_ROCK_BOULDERS) {
            rockBoulders.matrices.set(tmpMat.data, nRockBoulders++ * 16);
            rockProfile = builtForestBoulder.profile;
          } else if (roll < 0.72 && nRockSlabs < MAX_ROCK_SLABS) {
            rockSlabs.matrices.set(tmpMat.data, nRockSlabs++ * 16);
            rockProfile = builtForestSlab.profile;
          } else if (nRockChunks < MAX_ROCK_CHUNKS) {
            rockChunks.matrices.set(tmpMat.data, nRockChunks++ * 16);
            rockProfile = builtForestChunk.profile;
          } else {
            continue;
          }

          if (inWaterEdge) {
            rapidFoamSpots.push({ x: wx, y: proc.waterSurfaceY + 0.18, z: wz });
          }

          streamedObstacles.push(
            CollisionWorld.createRockObbObstacle(
              `rock-${cx}-${cz}-${i}`,
              wx,
              wy - 0.24,
              wz,
              rockYaw,
              pitchTilt,
              0,
              sclX,
              sclY,
              sclZ,
              rockProfile,
            ),
          );
        }

        // Fallen Logs
        for (let i = 0; i < 2; i++) {
          if (nLog >= MAX_LOGS) break;
          if (hash2d(cx, cz, 450 + i) > 0.65) continue;
          const wx = baseWx + hash2d(cx, cz, 470 + i * 2) * FOREST_CHUNK_WORLD;
          const wz = baseWz + hash2d(cx, cz, 471 + i * 2) * FOREST_CHUNK_WORLD;
          const proc = sampleProceduralForest(wx, wz);
          if (proc.clearingFactor > 0.28 || proc.riverDist < proc.riverHalfW + 3.5 || proc.waterfallBlocked) continue;
          if (Math.abs(wz) < 7.5 && wx > 30 && wx < 115) continue;

          terrain.sampleNormal(wx, wz, tmpNorm);
          if (tmpNorm.y < 0.82) continue;

          const wy = terrain.sampleRawGroundHeight(wx, wz);
          const yaw = hash2d(cx, cz, 500 + i) * 360;
          tmpPos.set(wx, wy - 0.04, wz);
          tmpRot.setFromEulerAngles(0, yaw, 0);
          tmpScl.set(1, 1, 1);
          tmpMat.setTRS(tmpPos, tmpRot, tmpScl);
          logs.matrices.set(tmpMat.data, nLog++ * 16);

          streamedObstacles.push({
            id: `log-${cx}-${cz}-${i}`,
            kind: 'obb',
            x: wx,
            z: wz,
            halfWidth: 0.36,
            halfLength: 2.08,
            yawRad: (yaw * Math.PI) / 180,
            minY: wy - 0.12,
            maxY: wy + 0.64,
          });
        }
      }
    }

    updateTreeLodBuckets(focusX, focusZ);
    uploadMatrixBatch(bushes.vb, bushes.mi, bushes.matrices, nBush, bushes.entity, 4, 4);
    uploadMatrixBatch(grass.vb, grass.mi, grass.matrices, nGrass, grass.entity, 4, 4);
    uploadMatrixBatch(reeds.vb, reeds.mi, reeds.matrices, nReed, reeds.entity, 4, 4);
    uploadMatrixBatch(rockBoulders.vb, rockBoulders.mi, rockBoulders.matrices, nRockBoulders, rockBoulders.entity, 6, 6);
    uploadMatrixBatch(rockSlabs.vb, rockSlabs.mi, rockSlabs.matrices, nRockSlabs, rockSlabs.entity, 6, 6);
    uploadMatrixBatch(rockChunks.vb, rockChunks.mi, rockChunks.matrices, nRockChunks, rockChunks.entity, 6, 6);
    uploadMatrixBatch(logs.vb, logs.mi, logs.matrices, nLog, logs.entity, 6, 4);

    collision.setStreamedObstacles(streamedObstacles);
  };

  const clampTile = (w: number) =>
    Math.max(
      FOREST_STREAM_RADIUS,
      Math.min(
        FOREST_CHUNKS_PER_SIDE - 1 - FOREST_STREAM_RADIUS,
        Math.floor((w + FOREST_HALF_SIZE) / FOREST_CHUNK_WORLD),
      ),
    );

  const initTx = clampTile(0);
  const initTz = clampTile(0);
  currentTileX = initTx;
  currentTileZ = initTz;
  populateNearbyProps(initTx, initTz);

  // Spawn floating river logs and barrels along rapids, bridge approach, ford & plunge pool
  for (const tFrac of [0.05, 0.22, 0.44, 0.53, 0.68, 0.78]) {
    const ptIdx = Math.min(pts.length - 1, Math.round(tFrac * (pts.length - 1)));
    const p = pts[ptIdx];
    collision.addKnockOverProp('log', p.x - p.dirZ * 1.8, p.z + p.dirX * 1.8, terrain);
  }
  for (const tFrac of [0.08, 0.48, 0.55, 0.72]) {
    const ptIdx = Math.min(pts.length - 1, Math.round(tFrac * (pts.length - 1)));
    const p = pts[ptIdx];
    collision.addKnockOverProp('barrel', p.x + p.dirZ * 2.1, p.z - p.dirX * 2.1, terrain);
  }
  collision.initFloatingPropsRenderer(device, materials);

  const riverNearOut = new Vec3();
  const fordPt = getClosestRiverPoint(FOREST_FORD_CENTER.x, FOREST_FORD_CENTER.z);
  let curNightFactor = 0;
  const curFogColor = new Color(0.76, 0.87, 0.91);

  return {
    root,
    sunLightEntity,
    skyEntity,
    skyMaterial,
    bridgeCenter: new Vec3(FOREST_BRIDGE.x, FOREST_BRIDGE.deckY, FOREST_BRIDGE.z),
    fordCenter: new Vec3(fordPt.x, fordPt.surfaceY, fordPt.z),
    waterfallPos: new Vec3(WATERFALL_POS.x, WATERFALL_POS.poolY, WATERFALL_POS.z),
    setAtmosphereTint(nightFactor: number, fogColor: Color) {
      curNightFactor = nightFactor;
      curFogColor.copy(fogColor);
    },
    setWaterLowQuality(low: boolean) {
      lowWaterMode = low;
      waterMat.gloss = low ? 0.35 : 0.92;
      waterMat.opacity = low ? 0.9 : 0.84;
      waterMat.update();
      if (sunLightEntity.light) {
        sunLightEntity.light.shadowType = low ? SHADOW_PCF1_16F : SHADOW_PCF3_16F;
        sunLightEntity.light.shadowDistance = low ? 42 : 58;
      }
      quarryWallMi.mesh = low ? quarryWallMeshLo : quarryWallMeshHi;
      waterfallSys.setLowQuality(low);
      if (Number.isFinite(lastLodX) && Number.isFinite(lastLodZ)) {
        updateTreeLodBuckets(lastLodX, lastLodZ);
      }
    },
    update(
      timeSec: number,
      dt: number,
      playerX: number,
      playerZ: number,
      particles?: ParticlePool,
      rainIntensity = 0,
      nightFactor?: number,
      fogColor?: Color,
    ) {
      if (typeof nightFactor === 'number') curNightFactor = nightFactor;
      if (fogColor) curFogColor.copy(fogColor);
      const scrollMul = (lowWaterMode ? 0.55 : 1.0) * (1 + rainIntensity * 0.52);
      waterOffset.set(0, -timeSec * 0.24 * scrollMul);
      waterMat.diffuseMapOffset = waterOffset;

      fractalTrees.updateWind(timeSec, rainIntensity);
      const distQuarry = Math.hypot(playerX, playerZ);
      workstationEntity.enabled = distQuarry < 180;
      quarryScatter.entity.enabled = distQuarry < 180;
      quarryRubbleEntity.enabled = distQuarry < 210;
      quarryWallsEntity.enabled = distQuarry < 260;
      bridgeEntity.enabled =
        Math.hypot(playerX - FOREST_BRIDGE.x, playerZ - FOREST_BRIDGE.z) < 250;
      waterfallSys.update(
        timeSec,
        dt,
        playerX,
        playerZ,
        particles,
        rainIntensity,
        curNightFactor,
        curFogColor,
      );

      const tx = clampTile(playerX);
      const tz = clampTile(playerZ);
      if (tx !== currentTileX || tz !== currentTileZ) {
        currentTileX = tx;
        currentTileZ = tz;
        terrain.updateStreamingCenter(playerX, playerZ);
        populateNearbyProps(tx, tz, playerX, playerZ);
      } else if (Math.hypot(playerX - lastLodX, playerZ - lastLodZ) > 14) {
        updateTreeLodBuckets(playerX, playerZ);
      }

      // River rock rapid foam sprays (throttled in Low water mode)
      if (particles && !lowWaterMode && rapidFoamSpots.length > 0) {
        mistTimer += dt;
        if (mistTimer >= 0.12) {
          mistTimer = 0;
          const sp = rapidFoamSpots[Math.floor(Math.random() * rapidFoamSpots.length)];
          if (Math.hypot(playerX - sp.x, playerZ - sp.z) < 85) {
            particles.emitSplash(
              sp.x + (Math.random() - 0.5) * 1.4,
              sp.y,
              sp.z + (Math.random() - 0.5) * 1.4,
              (Math.random() - 0.5) * 1.2,
              1.3 + Math.random() * 0.8,
              (Math.random() - 0.5) * 1.2,
              0.35,
              1.15,
              0.48,
            );
          }
        }
      }
    },
    getNearestRiverPoint(x: number, z: number, out = riverNearOut): Vec3 {
      const rv = getClosestRiverPoint(x, z);
      out.set(rv.x, rv.surfaceY, rv.z);
      return out;
    },
    destroy() {
      for (const t of nearTreePools) t.vb.destroy();
      for (const sp of speciesOrder) {
        midTreePools[sp].vb.destroy();
        billboardTreePools[sp].vb.destroy();
      }
      fractalTrees.destroy();
      bushes.vb.destroy();
      grass.vb.destroy();
      reeds.vb.destroy();
      rockBoulders.vb.destroy();
      rockSlabs.vb.destroy();
      rockChunks.vb.destroy();
      quarryScatter.vb.destroy();
      logs.vb.destroy();
      riverMesh.destroy();
      waterfallSys.destroy();
      root.destroy();
    },
  };
}
