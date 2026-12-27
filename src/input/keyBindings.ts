export type KeyActionId =
  | 'moveForward'
  | 'moveBack'
  | 'moveLeft'
  | 'moveRight'
  | 'sprint'
  | 'enterExit'
  | 'jump'
  | 'brake'
  | 'lights'
  | 'horn'
  | 'map'
  | 'photo'
  | 'camReset'
  | 'resetVehicle';

export type KeyBindingsMap = Record<KeyActionId, string>;

export interface KeyActionMeta {
  id: KeyActionId;
  label: string;
  defaultCode: string;
}

export const KEY_ACTION_LIST: readonly KeyActionMeta[] = [
  { id: 'moveForward', label: 'Move Forward', defaultCode: 'KeyW' },
  { id: 'moveBack', label: 'Move Backward', defaultCode: 'KeyS' },
  { id: 'moveLeft', label: 'Move Left / Steer Left', defaultCode: 'KeyA' },
  { id: 'moveRight', label: 'Move Right / Steer Right', defaultCode: 'KeyD' },
  { id: 'sprint', label: 'Sprint / Run', defaultCode: 'ShiftLeft' },
  { id: 'enterExit', label: 'Enter / Exit Vehicle', defaultCode: 'KeyF' },
  { id: 'jump', label: 'Jump / Hop', defaultCode: 'Space' },
  { id: 'brake', label: 'Parking Brake', defaultCode: 'KeyB' },
  { id: 'lights', label: 'Cycle Headlights', defaultCode: 'KeyL' },
  { id: 'horn', label: 'Haul Truck Horn', defaultCode: 'KeyH' },
  { id: 'map', label: 'World Map', defaultCode: 'KeyX' },
  { id: 'photo', label: 'Photo Mode', defaultCode: 'KeyP' },
  { id: 'camReset', label: 'Camera Reset Behind', defaultCode: 'KeyC' },
  { id: 'resetVehicle', label: 'Reset Vehicle', defaultCode: 'KeyR' },
] as const;

export function createDefaultKeyBindings(): KeyBindingsMap {
  return {
    moveForward: 'KeyW',
    moveBack: 'KeyS',
    moveLeft: 'KeyA',
    moveRight: 'KeyD',
    sprint: 'ShiftLeft',
    enterExit: 'KeyF',
    jump: 'Space',
    brake: 'KeyB',
    lights: 'KeyL',
    horn: 'KeyH',
    map: 'KeyX',
    photo: 'KeyP',
    camReset: 'KeyC',
    resetVehicle: 'KeyR',
  };
}

export function formatKeyCode(code: string): string {
  if (code.startsWith('Key') && code.length === 4) return code.slice(3);
  if (code.startsWith('Digit') && code.length === 6) return code.slice(5);
  if (code === 'Space') return 'Space';
  if (code === 'ShiftLeft' || code === 'ShiftRight') return 'Shift';
  if (code === 'ControlLeft' || code === 'ControlRight') return 'Ctrl';
  if (code === 'AltLeft' || code === 'AltRight') return 'Alt';
  if (code === 'ArrowUp') return '↑';
  if (code === 'ArrowDown') return '↓';
  if (code === 'ArrowLeft') return '←';
  if (code === 'ArrowRight') return '→';
  if (code === 'PageUp') return 'PgUp';
  if (code === 'PageDown') return 'PgDn';
  return code;
}

export function findKeyConflict(
  bindings: KeyBindingsMap,
  targetAction: KeyActionId,
  newCode: string,
): KeyActionMeta | null {
  for (const meta of KEY_ACTION_LIST) {
    if (meta.id !== targetAction && bindings[meta.id] === newCode) {
      return meta;
    }
  }
  return null;
}

export interface RebindResult {
  bindings: KeyBindingsMap;
  conflictWarning: string | null;
}

/**
 * Assigns `newCode` to `targetAction`. If `newCode` was already assigned to another action,
 * swaps with `targetAction`'s previous key so no action becomes unbound, and returns a
 * clear user-facing conflict warning naming the conflicting action.
 */
export function applyKeyRebind(
  current: KeyBindingsMap,
  targetAction: KeyActionId,
  newCode: string,
): RebindResult {
  const next: KeyBindingsMap = { ...current };
  const conflict = findKeyConflict(current, targetAction, newCode);
  const oldCode = current[targetAction];
  next[targetAction] = newCode;
  if (conflict) {
    next[conflict.id] = oldCode;
    return {
      bindings: next,
      conflictWarning: `Conflict: ${formatKeyCode(newCode)} was bound to "${conflict.label}" — swapped to ${formatKeyCode(oldCode)}.`,
    };
  }
  return { bindings: next, conflictWarning: null };
}

export function sanitizeKeyBindings(raw: unknown): KeyBindingsMap {
  const defaults = createDefaultKeyBindings();
  if (!raw || typeof raw !== 'object') return defaults;
  const obj = raw as Record<string, unknown>;
  for (const meta of KEY_ACTION_LIST) {
    const val = obj[meta.id];
    if (typeof val === 'string' && val.length > 0 && val.length <= 24) {
      defaults[meta.id] = val;
    }
  }
  return defaults;
}

/** Formats concise movement cluster label (e.g. "WASD" when default, or "I/K/J/L" when rebound). */
export function formatMovementCluster(b: KeyBindingsMap): string {
  const f = formatKeyCode(b.moveForward);
  const l = formatKeyCode(b.moveLeft);
  const d = formatKeyCode(b.moveBack);
  const r = formatKeyCode(b.moveRight);
  if (f === 'W' && l === 'A' && d === 'S' && r === 'D') return 'WASD';
  return `${f}/${l}/${d}/${r}`;
}

/** Rewrites default hint tokens (`WASD`, `Space`, `F`, `R`, `B`, `L`, `H`, `C`, `X`, `P`) in a single pass. */
export function applyBindingsToHint(hint: string, b: KeyBindingsMap): string {
  const moveLabel = formatMovementCluster(b);
  const replacements: Record<string, string> = {
    'WASD/Arrows': `${moveLabel}/Arrows`,
    WASD: moveLabel,
    Shift: formatKeyCode(b.sprint),
    Space: formatKeyCode(b.jump),
    B: formatKeyCode(b.brake),
    L: formatKeyCode(b.lights),
    H: formatKeyCode(b.horn),
    F: formatKeyCode(b.enterExit),
    R: formatKeyCode(b.resetVehicle),
    C: formatKeyCode(b.camReset),
    X: formatKeyCode(b.map),
    P: formatKeyCode(b.photo),
  };
  return hint.replace(
    /\b(WASD\/Arrows|WASD|Shift|Space|B|L|H|F|R|C|X|P)\b/g,
    (tok) => replacements[tok] ?? tok,
  );
}
