import { describe, expect, it } from 'vitest';
import { TerrainField } from '../src/world/terrain';
import { migrateSaveState, type SaveStateV1 } from '../src/storage/saveManager';
import { HAUL_TRUCK_CAPACITY_M3 } from '../src/vehicles/miningHaulTruck';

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

  it('migrates valid save state, upgrades legacy dumpTruck saves to haulTruck, and safely rejects corrupt data', () => {
    const t = new TerrainField({ cellSize: 1.5 });
    const { baseChunks, looseChunks } = t.exportChunks();

    const valid: SaveStateV1 = {
      schemaVersion: 1,
      savedAt: 12345,
      terrain: { cellSize: 1.5, baseChunks, looseChunks },
      activeVehicle: 'excavator',
      vehicles: { excavator: { x: 1, y: 0, z: 2, yaw: 45 } },
      dirtMovedM3: 5.0,
      inventory: {},
      settings: { quality: 'eco', muted: false },
    };

    const migrated = migrateSaveState(valid);
    expect(migrated).not.toBeNull();
    expect(migrated!.activeVehicle).toBe('excavator');
    expect(migrated!.settings.quality).toBe('eco');

    expect(HAUL_TRUCK_CAPACITY_M3).toBe(40);
    const legacyDumpTruckSave = {
      ...valid,
      activeVehicle: 'dumpTruck',
      vehicles: {
        dumpTruck: { x: -6, y: 1.5, z: -14, yaw: 30, extra: { loadM3: 18, parkingBrake: true } },
      },
    };
    const migratedTruck = migrateSaveState(legacyDumpTruckSave);
    expect(migratedTruck).not.toBeNull();
    expect(migratedTruck!.activeVehicle).toBe('haulTruck');
    expect(migratedTruck!.vehicles.haulTruck?.extra?.loadM3).toBe(18);
    expect((migratedTruck!.vehicles as Record<string, unknown>).dumpTruck).toBeUndefined();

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
