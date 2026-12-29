/**
 * Fast runtime GPU texture compression utilities:
 * - DXT1 (BC1, 0.5 bytes/px — 8x VRAM reduction vs RGBA8) for opaque maps
 * - DXT5 (BC3, 1.0 bytes/px — 4x VRAM reduction vs RGBA8) for alpha-cutout & mist maps
 * - Packed RGB565 (2.0 bytes/px — 2x VRAM reduction) fallback when S3TC is unavailable
 */

function packRgb565(r: number, g: number, b: number): number {
  return ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
}

/** Standard 2x2 box-filter mip chain from an RGBA8 base buffer down to 1x1. */
export function buildRgbaMipChain(baseRgba: Uint8Array, baseSize: number): Uint8Array[] {
  const levels: Uint8Array[] = [baseRgba];
  let prev = baseRgba;
  let w = baseSize;
  while (w > 1) {
    const nw = Math.max(1, w >> 1);
    const next = new Uint8Array(nw * nw * 4);
    for (let y = 0; y < nw; y++) {
      const y0 = y * 2;
      const y1 = Math.min(w - 1, y0 + 1);
      for (let x = 0; x < nw; x++) {
        const x0 = x * 2;
        const x1 = Math.min(w - 1, x0 + 1);
        const i00 = (y0 * w + x0) * 4;
        const i10 = (y0 * w + x1) * 4;
        const i01 = (y1 * w + x0) * 4;
        const i11 = (y1 * w + x1) * 4;
        const di = (y * nw + x) * 4;
        next[di] = (prev[i00] + prev[i10] + prev[i01] + prev[i11] + 2) >> 2;
        next[di + 1] = (prev[i00 + 1] + prev[i10 + 1] + prev[i01 + 1] + prev[i11 + 1] + 2) >> 2;
        next[di + 2] = (prev[i00 + 2] + prev[i10 + 2] + prev[i01 + 2] + prev[i11 + 2] + 2) >> 2;
        next[di + 3] = (prev[i00 + 3] + prev[i10 + 3] + prev[i01 + 3] + prev[i11 + 3] + 2) >> 2;
      }
    }
    levels.push(next);
    prev = next;
    w = nw;
  }
  return levels;
}

/**
 * Encodes a square/rectangular RGBA8 level into DXT1 (BC1) 8-byte 4x4 blocks.
 * Uses bounding-box endpoint fitting along luminance projection (fast single-pass).
 */
export function encodeRgbaToDxt1(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const bx = Math.max(1, (width + 3) >> 2);
  const by = Math.max(1, (height + 3) >> 2);
  const out = new Uint8Array(bx * by * 8);
  let outPos = 0;

  for (let ty = 0; ty < by; ty++) {
    const py0 = ty << 2;
    for (let tx = 0; tx < bx; tx++) {
      const px0 = tx << 2;
      let minR = 255;
      let minG = 255;
      let minB = 255;
      let maxR = 0;
      let maxG = 0;
      let maxB = 0;

      for (let y = 0; y < 4; y++) {
        const sy = Math.min(height - 1, py0 + y);
        const rowOff = sy * width;
        for (let x = 0; x < 4; x++) {
          const sx = Math.min(width - 1, px0 + x);
          const idx = (rowOff + sx) << 2;
          const r = rgba[idx];
          const g = rgba[idx + 1];
          const b = rgba[idx + 2];
          if (r < minR) minR = r;
          if (g < minG) minG = g;
          if (b < minB) minB = b;
          if (r > maxR) maxR = r;
          if (g > maxG) maxG = g;
          if (b > maxB) maxB = b;
        }
      }

      // Slight 1/16 inset tightens endpoint fit against outlier corner pixels
      const dr = (maxR - minR) >> 4;
      const dg = (maxG - minG) >> 4;
      const db = (maxB - minB) >> 4;
      const rMax = Math.min(255, maxR - dr);
      const gMax = Math.min(255, maxG - dg);
      const bMax = Math.min(255, maxB - db);
      const rMin = Math.max(0, minR + dr);
      const gMin = Math.max(0, minG + dg);
      const bMin = Math.max(0, minB + db);

      let c0 = packRgb565(rMax, gMax, bMax);
      let c1 = packRgb565(rMin, gMin, bMin);
      if (c0 < c1) {
        const t = c0;
        c0 = c1;
        c1 = t;
      }

      out[outPos++] = c0 & 0xff;
      out[outPos++] = (c0 >> 8) & 0xff;
      out[outPos++] = c1 & 0xff;
      out[outPos++] = (c1 >> 8) & 0xff;

      if (c0 === c1) {
        out[outPos++] = 0;
        out[outPos++] = 0;
        out[outPos++] = 0;
        out[outPos++] = 0;
        continue;
      }

      const dR = rMax - rMin;
      const dG = gMax - gMin;
      const dB = bMax - bMin;
      const axisLenSq = Math.max(1, dR * dR + dG * dG + dB * dB);

      let bits = 0;
      for (let y = 0; y < 4; y++) {
        const sy = Math.min(height - 1, py0 + y);
        const rowOff = sy * width;
        for (let x = 0; x < 4; x++) {
          const sx = Math.min(width - 1, px0 + x);
          const idx = (rowOff + sx) << 2;
          const proj =
            ((rgba[idx] - rMin) * dR +
              (rgba[idx + 1] - gMin) * dG +
              (rgba[idx + 2] - bMin) * dB) /
            axisLenSq;
          // 4-value DXT1 palette when c0 > c1: 0=c0(1.0), 2=2/3*c0+1/3*c1(0.67), 3=1/3*c0+2/3*c1(0.33), 1=c1(0.0)
          const code = proj >= 0.833 ? 0 : proj >= 0.5 ? 2 : proj >= 0.167 ? 3 : 1;
          bits |= code << (((y << 2) + x) * 2);
        }
      }

      out[outPos++] = bits & 0xff;
      out[outPos++] = (bits >> 8) & 0xff;
      out[outPos++] = (bits >> 16) & 0xff;
      out[outPos++] = (bits >> 24) & 0xff;
    }
  }

  return out;
}

