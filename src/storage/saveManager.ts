import { openDB, type IDBPDatabase } from 'idb';
import type { AudioVolumeSettings } from '../core/audio';
import type { VehicleId, VehicleSaveData } from '../vehicles/types';
import type { CellResolution, ModifiedTerrainChunkRecord } from '../world/terrainTypes';
import type { BreakableRocksSaveData } from '../world/breakableRocks';
import type { DugWaterSaveData } from '../world/dugWaterFlow';
import type { LegacyQualityPreset } from '../core/graphicsConfig';
import {
  sanitizeCharacterAppearance,
  type CharacterAppearance,
} from '../vehicles/characterAppearance';
import { sanitizeKeyBindings, type KeyBindingsMap } from '../input/keyBindings';

export const SAVE_DB_NAME = 'desert-excavation-sandbox';
export const SAVE_DB_VERSION = 1;
export const SAVE_STORE_NAME = 'saves';
export const SAVE_SLOT_KEY = 'slot-1';
export const CURRENT_SCHEMA_VERSION = 1;

export interface SaveStateV1 {
  schemaVersion: 1;
  savedAt: number;
  terrain: {
    cellSize: CellResolution;
    baseChunks?: Float32Array[];
    looseChunks?: Float32Array[];
    modifiedChunks?: ModifiedTerrainChunkRecord[];
  };
  activeVehicle: VehicleId;
  vehicles: Partial<Record<VehicleId, VehicleSaveData>>;
  dirtMovedM3: number;
  timeOfDay?: number;
  inventory: Record<string, number>;
  breakableRocks?: BreakableRocksSaveData;
  dugWater?: DugWaterSaveData;
  characterAppearance?: CharacterAppearance;
  settings: {
    quality: LegacyQualityPreset;
    muted: boolean;
    volumes?: AudioVolumeSettings;
    bloodEffects?: boolean;
    showStats?: boolean;
    touchEnabled?: boolean;
    keyBindings?: KeyBindingsMap;
  };
}

function toFloat32Array(val: unknown): Float32Array | null {
  if (val instanceof Float32Array) return val;
  if (Array.isArray(val) && val.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    return new Float32Array(val);
  }
  return null;
}

/**
 * Validates and migrates raw IndexedDB save records. Returns `null` if corrupt
 * or incompatible so the game safely falls back to a fresh world.
 */
