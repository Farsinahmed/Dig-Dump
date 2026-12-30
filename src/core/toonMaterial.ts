import {
  BLEND_NONE,
  BLEND_NORMAL,
  Color,
  CULLFACE_FRONT,
  DETAILMODE_MUL,
  SEMANTIC_POSITION,
  SHADERLANGUAGE_GLSL,
  ShaderMaterial,
  StandardMaterial,
  Texture,
  Vec2,
  Vec3,
} from 'playcanvas';
import { PALETTE, hexColor } from './palette';

export interface ToonMaterialOptions {
  color?: string;
  flatShading?: boolean;
  vertexColors?: boolean;
  useFog?: boolean;
  emissive?: string;
  emissiveIntensity?: number;
  diffuseMap?: Texture;
  diffuseDetailMap?: Texture;
  normalMap?: Texture;
  bumpiness?: number;
  tiling?: readonly [number, number];
  detailTiling?: readonly [number, number];
  detailOffset?: readonly [number, number];
  opacityMap?: Texture;
  opacityMapChannel?: 'r' | 'g' | 'b' | 'a';
  opacityTiling?: readonly [number, number];
  gloss?: number;
  metalness?: number;
  opacity?: number;
  depthWrite?: boolean;
  keyTag?: string;
}

const TOON_DIFFUSE_CHUNK = /* glsl */ `
float getLightDiffuse(vec3 worldNormal, vec3 viewDir, vec3 lightDirNorm) {
  float ndl = dot(normalize(worldNormal), -lightDirNorm);
  float midBand = smoothstep(-0.08, 0.04, ndl);
  float highBand = smoothstep(0.40, 0.52, ndl);
  return mix(0.06, mix(0.58, 1.0, highBand), midBand);
}
`;

/**
 * Creates and caches shared 3-step toon-shaded PlayCanvas v2 materials,
 * textured surface presets, reflective glass, glowing lamps, and chrome pistons.
 */
export class ToonMaterialFactory {
  private readonly cache = new Map<string, StandardMaterial>();
  private lastLampBrightnessMult = -1;

  getToonMaterial(options: ToonMaterialOptions = {}): StandardMaterial {
    const colorHex = options.color ?? '#FFFFFF';
    const flatShading = options.flatShading ?? false;
    const vertexColors = options.vertexColors ?? false;
    const useFog = options.useFog ?? true;
    const emissiveHex = options.emissive ?? '#000000';
    const emissiveIntensity = options.emissiveIntensity ?? 0;
    const gloss = options.gloss ?? 0.06;
    const metalness = options.metalness ?? 0;
    const opacity = options.opacity ?? 1;
    const depthWrite = options.depthWrite ?? opacity >= 0.99;
    const tilingKey = options.tiling ? options.tiling.join(',') : '1,1';
    const dTilingKey = options.detailTiling ? options.detailTiling.join(',') : '1,1';
    const tag =
      options.keyTag ??
      `${options.diffuseMap ? 'tex' : 'notex'}|${options.diffuseDetailMap ? 'det' : 'nodet'}`;

    const key = `${colorHex}|${flatShading}|${vertexColors}|${useFog}|${emissiveHex}|${emissiveIntensity}|${gloss}|${metalness}|${opacity}|${depthWrite}|${tilingKey}|${dTilingKey}|${tag}`;
    const existing = this.cache.get(key);
    if (existing) {
      return existing;
    }

    const material = new StandardMaterial();
    material.diffuse = hexColor(colorHex);
    if (metalness > 0) {
      material.useMetalness = true;
      material.metalness = metalness;
      material.gloss = gloss;
    } else if (opacity < 0.99) {
      material.useMetalness = false;
      material.specular = new Color(0.85, 0.95, 1.0);
      material.gloss = gloss;
    } else {
      material.useMetalness = false;
      material.specular = new Color(gloss > 0.25 ? 0.18 : 0, gloss > 0.25 ? 0.18 : 0, gloss > 0.25 ? 0.18 : 0);
      material.gloss = gloss;
    }

    material.useFog = useFog;
    material.flatShading = flatShading;
    material.diffuseVertexColor = vertexColors;
    material.vertexColorGamma = vertexColors;

    if (opacity < 0.99) {
      material.blendType = BLEND_NORMAL;
      material.opacity = opacity;
      material.depthWrite = depthWrite;
    }

    if (options.diffuseMap) {
      material.diffuseMap = options.diffuseMap;
      if (options.tiling) {
        material.diffuseMapTiling = new Vec2(options.tiling[0], options.tiling[1]);
      }
    }
    if (options.normalMap) {
      material.normalMap = options.normalMap;
      material.bumpiness = options.bumpiness ?? 0.65;
      if (options.tiling) {
        material.normalMapTiling = new Vec2(options.tiling[0], options.tiling[1]);
      }
    }
    if (options.diffuseDetailMap) {
      material.diffuseDetailMap = options.diffuseDetailMap;
      material.diffuseDetailMode = DETAILMODE_MUL;
      if (options.detailTiling) {
        material.diffuseDetailMapTiling = new Vec2(options.detailTiling[0], options.detailTiling[1]);
      }
      if (options.detailOffset) {
        material.diffuseDetailMapOffset = new Vec2(options.detailOffset[0], options.detailOffset[1]);
      }
    }

    if (options.opacityMap) {
      material.opacityMap = options.opacityMap;
      material.opacityMapChannel = options.opacityMapChannel ?? 'r';
      if (options.opacityTiling) {
        material.opacityMapTiling = new Vec2(options.opacityTiling[0], options.opacityTiling[1]);
      }
      material.blendType = BLEND_NORMAL;
      material.depthWrite = depthWrite;
    }

    if (emissiveIntensity > 0) {
      material.emissive = hexColor(emissiveHex);
      material.emissiveIntensity = emissiveIntensity;
    }

    const glslChunks = material.getShaderChunks(SHADERLANGUAGE_GLSL);
    glslChunks.set('lightDiffuseLambertPS', TOON_DIFFUSE_CHUNK);
    material.shaderChunksVersion = '2.25';
    material.update();

    this.cache.set(key, material);
    return material;
  }

