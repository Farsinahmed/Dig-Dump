import type { VehicleId } from '../vehicles/types';

export interface WorkshopPaintSwatch {
  id: string;
  label: string;
  /** `null` restores each vehicle's original factory livery colors. */
  hex: string | null;
  previewHex: string;
}

export const WORKSHOP_PAINTS: readonly WorkshopPaintSwatch[] = [
  { id: 'factory', label: 'Factory', hex: null, previewHex: '#C5CDD4' },
  { id: 'teal', label: 'Quarry Teal', hex: '#19C8C8', previewHex: '#19C8C8' },
  { id: 'yellow', label: 'CAT Yellow', hex: '#F2A91A', previewHex: '#F2A91A' },
  { id: 'red', label: 'Signal Red', hex: '#E8323C', previewHex: '#E8323C' },
  { id: 'green', label: 'Forest Olive', hex: '#3D7A38', previewHex: '#3D7A38' },
  { id: 'blue', label: 'Cobalt Blue', hex: '#2B6CE6', previewHex: '#2B6CE6' },
  { id: 'orange', label: 'Sunset Orange', hex: '#FF781F', previewHex: '#FF781F' },
  { id: 'slate', label: 'Charcoal', hex: '#434A54', previewHex: '#434A54' },
  { id: 'pearl', label: 'Pearl White', hex: '#F4F1EA', previewHex: '#F4F1EA' },
];

/**
 * Heavy-equipment drive-in steel Garage centered at (-25, -25), facing +Z toward the quarry apron.
 * Clear doorway: 14.0 m wide x 7.0 m high; clear interior: 24.0 m wide x 22.0 m deep x 8.0 m wall height.
 * Giant Mining Haul Truck drives in, turns comfortably inside, and parks in clear bays.
 */
export const WORKSHOP_BOUNDS = {
  centerX: -25.0,
  centerZ: -25.0,
  halfWidth: 12.0,
  halfDepth: 11.0,
  doorHalfWidth: 7.0,
  doorHeight: 7.0,
  roofHeight: 8.0,
  roofThickness: 0.36,
  floorY: 0.34,
  floorTopY: 0.39,
  roofTopY: 8.70,
} as const;

/**
 * Striped outdoor painting & inspection apron directly outside the garage door (`+Z`).
 */
export const OUTDOOR_HAUL_PAINT_BAY = {
  minX: -32.0,
  maxX: -18.0,
  minZ: -13.6,
  maxZ: -5.2,
} as const;

export function isPointInsideWorkshopRoof(x: number, z: number): boolean {
  return (
    x >= WORKSHOP_BOUNDS.centerX - WORKSHOP_BOUNDS.halfWidth - 0.7 &&
    x <= WORKSHOP_BOUNDS.centerX + WORKSHOP_BOUNDS.halfWidth + 0.7 &&
    z >= WORKSHOP_BOUNDS.centerZ - WORKSHOP_BOUNDS.halfDepth - 0.7 &&
    z <= WORKSHOP_BOUNDS.centerZ + WORKSHOP_BOUNDS.halfDepth + 0.7
  );
}

/**
 * Returns true when a seated vehicle (including the Mining Haul Truck) is parked inside
 * the enlarged garage interior bay, or when the Haul Truck is parked on the outdoor paint apron.
 */
export function isVehicleInWorkshopBay(vehicleId: VehicleId, x: number, z: number): boolean {
  if (vehicleId === 'player') return false;

  const insideInterior =
    x >= WORKSHOP_BOUNDS.centerX - WORKSHOP_BOUNDS.halfWidth + 0.8 &&
    x <= WORKSHOP_BOUNDS.centerX + WORKSHOP_BOUNDS.halfWidth - 0.8 &&
    z >= WORKSHOP_BOUNDS.centerZ - WORKSHOP_BOUNDS.halfDepth + 1.0 &&
    z <= WORKSHOP_BOUNDS.centerZ + WORKSHOP_BOUNDS.halfDepth + 0.6;

  if (insideInterior) return true;

  if (vehicleId === 'haulTruck') {
    return (
      x >= OUTDOOR_HAUL_PAINT_BAY.minX &&
      x <= OUTDOOR_HAUL_PAINT_BAY.maxX &&
      z >= OUTDOOR_HAUL_PAINT_BAY.minZ &&
      z <= OUTDOOR_HAUL_PAINT_BAY.maxZ
    );
  }
  return false;
}
