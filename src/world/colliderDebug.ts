import {
  BLEND_NORMAL,
  BoundingBox,
  Color,
  Entity,
  GraphicsDevice,
  Mesh,
  MeshInstance,
  PRIMITIVE_LINES,
  StandardMaterial,
  Vec3,
} from 'playcanvas';
import type { CollisionWorld, DynamicVehicleCollider } from './collisionWorld';
import { FOREST_BRIDGE } from './forestTerrain';
import type { TerrainSurface } from './terrainTypes';
import type { GroundContactDebugPoint } from '../vehicles/groundSuspension';

const MAX_VERTS = 24000;

/**
 * Single-draw-call `PRIMITIVE_LINES` wireframe debugger (`KeyV` toggle) visualizing
 * every height-bounded static collider (trees, rocks, logs, bridge deck/rails/piers)
 * and dynamic vehicle/arm/bucket collider in live world space.
 */
export class ColliderDebugVisualizer {
  readonly entity: Entity;
  private readonly mesh: Mesh;
  private readonly positions = new Float32Array(MAX_VERTS * 3);
  private readonly colors = new Uint8Array(MAX_VERTS * 4);
  private readonly indices = new Uint16Array(MAX_VERTS);
  private vertCount = 0;
  private visible = false;

  constructor(device: GraphicsDevice) {
    this.entity = new Entity('ColliderDebugLines');
    this.mesh = new Mesh(device);
    for (let i = 0; i < MAX_VERTS; i++) {
      this.indices[i] = i;
    }

    const mat = new StandardMaterial();
    mat.useLighting = false;
    mat.useFog = false;
    mat.diffuse = new Color(1, 1, 1);
    mat.diffuseVertexColor = true;
    mat.emissive = new Color(1, 1, 1);
    mat.emissiveVertexColor = true;
    mat.blendType = BLEND_NORMAL;
    mat.opacity = 0.96;
    mat.depthWrite = false;
    mat.depthTest = false;
    mat.update();

    this.mesh.setPositions(this.positions);
    this.mesh.setColors32(this.colors);
    this.mesh.setIndices(this.indices, 0);
    this.mesh.update(PRIMITIVE_LINES, false);

    this.entity.addComponent('render', {
      meshInstances: [new MeshInstance(this.mesh, mat)],
      castShadows: false,
      receiveShadows: false,
    });
    if (this.entity.render) {
      this.entity.render.customAabb = new BoundingBox(new Vec3(0, 8, 0), new Vec3(1350, 60, 1350));
    }
    this.entity.enabled = false;
  }

  isVisible(): boolean {
    return this.visible;
  }

  toggle(): boolean {
    this.visible = !this.visible;
    this.entity.enabled = this.visible;
    return this.visible;
  }

  private pushLine(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    r: number,
    g: number,
    b: number,
  ): void {
    if (this.vertCount + 2 > MAX_VERTS) return;
    const i0 = this.vertCount;
    const i1 = i0 + 1;
    this.vertCount += 2;

    this.positions[i0 * 3] = x0;
    this.positions[i0 * 3 + 1] = y0;
    this.positions[i0 * 3 + 2] = z0;
    this.positions[i1 * 3] = x1;
    this.positions[i1 * 3 + 1] = y1;
    this.positions[i1 * 3 + 2] = z1;

    this.colors[i0 * 4] = r;
    this.colors[i0 * 4 + 1] = g;
    this.colors[i0 * 4 + 2] = b;
    this.colors[i0 * 4 + 3] = 255;

    this.colors[i1 * 4] = r;
    this.colors[i1 * 4 + 1] = g;
    this.colors[i1 * 4 + 2] = b;
    this.colors[i1 * 4 + 3] = 255;
  }

