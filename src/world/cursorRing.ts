import {
  BLEND_NONE,
  BoxGeometry,
  CULLFACE_NONE,
  Color,
  Entity,
  GraphicsDevice,
  Mesh,
  MeshInstance,
  PRIMITIVE_TRIANGLES,
  Quat,
  SphereGeometry,
  StandardMaterial,
  TorusGeometry,
  Vec3,
} from 'playcanvas';
import { mergeGeometries, trsMatrix, type GeometryPart } from '../core/geometryBuilder';

export type CursorMarkerTone = 'green' | 'blue' | 'red';

export interface TruckRayHit {
  hit: boolean;
  distance: number;
  x: number;
  y: number;
  z: number;
}

/**
 * Ray-OBB intersection against the entire visible Mining Haul Truck body
 * (wheels, chassis, high cab, canopy & dump bed) so hovering/right-clicking
 * any visible part detects the truck cleanly.
 */
export function raycastHaulTruckBox(
  origin: Vec3,
  dir: Vec3,
  truckPos: Vec3,
  truckYawDeg: number,
  maxDist: number,
): TruckRayHit {
  const rad = (truckYawDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);

  // Transform ray origin & direction into Haul Truck local coordinates (+Z = forward, +X = left, +Y = up)
  const dx = origin.x - truckPos.x;
  const dy = origin.y - truckPos.y;
  const dz = origin.z - truckPos.z;
  const ox = dx * c - dz * s;
  const oy = dy;
  const oz = dx * s + dz * c;

  const rdx = dir.x * c - dir.z * s;
  const rdy = dir.y;
  const rdz = dir.x * s + dir.z * c;

  const minB = [-2.42, 0.0, -3.62];
  const maxB = [2.42, 4.75, 3.88];
  const o = [ox, oy, oz];
  const d = [rdx, rdy, rdz];

  let tMin = 0;
  let tMax = maxDist;
  for (let axis = 0; axis < 3; axis++) {
    if (Math.abs(d[axis]) < 1e-6) {
      if (o[axis] < minB[axis] || o[axis] > maxB[axis]) {
        return { hit: false, distance: maxDist, x: 0, y: 0, z: 0 };
      }
    } else {
      let t1 = (minB[axis] - o[axis]) / d[axis];
      let t2 = (maxB[axis] - o[axis]) / d[axis];
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) {
        return { hit: false, distance: maxDist, x: 0, y: 0, z: 0 };
      }
    }
  }

  return {
    hit: true,
    distance: tMin,
    x: origin.x + dir.x * tMin,
    y: origin.y + dir.y * tMin,
    z: origin.z + dir.z * tMin,
  };
}

function buildWireframeBoxParts(
  halfW: number,
  height: number,
  minZ: number,
  maxZ: number,
  thickness = 0.055,
): GeometryPart[] {
  const lenZ = maxZ - minZ;
  const cz = (minZ + maxZ) * 0.5;
  const cy = height * 0.5;
  const parts: GeometryPart[] = [];

  // 4 horizontal bottom + 4 horizontal top edges
  for (const y of [0.12, height]) {
    parts.push(
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(halfW, thickness, thickness) }),
        transform: trsMatrix(0, y, minZ),
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(halfW, thickness, thickness) }),
        transform: trsMatrix(0, y, maxZ),
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(thickness, thickness, lenZ * 0.5) }),
        transform: trsMatrix(-halfW, y, cz),
      },
      {
        geometry: new BoxGeometry({ halfExtents: new Vec3(thickness, thickness, lenZ * 0.5) }),
        transform: trsMatrix(halfW, y, cz),
      },
    );
  }
  // 4 vertical corner posts
  for (const sx of [-halfW, halfW]) {
    for (const sz of [minZ, maxZ]) {
      parts.push({
        geometry: new BoxGeometry({ halfExtents: new Vec3(thickness, cy, thickness) }),
        transform: trsMatrix(sx, cy, sz),
      });
    }
  }
  return parts;
}

