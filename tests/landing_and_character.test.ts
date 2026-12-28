import { describe, expect, it } from 'vitest';
import {
  BACKPACK_COLORS,
  BACKPACK_STYLES,
  BOOT_COLORS,
  BOOT_OPTIONS,
  DEFAULT_CHARACTER_APPEARANCE,
  EYE_COLORS,
  FACIAL_HAIR_STYLES,
  GLASSES_STYLES,
  GLOVE_COLORS,
  GLOVE_STYLES,
  HAIR_COLORS,
  HAIR_STYLES,
  HELMET_COLORS,
  HELMET_STYLES,
  OUTFIT_PRESETS,
  PANT_COLORS,
  SHIRT_COLORS,
  SKIN_TONES,
  randomizeCharacterAppearance,
  resolveCharacterColors,
  sanitizeCharacterAppearance,
} from '../src/vehicles/characterAppearance';
import { CURRENT_SCHEMA_VERSION, migrateSaveState } from '../src/storage/saveManager';

describe('Dig & Dump Character Customization & Save Persistence', () => {
  it('provides expanded helmets, outfits, boots, face/skin, gloves, glasses, backpacks & gear', () => {
    expect(HELMET_STYLES.length).toBeGreaterThanOrEqual(16);
    expect(HELMET_COLORS.length).toBeGreaterThanOrEqual(16);
    expect(SHIRT_COLORS.length).toBeGreaterThanOrEqual(16);
    expect(PANT_COLORS.length).toBeGreaterThanOrEqual(16);
    expect(BOOT_COLORS.length).toBeGreaterThanOrEqual(16);
    expect(OUTFIT_PRESETS.length).toBeGreaterThanOrEqual(12);
    expect(BOOT_OPTIONS.length).toBeGreaterThanOrEqual(6);
    expect(SKIN_TONES.length).toBeGreaterThanOrEqual(8);
    expect(HAIR_STYLES.length).toBeGreaterThanOrEqual(6);
    expect(HAIR_COLORS.length).toBeGreaterThanOrEqual(10);
    expect(FACIAL_HAIR_STYLES.length).toBeGreaterThanOrEqual(5);
    expect(EYE_COLORS.length).toBeGreaterThanOrEqual(6);
    expect(GLOVE_STYLES.length).toBeGreaterThanOrEqual(5);
    expect(GLOVE_COLORS.length).toBeGreaterThanOrEqual(8);
    expect(GLASSES_STYLES.length).toBeGreaterThanOrEqual(6);
    expect(BACKPACK_STYLES.length).toBeGreaterThanOrEqual(5);
    expect(BACKPACK_COLORS.length).toBeGreaterThanOrEqual(8);
  });

  it('sanitizes invalid inputs, migrates legacy flags/helmets, and resolves full customization', () => {
    const fallback = sanitizeCharacterAppearance({ helmetStyle: 'invalid', pantColorId: 'nope' });
    expect(fallback).toEqual(DEFAULT_CHARACTER_APPEARANCE);

    const legacy = sanitizeCharacterAppearance({
      helmetStyle: 'bike',
      gloves: true,
      glasses: true,
      backpack: true,
    });
    expect(legacy.helmetStyle).toBe('motocross');
    expect(legacy.gloveStyleId).toBe('leatherWork');
    expect(legacy.glassesStyleId).toBe('darkShades');
    expect(legacy.backpackStyleId).toBe('fieldPack');

    const custom = sanitizeCharacterAppearance({
      helmetStyle: 'forestryMesh',
      helmetColorId: 'safetyYellow',
      outfitId: 'heavyParka',
      shirtColorId: 'crimsonShirt',
      pantColorId: 'khakiTan',
      bootStyleId: 'wellington',
      bootColorId: 'bootRedwood',
      skinToneId: 'caramelBrown',
      hairStyleId: 'texturedCurl',
      hairColorId: 'auburnHair',
      facialHairId: 'fullBeard',
      eyeColorId: 'greenEye',
      gloveStyleId: 'hiVisWinter',
      gloveColorId: 'gloveOrange',
      glassesStyleId: 'dustGoggles',
      backpackStyleId: 'surveyFrame',
      backpackColorId: 'packCobalt',
      toolBelt: true,
      radioClip: true,
      chestLight: true,
      kneePads: true,
    });
    const resolved = resolveCharacterColors(custom);
    expect(resolved.helmetStyle).toBe('forestryMesh');
    expect(resolved.helmetHex).toBe('#F4C430');
    expect(resolved.outfit.id).toBe('heavyParka');
    expect(resolved.outfit.shirtHex).toBe('#D8383F');
    expect(resolved.boot.id).toBe('wellington');
    expect(resolved.boot.upperHex).toBe('#863828');
    expect(resolved.skinHex).toBe('#A66D42');
    expect(resolved.hairStyle).toBe('texturedCurl');
    expect(resolved.hairHex).toBe('#8F3E23');
    expect(resolved.facialHair).toBe('fullBeard');
    expect(resolved.eyeHex).toBe('#2F6E44');
    expect(resolved.gloveStyle).toBe('hiVisWinter');
    expect(resolved.gloveHex).toBe('#E87424');
    expect(resolved.glassesStyle).toBe('dustGoggles');
    expect(resolved.backpackStyle).toBe('surveyFrame');
    expect(resolved.backpackHex).toBe('#2A5B9A');
    expect(resolved.toolBelt).toBe(true);
    expect(resolved.radioClip).toBe(true);
    expect(resolved.chestLight).toBe(true);
    expect(resolved.kneePads).toBe(true);
    expect(resolved.gloves).toBe(true);
    expect(resolved.glasses).toBe(true);
    expect(resolved.backpack).toBe(true);

    const rnd = randomizeCharacterAppearance();
    expect(HELMET_STYLES.some((h) => h.id === rnd.helmetStyle)).toBe(true);
    expect(OUTFIT_PRESETS.some((o) => o.id === rnd.outfitId)).toBe(true);
    expect(SKIN_TONES.some((s) => s.id === rnd.skinToneId)).toBe(true);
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
        skinToneId: 'goldenTan',
        hairStyleId: 'ponytail',
        facialHairId: 'goatee',
        gloveStyleId: 'mechanics',
        glassesStyleId: 'amberTint',
        backpackStyleId: 'toolPack',
        toolBelt: true,
        gloves: true,
        glasses: true,
        backpack: true,
      },
      settings: { quality: 'high', muted: false },
    });

    expect(saved).not.toBeNull();
    expect(saved?.characterAppearance?.helmetStyle).toBe('earmuffs');
    expect(saved?.characterAppearance?.skinToneId).toBe('goldenTan');
    expect(saved?.characterAppearance?.hairStyleId).toBe('ponytail');
    expect(saved?.characterAppearance?.facialHairId).toBe('goatee');
    expect(saved?.characterAppearance?.gloveStyleId).toBe('mechanics');
    expect(saved?.characterAppearance?.glassesStyleId).toBe('amberTint');
    expect(saved?.characterAppearance?.backpackStyleId).toBe('toolPack');
    expect(saved?.characterAppearance?.toolBelt).toBe(true);
  });
});