  private pushCircleCylinder(
    cx: number,
    cz: number,
    radius: number,
    minY: number,
    maxY: number,
    r: number,
    g: number,
    b: number,
  ): void {
    const segs = 10;
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      const x0 = cx + Math.cos(a0) * radius;
      const z0 = cz + Math.sin(a0) * radius;
      const x1 = cx + Math.cos(a1) * radius;
      const z1 = cz + Math.sin(a1) * radius;
      this.pushLine(x0, minY, z0, x1, minY, z1, r, g, b);
      this.pushLine(x0, maxY, z0, x1, maxY, z1, r, g, b);
      if (i % 2 === 0) {
        this.pushLine(x0, minY, z0, x0, maxY, z0, r, g, b);
      }
    }
  }

  private pushObbBox(
    cx: number,
    cz: number,
    hw: number,
    hl: number,
    yawRad: number,
    minY: number,
    maxY: number,
    r: number,
    g: number,
    b: number,
  ): void {
    const c = Math.cos(yawRad);
    const s = Math.sin(yawRad);
    const corners: [number, number][] = [
      [-hw, -hl],
      [hw, -hl],
      [hw, hl],
      [-hw, hl],
    ].map(([lx, lz]) => [cx + lx * c + lz * s, cz - lx * s + lz * c]);

    for (let i = 0; i < 4; i++) {
      const [ax, az] = corners[i];
      const [bx, bz] = corners[(i + 1) % 4];
      this.pushLine(ax, minY, az, bx, minY, bz, r, g, b);
      this.pushLine(ax, maxY, az, bx, maxY, bz, r, g, b);
      this.pushLine(ax, minY, az, ax, maxY, az, r, g, b);
    }
  }

  update(
    collision: CollisionWorld,
    terrain: TerrainSurface,
    dynamics: readonly DynamicVehicleCollider[],
    wheelContacts: readonly GroundContactDebugPoint[] = [],
  ): void {
    if (!this.visible) return;
    this.vertCount = 0;

    // 1. Static & streamed obstacles (yellow for climbable rocks/ledges, coral-red for tall rocks, green for trees)
    for (const obs of collision.getDebugStaticObstacles()) {
      const gy = terrain.sampleHeight(obs.x, obs.z);
      const minY = obs.minY ?? gy - 0.1;
      const maxY = obs.maxY ?? gy + 2.4;
      const isRock = Boolean(obs.rockSurface) || obs.id.includes('rock') || obs.id.includes('wf-');
      const r = obs.climbable ? 255 : isRock ? 255 : 80;
      const g = obs.climbable ? 220 : isRock ? 92 : 255;
      const b = obs.climbable ? 60 : isRock ? 70 : 110;
      if (obs.kind === 'circle') {
        this.pushCircleCylinder(obs.x, obs.z, obs.radius, minY, maxY, r, g, b);
      } else {
        this.pushObbBox(obs.x, obs.z, obs.halfWidth, obs.halfLength, obs.yawRad, minY, maxY, r, g, b);
      }
    }

    // Displaced waterfall cliff surface wireframe (magenta)
    for (const patch of collision.getSurfacePatches()) {
      const pos = patch.positions;
      const idx = patch.indices;
      for (let t = 0; t < idx.length; t += 12) {
        const i0 = idx[t] * 3;
        const i1 = idx[t + 1] * 3;
        const i2 = idx[t + 2] * 3;
        this.pushLine(pos[i0], pos[i0 + 1], pos[i0 + 2], pos[i1], pos[i1 + 1], pos[i1 + 2], 240, 100, 255);
        this.pushLine(pos[i1], pos[i1 + 1], pos[i1 + 2], pos[i2], pos[i2 + 1], pos[i2 + 2], 240, 100, 255);
        this.pushLine(pos[i2], pos[i2 + 1], pos[i2 + 2], pos[i0], pos[i0 + 1], pos[i0 + 2], 240, 100, 255);
      }
    }

    // Bridge drivable deck boundary wireframe (cyan)
    this.pushObbBox(
      FOREST_BRIDGE.x,
      FOREST_BRIDGE.z,
      FOREST_BRIDGE.halfX,
      FOREST_BRIDGE.halfZ,
      0,
      FOREST_BRIDGE.deckY - 0.25,
      FOREST_BRIDGE.deckY + 0.05,
      90,
      245,
      255,
    );

    // 2. Dynamic vehicle & articulated arm colliders (orange for excavator arm, cyan for bodies)
    for (const d of dynamics) {
      const isArm = d.tag?.startsWith('excavator-b') || d.tag?.startsWith('excavator-s');
      const r = isArm ? 255 : 70;
      const g = isArm ? 185 : 230;
      const b = isArm ? 40 : 255;
      const minY = d.minY ?? 0;
      const maxY = d.maxY ?? minY + 2;
      if (d.footprint.kind === 'circle') {
        this.pushCircleCylinder(d.footprint.x, d.footprint.z, d.footprint.radius, minY, maxY, r, g, b);
      } else {
        this.pushObbBox(
          d.footprint.x,
          d.footprint.z,
          d.footprint.halfWidth,
          d.footprint.halfLength,
          d.footprint.yawRad,
          minY,
          maxY,
          r,
          g,
          b,
        );
      }
    }

    // 3. Individual wheel & excavator track ground-contact points (magenta/green grounded, amber lifted)
    for (let i = 0; i < wheelContacts.length; i++) {
      const c = wheelContacts[i];
      const r = c.grounded ? 60 : 255;
      const g = c.grounded ? 255 : 150;
      const b = c.grounded ? 190 : 40;
      this.pushLine(c.x - 0.18, c.y + 0.02, c.z, c.x + 0.18, c.y + 0.02, c.z, r, g, b);
      this.pushLine(c.x, c.y + 0.02, c.z - 0.18, c.x, c.y + 0.02, c.z + 0.18, r, g, b);
      this.pushLine(c.x, c.y, c.z, c.x, c.y + Math.min(0.42, c.radius * 0.55), c.z, r, g, b);
    }

    this.mesh.setPositions(this.positions, 3, this.vertCount);
    this.mesh.setColors32(this.colors, this.vertCount);
    this.mesh.setIndices(this.indices, this.vertCount);
    this.mesh.update(PRIMITIVE_LINES, false);
  }
}