/**
 * 3D Excavator feedback overlays:
 * - Hover cursor dot + ring (`green` = diggable & in reach, `blue` = haul truck detected, `red` = out of reach / non-diggable)
 * - Ground minimum & maximum reach rings centered around Excavator
 * - Blue haul truck highlight outline box when targeting truck
 * - Distinct locked target beacon while an automatic dig/drop job executes
 */
export class CursorRing {
  readonly root: Entity;
  readonly reachEntity: Entity;
  readonly truckOutlineEntity: Entity;
  readonly lockedEntity: Entity;

  private readonly dotMat: StandardMaterial;
  private readonly ringMat: StandardMaterial;
  private readonly reachMat: StandardMaterial;
  private readonly truckOutlineMat: StandardMaterial;
  private readonly lockedMat: StandardMaterial;
  private readonly ringEntity: Entity;

  private readonly up = new Vec3(0, 1, 0);
  private readonly rot = new Quat();
  private readonly axis = new Vec3();
  private currentTone: CursorMarkerTone | null = null;
  private currentLockedTone: 'dig' | 'drop' | 'truck' | null = null;
  private currentRadius = 2.2;

  constructor(device: GraphicsDevice, minReach = 2.6, maxReach = 9.8) {
    this.root = new Entity('CursorIndicator');

    this.dotMat = this.makeUnlitMat('#2EE66B');
    this.ringMat = this.makeUnlitMat('#2EE66B');
    this.reachMat = this.makeUnlitMat('#9CE8FF');
    this.truckOutlineMat = this.makeUnlitMat('#38B6FF');
    this.lockedMat = this.makeUnlitMat('#FFFFFF');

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
      new TorusGeometry({ tubeRadius: 0.07, ringRadius: 1.0, segments: 28, sides: 8 }),
    );
    this.ringEntity = new Entity('CursorBrushRing');
    this.ringEntity.addComponent('render', {
      meshInstances: [new MeshInstance(ringMesh, this.ringMat)],
      castShadows: false,
      receiveShadows: false,
    });
    this.ringEntity.setLocalPosition(0, 0.1, 0);
    this.ringEntity.setLocalScale(this.currentRadius, 1, this.currentRadius);
    this.root.addChild(this.ringEntity);

    // Merged min + max reach ring centered around the excavator (1 draw call only when seated)
    const reachMesh = mergeGeometries(
      device,
      [
        {
          geometry: new TorusGeometry({ tubeRadius: 0.055, ringRadius: minReach, segments: 36, sides: 6 }),
          transform: trsMatrix(0, 0.14, 0),
        },
        {
          geometry: new TorusGeometry({ tubeRadius: 0.065, ringRadius: maxReach, segments: 56, sides: 6 }),
          transform: trsMatrix(0, 0.14, 0),
        },
      ],
      false,
    );
    this.reachEntity = new Entity('ExcavatorReachRings');
    this.reachEntity.addComponent('render', {
      meshInstances: [new MeshInstance(reachMesh, this.reachMat)],
      castShadows: false,
      receiveShadows: false,
    });
    this.reachEntity.enabled = false;

    // Blue haul truck highlight outline box (1 draw call only when aiming at truck)
    const outlineMesh = mergeGeometries(
      device,
      buildWireframeBoxParts(2.42, 4.55, -3.55, 3.85, 0.06),
      false,
    );
    this.truckOutlineEntity = new Entity('HaulTruckHighlightOutline');
    this.truckOutlineEntity.addComponent('render', {
      meshInstances: [new MeshInstance(outlineMesh, this.truckOutlineMat)],
      castShadows: false,
      receiveShadows: false,
    });
    this.truckOutlineEntity.enabled = false;

