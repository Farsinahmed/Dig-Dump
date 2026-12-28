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
  | 'beanie'
  | 'ventedPro'
  | 'forestryMesh'
  | 'respiratorHood'
  | 'cowboySafety';

export type OutfitId =
  | 'orangeVest'
  | 'yellowVest'
  | 'blueOveralls'
  | 'redShirt'
  | 'greenRanger'
  | 'bomberJacket'
  | 'mechanicCoveralls'
  | 'sleevelessWork'
  | 'heavyParka'
  | 'denimWork'
  | 'flannelPlaid'
  | 'safetyPolo';

export type BootStyleId =
  | 'blackWork'
  | 'tanLogger'
  | 'brownMud'
  | 'steelGrey'
  | 'wellington'
  | 'tacticalHiker';

export type SkinToneId =
  | 'fairPeach'
  | 'warmLight'
  | 'goldenTan'
  | 'oliveBronze'
  | 'caramelBrown'
  | 'richUmber'
  | 'deepEspresso'
  | 'coolIvory';

export type HairStyleId =
  | 'shortCrop'
  | 'sidePart'
  | 'texturedCurl'
  | 'ponytail'
  | 'buzz'
  | 'cleanShaved';

export type FacialHairId = 'none' | 'stubble' | 'mustache' | 'goatee' | 'fullBeard';

export type GloveStyleId = 'none' | 'leatherWork' | 'mechanics' | 'hiVisWinter' | 'fingerless';

export type GlassesStyleId =
  | 'none'
  | 'clearSafety'
  | 'amberTint'
  | 'darkShades'
  | 'aviator'
  | 'dustGoggles';

export type BackpackStyleId = 'none' | 'fieldPack' | 'toolPack' | 'hydrationPack' | 'surveyFrame';

export type CharacterFocusSection = 'full' | 'helmet' | 'face' | 'shirt' | 'pants' | 'boots';

export interface CharacterAppearance {
  helmetStyle: HelmetStyleId;
  helmetColorId: string;
  outfitId: OutfitId;
  shirtColorId?: string;
  pantColorId: string;
  bootStyleId: BootStyleId;
  bootColorId?: string;
  skinToneId?: SkinToneId;
  hairStyleId?: HairStyleId;
  hairColorId?: string;
  facialHairId?: FacialHairId;
  eyeColorId?: string;
  gloveStyleId?: GloveStyleId;
  gloveColorId?: string;
  glassesStyleId?: GlassesStyleId;
  backpackStyleId?: BackpackStyleId;
  backpackColorId?: string;
  toolBelt?: boolean;
  radioClip?: boolean;
  chestLight?: boolean;
  kneePads?: boolean;
  gloves?: boolean;
  glasses?: boolean;
  backpack?: boolean;
}

export interface ColorOption {
  id: string;
  label: string;
  hex: string;
}

export interface SkinToneOption {
  id: SkinToneId;
  label: string;
  hex: string;
  shadeHex: string;
}

export interface StyleOption<T extends string = string> {
  id: T;
  label: string;
}

