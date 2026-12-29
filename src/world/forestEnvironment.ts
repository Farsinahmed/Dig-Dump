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
  SHADERLANGUAGE_GLSL,
  SHADOW_PCF1_16F,
  SHADOW_PCF3_16F,
  ShaderMaterial,
  SphereGeometry,
  StandardMaterial,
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
import { BreakableRockSystem } from './breakableRocks';
import { OUTDOOR_HAUL_PAINT_BAY, WORKSHOP_BOUNDS } from './workshopBay';
import { buildFracturedRockGeometry, type RockShapeKind } from './rockGenerator';
import { createFractalTreeLibrary, type TreeSpecies } from './fractalTreeBuilder';
import { buildForestWaterfall } from './waterfallBuilder';
import { DugWaterFlowSystem } from './dugWaterFlow';
import {
  fitMatrixBatchBounds,
  isBoundingBoxInView,
  isBoxInView,
  isShadowBoxNeeded,
  isSphereInView,
  type ViewCullState,
} from './viewCulling';
import type { WindState } from './windSystem';
import { setSlopeRotationQuat } from '../vehicles/groundSuspension';
import { getBikeTrackStaticProps, getOffRoadClimbStaticProps } from './bikeTrackAndClimb';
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
  breakableRocks: BreakableRockSystem;
  dugWaterFlow: DugWaterFlowSystem;
  setWorkshopRackAttachment: (activeAttachment: 'bucket' | 'breaker') => void;
  update: (
    timeSec: number,
    dt: number,
    playerX: number,
    playerZ: number,
    particles?: ParticlePool,
    rainIntensity?: number,
    nightFactor?: number,
    fogColor?: Color,
    wind?: WindState,
  ) => void;
  setAtmosphereTint: (nightFactor: number, fogColor: Color) => void;
  setWaterLowQuality: (low: boolean) => void;
  updateViewCulling: (view: ViewCullState) => void;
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
    entity.render.customAabb = new BoundingBox(new Vec3(0, 8, 0), new Vec3(40, 24, 40));
  }
  entity.enabled = false;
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
  if (entity) {
    entity.enabled = count > 0;
  }
  if (count <= 0) return;
  const locked = vb.lock() as ArrayBuffer;
  new Float32Array(locked).set(matrices.subarray(0, count * 16));
  vb.unlock();

  if (entity?.render?.customAabb) {
    fitMatrixBatchBounds(matrices, count, entity.render.customAabb, padXZ, padY);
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

  // 5. Monotonic Upper Highland Channel + Lower Winding River + Terminal Lake Split into Frustum-Culled Chunks
  const pts = getRiverPathPoints();
  const upPts = getUpperRiverPathPoints();

  const shallowCol = new Color().fromString('#489F82');
  const midCol = new Color().fromString('#247282');
  const deepCol = new Color().fromString('#15446B');
  const rapidCol = new Color().fromString('#BFE4EB');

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

  const riverRootEntity = new Entity('ForestRiverAndLake');
  root.addChild(riverRootEntity);
  const riverChunks: Array<{ entity: Entity; mesh: Mesh; bounds: BoundingBox }> = [];

  const createRiverRibbonChunk = (
    name: string,
    ribbon: readonly (typeof pts)[number][],
    startIdx: number,
    endIdxInclusive: number,
    distOffset: number,
    isUpperRibbon: boolean,
  ): number => {
    const segLen = endIdxInclusive - startIdx + 1;
    if (segLen < 2) return distOffset;
    const vCount = segLen * 3;
    const pos = new Float32Array(vCount * 3);
    const norm = new Float32Array(vCount * 3);
    const uv = new Float32Array(vCount * 2);
    const col = new Uint8Array(vCount * 4);
    const idx = new Uint16Array((segLen - 1) * 12);
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    let distAccum = distOffset;
    let endDist = distOffset;

    for (let li = 0; li < segLen; li++) {
      const i = startIdx + li;
      const p = ribbon[i];
      if (li > 0) {
        distAccum += Math.hypot(p.x - ribbon[i - 1].x, p.z - ribbon[i - 1].z);
      }
      if (li < segLen - 1) {
        endDist = distAccum + Math.hypot(ribbon[i + 1].x - p.x, ribbon[i + 1].z - p.z);
      }
      const rightX = -p.dirZ;
      const rightZ = p.dirX;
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
        const vx = coords[s][0];
        const vy = p.surfaceY;
        const vz = coords[s][1];
        if (vx < minX) minX = vx;
        if (vy < minY) minY = vy;
        if (vz < minZ) minZ = vz;
        if (vx > maxX) maxX = vx;
        if (vy > maxY) maxY = vy;
        if (vz > maxZ) maxZ = vz;

        const vIdx = li * 3 + s;
        pos[vIdx * 3] = vx;
        pos[vIdx * 3 + 1] = vy;
        pos[vIdx * 3 + 2] = vz;
        norm[vIdx * 3 + 1] = 1;
        uv[vIdx * 2] = s * 1.1;
        uv[vIdx * 2 + 1] = distAccum / 14;
        const c = s === 1 ? centerColor : shallowCol;
        col[vIdx * 4] = Math.round(c.r * 255);
        col[vIdx * 4 + 1] = Math.round(c.g * 255);
        col[vIdx * 4 + 2] = Math.round(c.b * 255);
        col[vIdx * 4 + 3] = s === 1 ? 225 : 145;
      }
    }

    let rOff = 0;
    for (let li = 0; li < segLen - 1; li++) {
      const a0 = li * 3;
      const a1 = a0 + 1;
      const a2 = a0 + 2;
      const b0 = a0 + 3;
      const b1 = a0 + 4;
      const b2 = a0 + 5;
      idx[rOff++] = a0;
      idx[rOff++] = a1;
      idx[rOff++] = b0;
      idx[rOff++] = a1;
      idx[rOff++] = b1;
      idx[rOff++] = b0;
      idx[rOff++] = a1;
      idx[rOff++] = a2;
      idx[rOff++] = b1;
      idx[rOff++] = a2;
      idx[rOff++] = b2;
      idx[rOff++] = b1;
    }

    const mesh = new Mesh(device);
    mesh.setPositions(pos);
    mesh.setNormals(norm);
    mesh.setUvs(0, uv);
    mesh.setColors32(col);
    mesh.setIndices(idx);
    mesh.update(PRIMITIVE_TRIANGLES);

    const bounds = new BoundingBox(
      new Vec3((minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5),
      new Vec3((maxX - minX) * 0.5 + 3, (maxY - minY) * 0.5 + 3.5, (maxZ - minZ) * 0.5 + 3),
    );
    const ent = new Entity(name);
    ent.addComponent('render', {
      meshInstances: [new MeshInstance(mesh, waterMat)],
      castShadows: false,
      receiveShadows: true,
    });
    if (ent.render) ent.render.customAabb = bounds;
    riverRootEntity.addChild(ent);
    riverChunks.push({ entity: ent, mesh, bounds });
    return distAccum === endDist ? distAccum : endDist - Math.hypot(
      ribbon[endIdxInclusive].x - ribbon[endIdxInclusive - 1].x,
      ribbon[endIdxInclusive].z - ribbon[endIdxInclusive - 1].z,
    );
  };

  // Upper river in 2 spatial chunks
  const upSplit = Math.max(2, Math.floor(upPts.length * 0.5));
  let upDist = createRiverRibbonChunk('UpperRiverChunk_0', upPts, 0, upSplit, 0, true);
  createRiverRibbonChunk('UpperRiverChunk_1', upPts, upSplit, upPts.length - 1, upDist, true);

  // Lower river in 18 compact ~135m chunks along the 2.4km path so tight AABBs never false-cull at endpoints
  const RIVER_CHUNK_COUNT = 18;
  let lowDist = 0;
  for (let ci = 0; ci < RIVER_CHUNK_COUNT; ci++) {
    const sIdx = Math.floor((ci / RIVER_CHUNK_COUNT) * (pts.length - 1));
    const eIdx = Math.min(pts.length - 1, Math.floor(((ci + 1) / RIVER_CHUNK_COUNT) * (pts.length - 1)));
    let stepDist = 0;
    for (let k = sIdx + 1; k <= eIdx; k++) {
      stepDist += Math.hypot(pts[k].x - pts[k - 1].x, pts[k].z - pts[k - 1].z);
    }
    createRiverRibbonChunk(`LowerRiverChunk_${ci}`, pts, sIdx, eIdx, lowDist, false);
    lowDist += stepDist;
  }

  // Terminal Lake water disc chunk
  {
    const LAKE_SEGS = 24;
    const lakeRad = LAKE_CENTER.radius + 6;
    const lakePos = new Float32Array((1 + LAKE_SEGS) * 3);
    const lakeNorm = new Float32Array((1 + LAKE_SEGS) * 3);
    const lakeUv = new Float32Array((1 + LAKE_SEGS) * 2);
    const lakeCol = new Uint8Array((1 + LAKE_SEGS) * 4);
    const lakeIdx = new Uint16Array(LAKE_SEGS * 3);
    lakePos[0] = LAKE_CENTER.x;
    lakePos[1] = LAKE_CENTER.surfaceY;
    lakePos[2] = LAKE_CENTER.z;
    lakeNorm[1] = 1;
    lakeUv[0] = 0.5;
    lakeUv[1] = 0.5;
    lakeCol[0] = Math.round(deepCol.r * 255);
    lakeCol[1] = Math.round(deepCol.g * 255);
    lakeCol[2] = Math.round(deepCol.b * 255);
    lakeCol[3] = 235;
    for (let s = 0; s < LAKE_SEGS; s++) {
      const ang = (s / LAKE_SEGS) * Math.PI * 2;
      const vi = 1 + s;
      lakePos[vi * 3] = LAKE_CENTER.x + Math.cos(ang) * lakeRad;
      lakePos[vi * 3 + 1] = LAKE_CENTER.surfaceY;
      lakePos[vi * 3 + 2] = LAKE_CENTER.z + Math.sin(ang) * lakeRad;
      lakeNorm[vi * 3 + 1] = 1;
      lakeUv[vi * 2] = Math.cos(ang) * 4;
      lakeUv[vi * 2 + 1] = Math.sin(ang) * 4;
      lakeCol[vi * 4] = Math.round(shallowCol.r * 255);
      lakeCol[vi * 4 + 1] = Math.round(shallowCol.g * 255);
      lakeCol[vi * 4 + 2] = Math.round(shallowCol.b * 255);
      lakeCol[vi * 4 + 3] = 175;
      const next = (s + 1) % LAKE_SEGS;
      lakeIdx[s * 3] = 0;
      lakeIdx[s * 3 + 1] = 1 + next;
      lakeIdx[s * 3 + 2] = 1 + s;
    }
    const lakeMesh = new Mesh(device);
    lakeMesh.setPositions(lakePos);
    lakeMesh.setNormals(lakeNorm);
    lakeMesh.setUvs(0, lakeUv);
    lakeMesh.setColors32(lakeCol);
    lakeMesh.setIndices(lakeIdx);
    lakeMesh.update(PRIMITIVE_TRIANGLES);
    const lakeBounds = new BoundingBox(
      new Vec3(LAKE_CENTER.x, LAKE_CENTER.surfaceY, LAKE_CENTER.z),
      new Vec3(lakeRad + 2, 2.5, lakeRad + 2),
    );
    const lakeEnt = new Entity('TerminalLakeChunk');
    lakeEnt.addComponent('render', {
      meshInstances: [new MeshInstance(lakeMesh, waterMat)],
      castShadows: false,
      receiveShadows: true,
    });
    if (lakeEnt.render) lakeEnt.render.customAabb = lakeBounds;
    riverRootEntity.addChild(lakeEnt);
    riverChunks.push({ entity: lakeEnt, mesh: lakeMesh, bounds: lakeBounds });
  }

  const dugWaterFlow = new DugWaterFlowSystem(terrain, device, materials, textures);
  terrain.attachWaterFlow(dugWaterFlow);
  const dugWaterEntity = dugWaterFlow.getEntity();
  if (dugWaterEntity) root.addChild(dugWaterEntity);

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

  // 6b. Rugged Displaced Quarry Cliff Walls split into 2 directional spatial chunks (NorthWest vs South)
  const quarryWallSectorPartsHi: GeometryPart[][] = [[], []];
  const quarryWallSectorPartsLo: GeometryPart[][] = [[], []];
  const quarryWallSectorExtents: Array<{
    minX: number;
    minY: number;
    minZ: number;
    maxX: number;
    maxY: number;
    maxZ: number;
  }> = Array.from({ length: 2 }, () => ({
    minX: Infinity,
    minY: Infinity,
    minZ: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
    maxZ: -Infinity,
  }));
  const quarryRubbleSectorParts: GeometryPart[][] = [[], []];
  const quarryRubbleSectorExtents: Array<{
    minX: number;
    minY: number;
    minZ: number;
    maxX: number;
    maxY: number;
    maxZ: number;
  }> = Array.from({ length: 2 }, () => ({
    minX: Infinity,
    minY: Infinity,
    minZ: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
    maxZ: -Infinity,
  }));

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
    { x: -49.2, z: -29.5, yawDeg: 32, pitchDeg: 4, sx: 3.9, sy: 5.1, sz: 2.7, kind: 'blockyBoulder', crack: 0.95 },
    { x: -50.2, z: -21.0, yawDeg: 64, pitchDeg: -6, sx: 3.1, sy: 6.4, sz: 2.9, kind: 'tallColumn', crack: 0.92 },
    { x: -48.5, z: -12.0, yawDeg: 82, pitchDeg: 5, sx: 4.3, sy: 4.4, sz: 3.1, kind: 'wideOutcrop', crack: 0.88 },
    { x: -52.4, z: -6.5, yawDeg: 71, pitchDeg: -4, sx: 3.8, sy: 7.4, sz: 3.2, kind: 'blockyBoulder', crack: 0.98 },
    { x: -46.8, z: -0.5, yawDeg: 103, pitchDeg: 6, sx: 3.5, sy: 5.8, sz: 2.8, kind: 'stackedSlabs', crack: 0.25 },
    { x: -44.2, z: 3.5, yawDeg: 89, pitchDeg: -5, sx: 4.2, sy: 8.1, sz: 3.4, kind: 'tallColumn', crack: 0.96 },
    { x: -35.5, z: 7.8, yawDeg: 112, pitchDeg: 3, sx: 4.0, sy: 4.7, sz: 2.9, kind: 'sharpChunk', crack: 0.9 },
    { x: -39.5, z: 12.4, yawDeg: 108, pitchDeg: -7, sx: 3.6, sy: 6.9, sz: 3.1, kind: 'wideOutcrop', crack: 0.94 },
    { x: -35.4, z: 16.6, yawDeg: 124, pitchDeg: 4, sx: 3.2, sy: 5.2, sz: 2.6, kind: 'weatheredBoulder', crack: 0.24 },
    { x: -31.8, z: 22.8, yawDeg: 148, pitchDeg: -4, sx: 4.1, sy: 5.6, sz: 2.8, kind: 'stackedSlabs', crack: 0.92 },
    { x: -25.2, z: 29.6, yawDeg: 162, pitchDeg: 5, sx: 3.5, sy: 4.5, sz: 2.5, kind: 'blockyBoulder', crack: 0.96 },
    { x: -17.4, z: 32.8, yawDeg: 179, pitchDeg: -5, sx: 4.4, sy: 5.2, sz: 2.7, kind: 'wideOutcrop', crack: 0.88 },
    { x: -9.5, z: 34.4, yawDeg: 194, pitchDeg: 6, sx: 3.1, sy: 6.1, sz: 2.6, kind: 'tallColumn', crack: 0.95 },
    { x: -1.8, z: 33.8, yawDeg: 205, pitchDeg: -4, sx: 3.7, sy: 3.9, sz: 2.4, kind: 'sharpChunk', crack: 0.22 },
    { x: -31.5, z: -45.5, yawDeg: 18, pitchDeg: 5, sx: 3.9, sy: 5.4, sz: 2.7, kind: 'wideOutcrop', crack: 0.93 },
    { x: -18.5, z: -45.2, yawDeg: 4, pitchDeg: -6, sx: 3.5, sy: 6.3, sz: 2.6, kind: 'blockyBoulder', crack: 0.96 },
    { x: -5.4, z: -40.5, yawDeg: -14, pitchDeg: 4, sx: 4.1, sy: 4.4, sz: 2.5, kind: 'stackedSlabs', crack: 0.9 },
    { x: 3.2, z: -34.8, yawDeg: -28, pitchDeg: -5, sx: 3.0, sy: 4.8, sz: 2.4, kind: 'weatheredBoulder', crack: 0.24 },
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
    const embedY = w.x < -38 || w.z < -36 ? wy - 1.55 : wy - 0.75;
    const secIdx = w.z < -12 ? 0 : 1;
    const ext = quarryWallSectorExtents[secIdx];
    ext.minX = Math.min(ext.minX, w.x - w.sx * 1.4);
    ext.maxX = Math.max(ext.maxX, w.x + w.sx * 1.4);
    ext.minY = Math.min(ext.minY, embedY - 1);
    ext.maxY = Math.max(ext.maxY, embedY + w.sy * 1.6);
    ext.minZ = Math.min(ext.minZ, w.z - w.sz * 1.4);
    ext.maxZ = Math.max(ext.maxZ, w.z + w.sz * 1.4);
    quarryWallSectorPartsHi[secIdx].push({
      geometry: builtHi.geometry,
      transform: trsMatrix(w.x, embedY, w.z, w.pitchDeg, w.yawDeg, 0),
    });
    quarryWallSectorPartsLo[secIdx].push({
      geometry: builtLo.geometry,
      transform: trsMatrix(w.x, embedY, w.z, w.pitchDeg, w.yawDeg, 0),
    });
    const wallId = `quarry-wall-${i}`;
    collision.addStaticObstacle(
      CollisionWorld.createRockObbObstacle(
        wallId,
        w.x,
        embedY,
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
    collision.registerVisualRock({
      id: wallId,
      source: 'quarry-wall',
      x: w.x,
      y: embedY,
      z: w.z,
      height: builtHi.height,
    });
  }

  // Mineralized breakable quarry boulders & scoopable broken chunks (2 draw calls total)
  const breakableRocks = new BreakableRockSystem(terrain, collision, device, boulderMat);
  root.addChild(breakableRocks.root);

  // Scattered low flat slabs, embedded rock ledges, chipped rubble & floor stones across quarry base
  const quarryRubbleSpots: Array<[number, number, number, RockShapeKind, number]> = [
    [-43.5, -2.5, 1.15, 'flatSlab', 18],
    [-29, 4.5, 1.25, 'rubbleCluster', 85],
    [-27.5, 12, 1.1, 'rubbleCluster', 140],
    [-24, 24.5, 1.35, 'flatSlab', 220],
    [-19, 26, 1.2, 'rubbleCluster', 40],
    [-3.5, 27, 1.25, 'flatSlab', 110],
    [14.5, 23.5, 1.1, 'rubbleCluster', 290],
    [17, -18, 1.15, 'rubbleCluster', 65],
    [22.5, -17, 1.25, 'flatSlab', 155],
    [-8.5, -38.5, 1.1, 'rubbleCluster', 250],
    [-45.2, -16.5, 0.95, 'sharpChunk', 310],
    [-21, 9, 0.95, 'rubbleCluster', 75],
    [-24.5, 2.5, 1.35, 'flatSlab', 105],
    [-26.2, 6.2, 1.2, 'flatSlab', 240],
    [-7.5, -24.5, 0.9, 'rubbleCluster', 35],
    [-16.5, 22.8, 1.15, 'flatSlab', 62],
    [-5.0, 23.5, 1.2, 'rubbleCluster', 148],
    [4.2, 22.0, 1.3, 'flatSlab', 185],
    [21.8, 16.5, 1.1, 'rubbleCluster', 274],
    [24.5, -10.2, 1.25, 'flatSlab', 330],
    [12.0, -25.8, 1.1, 'rubbleCluster', 92],
    [-4.5, -29.2, 1.15, 'flatSlab', 12],
    [-44.5, -30.5, 1.0, 'rubbleCluster', 202],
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
    const rSecIdx = rz < 0 ? 0 : 1;
    const rExt = quarryRubbleSectorExtents[rSecIdx];
    rExt.minX = Math.min(rExt.minX, rx - rs * 1.5);
    rExt.maxX = Math.max(rExt.maxX, rx + rs * 1.5);
    rExt.minY = Math.min(rExt.minY, ry - 1.0);
    rExt.maxY = Math.max(rExt.maxY, ry + rs + 1.0);
    rExt.minZ = Math.min(rExt.minZ, rz - rs * 1.5);
    rExt.maxZ = Math.max(rExt.maxZ, rz + rs * 1.5);
    quarryRubbleSectorParts[rSecIdx].push({
      geometry: built.geometry,
      transform: trsMatrix(rx, ry - 0.16, rz, 0, rYaw, 0),
    });
    const rubId = `quarry-rubble-${i}`;
    collision.addStaticObstacle(
      CollisionWorld.createRockObbObstacle(
        rubId,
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
    collision.registerVisualRock({
      id: rubId,
      source: 'quarry-rubble',
      x: rx,
      y: ry - 0.16,
      z: rz,
      height: built.height,
    });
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
  interface PropPlacement {
    x: number;
    y: number;
    z: number;
    r: number;
    m16: Float32Array;
  }
  const quarryScatterList: PropPlacement[] = [];
  for (let i = 0; i < 120 && quarryScatterList.length < MAX_QUARRY_SCATTER; i++) {
    const ang = hash2d(i, 19, 1) * Math.PI * 2;
    const rad = 18.5 + hash2d(i, 23, 2) * 19.5;
    const wx = Math.cos(ang) * rad;
    const wz = Math.sin(ang) * rad;
    // Keep vehicle parking bays, enlarged garage + ramp, haul paint bay, east bridge road, SE ramp, and dig stockpiles clear
    if (wx >= -21 && wx <= 13 && wz >= -27 && wz <= 5) continue;
    if (wx >= -45.5 && wx <= -10.0 && wz >= -42.5 && wz <= -3.5) continue;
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
    const m16 = new Float32Array(qsMat.data);
    quarryScatterList.push({ x: wx, y: wy, z: wz, r: Math.max(sx, sz) * 1.2 + 0.6, m16 });
    quarryScatter.matrices.set(m16, (quarryScatterList.length - 1) * 16);

    const qRockId = `quarry-scatter-${quarryScatterList.length}`;
    const estH = quarryScatterBase.height * sy * 0.85;
    collision.addStaticObstacle(
      CollisionWorld.createRockObbObstacle(
        qRockId,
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
        true,
      ),
    );
    collision.registerVisualRock({
      id: qRockId,
      source: 'quarry-scatter',
      x: wx,
      y: wy - 0.12 * sy,
      z: wz,
      height: estH,
    });
  }
  uploadMatrixBatch(quarryScatter.vb, quarryScatter.mi, quarryScatter.matrices, quarryScatterList.length, quarryScatter.entity, 4, 4);
  root.addChild(quarryScatter.entity);

  const quarryWallSectors: Array<{
    entity: Entity;
    mi: MeshInstance;
    meshHi: Mesh;
    meshLo: Mesh;
    bounds: BoundingBox;
  }> = [];
  for (let s = 0; s < quarryWallSectorPartsHi.length; s++) {
    if (quarryWallSectorPartsHi[s].length === 0) continue;
    const meshHi = mergeGeometries(device, quarryWallSectorPartsHi[s], true);
    const meshLo = mergeGeometries(device, quarryWallSectorPartsLo[s], true);
    const ext = quarryWallSectorExtents[s];
    const bounds = new BoundingBox(
      new Vec3((ext.minX + ext.maxX) * 0.5, (ext.minY + ext.maxY) * 0.5, (ext.minZ + ext.maxZ) * 0.5),
      new Vec3((ext.maxX - ext.minX) * 0.5 + 1.5, (ext.maxY - ext.minY) * 0.5 + 1.5, (ext.maxZ - ext.minZ) * 0.5 + 1.5),
    );
    const mi = new MeshInstance(meshHi, boulderMat);
    const ent = new Entity(`QuarryWallsSector_${s}`);
    ent.addComponent('render', {
      meshInstances: [mi],
      castShadows: true,
      receiveShadows: true,
    });
    if (ent.render) ent.render.customAabb = bounds;
    root.addChild(ent);
    quarryWallSectors.push({ entity: ent, mi, meshHi, meshLo, bounds });
  }

  const quarryRubbleSectors: Array<{ entity: Entity; mesh: Mesh; bounds: BoundingBox }> = [];
  for (let s = 0; s < quarryRubbleSectorParts.length; s++) {
    if (quarryRubbleSectorParts[s].length === 0) continue;
    const mesh = mergeGeometries(device, quarryRubbleSectorParts[s], true);
    const ext = quarryRubbleSectorExtents[s];
    const bounds = new BoundingBox(
      new Vec3((ext.minX + ext.maxX) * 0.5, (ext.minY + ext.maxY) * 0.5, (ext.minZ + ext.maxZ) * 0.5),
      new Vec3((ext.maxX - ext.minX) * 0.5 + 1.0, (ext.maxY - ext.minY) * 0.5 + 1.0, (ext.maxZ - ext.minZ) * 0.5 + 1.0),
    );
    const ent = new Entity(`QuarryFloorRubbleSector_${s}`);
    ent.addComponent('render', {
      meshInstances: [new MeshInstance(mesh, boulderMat)],
      castShadows: false,
      receiveShadows: true,
    });
    if (ent.render) ent.render.customAabb = bounds;
    root.addChild(ent);
    quarryRubbleSectors.push({ entity: ent, mesh, bounds });
  }

  // 6c. Large Heavy-Equipment Drive-In Garage at (-25, -25), Solid Roof + Ramp & Outdoor Haul Paint Apron
  const wsX = WORKSHOP_BOUNDS.centerX;
  const wsZ = WORKSHOP_BOUNDS.centerZ;
  const wsHW = WORKSHOP_BOUNDS.halfWidth;
  const wsHD = WORKSHOP_BOUNDS.halfDepth;
  const wsFloorY = WORKSHOP_BOUNDS.floorY;
  const wsFloorTopY = WORKSHOP_BOUNDS.floorTopY;
  const wallH = WORKSHOP_BOUNDS.roofHeight;
  const roofThick = WORKSHOP_BOUNDS.roofThickness;
  const roofTopY = WORKSHOP_BOUNDS.roofTopY;
  const doorHW = WORKSHOP_BOUNDS.doorHalfWidth;
  const pierW = (wsHW - doorHW) * 0.5;
  const pierCX = doorHW + pierW;
  const doorH = WORKSHOP_BOUNDS.doorHeight;

  const apronCX = (OUTDOOR_HAUL_PAINT_BAY.minX + OUTDOOR_HAUL_PAINT_BAY.maxX) * 0.5;
  const apronCZ = (OUTDOOR_HAUL_PAINT_BAY.minZ + OUTDOOR_HAUL_PAINT_BAY.maxZ) * 0.5;
  const apronHW = (OUTDOOR_HAUL_PAINT_BAY.maxX - OUTDOOR_HAUL_PAINT_BAY.minX) * 0.5;
  const apronHD = (OUTDOOR_HAUL_PAINT_BAY.maxZ - OUTDOOR_HAUL_PAINT_BAY.minZ) * 0.5;

  // West exterior steel Roof Access Ramp (x = -41.3..-37.4, z = -35.6..-13.6) climbing cleanly from 0.25m to roofTopY
  const rampMinX = -41.3;
  const rampMaxX = -37.4;
  const rampCX = (rampMinX + rampMaxX) * 0.5;
  const rampHW = (rampMaxX - rampMinX) * 0.5;
  const rampZStart = -13.6;
  const rampZTop = -35.6;
  const rampDZ = rampZStart - rampZTop;
  const rampDY = roofTopY - 0.25;
  const rampLen = Math.hypot(rampDZ, rampDY);
  const rampPitchDeg = (Math.atan2(rampDY, rampDZ) * 180) / Math.PI;
  const rampHalfThick = 0.14;
  const rampCenterY = (0.25 + roofTopY) * 0.5 - rampHalfThick / Math.cos((rampPitchDeg * Math.PI) / 180);

  const wsParts: GeometryPart[] = [
    // Reinforced concrete garage floor (top flush at floorTopY = 0.39 m) + Outdoor Haul Paint Bay apron
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(wsHW + 0.35, 0.14, wsHD + 0.35) }),
      transform: trsMatrix(wsX, wsFloorTopY - 0.14, wsZ),
      colorHex: '#92989F',
    },
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(apronHW + 0.4, 0.08, apronHD) }),
      transform: trsMatrix(apronCX, 0.22, apronCZ),
      colorHex: '#7A8087',
    },
    // Tidy Interior Parking Bay Markings: Bay 1 (Service, Left) & Bay 2 (Heavy Haul, Right)
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(3.6, 0.008, 6.2) }),
      transform: trsMatrix(wsX - 5.2, wsFloorTopY + 0.008, wsZ - 0.2),
      colorHex: '#505760',
    },
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(0.14, 0.012, 6.2) }),
      transform: trsMatrix(wsX - 8.8, wsFloorTopY + 0.01, wsZ - 0.2),
      colorHex: '#F2A91A',
    },
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(0.14, 0.012, 6.2) }),
      transform: trsMatrix(wsX - 1.6, wsFloorTopY + 0.01, wsZ - 0.2),
      colorHex: '#F2A91A',
    },
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(4.5, 0.008, 7.0) }),
      transform: trsMatrix(wsX + 4.8, wsFloorTopY + 0.008, wsZ - 0.2),
      colorHex: '#4A515A',
    },
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(0.16, 0.012, 7.0) }),
      transform: trsMatrix(wsX + 0.3, wsFloorTopY + 0.01, wsZ - 0.2),
      colorHex: '#F4F1EA',
    },
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(0.16, 0.012, 7.0) }),
      transform: trsMatrix(wsX + 9.3, wsFloorTopY + 0.01, wsZ - 0.2),
      colorHex: '#F4F1EA',
    },
    // Doorway safety threshold stripe
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(doorHW - 0.2, 0.012, 0.32) }),
      transform: trsMatrix(wsX, wsFloorTopY + 0.01, wsZ + wsHD - 0.1),
      colorHex: '#F2A91A',
    },
    // Yellow safety border stripes on Outdoor Paint Bay
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(0.18, 0.09, apronHD - 0.3) }),
      transform: trsMatrix(OUTDOOR_HAUL_PAINT_BAY.minX + 0.24, 0.225, apronCZ),
      colorHex: '#F2A91A',
    },
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(0.18, 0.09, apronHD - 0.3) }),
      transform: trsMatrix(OUTDOOR_HAUL_PAINT_BAY.maxX - 0.24, 0.225, apronCZ),
      colorHex: '#F2A91A',
    },
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(apronHW - 0.4, 0.09, 0.18) }),
      transform: trsMatrix(apronCX, 0.225, OUTDOOR_HAUL_PAINT_BAY.maxZ - 0.24),
      colorHex: '#F2A91A',
    },
    // Tall Back Wall (-Z) & Side Walls (-X / +X) meeting flat roof bottom cleanly at 8.34m
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(wsHW, wallH * 0.5, 0.2) }),
      transform: trsMatrix(wsX, wsFloorY + wallH * 0.5, wsZ - wsHD),
      colorHex: '#D8CFC2',
    },
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(0.2, wallH * 0.5, wsHD) }),
      transform: trsMatrix(wsX - wsHW, wsFloorY + wallH * 0.5, wsZ),
      colorHex: '#D8CFC2',
    },
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(0.2, wallH * 0.5, wsHD) }),
      transform: trsMatrix(wsX + wsHW, wsFloorY + wallH * 0.5, wsZ),
      colorHex: '#D8CFC2',
    },
    // Front teal steel door piers (leaving huge 14.0 m wide x 7.0 m tall clear drive-in bay!)
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(pierW, wallH * 0.5, 0.24) }),
      transform: trsMatrix(wsX - pierCX, wsFloorY + wallH * 0.5, wsZ + wsHD),
      colorHex: '#19C8C8',
    },
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(pierW, wallH * 0.5, 0.24) }),
      transform: trsMatrix(wsX + pierCX, wsFloorY + wallH * 0.5, wsZ + wsHD),
      colorHex: '#19C8C8',
    },
    // Red steel header lintel neatly BELOW flat roof bottom (`y = 7.34..8.32`)
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(doorHW + 0.15, (wallH - doorH) * 0.5 - 0.01, 0.26) }),
      transform: trsMatrix(wsX, wsFloorY + doorH + (wallH - doorH) * 0.5 - 0.01, wsZ + wsHD),
      colorHex: '#E8323C',
    },
    // Solid Flat Reinforced Roof Deck (`bottom = 8.34 m`, `top = 8.70 m`) — level, walkable & driveable!
    {
      geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(wsHW + 0.72, roofThick * 0.5, wsHD + 0.72), radius: 0.04 }),
      transform: trsMatrix(wsX, roofTopY - roofThick * 0.5, wsZ),
      colorHex: '#37424C',
    },
    // West Steel Roof Access Ramp + Upper Roof Landing Deck + Side Under-Skirt & Outer Safety Curb
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(rampHW, rampHalfThick, rampLen * 0.5) }),
      transform: trsMatrix(rampCX, rampCenterY, (rampZStart + rampZTop) * 0.5, rampPitchDeg, 0, 0),
      colorHex: '#545F69',
    },
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(2.45, roofThick * 0.5, 1.45) }),
      transform: trsMatrix(-38.9, roofTopY - roofThick * 0.5, -35.45),
      colorHex: '#434E58',
    },
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(0.14, 0.24, rampLen * 0.5) }),
      transform: trsMatrix(rampMinX + 0.14, rampCenterY + 0.28, (rampZStart + rampZTop) * 0.5, rampPitchDeg, 0, 0),
      colorHex: '#F2A91A',
    },
    // Clean steel support piers tucked strictly beneath the sloped ramp deck
    ...[-21.5, -27.5, -33.8].map((pz) => {
      const t = (rampZStart - pz) / rampDZ;
      const topH = Math.max(0.5, 0.25 + rampDY * t - 0.22);
      return {
        geometry: new BoxGeometry({ halfExtents: new Vec3(rampHW - 0.22, topH * 0.5, 0.35) }),
        transform: trsMatrix(rampCX, topH * 0.5, pz),
        colorHex: '#2C333B',
      };
    }),
    // 6 Interior Structural Steel I-Beam Pillars along walls (leaving full 23m x 21m interior clear)
    ...[-1, 1].flatMap((sx) =>
      [-wsHD + 0.45, 0, wsHD - 0.45].map((oz) => ({
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.24, wallH * 0.5, 0.24) }),
        transform: trsMatrix(wsX + sx * (wsHW - 0.32), wsFloorY + wallH * 0.5, wsZ + oz),
        colorHex: '#2C333B',
      })),
    ),
    // Workbench + Red Toolbox + Bench Vice tucked cleanly along Back-Left Wall
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(2.05, 0.09, 0.5) }),
      transform: trsMatrix(wsX - 6.8, wsFloorTopY + 0.94, wsZ - wsHD + 0.72),
      colorHex: '#8C5B35',
    },
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(0.12, 0.46, 0.44) }),
      transform: trsMatrix(wsX - 8.6, wsFloorTopY + 0.46, wsZ - wsHD + 0.72),
      colorHex: '#383E46',
    },
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(0.12, 0.46, 0.44) }),
      transform: trsMatrix(wsX - 5.0, wsFloorTopY + 0.46, wsZ - wsHD + 0.72),
      colorHex: '#383E46',
    },
    {
      geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.42, 0.2, 0.22), radius: 0.03 }),
      transform: trsMatrix(wsX - 7.35, wsFloorTopY + 1.2, wsZ - wsHD + 0.72),
      colorHex: PALETTE.truckRed,
    },
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(0.14, 0.14, 0.14) }),
      transform: trsMatrix(wsX - 5.75, wsFloorTopY + 1.15, wsZ - wsHD + 0.88),
      colorHex: '#4E5763',
    },
    // Tool Wall Pegboard + Shovel & Crowbar on Back-Left Wall
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(1.85, 0.68, 0.05) }),
      transform: trsMatrix(wsX - 6.8, wsFloorTopY + 1.92, wsZ - wsHD + 0.24),
      colorHex: '#474E57',
    },
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(0.06, 0.56, 0.05) }),
      transform: trsMatrix(wsX - 7.6, wsFloorTopY + 1.92, wsZ - wsHD + 0.3, 0, 0, 12),
      colorHex: '#B6C0CA',
    },
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(0.05, 0.64, 0.05) }),
      transform: trsMatrix(wsX - 6.4, wsFloorTopY + 1.92, wsZ - wsHD + 0.3, 0, 0, -6),
      colorHex: '#F2A91A',
    },
    // Heavy Steel Attachment Rack along Back-Right Wall (holds Bucket & Breaker slots)
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(2.15, 0.12, 0.55) }),
      transform: trsMatrix(wsX + 6.6, wsFloorTopY + 0.28, wsZ - wsHD + 0.9),
      colorHex: '#F2A91A',
    },
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(0.12, 1.35, 0.12) }),
      transform: trsMatrix(wsX + 4.65, wsFloorTopY + 1.35, wsZ - wsHD + 0.9),
      colorHex: '#F2A91A',
    },
    {
      geometry: new BoxGeometry({ halfExtents: new Vec3(0.12, 1.35, 0.12) }),
      transform: trsMatrix(wsX + 8.55, wsFloorTopY + 1.35, wsZ - wsHD + 0.9),
      colorHex: '#F2A91A',
    },
    // Paint Area along Left Interior Wall: Twin Compressor Tanks + Paint Drums
    {
      geometry: new CylinderGeometry({ radius: 0.36, height: 1.45, capSegments: 12 }),
      transform: trsMatrix(wsX - wsHW + 0.78, wsFloorTopY + 0.72, wsZ - 1.5),
      colorHex: '#2B6CE6',
    },
    {
      geometry: new CylinderGeometry({ radius: 0.34, height: 1.12, capSegments: 12 }),
      transform: trsMatrix(wsX - wsHW + 0.78, wsFloorTopY + 0.56, wsZ - 0.55),
      colorHex: '#E8323C',
    },
    {
      geometry: new CylinderGeometry({ radius: 0.32, height: 0.96, capSegments: 12 }),
      transform: trsMatrix(wsX - wsHW + 0.78, wsFloorTopY + 0.48, wsZ + 0.45),
      colorHex: '#F2A91A',
    },
    {
      geometry: new CylinderGeometry({ radius: 0.28, height: 0.88, capSegments: 12 }),
      transform: trsMatrix(wsX - wsHW + 0.78, wsFloorTopY + 0.44, wsZ + 1.35),
      colorHex: '#19C8C8',
    },
    // Safety barrier bollards guarding right front corner & paint drums
    {
      geometry: new CylinderGeometry({ radius: 0.32, height: 0.96, capSegments: 12 }),
      transform: trsMatrix(wsX + wsHW - 0.75, wsFloorTopY + 0.48, wsZ + 2.6),
      colorHex: PALETTE.truckRed,
    },
    {
      geometry: new CylinderGeometry({ radius: 0.32, height: 0.96, capSegments: 12 }),
      transform: trsMatrix(wsX + wsHW - 0.75, wsFloorTopY + 0.48, wsZ + 3.8),
      colorHex: '#F2A91A',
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
      // 4 bright interior overhead LED shop light bars cleanly under flat roof + doorway floodlamp
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(3.4, 0.08, 0.22) }),
        transform: trsMatrix(wsX - 5.2, wsFloorY + wallH - 0.16, wsZ - 3.6),
        colorHex: '#FFF6CA',
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(3.4, 0.08, 0.22) }),
        transform: trsMatrix(wsX + 5.2, wsFloorY + wallH - 0.16, wsZ - 3.6),
        colorHex: '#FFF6CA',
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(3.4, 0.08, 0.22) }),
        transform: trsMatrix(wsX - 5.2, wsFloorY + wallH - 0.16, wsZ + 3.6),
        colorHex: '#FFF6CA',
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(3.4, 0.08, 0.22) }),
        transform: trsMatrix(wsX + 5.2, wsFloorY + wallH - 0.16, wsZ + 3.6),
        colorHex: '#FFF6CA',
      },
      {
        geometry: new SphereGeometry({ radius: 0.24, latitudeBands: 6, longitudeBands: 8 }),
        transform: trsMatrix(wsX, wsFloorY + doorH + 0.35, wsZ + wsHD + 0.35),
        colorHex: '#FFE27A',
      },
    ],
    false,
  );
  const workstationEntity = new Entity('QuarryWorkstation');
  workstationEntity.addComponent('render', {
    meshInstances: [
      new MeshInstance(mergeGeometries(device, wsParts, true), wsMat),
      new MeshInstance(wsLightsMesh, materials.getGlowingLightMaterial('#FFF4B8', 1.55)),
    ],
    castShadows: true,
    receiveShadows: true,
  });
  root.addChild(workstationEntity);

  // Separate toggleable Spare Bucket & Spare Hydraulic Breaker mounted on the Attachment Rack!
  const wsRackBucketEntity = new Entity('WorkshopRackSpareBucket');
  const rackBucketMesh = mergeGeometries(
    device,
    [
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.55, 0.38, 0.44), radius: 0.06 }),
        transform: trsMatrix(wsX + 5.65, wsFloorTopY + 0.78, wsZ - wsHD + 0.9),
        colorHex: '#3A4149',
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(0.54, 0.08, 0.12) }),
        transform: trsMatrix(wsX + 5.65, wsFloorTopY + 0.46, wsZ - wsHD + 1.29),
        colorHex: '#D8DFE6',
      },
    ],
    true,
  );
  wsRackBucketEntity.addComponent('render', {
    meshInstances: [new MeshInstance(rackBucketMesh, wsMat)],
    castShadows: false,
    receiveShadows: true,
  });
  // Starts in 'bucket' mode -> Bucket is equipped on excavator, so Rack Bucket is spare slot hidden while Breaker sits on rack
  wsRackBucketEntity.enabled = false;
  workstationEntity.addChild(wsRackBucketEntity);

  const wsRackBreakerEntity = new Entity('WorkshopRackSpareBreaker');
  const rackBreakerMesh = mergeGeometries(
    device,
    [
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(0.24, 0.56, 0.24), radius: 0.04 }),
        transform: trsMatrix(wsX + 7.6, wsFloorTopY + 1.18, wsZ - wsHD + 0.9),
        colorHex: PALETTE.excavatorTeal,
      },
      {
        geometry: new CylinderGeometry({ radius: 0.07, height: 0.65, capSegments: 8 }),
        transform: trsMatrix(wsX + 7.6, wsFloorTopY + 0.48, wsZ - wsHD + 0.9),
        colorHex: '#DDE4EC',
      },
      {
        geometry: new CylinderGeometry({ radius: 0.1, height: 0.34, capSegments: 8 }),
        transform: trsMatrix(wsX + 7.82, wsFloorTopY + 1.24, wsZ - wsHD + 0.9),
        colorHex: '#E8323C',
      },
    ],
    true,
  );
  wsRackBreakerEntity.addComponent('render', {
    meshInstances: [new MeshInstance(rackBreakerMesh, wsMat)],
    castShadows: false,
    receiveShadows: true,
  });
  workstationEntity.addChild(wsRackBreakerEntity);

  // Solid Floor, Solid Roof Deck & West Access Ramp Platforms in CollisionWorld
  collision.addStaticPlatform({
    id: 'ws-floor-deck',
    minX: wsX - wsHW - 0.35,
    maxX: wsX + wsHW + 0.35,
    minZ: wsZ - wsHD - 0.35,
    maxZ: wsZ + wsHD + 0.35,
    ignoreBelowY: -2.0,
    topY: wsFloorTopY,
  });
  collision.addStaticPlatform({
    id: 'ws-solid-roof',
    minX: wsX - wsHW - 0.72,
    maxX: wsX + wsHW + 0.72,
    minZ: wsZ - wsHD - 0.72,
    maxZ: wsZ + wsHD + 0.72,
    ignoreBelowY: roofTopY - 1.35,
    topY: roofTopY,
  });
  collision.addStaticPlatform({
    id: 'ws-roof-ramp-landing',
    minX: -41.35,
    maxX: -36.4,
    minZ: -36.9,
    maxZ: -34.0,
    ignoreBelowY: roofTopY - 1.35,
    topY: roofTopY,
  });
  collision.addStaticPlatform({
    id: 'ws-roof-ramp',
    minX: rampMinX,
    maxX: rampMaxX,
    minZ: rampZTop,
    maxZ: rampZStart,
    ignoreBelowY: -2.0,
    topY: roofTopY,
    topYAtMaxZ: 0.25,
  });

  // Enlarged Garage Wall, Pillar, Header, Bench & Rack Colliders (`maxY = 8.22 < roofTopY = 8.70` so roof stays unobstructed!)
  const wallColMaxY = wsFloorY + wallH - 0.12;
  collision.addStaticObstacle({
    id: 'ws-wall-back',
    kind: 'obb',
    x: wsX,
    z: wsZ - wsHD,
    halfWidth: wsHW + 0.22,
    halfLength: 0.35,
    yawRad: 0,
    minY: 0,
    maxY: wallColMaxY,
  });
  collision.addStaticObstacle({
    id: 'ws-wall-left',
    kind: 'obb',
    x: wsX - wsHW,
    z: wsZ,
    halfWidth: 0.35,
    halfLength: wsHD + 0.15,
    yawRad: 0,
    minY: 0,
    maxY: wallColMaxY,
  });
  collision.addStaticObstacle({
    id: 'ws-wall-right',
    kind: 'obb',
    x: wsX + wsHW,
    z: wsZ,
    halfWidth: 0.35,
    halfLength: wsHD + 0.15,
    yawRad: 0,
    minY: 0,
    maxY: wallColMaxY,
  });
  collision.addStaticObstacle({
    id: 'ws-pier-fl',
    kind: 'obb',
    x: wsX - pierCX,
    z: wsZ + wsHD,
    halfWidth: pierW + 0.12,
    halfLength: 0.35,
    yawRad: 0,
    minY: 0,
    maxY: wallColMaxY,
  });
  collision.addStaticObstacle({
    id: 'ws-pier-fr',
    kind: 'obb',
    x: wsX + pierCX,
    z: wsZ + wsHD,
    halfWidth: pierW + 0.12,
    halfLength: 0.35,
    yawRad: 0,
    minY: 0,
    maxY: wallColMaxY,
  });
  collision.addStaticObstacle({
    id: 'ws-header-lintel',
    kind: 'obb',
    x: wsX,
    z: wsZ + wsHD,
    halfWidth: doorHW + 0.15,
    halfLength: 0.35,
    yawRad: 0,
    minY: wsFloorY + doorH - 0.05,
    maxY: wallColMaxY,
  });
  for (const sx of [-1, 1]) {
    for (const [pIdx, oz] of [-wsHD + 0.45, 0, wsHD - 0.45].entries()) {
      collision.addStaticObstacle({
        id: `ws-pillar-${sx < 0 ? 'l' : 'r'}-${pIdx}`,
        kind: 'obb',
        x: wsX + sx * (wsHW - 0.32),
        z: wsZ + oz,
        halfWidth: 0.28,
        halfLength: 0.28,
        yawRad: 0,
        minY: 0,
        maxY: wallColMaxY,
      });
    }
  }
  collision.addStaticObstacle({
    id: 'ws-ramp-under-core',
    kind: 'obb',
    x: rampCX,
    z: -31.8,
    halfWidth: rampHW + 0.05,
    halfLength: 4.0,
    yawRad: 0,
    minY: 0,
    maxY: 5.0,
  });
  collision.addStaticObstacle({
    id: 'ws-workbench',
    kind: 'obb',
    x: wsX - 6.8,
    z: wsZ - wsHD + 0.72,
    halfWidth: 2.1,
    halfLength: 0.55,
    yawRad: 0,
    minY: 0,
    maxY: 2.2,
  });
  collision.addStaticObstacle({
    id: 'ws-rack',
    kind: 'obb',
    x: wsX + 6.6,
    z: wsZ - wsHD + 0.9,
    halfWidth: 2.15,
    halfLength: 0.6,
    yawRad: 0,
    minY: 0,
    maxY: 3.1,
  });
  collision.addStaticObstacle({
    id: 'ws-paint-station',
    kind: 'obb',
    x: wsX - wsHW + 0.78,
    z: wsZ - 0.05,
    halfWidth: 0.48,
    halfLength: 2.05,
    yawRad: 0,
    minY: 0,
    maxY: 2.2,
  });

  // 6c. Dirt Bike Track Props (natural tyres, transverse log hops & technical rock garden — 2 static batched entities)
  const bikeTrackPropsData = getBikeTrackStaticProps((x, z) => terrain.sampleRawGroundHeight(x, z));
  const trackPropsMat = materials.getToonMaterial({
    color: '#FFFFFF',
    flatShading: true,
    vertexColors: true,
    keyTag: 'bike-track-props-v1',
  });
  const trackPropParts: GeometryPart[] = [];
  const tyreRingGeom = new CylinderGeometry({ radius: 0.42, height: 0.26, capSegments: 10 });
  const tyreRimGeom = new CylinderGeometry({ radius: 0.22, height: 0.27, capSegments: 8 });
  for (let i = 0; i < bikeTrackPropsData.tyres.length; i++) {
    const t = bikeTrackPropsData.tyres[i];
    const gy = terrain.sampleRawGroundHeight(t.x, t.z);
    const tyreCol = t.colorIndex === 1 ? '#D6453A' : '#242426';
    trackPropParts.push(
      { geometry: tyreRingGeom, transform: trsMatrix(t.x, gy + 0.11, t.z, 0, i * 27, 0), colorHex: tyreCol },
      { geometry: tyreRimGeom, transform: trsMatrix(t.x, gy + 0.11, t.z, 0, i * 27, 0), colorHex: '#151517' },
    );
    if (t.stacked) {
      trackPropParts.push(
        {
          geometry: tyreRingGeom,
          transform: trsMatrix(t.x + 0.04, gy + 0.36, t.z - 0.03, 4, i * 41, -3),
          colorHex: t.colorIndex === 1 ? '#F2F0EB' : '#242426',
        },
        {
          geometry: tyreRimGeom,
          transform: trsMatrix(t.x + 0.04, gy + 0.36, t.z - 0.03, 4, i * 41, -3),
          colorHex: '#151517',
        },
      );
    }
    collision.addStaticObstacle({
      id: `bike-track-tyre-${i}`,
      kind: 'circle',
      x: t.x,
      z: t.z,
      radius: 0.45,
      minY: gy - 0.4,
      maxY: gy + (t.stacked ? 0.65 : 0.35),
      climbable: false,
    });
  }
  const qHorizCyl = new Quat().setFromEulerAngles(90, 0, 0);
  const horizontalSlopeMat = (px: number, py: number, pz: number, yawDeg: number, pitchDeg = 0): Mat4 => {
    const q = new Quat();
    setSlopeRotationQuat(q, yawDeg, pitchDeg, 0);
    q.mul(qHorizCyl);
    const m = new Mat4();
    m.setTRS(new Vec3(px, py, pz), q, new Vec3(1, 1, 1));
    return m;
  };
  const slopeQuatMat = (
    px: number,
    py: number,
    pz: number,
    yawDeg: number,
    pitchDeg: number,
    rollDeg: number,
  ): Mat4 => {
    const q = new Quat();
    setSlopeRotationQuat(q, yawDeg, pitchDeg, rollDeg);
    const m = new Mat4();
    m.setTRS(new Vec3(px, py, pz), q, new Vec3(1, 1, 1));
    return m;
  };
  const sampleSlopePitchRoll = (wx: number, wz: number, yawDeg: number): { pitchDeg: number; rollDeg: number } => {
    const eps = 1.1;
    const yr = (yawDeg * Math.PI) / 180;
    const fx = Math.sin(yr);
    const fz = Math.cos(yr);
    const rx = Math.cos(yr);
    const rz = -Math.sin(yr);
    const hF = terrain.sampleRawGroundHeight(wx + fx * eps, wz + fz * eps);
    const hB = terrain.sampleRawGroundHeight(wx - fx * eps, wz - fz * eps);
    const hR = terrain.sampleRawGroundHeight(wx + rx * eps, wz + rz * eps);
    const hL = terrain.sampleRawGroundHeight(wx - rx * eps, wz - rz * eps);
    const pitchDeg = (-Math.atan2(hF - hB, eps * 2) * 180) / Math.PI;
    const rollDeg = (Math.atan2(hR - hL, eps * 2) * 180) / Math.PI;
    return { pitchDeg, rollDeg };
  };

  for (let i = 0; i < bikeTrackPropsData.logs.length; i++) {
    const lg = bikeTrackPropsData.logs[i];
    const gy = terrain.sampleRawGroundHeight(lg.x, lg.z);
    const logCyY = gy + lg.crownAboveGround - lg.radius;
    const { pitchDeg } = sampleSlopePitchRoll(lg.x, lg.z, lg.yawDeg);
    const logGeom = new CylinderGeometry({ radius: lg.radius, height: lg.length, capSegments: 10 });
    trackPropParts.push({
      geometry: logGeom,
      transform: horizontalSlopeMat(lg.x, logCyY, lg.z, lg.yawDeg, pitchDeg),
      colorHex: '#7A5130',
    });
    collision.addStaticObstacle({
      id: lg.id,
      kind: 'obb',
      x: lg.x,
      z: lg.z,
      halfWidth: lg.radius * 1.15,
      halfLength: lg.length * 0.5,
      yawRad: (lg.yawDeg * Math.PI) / 180,
      minY: gy - 0.4,
      maxY: gy + lg.crownAboveGround,
      climbable: true,
      topY: gy + lg.crownAboveGround,
    });
  }
  const bikeTrackPropsEntity = new Entity('BikeTrackProps');
  if (trackPropParts.length > 0) {
    bikeTrackPropsEntity.addComponent('render', {
      meshInstances: [new MeshInstance(mergeGeometries(device, trackPropParts, true), trackPropsMat)],
      castShadows: false,
      receiveShadows: true,
    });
  }
  root.addChild(bikeTrackPropsEntity);

  const trackRockParts: GeometryPart[] = [];
  for (let i = 0; i < bikeTrackPropsData.rocks.length; i++) {
    const rk = bikeTrackPropsData.rocks[i];
    const gy = terrain.sampleRawGroundHeight(rk.x, rk.z);
    const built = buildFracturedRockGeometry({
      kind: i % 2 === 0 ? 'flatSlab' : 'wideOutcrop',
      seed: 9100 + i * 31,
      scaleX: rk.sx,
      scaleY: rk.sy,
      scaleZ: rk.sz,
      mossAmount: 0.05,
      crackAmount: 0.85,
      detailLevel: 'low',
    });
    const baseOffsetY = gy - 0.14 * rk.sy;
    const trkSlope = sampleSlopePitchRoll(rk.x, rk.z, rk.yawDeg);
    trackRockParts.push({
      geometry: built.geometry,
      transform: slopeQuatMat(rk.x, baseOffsetY, rk.z, rk.yawDeg, trkSlope.pitchDeg, trkSlope.rollDeg),
    });
    collision.addStaticObstacle(
      CollisionWorld.createRockObbObstacle(
        rk.id,
        rk.x,
        baseOffsetY,
        rk.z,
        rk.yawDeg,
        trkSlope.pitchDeg,
        trkSlope.rollDeg,
        1,
        1,
        1,
        built.profile,
      ),
    );
    collision.registerVisualRock({
      id: rk.id,
      source: 'bike-track-rock',
      x: rk.x,
      y: baseOffsetY,
      z: rk.z,
      height: built.height,
    });
  }
  const bikeTrackRocksEntity = new Entity('BikeTrackRockGarden');
  if (trackRockParts.length > 0) {
    bikeTrackRocksEntity.addComponent('render', {
      meshInstances: [new MeshInstance(mergeGeometries(device, trackRockParts, true), boulderMat)],
      castShadows: false,
      receiveShadows: true,
    });
  }
  root.addChild(bikeTrackRocksEntity);

  // 6d. South Off-Road Climb Props (exposed gnarled tree roots, embedded rocks & small climbable ledges)
  const climbPropsData = getOffRoadClimbStaticProps();
  const climbRootParts: GeometryPart[] = [];
  for (let i = 0; i < climbPropsData.roots.length; i++) {
    const rt = climbPropsData.roots[i];
    const gy = terrain.sampleRawGroundHeight(rt.x, rt.z);
    const rootCyY = gy + rt.crownAboveGround - rt.radius - 0.03;
    const { pitchDeg } = sampleSlopePitchRoll(rt.x, rt.z, rt.yawDeg);
    const rootGeom = new CylinderGeometry({ radius: rt.radius, height: rt.length, capSegments: 8 });
    climbRootParts.push({
      geometry: rootGeom,
      transform: horizontalSlopeMat(rt.x, rootCyY, rt.z, rt.yawDeg, pitchDeg),
      colorHex: '#634227',
    });
    collision.addStaticObstacle({
      id: rt.id,
      kind: 'obb',
      x: rt.x,
      z: rt.z,
      halfWidth: rt.radius * 1.15,
      halfLength: rt.length * 0.5,
      yawRad: (rt.yawDeg * Math.PI) / 180,
      minY: gy - 0.35,
      maxY: gy + rt.crownAboveGround,
      climbable: true,
      topY: gy + rt.crownAboveGround,
    });
  }
  const offRoadClimbRootsEntity = new Entity('OffRoadClimbRoots');
  if (climbRootParts.length > 0) {
    offRoadClimbRootsEntity.addComponent('render', {
      meshInstances: [new MeshInstance(mergeGeometries(device, climbRootParts, true), trackPropsMat)],
      castShadows: false,
      receiveShadows: true,
    });
  }
  root.addChild(offRoadClimbRootsEntity);

  const climbRockParts: GeometryPart[] = [];
  for (let i = 0; i < climbPropsData.rocks.length; i++) {
    const rk = climbPropsData.rocks[i];
    const gy = terrain.sampleRawGroundHeight(rk.x, rk.z);
    const built = buildFracturedRockGeometry({
      kind: rk.kind,
      seed: 9700 + i * 37,
      scaleX: rk.sx,
      scaleY: rk.sy,
      scaleZ: rk.sz,
      mossAmount: rk.isLedge ? 0.08 : 0.14,
      crackAmount: 0.88,
      detailLevel: 'low',
    });
    const baseOffsetY = gy - (rk.isLedge ? 0.2 : 0.18) * rk.sy;
    const clSlope = sampleSlopePitchRoll(rk.x, rk.z, rk.yawDeg);
    climbRockParts.push({
      geometry: built.geometry,
      transform: slopeQuatMat(rk.x, baseOffsetY, rk.z, rk.yawDeg, clSlope.pitchDeg, clSlope.rollDeg),
    });
    collision.addStaticObstacle(
      CollisionWorld.createRockObbObstacle(
        rk.id,
        rk.x,
        baseOffsetY,
        rk.z,
        rk.yawDeg,
        clSlope.pitchDeg,
        clSlope.rollDeg,
        1,
        1,
        1,
        built.profile,
      ),
    );
    collision.registerVisualRock({
      id: rk.id,
      source: 'offroad-climb-rock',
      x: rk.x,
      y: baseOffsetY,
      z: rk.z,
      height: built.height,
    });
  }
  const offRoadClimbRocksEntity = new Entity('OffRoadClimbRocks');
  if (climbRockParts.length > 0) {
    offRoadClimbRocksEntity.addComponent('render', {
      meshInstances: [new MeshInstance(mergeGeometries(device, climbRockParts, true), boulderMat)],
      castShadows: false,
      receiveShadows: true,
    });
  }
  root.addChild(offRoadClimbRocksEntity);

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
  const grassWindMat = materials.getToonMaterial({
    color: '#FFFFFF',
    flatShading: true,
    vertexColors: true,
    diffuseMap: textures?.leafTex,
    tiling: [2, 2],
    keyTag: textures ? 'forest-grass-wind' : 'forest-grass-wind-notex',
  });
  const applyFoliageWindShader = (mat: StandardMaterial): void => {
    const grassVs = /* glsl */ `
uniform float uWindTime;
uniform float uWindStrength;
uniform vec2 uWindDir;
#ifdef PIXELSNAP
uniform vec4 screen_size;
#endif
#ifdef SCREENSPACE
uniform float projectionFlipY;
#endif
vec4 evalWorldPosition(vec3 vertexPosition, mat4 modelMatrix) {
	vec3 localPos = getLocalPosition(vertexPosition);
	vec3 instRoot = modelMatrix[3].xyz;
	float hMask = clamp(localPos.y * 0.9, 0.0, 1.35);
	float phase = dot(instRoot.xz, vec2(0.41, 0.37));
	float wave = sin(uWindTime * (2.6 + uWindStrength * 1.8) + phase + localPos.x * 1.4)
		+ 0.45 * cos(uWindTime * 4.9 + phase * 1.3 + localPos.z * 1.6);
	localPos.xz += uWindDir * (hMask * hMask * uWindStrength * (0.14 + 0.12 * wave));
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
	#ifdef SCREENSPACE
		vec4 screenPos = posW;
		screenPos.y *= projectionFlipY;
	#else
		vec4 screenPos = matrix_viewProjection * posW;
	#endif
	return screenPos;
}
vec3 getWorldPosition() {
	return dPositionW;
}
`;
    const chunks = mat.getShaderChunks(SHADERLANGUAGE_GLSL);
    chunks.set('transformVS', grassVs);
    mat.shaderChunksVersion = '2.25';
    mat.setParameter('uWindTime', 0);
    mat.setParameter('uWindStrength', 0.26);
    mat.setParameter('uWindDir', [0.86, 0.51]);
    mat.update();
  };
  applyFoliageWindShader(grassWindMat);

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
  const grass = makeInstancedEntity(device, 'ForestGrass', grassMesh, grassWindMat, MAX_GRASS, false);
  const reeds = makeInstancedEntity(device, 'RiverBankReeds', reedMesh, grassWindMat, MAX_REEDS, false);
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
  const bushPlacements: PropPlacement[] = [];
  const grassPlacements: PropPlacement[] = [];
  const reedPlacements: PropPlacement[] = [];
  const rockBoulderPlacements: PropPlacement[] = [];
  const rockSlabPlacements: PropPlacement[] = [];
  const rockChunkPlacements: PropPlacement[] = [];
  const logPlacements: PropPlacement[] = [];
  const nearCounts = new Array<number>(fractalTrees.variants.length).fill(0);
  const midCounts: Record<TreeSpecies, number> = { pine: 0, oak: 0, birch: 0 };
  const farCounts: Record<TreeSpecies, number> = { pine: 0, oak: 0, birch: 0 };

  let currentTileX = Number.NaN;
  let currentTileZ = Number.NaN;
  let lastLodX = Number.NaN;
  let lastLodZ = Number.NaN;
  let lastCullState: ViewCullState | null = null;
  let lastCullCamX = Number.NaN;
  let lastCullCamZ = Number.NaN;
  let lastCullFwdX = Number.NaN;
  let lastCullFwdY = Number.NaN;
  let lastCullFwdZ = Number.NaN;

  const filterPropBatch = (
    list: readonly PropPlacement[],
    batch: ReturnType<typeof makeInstancedEntity>,
    maxCount: number,
    view: ViewCullState | null,
    padXZ: number,
    padY: number,
  ) => {
    let out = 0;
    for (let i = 0; i < list.length && out < maxCount; i++) {
      const p = list[i];
      if (!view || isSphereInView(p.x, p.y, p.z, p.r, view)) {
        batch.matrices.set(p.m16, out * 16);
        out++;
      }
    }
    uploadMatrixBatch(batch.vb, batch.mi, batch.matrices, out, batch.entity, padXZ, padY);
  };

  const updateTreeLodBuckets = (focusX: number, focusZ: number, view: ViewCullState | null = lastCullState) => {
    nearCounts.fill(0);
    midCounts.pine = 0;
    midCounts.oak = 0;
    midCounts.birch = 0;
    farCounts.pine = 0;
    farCounts.oak = 0;
    farCounts.birch = 0;

    // Keep quarry clearing crisp and comfortably below 80 DCs even with all vehicles in view;
    // Mobile (lowWaterMode) uses mid-LOD & billboard trees to cut leaf & branch triangles heavily.
    const inQuarryZone = Math.hypot(focusX, focusZ) < 60;
    const nearRadius = inQuarryZone || lowWaterMode ? 0 : 42;
    const midRadius = lowWaterMode ? 48 : 108;
    const nearRadiusSq = nearRadius * nearRadius;
    const midRadiusSq = midRadius * midRadius;

    for (let i = 0; i < treePlacements.length; i++) {
      const tp = treePlacements[i];
      const dx = tp.wx - focusX;
      const dz = tp.wz - focusZ;
      const distSq = dx * dx + dz * dz;
      const sp = speciesOrder[tp.speciesIdx];
      const boundR = 7.2 * tp.scale;
      const inView = !view || isSphereInView(tp.wx, tp.wy + 4.4 * tp.scale, tp.wz, boundR, view);

      if (distSq <= nearRadiusSq) {
        const castsShadow = tp.variantIndex === 0 && !lowWaterMode;
        const needShadow =
          castsShadow &&
          view !== null &&
          isShadowBoxNeeded(tp.wx, tp.wy + 4.4 * tp.scale, tp.wz, 3.6 * tp.scale, 5.2 * tp.scale, 3.6 * tp.scale, view);
        if (inView || needShadow) {
          const poolIdx = tp.speciesIdx * 3 + tp.variantIndex;
          const n = nearCounts[poolIdx];
          if (n < MAX_NEAR_VARIANT) {
            nearTreePools[poolIdx].matrices.set(tp.matrix16, n * 16);
            nearCounts[poolIdx] = n + 1;
          }
        }
        continue;
      }

      if (!inView) continue;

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
        6,
        12,
      );
    }
    for (const sp of speciesOrder) {
      uploadMatrixBatch(
        midTreePools[sp].vb,
        midTreePools[sp].mi,
        midTreePools[sp].matrices,
        midCounts[sp],
        midTreePools[sp].entity,
        6,
        12,
      );
      uploadMatrixBatch(
        billboardTreePools[sp].vb,
        billboardTreePools[sp].mi,
        billboardTreePools[sp].matrices,
        farCounts[sp],
        billboardTreePools[sp].entity,
        6,
        12,
      );
    }
    lastLodX = focusX;
    lastLodZ = focusZ;
  };

  const applyViewFilterToDynamicBatches = (view: ViewCullState | null) => {
    filterPropBatch(quarryScatterList, quarryScatter, MAX_QUARRY_SCATTER, view, 3, 2);
    filterPropBatch(bushPlacements, bushes, MAX_BUSHES, view, 3, 3);
    filterPropBatch(grassPlacements, grass, MAX_GRASS, view, 2, 2);
    filterPropBatch(reedPlacements, reeds, MAX_REEDS, view, 2, 3);
    filterPropBatch(rockBoulderPlacements, rockBoulders, MAX_ROCK_BOULDERS, view, 4, 4);
    filterPropBatch(rockSlabPlacements, rockSlabs, MAX_ROCK_SLABS, view, 4, 4);
    filterPropBatch(rockChunkPlacements, rockChunks, MAX_ROCK_CHUNKS, view, 4, 4);
    filterPropBatch(logPlacements, logs, MAX_LOGS, view, 4, 3);
  };

  const populateNearbyProps = (centerTileX: number, centerTileZ: number, focusX = 0, focusZ = 0) => {
    treePlacements.length = 0;
    bushPlacements.length = 0;
    grassPlacements.length = 0;
    reedPlacements.length = 0;
    rockBoulderPlacements.length = 0;
    rockSlabPlacements.length = 0;
    rockChunkPlacements.length = 0;
    logPlacements.length = 0;
    rapidFoamSpots.length = 0;
    const streamedObstacles: StaticObstacle[] = [];

    for (let dz = -FOREST_STREAM_RADIUS; dz <= FOREST_STREAM_RADIUS; dz++) {
      for (let dx = -FOREST_STREAM_RADIUS; dx <= FOREST_STREAM_RADIUS; dx++) {
        const cx = centerTileX + dx;
        const cz = centerTileZ + dz;
        if (cx < 0 || cx >= FOREST_CHUNKS_PER_SIDE || cz < 0 || cz >= FOREST_CHUNKS_PER_SIDE) continue;

        const baseWx = -FOREST_HALF_SIZE + cx * FOREST_CHUNK_WORLD;
        const baseWz = -FOREST_HALF_SIZE + cz * FOREST_CHUNK_WORLD;

        const treePerChunk = lowWaterMode ? 4 : 8;
        for (let i = 0; i < treePerChunk; i++) {
          const rx = hash2d(cx, cz, 10 + i * 3);
          const rz = hash2d(cx, cz, 11 + i * 3);
          const wx = baseWx + rx * FOREST_CHUNK_WORLD;
          const wz = baseWz + rz * FOREST_CHUNK_WORLD;
          const proc = sampleProceduralForest(wx, wz);

          if (proc.clearingFactor > 0.22 || proc.trackBlend > 0.18 || proc.climbBlend > 0.16 || proc.riverDist < proc.riverHalfW + 4.5 || proc.waterfallBlocked) continue;
          if (wx >= -46.5 && wx <= -9.5 && wz >= -43.5 && wz <= -3.5) continue;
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

        // Bushes, Grass & Riverbank Reeds (scaled down in mobile eco mode)
        const vegPerChunk = lowWaterMode ? 5 : 12;
        const maxBushIdx = lowWaterMode ? 2 : 6;
        for (let i = 0; i < vegPerChunk; i++) {
          const wx = baseWx + hash2d(cx, cz, 200 + i * 2) * FOREST_CHUNK_WORLD;
          const wz = baseWz + hash2d(cx, cz, 201 + i * 2) * FOREST_CHUNK_WORLD;
          const proc = sampleProceduralForest(wx, wz);

          // Reeds grow right along moist riverbanks & plunge pool edges (cleared if soil underneath is dug)
          if (
            proc.riverDist >= proc.riverHalfW - 0.5 &&
            proc.riverDist <= proc.riverHalfW + 5.5 &&
            reedPlacements.length < MAX_REEDS
          ) {
            if (terrain.isSoilDisturbedAt?.(wx, wz, 1.8)) continue;
            const rwy = terrain.sampleRawGroundHeight(wx, wz);
            tmpPos.set(wx, rwy - 0.08, wz);
            tmpRot.setFromEulerAngles(0, hash2d(cx, cz, 240 + i) * 360, 0);
            const rScl = 0.8 + hash2d(cx, cz, 250 + i) * 0.5;
            tmpScl.set(rScl, rScl, rScl);
            tmpMat.setTRS(tmpPos, tmpRot, tmpScl);
            reedPlacements.push({
              x: wx,
              y: rwy + 0.8,
              z: wz,
              r: 1.5 * rScl,
              m16: new Float32Array(tmpMat.data),
            });
            continue;
          }

          if (proc.clearingFactor > 0.6 || proc.trackBlend > 0.2 || proc.climbBlend > 0.2 || proc.riverDist < proc.riverHalfW + 3.2 || proc.waterfallBlocked) continue;
          if (wx >= -46.5 && wx <= -9.5 && wz >= -43.5 && wz <= -3.5) continue;
          if (Math.abs(wz) < 6.5 && wx > 32 && wx < 116) continue;
          if (terrain.isSoilDisturbedAt?.(wx, wz, 1.8)) continue;

          const wy = terrain.sampleRawGroundHeight(wx, wz);
          if (wy <= proc.waterSurfaceY + 0.16) continue;
          terrain.sampleNormal(wx, wz, tmpNorm);
          if (tmpNorm.y < 0.78) continue;

          const scl = 0.75 + hash2d(cx, cz, 260 + i) * 0.6;
          tmpPos.set(wx, wy - 0.14, wz);
          tmpRot.setFromEulerAngles(0, hash2d(cx, cz, 290 + i) * 360, 0);
          tmpScl.set(scl, scl, scl);
          tmpMat.setTRS(tmpPos, tmpRot, tmpScl);
          const m16 = new Float32Array(tmpMat.data);
          if (grassPlacements.length < MAX_GRASS) {
            grassPlacements.push({ x: wx, y: wy + 0.4, z: wz, r: 1.2 * scl, m16 });
          }

          if (i < maxBushIdx && proc.clearingFactor < 0.3 && proc.trackBlend < 0.15 && proc.climbBlend < 0.15 && tmpNorm.y > 0.88 && bushPlacements.length < MAX_BUSHES) {
            bushPlacements.push({ x: wx, y: wy + 0.7, z: wz, r: 1.8 * scl, m16 });
          }
        }

        // Varied fractured grey forest rocks & river rapid boulders (non-conical)
        const rockPerChunk = lowWaterMode ? 2 : 4;
        for (let i = 0; i < rockPerChunk; i++) {
          const wx = baseWx + hash2d(cx, cz, 340 + i * 2) * FOREST_CHUNK_WORLD;
          const wz = baseWz + hash2d(cx, cz, 341 + i * 2) * FOREST_CHUNK_WORLD;
          const proc = sampleProceduralForest(wx, wz);
          if (proc.clearingFactor > 0.35 || proc.trackBlend > 0.2 || proc.climbBlend > 0.2 || proc.waterfallBlocked) continue;
          if (wx >= -46.5 && wx <= -9.5 && wz >= -43.5 && wz <= -3.5) continue;
          if (Math.abs(wz) < 11.0 && wx > 32 && wx < 118) continue;

          const wy = terrain.sampleRawGroundHeight(wx, wz);
          const inWaterEdge = proc.riverDist < proc.riverHalfW + 1.5 && i === 0;
          if (!inWaterEdge && proc.riverDist < proc.riverHalfW + 2.5) continue;
          if (!inWaterEdge && terrain.isSoilDisturbedAt?.(wx, wz, 1.8)) continue;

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
          const rPlace: PropPlacement = {
            x: wx,
            y: wy,
            z: wz,
            r: Math.max(sclX, sclZ) * 1.35 + 0.8,
            m16: new Float32Array(tmpMat.data),
          };
          if (roll < 0.45 && rockBoulderPlacements.length < MAX_ROCK_BOULDERS) {
            rockBoulderPlacements.push(rPlace);
            rockProfile = builtForestBoulder.profile;
          } else if (roll < 0.72 && rockSlabPlacements.length < MAX_ROCK_SLABS) {
            rockSlabPlacements.push(rPlace);
            rockProfile = builtForestSlab.profile;
          } else if (rockChunkPlacements.length < MAX_ROCK_CHUNKS) {
            rockChunkPlacements.push(rPlace);
            rockProfile = builtForestChunk.profile;
          } else {
            continue;
          }

          if (inWaterEdge) {
            rapidFoamSpots.push({ x: wx, y: proc.waterSurfaceY + 0.18, z: wz });
          }

          const fRockId = `rock-${cx}-${cz}-${i}`;
          streamedObstacles.push(
            CollisionWorld.createRockObbObstacle(
              fRockId,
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
          collision.registerVisualRock({
            id: fRockId,
            source: 'forest-chunk',
            x: wx,
            y: wy - 0.24,
            z: wz,
            height: sclY,
          });
        }

        // Fallen Logs
        const logPerChunk = lowWaterMode ? 1 : 2;
        for (let i = 0; i < logPerChunk; i++) {
          if (logPlacements.length >= MAX_LOGS) break;
          if (hash2d(cx, cz, 450 + i) > 0.65) continue;
          const wx = baseWx + hash2d(cx, cz, 470 + i * 2) * FOREST_CHUNK_WORLD;
          const wz = baseWz + hash2d(cx, cz, 471 + i * 2) * FOREST_CHUNK_WORLD;
          const proc = sampleProceduralForest(wx, wz);
          if (proc.clearingFactor > 0.28 || proc.trackBlend > 0.2 || proc.climbBlend > 0.2 || proc.riverDist < proc.riverHalfW + 3.5 || proc.waterfallBlocked) continue;
          if (wx >= -46.5 && wx <= -9.5 && wz >= -43.5 && wz <= -3.5) continue;
          if (Math.abs(wz) < 7.5 && wx > 30 && wx < 115) continue;
          if (terrain.isSoilDisturbedAt?.(wx, wz, 2.2)) continue;

          terrain.sampleNormal(wx, wz, tmpNorm);
          if (tmpNorm.y < 0.82) continue;

          const wy = terrain.sampleRawGroundHeight(wx, wz);
          const yaw = hash2d(cx, cz, 500 + i) * 360;
          tmpPos.set(wx, wy - 0.04, wz);
          tmpRot.setFromEulerAngles(0, yaw, 0);
          tmpScl.set(1, 1, 1);
          tmpMat.setTRS(tmpPos, tmpRot, tmpScl);
          logPlacements.push({
            x: wx,
            y: wy + 0.3,
            z: wz,
            r: 2.8,
            m16: new Float32Array(tmpMat.data),
          });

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

    updateTreeLodBuckets(focusX, focusZ, lastCullState);
    applyViewFilterToDynamicBatches(lastCullState);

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
  let lastTerrainDeformRev = terrain.getDeformationRevision?.() ?? 0;
  let propRefreshCooldown = 0;

  return {
    root,
    sunLightEntity,
    skyEntity,
    skyMaterial,
    bridgeCenter: new Vec3(FOREST_BRIDGE.x, FOREST_BRIDGE.deckY, FOREST_BRIDGE.z),
    fordCenter: new Vec3(fordPt.x, fordPt.surfaceY, fordPt.z),
    waterfallPos: new Vec3(WATERFALL_POS.x, WATERFALL_POS.poolY, WATERFALL_POS.z),
    breakableRocks,
    dugWaterFlow,
    setWorkshopRackAttachment(activeAttachment: 'bucket' | 'breaker') {
      wsRackBucketEntity.enabled = activeAttachment === 'breaker';
      wsRackBreakerEntity.enabled = activeAttachment === 'bucket';
    },
    setAtmosphereTint(nightFactor: number, fogColor: Color) {
      curNightFactor = nightFactor;
      curFogColor.copy(fogColor);
    },
    setWaterLowQuality(low: boolean) {
      const changed = lowWaterMode !== low;
      lowWaterMode = low;
      waterMat.gloss = low ? 0.2 : 0.92;
      waterMat.opacity = low ? 0.95 : 0.84;
      waterMat.update();
      if (sunLightEntity.light) {
        sunLightEntity.light.castShadows = !low;
        sunLightEntity.light.shadowType = low ? SHADOW_PCF1_16F : SHADOW_PCF3_16F;
        sunLightEntity.light.shadowDistance = low ? 34 : 58;
      }
      for (const sec of quarryWallSectors) {
        sec.mi.mesh = low ? sec.meshLo : sec.meshHi;
      }
      breakableRocks.setDetailLow(low);
      dugWaterFlow.setLowQuality(low);
      waterfallSys.setLowQuality(low);
      if (changed && Number.isFinite(currentTileX) && Number.isFinite(currentTileZ)) {
        populateNearbyProps(
          currentTileX,
          currentTileZ,
          Number.isFinite(lastLodX) ? lastLodX : 0,
          Number.isFinite(lastLodZ) ? lastLodZ : 0,
        );
      } else if (Number.isFinite(lastLodX) && Number.isFinite(lastLodZ)) {
        updateTreeLodBuckets(lastLodX, lastLodZ, lastCullState);
      }
    },
    updateViewCulling(view: ViewCullState) {
      lastCullState = view;
      terrain.updateViewCulling(view);
      for (let i = 0; i < riverChunks.length; i++) {
        const rc = riverChunks[i];
        rc.entity.enabled = isBoundingBoxInView(rc.bounds, view);
      }
      for (let s = 0; s < quarryWallSectors.length; s++) {
        const sec = quarryWallSectors[s];
        const b = sec.bounds;
        const inView = isBoundingBoxInView(b, view);
        const needShadow =
          !lowWaterMode &&
          isShadowBoxNeeded(b.center.x, b.center.y, b.center.z, b.halfExtents.x, b.halfExtents.y, b.halfExtents.z, view);
        sec.entity.enabled = inView || needShadow;
        sec.mi.castShadow = needShadow;
      }
      for (let s = 0; s < quarryRubbleSectors.length; s++) {
        const sec = quarryRubbleSectors[s];
        sec.entity.enabled = isBoundingBoxInView(sec.bounds, view);
      }
      workstationEntity.enabled =
        isBoxInView(wsX, wsFloorTopY + wallH * 0.5, wsZ, wsHW + 3, wallH + 2, wsHD + 3, view) ||
        (!lowWaterMode && isShadowBoxNeeded(wsX, wsFloorTopY + wallH * 0.5, wsZ, wsHW + 3, wallH + 2, wsHD + 3, view));
      bridgeEntity.enabled =
        isBoxInView(FOREST_BRIDGE.x, FOREST_BRIDGE.deckY, FOREST_BRIDGE.z, FOREST_BRIDGE.halfX + 1, 5, FOREST_BRIDGE.halfZ + 1, view) ||
        (!lowWaterMode && isShadowBoxNeeded(FOREST_BRIDGE.x, FOREST_BRIDGE.deckY, FOREST_BRIDGE.z, FOREST_BRIDGE.halfX + 1, 5, FOREST_BRIDGE.halfZ + 1, view));
      const nearBikeInView = isBoxInView(-74, 4, -84, 52, 22, 52, view);
      bikeTrackPropsEntity.enabled = nearBikeInView;
      bikeTrackRocksEntity.enabled = nearBikeInView;
      const climbInView = isBoxInView(8, 12, 58, 48, 28, 48, view);
      offRoadClimbRootsEntity.enabled = climbInView;
      offRoadClimbRocksEntity.enabled = climbInView;

      const wfInView = isBoxInView(WATERFALL_POS.x, WATERFALL_POS.poolY + 10, WATERFALL_POS.z, 54, 26, 54, view);
      waterfallSys.cliffEntity.enabled = wfInView;
      waterfallSys.waterEntity.enabled = wfInView;

      const movedSq =
        Number.isFinite(lastCullCamX)
          ? (view.camX - lastCullCamX) ** 2 + (view.camZ - lastCullCamZ) ** 2
          : Infinity;
      const dirDot =
        Number.isFinite(lastCullFwdX)
          ? view.fwdX * lastCullFwdX + view.fwdY * lastCullFwdY + view.fwdZ * lastCullFwdZ
          : -1;
      if (movedSq > 12.25 || dirDot < 0.9968) {
        lastCullCamX = view.camX;
        lastCullCamZ = view.camZ;
        lastCullFwdX = view.fwdX;
        lastCullFwdY = view.fwdY;
        lastCullFwdZ = view.fwdZ;
        updateTreeLodBuckets(
          Number.isFinite(lastLodX) ? lastLodX : view.camX,
          Number.isFinite(lastLodZ) ? lastLodZ : view.camZ,
          view,
        );
        applyViewFilterToDynamicBatches(view);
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
      wind?: WindState,
    ) {
      if (typeof nightFactor === 'number') curNightFactor = nightFactor;
      if (fogColor) curFogColor.copy(fogColor);
      if (!lowWaterMode || rainIntensity > 0.05) {
        const scrollMul = (lowWaterMode ? 0.45 : 1.0) * (1 + rainIntensity * 0.52);
        waterOffset.set(0, -timeSec * 0.24 * scrollMul);
        waterMat.diffuseMapOffset = waterOffset;
      }

      if (!lowWaterMode) {
        fractalTrees.updateWind(timeSec, rainIntensity, wind);
      } else if (wind) {
        fractalTrees.updateWind(timeSec, rainIntensity, {
          ...wind,
          strength: wind.strength * 0.5,
          gust: wind.gust * 0.5,
        });
      }
      grassWindMat.setParameter('uWindTime', timeSec);
      grassWindMat.setParameter('uWindStrength', wind ? wind.strength : 0.24 + rainIntensity * 0.5);
      if (wind) {
        grassWindMat.setParameter('uWindDir', [wind.dirX, wind.dirZ]);
      }
      const distQuarry = Math.hypot(playerX, playerZ);
      const qMax = lowWaterMode ? 150 : 210;
      if (!lastCullState) {
        workstationEntity.enabled = distQuarry < qMax;
        quarryScatter.entity.enabled = distQuarry < (lowWaterMode ? 120 : 180);
        for (const sec of quarryRubbleSectors) sec.entity.enabled = distQuarry < qMax;
        for (const sec of quarryWallSectors) sec.entity.enabled = distQuarry < (lowWaterMode ? 175 : 260);
        const nearBikeTrack = Math.hypot(playerX + 74, playerZ + 84) < (lowWaterMode ? 190 : 280);
        bikeTrackPropsEntity.enabled = nearBikeTrack;
        bikeTrackRocksEntity.enabled = nearBikeTrack;
        const nearOffRoadClimb = Math.hypot(playerX - 8, playerZ - 58) < (lowWaterMode ? 175 : 240);
        offRoadClimbRootsEntity.enabled = nearOffRoadClimb;
        offRoadClimbRocksEntity.enabled = nearOffRoadClimb;
        bridgeEntity.enabled =
          Math.hypot(playerX - FOREST_BRIDGE.x, playerZ - FOREST_BRIDGE.z) < (lowWaterMode ? 180 : 250);
      }
      breakableRocks.setActiveRange(playerX, playerZ);
      dugWaterFlow.step(dt, rainIntensity);
      terrain.flushPendingMeshesIfDue(false);
      waterfallSys.update(
        timeSec,
        dt,
        playerX,
        playerZ,
        lowWaterMode ? undefined : particles,
        rainIntensity,
        curNightFactor,
        curFogColor,
      );

      const tx = clampTile(playerX);
      const tz = clampTile(playerZ);
      const curDeformRev = terrain.getDeformationRevision?.() ?? lastTerrainDeformRev;
      propRefreshCooldown = Math.max(0, propRefreshCooldown - dt);
      if (tx !== currentTileX || tz !== currentTileZ) {
        currentTileX = tx;
        currentTileZ = tz;
        lastTerrainDeformRev = curDeformRev;
        terrain.updateStreamingCenter(playerX, playerZ);
        populateNearbyProps(tx, tz, playerX, playerZ);
      } else if (curDeformRev !== lastTerrainDeformRev && (propRefreshCooldown <= 0 || dt === 0)) {
        lastTerrainDeformRev = curDeformRev;
        propRefreshCooldown = 0.14;
        populateNearbyProps(currentTileX, currentTileZ, playerX, playerZ);
      } else if (Math.hypot(playerX - lastLodX, playerZ - lastLodZ) > 14) {
        updateTreeLodBuckets(playerX, playerZ, lastCullState);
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
      breakableRocks.destroy();
      for (const rc of riverChunks) rc.mesh.destroy();
      for (const ws of quarryWallSectors) {
        ws.meshHi.destroy();
        ws.meshLo.destroy();
      }
      for (const rs of quarryRubbleSectors) rs.mesh.destroy();
      waterfallSys.destroy();
      terrain.attachWaterFlow(null);
      dugWaterFlow.destroy();
      root.destroy();
    },
  };
}
