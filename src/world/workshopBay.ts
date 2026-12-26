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
 * Enlarged drive-in steel Workshop centered at (-23, -21), facing +Z toward the quarry apron.
 * Clear doorway: 7.4 m wide x 5.2 m high; interior: 12.4 m wide x 10.4 m deep x 5.75 m ceiling.
 */
export const WORKSHOP_BOUNDS = {
  centerX: -23.0,
  centerZ: -21.0,
  halfWidth: 6.2,
  halfDepth: 5.2,
  doorHalfWidth: 3.7,
  doorHeight: 5.2,
  roofHeight: 5.75,
  floorY: 0.34,
} as const;

/**
 * Striped outdoor painting & service bay directly outside the workshop door (`+Z`)
 * so the giant Mining Haul Truck (or any vehicle) can also service there cleanly.
 */
export const OUTDOOR_HAUL_PAINT_BAY = {
  minX: -28.4,
  maxX: -17.6,
  minZ: -15.6,
  maxZ: -6.4,
} as const;

export function isPointInsideWorkshopRoof(x: number, z: number): boolean {
  return (
    x >= WORKSHOP_BOUNDS.centerX - WORKSHOP_BOUNDS.halfWidth &&
    x <= WORKSHOP_BOUNDS.centerX + WORKSHOP_BOUNDS.halfWidth &&
    z >= WORKSHOP_BOUNDS.centerZ - WORKSHOP_BOUNDS.halfDepth &&
    z <= WORKSHOP_BOUNDS.centerZ + WORKSHOP_BOUNDS.halfDepth
  );
}

/**
 * Returns true ONLY when the active seated vehicle is parked inside the workshop interior bay
 * (or on the outdoor heavy painting bay directly in front of the door for the Mining Haul Truck
 * or any parked vehicle pulled onto the striped pad).
 */
export function isVehicleInWorkshopBay(vehicleId: VehicleId, x: number, z: number): boolean {
  if (vehicleId === 'player') return false;

  const insideInterior =
    x >= WORKSHOP_BOUNDS.centerX - WORKSHOP_BOUNDS.halfWidth + 0.6 &&
    x <= WORKSHOP_BOUNDS.centerX + WORKSHOP_BOUNDS.halfWidth - 0.6 &&
    z >= WORKSHOP_BOUNDS.centerZ - WORKSHOP_BOUNDS.halfDepth + 0.8 &&
    z <= WORKSHOP_BOUNDS.centerZ + WORKSHOP_BOUNDS.halfDepth + 0.8;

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
