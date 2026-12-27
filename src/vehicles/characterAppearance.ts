export type HelmetStyleId = 'hardhat' | 'earmuffs' | 'bike';
export type OutfitId = 'orangeVest' | 'yellowVest' | 'blueOveralls' | 'redShirt' | 'greenRanger';
export type BootStyleId = 'blackWork' | 'tanLogger' | 'brownMud' | 'steelGrey';

export interface CharacterAppearance {
  helmetStyle: HelmetStyleId;
  helmetColorId: string;
  outfitId: OutfitId;
  pantColorId: string;
  bootStyleId: BootStyleId;
}

export interface ColorOption {
  id: string;
  label: string;
  hex: string;
}

export interface HelmetStyleOption {
  id: HelmetStyleId;
  label: string;
}

export interface OutfitOption {
  id: OutfitId;
  label: string;
  shirtHex: string;
  vestHex: string;
  accentHex: string;
  sleevesHex: string;
}

export interface BootOption {
  id: BootStyleId;
  label: string;
  upperHex: string;
  soleHex: string;
  toeHex: string;
}

export const HELMET_STYLES: readonly HelmetStyleOption[] = [
  { id: 'hardhat', label: 'Hard Hat' },
  { id: 'earmuffs', label: 'Ear Muffs' },
  { id: 'bike', label: 'Off-Road Helmet' },
];

export const HELMET_COLORS: readonly ColorOption[] = [
  { id: 'creamWhite', label: 'Cream White', hex: '#F4F1EA' },
  { id: 'safetyYellow', label: 'Safety Yellow', hex: '#F4C430' },
  { id: 'rescueOrange', label: 'Hi-Vis Orange', hex: '#FF8C25' },
  { id: 'excavatorTeal', label: 'Teal Crew', hex: '#19C8C8' },
  { id: 'crimsonRed', label: 'Crimson', hex: '#E8323C' },
  { id: 'forestOlive', label: 'Forest Olive', hex: '#4F773D' },
  { id: 'slateDark', label: 'Slate Charcoal', hex: '#3B4248' },
];

export const OUTFIT_PRESETS: readonly OutfitOption[] = [
  {
    id: 'orangeVest',
    label: 'Orange Safety Vest',
    shirtHex: '#19C8C8',
    vestHex: '#FF8C25',
    accentHex: '#F4F1EA',
    sleevesHex: '#19C8C8',
  },
  {
    id: 'yellowVest',
    label: 'Lime Vest Crew',
    shirtHex: '#374046',
    vestHex: '#C8E636',
    accentHex: '#F4C430',
    sleevesHex: '#374046',
  },
  {
    id: 'blueOveralls',
    label: 'Denim Overalls',
    shirtHex: '#C98F56',
    vestHex: '#2B5B84',
    accentHex: '#E0AE42',
    sleevesHex: '#C98F56',
  },
  {
    id: 'redShirt',
    label: 'Red Work Shirt',
    shirtHex: '#D8383F',
    vestHex: '#332C28',
    accentHex: '#C2C8CE',
    sleevesHex: '#D8383F',
  },
  {
    id: 'greenRanger',
    label: 'Forest Ranger',
    shirtHex: '#3D7A41',
    vestHex: '#8E6D43',
    accentHex: '#D6B97A',
    sleevesHex: '#3D7A41',
  },
];

export const PANT_COLORS: readonly ColorOption[] = [
  { id: 'workNavy', label: 'Work Navy', hex: '#2C4257' },
  { id: 'khakiTan', label: 'Khaki Tan', hex: '#9E8156' },
  { id: 'charcoal', label: 'Charcoal', hex: '#33363A' },
  { id: 'forestCargo', label: 'Forest Cargo', hex: '#3E5739' },
  { id: 'saddleBrown', label: 'Saddle Brown', hex: '#6B472E' },
];

