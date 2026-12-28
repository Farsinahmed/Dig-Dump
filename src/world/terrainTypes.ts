import type { Vec3 } from 'playcanvas';

export type CellResolution = 1.5 | 1.0 | 2.0;

export interface CircleFootprint {
  kind: 'circle';
  x: number;
  z: number;
  radius: number;
}

export interface ObbFootprint {
  kind: 'obb';
  x: number;
  z: number;
  halfWidth: number;
  halfLength: number;
  yawRad: number;
}

export type ProtectedFootprint = CircleFootprint | ObbFootprint;

export interface RaycastHit {
  hit: boolean;
  x: number;
  y: number;
  z: number;
  normal: Vec3;
}

export interface TerrainStats {
  cellSize: number;
  cellsPerSide: number;
  totalTriangles: number;
  chunkCount: number;
  lastRebuildMs: number;
  lastDirtyChunks: number;
}

export interface ModifiedTerrainChunkRecord {
  cx: number;
  cz: number;
  base: Float32Array;
  loose: Float32Array;
}

export interface ModifiedMapCell {
  x: number;
  z: number;
  deltaH: number;
  flooded?: boolean;
}

export interface WaterSample {
  depth: number;
  flowX: number;
  flowZ: number;
  flowSpeed: number;
  surfaceY: number;
  distToRiver: number;
  tNorm: number;
}

/**
 * Shared terrain interface implemented by both `TerrainField` and the streamed `ForestTerrain`.
 */
export interface TerrainSurface {
  readonly worldSize: number;
  readonly halfSize: number;
  readonly cellSize: number;
  sampleHeight(worldX: number, worldZ: number): number;
  sampleNormal(worldX: number, worldZ: number, out?: Vec3): Vec3;
  sampleLooseDepth(worldX: number, worldZ: number): number;
  sampleWaterDepth?(worldX: number, worldZ: number): number;
  sampleWaterState?(worldX: number, worldZ: number): WaterSample;
  isDiggableAt?(worldX: number, worldZ: number): boolean;
  getDeformationRevision?(): number;
  isSoilDisturbedAt?(worldX: number, worldZ: number, radius?: number): boolean;
  getModifiedCellsForMap?(): readonly ModifiedMapCell[];
  getWeatherGripFactor?(): number;
  raycast(origin: Vec3, direction: Vec3, maxDist?: number, outHit?: RaycastHit): RaycastHit;
  digBrush(
    worldX: number,
    worldZ: number,
    radius: number,
    maxVolumeM3: number,
    protectedFootprints?: readonly ProtectedFootprint[],
  ): number;
  dumpBrush(
    worldX: number,
    worldZ: number,
    radius: number,
    volumeM3: number,
    protectedFootprints?: readonly ProtectedFootprint[],
  ): number;
  scrapeLooseBrush?(
    worldX: number,
    worldZ: number,
    radius: number,
    maxVolumeM3: number,
    protectedFootprints?: readonly ProtectedFootprint[],
  ): number;
  findNearestDryBank?(worldX: number, worldZ: number, out?: Vec3): Vec3;
  reset(): void;
  getStats(): TerrainStats;
}
