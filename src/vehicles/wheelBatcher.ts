import {
  BUFFER_DYNAMIC,
  BoundingBox,
  CylinderGeometry,
  Entity,
  GraphicsDevice,
  Mat4,
  MeshInstance,
  Quat,
  Vec3,
  VertexBuffer,
  VertexFormat,
} from 'playcanvas';
import { PALETTE } from '../core/palette';
import { ToonMaterialFactory } from '../core/toonMaterial';
import { mergeGeometries, trsMatrix, type GeometryPart } from '../core/geometryBuilder';
import type { ProceduralTextureBank } from '../core/textureAtlas';
import { fitMatrixBatchBounds, isShadowBoxNeeded, isSphereInView, type ViewCullState } from '../world/viewCulling';

interface WheelSlot {
  visible: boolean;
  px: number;
  py: number;
  pz: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  radius: number;
  width: number;
}

const MAX_WHEELS = 24;

/**
 * Hardware-instanced wheel renderer shared across Haul Truck, Loader, Jeep, and Dirt Bikes.
 * Renders all active chunky rubber tyres + cream hubcaps in 1 main + 1 shadow draw call.
 */
export class WheelBatcher {
  readonly entity: Entity;
  private readonly slots: WheelSlot[] = [];
  private readonly matrices = new Float32Array(MAX_WHEELS * 16);
  private readonly vb: VertexBuffer;
  private readonly mi: MeshInstance;

  private readonly scratchMat = new Mat4();
  private readonly scratchPos = new Vec3();
  private readonly scratchQuat = new Quat();
  private readonly scratchScale = new Vec3();

  constructor(
    device: GraphicsDevice,
    materials: ToonMaterialFactory,
    textures?: ProceduralTextureBank,
  ) {
    this.entity = new Entity('InstancedVehicleWheels');

    // Unit wheel (radius = 1.0, width = 1.0, axle along local X axis)
    const parts: GeometryPart[] = [
      {
        geometry: new CylinderGeometry({ radius: 1.0, height: 1.0, capSegments: 16 }),
        transform: trsMatrix(0, 0, 0, 0, 0, 90),
        colorHex: PALETTE.tyreRubber,
        atlasTile: [1, 0, 2, 2],
        uvScale: 2,
      },
      {
        geometry: new CylinderGeometry({ radius: 0.46, height: 1.06, capSegments: 12 }),
        transform: trsMatrix(0, 0, 0, 0, 0, 90),
        colorHex: PALETTE.creamWhite,
        atlasTile: [0, 0, 2, 2],
      },
    ];
    const mesh = mergeGeometries(device, parts, true);
    const mat = materials.getToonMaterial({
      color: '#FFFFFF',
      vertexColors: true,
      diffuseMap: textures?.vehicleAtlas,
      keyTag: textures ? 'veh-atlas' : 'notex',
    });

    const format = VertexFormat.getDefaultInstancingFormat(device);
    this.vb = new VertexBuffer(device, format, MAX_WHEELS, {
      data: this.matrices.buffer as ArrayBuffer,
      usage: BUFFER_DYNAMIC,
    });
    this.mi = new MeshInstance(mesh, mat);
    this.mi.setInstancing(this.vb, true);
    this.mi.instancingCount = 0;

    this.entity.addComponent('render', {
      meshInstances: [this.mi],
      castShadows: true,
      receiveShadows: true,
    });
    if (this.entity.render) {
      this.entity.render.customAabb = new BoundingBox(new Vec3(0, 6, 0), new Vec3(40, 20, 40));
    }
  }

  allocateSlot(radius: number, width: number): number {
    if (this.slots.length >= MAX_WHEELS) {
      throw new Error('Exceeded WheelBatcher MAX_WHEELS capacity');
    }
    const idx = this.slots.length;
    this.slots.push({
      visible: true,
      px: 0,
      py: 0,
      pz: 0,
      qx: 0,
      qy: 0,
      qz: 0,
      qw: 1,
      radius,
      width,
    });
    return idx;
  }

  setWheelVisible(slot: number, visible: boolean): void {
    const s = this.slots[slot];
    if (s) s.visible = visible;
  }

  updateWheel(slot: number, pos: Vec3, rot: Quat): void {
    const s = this.slots[slot];
    if (!s) return;
    s.px = pos.x;
    s.py = pos.y;
    s.pz = pos.z;
    s.qx = rot.x;
    s.qy = rot.y;
    s.qz = rot.z;
    s.qw = rot.w;
  }

  flush(view?: ViewCullState): void {
    let active = 0;
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (!s.visible) continue;
      if (view) {
        const inView = isSphereInView(s.px, s.py, s.pz, s.radius + 0.6, view);
        const needShadow = inView || isShadowBoxNeeded(s.px, s.py, s.pz, s.radius, s.radius, s.radius, view);
        if (!needShadow) continue;
      }
      this.scratchPos.set(s.px, s.py, s.pz);
      this.scratchQuat.set(s.qx, s.qy, s.qz, s.qw);
      this.scratchScale.set(s.width, s.radius, s.radius);
      this.scratchMat.setTRS(this.scratchPos, this.scratchQuat, this.scratchScale);
      this.matrices.set(this.scratchMat.data, active * 16);
      active++;
    }
    this.mi.instancingCount = active;
    this.entity.enabled = active > 0;
    if (active > 0) {
      const locked = this.vb.lock() as ArrayBuffer;
      new Float32Array(locked).set(this.matrices.subarray(0, active * 16));
      this.vb.unlock();
      if (this.entity.render?.customAabb) {
        fitMatrixBatchBounds(this.matrices, active, this.entity.render.customAabb, 2, 2);
      }
    }
  }

  destroy(): void {
    this.vb.destroy();
    this.entity.destroy();
  }
}
