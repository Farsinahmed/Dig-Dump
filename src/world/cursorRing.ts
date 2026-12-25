import {
  BLEND_NONE,
  Color,
  CULLFACE_NONE,
  Entity,
  GraphicsDevice,
  Mat4,
  Mesh,
  MeshInstance,
  PRIMITIVE_TRIANGLES,
  Quat,
  SphereGeometry,
  StandardMaterial,
  TorusGeometry,
  Vec3,
} from 'playcanvas';

/**
 * 3D terrain target dot + brush radius ring.
 * Green when inside excavator working reach; yellow when out of reach.
 */
export class CursorRing {
  readonly root: Entity;
  private readonly dotMat: StandardMaterial;
  private readonly ringMat: StandardMaterial;
  private readonly ringEntity: Entity;
  private readonly up = new Vec3(0, 1, 0);
  private readonly rot = new Quat();
  private readonly axis = new Vec3();
  private currentInRange: boolean | null = null;
  private currentRadius = 3.0;

  constructor(device: GraphicsDevice) {
    this.root = new Entity('CursorIndicator');

    this.dotMat = this.makeUnlitMat('#2EE66B');
    this.ringMat = this.makeUnlitMat('#2EE66B');

    const dotMesh = Mesh.fromGeometry(
      device,
      new SphereGeometry({ radius: 0.24, latitudeBands: 8, longitudeBands: 10 }),
    );
    const dotEntity = new Entity('CursorDot');
    dotEntity.addComponent('render', {
      meshInstances: [new MeshInstance(dotMesh, this.dotMat)],
      castShadows: false,
      receiveShadows: false,
    });
    dotEntity.setLocalPosition(0, 0.14, 0);
    this.root.addChild(dotEntity);

    const ringMesh = Mesh.fromGeometry(
      device,
      new TorusGeometry({ tubeRadius: 0.08, ringRadius: 1.0, segments: 28, sides: 8 }),
    );
    const ringInstance = new MeshInstance(ringMesh, this.ringMat);
    this.ringEntity = new Entity('CursorBrushRing');
    this.ringEntity.addComponent('render', {
      meshInstances: [ringInstance],
      castShadows: false,
      receiveShadows: false,
    });
    this.ringEntity.setLocalPosition(0, 0.1, 0);
    this.ringEntity.setLocalScale(this.currentRadius, 1, this.currentRadius);
    this.root.addChild(this.ringEntity);

    this.setInRange(true);
    this.setVisible(false);
  }

  private makeUnlitMat(hex: string): StandardMaterial {
    const mat = new StandardMaterial();
    mat.useLighting = false;
    mat.emissive = new Color().fromString(hex);
    mat.emissiveIntensity = 1.0;
    mat.blendType = BLEND_NONE;
    mat.cull = CULLFACE_NONE;
    mat.update();
    return mat;
  }

  setVisible(visible: boolean): void {
    this.root.enabled = visible;
  }

  setBrushRadius(radius: number): void {
    if (Math.abs(radius - this.currentRadius) > 0.01) {
      this.currentRadius = radius;
      this.ringEntity.setLocalScale(radius, 1, radius);
    }
  }

  setInRange(inRange: boolean): void {
    if (this.currentInRange === inRange) return;
    this.currentInRange = inRange;
    const hex = inRange ? '#2EE66B' : '#FFD84D';
    const col = new Color().fromString(hex);
    this.dotMat.emissive = col;
    this.dotMat.update();
    this.ringMat.emissive = col;
    this.ringMat.update();
  }

  updatePose(x: number, y: number, z: number, normal: Vec3, inRange: boolean, radius: number): void {
    this.setVisible(true);
    this.setInRange(inRange);
    this.setBrushRadius(radius);

    this.root.setPosition(x, y, z);

    // Align ring to terrain normal
    const dot = Math.max(-1, Math.min(1, this.up.dot(normal)));
    if (dot > 0.9995) {
      this.rot.set(0, 0, 0, 1);
    } else if (dot < -0.9995) {
      this.rot.setFromAxisAngle(Vec3.RIGHT, 180);
    } else {
      this.axis.cross(this.up, normal).normalize();
      const angleDeg = (Math.acos(dot) * 180) / Math.PI;
      this.rot.setFromAxisAngle(this.axis, angleDeg);
    }
    this.root.setRotation(this.rot);
  }

  destroy(): void {
    this.dotMat.destroy();
    this.ringMat.destroy();
    this.root.destroy();
  }
}

export function createFlatRingFallbackMesh(device: GraphicsDevice): Mesh {
  // Unused helper kept minimal; TorusGeometry handles ring cleanly
  const m = new Mesh(device);
  m.setPositions(new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]));
  m.setIndices([0, 1, 2]);
  m.update(PRIMITIVE_TRIANGLES);
  return m;
}

export type _UnusedMat4 = Mat4;
