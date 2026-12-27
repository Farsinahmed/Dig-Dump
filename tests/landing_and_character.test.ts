import { describe, expect, it } from 'vitest';
import {
  BOOT_OPTIONS,
  DEFAULT_CHARACTER_APPEARANCE,
  HELMET_COLORS,
  HELMET_STYLES,
  OUTFIT_PRESETS,
  PANT_COLORS,
  randomizeCharacterAppearance,
  resolveCharacterColors,
  sanitizeCharacterAppearance,
} from '../src/vehicles/characterAppearance';
import { CURRENT_SCHEMA_VERSION, migrateSaveState } from '../src/storage/saveManager';

describe('Dig & Dump Character Customization & Save Persistence', () => {
  it('provides at least 6 helmet colors, 3 helmet styles, 5 outfits, 5 pants, and 4 boots', () => {
    expect(HELMET_COLORS.length).toBeGreaterThanOrEqual(6);
    expect(HELMET_STYLES.length).toBeGreaterThanOrEqual(3);
    expect(OUTFIT_PRESETS.length).toBeGreaterThanOrEqual(5);
    expect(PANT_COLORS.length).toBeGreaterThanOrEqual(5);
    expect(BOOT_OPTIONS.length).toBeGreaterThanOrEqual(4);
  });

  it('sanitizes invalid inputs and resolves valid outfit palettes & randomizations', () => {
    const fallback = sanitizeCharacterAppearance({ helmetStyle: 'invalid', pantColorId: 'nope' });
    expect(fallback).toEqual(DEFAULT_CHARACTER_APPEARANCE);

    const custom = sanitizeCharacterAppearance({
      helmetStyle: 'bike',
      helmetColorId: 'safetyYellow',
      outfitId: 'greenRanger',
      pantColorId: 'khakiTan',
      bootStyleId: 'steelGrey',
    });
    const resolved = resolveCharacterColors(custom);
    expect(resolved.helmetStyle).toBe('bike');
    expect(resolved.helmetHex).toBe('#F4C430');
    expect(resolved.outfit.id).toBe('greenRanger');
    expect(resolved.boot.id).toBe('steelGrey');

    const rnd = randomizeCharacterAppearance();
    expect(HELMET_STYLES.some((h) => h.id === rnd.helmetStyle)).toBe(true);
    expect(OUTFIT_PRESETS.some((o) => o.id === rnd.outfitId)).toBe(true);
  });

  it('preserves characterAppearance cleanly through IndexedDB save migration', () => {
    const saved = migrateSaveState({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      savedAt: Date.now(),
      terrain: { cellSize: 2.0, modifiedChunks: [] },
      activeVehicle: 'jeep',
      vehicles: {},
      dirtMovedM3: 12.5,
      inventory: {},
      characterAppearance: {
        helmetStyle: 'earmuffs',
        helmetColorId: 'crimsonRed',
        outfitId: 'blueOveralls',
        pantColorId: 'charcoal',
        bootStyleId: 'tanLogger',
      },
      settings: { quality: 'high', muted: false },
    });

    expect(saved).not.toBeNull();
    expect(saved?.characterAppearance).toEqual({
      helmetStyle: 'earmuffs',
      helmetColorId: 'crimsonRed',
      outfitId: 'blueOveralls',
      pantColorId: 'charcoal',
      bootStyleId: 'tanLogger',
    });
  });
});
