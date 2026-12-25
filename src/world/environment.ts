import {
  BUFFER_DYNAMIC,
  BUFFER_STATIC,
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
  Quat,
  RoundedBoxGeometry,
  SHADOW_PCF3_32F,
  SphereGeometry,
  TorusGeometry,
  Vec3,
  VertexBuffer,
  VertexFormat,
} from 'playcanvas';
import { PALETTE, hexColor } from '../core/palette';
import { ToonMaterialFactory } from '../core/toonMaterial';
import { mergeGeometries, trsMatrix, type GeometryPart } from '../core/geometryBuilder';
import type { TerrainField } from './terrain';
import type { CollisionWorld } from './collisionWorld';

export interface ZoneMarkers {
  dropOffCenter: Vec3;
  dropOffHalfSize: number;
  bikeStandPos: Vec3;
  digPitCenter: Vec3;
  trialCheckpoints: Vec3[];
}

export interface EnvironmentBuildResult {
  root: Entity;
  sunLightEntity: Entity;
  zones: ZoneMarkers;
  updateFlags: (timeSec: number) => void;
  setActiveCheckpoint: (index: number | null) => void;
  repositionProps: (terrain: TerrainField) => void;
}

interface PlacedProp {
  x: number;
  z: number;
  rotY: number;
  scale: number;
  yOffset: number;
}

interface FlagInstanceInfo {
  x: number;
  y: number;
  z: number;
  poleH: number;
  scale: number;
}

/**
 * Builds the desert canyon world: sky dome, single shadow-casting sun, warm horizon fog,
 * merged canyon mesa perimeter, staging/drop-off landmarks, bike stand, time-trial flag
 * checkpoints, hardware-instanced waving red flags, and instanced shrubs & rocks.
 */