  getReflectiveGlassMaterial(): StandardMaterial {
    return this.getToonMaterial({
      color: '#7CCBF0',
      gloss: 0.92,
      opacity: 0.42,
      depthWrite: false,
      keyTag: 'reflective-glass',
    });
  }

  getChromePistonMaterial(): StandardMaterial {
    return this.getToonMaterial({
      color: '#D5DCE2',
      metalness: 0.82,
      gloss: 0.78,
      keyTag: 'chrome-piston',
    });
  }

  getGlowingLightMaterial(colorHex = '#FFF5C8', intensity = 1.4): StandardMaterial {
    return this.getToonMaterial({
      color: colorHex,
      emissive: colorHex,
      emissiveIntensity: intensity,
      keyTag: `glow-${colorHex}`,
    });
  }

  /** Adjusts emissive intensity on all cached glowing lamps ONLY when multiplier shifts noticeably. */
  setLampBrightnessMultiplier(mult: number): void {
    if (Math.abs(mult - this.lastLampBrightnessMult) < 0.04) {
      return;
    }
    this.lastLampBrightnessMult = mult;
    for (const [k, mat] of this.cache.entries()) {
      if (k.includes('glow-')) {
        mat.emissiveIntensity = 1.15 * mult;
        mat.update();
      }
    }
  }