export type HelmetStyleOption = StyleOption<HelmetStyleId>;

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
  { id: 'ventedPro', label: 'Vented Climb' },
  { id: 'forestryMesh', label: 'Forestry Mesh' },
  { id: 'respiratorHood', label: 'Dust Respirator' },
  { id: 'cowboySafety', label: 'Quarry Stetson' },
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
  {
    id: 'heavyParka',
    label: 'Winter Parka',
    shirtHex: '#26384B',
    vestHex: '#E86A24',
    accentHex: '#F2EDE2',
    sleevesHex: '#26384B',
  },
  {
    id: 'denimWork',
    label: 'Denim Jacket',
    shirtHex: '#385C84',
    vestHex: '#7A5434',
    accentHex: '#E0AE42',
    sleevesHex: '#385C84',
  },
  {
    id: 'flannelPlaid',
    label: 'Lumber Flannel',
    shirtHex: '#B63434',
    vestHex: '#2A2523',
    accentHex: '#C9C0B0',
    sleevesHex: '#B63434',
  },
  {
    id: 'safetyPolo',
    label: 'Quarry Polo',
    shirtHex: '#374046',
    vestHex: '#D49A24',
    accentHex: '#F4F4F0',
    sleevesHex: '#D49A24',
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
  { id: 'wellington', label: 'Mud Welly', upperHex: '#334C32', soleHex: '#1D221D', toeHex: '#D8A832' },
  { id: 'tacticalHiker', label: 'Trail Hiker', upperHex: '#635342', soleHex: '#201C18', toeHex: '#393E46' },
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

export const SKIN_TONES: readonly SkinToneOption[] = [
  { id: 'fairPeach', label: 'Fair Peach', hex: '#F6C9A5', shadeHex: '#DDA983' },
  { id: 'coolIvory', label: 'Cool Ivory', hex: '#FCE0CC', shadeHex: '#DFB69C' },
  { id: 'warmLight', label: 'Warm Light', hex: '#EDB98A', shadeHex: '#CD9365' },
  { id: 'goldenTan', label: 'Golden Tan', hex: '#DC9F6B', shadeHex: '#B67A4B' },
  { id: 'oliveBronze', label: 'Olive Bronze', hex: '#C68B59', shadeHex: '#9F6A3F' },
  { id: 'caramelBrown', label: 'Caramel', hex: '#A66D42', shadeHex: '#82502C' },
  { id: 'richUmber', label: 'Rich Umber', hex: '#7D4B2B', shadeHex: '#5D341C' },
  { id: 'deepEspresso', label: 'Espresso', hex: '#543220', shadeHex: '#3A2013' },
];

export const HAIR_STYLES: readonly StyleOption<HairStyleId>[] = [
  { id: 'shortCrop', label: 'Short Crop' },
  { id: 'sidePart', label: 'Side Part' },
  { id: 'texturedCurl', label: 'Curly Top' },
  { id: 'ponytail', label: 'Low Ponytail' },
  { id: 'buzz', label: 'Buzz Cut' },
  { id: 'cleanShaved', label: 'Clean Shaved' },
];

export const HAIR_COLORS: readonly ColorOption[] = [
  { id: 'espressoHair', label: 'Espresso', hex: '#3D2B1F' },
  { id: 'jetHair', label: 'Jet Black', hex: '#1B1D22' },
  { id: 'chestnutHair', label: 'Chestnut', hex: '#633B24' },
  { id: 'auburnHair', label: 'Auburn', hex: '#8F3E23' },
  { id: 'honeyBlonde', label: 'Honey Blonde', hex: '#C99645' },
  { id: 'ashBlonde', label: 'Ash Blonde', hex: '#D6C296' },
  { id: 'silverHair', label: 'Silver Grey', hex: '#B9BFC7' },
  { id: 'charcoalSalt', label: 'Salt & Pepper', hex: '#5D636B' },
  { id: 'copperHair', label: 'Copper', hex: '#B85A2A' },
  { id: 'mahoganyHair', label: 'Mahogany', hex: '#542621' },
];

export const FACIAL_HAIR_STYLES: readonly StyleOption<FacialHairId>[] = [
  { id: 'none', label: 'Clean' },
  { id: 'stubble', label: 'Stubble' },
  { id: 'mustache', label: 'Mustache' },
  { id: 'goatee', label: 'Goatee' },
  { id: 'fullBeard', label: 'Full Beard' },
];

export const EYE_COLORS: readonly ColorOption[] = [
  { id: 'charcoalEye', label: 'Dark', hex: '#232830' },
  { id: 'hazelEye', label: 'Hazel', hex: '#6C4A28' },
  { id: 'amberEye', label: 'Amber', hex: '#9A6B29' },
  { id: 'greenEye', label: 'Forest Green', hex: '#2F6E44' },
  { id: 'blueEye', label: 'Ocean Blue', hex: '#2D679D' },
  { id: 'greyEye', label: 'Slate Grey', hex: '#63717E' },
];

export const GLOVE_STYLES: readonly StyleOption<GloveStyleId>[] = [
  { id: 'none', label: 'Bare Hands' },
  { id: 'leatherWork', label: 'Work Leather' },
  { id: 'mechanics', label: 'Mechanics' },
  { id: 'hiVisWinter', label: 'Hi-Vis Cold' },
  { id: 'fingerless', label: 'Half-Finger' },
];

export const GLOVE_COLORS: readonly ColorOption[] = [
  { id: 'gloveDefault', label: 'Style Default', hex: '#3B3F46' },
  { id: 'gloveTan', label: 'Workhide Tan', hex: '#B87A3C' },
  { id: 'gloveBlack', label: 'Carbon Black', hex: '#23262C' },
  { id: 'gloveOrange', label: 'Hi-Vis Orange', hex: '#E87424' },
  { id: 'gloveYellow', label: 'Safety Yellow', hex: '#E6B828' },
  { id: 'gloveRed', label: 'Crimson Grip', hex: '#C63638' },
  { id: 'gloveOlive', label: 'Field Olive', hex: '#4B5B3A' },
  { id: 'gloveTeal', label: 'Quarry Teal', hex: '#199A9E' },
];

export const GLASSES_STYLES: readonly StyleOption<GlassesStyleId>[] = [
  { id: 'none', label: 'None' },
  { id: 'clearSafety', label: 'Clear Safety' },
  { id: 'amberTint', label: 'Amber Tint' },
  { id: 'darkShades', label: 'Dark Shades' },
  { id: 'aviator', label: 'Aviators' },
  { id: 'dustGoggles', label: 'Dust Goggles' },
];

export const BACKPACK_STYLES: readonly StyleOption<BackpackStyleId>[] = [
  { id: 'none', label: 'None' },
  { id: 'fieldPack', label: 'Field Pack' },
  { id: 'toolPack', label: 'Tool Pack' },
  { id: 'hydrationPack', label: 'Hydration' },
  { id: 'surveyFrame', label: 'Survey Frame' },
];

export const BACKPACK_COLORS: readonly ColorOption[] = [
  { id: 'packOlive', label: 'Olive Drab', hex: '#4E5B3C' },
  { id: 'packSlate', label: 'Slate Black', hex: '#333840' },
  { id: 'packOrange', label: 'Hi-Vis Orange', hex: '#E06E22' },
  { id: 'packYellow', label: 'Safety Yellow', hex: '#D8A628' },
  { id: 'packCoyote', label: 'Coyote Tan', hex: '#9A7C52' },
  { id: 'packPine', label: 'Forest Pine', hex: '#2D5236' },
  { id: 'packCrimson', label: 'Rescue Red', hex: '#C03438' },
  { id: 'packCobalt', label: 'Cobalt Pack', hex: '#2A5B9A' },
];

export const DEFAULT_CHARACTER_APPEARANCE: CharacterAppearance = {
  helmetStyle: 'hardhat',
  helmetColorId: 'creamWhite',
  outfitId: 'orangeVest',
  shirtColorId: 'shirtDefault',
  pantColorId: 'workNavy',
  bootStyleId: 'blackWork',
  bootColorId: 'bootDefault',
  skinToneId: 'fairPeach',
  hairStyleId: 'shortCrop',
  hairColorId: 'espressoHair',
  facialHairId: 'none',
  eyeColorId: 'charcoalEye',
  gloveStyleId: 'none',
  gloveColorId: 'gloveDefault',
  glassesStyleId: 'none',
  backpackStyleId: 'none',
  backpackColorId: 'packOlive',
  toolBelt: false,
  radioClip: false,
  chestLight: false,
  kneePads: false,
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

  const skinToneId: SkinToneId = SKIN_TONES.some((s) => s.id === r.skinToneId)
    ? (r.skinToneId as SkinToneId)
    : DEFAULT_CHARACTER_APPEARANCE.skinToneId!;
  const hairStyleId: HairStyleId = HAIR_STYLES.some((s) => s.id === r.hairStyleId)
    ? (r.hairStyleId as HairStyleId)
    : DEFAULT_CHARACTER_APPEARANCE.hairStyleId!;
  const hairColorId = HAIR_COLORS.some((c) => c.id === r.hairColorId)
    ? (r.hairColorId as string)
    : DEFAULT_CHARACTER_APPEARANCE.hairColorId!;
  const facialHairId: FacialHairId = FACIAL_HAIR_STYLES.some((s) => s.id === r.facialHairId)
    ? (r.facialHairId as FacialHairId)
    : DEFAULT_CHARACTER_APPEARANCE.facialHairId!;
  const eyeColorId = EYE_COLORS.some((c) => c.id === r.eyeColorId)
    ? (r.eyeColorId as string)
    : DEFAULT_CHARACTER_APPEARANCE.eyeColorId!;

  const gloveStyleId: GloveStyleId = GLOVE_STYLES.some((g) => g.id === r.gloveStyleId)
    ? (r.gloveStyleId as GloveStyleId)
    : r.gloves
      ? 'leatherWork'
      : 'none';
  const gloveColorId = GLOVE_COLORS.some((c) => c.id === r.gloveColorId)
    ? (r.gloveColorId as string)
    : DEFAULT_CHARACTER_APPEARANCE.gloveColorId!;

  const glassesStyleId: GlassesStyleId = GLASSES_STYLES.some((g) => g.id === r.glassesStyleId)
    ? (r.glassesStyleId as GlassesStyleId)
    : r.glasses
      ? 'darkShades'
      : 'none';

  const backpackStyleId: BackpackStyleId = BACKPACK_STYLES.some((b) => b.id === r.backpackStyleId)
    ? (r.backpackStyleId as BackpackStyleId)
    : r.backpack
      ? 'fieldPack'
      : 'none';
  const backpackColorId = BACKPACK_COLORS.some((c) => c.id === r.backpackColorId)
    ? (r.backpackColorId as string)
    : DEFAULT_CHARACTER_APPEARANCE.backpackColorId!;

  return {
    helmetStyle,
    helmetColorId,
    outfitId,
    shirtColorId,
    pantColorId,
    bootStyleId,
    bootColorId,
    skinToneId,
    hairStyleId,
    hairColorId,
    facialHairId,
    eyeColorId,
    gloveStyleId,
    gloveColorId,
    glassesStyleId,
    backpackStyleId,
    backpackColorId,
    toolBelt: Boolean(r.toolBelt),
    radioClip: Boolean(r.radioClip),
    chestLight: Boolean(r.chestLight),
    kneePads: Boolean(r.kneePads),
    gloves: gloveStyleId !== 'none',
    glasses: glassesStyleId !== 'none',
    backpack: backpackStyleId !== 'none',
  };
}

export function resolveCharacterColors(app: CharacterAppearance): {
  helmetStyle: HelmetStyleId;
  helmetHex: string;
  outfit: OutfitOption;
  pantHex: string;
  boot: BootOption;
  skinHex: string;
  skinShadeHex: string;
  hairStyle: HairStyleId;
  hairHex: string;
  facialHair: FacialHairId;
  eyeHex: string;
  gloveStyle: GloveStyleId;
  gloveHex: string;
  gloveTrimHex: string;
  glassesStyle: GlassesStyleId;
  backpackStyle: BackpackStyleId;
  backpackHex: string;
  toolBelt: boolean;
  radioClip: boolean;
  chestLight: boolean;
  kneePads: boolean;
  gloves: boolean;
  glasses: boolean;
  backpack: boolean;
} {
  const s = sanitizeCharacterAppearance(app);
  const helmetHex =
    HELMET_COLORS.find((c) => c.id === s.helmetColorId)?.hex ?? HELMET_COLORS[0].hex;
  const skinOpt = SKIN_TONES.find((t) => t.id === s.skinToneId) ?? SKIN_TONES[0];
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
        sleevesHex: baseOutfit.id === 'sleevelessWork' ? skinOpt.hex : shirtOverride,
      }
    : {
        ...baseOutfit,
        sleevesHex: baseOutfit.id === 'sleevelessWork' ? skinOpt.hex : baseOutfit.sleevesHex,
      };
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

  const hairHex = HAIR_COLORS.find((c) => c.id === s.hairColorId)?.hex ?? HAIR_COLORS[0].hex;
  const eyeHex = EYE_COLORS.find((c) => c.id === s.eyeColorId)?.hex ?? EYE_COLORS[0].hex;

  const gloveStyle = s.gloveStyleId ?? 'none';
  const gloveDefaults: Record<GloveStyleId, { main: string; trim: string }> = {
    none: { main: skinOpt.hex, trim: skinOpt.shadeHex },
    leatherWork: { main: '#B87A3C', trim: '#7A4922' },
    mechanics: { main: '#2B2F36', trim: '#E8323C' },
    hiVisWinter: { main: '#F07E26', trim: '#D6DFEA' },
    fingerless: { main: '#383C44', trim: skinOpt.hex },
  };
  const gloveOverride =
    s.gloveColorId && s.gloveColorId !== 'gloveDefault'
      ? GLOVE_COLORS.find((c) => c.id === s.gloveColorId)?.hex
      : undefined;
  const gloveMain = gloveOverride && gloveStyle !== 'none' ? gloveOverride : gloveDefaults[gloveStyle].main;
  const gloveTrim =
    gloveStyle === 'fingerless'
      ? skinOpt.hex
      : gloveOverride && gloveStyle !== 'none'
        ? '#2C3138'
        : gloveDefaults[gloveStyle].trim;

  const backpackHex =
    BACKPACK_COLORS.find((c) => c.id === s.backpackColorId)?.hex ?? BACKPACK_COLORS[0].hex;

  return {
    helmetStyle: s.helmetStyle,
    helmetHex,
    outfit,
    pantHex,
    boot,
    skinHex: skinOpt.hex,
    skinShadeHex: skinOpt.shadeHex,
    hairStyle: s.hairStyleId ?? 'shortCrop',
    hairHex,
    facialHair: s.facialHairId ?? 'none',
    eyeHex,
    gloveStyle,
    gloveHex: gloveMain,
    gloveTrimHex: gloveTrim,
    glassesStyle: s.glassesStyleId ?? 'none',
    backpackStyle: s.backpackStyleId ?? 'none',
    backpackHex,
    toolBelt: Boolean(s.toolBelt),
    radioClip: Boolean(s.radioClip),
    chestLight: Boolean(s.chestLight),
    kneePads: Boolean(s.kneePads),
    gloves: gloveStyle !== 'none',
    glasses: (s.glassesStyleId ?? 'none') !== 'none',
    backpack: (s.backpackStyleId ?? 'none') !== 'none',
  };
}

