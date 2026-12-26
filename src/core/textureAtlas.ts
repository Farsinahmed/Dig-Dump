import {
  ADDRESS_CLAMP_TO_EDGE,
  ADDRESS_REPEAT,
  FILTER_LINEAR,
  FILTER_LINEAR_MIPMAP_LINEAR,
  FILTER_LINEAR_MIPMAP_NEAREST,
  GraphicsDevice,
  PIXELFORMAT_RGBA8,
  Texture,
} from 'playcanvas';

export type TextureQuality = 'high' | 'eco';

function createDeterministicRng(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  return [canvas, ctx];
}

function wrapDraw(
  size: number,
  drawFn: (ox: number, oy: number) => void,
): void {
  for (const ox of [-size, 0, size]) {
    for (const oy of [-size, 0, size]) {
      drawFn(ox, oy);
    }
  }
}

/**
 * Procedural mipmapped Texture Atlas & tileable material map bank.
 * Builds Vehicle Detail Atlas (painted panel seams/bolts/scratches/dirt, tyre treads,
 * metal track links/pistons, safety decals), Ground+Detail anti-tiling maps,
 * Rock strata, Bark, Leaf foliage, and animated Water caustics.
 */
export class ProceduralTextureBank {
  readonly vehicleAtlas: Texture;
  readonly groundBaseTex: Texture;
  readonly groundDetailTex: Texture;
  readonly rockTex: Texture;
  readonly rockNormalTex: Texture;
  readonly barkTex: Texture;
  readonly leafTex: Texture;
  readonly leafCardAtlas: Texture;
  readonly treeBillboardAtlas: Texture;
  readonly waterTex: Texture;
  readonly waterfallFoamTex: Texture;
  readonly waterfallAlphaTex: Texture;
  readonly waterfallPoolAlphaTex: Texture;

  private readonly allTextures: Texture[] = [];
  private readonly builders: Array<{ tex: Texture; paint: (size: number) => HTMLCanvasElement }> = [];

  constructor(private readonly device: GraphicsDevice, initialQuality: TextureQuality) {
    const texSize = initialQuality === 'eco' ? 256 : 512;

    this.vehicleAtlas = this.register(
      initialQuality === 'eco' ? 512 : 1024,
      initialQuality,
      (s) => this.paintVehicleAtlas(s),
    );
    this.groundBaseTex = this.register(texSize, initialQuality, (s) => this.paintGroundBase(s));
    this.groundDetailTex = this.register(Math.max(128, texSize >> 1), initialQuality, (s) =>
      this.paintGroundDetail(s),
    );
    this.rockTex = this.register(texSize, initialQuality, (s) => this.paintRock(s));
    this.rockNormalTex = this.register(Math.max(128, texSize >> 1), initialQuality, (s) =>
      this.paintRockNormal(s),
    );
    this.barkTex = this.register(texSize, initialQuality, (s) => this.paintBark(s));
    this.leafTex = this.register(texSize, initialQuality, (s) => this.paintLeaves(s));
    this.leafCardAtlas = this.register(
      texSize,
      initialQuality,
      (s) => this.paintLeafCardAtlas(s),
      ADDRESS_CLAMP_TO_EDGE,
    );
    this.treeBillboardAtlas = this.register(
      texSize,
      initialQuality,
      (s) => this.paintTreeBillboardAtlas(s),
      ADDRESS_CLAMP_TO_EDGE,
    );
    this.waterTex = this.register(Math.max(128, texSize >> 1), initialQuality, (s) =>
      this.paintWater(s),
    );
    this.waterfallFoamTex = this.register(Math.max(128, texSize >> 1), initialQuality, (s) =>
      this.paintWaterfallFoam(s),
    );
    this.waterfallAlphaTex = this.register(Math.max(128, texSize >> 1), initialQuality, (s) =>
      this.paintWaterfallAlpha(s),
    );
    this.waterfallPoolAlphaTex = this.register(
      Math.max(128, texSize >> 1),
      initialQuality,
      (s) => this.paintWaterfallPoolAlpha(s),
      ADDRESS_CLAMP_TO_EDGE,
    );
  }

  private register(
    size: number,
    quality: TextureQuality,
    paint: (s: number) => HTMLCanvasElement,
    addressMode: number = ADDRESS_REPEAT,
  ): Texture {
    const canvas = paint(size);
    const tex = new Texture(this.device, {
      width: size,
      height: size,
      format: PIXELFORMAT_RGBA8,
      mipmaps: true,
      minFilter: quality === 'eco' ? FILTER_LINEAR_MIPMAP_NEAREST : FILTER_LINEAR_MIPMAP_LINEAR,
      magFilter: FILTER_LINEAR,
      addressU: addressMode,
      addressV: addressMode,
      anisotropy: quality === 'eco' ? 1 : 4,
      flipY: false,
      levels: [canvas],
    });
    tex.upload();
    this.allTextures.push(tex);
    this.builders.push({ tex, paint });
    return tex;
  }

