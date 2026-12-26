import {
  Color,
  Geometry,
  GraphicsDevice,
  Mat4,
  Mesh,
  PRIMITIVE_TRIANGLES,
  Quat,
  Vec3,
} from 'playcanvas';

export interface GeometryPart {
  geometry: Geometry;
  transform?: Mat4;
  colorHex?: string;
  /** Optional `[col, row, cols, rows]` UV remap into a texture atlas. */
  atlasTile?: readonly [number, number, number, number];
  /** Optional UV repeat scale before atlas remap. */
  uvScale?: number;
}

const _pos = new Vec3();
const _norm = new Vec3();
const _normalMatrix = new Mat4();
const _tempColor = new Color();

function fract(x: number): number {
  return x - Math.floor(x);
}

/**
 * Merges multiple procedural `Geometry` pieces (with optional transforms,
 * sRGB vertex colors, and texture-atlas UV remapping) into a single GPU `Mesh`.
 */
export function mergeGeometries(
  device: GraphicsDevice,
  parts: readonly GeometryPart[],
  includeColors = false,
): Mesh {
  let totalVertices = 0;
  let totalIndices = 0;

  for (const part of parts) {
    totalVertices += (part.geometry.positions?.length ?? 0) / 3;
    totalIndices += part.geometry.indices?.length ?? 0;
  }

  const positions = new Float32Array(totalVertices * 3);
  const normals = new Float32Array(totalVertices * 3);
  const uvs = new Float32Array(totalVertices * 2);
  const colors = includeColors ? new Uint8Array(totalVertices * 4) : null;
  const indices =
    totalVertices > 65535
      ? new Uint32Array(totalIndices)
      : new Uint16Array(totalIndices);

  let vOffset = 0;
  let iOffset = 0;

  for (const part of parts) {
    const srcPos = part.geometry.positions ?? [];
    const srcNorm = part.geometry.normals ?? [];
    const srcUv = part.geometry.uvs;
    const srcCol = part.geometry.colors;
    const srcIdx = part.geometry.indices ?? [];
    const vertCount = srcPos.length / 3;
    const xform = part.transform;
    const uvScale = part.uvScale ?? 1;
    const tile = part.atlasTile;

    if (xform) {
      _normalMatrix.copy(xform).invert().transpose();
    }

    const usePerVertCol = Boolean(colors && !part.colorHex && srcCol && srcCol.length >= vertCount * 4);
    const colIsByte = usePerVertCol && srcCol!.length >= 4 && (srcCol![3] > 1.001 || srcCol![0] > 1.001);
    let r = 255;
    let g = 255;
    let b = 255;
    if (colors && part.colorHex) {
      _tempColor.fromString(part.colorHex);
      r = Math.round(_tempColor.r * 255);
      g = Math.round(_tempColor.g * 255);
      b = Math.round(_tempColor.b * 255);
    }

    for (let v = 0; v < vertCount; v++) {
      const s2 = v * 2;
      const d2 = (vOffset + v) * 2;
      const s3 = v * 3;
      const d3 = (vOffset + v) * 3;

      _pos.set(srcPos[s3], srcPos[s3 + 1], srcPos[s3 + 2]);
      if (srcNorm && srcNorm.length > s3 + 2) {
        _norm.set(srcNorm[s3], srcNorm[s3 + 1], srcNorm[s3 + 2]);
      } else {
        _norm.set(0, 1, 0);
      }

      if (xform) {
        xform.transformPoint(_pos, _pos);
        _normalMatrix.transformVector(_norm, _norm);
        _norm.normalize();
      }

      positions[d3] = _pos.x;
      positions[d3 + 1] = _pos.y;
      positions[d3 + 2] = _pos.z;

      normals[d3] = _norm.x;
      normals[d3 + 1] = _norm.y;
      normals[d3 + 2] = _norm.z;

      let u = srcUv && srcUv.length > s2 + 1 ? srcUv[s2] * uvScale : 0;
      let vCoord = srcUv && srcUv.length > s2 + 1 ? srcUv[s2 + 1] * uvScale : 0;
      if (tile) {
        const [col, row, cols, rows] = tile;
        // 3% padding inside each tile prevents mipmap bleeding across atlas boundaries
        u = (col + 0.03 + fract(u) * 0.94) / cols;
        vCoord = (row + 0.03 + fract(vCoord) * 0.94) / rows;
      }
      uvs[d2] = u;
      uvs[d2 + 1] = vCoord;

      if (colors) {
        const c4 = (vOffset + v) * 4;
        if (usePerVertCol && srcCol) {
          const mul = colIsByte ? 1 : 255;
          colors[c4] = Math.round(srcCol[c4 - vOffset * 4] * mul);
          colors[c4 + 1] = Math.round(srcCol[c4 - vOffset * 4 + 1] * mul);
          colors[c4 + 2] = Math.round(srcCol[c4 - vOffset * 4 + 2] * mul);
          colors[c4 + 3] = Math.round(srcCol[c4 - vOffset * 4 + 3] * mul);
        } else {
          colors[c4] = r;
          colors[c4 + 1] = g;
          colors[c4 + 2] = b;
          colors[c4 + 3] = 255;
        }
      }
    }

    for (let i = 0; i < srcIdx.length; i++) {
      indices[iOffset + i] = srcIdx[i] + vOffset;
    }

    vOffset += vertCount;
    iOffset += srcIdx.length;
  }

  const mesh = new Mesh(device);
  mesh.setPositions(positions);
  mesh.setNormals(normals);
  mesh.setUvs(0, uvs);
  if (colors) {
    mesh.setColors32(colors);
  }
  mesh.setIndices(indices);
  mesh.update(PRIMITIVE_TRIANGLES);
  return mesh;
}

/**
 * Helper to build a `Mat4` TRS transform concisely.
 */
export function trsMatrix(
  px: number,
  py: number,
  pz: number,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = 1,
  sz = 1,
): Mat4 {
  const m = new Mat4();
  const q = new Quat().setFromEulerAngles(rx, ry, rz);
  m.setTRS(new Vec3(px, py, pz), q, new Vec3(sx, sy, sz));
  return m;
}
