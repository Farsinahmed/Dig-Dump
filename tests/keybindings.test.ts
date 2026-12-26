import { describe, expect, it } from 'vitest';
import {
  KEY_ACTION_LIST,
  applyBindingsToHint,
  applyKeyRebind,
  createDefaultKeyBindings,
  formatKeyCode,
  sanitizeKeyBindings,
} from '../src/input/keyBindings';
import { migrateSaveState } from '../src/storage/saveManager';

describe('Key bindings & Settings persistence', () => {
  it('defines all required actions with unique default keys', () => {
    const defaults = createDefaultKeyBindings();
    const ids = KEY_ACTION_LIST.map((m) => m.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'moveForward',
        'moveBack',
        'moveLeft',
        'moveRight',
        'enterExit',
        'jump',
        'brake',
        'lights',
        'horn',
        'map',
        'photo',
        'camReset',
        'resetVehicle',
      ]),
    );
    const seen = new Set(Object.values(defaults));
    expect(seen.size).toBe(KEY_ACTION_LIST.length);
  });

  it('detects conflicts, swaps cleanly, and emits a readable warning', () => {
    const base = createDefaultKeyBindings();
    const nonConflict = applyKeyRebind(base, 'horn', 'KeyG');
    expect(nonConflict.conflictWarning).toBeNull();
    expect(nonConflict.bindings.horn).toBe('KeyG');

    // Rebind lights to KeyB which is bound to Parking Brake
    const swapped = applyKeyRebind(nonConflict.bindings, 'lights', 'KeyB');
    expect(swapped.conflictWarning).toContain('Parking Brake');
    expect(swapped.bindings.lights).toBe('KeyB');
    expect(swapped.bindings.brake).toBe('KeyL');
  });

  it('updates on-screen hints dynamically to reflect custom key bindings', () => {
    const custom = createDefaultKeyBindings();
    custom.moveForward = 'KeyI';
    custom.moveLeft = 'KeyJ';
    custom.moveBack = 'KeyK';
    custom.moveRight = 'KeyL';
    custom.enterExit = 'KeyE';
    custom.brake = 'KeyN';
    custom.lights = 'KeyU';
    custom.camReset = 'KeyV';
    custom.resetVehicle = 'KeyT';

    const original =
      'WASD/Arrows drive • F exit • B brake • L lights • R reset • C cam reset • Left/Right drag orbit';
    const updated = applyBindingsToHint(original, custom);
    expect(updated).toContain('I/J/K/L/Arrows drive');
    expect(updated).toContain('E exit');
    expect(updated).toContain('N brake');
    expect(updated).toContain('U lights');
    expect(updated).toContain('T reset');
    expect(updated).toContain('V cam reset');
    expect(formatKeyCode('Space')).toBe('Space');
    expect(formatKeyCode('ArrowUp')).toBe('↑');
  });

  it('sanitizes partial bindings and persists showStats/touchEnabled/keyBindings via migrateSaveState', () => {
    const sanitized = sanitizeKeyBindings({ jump: 'KeyJ', bad: 123 });
    expect(sanitized.jump).toBe('KeyJ');
    expect(sanitized.map).toBe('KeyX');

    const migratedDefault = migrateSaveState({
      schemaVersion: 1,
      terrain: { cellSize: 2.0, modifiedChunks: [] },
      settings: { quality: 'high', muted: false },
    });
    expect(migratedDefault?.settings.showStats).toBe(false);
    expect(migratedDefault?.settings.keyBindings?.lights).toBe('KeyL');

    const migratedCustom = migrateSaveState({
      schemaVersion: 1,
      terrain: { cellSize: 2.0, modifiedChunks: [] },
      settings: {
        quality: 'eco',
        muted: true,
        showStats: true,
        touchEnabled: false,
        keyBindings: { ...createDefaultKeyBindings(), lights: 'KeyK' },
      },
    });
    expect(migratedCustom?.settings.showStats).toBe(true);
    expect(migratedCustom?.settings.touchEnabled).toBe(false);
    expect(migratedCustom?.settings.keyBindings?.lights).toBe('KeyK');
  });
});
