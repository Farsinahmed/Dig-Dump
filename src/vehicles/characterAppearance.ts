export type HelmetStyleId =
  | 'hardhat'
  | 'fullBrim'
  | 'earmuffs'
  | 'visorHelmet'
  | 'headlamp'
  | 'weldingMask'
  | 'motocross'
  | 'fullFace'
  | 'openFace'
  | 'rangerHat'
  | 'cap'
  | 'beanie';

export type OutfitId =
  | 'orangeVest'
  | 'yellowVest'
  | 'blueOveralls'
  | 'redShirt'
  | 'greenRanger'
  | 'bomberJacket'
  | 'mechanicCoveralls'
  | 'sleevelessWork';

export type BootStyleId = 'blackWork' | 'tanLogger' | 'brownMud' | 'steelGrey';

export type CharacterFocusSection = 'full' | 'helmet' | 'shirt' | 'pants' | 'boots';

export interface CharacterAppearance {
  helmetStyle: HelmetStyleId;
  helmetColorId: string;
  outfitId: OutfitId;
  shirtColorId?: string;
  pantColorId: string;
  bootStyleId: BootStyleId;
  bootColorId?: string;
  gloves?: boolean;
  glasses?: boolean;
  backpack?: boolean;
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
  { id: 'fullBrim', label: 'Full-Brim Hat' },
  { id: 'earmuffs', label: 'Hard Hat + Muffs' },
  { id: 'visorHelmet', label: 'Visor Helmet' },
  { id: 'headlamp', label: 'Headlamp Helmet' },
  { id: 'weldingMask', label: 'Welding Mask' },
  { id: 'motocross', label: 'Motocross' },
  { id: 'fullFace', label: 'Full-Face' },
  { id: 'openFace', label: 'Open-Face' },
  { id: 'rangerHat', label: 'Ranger Hat' },
  { id: 'cap', label: 'Work Cap' },
  { id: 'beanie', label: 'Knit Beanie' },
];

export const HELMET_COLORS: readonly ColorOption[] = [
  { id: 'creamWhite', label: 'Cream White', hex: '#F4F1EA' },
  { id: 'safetyYellow', label: 'Safety Yellow', hex: '#F4C430' },
  { id: 'rescueOrange', label: 'Hi-Vis Orange', hex: '#FF8C25' },
  { id: 'excavatorTeal', label: 'Teal Crew', hex: '#19C8C8' },
  { id: 'crimsonRed', label: 'Crimson', hex: '#E8323C' },
  { id: 'forestOlive', label: 'Forest Olive', hex: '#4F773D' },
  { id: 'slateDark', label: 'Slate Charcoal', hex: '#3B4248' },
  { id: 'cobaltBlue', label: 'Cobalt Blue', hex: '#2667C9' },
  { id: 'hiVisLime', label: 'Hi-Vis Lime', hex: '#A4E22E' },
  { id: 'copperRust', label: 'Copper Rust', hex: '#B8542A' },
  { id: 'sandstone', label: 'Sandstone', hex: '#C7AD84' },
  { id: 'navySteel', label: 'Steel Navy', hex: '#23354D' },
  { id: 'pineMoss', label: 'Deep Pine', hex: '#2A4B34' },
  { id: 'ochreGold', label: 'Quarry Gold', hex: '#D69A1F' },
  { id: 'ashGrey', label: 'Ash Grey', hex: '#8A929A' },
  { id: 'jetBlack', label: 'Jet Black', hex: '#1F2327' },
];

