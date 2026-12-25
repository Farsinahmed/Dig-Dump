import type { TerrainSurface } from '../world/terrainTypes';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * Keeps the Photo Mode free camera within `maxRadius` meters of the anchor
 * and strictly above `terrain.sampleHeight(x, z) + 0.65` (never underground).
 */
export function clampCameraToBounds(
  x: number,
  y: number,
  z: number,
  anchorX: number,
  anchorZ: number,
  maxRadius: number,
  terrain: TerrainSurface,
): { x: number; y: number; z: number } {
  const b = terrain.halfSize - 3;
  let cx = clamp(x, -b, b);
  let cz = clamp(z, -b, b);

  const dx = cx - anchorX;
  const dz = cz - anchorZ;
  const dist = Math.hypot(dx, dz);
  if (dist > maxRadius && dist > 1e-4) {
    cx = anchorX + (dx / dist) * maxRadius;
    cz = anchorZ + (dz / dist) * maxRadius;
  }

  const minY = terrain.sampleHeight(cx, cz) + 0.65;
  const cy = clamp(y, minY, minY + 70);
  return { x: cx, y: cy, z: cz };
}