  setQuality(quality: TextureQuality): void {
    const baseSize = quality === 'eco' ? 256 : 512;
    for (let i = 0; i < this.builders.length; i++) {
      const { tex, paint } = this.builders[i];
      const isCompact =
        tex === this.groundDetailTex ||
        tex === this.waterTex ||
        tex === this.waterfallFoamTex ||
        tex === this.waterfallAlphaTex ||
        tex === this.waterfallPoolAlphaTex ||
        tex === this.rockNormalTex;
      const targetSize =
        tex === this.vehicleAtlas
          ? quality === 'eco'
            ? 512
            : 1024
          : isCompact
            ? Math.max(128, baseSize >> 1)
            : baseSize;
      tex.minFilter = quality === 'eco' ? FILTER_LINEAR_MIPMAP_NEAREST : FILTER_LINEAR_MIPMAP_LINEAR;
      tex.anisotropy = quality === 'eco' ? 1 : 4;
      const canvas = paint(targetSize);
      tex.resize(targetSize, targetSize);
      tex.setSource(canvas);
      tex.upload();
    }
  }

  /**
   * 2x2 Vehicle Atlas (`flipY: false`, vertex color neutral white multiplier):
   * - `(0, 0)` Painted metal: panel lines, corner bolts, scratches, edge highlights, lower dirt grime
   * - `(1, 0)` Rubber tyre tread & track pads: chunky chevron lugs + dust-tinted grooves
   * - `(0, 1)` Metal tracks & hydraulic pistons: brushed steel plates, bolts & ribbed rings
   * - `(1, 1)` Decals & safety trim: clean diagonal warning stripes & louver slats
   */
  private paintVehicleAtlas(size: number): HTMLCanvasElement {
    const [canvas, ctx] = makeCanvas(size);
    const half = size * 0.5;
    const rng = createDeterministicRng(1337);

    // Tile (0, 0): Painted Metal Panel (light neutral near-white so vertex colors stay vivid!)
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, half, half);
    ctx.clip();
    ctx.fillStyle = '#F7F7F7';
    ctx.fillRect(0, 0, half, half);