export const BOOT_OPTIONS: readonly BootOption[] = [
  { id: 'blackWork', label: 'Black Work', upperHex: '#242426', soleHex: '#141416', toeHex: '#2C2E33' },
  { id: 'tanLogger', label: 'Tan Logger', upperHex: '#B66F36', soleHex: '#2E1E14', toeHex: '#C47D44' },
  { id: 'brownMud', label: 'Mud Trail', upperHex: '#5D3C24', soleHex: '#261B12', toeHex: '#4A311E' },
  { id: 'steelGrey', label: 'Steel-Toe', upperHex: '#4B525A', soleHex: '#1E2126', toeHex: '#9BA4AE' },
];

export const DEFAULT_CHARACTER_APPEARANCE: CharacterAppearance = {
  helmetStyle: 'hardhat',
  helmetColorId: 'creamWhite',
  outfitId: 'orangeVest',
  pantColorId: 'workNavy',
  bootStyleId: 'blackWork',
};

const CHARACTER_STORAGE_KEY = 'dig-dump-character-v1';

export function sanitizeCharacterAppearance(raw: unknown): CharacterAppearance {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const helmetStyle: HelmetStyleId = HELMET_STYLES.some((s) => s.id === r.helmetStyle)
    ? (r.helmetStyle as HelmetStyleId)
    : DEFAULT_CHARACTER_APPEARANCE.helmetStyle;
  const helmetColorId = HELMET_COLORS.some((c) => c.id === r.helmetColorId)
    ? (r.helmetColorId as string)
    : DEFAULT_CHARACTER_APPEARANCE.helmetColorId;
  const outfitId: OutfitId = OUTFIT_PRESETS.some((o) => o.id === r.outfitId)
    ? (r.outfitId as OutfitId)
    : DEFAULT_CHARACTER_APPEARANCE.outfitId;
  const pantColorId = PANT_COLORS.some((p) => p.id === r.pantColorId)
    ? (r.pantColorId as string)
    : DEFAULT_CHARACTER_APPEARANCE.pantColorId;
  const bootStyleId: BootStyleId = BOOT_OPTIONS.some((b) => b.id === r.bootStyleId)
    ? (r.bootStyleId as BootStyleId)
    : DEFAULT_CHARACTER_APPEARANCE.bootStyleId;
  return { helmetStyle, helmetColorId, outfitId, pantColorId, bootStyleId };
}

export function resolveCharacterColors(app: CharacterAppearance): {
  helmetStyle: HelmetStyleId;
  helmetHex: string;
  outfit: OutfitOption;
  pantHex: string;
  boot: BootOption;
} {
  const s = sanitizeCharacterAppearance(app);
  const helmetHex =
    HELMET_COLORS.find((c) => c.id === s.helmetColorId)?.hex ?? HELMET_COLORS[0].hex;
  const outfit =
    OUTFIT_PRESETS.find((o) => o.id === s.outfitId) ?? OUTFIT_PRESETS[0];
  const pantHex =
    PANT_COLORS.find((p) => p.id === s.pantColorId)?.hex ?? PANT_COLORS[0].hex;
  const boot =
    BOOT_OPTIONS.find((b) => b.id === s.bootStyleId) ?? BOOT_OPTIONS[0];
  return { helmetStyle: s.helmetStyle, helmetHex, outfit, pantHex, boot };
}

export function randomizeCharacterAppearance(): CharacterAppearance {
  const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)];
  return {
    helmetStyle: pick(HELMET_STYLES).id,
    helmetColorId: pick(HELMET_COLORS).id,
    outfitId: pick(OUTFIT_PRESETS).id,
    pantColorId: pick(PANT_COLORS).id,
    bootStyleId: pick(BOOT_OPTIONS).id,
  };
}

export function loadStoredCharacterAppearance(): CharacterAppearance {
  try {
    const raw = window.localStorage.getItem(CHARACTER_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CHARACTER_APPEARANCE };
    return sanitizeCharacterAppearance(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_CHARACTER_APPEARANCE };
  }
}

export function saveStoredCharacterAppearance(app: CharacterAppearance): void {
  try {
    window.localStorage.setItem(CHARACTER_STORAGE_KEY, JSON.stringify(sanitizeCharacterAppearance(app)));
  } catch {
    // Ignore storage quota / private mode failures
  }
}
