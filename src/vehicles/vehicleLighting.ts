import {
  BLEND_ADDITIVE,
  BUFFER_DYNAMIC,
  BoundingBox,
  CULLFACE_NONE,
  Color,
  Entity,
  GraphicsDevice,
  Mat4,
  Mesh,
  MeshInstance,
  PRIMITIVE_TRIANGLES,
  Quat,
  SHADERLANGUAGE_GLSL,
  StandardMaterial,
  Vec3,
  VertexBuffer,
  VertexFormat,
} from 'playcanvas';
import { hexColor } from '../core/palette';
import { syncEntityBoundsFromMatrices } from '../world/viewCulling';
import { mergeGeometries, type GeometryPart } from '../core/geometryBuilder';
import { setSlopeRotationQuat } from './groundSuspension';

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export type LightMode = 'off' | 'dim' | 'bright';

export function cycleLightMode(mode: LightMode): LightMode {
  if (mode === 'off') return 'dim';
  if (mode === 'dim') return 'bright';
  return 'off';
}

export function formatLightModeLabel(mode: LightMode): string {
  if (mode === 'dim') return 'Dim';
  if (mode === 'bright') return 'Bright';
  return 'Off';
}

export interface HeadlightBeamProfile {
  range: number;
  innerConeDeg: number;
  outerConeDeg: number;
  intensityMult: number;
  cheapReach: number;
  cheapHalfW: number;
}

export interface VehicleLightingState {
  origin: Vec3Like;
  forward: Vec3Like;
  braking: boolean;
  lightsOn: boolean;
  lightMode?: LightMode;
  beamProfile?: HeadlightBeamProfile;
}

const tmpQuat = new Quat();
const tmpFwd = new Vec3();
const tmpUp = new Vec3();
const tmpRight = new Vec3();
const tmpWorldPos = new Vec3();

/**
 * Computes exact PlayCanvas world forward (+Z local), up (+Y local), and right (-X local)
 * unit vectors matching `Entity.setEulerAngles(pitchDeg, yawDeg, rollDeg)`.
 */
export function computeVehicleForwardAndUp(
  yawDeg: number,
  pitchDeg: number,
  rollDeg: number,
): { forward: Vec3Like; up: Vec3Like; right: Vec3Like } {
  setSlopeRotationQuat(tmpQuat, yawDeg, pitchDeg, rollDeg);
  tmpFwd.set(0, 0, 1);
  tmpUp.set(0, 1, 0);
  tmpRight.set(-1, 0, 0);
  tmpQuat.transformVector(tmpFwd, tmpFwd);
  tmpQuat.transformVector(tmpUp, tmpUp);
  tmpQuat.transformVector(tmpRight, tmpRight);
  tmpFwd.normalize();
  tmpUp.normalize();
  tmpRight.normalize();
  return {
    forward: { x: tmpFwd.x, y: tmpFwd.y, z: tmpFwd.z },
    up: { x: tmpUp.x, y: tmpUp.y, z: tmpUp.z },
    right: { x: tmpRight.x, y: tmpRight.y, z: tmpRight.z },
  };
}

/**
 * Aims a vehicle beam forward and tilted slightly down toward ground ~15-30m ahead,
 * pitching naturally with terrain slope and cab/boom attitude.
 */
