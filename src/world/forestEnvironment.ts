import {
  BUFFER_DYNAMIC,
  BoundingBox,
  BoxGeometry,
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
import type { CollisionWorld, StaticObstacle } from './collisionWorld';
import {
  FOREST_BRIDGE,
  FOREST_CHUNKS_PER_SIDE,
  FOREST_CHUNK_WORLD,
  FOREST_FORD_CENTER,
  FOREST_HALF_SIZE,
  FOREST_STREAM_RADIUS,
  FOREST_WATER_LEVEL,
  ForestTerrain,
  getRiverCenterX,
  sampleProceduralForest,
} from './forestTerrain';

export interface ForestEnvironment {
  root: Entity;
  sunLightEntity: Entity;
  bridgeCenter: Vec3;
  fordCenter: Vec3;
  update: (timeSec: number, playerX: number, playerZ: number) => void;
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
    entity.render.customAabb = new BoundingBox(new Vec3(0, 8, 0), new Vec3(1350, 60, 1350));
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
 * Builds the 2.4 km x 2.4 km open Forest World with streamed varied trees
 * (Pine, Oak, Birch), dense bushes, grass tufts, boulders, fallen logs,
 * winding river with flowing water surface and timber bridge.
 * Contains ZERO desert dunes, ZERO canyon walls, ZERO red flags, and ZERO race tracks.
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

  // 1. Warm sunny sky + lush green-preserving ambient & distance mist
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

  // 3. Sky Dome (#9ED6F7 -> pale blue horizon)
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

  // 4. Timber & Steel River Bridge at (76, 0) + Solid Side Guardrail & Abutment Colliders
  const bridgeParts: GeometryPart[] = [
    // Main deck planks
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
    // Support beams / rails along both sides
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
  // Vertical railing posts + river piers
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

  // Bridge side guardrail OBBs + river pier cylinder colliders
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

  // 5. Flowing River Water Ribbon (streamed vertically along playerZ ± 220m in 1 draw call)
  const RIVER_SEGMENTS = 44;
  const RIVER_HALF_SPAN_Z = 220;
  const riverVertCount = (RIVER_SEGMENTS + 1) * 2;
  const riverPos = new Float32Array(riverVertCount * 3);
  const riverNorm = new Float32Array(riverVertCount * 3);
  const riverUv = new Float32Array(riverVertCount * 2);
  const riverIdx = new Uint16Array(RIVER_SEGMENTS * 6);
  for (let i = 0; i < RIVER_SEGMENTS; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    riverIdx[i * 6] = a;
    riverIdx[i * 6 + 1] = c;
    riverIdx[i * 6 + 2] = b;
    riverIdx[i * 6 + 3] = b;
    riverIdx[i * 6 + 4] = c;
    riverIdx[i * 6 + 5] = d;
  }
  const riverMesh = new Mesh(device);
  const updateRiverMesh = (centerZ: number) => {
    const snappedZ = Math.round(centerZ / 24) * 24;
    const minZ = Math.max(-FOREST_HALF_SIZE, snappedZ - RIVER_HALF_SPAN_Z);
    const maxZ = Math.min(FOREST_HALF_SIZE, snappedZ + RIVER_HALF_SPAN_Z);
    for (let i = 0; i <= RIVER_SEGMENTS; i++) {
      const t = i / RIVER_SEGMENTS;
      const wz = minZ + (maxZ - minZ) * t;
      const rx = getRiverCenterX(wz);
      const halfW = 13.5;

      const vL = i * 2;
      const vR = vL + 1;
      riverPos[vL * 3] = rx - halfW;
      riverPos[vL * 3 + 1] = FOREST_WATER_LEVEL;
      riverPos[vL * 3 + 2] = wz;
      riverPos[vR * 3] = rx + halfW;
      riverPos[vR * 3 + 1] = FOREST_WATER_LEVEL;
      riverPos[vR * 3 + 2] = wz;

      riverNorm[vL * 3 + 1] = 1;
      riverNorm[vR * 3 + 1] = 1;
      riverUv[vL * 2] = 0;
      riverUv[vL * 2 + 1] = wz / 12;
      riverUv[vR * 2] = 2;
      riverUv[vR * 2 + 1] = wz / 12;
    }
    riverMesh.setPositions(riverPos);
    riverMesh.setNormals(riverNorm);
    riverMesh.setUvs(0, riverUv);
    riverMesh.setIndices(riverIdx);
    riverMesh.update(PRIMITIVE_TRIANGLES, false);
    if (riverEntity.render) {
      riverEntity.render.customAabb = new BoundingBox(
        new Vec3(getRiverCenterX(snappedZ), FOREST_WATER_LEVEL, snappedZ),
        new Vec3(220, 8, RIVER_HALF_SPAN_Z + 20),
      );
    }
  };
  const waterMat = materials.getToonMaterial({
    color: '#4DCBE8',
    diffuseMap: textures?.waterTex,
    tiling: [1.5, 2.0],
    gloss: 0.9,
    opacity: 0.8,
    depthWrite: false,
    keyTag: textures ? 'forest-river-tex' : 'forest-river',
  });
  const riverEntity = new Entity('ForestRiverWater');
  riverEntity.addComponent('render', {
    meshInstances: [new MeshInstance(riverMesh, waterMat)],
    castShadows: false,
    receiveShadows: true,
  });
  updateRiverMesh(0);
  root.addChild(riverEntity);

  // 6. Varied Instanced Forest Vegetation, Rocks & Fallen Logs (streamed per 48m chunk)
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

  // Archetype 1: Pine / Spruce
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
  // Archetype 2: Broadleaf Oak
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
  // Archetype 3: Birch (slender bright trunk + golden-green foliage)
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
  // Bushes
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
  // Grass Tuft (crossed bright green blades)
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
  // Rocks / Boulders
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
  // Fallen Logs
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
  const MAX_GRASS = 360;
  const MAX_ROCKS = 110;
  const MAX_LOGS = 80;

  const pines = makeInstancedEntity(device, 'ForestPines', pineMesh, leafTexMat, MAX_PINES, true);
  const oaks = makeInstancedEntity(device, 'ForestOaks', oakMesh, leafTexMat, MAX_OAKS, true);
  const birches = makeInstancedEntity(device, 'ForestBirches', birchMesh, leafTexMat, MAX_BIRCH, true);
  const bushes = makeInstancedEntity(device, 'ForestBushes', bushMesh, leafTexMat, MAX_BUSHES, false);
  const grass = makeInstancedEntity(device, 'ForestGrass', grassMesh, leafTexMat, MAX_GRASS, false);
  const rocks = makeInstancedEntity(device, 'ForestRocks', rockMesh, boulderMat, MAX_ROCKS, true);
  const logs = makeInstancedEntity(device, 'ForestLogs', logMesh, treeTexMat, MAX_LOGS, true);

  root.addChild(pines.entity);
  root.addChild(oaks.entity);
  root.addChild(birches.entity);
  root.addChild(bushes.entity);
  root.addChild(grass.entity);
  root.addChild(rocks.entity);
  root.addChild(logs.entity);

  const tmpMat = new Mat4();
  const tmpPos = new Vec3();
  const tmpRot = new Quat();
  const tmpScl = new Vec3();
  const tmpNorm = new Vec3();
  const waterOffset = new Vec2(0, 0);

  let currentTileX = Number.NaN;
  let currentTileZ = Number.NaN;
  let lastRiverZ = 0;

  const populateNearbyProps = (centerTileX: number, centerTileZ: number) => {
    let nPine = 0;
    let nOak = 0;
    let nBirch = 0;
    let nBush = 0;
    let nGrass = 0;
    let nRock = 0;
    let nLog = 0;
    const streamedObstacles: StaticObstacle[] = [];

    for (let dz = -FOREST_STREAM_RADIUS; dz <= FOREST_STREAM_RADIUS; dz++) {
      for (let dx = -FOREST_STREAM_RADIUS; dx <= FOREST_STREAM_RADIUS; dx++) {
        const cx = centerTileX + dx;
        const cz = centerTileZ + dz;
        if (cx < 0 || cx >= FOREST_CHUNKS_PER_SIDE || cz < 0 || cz >= FOREST_CHUNKS_PER_SIDE) continue;

        const baseWx = -FOREST_HALF_SIZE + cx * FOREST_CHUNK_WORLD;
        const baseWz = -FOREST_HALF_SIZE + cz * FOREST_CHUNK_WORLD;

        // Trees (up to ~7 per chunk)
        for (let i = 0; i < 8; i++) {
          const rx = hash2d(cx, cz, 10 + i * 3);
          const rz = hash2d(cx, cz, 11 + i * 3);
          const wx = baseWx + rx * FOREST_CHUNK_WORLD;
          const wz = baseWz + rz * FOREST_CHUNK_WORLD;
          const proc = sampleProceduralForest(wx, wz);

          // Keep base clearing, river channel, ford, and bridge roadway clear of trees
          if (proc.clearingFactor > 0.25 || proc.riverDist < 15.5) continue;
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

        // Bushes & Grass Tufts
        for (let i = 0; i < 11; i++) {
          const wx = baseWx + hash2d(cx, cz, 200 + i * 2) * FOREST_CHUNK_WORLD;
          const wz = baseWz + hash2d(cx, cz, 201 + i * 2) * FOREST_CHUNK_WORLD;
          const proc = sampleProceduralForest(wx, wz);
          if (proc.clearingFactor > 0.6 || proc.riverDist < 12.2) continue;
          if (Math.abs(wz) < 6 && wx > 35 && wx < 112) continue;

          const wy = terrain.sampleRawGroundHeight(wx, wz);
          const scl = 0.75 + hash2d(cx, cz, 260 + i) * 0.6;
          tmpPos.set(wx, wy - 0.08, wz);
          tmpRot.setFromEulerAngles(0, hash2d(cx, cz, 290 + i) * 360, 0);
          tmpScl.set(scl, scl, scl);
          tmpMat.setTRS(tmpPos, tmpRot, tmpScl);
          if (nGrass < MAX_GRASS) grass.matrices.set(tmpMat.data, nGrass++ * 16);

          if (i < 6 && proc.clearingFactor < 0.3 && nBush < MAX_BUSHES) {
            bushes.matrices.set(tmpMat.data, nBush++ * 16);
          }
        }

        // Forest Boulders
        for (let i = 0; i < 3; i++) {
          if (nRock >= MAX_ROCKS) break;
          const wx = baseWx + hash2d(cx, cz, 340 + i * 2) * FOREST_CHUNK_WORLD;
          const wz = baseWz + hash2d(cx, cz, 341 + i * 2) * FOREST_CHUNK_WORLD;
          const proc = sampleProceduralForest(wx, wz);
          if (proc.clearingFactor > 0.35 || proc.riverDist < 12.0) continue;
          if (Math.abs(wz) < 7 && wx > 30 && wx < 115) continue;

          const wy = terrain.sampleRawGroundHeight(wx, wz);
          const scl = 0.8 + hash2d(cx, cz, 380 + i) * 0.95;
          tmpPos.set(wx, wy - 0.15, wz);
          tmpRot.setFromEulerAngles(0, hash2d(cx, cz, 400 + i) * 360, 0);
          tmpScl.set(scl, scl, scl);
          tmpMat.setTRS(tmpPos, tmpRot, tmpScl);
          rocks.matrices.set(tmpMat.data, nRock++ * 16);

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
          if (proc.clearingFactor > 0.28 || proc.riverDist < 14.5) continue;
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

  // Initial stream population around (0, 0) construction clearing
  const initTx = clampTile(0);
  const initTz = clampTile(0);
  currentTileX = initTx;
  currentTileZ = initTz;
  populateNearbyProps(initTx, initTz);

  const riverNearOut = new Vec3();

  return {
    root,
    sunLightEntity,
    bridgeCenter: new Vec3(FOREST_BRIDGE.x, FOREST_BRIDGE.deckY, FOREST_BRIDGE.z),
    fordCenter: new Vec3(getRiverCenterX(FOREST_FORD_CENTER.z), FOREST_WATER_LEVEL, FOREST_FORD_CENTER.z),
    update(timeSec: number, playerX: number, playerZ: number) {
      waterOffset.set(timeSec * 0.03, timeSec * 0.14);
      waterMat.diffuseMapOffset = waterOffset;
      waterMat.update();

      const tx = clampTile(playerX);
      const tz = clampTile(playerZ);
      if (tx !== currentTileX || tz !== currentTileZ) {
        currentTileX = tx;
        currentTileZ = tz;
        terrain.updateStreamingCenter(playerX, playerZ);
        populateNearbyProps(tx, tz);
      }

      if (Math.abs(playerZ - lastRiverZ) > 32) {
        lastRiverZ = playerZ;
        updateRiverMesh(playerZ);
      }
    },
    getNearestRiverPoint(x: number, z: number, out = riverNearOut): Vec3 {
      const rx = getRiverCenterX(z);
      const clampedX = Math.max(rx - 12, Math.min(rx + 12, x));
      out.set(rx + (clampedX - rx) * 0.25, FOREST_WATER_LEVEL, z);
      return out;
    },
    destroy() {
      pines.vb.destroy();
      oaks.vb.destroy();
      birches.vb.destroy();
      bushes.vb.destroy();
      grass.vb.destroy();
      rocks.vb.destroy();
      logs.vb.destroy();
      riverMesh.destroy();
      root.destroy();
    },
  };
}