/**
 * Encodes an RGBA8 level into DXT5 (BC3) 16-byte 4x4 blocks:
 * 8-byte interpolated alpha block + 8-byte DXT1 RGB block.
 */
export function encodeRgbaToDxt5(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const bx = Math.max(1, (width + 3) >> 2);
  const by = Math.max(1, (height + 3) >> 2);
  const out = new Uint8Array(bx * by * 16);
  const colorPart = encodeRgbaToDxt1(rgba, width, height);

  let outPos = 0;
  let colBlockOff = 0;

  for (let ty = 0; ty < by; ty++) {
    const py0 = ty << 2;
    for (let tx = 0; tx < bx; tx++) {
      const px0 = tx << 2;
      let minA = 255;
      let maxA = 0;

      for (let y = 0; y < 4; y++) {
        const sy = Math.min(height - 1, py0 + y);
        const rowOff = sy * width;
        for (let x = 0; x < 4; x++) {
          const sx = Math.min(width - 1, px0 + x);
          const a = rgba[((rowOff + sx) << 2) + 3];
          if (a < minA) minA = a;
          if (a > maxA) maxA = a;
        }
      }

      // Ensure a0 > a1 for 8-level interpolated alpha palette (6 intermediate steps)
      let a0 = maxA;
      let a1 = minA;
      if (a0 === a1) {
        out[outPos++] = a0;
        out[outPos++] = a1;
        out[outPos++] = 0;
        out[outPos++] = 0;
        out[outPos++] = 0;
        out[outPos++] = 0;
        out[outPos++] = 0;
        out[outPos++] = 0;
      } else {
        out[outPos++] = a0;
        out[outPos++] = a1;
        const span = a0 - a1;
        // Pack 16 x 3-bit indices = 48 bits across 6 bytes (little-endian)
        let lo32 = 0;
        let hi16 = 0;
        for (let i = 0; i < 16; i++) {
          const y = i >> 2;
          const x = i & 3;
          const sy = Math.min(height - 1, py0 + y);
          const sx = Math.min(width - 1, px0 + x);
          const a = rgba[((sy * width + sx) << 2) + 3];
          const t = ((a - a1) * 7 + (span >> 1)) / span;
          const step = Math.max(0, Math.min(7, Math.round(t)));
          // DXT5 when a0 > a1: code 0=a0 (step 7), code 1=a1 (step 0), codes 2..7 interpolate down from a0 to a1
          const code = step === 7 ? 0 : step === 0 ? 1 : 8 - step;
          const bitPos = i * 3;
          if (bitPos <= 29) {
            lo32 = (lo32 | (code << bitPos)) >>> 0;
          } else if (bitPos === 30) {
            lo32 = (lo32 | ((code & 0x3) << 30)) >>> 0;
            hi16 |= code >> 2;
          } else {
            hi16 |= code << (bitPos - 32);
          }
        }
        out[outPos++] = lo32 & 0xff;
        out[outPos++] = (lo32 >> 8) & 0xff;
        out[outPos++] = (lo32 >> 16) & 0xff;
        out[outPos++] = (lo32 >> 24) & 0xff;
        out[outPos++] = hi16 & 0xff;
        out[outPos++] = (hi16 >> 8) & 0xff;
      }

      // Copy 8-byte DXT1 RGB block
      for (let k = 0; k < 8; k++) {
        out[outPos++] = colorPart[colBlockOff + k];
      }
      colBlockOff += 8;
    }
  }

  return out;
}

/** Converts an RGBA8 Uint8Array to packed 16-bit RGB565 Uint16Array (50% VRAM savings). */
export function encodeRgbaToRgb565(rgba: Uint8Array, width: number, height: number): Uint16Array {
  const n = width * height;
  const out = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    const off = i << 2;
    out[i] = packRgb565(rgba[off], rgba[off + 1], rgba[off + 2]);
  }
  return out;
}