export function randomizeCharacterAppearance(): CharacterAppearance {
  const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)];
  const gloveStyleId = pick(GLOVE_STYLES).id;
  const glassesStyleId = pick(GLASSES_STYLES).id;
  const backpackStyleId = pick(BACKPACK_STYLES).id;
  return {
    helmetStyle: pick(HELMET_STYLES).id,
    helmetColorId: pick(HELMET_COLORS).id,
    outfitId: pick(OUTFIT_PRESETS).id,
    shirtColorId: pick(SHIRT_COLORS).id,
    pantColorId: pick(PANT_COLORS).id,
    bootStyleId: pick(BOOT_OPTIONS).id,
    bootColorId: pick(BOOT_COLORS).id,
    skinToneId: pick(SKIN_TONES).id,
    hairStyleId: pick(HAIR_STYLES).id,
    hairColorId: pick(HAIR_COLORS).id,
    facialHairId: pick(FACIAL_HAIR_STYLES).id,
    eyeColorId: pick(EYE_COLORS).id,
    gloveStyleId,
    gloveColorId: pick(GLOVE_COLORS).id,
    glassesStyleId,
    backpackStyleId,
    backpackColorId: pick(BACKPACK_COLORS).id,
    toolBelt: Math.random() > 0.55,
    radioClip: Math.random() > 0.65,
    chestLight: Math.random() > 0.68,
    kneePads: Math.random() > 0.62,
    gloves: gloveStyleId !== 'none',
    glasses: glassesStyleId !== 'none',
    backpack: backpackStyleId !== 'none',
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
