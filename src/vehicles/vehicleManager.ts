import type { TerrainField, ProtectedFootprint } from '../world/terrain';
import type { CollisionWorld, DynamicVehicleCollider } from '../world/collisionWorld';
import type { ControlInput, IVehicle, VehicleId } from './types';

const BOARD_RADIUS = 5.0;

/**
 * Coordinates registered `IVehicle` instances, vehicle switching (`1-4` / `Tab`),
 * proximity boarding/exiting (`F`), unstuck resets (`R`), and footprint protection.
 */
export class VehicleManager {
  private readonly vehicles = new Map<VehicleId, IVehicle>();
  private readonly order: VehicleId[] = [];
  private activeId: VehicleId = 'player';
  private readonly footprintsScratch: ProtectedFootprint[] = [];
  private readonly collidersScratch: DynamicVehicleCollider[] = [];

  register(vehicle: IVehicle, makeActive = false): void {
    this.vehicles.set(vehicle.id, vehicle);
    if (!this.order.includes(vehicle.id)) {
      this.order.push(vehicle.id);
    }
    if (makeActive) {
      this.activeId = vehicle.id;
      vehicle.enter();
    }
  }

  getActive(): IVehicle {
    const v = this.vehicles.get(this.activeId);
    if (!v) {
      throw new Error(`Active vehicle '${this.activeId}' is not registered`);
    }
    return v;
  }

  getActiveId(): VehicleId {
    return this.activeId;
  }

  getProtectedFootprints(): readonly ProtectedFootprint[] {
    this.footprintsScratch.length = 0;
    for (const v of this.vehicles.values()) {
      this.footprintsScratch.push(v.getCollider());
    }
    return this.footprintsScratch;
  }

  getOtherDynamicColliders(excludeId: VehicleId): readonly DynamicVehicleCollider[] {
    this.collidersScratch.length = 0;
    for (const v of this.vehicles.values()) {
      if (v.id === excludeId) continue;
      // On-foot worker doesn't block driving when already driving a vehicle
      if (excludeId !== 'player' && v.id === 'player') continue;
      this.collidersScratch.push(v.getDynamicCollider());
    }
    return this.collidersScratch;
  }

  switchTo(id: VehicleId): boolean {
    if (!this.vehicles.has(id) || id === this.activeId) return false;
    this.vehicles.get(this.activeId)?.exit();
    this.activeId = id;
    this.vehicles.get(this.activeId)?.enter();
    return true;
  }

  cycleNext(): VehicleId {
    if (this.order.length <= 1) return this.activeId;
    const idx = this.order.indexOf(this.activeId);
    const nextId = this.order[(idx + 1) % this.order.length];
    this.switchTo(nextId);
    return nextId;
  }

  /**
   * Handles `F` (enter nearest vehicle when on foot; exit back to on-foot beside vehicle).
   */
  handleEnterExit(terrain: TerrainField): string | null {
    if (this.activeId === 'player') {
      const player = this.vehicles.get('player');
      if (!player) return null;
      const pPos = player.getTransform().position;

      let nearest: IVehicle | null = null;
      let nearestDist = BOARD_RADIUS;
      for (const v of this.vehicles.values()) {
        if (v.id === 'player') continue;
        const vPos = v.getTransform().position;
        const d = Math.hypot(vPos.x - pPos.x, vPos.z - pPos.z);
        if (d <= nearestDist) {
          nearestDist = d;
          nearest = v;
        }
      }

      if (nearest) {
        this.switchTo(nearest.id);
        return `Boarded ${nearest.label}`;
      }
      return 'No vehicle nearby (Excavator, Truck & Bikes arrive in Phases 4–5b)';
    }

    // Exit current vehicle onto on-foot worker beside it
    const active = this.getActive();
    const aTf = active.getTransform();
    const player = this.vehicles.get('player') as
      | (IVehicle & { placeBeside?: (x: number, z: number, t: TerrainField) => void })
      | undefined;
    if (player) {
      const sideRad = ((aTf.yaw + 90) * Math.PI) / 180;
      const px = aTf.position.x + Math.sin(sideRad) * 3.2;
      const pz = aTf.position.z + Math.cos(sideRad) * 3.2;
      player.placeBeside?.(px, pz, terrain);
      this.switchTo('player');
      return 'Exited to On Foot';
    }
    return null;
  }

  getAll(): readonly IVehicle[] {
    return Array.from(this.vehicles.values());
  }

  fixedUpdate(
    dt: number,
    input: ControlInput,
    terrain: TerrainField,
    collision: CollisionWorld,
  ): { statusMessage: string | null } {
    let statusMessage: string | null = null;

    if (input.selectVehicleId) {
      this.switchTo(input.selectVehicleId);
    }
    if (input.cycleVehicleJustPressed) {
      this.cycleNext();
    }
    if (input.enterExitJustPressed) {
      statusMessage = this.handleEnterExit(terrain);
    }

    const active = this.getActive();
    if (input.resetJustPressed) {
      active.resetUpright(terrain);
      statusMessage = `Reset ${active.label}`;
    }

    const others = this.getOtherDynamicColliders(active.id);
    active.fixedUpdate(dt, input, terrain, collision, others);

    return { statusMessage };
  }

  updateVisuals(dt: number): void {
    for (const v of this.vehicles.values()) {
      v.updateVisuals(dt);
    }
  }
}
