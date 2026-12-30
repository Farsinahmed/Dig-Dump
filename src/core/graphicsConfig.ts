export type QualityPreset = 'low' | 'medium' | 'high';
export type LegacyQualityPreset = QualityPreset | 'eco';

export interface GraphicsProfile {
  readonly preset: QualityPreset;
  readonly label: string;
  /** Cap for window.devicePixelRatio to prevent fill-rate collapse on Retina / 3x phones. */
  readonly maxPixelRatio: number;
  readonly farClip: number;
  readonly castShadows: boolean;
  /** Directional sun shadow distance in meters (0 when shadows disabled). */
  readonly shadowDistance: number;
  readonly shadowResolution: number;
  readonly shadowSoftPcf5: boolean;
  readonly terrainDirtyMeshesPerFrame: number;
  readonly textureAtlasSize: number;
  readonly textureEnvSize: number;
  readonly textureCompactSize: number;
  readonly textureAnisotropy: number;
  readonly textureTrilinear: boolean;
  /** Near full-detail fractal 3D tree radius (0 skips full 3D trees and goes straight to mid/billboard). */
  readonly treeNearRadius: number;
  /** Mid-LOD tree radius; beyond this trees render as billboard cross-cards. */
  readonly treeMidRadius: number;
  /** Distance beyond which rocks swap from high-detail fractured meshes to low-LOD meshes. */
  readonly rockLowLodDistance: number;
  readonly propCutoffRadius: number;
  readonly grassCutoffRadius: number;
  readonly treesPerChunk: number;
  readonly vegPerChunk: number;
  readonly maxBushIdx: number;
  readonly rocksPerChunk: number;
  readonly logsPerChunk: number;
  readonly maxParticleScale: number;
}

export const GRAPHICS_PRESETS: Record<QualityPreset, GraphicsProfile> = {
  low: {
    preset: 'low',
    label: 'Low',
    maxPixelRatio: 1.0,
    farClip: 220,
    castShadows: false,
    shadowDistance: 0,
    shadowResolution: 512,
    shadowSoftPcf5: false,
    terrainDirtyMeshesPerFrame: 1,
    textureAtlasSize: 256,
    textureEnvSize: 128,
    textureCompactSize: 64,
    textureAnisotropy: 1,
    textureTrilinear: false,
    treeNearRadius: 0,
    treeMidRadius: 52,
    rockLowLodDistance: 0,
    propCutoffRadius: 120,
    grassCutoffRadius: 48,
    treesPerChunk: 3,
    vegPerChunk: 4,
    maxBushIdx: 2,
    rocksPerChunk: 2,
    logsPerChunk: 1,
    maxParticleScale: 0.4,
  },
  medium: {
    preset: 'medium',
    label: 'Medium',
    maxPixelRatio: 1.25,
    farClip: 340,
    castShadows: true,
    shadowDistance: 36,
    shadowResolution: 1024,
    shadowSoftPcf5: false,
    terrainDirtyMeshesPerFrame: 2,
    textureAtlasSize: 512,
    textureEnvSize: 256,
    textureCompactSize: 128,
    textureAnisotropy: 2,
    textureTrilinear: true,
    treeNearRadius: 26,
    treeMidRadius: 84,
    rockLowLodDistance: 48,
    propCutoffRadius: 155,
    grassCutoffRadius: 76,
    treesPerChunk: 5,
    vegPerChunk: 7,
    maxBushIdx: 4,
    rocksPerChunk: 3,
    logsPerChunk: 2,
    maxParticleScale: 0.72,
  },
  high: {
    preset: 'high',
    label: 'High',
    maxPixelRatio: 1.5,
    farClip: 480,
    castShadows: true,
    shadowDistance: 52,
    shadowResolution: 1536,
    shadowSoftPcf5: false,
    terrainDirtyMeshesPerFrame: 3,
    textureAtlasSize: 1024,
    textureEnvSize: 512,
    textureCompactSize: 256,
    textureAnisotropy: 4,
    textureTrilinear: true,
    treeNearRadius: 42,
    treeMidRadius: 112,
    rockLowLodDistance: 82,
    propCutoffRadius: 185,
    grassCutoffRadius: 102,
    treesPerChunk: 8,
    vegPerChunk: 12,
    maxBushIdx: 6,
    rocksPerChunk: 4,
    logsPerChunk: 2,
    maxParticleScale: 1.0,
  },
};

export function normalizeQualityPreset(raw: unknown): QualityPreset {
  if (raw === 'low' || raw === 'eco') return 'low';
  if (raw === 'medium') return 'medium';
  return 'high';
}

export function getGraphicsProfile(preset: LegacyQualityPreset): GraphicsProfile {
  return GRAPHICS_PRESETS[normalizeQualityPreset(preset)];
}

export function computeCappedPixelRatio(preset: LegacyQualityPreset, windowDpr: number): number {
  const safeDpr = Number.isFinite(windowDpr) && windowDpr > 0 ? windowDpr : 1;
  return Math.min(safeDpr, getGraphicsProfile(preset).maxPixelRatio);
}