    // Subtle brushed steel grain
    for (let i = 0; i < 90; i++) {
      const y = rng() * half;
      const a = 0.02 + rng() * 0.03;
      ctx.fillStyle = rng() > 0.5 ? `rgba(255,255,255,${a})` : `rgba(30,25,22,${a})`;
      ctx.fillRect(0, y, half, Math.max(1, size / 256));
    }
    // Panel seam lines & bright edge wear
    const pad = Math.max(4, half * 0.06);
    ctx.strokeStyle = 'rgba(42, 34, 30, 0.34)';
    ctx.lineWidth = Math.max(2, size / 160);
    ctx.strokeRect(pad, pad, half - pad * 2, half - pad * 2);
    ctx.beginPath();
    ctx.moveTo(pad, half * 0.5);
    ctx.lineTo(half - pad, half * 0.5);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.6)';
    ctx.lineWidth = Math.max(1.2, size / 260);
    ctx.strokeRect(pad + 2, pad + 2, half - (pad + 2) * 2, half - (pad + 2) * 2);

    // Corner hex bolts / rivets
    const boltR = Math.max(2, size / 140);
    const boltPts = [
      [pad * 1.6, pad * 1.6],
      [half - pad * 1.6, pad * 1.6],
      [pad * 1.6, half * 0.5 - pad * 0.8],
      [half - pad * 1.6, half * 0.5 - pad * 0.8],
      [pad * 1.6, half * 0.5 + pad * 0.8],
      [half - pad * 1.6, half * 0.5 + pad * 0.8],
      [pad * 1.6, half - pad * 1.6],
      [half - pad * 1.6, half - pad * 1.6],
    ];
    for (const [bx, by] of boltPts) {
      ctx.fillStyle = 'rgba(40, 35, 32, 0.45)';
      ctx.beginPath();
      ctx.arc(bx, by, boltR, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.65)';
      ctx.beginPath();
      ctx.arc(bx - boltR * 0.25, by - boltR * 0.25, boltR * 0.45, 0, Math.PI * 2);
      ctx.fill();
    }

    // Chipped paint edge wear + scratches + lower mud splatters
    ctx.fillStyle = 'rgba(205, 214, 222, 0.58)';
    for (let i = 0; i < 18; i++) {
      const ex = pad + rng() * (half - pad * 2.5);
      const ey = rng() > 0.5 ? pad : half - pad;
      ctx.fillRect(ex, ey - size / 360, size / 75, size / 240);
    }

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.54)';
    ctx.lineWidth = Math.max(1.2, size / 300);
    for (let i = 0; i < 18; i++) {
      const sx = pad + rng() * (half - pad * 3);
      const sy = pad + rng() * (half - pad * 2);
      const len = half * (0.04 + rng() * 0.09);
      const ang = (rng() - 0.5) * 0.9;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx + Math.cos(ang) * len, sy + Math.sin(ang) * len);
      ctx.stroke();
    }

    // Rich lower forest mud & soil splash
    for (let i = 0; i < 95; i++) {
      const dx = rng() * half;
      const dy = half * (0.64 + rng() * 0.36);
      const r = (1.8 + rng() * 5.5) * (size / 512);
      ctx.fillStyle = `rgba(112, 68, 36, ${0.15 + rng() * 0.25})`;
      ctx.beginPath();
      ctx.arc(dx, dy, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Tile (1, 0): Chunky Rubber Tyre Tread / Track Grip
    ctx.save();
    ctx.beginPath();
    ctx.rect(half, 0, half, half);
    ctx.clip();
    ctx.fillStyle = '#D4CFC8'; // slightly dusty groove so #222222 vertex tint shows lug relief
    ctx.fillRect(half, 0, half, half);
    const treadRows = 8;
    const rowH = half / treadRows;
    for (let rIdx = 0; rIdx < treadRows; rIdx++) {
      const y = rIdx * rowH;
      ctx.fillStyle = '#8C8984';
      // Left and right offset chevron lugs
      ctx.fillRect(half + half * 0.08, y + rowH * 0.14, half * 0.36, rowH * 0.58);
      ctx.fillRect(half + half * 0.56, y + rowH * 0.32, half * 0.36, rowH * 0.58);
      ctx.fillStyle = '#EFEBE4';
      ctx.fillRect(half + half * 0.46, y, half * 0.08, rowH);
    }
    ctx.restore();

    // Tile (0, 1): Metal Track Links & Pistons
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, half, half, half);
    ctx.clip();
    ctx.fillStyle = '#E8EAED';
    ctx.fillRect(0, half, half, half);
    const linkRows = 6;
    const linkH = half / linkRows;
    for (let rIdx = 0; rIdx < linkRows; rIdx++) {
      const y = half + rIdx * linkH;
      ctx.fillStyle = rIdx % 2 === 0 ? '#FFFFFF' : '#D6DBE0';
      ctx.fillRect(0, y + 2, half, linkH - 4);
      ctx.fillStyle = 'rgba(40, 46, 52, 0.35)';
      ctx.fillRect(0, y, half, Math.max(2, linkH * 0.12));
      ctx.fillRect(half * 0.18, y + linkH * 0.3, half * 0.1, linkH * 0.35);
      ctx.fillRect(half * 0.72, y + linkH * 0.3, half * 0.1, linkH * 0.35);
    }
    ctx.restore();

    // Tile (1, 1): Safety Hazard Decal / Grille Stripes
    ctx.save();
    ctx.beginPath();
    ctx.rect(half, half, half, half);
    ctx.clip();
    ctx.fillStyle = '#F6F4EF';
    ctx.fillRect(half, half, half, half);
    ctx.fillStyle = '#FFB72B';
    ctx.fillRect(half, half + half * 0.7, half, half * 0.24);
    ctx.fillStyle = '#2A2624';
    for (let x = -half; x < half * 2; x += half * 0.18) {
      ctx.beginPath();
      ctx.moveTo(half + x, half + half * 0.7);
      ctx.lineTo(half + x + half * 0.09, half + half * 0.7);
      ctx.lineTo(half + x + half * 0.01, half + half * 0.94);
      ctx.lineTo(half + x - half * 0.08, half + half * 0.94);
      ctx.closePath();
      ctx.fill();
    }
    // Engine louver slats above stripe
    ctx.fillStyle = 'rgba(35, 30, 28, 0.42)';
    for (let i = 0; i < 6; i++) {
      ctx.fillRect(half + half * 0.12, half + half * (0.12 + i * 0.09), half * 0.76, half * 0.045);
    }
    ctx.restore();

    return canvas;
  }

  private paintGroundBase(size: number): HTMLCanvasElement {
    const [canvas, ctx] = makeCanvas(size);
    const rng = createDeterministicRng(4242);

    ctx.fillStyle = '#FAFAFA';
    ctx.fillRect(0, 0, size, size);

    // Subtle organic multi-frequency soil mottling + wind ripples (no grid seams)
    for (let i = 0; i < 240; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const r = (0.04 + rng() * 0.12) * size;
      const tone = rng() > 0.45 ? 'rgba(255, 255, 255, 0.08)' : 'rgba(195, 140, 105, 0.075)';
      wrapDraw(size, (ox, oy) => {
        ctx.fillStyle = tone;
        ctx.beginPath();
        ctx.arc(x + ox, y + oy, r, 0, Math.PI * 2);
        ctx.fill();
      });
    }

    // Fine pebble & soil grain
    for (let i = 0; i < 700; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const r = Math.max(0.8, rng() * 2.2 * (size / 512));
      ctx.fillStyle = rng() > 0.5 ? 'rgba(255,245,230,0.22)' : 'rgba(155,105,70,0.16)';
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    return canvas;
  }

  private paintGroundDetail(size: number): HTMLCanvasElement {
    const [canvas, ctx] = makeCanvas(size);
    const rng = createDeterministicRng(9001);

    ctx.fillStyle = '#F2F2F2';
    ctx.fillRect(0, 0, size, size);

    for (let i = 0; i < 420; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const rx = (1.2 + rng() * 3.8) * (size / 256);
      const ry = (0.9 + rng() * 2.4) * (size / 256);
      const ang = rng() * Math.PI;
      const dark = rng() > 0.4;
      wrapDraw(size, (ox, oy) => {
        ctx.save();
        ctx.translate(x + ox, y + oy);
        ctx.rotate(ang);
        ctx.fillStyle = dark ? 'rgba(158, 122, 92, 0.16)' : 'rgba(255, 255, 255, 0.24)';
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      });
    }
    return canvas;
  }

  private paintRock(size: number): HTMLCanvasElement {
    const [canvas, ctx] = makeCanvas(size);
    const rng = createDeterministicRng(5150);

    // Cool neutral granite stone base so stone vertex colors (#A7A8A6/#7D7F80/#55585B) stay crisp grey
    ctx.fillStyle = '#E0E1DF';
    ctx.fillRect(0, 0, size, size);

    // Irregular angular mineral patches & multi-angle fractured rock cells (zero horizontal marble lines!)
    for (let i = 0; i < 64; i++) {
      const cx = rng() * size;
      const cy = rng() * size;
      const rad = (0.06 + rng() * 0.14) * size;
      const ang = rng() * Math.PI * 2;
      const sides = 5 + Math.floor(rng() * 3);
      const tone =
        rng() > 0.55
          ? 'rgba(255,255,255,0.16)'
          : rng() > 0.25
            ? 'rgba(84,88,92,0.17)'
            : 'rgba(54,57,61,0.22)';
      wrapDraw(size, (ox, oy) => {
        ctx.fillStyle = tone;
        ctx.beginPath();
        for (let k = 0; k < sides; k++) {
          const a = ang + (k / sides) * Math.PI * 2;
          const rr = rad * (0.62 + (((k * 37 + i) % 10) / 10) * 0.55);
          const px = cx + ox + Math.cos(a) * rr;
          const py = cy + oy + Math.sin(a) * rr;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
      });
    }

    // Deep branching irregular cracks in random directions + brighter chipped edge highlight alongside
    for (let i = 0; i < 34; i++) {
      const sx = rng() * size;
      const sy = rng() * size;
      const baseAng = rng() * Math.PI * 2;
      const segs = 3 + Math.floor(rng() * 3);
      const pts: Array<[number, number]> = [[sx, sy]];
      let cx = sx;
      let cy = sy;
      let ang = baseAng;
      for (let s = 0; s < segs; s++) {
        ang += (rng() - 0.5) * 1.1;
        const stepLen = (0.04 + rng() * 0.085) * size;
        cx += Math.cos(ang) * stepLen;
        cy += Math.sin(ang) * stepLen;
        pts.push([cx, cy]);
      }

      wrapDraw(size, (ox, oy) => {
        ctx.strokeStyle = 'rgba(24, 26, 29, 0.58)';
        ctx.lineWidth = Math.max(1.4, size / 145);
        ctx.beginPath();
        ctx.moveTo(pts[0][0] + ox, pts[0][1] + oy);
        for (let k = 1; k < pts.length; k++) {
          ctx.lineTo(pts[k][0] + ox, pts[k][1] + oy);
        }
        ctx.stroke();

        // Subtle sunlit fracture rim beside deep crack
        ctx.strokeStyle = 'rgba(245, 246, 244, 0.24)';
        ctx.lineWidth = Math.max(0.8, size / 240);
        ctx.beginPath();
        ctx.moveTo(pts[0][0] + ox + 1.5, pts[0][1] + oy - 1.2);
        for (let k = 1; k < pts.length; k++) {
          ctx.lineTo(pts[k][0] + ox + 1.5, pts[k][1] + oy - 1.2);
        }
        ctx.stroke();
      });
    }

    // Organic mineral cloudy strata & broad slate patches (no repeating grid dots)
    for (let i = 0; i < 42; i++) {
      const gx = rng() * size;
      const gy = rng() * size;
      const rx = (0.09 + rng() * 0.16) * size;
      const ry = (0.04 + rng() * 0.09) * size;
      const ang = (rng() - 0.5) * 0.85;
      wrapDraw(size, (ox, oy) => {
        ctx.save();
        ctx.translate(gx + ox, gy + oy);
        ctx.rotate(ang);
        const grd = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
        const dark = rng() > 0.45;
        grd.addColorStop(0, dark ? 'rgba(66,70,74,0.14)' : 'rgba(255,255,255,0.13)');
        grd.addColorStop(1, 'rgba(128,128,128,0)');
        ctx.fillStyle = grd;
        ctx.scale(1, ry / rx);
        ctx.beginPath();
        ctx.arc(0, 0, rx, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      });
    }

    return canvas;
  }

  private paintRockNormal(size: number): HTMLCanvasElement {
    const [canvas, ctx] = makeCanvas(size);
    const rng = createDeterministicRng(5190);
    ctx.fillStyle = 'rgb(128, 128, 255)';
    ctx.fillRect(0, 0, size, size);

    // Organic polygonal cleaved stone facets (zero square boxes)
    for (let i = 0; i < 44; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const rad = (0.06 + rng() * 0.12) * size;
      const ang = rng() * Math.PI * 2;
      const sides = 5 + Math.floor(rng() * 3);
      const nr = Math.round(98 + rng() * 60);
      const ng = Math.round(98 + rng() * 60);
      wrapDraw(size, (ox, oy) => {
        ctx.fillStyle = `rgba(${nr}, ${ng}, 232, 0.42)`;
        ctx.beginPath();
        for (let k = 0; k < sides; k++) {
          const a = ang + (k / sides) * Math.PI * 2;
          const rr = rad * (0.65 + (((k * 29 + i) % 10) / 10) * 0.5);
          const px = x + ox + Math.cos(a) * rr;
          const py = y + oy + Math.sin(a) * rr;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
      });
    }
    ctx.strokeStyle = 'rgb(74, 102, 198)';
    ctx.lineWidth = Math.max(1.8, size / 110);
    for (let i = 0; i < 28; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const ang = rng() * Math.PI * 2;
      const len = (0.07 + rng() * 0.14) * size;
      wrapDraw(size, (ox, oy) => {
        ctx.beginPath();
        ctx.moveTo(x + ox, y + oy);
        ctx.lineTo(
          x + ox + Math.cos(ang) * len * 0.55,
          y + oy + Math.sin(ang) * len * 0.55,
        );
        ctx.lineTo(
          x + ox + Math.cos(ang + 0.45) * len,
          y + oy + Math.sin(ang + 0.45) * len,
        );
        ctx.stroke();
      });
    }
    return canvas;
  }

  private paintBark(size: number): HTMLCanvasElement {
    const [canvas, ctx] = makeCanvas(size);
    const rng = createDeterministicRng(7711);

    ctx.fillStyle = '#E6DCD2';
    ctx.fillRect(0, 0, size, size);

    for (let x = 0; x < size; x += Math.max(3, size / 32)) {
      ctx.fillStyle = rng() > 0.5 ? 'rgba(84, 52, 34, 0.28)' : 'rgba(255, 248, 240, 0.16)';
      const w = (1.5 + rng() * 3.5) * (size / 256);
      ctx.fillRect(x, 0, w, size);
    }

    for (let i = 0; i < 14; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const r = (4 + rng() * 7) * (size / 256);
      wrapDraw(size, (ox, oy) => {
        ctx.strokeStyle = 'rgba(70, 42, 26, 0.35)';
        ctx.lineWidth = Math.max(1.5, size / 180);
        ctx.beginPath();
        ctx.ellipse(x + ox, y + oy, r * 0.7, r * 1.4, 0, 0, Math.PI * 2);
        ctx.stroke();
      });
    }
    return canvas;
  }

  private paintLeaves(size: number): HTMLCanvasElement {
    const [canvas, ctx] = makeCanvas(size);
    const rng = createDeterministicRng(8822);

    ctx.fillStyle = '#EDF4E1';
    ctx.fillRect(0, 0, size, size);

    for (let i = 0; i < 140; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const rx = (6 + rng() * 11) * (size / 256);
      const ry = (3.5 + rng() * 6) * (size / 256);
      const ang = rng() * Math.PI * 2;
      const shade =
        rng() > 0.6
          ? 'rgba(255, 255, 225, 0.32)'
          : rng() > 0.3
            ? 'rgba(130, 165, 92, 0.28)'
            : 'rgba(84, 118, 56, 0.26)';
      wrapDraw(size, (ox, oy) => {
        ctx.save();
        ctx.translate(x + ox, y + oy);
        ctx.rotate(ang);
        ctx.fillStyle = shade;
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      });
    }
    return canvas;
  }

  private paintLeafCardAtlas(size: number): HTMLCanvasElement {
    const [canvas, ctx] = makeCanvas(size);
    const rng = createDeterministicRng(4049);
    const half = size * 0.5;
    ctx.clearRect(0, 0, size, size);

    // Tile (0,0): Scots Pine needle sprigs radiating along fine twigs (alpha cutout)
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, half, half);
    ctx.clip();
    const drawTwigSprig = (cx: number, cy: number, ang: number, len: number) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(ang);
      ctx.strokeStyle = '#6E4C2E';
      ctx.lineWidth = Math.max(2, size / 135);
      ctx.beginPath();
      ctx.moveTo(0, len * 0.45);
      ctx.lineTo(0, -len * 0.5);
      ctx.stroke();
      const needleCount = 26;
      for (let i = 0; i < needleCount; i++) {
        const y = len * (0.4 - (i / needleCount) * 0.9);
        const side = i % 2 === 0 ? -1 : 1;
        const spread = (0.38 + rng() * 0.52) * side;
        const nLen = len * (0.28 + rng() * 0.24);
        ctx.strokeStyle = rng() > 0.45 ? '#DCF2CC' : '#B8DE9E';
        ctx.lineWidth = Math.max(1.8, size / 120);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(Math.sin(spread) * nLen, y - Math.cos(spread) * nLen);
        ctx.stroke();
      }
      ctx.restore();
    };
    drawTwigSprig(half * 0.5, half * 0.55, 0, half * 0.72);
    drawTwigSprig(half * 0.34, half * 0.56, -0.58, half * 0.56);
    drawTwigSprig(half * 0.66, half * 0.56, 0.58, half * 0.56);
    ctx.restore();

    // Tile (1,0): Broadleaf Oak lobed leaf cluster (alpha cutout)
    ctx.save();
    ctx.beginPath();
    ctx.rect(half, 0, half, half);
    ctx.clip();
    const drawLeaf = (
      lx: number,
      ly: number,
      ang: number,
      lw: number,
      lh: number,
      fill: string,
      vein: string,
    ) => {
      ctx.save();
      ctx.translate(lx, ly);
      ctx.rotate(ang);
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.moveTo(0, lh * 0.5);
      ctx.bezierCurveTo(-lw * 0.7, lh * 0.22, -lw * 0.6, -lh * 0.28, 0, -lh * 0.5);
      ctx.bezierCurveTo(lw * 0.6, -lh * 0.28, lw * 0.7, lh * 0.22, 0, lh * 0.5);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = vein;
      ctx.lineWidth = Math.max(1.2, size / 240);
      ctx.beginPath();
      ctx.moveTo(0, lh * 0.44);
      ctx.lineTo(0, -lh * 0.38);
      ctx.stroke();
      ctx.restore();
    };
    const oakCx = half * 1.5;
    const oakCy = half * 0.5;
    const oakAngles = [-1.4, -0.8, -0.25, 0.3, 0.85, 1.45, -2.1, 2.15, 0.0];
    for (let i = 0; i < oakAngles.length; i++) {
      const a = oakAngles[i];
      const r = i === 8 ? 0 : half * (0.17 + (i % 2) * 0.05);
      drawLeaf(
        oakCx + Math.sin(a) * r,
        oakCy - Math.cos(a) * r,
        a * 0.85,
        half * 0.22,
        half * 0.36,
        i % 3 === 0 ? '#E8F6D5' : i % 2 === 0 ? '#D4ECC0' : '#BDDCA5',
        'rgba(88, 130, 62, 0.55)',
      );
    }
    ctx.restore();

    // Tile (0,1): Silver Birch delicate serrated clusters (alpha cutout)
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, half, half, half);
    ctx.clip();
    const bCx = half * 0.5;
    const bCy = half * 1.5;
    ctx.strokeStyle = '#6D5D4E';
    ctx.lineWidth = Math.max(1.4, size / 210);
    for (let i = 0; i < 11; i++) {
      const a = (i / 11) * Math.PI * 2 + (rng() - 0.5) * 0.3;
      const dist = half * (0.12 + rng() * 0.19);
      const px = bCx + Math.cos(a) * dist;
      const py = bCy + Math.sin(a) * dist;
      ctx.beginPath();
      ctx.moveTo(bCx, bCy + half * 0.06);
      ctx.lineTo(px, py);
      ctx.stroke();
      drawLeaf(
        px,
        py,
        a + Math.PI * 0.5,
        half * 0.14,
        half * 0.22,
        i % 2 === 0 ? '#F2FAD8' : '#DCF0B4',
        'rgba(105, 138, 62, 0.45)',
      );
    }
    ctx.restore();

    // Tile (1,1): Opaque seamless vertical Bark for unified 1-draw-call fractal tree instancing
    ctx.save();
    ctx.beginPath();
    ctx.rect(half, half, half, half);
    ctx.clip();
    ctx.fillStyle = '#E6DCD2';
    ctx.fillRect(half, half, half, half);
    for (let x = half; x < size; x += Math.max(2, size / 48)) {
      ctx.fillStyle = rng() > 0.45 ? 'rgba(72, 44, 28, 0.34)' : 'rgba(255, 248, 238, 0.2)';
      const w = (1.2 + rng() * 2.8) * (size / 512);
      ctx.fillRect(x, half, w, half);
    }
    for (let i = 0; i < 16; i++) {
      const kx = half + 10 + rng() * (half - 20);
      const ky = half + 10 + rng() * (half - 20);
      const kr = (3 + rng() * 5.5) * (size / 512);
      ctx.strokeStyle = 'rgba(56, 34, 22, 0.38)';
      ctx.lineWidth = Math.max(1.2, size / 240);
      ctx.beginPath();
      ctx.ellipse(kx, ky, kr * 0.65, kr * 1.4, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    return canvas;
  }

  private paintTreeBillboardAtlas(size: number): HTMLCanvasElement {
    const [canvas, ctx] = makeCanvas(size);
    const rng = createDeterministicRng(5103);
    ctx.clearRect(0, 0, size, size);
    const colW = size / 3;

    const drawMiniBranch = (x1: number, y1: number, x2: number, y2: number, w: number, col: string) => {
      ctx.strokeStyle = col;
      ctx.lineWidth = Math.max(1.5, w);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    };

    // Col 0: Pine tree billboard
    const px = colW * 0.5;
    drawMiniBranch(px, size * 0.96, px, size * 0.16, size * 0.032, '#5F3D24');
    for (let t = 0; t < 8; t++) {
      const y = size * (0.2 + t * 0.078);
      const span = colW * (0.14 + t * 0.042);
      drawMiniBranch(px, y, px - span * 0.7, y + size * 0.04, size * 0.012, '#5F3D24');
      drawMiniBranch(px, y, px + span * 0.7, y + size * 0.04, size * 0.012, '#5F3D24');
      for (let b = 0; b < 9; b++) {
        const bx = px + (rng() - 0.5) * span * 1.5;
        const by = y + (rng() - 0.3) * size * 0.07;
        ctx.fillStyle = b % 3 === 0 ? '#4B9E44' : b % 2 === 0 ? '#368438' : '#26692B';
        ctx.beginPath();
        ctx.ellipse(bx, by, colW * 0.12, size * 0.045, (rng() - 0.5) * 0.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Col 1: Broadleaf Oak billboard
    const ox = colW * 1.5;
    drawMiniBranch(ox, size * 0.96, ox, size * 0.44, size * 0.044, '#6A472C');
    drawMiniBranch(ox, size * 0.55, ox - colW * 0.24, size * 0.34, size * 0.022, '#6A472C');
    drawMiniBranch(ox, size * 0.52, ox + colW * 0.24, size * 0.33, size * 0.022, '#6A472C');
    for (let b = 0; b < 26; b++) {
      const a = rng() * Math.PI * 2;
      const r = Math.sqrt(rng()) * colW * 0.36;
      ctx.fillStyle = b % 3 === 0 ? '#68BA49' : b % 2 === 0 ? '#4C9E3B' : '#377E2D';
      ctx.beginPath();
      ctx.arc(ox + Math.cos(a) * r, size * 0.36 + Math.sin(a) * size * 0.21, colW * 0.13, 0, Math.PI * 2);
      ctx.fill();
    }

    // Col 2: Birch billboard
    const bx = colW * 2.5;
    drawMiniBranch(bx, size * 0.96, bx - colW * 0.03, size * 0.38, size * 0.026, '#EAE3D6');
    drawMiniBranch(bx - colW * 0.02, size * 0.54, bx - colW * 0.19, size * 0.3, size * 0.015, '#EAE3D6');
    drawMiniBranch(bx - colW * 0.01, size * 0.5, bx + colW * 0.19, size * 0.28, size * 0.015, '#EAE3D6');
    for (let b = 0; b < 22; b++) {
      const a = rng() * Math.PI * 2;
      const r = Math.sqrt(rng()) * colW * 0.29;
      ctx.fillStyle = b % 3 === 0 ? '#9BD652' : b % 2 === 0 ? '#7EC043' : '#63A336';
      ctx.beginPath();
      ctx.arc(bx + Math.cos(a) * r, size * 0.32 + Math.sin(a) * size * 0.22, colW * 0.11, 0, Math.PI * 2);
      ctx.fill();
    }

    return canvas;
  }

  private paintWater(size: number): HTMLCanvasElement {
    const [canvas, ctx] = makeCanvas(size);
    const rng = createDeterministicRng(31415);

    ctx.fillStyle = '#5CCFEF';
    ctx.fillRect(0, 0, size, size);

    // Sunlit stylized caustic cells & stream ripples
    for (let i = 0; i < 48; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const r = (8 + rng() * 16) * (size / 256);
      wrapDraw(size, (ox, oy) => {
        ctx.strokeStyle = 'rgba(235, 252, 255, 0.42)';
        ctx.lineWidth = Math.max(2, size / 96);
        ctx.beginPath();
        ctx.ellipse(x + ox, y + oy, r * 1.4, r * 0.72, 0.35, 0, Math.PI * 2);
        ctx.stroke();
      });
    }
    return canvas;
  }

  private paintWaterfallFoam(size: number): HTMLCanvasElement {
    const [canvas, ctx] = makeCanvas(size);
    const rng = createDeterministicRng(9917);

    // Translucent aqua base with fast vertical aerated white-water streaks & lacy broken edges
    ctx.fillStyle = 'rgba(130, 232, 255, 0.42)';
    ctx.fillRect(0, 0, size, size);

    for (let i = 0; i < 85; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const w = (2.2 + rng() * 6.5) * (size / 256);
      const h = (18 + rng() * 58) * (size / 256);
      const alpha = 0.35 + rng() * 0.55;
      wrapDraw(size, (ox, oy) => {
        const grad = ctx.createLinearGradient(0, y + oy, 0, y + oy + h);
        grad.addColorStop(0, 'rgba(255,255,255,0)');
        grad.addColorStop(0.25, `rgba(248,254,255,${alpha.toFixed(2)})`);
        grad.addColorStop(0.75, `rgba(232,251,255,${alpha.toFixed(2)})`);
        grad.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = grad;
        ctx.fillRect(x + ox, y + oy, w, h);
      });
    }

    // Churning bright white splash droplets & frothy break lines
    for (let i = 0; i < 95; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const rx = (2.5 + rng() * 6) * (size / 256);
      const ry = (4 + rng() * 12) * (size / 256);
      wrapDraw(size, (ox, oy) => {
        ctx.fillStyle = `rgba(255, 255, 255, ${(0.4 + rng() * 0.45).toFixed(2)})`;
        ctx.beginPath();
        ctx.ellipse(x + ox, y + oy, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
      });
    }
    return canvas;
  }

  /**
   * Seamless vertical opacity mask with softly feathered, ragged left/right strand edges
   * and organic aerated gaps so waterfall curtains never show hard polygonal borders.
   */
  private paintWaterfallAlpha(size: number): HTMLCanvasElement {
    const [canvas, ctx] = makeCanvas(size);
    const img = ctx.createImageData(size, size);
    const data = img.data;

    for (let y = 0; y < size; y++) {
      const v = (y / size) * Math.PI * 2;
      const edgeNoiseL = 0.08 + 0.045 * Math.sin(v * 3 + 0.4) + 0.025 * Math.cos(v * 7 - 0.9);
      const edgeNoiseR = 0.92 - 0.045 * Math.sin(v * 4 - 1.1) - 0.025 * Math.cos(v * 6 + 0.7);
      for (let x = 0; x < size; x++) {
        const u = x / (size - 1);
        const fadeL = Math.max(0, Math.min(1, (u - edgeNoiseL) / 0.16));
        const fadeR = Math.max(0, Math.min(1, (edgeNoiseR - u) / 0.16));
        const sFade = fadeL * fadeL * (3 - 2 * fadeL) * (fadeR * fadeR * (3 - 2 * fadeR));

        // Vertical water filaments / wispy breakup
        const fil1 = Math.sin(u * 28 + Math.sin(v * 2) * 1.6 + v * 2);
        const fil2 = Math.cos(u * 52 - v * 3 + 1.2);
        const streak = 0.74 + 0.16 * fil1 + 0.1 * fil2;
        const val = Math.round(Math.max(0, Math.min(1, sFade * streak)) * 255);
        const idx = (y * size + x) * 4;
        data[idx] = val;
        data[idx + 1] = val;
        data[idx + 2] = val;
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  /**
   * Radial splash/foam opacity mask with frothy center and feathered ragged outer tendrils.
   */
  private paintWaterfallPoolAlpha(size: number): HTMLCanvasElement {
    const [canvas, ctx] = makeCanvas(size);
    const img = ctx.createImageData(size, size);
    const data = img.data;
    const half = size * 0.5;

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const nx = (x - half) / half;
        const ny = (y - half) / half;
        const r = Math.hypot(nx, ny);
        const ang = Math.atan2(ny, nx);
        const lobe =
          0.11 * Math.sin(ang * 5 + 0.6) +
          0.07 * Math.cos(ang * 9 - 0.8) +
          0.04 * Math.sin(r * 14 + ang * 3);
        const normR = r - lobe * (0.4 + r * 0.6);
        const radial = 1 - Math.max(0, Math.min(1, (normR - 0.18) / 0.76));
        const smooth = radial * radial * (3 - 2 * radial);
        const froth = 0.82 + 0.18 * Math.sin(ang * 13 + r * 12);
        const val = r >= 0.99 ? 0 : Math.round(Math.max(0, Math.min(1, smooth * froth)) * 255);
        const idx = (y * size + x) * 4;
        data[idx] = val;
        data[idx + 1] = val;
        data[idx + 2] = val;
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  destroy(): void {
    for (const tex of this.allTextures) {
      tex.destroy();
    }
    this.allTextures.length = 0;
  }
}
