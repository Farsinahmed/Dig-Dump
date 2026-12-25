import { Color } from 'playcanvas';

/**
 * Authoritative cartoon desert-canyon color palette.
 */
export const PALETTE = {
  skyZenith: '#9ED6F7',
  skyHorizon: '#E5F4FC',
  fogWarm: '#F2DEBE',
  sand: '#FF8C25',
  canyonMesa: '#C9581F',
  shadedRock: '#9E3F18',
  dust: '#FFC078',
  excavatorTeal: '#19C8C8',
  creamWhite: '#F4F1EA',
  truckRed: '#E8323C',
  bikeScramblerRed: '#E8323C',
  bikeTrailTeal: '#19C8C8',
  bikeMotocrossPurple: '#7B4DFF',
  tyreRubber: '#222222',
  sunLight: '#FFF6E0',
  ambientSky: '#9DC9EB',
  ambientGround: '#D67C3E',
  flagRed: '#E8323C',
  shrubSage: '#7A8C42',
  coneOrange: '#FF6A1A',
} as const;

export type PaletteKey = keyof typeof PALETTE;

/**
 * Converts a CSS hex string (e.g. `#FF8C25`) into a PlayCanvas `Color`.
 */
export function hexColor(hex: string): Color {
  return new Color().fromString(hex);
}