export const SHIRT_COLORS: readonly ColorOption[] = [
  { id: 'shirtDefault', label: 'Outfit Default', hex: '#19C8C8' },
  { id: 'hiVisOrange', label: 'Hi-Vis Orange', hex: '#FF8C25' },
  { id: 'safetyLime', label: 'Safety Lime', hex: '#9EE838' },
  { id: 'crimsonShirt', label: 'Crimson Red', hex: '#D8383F' },
  { id: 'cobaltWork', label: 'Cobalt Blue', hex: '#2D68B8' },
  { id: 'forestGreen', label: 'Forest Green', hex: '#3D7A41' },
  { id: 'mustardGold', label: 'Quarry Gold', hex: '#D99E26' },
  { id: 'charcoalShirt', label: 'Charcoal', hex: '#374046' },
  { id: 'creamFlannel', label: 'Cream Canvas', hex: '#E8DFD1' },
  { id: 'rustPlaid', label: 'Rust Brown', hex: '#9E4B2B' },
  { id: 'slateSteel', label: 'Steel Grey', hex: '#636D75' },
  { id: 'skyBlue', label: 'Sky Chambray', hex: '#6CA2C9' },
  { id: 'khakiField', label: 'Field Khaki', hex: '#A88E63' },
  { id: 'oliveDrab', label: 'Olive Drab', hex: '#58683C' },
  { id: 'maroonWork', label: 'Burgundy', hex: '#7A2A34' },
  { id: 'onyxWork', label: 'Jet Black', hex: '#22262B' },
];

export const OUTFIT_PRESETS: readonly OutfitOption[] = [
  {
    id: 'orangeVest',
    label: 'Hi-Vis Vest',
    shirtHex: '#19C8C8',
    vestHex: '#FF8C25',
    accentHex: '#F4F1EA',
    sleevesHex: '#19C8C8',
  },
  {
    id: 'yellowVest',
    label: 'Surveyor Vest',
    shirtHex: '#374046',
    vestHex: '#C8E636',
    accentHex: '#F4C430',
    sleevesHex: '#374046',
  },
  {
    id: 'blueOveralls',
    label: 'Bib Overalls',
    shirtHex: '#C98F56',
    vestHex: '#2B5B84',
    accentHex: '#E0AE42',
    sleevesHex: '#C98F56',
  },
  {
    id: 'redShirt',
    label: 'Utility Shirt',
    shirtHex: '#D8383F',
    vestHex: '#332C28',
    accentHex: '#C2C8CE',
    sleevesHex: '#D8383F',
  },
  {
    id: 'greenRanger',
    label: 'Ranger Jacket',
    shirtHex: '#3D7A41',
    vestHex: '#8E6D43',
    accentHex: '#D6B97A',
    sleevesHex: '#3D7A41',
  },
  {
    id: 'bomberJacket',
    label: 'Quarry Bomber',
    shirtHex: '#2D68B8',
    vestHex: '#253240',
    accentHex: '#F4C430',
    sleevesHex: '#2D68B8',
  },
  {
    id: 'mechanicCoveralls',
    label: 'Coveralls',
    shirtHex: '#48525B',
    vestHex: '#48525B',
    accentHex: '#E8323C',
    sleevesHex: '#48525B',
  },
  {
    id: 'sleevelessWork',
    label: 'Work Tee',
    shirtHex: '#6CA2C9',
    vestHex: '#5C432B',
    accentHex: '#D7B98A',
    sleevesHex: '#F6C9A5',
  },
];

export const PANT_COLORS: readonly ColorOption[] = [
  { id: 'workNavy', label: 'Work Navy', hex: '#2C4257' },
  { id: 'khakiTan', label: 'Khaki Tan', hex: '#9E8156' },
  { id: 'charcoal', label: 'Charcoal', hex: '#33363A' },
  { id: 'forestCargo', label: 'Forest Cargo', hex: '#3E5739' },
  { id: 'saddleBrown', label: 'Saddle Brown', hex: '#6B472E' },
  { id: 'denimWash', label: 'Washed Denim', hex: '#4B6F94' },
  { id: 'indigoRaw', label: 'Raw Indigo', hex: '#1F2F46' },
  { id: 'sandCanvas', label: 'Sand Canvas', hex: '#C2AB84' },
  { id: 'oliveCargo', label: 'Olive Cargo', hex: '#58623B' },
  { id: 'rustCord', label: 'Rust Clay', hex: '#88432B' },
  { id: 'ashWork', label: 'Ash Slate', hex: '#6B727A' },
  { id: 'duckBrown', label: 'Duck Brown', hex: '#8B6239' },
  { id: 'hiVisOrangePant', label: 'Hi-Vis Orange', hex: '#D96B27' },
  { id: 'stoneGrey', label: 'Limestone', hex: '#9B9C96' },
  { id: 'peatDark', label: 'Deep Peat', hex: '#2C2722' },
  { id: 'jetPant', label: 'Jet Black', hex: '#1B1E22' },
];