export function computeAimedHeadlightPose(
  origin: Vec3Like,
  forward: Vec3Like,
  up: Vec3Like,
  downwardTiltDeg = 9.5,
): { origin: Vec3Like; beamDir: Vec3Like } {
  const rad = (downwardTiltDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const bx = forward.x * c - up.x * s;
  const by = forward.y * c - up.y * s;
  const bz = forward.z * c - up.z * s;
  const len = Math.hypot(bx, by, bz) || 1;
  return {
    origin: { x: origin.x, y: origin.y, z: origin.z },
    beamDir: { x: bx / len, y: by / len, z: bz / len },
  };
}

/**
 * Transforms a local offset on a pivot rotated by `(pitchDeg, yawDeg, rollDeg)` into world space.
 */
export function localOffsetToWorld(
  basePos: Vec3Like,
  yawDeg: number,
  pitchDeg: number,
  rollDeg: number,
  localX: number,
  localY: number,
  localZ: number,
): Vec3Like {
  setSlopeRotationQuat(tmpQuat, yawDeg, pitchDeg, rollDeg);
  tmpWorldPos.set(localX, localY, localZ);
  tmpQuat.transformVector(tmpWorldPos, tmpWorldPos);
  return {
    x: basePos.x + tmpWorldPos.x,
    y: basePos.y + tmpWorldPos.y,
    z: basePos.z + tmpWorldPos.z,
  };
}

/**
 * Orients a PlayCanvas `spot` light entity (whose light cone shines along local `-Y`)
 * so its beam points directly along world-space unit vector `beamDir`.
 */
export function aimSpotLightEntity(entity: Entity, origin: Vec3Like, beamDir: Vec3Like): void {
  entity.setPosition(origin.x, origin.y, origin.z);
  entity.lookAt(origin.x + beamDir.x, origin.y + beamDir.y, origin.z + beamDir.z);
  entity.rotateLocal(90, 0, 0);
}

function createCombinedLampMaterial(): StandardMaterial {
  const mat = new StandardMaterial();
  mat.diffuse = new Color(1, 1, 1);
  mat.diffuseVertexColor = true;
  mat.emissive = new Color(1, 1, 1);
  mat.emissiveVertexColor = true;
  mat.vertexColorGamma = true;
  mat.emissiveIntensity = 0.25;
  mat.useMetalness = false;
  mat.specular = new Color(0.1, 0.1, 0.1);
  mat.gloss = 0.35;
  mat.useFog = true;
  mat.getShaderChunks(SHADERLANGUAGE_GLSL).set(
    'lightDiffuseLambertPS',
    `float getLightDiffuse(vec3 worldNormal, vec3 viewDir, vec3 lightDirNorm) { return 0.92; }`,
  );
  mat.shaderChunksVersion = '2.25';
  mat.update();
  return mat;
}

export interface VehicleLampRigOptions {
  headlightParts: GeometryPart[];
  /** Optional secondary high-beam pods (Jeep roof bar, Haul Truck deck floods) lit only in Bright mode. */
  highBeamParts?: GeometryPart[];
  tailBrakeParts: GeometryPart[];
  cheapBeamStartZ: number;
  cheapBeamReach?: number;
  cheapBeamStartHalfW?: number;
  cheapBeamEndHalfW?: number;
  cheapBeamY?: number;
}

/**
 * Per-vehicle lighting rig combining front headlights/worklights + red tail/brake lights
 * into a single vertex-colored emissive draw call (`1` MI per rig, plus optional high-beam pods
 * active only when switched to `bright`), delegating parked ground beam pools to `CheapBeamBatcher`.
 */
export class VehicleLampRig {
  readonly lampMat: StandardMaterial | null = null;
  readonly lampEntity: Entity | null = null;
  readonly highBeamMat: StandardMaterial | null = null;
  readonly highBeamEntity: Entity | null = null;
  private lastEmissive = -1;

  constructor(
    device: GraphicsDevice | undefined,
    parentPivot: Entity,
    namePrefix: string,
    opts: VehicleLampRigOptions,
  ) {
    if (!device) return;

    const mergedParts: GeometryPart[] = [];
    for (const p of opts.headlightParts) {
      mergedParts.push({ ...p, colorHex: '#FFF6D0' });
    }
    for (const p of opts.tailBrakeParts) {
      mergedParts.push({ ...p, colorHex: '#FF2A32' });
    }
    if (mergedParts.length > 0) {
      this.lampMat = createCombinedLampMaterial();
      this.lampEntity = new Entity(`${namePrefix}Lamps`);
      this.lampEntity.addComponent('render', {
        meshInstances: [new MeshInstance(mergeGeometries(device, mergedParts, true), this.lampMat)],
        castShadows: false,
        receiveShadows: false,
      });
      parentPivot.addChild(this.lampEntity);
    }

    if (opts.highBeamParts && opts.highBeamParts.length > 0) {
      const hbParts: GeometryPart[] = opts.highBeamParts.map((p) => ({
        ...p,
        colorHex: '#FFF9DE',
      }));
      this.highBeamMat = createCombinedLampMaterial();
      this.highBeamMat.emissiveIntensity = 2.6;
      this.highBeamMat.update();
      this.highBeamEntity = new Entity(`${namePrefix}HighBeamLamps`);
      this.highBeamEntity.addComponent('render', {
        meshInstances: [new MeshInstance(mergeGeometries(device, hbParts, true), this.highBeamMat)],
        castShadows: false,
        receiveShadows: false,
      });
      this.highBeamEntity.enabled = false;
      parentPivot.addChild(this.highBeamEntity);
    }
  }

  update(
    mode: LightMode | boolean,
    braking: boolean,
    _isRealLightActive: boolean,
    ambientBeamStrength: number,
  ): void {
    const resolved: LightMode =
      typeof mode === 'boolean' ? (mode ? 'bright' : 'off') : mode;
    if (this.highBeamEntity) {
      this.highBeamEntity.enabled = resolved === 'bright';
    }
    if (!this.lampMat || !this.lampEntity) return;
    const base =
      resolved === 'bright'
        ? 2.25 + ambientBeamStrength * 0.9
        : resolved === 'dim'
          ? 1.15 + ambientBeamStrength * 0.45
          : 0.16;
    const intensity = braking ? Math.max(base, 2.35) : base;
    if (Math.abs(intensity - this.lastEmissive) > 0.04) {
      this.lampMat.emissiveIntensity = intensity;
      this.lampMat.update();
      this.lastEmissive = intensity;
    }
  }
}

/**
 * Hardware-instanced soft radial-feathered ground light cone (`1` single draw call total
 * across all parked vehicles with headlights on at night). Zero extra shadow passes and
 * zero harsh edges thanks to `diffuse=0` + `emissiveVertexColor=true`.
 */
export class CheapBeamBatcher {
  readonly entity: Entity;
  private readonly vb: VertexBuffer;
  private readonly mi: MeshInstance;
  private readonly mat: StandardMaterial;
  private readonly matrices: Float32Array;
  private readonly maxInstances: number;
  private count = 0;

  private readonly tmpPos = new Vec3();
  private readonly tmpRot = new Quat();
  private readonly tmpScl = new Vec3();
  private readonly tmpMat = new Mat4();
  private readonly tmpYawQuat = new Quat();
  private readonly boundsBox = new BoundingBox();

  constructor(device: GraphicsDevice, maxInstances = 8) {
    this.maxInstances = maxInstances;
    this.matrices = new Float32Array(maxInstances * 16);

    const mesh = this.buildFeatheredBeamConeMesh(device);
    this.mat = new StandardMaterial();
    this.mat.diffuse = new Color(0, 0, 0);
    this.mat.emissive = hexColor('#FFE6AE');
    this.mat.emissiveVertexColor = true;
    this.mat.vertexColorGamma = true;
    this.mat.emissiveIntensity = 0.55;
    this.mat.useMetalness = false;
    this.mat.specular = new Color(0, 0, 0);
    this.mat.gloss = 0;
    this.mat.blendType = BLEND_ADDITIVE;
    this.mat.depthWrite = false;
    this.mat.cull = CULLFACE_NONE;
    this.mat.useFog = true;
    this.mat.update();

    const format = VertexFormat.getDefaultInstancingFormat(device);
    this.vb = new VertexBuffer(device, format, maxInstances, {
      data: this.matrices.buffer as ArrayBuffer,
      usage: BUFFER_DYNAMIC,
    });
    this.mi = new MeshInstance(mesh, this.mat);
    this.mi.setInstancing(this.vb, true);
    this.mi.instancingCount = 0;

    this.entity = new Entity('ParkedVehicleCheapBeams');
    this.entity.addComponent('render', {
      meshInstances: [this.mi],
      castShadows: false,
      receiveShadows: false,
    });
    if (this.entity.render) {
      this.entity.render.customAabb = new BoundingBox(new Vec3(0, 2, 0), new Vec3(40, 20, 40));
    }
    this.entity.enabled = false;
  }

  private buildFeatheredBeamConeMesh(device: GraphicsDevice): Mesh {
    // Unit-normalized beam cone along +Z [0..1], smoothly feathered radially & distally to (0,0,0)
    const RINGS = 5;
    const COLS = 6;
    const pos: number[] = [];
    const norm: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];

    for (let r = 0; r <= RINGS; r++) {
      const zFrac = r / RINGS;
      const hw = 0.14 + zFrac * 0.86;
      // Peak soft warmth near vehicle front, fades smoothly to 0 at tip
      const axialFade = Math.sin(Math.min(1, zFrac * 1.15) * Math.PI * 0.5) * (1 - zFrac) * (1 - zFrac);
      const zPos = zFrac;

      for (let c = 0; c <= COLS; c++) {
        const u = (c / COLS) * 2 - 1; // [-1..+1]
        const edgeFade = Math.max(0, 1 - u * u);
        const br = Math.round(255 * axialFade * edgeFade);
        pos.push(u * hw, 0, zPos);
        norm.push(0, 1, 0);
        col.push(br, Math.round(br * 0.94), Math.round(br * 0.72), 255);
      }
    }
    const stride = COLS + 1;
    for (let r = 0; r < RINGS; r++) {
      for (let c = 0; c < COLS; c++) {
        const a = r * stride + c;
        const b = a + 1;
        const d = a + stride;
        const e = d + 1;
        idx.push(a, d, b, b, d, e);
      }
    }
    const mesh = new Mesh(device);
    mesh.setPositions(new Float32Array(pos));
    mesh.setNormals(new Float32Array(norm));
    mesh.setColors32(new Uint8Array(col));
    mesh.setIndices(new Uint16Array(idx));
    mesh.update(PRIMITIVE_TRIANGLES);
    return mesh;
  }

  beginFrame(ambientBeamStrength: number): void {
    this.count = 0;
    this.mat.emissiveIntensity = 0.36 + ambientBeamStrength * 0.34;
  }

  pushBeam(origin: Vec3Like, forward: Vec3Like, reachM = 13, halfWidthM = 3.6): void {
    if (this.count >= this.maxInstances) return;
    const yawDeg = (Math.atan2(forward.x, forward.z) * 180) / Math.PI;
    const pitchDeg = (-Math.asin(Math.max(-0.6, Math.min(0.4, forward.y))) * 180) / Math.PI;

    this.tmpPos.set(origin.x, origin.y - 0.55, origin.z);
    this.tmpYawQuat.setFromEulerAngles(pitchDeg * 0.35, yawDeg, 0);
    this.tmpRot.copy(this.tmpYawQuat);
    this.tmpScl.set(halfWidthM, 1, reachM);
    this.tmpMat.setTRS(this.tmpPos, this.tmpRot, this.tmpScl);
    this.matrices.set(this.tmpMat.data, this.count++ * 16);
  }

  flush(): void {
    this.mi.instancingCount = this.count;
    this.entity.enabled = this.count > 0;
    if (this.count <= 0) return;
    const locked = this.vb.lock() as ArrayBuffer;
    new Float32Array(locked).set(this.matrices.subarray(0, this.count * 16));
    this.vb.unlock();
    syncEntityBoundsFromMatrices(this.entity, this.matrices, this.count, this.boundsBox, 16, 8);
  }
}