  /**
   * Builds the unlit gradient sky dome shader matching PlayCanvas v2 tone mapping and gamma.
   */
  createSkyDomeMaterial(sunDirection: Vec3): ShaderMaterial {
    const zenithLinear = new Color().linear(hexColor(PALETTE.skyZenith));
    const horizonLinear = new Color().linear(hexColor(PALETTE.skyHorizon));
    const warmGlowLinear = new Color().linear(hexColor(PALETTE.fogWarm));

    const material = new ShaderMaterial({
      uniqueName: 'ForestDayNightSkyDome',
      attributes: {
        aPosition: SEMANTIC_POSITION,
      },
      vertexGLSL: /* glsl */ `
        attribute vec3 aPosition;
        uniform mat4 matrix_viewProjection;
        uniform mat4 matrix_model;
        varying vec3 vLocalDir;

        void main(void) {
          vLocalDir = normalize(aPosition);
          gl_Position = matrix_viewProjection * matrix_model * vec4(aPosition, 1.0);
        }
      `,
      fragmentGLSL: /* glsl */ `
        #include "gammaPS"
        #include "tonemappingPS"

        varying vec3 vLocalDir;
        uniform vec3 uZenithColor;
        uniform vec3 uHorizonColor;
        uniform vec3 uSunGlowColor;
        uniform vec3 uSunDir;
        uniform vec3 uMoonDir;
        uniform float uStarIntensity;
        uniform float uRainDarkness;

        float skyHash(vec3 p) {
          p = fract(p * 0.3183099 + 0.1);
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }

        void main(void) {
          vec3 dir = normalize(vLocalDir);
          float elev = clamp(dir.y, 0.0, 1.0);
          float skyFactor = pow(elev, 0.55);
          vec3 sky = mix(uHorizonColor, uZenithColor, skyFactor);

          // Procedural overcast storm cloud bands during rain
          if (uRainDarkness > 0.01) {
            float cloudBand = 0.5 + 0.5 * sin(dir.x * 7.5 + dir.z * 6.2) * cos(dir.z * 9.0 - dir.x * 4.0);
            vec3 stormCol = mix(vec3(0.08, 0.10, 0.13), vec3(0.24, 0.27, 0.31), cloudBand);
            sky = mix(sky, stormCol, uRainDarkness * 0.78);
          }

          // Twinkling night stars above horizon
          if (uStarIntensity > 0.01 && elev > 0.05) {
            float cell = skyHash(floor(dir * 165.0));
            float starMask = smoothstep(0.992, 0.9985, cell) * smoothstep(0.05, 0.28, elev);
            sky += vec3(0.9, 0.95, 1.0) * (starMask * uStarIntensity * (1.0 - uRainDarkness * 0.85));
          }

          // Sun halo + crisp disc (kept tight around sun so it doesn't wash blue sky grey)
          float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
          float sunHalo = smoothstep(0.91, 0.996, sunDot) * 0.24;
          float sunDisc = smoothstep(0.997, 0.9992, sunDot) * 0.95;
          float sunFade = smoothstep(-0.08, 0.14, normalize(uSunDir).y) * (1.0 - uRainDarkness * 0.85);
          sky = mix(sky, uSunGlowColor, clamp((sunHalo + sunDisc) * sunFade, 0.0, 1.0));

          // Moonlight disc + cool halo
          float moonDot = max(dot(dir, normalize(uMoonDir)), 0.0);
          float moonHalo = smoothstep(0.92, 0.995, moonDot) * 0.18;
          float moonDisc = smoothstep(0.9982, 0.9994, moonDot) * 0.95;
          float moonFade = smoothstep(-0.05, 0.18, normalize(uMoonDir).y) * (1.0 - uRainDarkness * 0.75);
          sky += vec3(0.78, 0.88, 1.0) * ((moonHalo + moonDisc) * moonFade);

          gl_FragColor = vec4(gammaCorrectOutput(toneMap(sky)), 1.0);
        }
      `,
    });

    material.cull = CULLFACE_FRONT;
    material.depthWrite = false;
    material.blendType = BLEND_NONE;
    material.setParameter('uZenithColor', [zenithLinear.r, zenithLinear.g, zenithLinear.b]);
    material.setParameter('uHorizonColor', [horizonLinear.r, horizonLinear.g, horizonLinear.b]);
    material.setParameter('uSunGlowColor', [warmGlowLinear.r, warmGlowLinear.g, warmGlowLinear.b]);
    material.setParameter('uSunDir', [sunDirection.x, sunDirection.y, sunDirection.z]);
    material.setParameter('uMoonDir', [-sunDirection.x, -sunDirection.y, -sunDirection.z]);
    material.setParameter('uStarIntensity', 0);
    material.setParameter('uRainDarkness', 0);
    material.update();
    return material;
  }

  destroy(): void {
    for (const material of this.cache.values()) {
      material.destroy();
    }
    this.cache.clear();
  }
}
