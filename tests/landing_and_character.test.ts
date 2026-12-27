import { describe, expect, it } from 'vitest';
import {
  BOOT_COLORS,
  BOOT_OPTIONS,
  DEFAULT_CHARACTER_APPEARANCE,
  HELMET_COLORS,
  HELMET_STYLES,
  OUTFIT_PRESETS,
  PANT_COLORS,
  SHIRT_COLORS,
  randomizeCharacterAppearance,
  resolveCharacterColors,
  sanitizeCharacterAppearance,
} from '../src/vehicles/characterAppearance';
import { CURRENT_SCHEMA_VERSION, migrateSaveState } from '../src/storage/saveManager';

describe('Dig & Dump Character Customization & Save Persistence', () => {
  it('provides >= 12 helmet styles, >= 16 colors each, 8 outfits, 4 boots, and optional gear', () => {
    expect(HELMET_STYLES.length).toBeGreaterThanOrEqual(12);
    expect(HELMET_COLORS.length).toBeGreaterThanOrEqual(16);
    expect(SHIRT_COLORS.length).toBeGreaterThanOrEqual(16);
    expect(PANT_COLORS.length).toBeGreaterThanOrEqual(16);
    expect(BOOT_COLORS.length).toBeGreaterThanOrEqual(16);
    expect(OUTFIT_PRESETS.length).toBeGreaterThanOrEqual(8);
    expect(BOOT_OPTIONS.length).toBeGreaterThanOrEqual(4);
  });

  it('sanitizes invalid inputs, migrates legacy bike helmet, and resolves outfits & accessories', () => {
    const fallback = sanitizeCharacterAppearance({ helmetStyle: 'invalid', pantColorId: 'nope' });
    expect(fallback).toEqual(DEFAULT_CHARACTER_APPEARANCE);

    const legacy = sanitizeCharacterAppearance({ helmetStyle: 'bike' });
    expect(legacy.helmetStyle).toBe('motocross');

    const custom = sanitizeCharacterAppearance({
      helmetStyle: 'weldingMask',
      helmetColorId: 'safetyYellow',
      outfitId: 'greenRanger',
      shirtColorId: 'crimsonShirt',
      pantColorId: 'khakiTan',
      bootStyleId: 'steelGrey',
      bootColorId: 'bootRedwood',
      gloves: true,
      glasses: true,
      backpack: true,
    });
    const resolved = resolveCharacterColors(custom);
    expect(resolved.helmetStyle).toBe('weldingMask');
    expect(resolved.helmetHex).toBe('#F4C430');
    expect(resolved.outfit.id).toBe('greenRanger');
    expect(resolved.outfit.shirtHex).toBe('#D8383F');
    expect(resolved.boot.id).toBe('steelGrey');
    expect(resolved.boot.upperHex).toBe('#863828');
    expect(resolved.gloves).toBe(true);
    expect(resolved.glasses).toBe(true);
    expect(resolved.backpack).toBe(true);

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
        shirtColorId: 'mustardGold',
        pantColorId: 'charcoal',
        bootStyleId: 'tanLogger',
        bootColorId: 'bootTan',
        gloves: true,
        glasses: false,
        backpack: true,
      },
      settings: { quality: 'high', muted: false },
    });

    expect(saved).not.toBeNull();
    expect(saved?.characterAppearance).toEqual({
      helmetStyle: 'earmuffs',
      helmetColorId: 'crimsonRed',
      outfitId: 'blueOveralls',
      shirtColorId: 'mustardGold',
      pantColorId: 'charcoal',
      bootStyleId: 'tanLogger',
      bootColorId: 'bootTan',
      gloves: true,
      glasses: false,
      backpack: true,
    });
  });
});