export function buildDesertEnvironment(
  device: GraphicsDevice,
  scene: {
    ambientLight: Color;
    exposure: number;
    fog: { type: string; color: Color; start: number; end: number };
  },
  materials: ToonMaterialFactory,
  terrain: TerrainField,
  collision: CollisionWorld,
): EnvironmentBuildResult {
  const root = new Entity('EnvironmentRoot');

  // 1. Warm atmosphere & linear distance haze
  scene.ambientLight = new Color(0.56, 0.39, 0.28);
  scene.exposure = 1.0;
  scene.fog.type = FOG_LINEAR;
  scene.fog.color = hexColor(PALETTE.fogWarm);
  scene.fog.start = 52;
  scene.fog.end = 158;

  // 2. Single shadow-casting directional sun
  const sunLightEntity = new Entity('DirectionalSun');
  sunLightEntity.addComponent('light', {
    type: 'directional',
    color: hexColor(PALETTE.sunLight),
    intensity: 1.55,
    castShadows: true,
    shadowResolution: 2048,
    shadowDistance: 68,
    shadowType: SHADOW_PCF3_32F,
    shadowBias: 0.25,
    normalOffsetBias: 0.05,
  });
  sunLightEntity.setPosition(34, 48, 28);
  sunLightEntity.lookAt(Vec3.ZERO);
  root.addChild(sunLightEntity);

  const sunDir = sunLightEntity.forward.clone().mulScalar(-1).normalize();

  // 3. Sky Dome (#9ED6F7 -> pale horizon)
  const skyEntity = new Entity('SkyDome');
  const skyMesh = Mesh.fromGeometry(
    device,
    new SphereGeometry({ radius: 240, latitudeBands: 16, longitudeBands: 24 }),
  );
  skyEntity.addComponent('render', {
    meshInstances: [new MeshInstance(skyMesh, materials.createSkyDomeMaterial(sunDir))],
    castShadows: false,
    receiveShadows: false,
  });
  root.addChild(skyEntity);

  // 4. Merged Faceted Canyon Mesa Ring (outside +-60 m basin -> 1 main + 1 shadow call)
  const canyonParts: GeometryPart[] = [];
  const wallCount = 24;
  for (let i = 0; i < wallCount; i++) {
    const angle = (i / wallCount) * Math.PI * 2;
    const radius = 66 + ((i % 3) - 1) * 3.5;
    const cx = Math.cos(angle) * radius;
    const cz = Math.sin(angle) * radius;
    const yawDeg = (-angle * 180) / Math.PI + (i % 2 === 0 ? 1 : -1) * 8;
    const height = 10 + (i % 4) * 3.6;
    const width = 18 + (i % 3) * 3;
    const depth = 9 + (i % 2) * 3;

    canyonParts.push({
      geometry: new BoxGeometry({ halfExtents: new Vec3(depth * 0.5, height * 0.5, width * 0.5) }),
      transform: trsMatrix(cx, height * 0.44 - 1.0, cz, 0, yawDeg, 0),
      colorHex: i % 2 === 0 ? PALETTE.canyonMesa : PALETTE.shadedRock,
    });

    if (i % 2 === 0) {
      const capH = 4.2 + (i % 3) * 1.8;
      canyonParts.push({
        geometry: new BoxGeometry({ halfExtents: new Vec3(depth * 0.36, capH * 0.5, width * 0.34) }),
        transform: trsMatrix(cx * 1.04, height * 0.88 + capH * 0.42 - 1.0, cz * 1.04, 0, yawDeg + 12, 0),
        colorHex: PALETTE.canyonMesa,
      });
    }
  }
  const canyonEntity = new Entity('CanyonWalls');
  const canyonMesh = mergeGeometries(device, canyonParts, true);
  const canyonMat = materials.getToonMaterial({
    color: '#FFFFFF',
    flatShading: true,
    vertexColors: true,
  });
  canyonEntity.addComponent('render', {
    meshInstances: [new MeshInstance(canyonMesh, canyonMat)],
    castShadows: true,
    receiveShadows: true,
  });
  root.addChild(canyonEntity);

  // 5. Landmarks, Drop-Off Zone, Bike Stand & Time-Trial Flag Checkpoints
  const trialCheckpoints = [
    new Vec3(-8, 0, -8),   // Gate 0 (Start)
    new Vec3(10, 0, -5),   // Gate 1 (Approach Ramp A)
    new Vec3(10, 0, 8),    // Gate 2 (Landing Ramp A)
    new Vec3(24, 0, 6),    // Gate 3 (Landing Ramp B)
    new Vec3(22, 0, -20),  // Gate 4 (Stepped Terraces top)
    new Vec3(-2, 0, -22),  // Gate 5 (Finish back at Staging)
  ];

  const zones: ZoneMarkers = {
    dropOffCenter: new Vec3(-4, 0, 32),
    dropOffHalfSize: 6.5,
    bikeStandPos: new Vec3(-18, 0, -14),
    digPitCenter: new Vec3(-24, 0, 14),
    trialCheckpoints,
  };

  const landmarkParts: GeometryPart[] = [];
  const flagInfos: FlagInstanceInfo[] = [];

  const landmarkFlagCoords: { x: number; z: number; poleH: number; scale: number }[] = [
    { x: -11, z: -25, poleH: 6.2, scale: 1.0 },   // Staging yard
    { x: -24, z: 26, poleH: 6.4, scale: 1.0 },    // Dig pit rim
    { x: -10.5, z: 38.5, poleH: 7.0, scale: 1.1 }, // Drop-off corner A
    { x: 2.5, z: 38.5, poleH: 7.0, scale: 1.1 },   // Drop-off corner B
    { x: -18, z: -17, poleH: 5.8, scale: 1.0 },   // Bike stand
    { x: 31, z: 20, poleH: 6.8, scale: 1.05 },    // Rocky climb peak
  ];

  // Drop-off zone painted corner curbs
  const dz = zones.dropOffCenter;
  const hs = zones.dropOffHalfSize;
  const curbThick = 0.35;
  const curbH = 0.24;
  const dropY = terrain.sampleHeight(dz.x, dz.z);
  const curbSpecs: [number, number, number, number][] = [
    [dz.x, dz.z - hs, hs * 2, curbThick],
    [dz.x, dz.z + hs, hs * 2, curbThick],
    [dz.x - hs, dz.z, curbThick, hs * 2],
    [dz.x + hs, dz.z, curbThick, hs * 2],
  ];
  for (const [cx, cz, sx, sz] of curbSpecs) {
    landmarkParts.push({
      geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(sx * 0.5, curbH * 0.5, sz * 0.5), radius: 0.06 }),
      transform: trsMatrix(cx, dropY + curbH * 0.5, cz),
      colorHex: PALETTE.truckRed,
    });
  }

  // Bike stand frame at (-18, -14)
  const bs = zones.bikeStandPos;
  const bsY = terrain.sampleHeight(bs.x, bs.z);
  landmarkParts.push(
    {
      geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(3.4, 0.12, 1.3), radius: 0.05 }),
      transform: trsMatrix(bs.x, bsY + 0.1, bs.z),
      colorHex: PALETTE.creamWhite,
    },
    {
      geometry: new CylinderGeometry({ radius: 0.08, height: 1.4, capSegments: 8 }),
      transform: trsMatrix(bs.x - 3.1, bsY + 0.7, bs.z - 1.0),
      colorHex: PALETTE.tyreRubber,
    },
    {
      geometry: new CylinderGeometry({ radius: 0.08, height: 1.4, capSegments: 8 }),
      transform: trsMatrix(bs.x + 3.1, bsY + 0.7, bs.z - 1.0),
      colorHex: PALETTE.tyreRubber,
    },
    {
      geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(3.2, 0.08, 0.08), radius: 0.04 }),
      transform: trsMatrix(bs.x, bsY + 1.35, bs.z - 1.0),
      colorHex: PALETTE.truckRed,
    },
  );
  collision.addStaticObstacle({
    id: 'bike-stand-rail',
    kind: 'obb',
    x: bs.x,
    z: bs.z - 1.0,
    halfWidth: 3.3,
    halfLength: 0.35,
    yawRad: 0,
  });

  // Signposts & construction barriers
  const barrierSpots: [number, number, number][] = [
    [-25, -24, 0],
    [-21, -24, 0],
    [4, -10, 90],
    [-12, 3, 25],
    [5, 22, -20],
  ];
  for (let i = 0; i < barrierSpots.length; i++) {
    const [bx, bz, yawDeg] = barrierSpots[i];
    const by = terrain.sampleHeight(bx, bz);
    landmarkParts.push(
      {
        geometry: new RoundedBoxGeometry({ halfExtents: new Vec3(1.5, 0.38, 0.16), radius: 0.05 }),
        transform: trsMatrix(bx, by + 0.75, bz, 0, yawDeg, 0),
        colorHex: i % 2 === 0 ? PALETTE.truckRed : PALETTE.creamWhite,
      },
      {
        geometry: new CylinderGeometry({ radius: 0.08, height: 1.0, capSegments: 8 }),
        transform: trsMatrix(
          bx - Math.cos((yawDeg * Math.PI) / 180) * 1.1,
          by + 0.5,
          bz + Math.sin((yawDeg * Math.PI) / 180) * 1.1,
        ),
        colorHex: PALETTE.tyreRubber,
      },
      {
        geometry: new CylinderGeometry({ radius: 0.08, height: 1.0, capSegments: 8 }),
        transform: trsMatrix(
          bx + Math.cos((yawDeg * Math.PI) / 180) * 1.1,
          by + 0.5,
          bz - Math.sin((yawDeg * Math.PI) / 180) * 1.1,
        ),
        colorHex: PALETTE.tyreRubber,
      },
    );
    collision.addStaticObstacle({
      id: `barrier-${i}`,
      kind: 'obb',
      x: bx,
      z: bz,
      halfWidth: 1.6,
      halfLength: 0.35,
      yawRad: (yawDeg * Math.PI) / 180,
    });
  }

  // Add landmark flag poles + time-trial checkpoint flag poles into merged landmarks mesh
  for (let i = 0; i < landmarkFlagCoords.length; i++) {
    const f = landmarkFlagCoords[i];
    const fy = terrain.sampleHeight(f.x, f.z);
    landmarkParts.push({
      geometry: new CylinderGeometry({ radius: 0.11, height: f.poleH, capSegments: 8 }),
      transform: trsMatrix(f.x, fy + f.poleH * 0.5, f.z),
      colorHex: PALETTE.creamWhite,
    });
    collision.addStaticObstacle({
      id: `flag-pole-${i}`,
      kind: 'circle',
      x: f.x,
      z: f.z,
      radius: 0.35,
    });
    flagInfos.push({ x: f.x, y: fy, z: f.z, poleH: f.poleH, scale: f.scale });
  }

  for (let i = 0; i < trialCheckpoints.length; i++) {
    const cp = trialCheckpoints[i];
    cp.y = terrain.sampleHeight(cp.x, cp.z);
    const poleH = 4.6;
    landmarkParts.push({
      geometry: new CylinderGeometry({ radius: 0.09, height: poleH, capSegments: 8 }),
      transform: trsMatrix(cp.x + 2.4, cp.y + poleH * 0.5, cp.z),
      colorHex: i === 0 ? PALETTE.excavatorTeal : PALETTE.creamWhite,
    });
    flagInfos.push({ x: cp.x + 2.4, y: cp.y, z: cp.z, poleH, scale: 0.9 });
  }

  const landmarksEntity = new Entity('LandmarksAndPads');
  const landmarksMesh = mergeGeometries(device, landmarkParts, true);
  const landmarksMat = materials.getToonMaterial({ color: '#FFFFFF', vertexColors: true });
  landmarksEntity.addComponent('render', {
    meshInstances: [new MeshInstance(landmarksMesh, landmarksMat)],
    castShadows: true,
    receiveShadows: true,
  });
  root.addChild(landmarksEntity);

  // Hardware-instanced waving red flag leaves (1 draw call for all 12 flags!)
  const flagGeo = new RoundedBoxGeometry({ halfExtents: new Vec3(1.05, 0.48, 0.04), radius: 0.02 });
  // Shift flag origin to pole attachment edge (+X)
  for (let v = 0; v < flagGeo.positions.length; v += 3) {
    flagGeo.positions[v] += 1.05;
  }
  const flagMesh = Mesh.fromGeometry(device, flagGeo);
  const flagMat = materials.getToonMaterial({ color: PALETTE.flagRed });
  const flagMatrices = new Float32Array(flagInfos.length * 16);
  const flagVb = new VertexBuffer(device, VertexFormat.getDefaultInstancingFormat(device), flagInfos.length, {
    data: flagMatrices.buffer as ArrayBuffer,
    usage: BUFFER_DYNAMIC,
  });
  const flagMi = new MeshInstance(flagMesh, flagMat);
  flagMi.setInstancing(flagVb, true);
  flagMi.instancingCount = flagInfos.length;
  const flagsEntity = new Entity('InstancedWavingFlags');
  flagsEntity.addComponent('render', {
    meshInstances: [flagMi],
    castShadows: false,
    receiveShadows: false,
  });
  if (flagsEntity.render) {
    flagsEntity.render.customAabb = new BoundingBox(new Vec3(0, 5, 0), new Vec3(62, 16, 62));
  }
  root.addChild(flagsEntity);

  // Active Time Trial checkpoint ground beacon ring (1 unlit draw call when visible)
  const cpRingEntity = new Entity('CheckpointBeaconRing');
  const cpRingMesh = Mesh.fromGeometry(
    device,
    new TorusGeometry({ tubeRadius: 0.14, ringRadius: 2.8, segments: 24, sides: 8 }),
  );
  const cpRingMat = materials.getToonMaterial({
    color: PALETTE.excavatorTeal,
    emissive: PALETTE.excavatorTeal,
    emissiveIntensity: 0.8,
  });
  cpRingEntity.addComponent('render', {
    meshInstances: [new MeshInstance(cpRingMesh, cpRingMat)],
    castShadows: false,
    receiveShadows: false,
  });
  cpRingEntity.setPosition(trialCheckpoints[0].x, trialCheckpoints[0].y + 0.22, trialCheckpoints[0].z);
  root.addChild(cpRingEntity);

  // 6. Hardware-Instanced Static Rocks (#9E3F18) + Circle Colliders
  const rockPlacements: PlacedProp[] = [
    { x: -38, z: -34, rotY: 20, scale: 1.9, yOffset: 0.6 },
    { x: -42, z: -12, rotY: 70, scale: 1.5, yOffset: 0.5 },
    { x: -40, z: 30, rotY: 140, scale: 2.1, yOffset: 0.7 },
    { x: 12, z: -38, rotY: 35, scale: 1.7, yOffset: 0.55 },
    { x: 40, z: -32, rotY: 110, scale: 2.2, yOffset: 0.75 },
    { x: 42, z: 4, rotY: 190, scale: 1.8, yOffset: 0.6 },
    { x: 20, z: 42, rotY: 240, scale: 2.0, yOffset: 0.65 },
    { x: -24, z: 44, rotY: 300, scale: 1.6, yOffset: 0.55 },
  ];
  for (let i = 0; i < rockPlacements.length; i++) {
    const r = rockPlacements[i];
    collision.addStaticObstacle({
      id: `boulder-${i}`,
      kind: 'circle',
      x: r.x,
      z: r.z,
      radius: 1.35 * r.scale,
    });
  }
  const rockMesh = Mesh.fromGeometry(
    device,
    new ConeGeometry({ baseRadius: 1.4, height: 2.0, capSegments: 6 }),
  );
  const rockMat = materials.getToonMaterial({ color: PALETTE.shadedRock, flatShading: true });
  const rockMatrices = new Float32Array(rockPlacements.length * 16);
  const rockVb = createInstancedBuffer(device, rockPlacements, terrain, rockMatrices);
  const rockMi = new MeshInstance(rockMesh, rockMat);
  rockMi.setInstancing(rockVb, true);
  rockMi.instancingCount = rockPlacements.length;
  const rocksEntity = new Entity('InstancedRocks');
  rocksEntity.addComponent('render', {
    meshInstances: [rockMi],
    castShadows: true,
    receiveShadows: true,
  });
  if (rocksEntity.render) {
    rocksEntity.render.customAabb = new BoundingBox(new Vec3(0, 3, 0), new Vec3(62, 16, 62));
  }
  root.addChild(rocksEntity);

  // 7. Hardware-Instanced Dry Desert Shrubs (#7A8C42, castShadows: false)
  const shrubPlacements: PlacedProp[] = [
    { x: -30, z: -30, rotY: 10, scale: 0.9, yOffset: 0.32 },
    { x: -32, z: -6, rotY: 50, scale: 1.1, yOffset: 0.36 },
    { x: -12, z: -36, rotY: 95, scale: 0.85, yOffset: 0.3 },
    { x: 6, z: -30, rotY: 130, scale: 1.0, yOffset: 0.34 },
    { x: 35, z: -12, rotY: 185, scale: 1.15, yOffset: 0.38 },
    { x: 36, z: 34, rotY: 220, scale: 0.95, yOffset: 0.32 },
    { x: 10, z: 36, rotY: 265, scale: 1.05, yOffset: 0.35 },
    { x: -20, z: 36, rotY: 310, scale: 0.9, yOffset: 0.3 },
    { x: -42, z: 8, rotY: 42, scale: 1.1, yOffset: 0.36 },
    { x: -36, z: 24, rotY: 88, scale: 0.95, yOffset: 0.32 },
  ];
  const shrubMesh = Mesh.fromGeometry(
    device,
    new SphereGeometry({ radius: 0.65, latitudeBands: 6, longitudeBands: 8 }),
  );
  const shrubMat = materials.getToonMaterial({ color: PALETTE.shrubSage, flatShading: true });
  const shrubMatrices = new Float32Array(shrubPlacements.length * 16);
  const shrubVb = createInstancedBuffer(device, shrubPlacements, terrain, shrubMatrices);
  const shrubMi = new MeshInstance(shrubMesh, shrubMat);
  shrubMi.setInstancing(shrubVb, true);
  shrubMi.instancingCount = shrubPlacements.length;
  const shrubsEntity = new Entity('InstancedShrubs');
  shrubsEntity.addComponent('render', {
    meshInstances: [shrubMi],
    castShadows: false,
    receiveShadows: true,
  });
  if (shrubsEntity.render) {
    shrubsEntity.render.customAabb = new BoundingBox(new Vec3(0, 2, 0), new Vec3(62, 12, 62));
  }
  root.addChild(shrubsEntity);

  collision.syncInstanceBuffers(terrain);

  const fMat = new Mat4();
  const fPos = new Vec3();
  const fRot = new Quat();
  const fScale = new Vec3();

  return {
    root,
    sunLightEntity,
    zones,
    updateFlags(timeSec: number) {
      for (let i = 0; i < flagInfos.length; i++) {
        const f = flagInfos[i];
        const phase = timeSec * 4.5 + i * 0.9;
        fPos.set(f.x, f.y + f.poleH - 0.52, f.z);
        fRot.setFromEulerAngles(0, Math.sin(phase) * 16, Math.cos(phase * 0.7) * 5);
        fScale.set(f.scale, f.scale, f.scale);
        fMat.setTRS(fPos, fRot, fScale);
        flagMatrices.set(fMat.data, i * 16);
      }
      const locked = flagVb.lock() as ArrayBuffer;
      new Float32Array(locked).set(flagMatrices);
      flagVb.unlock();
    },
    setActiveCheckpoint(index: number | null) {
      if (index === null || index < 0 || index >= trialCheckpoints.length) {
        cpRingEntity.enabled = false;
        return;
      }
      cpRingEntity.enabled = true;
      const cp = trialCheckpoints[index];
      cpRingEntity.setPosition(cp.x, cp.y + 0.24, cp.z);
    },
    repositionProps(nextTerrain: TerrainField) {
      updateInstancedBuffer(rockVb, rockPlacements, nextTerrain, rockMatrices);
      updateInstancedBuffer(shrubVb, shrubPlacements, nextTerrain, shrubMatrices);
      for (let i = 0; i < landmarkFlagCoords.length; i++) {
        flagInfos[i].y = nextTerrain.sampleHeight(flagInfos[i].x, flagInfos[i].z);
      }
      for (let i = 0; i < trialCheckpoints.length; i++) {
        const cp = trialCheckpoints[i];
        cp.y = nextTerrain.sampleHeight(cp.x, cp.z);
        flagInfos[landmarkFlagCoords.length + i].y = cp.y;
      }
      collision.syncInstanceBuffers(nextTerrain);
    },
  };
}