    // Crisp locked target beacon ring shown at the fixed world point while a job runs
    const lockedMesh = mergeGeometries(
      device,
      [
        {
          geometry: new TorusGeometry({ tubeRadius: 0.065, ringRadius: 1.15, segments: 24, sides: 6 }),
          transform: trsMatrix(0, 0.18, 0),
        },
        {
          geometry: new SphereGeometry({ radius: 0.16, latitudeBands: 6, longitudeBands: 8 }),
          transform: trsMatrix(0, 0.3, 0),
        },
      ],
      false,
    );
    this.lockedEntity = new Entity('ExcavatorLockedJobMarker');
    this.lockedEntity.addComponent('render', {
      meshInstances: [new MeshInstance(lockedMesh, this.lockedMat)],
      castShadows: false,
      receiveShadows: false,
    });
    this.lockedEntity.enabled = false;

    this.setTone('green');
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
    if (!visible) {
      this.reachEntity.enabled = false;
      this.truckOutlineEntity.enabled = false;
      this.lockedEntity.enabled = false;
    }
  }

  setBrushRadius(radius: number): void {
    if (Math.abs(radius - this.currentRadius) > 0.01) {
      this.currentRadius = radius;
      this.ringEntity.setLocalScale(radius, 1, radius);
    }
  }

  setTone(tone: CursorMarkerTone): void {
    if (this.currentTone === tone) return;
    this.currentTone = tone;
    const hex = tone === 'green' ? '#2EE66B' : tone === 'blue' ? '#38B6FF' : '#FF4444';
    const col = new Color().fromString(hex);
    this.dotMat.emissive = col;
    this.dotMat.update();
    this.ringMat.emissive = col;
    this.ringMat.update();
  }

  updateReachRings(visible: boolean, exX: number, exY: number, exZ: number, groundNormal?: Vec3): void {
    this.reachEntity.enabled = visible;
    if (!visible) return;
    this.reachEntity.setPosition(exX, exY, exZ);
    if (groundNormal) {
      this.alignToNormal(this.reachEntity, groundNormal);
    }
  }

  updateTruckOutline(
    visible: boolean,
    truckX: number,
    truckY: number,
    truckZ: number,
    truckYawDeg: number,
  ): void {
    this.truckOutlineEntity.enabled = visible;
    if (!visible) return;
    this.truckOutlineEntity.setPosition(truckX, truckY, truckZ);
    this.truckOutlineEntity.setEulerAngles(0, truckYawDeg, 0);
  }

  updateLockedMarker(visible: boolean, x: number, y: number, z: number, tone: 'dig' | 'drop' | 'truck'): void {
    this.lockedEntity.enabled = visible;
    if (!visible) return;
    this.lockedEntity.setPosition(x, y, z);
    if (this.currentLockedTone !== tone) {
      this.currentLockedTone = tone;
      const hex = tone === 'dig' ? '#2EE66B' : tone === 'truck' ? '#38B6FF' : '#FFB038';
      this.lockedMat.emissive = new Color().fromString(hex);
      this.lockedMat.update();
    }
  }

  private alignToNormal(target: Entity, normal: Vec3): void {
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
    target.setRotation(this.rot);
  }

  updatePose(
    x: number,
    y: number,
    z: number,
    normal: Vec3,
    tone: CursorMarkerTone,
    radius: number,
  ): void {
    this.root.enabled = true;
    this.setTone(tone);
    this.setBrushRadius(radius);

    this.root.setPosition(x, y, z);
    this.alignToNormal(this.root, normal);
  }

  destroy(): void {
    this.dotMat.destroy();
    this.ringMat.destroy();
    this.reachMat.destroy();
    this.truckOutlineMat.destroy();
    this.lockedMat.destroy();
    this.root.destroy();
    this.reachEntity.destroy();
    this.truckOutlineEntity.destroy();
    this.lockedEntity.destroy();
  }
}

export function createFlatRingFallbackMesh(device: GraphicsDevice): Mesh {
  const m = new Mesh(device);
  m.setPositions(new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]));
  m.setIndices([0, 1, 2]);
  m.update(PRIMITIVE_TRIANGLES);
  return m;
}
