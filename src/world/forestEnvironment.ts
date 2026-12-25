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
  SHADOW_PCF3_32F,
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
import type { CollisionWorld, StaticObstacle } from './collisionWorld';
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
  sampleProceduralForest,
} from './forestTerrain';

export interface ForestEnvironment {
  root: Entity;
  sunLightEntity: Entity;
  bridgeCenter: Vec3;
  fordCenter: Vec3;
  waterfallPos: Vec3;
  update: (timeSec: number, dt: number, playerX: number, playerZ: number, particles?: ParticlePool) => void;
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
): void {
  mi.instancingCount = count;
  if (count <= 0) return;
  const locked = vb.lock() as ArrayBuffer;
  new Float32Array(locked).set(matrices.subarray(0, count * 16));
  vb.unlock();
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

  // 2. Single shadow-casting directional sun
  const sunLightEntity = new Entity('DirectionalSun');
  sunLightEntity.addComponent('light', {
    type: 'directional',
    color: hexColor(PALETTE.sunLight),
    intensity: 1.55,
    castShadows: true,
    shadowResolution: 2048,
    shadowDistance: 74,
    shadowType: SHADOW_PCF3_32F,
    shadowBias: 0.25,
    normalOffsetBias: 0.05,
  });
  sunLightEntity.setPosition(38, 52, 32);
  sunLightEntity.lookAt(Vec3.ZERO);
  root.addChild(sunLightEntity);

  const sunDir = sunLightEntity.forward.clone().mulScalar(-1).normalize();

  // 3. Sky Dome
  const skyEntity = new Entity('SkyDome');
  const skyMesh = Mesh.fromGeometry(
    device,
    new SphereGeometry({ radius: 360, latitudeBands: 16, longitudeBands: 24 }),
  );
  skyEntity.addComponent('render', {
    meshInstances: [new MeshInstance(skyMesh, materials.createSkyDomeMaterial(sunDir))],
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
        transform: trsMatrix(FOREST_BRIDGE.x + px, -0.35, FOREST_BRIDGE.z - 2.6),
        colorHex: '#4F4A46',
        atlasTile: [0, 1, 2, 2],
      },
      {
        geometry: new CylinderGeometry({ radius: 0.28, height: 5.2, capSegments: 8 }),
        transform: trsMatrix(FOREST_BRIDGE.x + px, -0.35, FOREST_BRIDGE.z + 2.6),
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
    z: FOREST_BRIDGE.z - FOREST_BRIDGE.halfZ - 0.15,
    halfWidth: FOREST_BRIDGE.halfX + 0.5,
    halfLength: 0.38,
    yawRad: 0,
    minY: FOREST_BRIDGE.deckY - 0.5,
    maxY: FOREST_BRIDGE.deckY + 2.2,
  });
  collision.addStaticObstacle({
    id: 'bridge-rail-south',
    kind: 'obb',
    x: FOREST_BRIDGE.x,
    z: FOREST_BRIDGE.z + FOREST_BRIDGE.halfZ + 0.15,
    halfWidth: FOREST_BRIDGE.halfX + 0.5,
    halfLength: 0.38,
    yawRad: 0,
    minY: FOREST_BRIDGE.deckY - 0.5,
    maxY: FOREST_BRIDGE.deckY + 2.2,
  });
  for (const px of [-14, -7, 0, 7, 14]) {
    collision.addStaticObstacle({
      id: `bridge-pier-n-${px}`,
      kind: 'circle',
      x: FOREST_BRIDGE.x + px,
      z: FOREST_BRIDGE.z - 2.6,
      radius: 0.44,
      minY: -3.0,
      maxY: FOREST_BRIDGE.deckY - 0.25,
    });
    collision.addStaticObstacle({
      id: `bridge-pier-s-${px}`,
      kind: 'circle',
      x: FOREST_BRIDGE.x + px,
      z: FOREST_BRIDGE.z + 2.6,
      radius: 0.44,
      minY: -3.0,
      maxY: FOREST_BRIDGE.deckY - 0.25,
    });
  }

  // 5. Monotonic Downhill River & Circular Terminal Lake Mesh (depth-colored: pale shallows -> deep blue)
  const pts = getRiverPathPoints();
  const LAKE_SEGS = 24;
  const riverRibbonVerts = pts.length * 3;
  const riverVerts = riverRibbonVerts + 1 + LAKE_SEGS;
  const riverPos = new Float32Array(riverVerts * 3);
  const riverNorm = new Float32Array(riverVerts * 3);
  const riverUv = new Float32Array(riverVerts * 2);
  const riverColors = new Uint8Array(riverVerts * 4);
  const riverIdx = new Uint16Array((pts.length - 1) * 12 + LAKE_SEGS * 3);

  const shallowCol = new Color().fromString('#7CEBFF');
  const midCol = new Color().fromString('#3BC4E2');
  const deepCol = new Color().fromString('#19759E');
  const rapidCol = new Color().fromString('#C7F7FF');

  let distAccum = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (i > 0) {
      distAccum += Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z);
    }
    const rightX = -p.dirZ;
    const rightZ = p.dirX;
    const hw = p.halfWidth + 2.4;

    const coords: Array<[number, number]> = [
      [p.x - rightX * hw, p.z - rightZ * hw],
      [p.x, p.z],
      [p.x + rightX * hw, p.z + rightZ * hw],
    ];
    const centerColor =
      p.flowSpeed > 3.2
        ? rapidCol
        : p.bedDepth > 2.2
          ? deepCol
          : p.bedDepth < 0.7
            ? shallowCol
            : midCol;

    for (let s = 0; s < 3; s++) {
      const vIdx = i * 3 + s;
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
      riverColors[vIdx * 4 + 3] = s === 1 ? 225 : 165;
    }
  }

  let rIi = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const a0 = i * 3;
    const a1 = a0 + 1;
    const a2 = a0 + 2;
    const b0 = a0 + 3;
    const b1 = a0 + 4;
    const b2 = a0 + 5;
    // CCW winding with +Y upward front face: edge1=(a1-a0)=-right, edge2=(b0-a0)=+dir -> (-right x dir)=+Y
    riverIdx[rIi++] = a0;
    riverIdx[rIi++] = a1;
    riverIdx[rIi++] = b0;
    riverIdx[rIi++] = a1;
    riverIdx[rIi++] = b1;
    riverIdx[rIi++] = b0;

    riverIdx[rIi++] = a1;
    riverIdx[rIi++] = a2;
    riverIdx[rIi++] = b1;
    riverIdx[rIi++] = a2;
    riverIdx[rIi++] = b2;
    riverIdx[rIi++] = b1;
  }

  // Add full circular Terminal Lake water disc at (LAKE_CENTER.x, LAKE_CENTER.z)
  const lakeCenterIdx = riverRibbonVerts;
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

  // 6. Towering Waterfall Cliff Sheet & Plunge Foam Apron at (-860, -880) + Natural Rim Boulders
  const wfDrop = WATERFALL_POS.topY - WATERFALL_POS.poolY;
  const wfSheetMesh = mergeGeometries(
    device,
    [
      // Main falling curtain
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(8.2, wfDrop * 0.54, 1.3), radius: 0.4 }),
        transform: trsMatrix(-6, WATERFALL_POS.poolY + wfDrop * 0.5, -8, 12, 42, 0),
        colorHex: '#BCEFFF',
        uvScale: 3,
      },
      // Side cascade
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(4.5, wfDrop * 0.44, 1.0), radius: 0.3 }),
        transform: trsMatrix(3.5, WATERFALL_POS.poolY + wfDrop * 0.42, -11, 14, 34, 0),
        colorHex: '#D8F8FF',
        uvScale: 2,
      },
      // Foaming plunge pool collar
      {
        geometry: new CylinderGeometry({ radius: 13.5, height: 0.32, capSegments: 16 }),
        transform: trsMatrix(1, WATERFALL_POS.poolY + 0.14, 1),
        colorHex: '#F2FCFF',
      },
    ],
    true,
  );
  const waterfallMat = materials.getToonMaterial({
    color: '#FFFFFF',
    vertexColors: true,
    emissive: '#B8F0FF',
    emissiveIntensity: 0.38,
    diffuseMap: textures?.waterTex,
    tiling: [2, 3],
    opacity: 0.9,
    depthWrite: false,
    keyTag: textures ? 'waterfall-sheet-tex' : 'waterfall-sheet',
  });
  const waterfallEntity = new Entity('ForestWaterfall');
  waterfallEntity.addComponent('render', {
    meshInstances: [new MeshInstance(wfSheetMesh, waterfallMat)],
    castShadows: false,
    receiveShadows: false,
  });
  waterfallEntity.setPosition(WATERFALL_POS.x, 0, WATERFALL_POS.z);
  root.addChild(waterfallEntity);

  // Natural cliff boulders blocking top-of-cliff rim naturally (zero invisible walls!)
  const wfRimOffsets: Array<[number, number, number]> = [
    [-22, -22, 6.2],
    [-12, -26, 6.8],
    [0, -28, 6.4],
    [12, -24, 5.8],
    [-28, -10, 6.0],
    [-28, 2, 5.2],
    [-34, -30, 8.5],
  ];
  const wfRockParts: GeometryPart[] = [];
  for (let i = 0; i < wfRimOffsets.length; i++) {
    const [ox, oz, rad] = wfRimOffsets[i];
    const wx = WATERFALL_POS.x + ox;
    const wz = WATERFALL_POS.z + oz;
    const wy = terrain.sampleRawGroundHeight(wx, wz);
    wfRockParts.push({
      geometry: new ConeGeometry({ baseRadius: rad, height: rad * 1.9, capSegments: 6 }),
      transform: trsMatrix(wx, wy + rad * 0.65, wz, 4, i * 47, 0),
      colorHex: '#7A6C60',
    });
    collision.addStaticObstacle({
      id: `waterfall-cliff-${i}`,
      kind: 'circle',
      x: wx,
      z: wz,
      radius: rad * 0.88,
      minY: wy - 4,
      maxY: wy + rad * 2.2,
    });
  }
  const boulderMat = materials.getToonMaterial({
    color: '#FFFFFF',
    flatShading: true,
    vertexColors: true,
    diffuseMap: textures?.rockTex,
    diffuseDetailMap: textures?.groundDetailTex,
    tiling: [2, 2],
    detailTiling: [3.3, 3.3],
    keyTag: textures ? 'forest-rock-tex' : 'forest-rock',
  });
  const wfCliffRocksEntity = new Entity('WaterfallCliffRocks');
  wfCliffRocksEntity.addComponent('render', {
    meshInstances: [new MeshInstance(mergeGeometries(device, wfRockParts, true), boulderMat)],
    castShadows: true,
    receiveShadows: true,
  });
  root.addChild(wfCliffRocksEntity);

  // 6b. Base Quarry Perimeter Rock Walls, Terrace Boulders & Crushed Gravel Cones
  const quarryWallParts: GeometryPart[] = [];
  const quarryWallSpots: Array<[number, number, number, number, number]> = [
    // [x, z, radius, height, colorKind (0=rock, 1=gravel)]
    [-34, -28, 5.4, 9.2, 0],
    [-37, -14, 5.8, 10.4, 0],
    [-38, 2, 6.2, 11.0, 0],
    [-36, 16, 5.5, 9.6, 0],
    [-28, 29, 5.2, 8.8, 0],
    [-14, 34, 4.8, 7.6, 0],
    [4, 34, 4.6, 6.8, 0],
    [-14, -34, 5.0, 8.2, 0],
    [22, -29, 4.5, 7.2, 0],
    // Quarry boulders & crushed gravel mounds around yard perimeter
    [-28, 18, 2.2, 2.9, 0],
    [-29, -8, 1.85, 2.5, 0],
    [18, 26, 2.3, 3.0, 0],
    [-8, 28, 2.6, 2.1, 1],
    [20, -20, 2.4, 2.0, 1],
  ];
  for (let i = 0; i < quarryWallSpots.length; i++) {
    const [qx, qz, qRad, qH, qKind] = quarryWallSpots[i];
    const qy = terrain.sampleRawGroundHeight(qx, qz);
    quarryWallParts.push({
      geometry: new ConeGeometry({
        baseRadius: qRad,
        height: qH,
        capSegments: qKind === 1 ? 10 : 6,
      }),
      transform: trsMatrix(qx, qy + qH * 0.42, qz, qKind === 1 ? 0 : 4, i * 41, 0),
      colorHex: qKind === 1 ? '#C78A4A' : '#85776C',
    });
    collision.addStaticObstacle({
      id: `quarry-rock-${i}`,
      kind: 'circle',
      x: qx,
      z: qz,
      radius: qRad * 0.85,
      minY: qy - 1.5,
      maxY: qy + qH,
    });
  }
  const quarryWallsEntity = new Entity('QuarryWallsAndBoulders');
  quarryWallsEntity.addComponent('render', {
    meshInstances: [new MeshInstance(mergeGeometries(device, quarryWallParts, true), boulderMat)],
    castShadows: true,
    receiveShadows: true,
  });
  root.addChild(quarryWallsEntity);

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

  const pineMesh = mergeGeometries(
    device,
    [
      {
        geometry: new CylinderGeometry({ radius: 0.34, height: 3.6, capSegments: 7 }),
        transform: trsMatrix(0, 1.8, 0),
        colorHex: '#6F492C',
      },
      {
        geometry: new ConeGeometry({ baseRadius: 2.3, height: 4.2, capSegments: 7 }),
        transform: trsMatrix(0, 4.4, 0),
        colorHex: '#2E7836',
      },
      {
        geometry: new ConeGeometry({ baseRadius: 1.75, height: 3.6, capSegments: 7 }),
        transform: trsMatrix(0, 6.4, 0),
        colorHex: '#398A3F',
      },
      {
        geometry: new ConeGeometry({ baseRadius: 1.15, height: 2.8, capSegments: 7 }),
        transform: trsMatrix(0, 8.2, 0),
        colorHex: '#469C48',
      },
    ],
    true,
  );
  const oakMesh = mergeGeometries(
    device,
    [
      {
        geometry: new CylinderGeometry({ radius: 0.45, height: 3.4, capSegments: 8 }),
        transform: trsMatrix(0, 1.7, 0),
        colorHex: '#7A5132',
      },
      {
        geometry: new SphereGeometry({ radius: 2.3, latitudeBands: 6, longitudeBands: 9 }),
        transform: trsMatrix(0, 4.5, 0, 0, 0, 0, 1.2, 0.85, 1.15),
        colorHex: '#4BA03F',
      },
      {
        geometry: new SphereGeometry({ radius: 1.55, latitudeBands: 5, longitudeBands: 8 }),
        transform: trsMatrix(1.1, 5.2, 0.7, 0, 0, 0, 1.0, 0.78, 1.0),
        colorHex: '#62B84A',
      },
    ],
    true,
  );
  const birchMesh = mergeGeometries(
    device,
    [
      {
        geometry: new CylinderGeometry({ radius: 0.24, height: 4.5, capSegments: 7 }),
        transform: trsMatrix(0, 2.25, 0),
        colorHex: '#EDE6DA',
      },
      {
        geometry: new SphereGeometry({ radius: 1.7, latitudeBands: 6, longitudeBands: 8 }),
        transform: trsMatrix(0, 5.2, 0, 0, 0, 0, 1.0, 1.15, 1.0),
        colorHex: '#7BC043',
      },
    ],
    true,
  );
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
  const rockMesh = mergeGeometries(
    device,
    [
      {
        geometry: new ConeGeometry({ baseRadius: 1.35, height: 1.9, capSegments: 6 }),
        transform: trsMatrix(0, 0.65, 0, 0, 0, 0, 1.2, 0.85, 1.0),
        colorHex: '#877B72',
      },
      {
        geometry: new ConeGeometry({ baseRadius: 0.85, height: 1.3, capSegments: 5 }),
        transform: trsMatrix(0.75, 0.45, 0.35, 10, 25, -8),
        colorHex: '#6E7F5B',
      },
    ],
    true,
  );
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

  const MAX_PINES = 180;
  const MAX_OAKS = 140;
  const MAX_BIRCH = 120;
  const MAX_BUSHES = 220;
  const MAX_GRASS = 320;
  const MAX_REEDS = 150;
  const MAX_ROCKS = 115;
  const MAX_LOGS = 80;

  const pines = makeInstancedEntity(device, 'ForestPines', pineMesh, leafTexMat, MAX_PINES, true);
  const oaks = makeInstancedEntity(device, 'ForestOaks', oakMesh, leafTexMat, MAX_OAKS, true);
  const birches = makeInstancedEntity(device, 'ForestBirches', birchMesh, leafTexMat, MAX_BIRCH, true);
  const bushes = makeInstancedEntity(device, 'ForestBushes', bushMesh, leafTexMat, MAX_BUSHES, false);
  const grass = makeInstancedEntity(device, 'ForestGrass', grassMesh, leafTexMat, MAX_GRASS, false);
  const reeds = makeInstancedEntity(device, 'RiverBankReeds', reedMesh, leafTexMat, MAX_REEDS, false);
  const rocks = makeInstancedEntity(device, 'ForestRocks', rockMesh, boulderMat, MAX_ROCKS, true);
  const logs = makeInstancedEntity(device, 'ForestLogs', logMesh, treeTexMat, MAX_LOGS, true);

  root.addChild(pines.entity);
  root.addChild(oaks.entity);
  root.addChild(birches.entity);
  root.addChild(bushes.entity);
  root.addChild(grass.entity);
  root.addChild(reeds.entity);
  root.addChild(rocks.entity);
  root.addChild(logs.entity);

  const tmpMat = new Mat4();
  const tmpPos = new Vec3();
  const tmpRot = new Quat();
  const tmpScl = new Vec3();
  const tmpNorm = new Vec3();
  const waterOffset = new Vec2(0, 0);
  const wfOffset = new Vec2(0, 0);
  const rapidFoamSpots: Array<{ x: number; y: number; z: number }> = [];

  let currentTileX = Number.NaN;
  let currentTileZ = Number.NaN;

  const populateNearbyProps = (centerTileX: number, centerTileZ: number) => {
    let nPine = 0;
    let nOak = 0;
    let nBirch = 0;
    let nBush = 0;
    let nGrass = 0;
    let nReed = 0;
    let nRock = 0;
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

          if (proc.clearingFactor > 0.25 || proc.riverDist < proc.riverHalfW + 4.5 || proc.waterfallBlocked) continue;
          if (Math.abs(wz) < 7.5 && wx > 28 && wx < 118) continue;
          if (proc.meadowFactor > 0.72 && hash2d(cx, cz, 99 + i) > 0.35) continue;

          const wy = terrain.sampleRawGroundHeight(wx, wz);
          const scale = 0.8 + hash2d(cx, cz, 50 + i) * 0.65;
          const yaw = hash2d(cx, cz, 80 + i) * 360;
          const kindRoll = hash2d(cx, cz, 120 + i);

          tmpPos.set(wx, wy - 0.12, wz);
          tmpRot.setFromEulerAngles(0, yaw, 0);
          tmpScl.set(scale, scale, scale);
          tmpMat.setTRS(tmpPos, tmpRot, tmpScl);

          if (kindRoll < 0.44 && nPine < MAX_PINES) {
            pines.matrices.set(tmpMat.data, nPine++ * 16);
            streamedObstacles.push({
              id: `pine-${cx}-${cz}-${i}`,
              kind: 'circle',
              x: wx,
              z: wz,
              radius: 0.55 * scale,
              minY: wy,
              maxY: wy + 9.2 * scale,
            });
          } else if (kindRoll < 0.76 && nOak < MAX_OAKS) {
            oaks.matrices.set(tmpMat.data, nOak++ * 16);
            streamedObstacles.push({
              id: `oak-${cx}-${cz}-${i}`,
              kind: 'circle',
              x: wx,
              z: wz,
              radius: 0.68 * scale,
              minY: wy,
              maxY: wy + 6.4 * scale,
            });
          } else if (nBirch < MAX_BIRCH) {
            birches.matrices.set(tmpMat.data, nBirch++ * 16);
            streamedObstacles.push({
              id: `birch-${cx}-${cz}-${i}`,
              kind: 'circle',
              x: wx,
              z: wz,
              radius: 0.45 * scale,
              minY: wy,
              maxY: wy + 6.8 * scale,
            });
          }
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
          if (tmpNorm.y < 0.85) continue;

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

        // Boulders (both forest hills AND river rapid boulders for whitewater foam)
        for (let i = 0; i < 4; i++) {
          if (nRock >= MAX_ROCKS) break;
          const wx = baseWx + hash2d(cx, cz, 340 + i * 2) * FOREST_CHUNK_WORLD;
          const wz = baseWz + hash2d(cx, cz, 341 + i * 2) * FOREST_CHUNK_WORLD;
          const proc = sampleProceduralForest(wx, wz);
          if (proc.clearingFactor > 0.35 || proc.waterfallBlocked) continue;
          if (Math.abs(wz) < 7 && wx > 30 && wx < 115) continue;

          const wy = terrain.sampleRawGroundHeight(wx, wz);
          const inWaterEdge = proc.riverDist < proc.riverHalfW + 1.5 && i === 0;
          if (!inWaterEdge && proc.riverDist < proc.riverHalfW + 2.5) continue;

          const scl = inWaterEdge
            ? 0.65 + hash2d(cx, cz, 380 + i) * 0.55
            : 0.8 + hash2d(cx, cz, 380 + i) * 0.95;
          tmpPos.set(wx, wy - 0.15, wz);
          tmpRot.setFromEulerAngles(0, hash2d(cx, cz, 400 + i) * 360, 0);
          tmpScl.set(scl, scl, scl);
          tmpMat.setTRS(tmpPos, tmpRot, tmpScl);
          rocks.matrices.set(tmpMat.data, nRock++ * 16);

          if (inWaterEdge) {
            rapidFoamSpots.push({ x: wx, y: proc.waterSurfaceY + 0.18, z: wz });
          }

          streamedObstacles.push({
            id: `rock-${cx}-${cz}-${i}`,
            kind: 'circle',
            x: wx,
            z: wz,
            radius: 1.45 * scl,
            minY: wy - 0.5,
            maxY: wy + 2.1 * scl,
          });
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
            halfWidth: 0.42,
            halfLength: 2.1,
            yawRad: (yaw * Math.PI) / 180,
            minY: wy - 0.2,
            maxY: wy + 0.9,
          });
        }
      }
    }

    uploadMatrixBatch(pines.vb, pines.mi, pines.matrices, nPine);
    uploadMatrixBatch(oaks.vb, oaks.mi, oaks.matrices, nOak);
    uploadMatrixBatch(birches.vb, birches.mi, birches.matrices, nBirch);
    uploadMatrixBatch(bushes.vb, bushes.mi, bushes.matrices, nBush);
    uploadMatrixBatch(grass.vb, grass.mi, grass.matrices, nGrass);
    uploadMatrixBatch(reeds.vb, reeds.mi, reeds.matrices, nReed);
    uploadMatrixBatch(rocks.vb, rocks.mi, rocks.matrices, nRock);
    uploadMatrixBatch(logs.vb, logs.mi, logs.matrices, nLog);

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

  return {
    root,
    sunLightEntity,
    bridgeCenter: new Vec3(FOREST_BRIDGE.x, FOREST_BRIDGE.deckY, FOREST_BRIDGE.z),
    fordCenter: new Vec3(fordPt.x, fordPt.surfaceY, fordPt.z),
    waterfallPos: new Vec3(WATERFALL_POS.x, WATERFALL_POS.poolY, WATERFALL_POS.z),
    setWaterLowQuality(low: boolean) {
      lowWaterMode = low;
      waterMat.gloss = low ? 0.35 : 0.92;
      waterMat.opacity = low ? 0.9 : 0.84;
      waterMat.update();
    },
    update(timeSec: number, dt: number, playerX: number, playerZ: number, particles?: ParticlePool) {
      const scrollMul = lowWaterMode ? 0.55 : 1.0;
      waterOffset.set(0, -timeSec * 0.24 * scrollMul);
      waterMat.diffuseMapOffset = waterOffset;
      waterMat.update();

      wfOffset.set(0, -timeSec * 1.45 * scrollMul);
      waterfallMat.diffuseMapOffset = wfOffset;
      waterfallMat.update();

      const tx = clampTile(playerX);
      const tz = clampTile(playerZ);
      if (tx !== currentTileX || tz !== currentTileZ) {
        currentTileX = tx;
        currentTileZ = tz;
        terrain.updateStreamingCenter(playerX, playerZ);
        populateNearbyProps(tx, tz);
      }

      // Waterfall mist + river rock foam sprays (throttled in Low water mode)
      if (particles) {
        mistTimer += dt;
        const interval = lowWaterMode ? 0.32 : 0.1;
        if (mistTimer >= interval) {
          mistTimer = 0;
          const wfDist = Math.hypot(playerX - WATERFALL_POS.x, playerZ - WATERFALL_POS.z);
          if (wfDist < 190) {
            particles.emitSplash(
              WATERFALL_POS.x + (Math.random() - 0.5) * 14,
              WATERFALL_POS.poolY + 0.6,
              WATERFALL_POS.z + (Math.random() - 0.5) * 14,
              (Math.random() - 0.5) * 2.4,
              3.1 + Math.random() * 2.6,
              (Math.random() - 0.5) * 2.4,
              0.85,
              2.6,
              0.8,
            );
          }
          if (!lowWaterMode && rapidFoamSpots.length > 0) {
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
      }
    },
    getNearestRiverPoint(x: number, z: number, out = riverNearOut): Vec3 {
      const rv = getClosestRiverPoint(x, z);
      out.set(rv.x, rv.surfaceY, rv.z);
      return out;
    },
    destroy() {
      pines.vb.destroy();
      oaks.vb.destroy();
      birches.vb.destroy();
      bushes.vb.destroy();
      grass.vb.destroy();
      reeds.vb.destroy();
      rocks.vb.destroy();
      logs.vb.destroy();
      riverMesh.destroy();
      root.destroy();
    },
  };
}
