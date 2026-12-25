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
}

const _pos = new Vec3();
const _norm = new Vec3();
const _normalMatrix = new Mat4();
const _tempColor = new Color();

/**
 * Merges multiple procedural `Geometry` pieces (with optional local transforms and
 * per-part sRGB vertex colors) into a single GPU `Mesh` to minimize draw calls.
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
  const colors = includeColors ? new Uint8Array(totalVertices * 4) : null;
  const indices = totalVertices > 65535
    ? new Uint32Array(totalIndices)
    : new Uint16Array(totalIndices);

  let vOffset = 0;
  let iOffset = 0;

  for (const part of parts) {
    const srcPos = part.geometry.positions ?? [];
    const srcNorm = part.geometry.normals ?? [];
    const srcIdx = part.geometry.indices ?? [];
    const vertCount = srcPos.length / 3;
    const xform = part.transform;

    if (xform) {
      _normalMatrix.copy(xform).invert().transpose();
    }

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

      if (colors) {
        const c4 = (vOffset + v) * 4;
        colors[c4] = r;
        colors[c4 + 1] = g;
        colors[c4 + 2] = b;
        colors[c4 + 3] = 255;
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
