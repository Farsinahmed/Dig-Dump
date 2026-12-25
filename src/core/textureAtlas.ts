import {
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
  readonly waterTex: Texture;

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
    this.waterTex = this.register(Math.max(128, texSize >> 1), initialQuality, (s) =>
      this.paintWater(s),
    );
  }

  private register(
    size: number,
    quality: TextureQuality,
    paint: (s: number) => HTMLCanvasElement,
  ): Texture {
    const canvas = paint(size);
    const tex = new Texture(this.device, {
      width: size,
      height: size,
      format: PIXELFORMAT_RGBA8,
      mipmaps: true,
      minFilter: quality === 'eco' ? FILTER_LINEAR_MIPMAP_NEAREST : FILTER_LINEAR_MIPMAP_LINEAR,
      magFilter: FILTER_LINEAR,
      addressU: ADDRESS_REPEAT,
      addressV: ADDRESS_REPEAT,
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
        tex === this.groundDetailTex || tex === this.waterTex || tex === this.rockNormalTex;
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
    ctx.fillStyle = '#E6E7E5';
    ctx.fillRect(0, 0, size, size);

    // Horizontal fractured bedding strata
    for (let y = 0; y < size; y += Math.max(4, size / 22)) {
      const shade = rng() > 0.5 ? 'rgba(255,255,255,0.2)' : 'rgba(62,65,70,0.18)';
      ctx.fillStyle = shade;
      ctx.beginPath();
      ctx.moveTo(0, y);
      const amp = size * 0.018;
      for (let x = 0; x <= size; x += size / 8) {
        ctx.lineTo(x, y + Math.sin((x / size) * Math.PI * 2 + y * 0.14) * amp);
      }
      ctx.lineTo(size, y + size / 18);
      ctx.lineTo(0, y + size / 18);
      ctx.closePath();
      ctx.fill();
    }

    // Dark mineral cracks & chipped flecks
    ctx.strokeStyle = 'rgba(34, 37, 42, 0.42)';
    ctx.lineWidth = Math.max(1.2, size / 210);
    for (let i = 0; i < 24; i++) {
      const x = rng() * size;
      const y = rng() * size;
      wrapDraw(size, (ox, oy) => {
        ctx.beginPath();
        ctx.moveTo(x + ox, y + oy);
        const mx = x + ox + (rng() - 0.5) * size * 0.12;
        const my = y + oy + (0.04 + rng() * 0.1) * size;
        ctx.lineTo(mx, my);
        ctx.lineTo(mx + (rng() - 0.5) * size * 0.14, my + (0.03 + rng() * 0.09) * size);
        ctx.stroke();
      });
    }

    for (let i = 0; i < 90; i++) {
      const fx = rng() * size;
      const fy = rng() * size;
      const r = (1.4 + rng() * 3.2) * (size / 256);
      ctx.fillStyle = rng() > 0.45 ? 'rgba(46,49,54,0.22)' : 'rgba(255,255,255,0.22)';
      ctx.fillRect(fx, fy, r, r * 0.8);
    }

    return canvas;
  }

  private paintRockNormal(size: number): HTMLCanvasElement {
    const [canvas, ctx] = makeCanvas(size);
    const rng = createDeterministicRng(5190);
    // Flat tangent-space neutral normal (128, 128, 255)
    ctx.fillStyle = 'rgb(128, 128, 255)';
    ctx.fillRect(0, 0, size, size);

    // Chiseled ridge facets & crack grooves encoded into RG normal offsets
    for (let i = 0; i < 36; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const w = (10 + rng() * 28) * (size / 256);
      const h = (5 + rng() * 16) * (size / 256);
      const nr = Math.round(100 + rng() * 56);
      const ng = Math.round(100 + rng() * 56);
      wrapDraw(size, (ox, oy) => {
        ctx.fillStyle = `rgb(${nr}, ${ng}, 235)`;
        ctx.fillRect(x + ox, y + oy, w, h);
      });
    }
    ctx.strokeStyle = 'rgb(88, 118, 210)';
    ctx.lineWidth = Math.max(1.5, size / 128);
    for (let i = 0; i < 18; i++) {
      const x = rng() * size;
      const y = rng() * size;
      wrapDraw(size, (ox, oy) => {
        ctx.beginPath();
        ctx.moveTo(x + ox, y + oy);
        ctx.lineTo(x + ox + (rng() - 0.5) * size * 0.16, y + oy + size * 0.14);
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

  destroy(): void {
    for (const tex of this.allTextures) {
      tex.destroy();
    }
    this.allTextures.length = 0;
  }
}