export function migrateSaveState(raw: unknown): SaveStateV1 | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  const version = typeof obj.schemaVersion === 'number' ? obj.schemaVersion : 0;
  if (version > CURRENT_SCHEMA_VERSION) {
    return null;
  }

  // Validate terrain chunk arrays (supports legacy 120m chunks OR 2.4km sparse modified chunks)
  const terrainRaw = obj.terrain as Record<string, unknown> | undefined;
  if (!terrainRaw || typeof terrainRaw !== 'object') return null;
  const cellSize =
    terrainRaw.cellSize === 1.5 || terrainRaw.cellSize === 1.0 || terrainRaw.cellSize === 2.0
      ? (terrainRaw.cellSize as CellResolution)
      : null;
  if (!cellSize) return null;

  const baseChunks: Float32Array[] = [];
  const looseChunks: Float32Array[] = [];
  const modifiedChunks: ModifiedTerrainChunkRecord[] = [];

  if (Array.isArray(terrainRaw.modifiedChunks)) {
    for (const rawRec of terrainRaw.modifiedChunks) {
      if (!rawRec || typeof rawRec !== 'object') return null;
      const r = rawRec as Record<string, unknown>;
      if (typeof r.cx !== 'number' || typeof r.cz !== 'number') return null;
      const b = toFloat32Array(r.base);
      const l = toFloat32Array(r.loose);
      if (!b || !l || b.length !== l.length) return null;
      for (let j = 0; j < b.length; j++) {
        if (!Number.isFinite(b[j]) || !Number.isFinite(l[j]) || l[j] < 0) return null;
      }
      modifiedChunks.push({ cx: r.cx, cz: r.cz, base: b, loose: l });
    }
  } else {
    const rawBase = terrainRaw.baseChunks;
    const rawLoose = terrainRaw.looseChunks;
    if (!Array.isArray(rawBase) || !Array.isArray(rawLoose) || rawBase.length !== rawLoose.length) {
      return null;
    }

    for (let i = 0; i < rawBase.length; i++) {
      const b = toFloat32Array(rawBase[i]);
      const l = toFloat32Array(rawLoose[i]);
      if (!b || !l || b.length !== l.length) return null;
      for (let j = 0; j < b.length; j++) {
        if (!Number.isFinite(b[j]) || !Number.isFinite(l[j]) || l[j] < 0) {
          return null;
        }
      }
      baseChunks.push(b);
      looseChunks.push(l);
    }
  }

  const validVehIds: VehicleId[] = ['excavator', 'haulTruck', 'wheelLoader', 'jeep', 'dirtBike', 'player'];
  const rawActiveId = obj.activeVehicle === 'dumpTruck' ? 'haulTruck' : obj.activeVehicle;
  const activeVehicle: VehicleId = validVehIds.includes(rawActiveId as VehicleId)
    ? (rawActiveId as VehicleId)
    : 'player';

  const vehiclesRaw =
    obj.vehicles && typeof obj.vehicles === 'object'
      ? { ...(obj.vehicles as Record<string, VehicleSaveData | undefined>) }
      : {};
  if (vehiclesRaw.dumpTruck) {
    if (!vehiclesRaw.haulTruck) {
      vehiclesRaw.haulTruck = vehiclesRaw.dumpTruck;
    }
    delete vehiclesRaw.dumpTruck;
  }

  const dirtMovedM3 =
    typeof obj.dirtMovedM3 === 'number' && Number.isFinite(obj.dirtMovedM3) && obj.dirtMovedM3 >= 0
      ? obj.dirtMovedM3
      : 0;
  const timeOfDay =
    typeof obj.timeOfDay === 'number' && Number.isFinite(obj.timeOfDay)
      ? ((obj.timeOfDay % 1) + 1) % 1
      : undefined;

  const inventory =
    obj.inventory && typeof obj.inventory === 'object'
      ? (obj.inventory as Record<string, number>)
      : {};
  const characterAppearance = obj.characterAppearance
    ? sanitizeCharacterAppearance(obj.characterAppearance)
    : undefined;

  const settingsRaw =
    obj.settings && typeof obj.settings === 'object'
      ? (obj.settings as Record<string, unknown>)
      : {};

  const rawQ = settingsRaw.quality;
  const quality: LegacyQualityPreset =
    rawQ === 'eco' || rawQ === 'low' || rawQ === 'medium' || rawQ === 'high' ? rawQ : 'high';
  const muted = typeof settingsRaw.muted === 'boolean' ? settingsRaw.muted : false;
  const bloodEffects =
    typeof settingsRaw.bloodEffects === 'boolean' ? settingsRaw.bloodEffects : true;
  const showStats =
    typeof settingsRaw.showStats === 'boolean' ? settingsRaw.showStats : false;
  const touchEnabled =
    typeof settingsRaw.touchEnabled === 'boolean' ? settingsRaw.touchEnabled : undefined;
  const keyBindings = sanitizeKeyBindings(settingsRaw.keyBindings);
  const volRaw = settingsRaw.volumes as Record<string, unknown> | undefined;
  const clampVol = (n: unknown, def: number): number =>
    typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : def;
  const volumes: AudioVolumeSettings = {
    master: clampVol(volRaw?.master, 0.78),
    engine: clampVol(volRaw?.engine, 0.72),
    sfx: clampVol(volRaw?.sfx, 0.85),
    ambience: clampVol(volRaw?.ambience, 0.62),
  };

  return {
    schemaVersion: 1,
    savedAt: typeof obj.savedAt === 'number' ? obj.savedAt : Date.now(),
    terrain: {
      cellSize,
      ...(baseChunks.length > 0 ? { baseChunks, looseChunks } : {}),
      ...(Array.isArray(terrainRaw.modifiedChunks) ? { modifiedChunks } : {}),
    },
    activeVehicle,
    vehicles: vehiclesRaw,
    dirtMovedM3,
    ...(timeOfDay !== undefined ? { timeOfDay } : {}),
    inventory,
    ...(obj.breakableRocks && typeof obj.breakableRocks === 'object'
      ? { breakableRocks: obj.breakableRocks as BreakableRocksSaveData }
      : {}),
    ...(obj.dugWater && typeof obj.dugWater === 'object'
      ? { dugWater: obj.dugWater as DugWaterSaveData }
      : {}),
    ...(characterAppearance ? { characterAppearance } : {}),
    settings: {
      quality,
      muted,
      volumes,
      bloodEffects,
      showStats,
      ...(touchEnabled !== undefined ? { touchEnabled } : {}),
      keyBindings,
    },
  };
}

/**
 * IndexedDB persistence manager (`idb`) with dirty-flagged 5s auto-save,
 * `visibilitychange`/`pagehide` flush, and resilient corruption fallback.
 */
export class SaveManager {
  private dbPromise: Promise<IDBPDatabase> | null = null;
  private dirty = false;
  private saving = false;

  private getDb(): Promise<IDBPDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = openDB(SAVE_DB_NAME, SAVE_DB_VERSION, {
        upgrade(db) {
          if (!db.objectStoreNames.contains(SAVE_STORE_NAME)) {
            db.createObjectStore(SAVE_STORE_NAME);
          }
        },
      });
    }
    return this.dbPromise;
  }

  markDirty(): void {
    this.dirty = true;
  }

  isDirty(): boolean {
    return this.dirty;
  }

  async load(): Promise<SaveStateV1 | null> {
    try {
      const db = await this.getDb();
      const raw = await db.get(SAVE_STORE_NAME, SAVE_SLOT_KEY);
      if (!raw) return null;
      const migrated = migrateSaveState(raw);
      if (!migrated) {
        console.warn('Save data invalid or corrupt; starting fresh.');
        return null;
      }
      return migrated;
    } catch (err) {
      console.warn('Failed to read IndexedDB save; starting fresh:', err);
      return null;
    }
  }

  async saveNow(buildSnapshot: () => SaveStateV1): Promise<boolean> {
    if (this.saving) return false;
    this.saving = true;
    try {
      const db = await this.getDb();
      const state = buildSnapshot();
      await db.put(SAVE_STORE_NAME, state, SAVE_SLOT_KEY);
      this.dirty = false;
      return true;
    } catch (err) {
      console.warn('Failed to write IndexedDB save:', err);
      return false;
    } finally {
      this.saving = false;
    }
  }

  async clear(): Promise<void> {
    this.dirty = false;
    try {
      const db = await this.getDb();
      await db.delete(SAVE_STORE_NAME, SAVE_SLOT_KEY);
    } catch (err) {
      console.warn('Failed to clear IndexedDB save:', err);
    }
  }
}