function createInstancedBuffer(
  device: GraphicsDevice,
  placements: readonly PlacedProp[],
  terrain: TerrainField,
  matrices: Float32Array,
): VertexBuffer {
  fillPlacementMatrices(placements, terrain, matrices);
  const format = VertexFormat.getDefaultInstancingFormat(device);
  return new VertexBuffer(device, format, placements.length, {
    data: matrices.buffer as ArrayBuffer,
    usage: BUFFER_STATIC,
  });
}

function updateInstancedBuffer(
  vb: VertexBuffer,
  placements: readonly PlacedProp[],
  terrain: TerrainField,
  matrices: Float32Array,
): void {
  fillPlacementMatrices(placements, terrain, matrices);
  const locked = vb.lock() as ArrayBuffer;
  new Float32Array(locked).set(matrices);
  vb.unlock();
}

function fillPlacementMatrices(
  placements: readonly PlacedProp[],
  terrain: TerrainField,
  out: Float32Array,
): void {
  const mat = new Mat4();
  const pos = new Vec3();
  const rot = new Quat();
  const scl = new Vec3();
  for (let i = 0; i < placements.length; i++) {
    const p = placements[i];
    const y = terrain.sampleHeight(p.x, p.z) + p.yOffset * p.scale;
    pos.set(p.x, y, p.z);
    rot.setFromEulerAngles(0, p.rotY, 0);
    scl.set(p.scale, p.scale, p.scale);
    mat.setTRS(pos, rot, scl);
    out.set(mat.data, i * 16);
  }
}
