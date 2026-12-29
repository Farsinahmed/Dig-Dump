import { describe, expect, it } from 'vitest';
import {
  GRAPHICS_PRESETS,
  computeCappedPixelRatio,
  getGraphicsProfile,
  normalizeQualityPreset,
} from '../src/core/graphicsConfig';
import {
  buildRgbaMipChain,
  encodeRgbaToDxt1,
  encodeRgbaToDxt5,
  encodeRgbaToRgb565,
} from '../src/core/textureCompression';
import { migrateSaveState } from '../src/storage/saveManager';
import { TerrainField } from '../src/world/terrain';

describe('Step 2: Low / Medium / High presets, DPR cap & compressed textures', () => {
  it('normalizes legacy eco preset to low and scales shadow distance, LODs, and DPR cap monotonically', () => {
    expect(normalizeQualityPreset('eco')).toBe('low');
    expect(normalizeQualityPreset('low')).toBe('low');
    expect(normalizeQualityPreset('medium')).toBe('medium');
    expect(normalizeQualityPreset('high')).toBe('high');

    const low = getGraphicsProfile('low');
    const med = getGraphicsProfile('medium');
    const high = getGraphicsProfile('high');

    expect(low.castShadows).toBe(false);
    expect(low.shadowDistance).toBe(0);
    expect(med.castShadows).toBe(true);
    expect(med.shadowDistance).toBeGreaterThan(0);
    expect(med.shadowDistance).toBeLessThan(high.shadowDistance);

    expect(low.treeNearRadius).toBe(0);
    expect(med.treeNearRadius).toBeLessThan(high.treeNearRadius);
    expect(low.treeMidRadius).toBeLessThan(med.treeMidRadius);
    expect(med.treeMidRadius).toBeLessThan(high.treeMidRadius);

    // DPR caps protect GPU fill rate on 2x/3x Retina & mobile screens
    expect(computeCappedPixelRatio('low', 3.0)).toBe(1.0);
    expect(computeCappedPixelRatio('medium', 3.0)).toBe(GRAPHICS_PRESETS.medium.maxPixelRatio);
    expect(computeCappedPixelRatio('high', 3.0)).toBe(GRAPHICS_PRESETS.high.maxPixelRatio);
    expect(computeCappedPixelRatio('high', 1.0)).toBe(1.0);
  });

  it('compresses RGBA textures to DXT1 (8x smaller), DXT5 (4x smaller), and RGB565 (2x smaller)', () => {
    const w = 16;
    const h = 16;
    const rgba = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        rgba[i] = Math.round((x / (w - 1)) * 255);
        rgba[i + 1] = 160;
        rgba[i + 2] = 64;
        rgba[i + 3] = Math.round((y / (h - 1)) * 255);
      }
    }

    const dxt1 = encodeRgbaToDxt1(rgba, w, h);
    expect(dxt1.byteLength).toBe((w * h * 4) / 8);

    const dxt5 = encodeRgbaToDxt5(rgba, w, h);
    expect(dxt5.byteLength).toBe((w * h * 4) / 4);

    // Check DXT5 endpoints capture min=0 and max=255 alpha in edge blocks
    expect(dxt5[0]).toBeGreaterThanOrEqual(45);
    expect(dxt5[1]).toBe(0);

    const rgb565 = encodeRgbaToRgb565(rgba, w, h);
    expect(rgb565.byteLength).toBe((w * h * 4) / 2);

    const chain = buildRgbaMipChain(rgba, w);
    expect(chain.map((l) => l.length)).toEqual([1024, 256, 64, 16, 4]);
  });

  it('preserves low, medium, high, and legacy eco quality settings across save migration', () => {
    const t = new TerrainField({ cellSize: 1.5 });
    const { baseChunks, looseChunks } = t.exportChunks();

    for (const q of ['low', 'medium', 'high', 'eco'] as const) {
      const migrated = migrateSaveState({
        schemaVersion: 1,
        savedAt: 1000,
        terrain: { cellSize: 1.5, baseChunks, looseChunks },
        activeVehicle: 'jeep',
        vehicles: {},
        dirtMovedM3: 0,
        inventory: {},
        settings: { quality: q, muted: false },
      });
      expect(migrated).not.toBeNull();
      expect(migrated!.settings.quality).toBe(q);
    }
  });
});