export const BOOT_OPTIONS: readonly BootOption[] = [
  { id: 'blackWork', label: 'Work Boot', upperHex: '#242426', soleHex: '#141416', toeHex: '#2C2E33' },
  { id: 'tanLogger', label: 'Tall Logger', upperHex: '#B66F36', soleHex: '#2E1E14', toeHex: '#C47D44' },
  { id: 'brownMud', label: 'Mud Trail', upperHex: '#5D3C24', soleHex: '#261B12', toeHex: '#4A311E' },
  { id: 'steelGrey', label: 'Steel-Toe', upperHex: '#4B525A', soleHex: '#1E2126', toeHex: '#9BA4AE' },
];

export const BOOT_COLORS: readonly ColorOption[] = [
  { id: 'bootDefault', label: 'Style Default', hex: '#242426' },
  { id: 'bootBlack', label: 'Oiled Black', hex: '#222428' },
  { id: 'bootTan', label: 'Honey Tan', hex: '#BD773A' },
  { id: 'bootChestnut', label: 'Chestnut', hex: '#6E3B21' },
  { id: 'bootMud', label: 'Dark Mud', hex: '#4B3322' },
  { id: 'bootSand', label: 'Suede Sand', hex: '#B89D74' },
  { id: 'bootSlate', label: 'Slate Steel', hex: '#505860' },
  { id: 'bootOlive', label: 'Ranger Olive', hex: '#4A5B3A' },
  { id: 'bootRedwood', label: 'Redwood', hex: '#863828' },
  { id: 'bootOchre', label: 'Ochre', hex: '#A9782E' },
  { id: 'bootNavy', label: 'Deep Navy', hex: '#26384B' },
  { id: 'bootCharcoal', label: 'Graphite', hex: '#383B40' },
  { id: 'bootMoss', label: 'Swamp Moss', hex: '#3A4A30' },
  { id: 'bootCopper', label: 'Copper Hide', hex: '#9D5631' },
  { id: 'bootAsh', label: 'Stone Grey', hex: '#82868A' },
  { id: 'bootYellow', label: 'Hazard Rubber', hex: '#D6A428' },
];

export const DEFAULT_CHARACTER_APPEARANCE: CharacterAppearance = {
  helmetStyle: 'hardhat',
  helmetColorId: 'creamWhite',
  outfitId: 'orangeVest',
  shirtColorId: 'shirtDefault',
  pantColorId: 'workNavy',
  bootStyleId: 'blackWork',
  bootColorId: 'bootDefault',
  gloves: false,
  glasses: false,
  backpack: false,
};

const CHARACTER_STORAGE_KEY = 'dig-dump-character-v1';

