import { Color, GraphicsDevice, Mesh, PRIMITIVE_TRIANGLES } from 'playcanvas';
import { mergeGeometries, type GeometryPart } from './geometryBuilder';

export interface PaintableMeshHandle {
  mesh: Mesh;
  setPaintColor: (hex: string | null) => void;
}

const tmpBase = new Color();
const tmpPaint = new Color();

/**
 * Builds a single merged PlayCanvas `Mesh` from `parts` while tagging vertices
 * whose `part.colorHex` matches one of `targetHexes` (normalized uppercase).
 * Calling `setPaintColor(hex)` recolors ONLY the primary body panels in-place
 * with zero extra draw calls and preserves all trim, mud, glass, and dark steel!
 */
export function createPaintableMesh(
  device: GraphicsDevice,
  parts: readonly GeometryPart[],
  targetHexes: readonly string[],
): PaintableMeshHandle {
  const mesh = mergeGeometries(device, parts, true);
  const targets = new Map<string, number>();
  for (let i = 0; i < targetHexes.length; i++) {
    const h = targetHexes[i].trim().toUpperCase();
    targets.set(h, i === 0 ? 1.0 : 0.84);
  }

  let totalVerts = 0;
  for (const part of parts) {
    totalVerts += (part.geometry.positions?.length ?? 0) / 3;
  }

  const baseColors = new Uint8Array(totalVerts * 4);
  const workingColors = new Uint8Array(totalVerts * 4);
  const paintShade = new Float32Array(totalVerts);

  let vOffset = 0;
  for (const part of parts) {
    const vertCount = (part.geometry.positions?.length ?? 0) / 3;
    const hexNorm = part.colorHex ? part.colorHex.trim().toUpperCase() : '';
    const matchedShade = targets.get(hexNorm) ?? 0;

    let r = 255;
    let g = 255;
    let b = 255;
    if (part.colorHex) {
      tmpBase.fromString(part.colorHex);
      r = Math.round(tmpBase.r * 255);
      g = Math.round(tmpBase.g * 255);
      b = Math.round(tmpBase.b * 255);
    }

    for (let v = 0; v < vertCount; v++) {
      const idx = vOffset + v;
      const c4 = idx * 4;
      baseColors[c4] = r;
      baseColors[c4 + 1] = g;
      baseColors[c4 + 2] = b;
      baseColors[c4 + 3] = 255;
      paintShade[idx] = matchedShade;
    }
    vOffset += vertCount;
  }

  workingColors.set(baseColors);

  return {
    mesh,
    setPaintColor(hex: string | null) {
      if (!hex) {
        workingColors.set(baseColors);
        mesh.setColors32(workingColors);
        mesh.update(PRIMITIVE_TRIANGLES);
        return;
      }
      tmpPaint.fromString(hex);
      const pr = tmpPaint.r * 255;
      const pg = tmpPaint.g * 255;
      const pb = tmpPaint.b * 255;

      for (let i = 0; i < totalVerts; i++) {
        const c4 = i * 4;
        const shade = paintShade[i];
        if (shade > 0) {
          workingColors[c4] = Math.round(pr * shade);
          workingColors[c4 + 1] = Math.round(pg * shade);
          workingColors[c4 + 2] = Math.round(pb * shade);
          workingColors[c4 + 3] = 255;
        } else {
          workingColors[c4] = baseColors[c4];
          workingColors[c4 + 1] = baseColors[c4 + 1];
          workingColors[c4 + 2] = baseColors[c4 + 2];
          workingColors[c4 + 3] = baseColors[c4 + 3];
        }
      }
      mesh.setColors32(workingColors);
      mesh.update(PRIMITIVE_TRIANGLES);
    },
  };
}
