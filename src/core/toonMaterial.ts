import {
  BLEND_NONE,
  Color,
  CULLFACE_FRONT,
  SEMANTIC_POSITION,
  SHADERLANGUAGE_GLSL,
  ShaderMaterial,
  StandardMaterial,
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
 * Creates and caches shared 3-step toon-shaded PlayCanvas v2 materials.
 */
export class ToonMaterialFactory {
  private readonly cache = new Map<string, StandardMaterial>();

  /**
   * Returns a cached matte toon `StandardMaterial` matching the supplied options.
   */
  getToonMaterial(options: ToonMaterialOptions = {}): StandardMaterial {
    const colorHex = options.color ?? '#FFFFFF';
    const flatShading = options.flatShading ?? false;
    const vertexColors = options.vertexColors ?? false;
    const useFog = options.useFog ?? true;
    const emissiveHex = options.emissive ?? '#000000';
    const emissiveIntensity = options.emissiveIntensity ?? 0;

    const key = `${colorHex}|${flatShading}|${vertexColors}|${useFog}|${emissiveHex}|${emissiveIntensity}`;
    const existing = this.cache.get(key);
    if (existing) {
      return existing;
    }

    const material = new StandardMaterial();
    material.diffuse = hexColor(colorHex);
    material.specular = new Color(0, 0, 0);
    material.useMetalness = false;
    material.gloss = 0.05;
    material.useFog = useFog;
    material.flatShading = flatShading;
    material.diffuseVertexColor = vertexColors;
    material.vertexColorGamma = vertexColors;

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

  /**
   * Builds the unlit gradient sky dome shader matching PlayCanvas v2 tone mapping and gamma.
   */
  createSkyDomeMaterial(sunDirection: Vec3): ShaderMaterial {
    const zenithLinear = new Color().linear(hexColor(PALETTE.skyZenith));
    const horizonLinear = new Color().linear(hexColor(PALETTE.skyHorizon));
    const warmGlowLinear = new Color().linear(hexColor(PALETTE.fogWarm));

    const material = new ShaderMaterial({
      uniqueName: 'DesertSkyDome',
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

        void main(void) {
          vec3 dir = normalize(vLocalDir);
          float elev = clamp(dir.y, 0.0, 1.0);
          float skyFactor = pow(elev, 0.55);
          vec3 sky = mix(uHorizonColor, uZenithColor, skyFactor);

          float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
          float sunHalo = smoothstep(0.75, 0.995, sunDot) * 0.25;
          float sunDisc = smoothstep(0.997, 0.9992, sunDot) * 0.85;
          sky = mix(sky, uSunGlowColor, clamp(sunHalo + sunDisc, 0.0, 1.0));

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