export function sanitizeCharacterAppearance(raw: unknown): CharacterAppearance {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawHelmet = r.helmetStyle === 'bike' ? 'motocross' : r.helmetStyle;
  const helmetStyle: HelmetStyleId = HELMET_STYLES.some((s) => s.id === rawHelmet)
    ? (rawHelmet as HelmetStyleId)
    : DEFAULT_CHARACTER_APPEARANCE.helmetStyle;
  const helmetColorId = HELMET_COLORS.some((c) => c.id === r.helmetColorId)
    ? (r.helmetColorId as string)
    : DEFAULT_CHARACTER_APPEARANCE.helmetColorId;
  const outfitId: OutfitId = OUTFIT_PRESETS.some((o) => o.id === r.outfitId)
    ? (r.outfitId as OutfitId)
    : DEFAULT_CHARACTER_APPEARANCE.outfitId;
  const shirtColorId = SHIRT_COLORS.some((c) => c.id === r.shirtColorId)
    ? (r.shirtColorId as string)
    : DEFAULT_CHARACTER_APPEARANCE.shirtColorId;
  const pantColorId = PANT_COLORS.some((p) => p.id === r.pantColorId)
    ? (r.pantColorId as string)
    : DEFAULT_CHARACTER_APPEARANCE.pantColorId;
  const bootStyleId: BootStyleId = BOOT_OPTIONS.some((b) => b.id === r.bootStyleId)
    ? (r.bootStyleId as BootStyleId)
    : DEFAULT_CHARACTER_APPEARANCE.bootStyleId;
  const bootColorId = BOOT_COLORS.some((c) => c.id === r.bootColorId)
    ? (r.bootColorId as string)
    : DEFAULT_CHARACTER_APPEARANCE.bootColorId;
  return {
    helmetStyle,
    helmetColorId,
    outfitId,
    shirtColorId,
    pantColorId,
    bootStyleId,
    bootColorId,
    gloves: Boolean(r.gloves),
    glasses: Boolean(r.glasses),
    backpack: Boolean(r.backpack),
  };
}

export function resolveCharacterColors(app: CharacterAppearance): {
  helmetStyle: HelmetStyleId;
  helmetHex: string;
  outfit: OutfitOption;
  pantHex: string;
  boot: BootOption;
  gloves: boolean;
  glasses: boolean;
  backpack: boolean;
} {
  const s = sanitizeCharacterAppearance(app);
  const helmetHex =
    HELMET_COLORS.find((c) => c.id === s.helmetColorId)?.hex ?? HELMET_COLORS[0].hex;
  const baseOutfit =
    OUTFIT_PRESETS.find((o) => o.id === s.outfitId) ?? OUTFIT_PRESETS[0];
  const shirtOverride =
    s.shirtColorId && s.shirtColorId !== 'shirtDefault'
      ? SHIRT_COLORS.find((c) => c.id === s.shirtColorId)?.hex
      : undefined;
  const outfit: OutfitOption = shirtOverride
    ? {
        ...baseOutfit,
        shirtHex: shirtOverride,
        sleevesHex: baseOutfit.id === 'sleevelessWork' ? baseOutfit.sleevesHex : shirtOverride,
      }
    : baseOutfit;
  const pantHex =
    PANT_COLORS.find((p) => p.id === s.pantColorId)?.hex ?? PANT_COLORS[0].hex;
  const baseBoot =
    BOOT_OPTIONS.find((b) => b.id === s.bootStyleId) ?? BOOT_OPTIONS[0];
  const bootOverride =
    s.bootColorId && s.bootColorId !== 'bootDefault'
      ? BOOT_COLORS.find((c) => c.id === s.bootColorId)?.hex
      : undefined;
  const boot: BootOption = bootOverride
    ? {
        ...baseBoot,
        upperHex: bootOverride,
        toeHex: baseBoot.id === 'steelGrey' ? '#9BA4AE' : bootOverride,
      }
    : baseBoot;
  return {
    helmetStyle: s.helmetStyle,
    helmetHex,
    outfit,
    pantHex,
    boot,
    gloves: Boolean(s.gloves),
    glasses: Boolean(s.glasses),
    backpack: Boolean(s.backpack),
  };
}

export function randomizeCharacterAppearance(): CharacterAppearance {
  const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)];
  return {
    helmetStyle: pick(HELMET_STYLES).id,
    helmetColorId: pick(HELMET_COLORS).id,
    outfitId: pick(OUTFIT_PRESETS).id,
    shirtColorId: pick(SHIRT_COLORS).id,
    pantColorId: pick(PANT_COLORS).id,
    bootStyleId: pick(BOOT_OPTIONS).id,
    bootColorId: pick(BOOT_COLORS).id,
    gloves: Math.random() > 0.45,
    glasses: Math.random() > 0.55,
    backpack: Math.random() > 0.5,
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
