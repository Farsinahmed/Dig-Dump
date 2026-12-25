import { describe, expect, it } from 'vitest';
import { TerrainField } from '../src/world/terrain';
import { migrateSaveState, type SaveStateV1 } from '../src/storage/saveManager';

describe('SaveManager migration and terrain chunk persistence', () => {
  it('round-trips deformed two-layer terrain chunks with exact volume', () => {
    const t1 = new TerrainField({ cellSize: 1.5 });
    const dug = t1.digBrush(-21, 12, 3.0, 2.5);
    t1.dumpBrush(-8, -14, 3.0, dug);
    const expectedVol = t1.getTotalVolumeM3();
    const { baseChunks, looseChunks } = t1.exportChunks();

    expect(baseChunks).toHaveLength(16);
    expect(looseChunks).toHaveLength(16);

    const t2 = new TerrainField({ cellSize: 1.5 });
    const ok = t2.importChunks(baseChunks, looseChunks);
    expect(ok).toBe(true);
    expect(Math.abs(t2.getTotalVolumeM3() - expectedVol)).toBeLessThan(1e-4);
  });

  it('migrates valid save state and safely rejects corrupt or NaN data', () => {
    const t = new TerrainField({ cellSize: 1.5 });
    const { baseChunks, looseChunks } = t.exportChunks();

    const valid: SaveStateV1 = {
      schemaVersion: 1,
      savedAt: 12345,
      terrain: { cellSize: 1.5, baseChunks, looseChunks },
      activeVehicle: 'excavator',
      vehicles: { excavator: { x: 1, y: 0, z: 2, yaw: 45 } },
      missions: { score: 250, mission1Done: true },
      dirtMovedM3: 5.0,
      inventory: {},
      settings: { quality: 'eco', muted: false },
    };

    const migrated = migrateSaveState(valid);
    expect(migrated).not.toBeNull();
    expect(migrated!.activeVehicle).toBe('excavator');
    expect(migrated!.settings.quality).toBe('eco');

    // Corrupt cases must return null instead of throwing
    expect(migrateSaveState(null)).toBeNull();
    expect(migrateSaveState('corrupt')).toBeNull();
    expect(migrateSaveState({ schemaVersion: 99 })).toBeNull();

    const badChunks = [...looseChunks];
    badChunks[0] = new Float32Array(badChunks[0]);
    badChunks[0][0] = Number.NaN;
    expect(
      migrateSaveState({
        ...valid,
        terrain: { cellSize: 1.5, baseChunks, looseChunks: badChunks },
      }),
    ).toBeNull();
  });
});
