import { Quat, Vec3 } from 'playcanvas';
import type { TerrainSurface, ProtectedFootprint } from '../world/terrainTypes';
import type { CollisionWorld, DynamicVehicleCollider } from '../world/collisionWorld';
import type { WorkerPlayer } from './player';
import type { BoardingState, ControlInput, IVehicle, VehicleId } from './types';

const BOARD_RADIUS = 12.0;
const ENTER_DURATION_SEC = 0.24;
const EXIT_DURATION_SEC = 0.24;
const HAUL_LADDER_DURATION_SEC = 0.58;
const MAX_WALK_SEC = 1.15;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * Coordinates registered `IVehicle` instances, realistic walk-to-door/climb-in/seated/exit
 * boarding animations, clear-ground exit spot selection, multi-part vehicle colliders,
 * and footprint protection.
 */
export class VehicleManager {
  private readonly vehicles = new Map<VehicleId, IVehicle>();
  private readonly order: VehicleId[] = [];
  private activeId: VehicleId = 'player';

  private boardingState: BoardingState = 'onFoot';
  private targetVehicleId: VehicleId | null = null;
  private queuedTargetVehicleId: VehicleId | null = null;
  private animTimer = 0;
  private walkTimer = 0;
  private readonly exitPos = new Vec3();
  private exitYawDeg = 0;
  private readonly exitStartPos = new Vec3();
  private readonly exitStartRot = new Quat();

  private readonly animStartPos = new Vec3();
  private readonly animStartRot = new Quat();
  private readonly animEndPos = new Vec3();
  private readonly animEndRot = new Quat();
  private readonly lerpedPos = new Vec3();
  private readonly lerpedRot = new Quat();
  private readonly exitTargetRot = new Quat();
  private readonly walkNormalScratch = new Vec3();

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
      if (vehicle.id === 'player') {
        this.boardingState = 'onFoot';
      } else {
        this.boardingState = 'seated';
        const player = this.getWorkerPlayer();
        player?.setSeated(true);
      }
    }
  }

  private getWorkerPlayer(): WorkerPlayer | null {
    const p = this.vehicles.get('player');
    return p ? (p as unknown as WorkerPlayer) : null;
  }

  getActive(): IVehicle {
    const v = this.vehicles.get(this.activeId);
    if (!v) {
      throw new Error(`Active vehicle '${this.activeId}' is not registered`);
    }
    return v;
  }

  /**
   * Returns the vehicle currently controlled (or the vehicle the player is boarding/seated in),
   * or WorkerPlayer when on foot / walking.
   */
  getActiveId(): VehicleId {
    return this.activeId;
  }

  getBoardingState(): BoardingState {
    return this.boardingState;
  }

  isControlLocked(): boolean {
    return (
      this.boardingState === 'walkingToVehicle' ||
      this.boardingState === 'entering' ||
      this.boardingState === 'exiting'
    );
  }

  isVehicleSeated(): boolean {
    return this.boardingState === 'seated' && this.activeId !== 'player';
  }

  getAll(): readonly IVehicle[] {
    return Array.from(this.vehicles.values());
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
      if (excludeId !== 'player' && v.id === 'player') continue;
      const parts = v.getDynamicColliders();
      for (const part of parts) {
        this.collidersScratch.push(part);
      }
    }
    return this.collidersScratch;
  }

  /**
   * Immediate switch (used on save-state restore at startup so reload does not replay a walk).
   */
  switchImmediate(id: VehicleId): boolean {
    if (!this.vehicles.has(id)) return false;
    this.vehicles.get(this.activeId)?.exit();
    this.activeId = id;
    this.targetVehicleId = null;
    this.queuedTargetVehicleId = null;

    const player = this.getWorkerPlayer();
    if (id === 'player') {
      this.boardingState = 'onFoot';
      player?.setSeated(false, 'standing');
    } else {
      this.boardingState = 'seated';
      player?.setSeated(true, id === 'dirtBike' ? 'bike' : 'cab');
    }
    this.vehicles.get(id)?.enter();
    return true;
  }

  private startWalkToTarget(id: VehicleId, terrain?: TerrainSurface): void {
    const player = this.getWorkerPlayer();
    const target = this.vehicles.get(id);
    if (player && target && terrain && target.getBoardingMountInfo) {
      const mount = target.getBoardingMountInfo(terrain);
      const pPos = player.getPosition();
      const dist = Math.hypot(mount.entryPos.x - pPos.x, mount.entryPos.z - pPos.z);
      if (dist > 7.5) {
        const dx = pPos.x - mount.entryPos.x;
        const dz = pPos.z - mount.entryPos.z;
        const dLen = Math.hypot(dx, dz) || 1;
        const stepBack = 2.6;
        player.placeAt(
          mount.entryPos.x + (dx / dLen) * stepBack,
          mount.entryPos.z + (dz / dLen) * stepBack,
          player.getYawDeg(),
          terrain,
        );
      }
    }
    this.targetVehicleId = id;
    this.boardingState = 'walkingToVehicle';
    this.walkTimer = 0;
  }

  /**
   * Requests boarding/switching to `id` via walk -> climb-in -> seated (or exit to on-foot).
   */
  switchTo(id: VehicleId, terrain?: TerrainSurface, collision?: CollisionWorld): boolean {
    if (!this.vehicles.has(id)) return false;
    if (id === this.activeId && this.boardingState !== 'exiting') return false;

    if (id === 'player') {
      if (this.boardingState === 'walkingToVehicle') {
        // Cancel walk back to on-foot control
        this.boardingState = 'onFoot';
        this.targetVehicleId = null;
        this.queuedTargetVehicleId = null;
        return true;
      }
      if (this.activeId !== 'player' && this.boardingState === 'seated' && terrain && collision) {
        this.beginExiting(terrain, collision);
        return true;
      }
      return this.switchImmediate('player');
    }

    // Switching from another driven vehicle: climb out cleanly first, then walk to target
    if (this.activeId !== 'player' && this.boardingState === 'seated') {
      if (terrain && collision) {
        this.queuedTargetVehicleId = id;
        this.beginExiting(terrain, collision);
        return true;
      }
      return this.switchImmediate(id);
    }

    // Already on foot: begin walking toward target vehicle door/seat (close-in if far across the 2.4km world)
    if (this.boardingState === 'onFoot' || this.boardingState === 'walkingToVehicle') {
      this.startWalkToTarget(id, terrain);
      return true;
    }

    return false;
  }

  cycleNext(terrain?: TerrainSurface, collision?: CollisionWorld): VehicleId {
    if (this.order.length <= 1) return this.activeId;
    const baseId = this.targetVehicleId ?? this.activeId;
    const idx = this.order.indexOf(baseId);
    const nextId = this.order[(idx + 1) % this.order.length];
    this.switchTo(nextId, terrain, collision);
    return nextId;
  }

  /**
   * Handles `F`: if on foot, walk to & board nearest vehicle; if in a vehicle, climb out onto clear ground.
   */
  handleEnterExit(terrain: TerrainSurface, collision: CollisionWorld): string | null {
    if (this.boardingState === 'seated' && this.activeId !== 'player') {
      this.beginExiting(terrain, collision);
      return null;
    }

    if (this.boardingState === 'onFoot' || this.boardingState === 'walkingToVehicle') {
      const player = this.getWorkerPlayer();
      if (!player) return null;
      const pPos = player.getPosition();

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
        this.switchTo(nearest.id, terrain, collision);
        return `Walking to ${nearest.label}...`;
      }
      return 'Move closer to a vehicle (or press 1-6)';
    }

    return null;
  }

  private beginEntering(target: IVehicle, terrain: TerrainSurface): void {
    const player = this.getWorkerPlayer();
    if (!player || !target.getBoardingMountInfo) {
      this.switchImmediate(target.id);
      return;
    }

    const mount = target.getBoardingMountInfo(terrain);
    this.boardingState = 'entering';
    this.animTimer = 0;

    this.animStartPos.copy(player.getPosition());
    this.animStartRot.setFromEulerAngles(0, player.getYawDeg(), 0);
    this.animEndPos.copy(mount.seatNode.getPosition());
    this.animEndRot.copy(mount.seatNode.getRotation());
    player.setClimbingPose(0);
  }

  private beginExiting(terrain: TerrainSurface, collision: CollisionWorld): void {
    const active = this.getActive();
    const player = this.getWorkerPlayer();
    if (!player || !active.getBoardingMountInfo) {
      this.switchImmediate('player');
      return;
    }

    active.exit();
    const mount = active.getBoardingMountInfo(terrain);
    this.exitStartPos.copy(mount.seatNode.getPosition());
    this.exitStartRot.copy(mount.seatNode.getRotation());

    const clearSpot = this.findClearExitSpot(active, terrain, collision);
    this.exitPos.copy(clearSpot);
    const activeTf = active.getTransform();
    const dx = clearSpot.x - activeTf.position.x;
    const dz = clearSpot.z - activeTf.position.z;
    this.exitYawDeg =
      Math.hypot(dx, dz) > 0.2 ? (Math.atan2(dx, dz) * 180) / Math.PI : activeTf.yaw;
    this.exitTargetRot.setFromEulerAngles(0, this.exitYawDeg, 0);

    this.boardingState = 'exiting';
    this.animTimer = 0;
    player.setSeated(true, 'climbing');
    player.setClimbingPose(1);
  }

  private findClearExitSpot(
    vehicle: IVehicle,
    terrain: TerrainSurface,
    collision: CollisionWorld,
  ): Vec3 {
    const mount = vehicle.getBoardingMountInfo?.(terrain);
    const tf = vehicle.getTransform();
    const yawRad = (tf.yaw * Math.PI) / 180;
    const fwdX = Math.sin(yawRad);
    const fwdZ = Math.cos(yawRad);
    const rightX = Math.cos(yawRad);
    const rightZ = -Math.sin(yawRad);

    const dynamicVehicleParts = this.getOtherDynamicColliders('player');
    const candidates: [number, number][] = [];
    if (mount) {
      candidates.push([mount.entryPos.x, mount.entryPos.z]);
    }
    candidates.push(
      [tf.position.x - rightX * 2.5, tf.position.z - rightZ * 2.5],
      [tf.position.x + rightX * 2.5, tf.position.z + rightZ * 2.5],
      [tf.position.x - rightX * 2.4 - fwdX * 1.9, tf.position.z - rightZ * 2.4 - fwdZ * 1.9],
      [tf.position.x + rightX * 2.4 - fwdX * 1.9, tf.position.z + rightZ * 2.4 - fwdZ * 1.9],
      [tf.position.x - fwdX * 3.8, tf.position.z - fwdZ * 3.8],
      [tf.position.x + fwdX * 3.6, tf.position.z + fwdZ * 3.6],
      [tf.position.x - rightX * 3.8, tf.position.z - rightZ * 3.8],
      [tf.position.x + rightX * 3.8, tf.position.z + rightZ * 3.8],
    );

    const maxB = terrain.halfSize - 5;
    for (const [rx, rz] of candidates) {
      const cx = clamp(rx, -maxB, maxB);
      const cz = clamp(rz, -maxB, maxB);
      const gy = terrain.sampleHeight(cx, cz);
      terrain.sampleNormal(cx, cz, this.walkNormalScratch);
      if (this.walkNormalScratch.y < 0.56) continue;
      if (collision.isSpotClear(cx, cz, 0.65, gy, gy + 1.8, dynamicVehicleParts)) {
        return new Vec3(cx, gy, cz);
      }
    }

    const fallbackX = clamp(mount ? mount.entryPos.x : tf.position.x - rightX * 2.6, -maxB, maxB);
    const fallbackZ = clamp(mount ? mount.entryPos.z : tf.position.z - rightZ * 2.6, -maxB, maxB);
    return new Vec3(fallbackX, terrain.sampleHeight(fallbackX, fallbackZ), fallbackZ);
  }

  private stepPassiveVehicles(
    dt: number,
    terrain: TerrainSurface,
    collision: CollisionWorld,
    skipId: VehicleId,
  ): void {
    for (const v of this.vehicles.values()) {
      if (v.id === skipId || v.id === 'player' || !v.passiveUpdate) continue;
      const others = this.getOtherDynamicColliders(v.id);
      v.passiveUpdate(dt, terrain, collision, others);
    }
  }

  private resolveDynamicMomentumCollisions(dt: number, collision: CollisionWorld): void {
    const list = Array.from(this.vehicles.values());
    const playerSeated = this.isVehicleSeated();

    const getSpinePoints = (fp: ProtectedFootprint): { points: Array<[number, number]>; r: number } => {
      if (fp.kind === 'circle') {
        return { points: [[fp.x, fp.z]], r: fp.radius };
      }
      const r = Math.max(0.35, fp.halfWidth);
      const offset = Math.max(0, fp.halfLength - r);
      const s = Math.sin(fp.yawRad);
      const c = Math.cos(fp.yawRad);
      if (offset < 0.25) {
        return { points: [[fp.x, fp.z]], r: Math.max(fp.halfWidth, fp.halfLength) * 0.92 };
      }
      return {
        points: [
          [fp.x + s * offset, fp.z + c * offset],
          [fp.x, fp.z],
          [fp.x - s * offset, fp.z - c * offset],
        ],
        r,
      };
    };

    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (a.id === 'player' && (playerSeated || this.boardingState !== 'onFoot')) continue;
      if (!a.getTotalMassKg || !a.getHorizontalVelocity) continue;
      const colA = a.getCollider();
      const spineA = getSpinePoints(colA);
      const velA = a.getHorizontalVelocity();
      const massA = Math.max(50, a.getTotalMassKg());
      const invMassA = (a.isParkingBrakeOn?.() ? 0.35 : 1.0) / massA;
      const aY = a.getTransform().position.y;

      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        if (b.id === 'player' && (playerSeated || this.boardingState !== 'onFoot')) continue;
        if (!b.getTotalMassKg || !b.getHorizontalVelocity) continue;
        const bY = b.getTransform().position.y;
        if (Math.abs(aY - bY) > 3.6) continue;

        const colB = b.getCollider();
        const velB = b.getHorizontalVelocity();

        // Advance predicted contact slightly (+dt) along relative velocity so fast collisions transfer momentum BEFORE wall-stop
        let bestHit: { nx: number; nz: number; pushX: number; pushZ: number } | null = null;
        let bestMag = -1;
        const pad = 0.16;
        for (const [px, pz] of spineA.points) {
          const predX = px + (velA.vx - velB.vx) * dt;
          const predZ = pz + (velA.vz - velB.vz) * dt;
          const push = collision.pushOutFromFootprint(predX, predZ, spineA.r + pad, colB);
          if (push.hit) {
            const dx = push.x - predX;
            const dz = push.z - predZ;
            const mag = Math.hypot(dx, dz);
            if (mag > bestMag) {
              bestMag = mag;
              bestHit = { nx: push.nx, nz: push.nz, pushX: dx, pushZ: dz };
            }
          }
        }
        if (!bestHit) continue;

        const massB = Math.max(50, b.getTotalMassKg());
        const invMassB = (b.isParkingBrakeOn?.() ? 0.35 : 1.0) / massB;
        const invSum = invMassA + invMassB;
        if (invSum <= 0) continue;

        // `push.nx, push.nz` points out from B toward A; `nAB` points from A -> B
        const nABx = -bestHit.nx;
        const nABz = -bestHit.nz;
        const closingVel = (velA.vx - velB.vx) * nABx + (velA.vz - velB.vz) * nABz;

        // Separate any overlap proportionally by inverse mass (zero interpenetration)
        const realPen = Math.max(0, bestMag - pad);
        if (realPen > 0.01) {
          const sepA = realPen * (invMassA / invSum);
          const sepB = realPen * (invMassB / invSum);
          a.applyDepenetration?.(bestHit.nx * sepA, bestHit.nz * sepA);
          b.applyDepenetration?.(-bestHit.nx * sepB, -bestHit.nz * sepB);
        }

        if (closingVel > 0.08) {
          const minMass = Math.min(massA, massB);
          const restitution = minMass <= 250 ? 0.42 : 0.22;
          const impulseJ = ((1 + restitution) * closingVel) / invSum;
          const dvAx = clamp(-impulseJ * invMassA * nABx, -16, 16);
          const dvAz = clamp(-impulseJ * invMassA * nABz, -16, 16);
          const dvBx = clamp(impulseJ * invMassB * nABx, -16, 16);
          const dvBz = clamp(impulseJ * invMassB * nABz, -16, 16);

          a.applyMomentumImpulse?.(dvAx, dvAz, closingVel, massB);
          b.applyMomentumImpulse?.(dvBx, dvBz, closingVel, massA);
        }
      }
    }
  }

  fixedUpdate(
    dt: number,
    input: ControlInput,
    terrain: TerrainSurface,
    collision: CollisionWorld,
  ): { statusMessage: string | null } {
    let statusMessage: string | null = null;

    if (input.selectVehicleId) {
      this.switchTo(input.selectVehicleId, terrain, collision);
    }
    if (input.cycleVehicleJustPressed) {
      this.cycleNext(terrain, collision);
    }
    if (input.enterExitJustPressed) {
      statusMessage = this.handleEnterExit(terrain, collision);
    }

    const active = this.getActive();
    if (input.resetJustPressed && !this.isControlLocked()) {
      active.resetUpright(terrain);
      statusMessage = `Reset ${active.label}`;
    }

    this.resolveDynamicMomentumCollisions(dt, collision);
    this.stepPassiveVehicles(dt, terrain, collision, active.id);

    const player = this.getWorkerPlayer();

    // Check if the dirt bike just crashed while rider was seated -> eject into ragdoll fall!
    const activeBike = active.id === 'dirtBike' ? (active as unknown as {
      consumeCrashEvent?: () => { x: number; y: number; z: number; vx: number; vy: number; vz: number; yawDeg: number } | null;
    }) : null;
    const crashEv = activeBike?.consumeCrashEvent?.();
    if (crashEv && player && this.boardingState === 'seated') {
      active.exit();
      this.activeId = 'player';
      this.boardingState = 'onFoot';
      this.targetVehicleId = null;
      this.queuedTargetVehicleId = null;
      player.fallFromCrash(crashEv.x, crashEv.y, crashEv.z, crashEv.vx, crashEv.vy, crashEv.vz, crashEv.yawDeg);
      statusMessage = 'Crashed! Getting back up...';
    }

    // Lock vehicle/boarding actions while rider is recovering from a crash
    if (player?.isFallenOrGettingUp() && this.activeId === 'player') {
      this.boardingState = 'onFoot';
      this.targetVehicleId = null;
      const others = this.getOtherDynamicColliders(player.id);
      player.fixedUpdate(dt, input, terrain, collision, others);
      return { statusMessage };
    }

    if (this.boardingState === 'walkingToVehicle' && player && this.targetVehicleId) {
      const target = this.vehicles.get(this.targetVehicleId);
      if (!target || target.id === 'player' || !target.getBoardingMountInfo) {
        this.boardingState = 'onFoot';
        this.targetVehicleId = null;
      } else {
        this.walkTimer += dt;
        const mount = target.getBoardingMountInfo(terrain);
        const others = this.getOtherDynamicColliders(player.id);
        const arrived = player.walkToward(
          mount.entryPos.x,
          mount.entryPos.z,
          dt,
          terrain,
          collision,
          others,
        );
        if (arrived || this.walkTimer >= MAX_WALK_SEC) {
          player.placeAt(mount.entryPos.x, mount.entryPos.z, player.getYawDeg(), terrain);
          this.beginEntering(target, terrain);
        }
      }
      return { statusMessage };
    }

    if (this.boardingState === 'entering' && player && this.targetVehicleId) {
      const target = this.vehicles.get(this.targetVehicleId);
      if (!target || !target.getBoardingMountInfo) {
        this.boardingState = 'onFoot';
        this.targetVehicleId = null;
        return { statusMessage };
      }

      const dur = target.id === 'haulTruck' ? HAUL_LADDER_DURATION_SEC : ENTER_DURATION_SEC;
      this.animTimer += dt;
      const t = clamp(this.animTimer / dur, 0, 1);
      const smooth = t * t * (3 - 2 * t);
      const mount = target.getBoardingMountInfo(terrain);
      this.animEndPos.copy(mount.seatNode.getPosition());
      this.animEndRot.copy(mount.seatNode.getRotation());

      this.lerpedPos.lerp(this.animStartPos, this.animEndPos, smooth);
      this.lerpedPos.y += Math.sin(t * Math.PI) * (target.id === 'haulTruck' ? 0.22 : 0.42);
      this.lerpedRot.slerp(this.animStartRot, this.animEndRot, smooth);
      player.setPoseTransform(this.lerpedPos, this.lerpedRot, 'climbing', smooth);

      if (t >= 1) {
        this.activeId = target.id;
        this.targetVehicleId = null;
        this.boardingState = 'seated';
        target.enter();
        player.setSeated(true, mount.pose);
        player.setPoseTransform(this.animEndPos, this.animEndRot, mount.pose, 1);
        statusMessage = `Boarded ${target.label}`;
      }
      return { statusMessage };
    }

    if (this.boardingState === 'exiting' && player) {
      const dur = active.id === 'haulTruck' ? HAUL_LADDER_DURATION_SEC : EXIT_DURATION_SEC;
      this.animTimer += dt;
      const t = clamp(this.animTimer / dur, 0, 1);
      const smooth = t * t * (3 - 2 * t);

      this.lerpedPos.lerp(this.exitStartPos, this.exitPos, smooth);
      this.lerpedPos.y += Math.sin(t * Math.PI) * (active.id === 'haulTruck' ? 0.22 : 0.42);
      this.lerpedRot.slerp(this.exitStartRot, this.exitTargetRot, smooth);
      player.setPoseTransform(this.lerpedPos, this.lerpedRot, 'climbing', 1 - smooth);

      if (t >= 1) {
        active.exit();
        this.activeId = 'player';
        this.boardingState = 'onFoot';
        player.placeAt(this.exitPos.x, this.exitPos.z, this.exitYawDeg, terrain);
        player.enter();

        if (this.queuedTargetVehicleId && this.queuedTargetVehicleId !== 'player') {
          const nextId = this.queuedTargetVehicleId;
          this.queuedTargetVehicleId = null;
          this.startWalkToTarget(nextId, terrain);
        } else {
          statusMessage = 'Exited to On Foot';
        }
      }
      return { statusMessage };
    }

    // Normal simulation (controls active only when fully onFoot or seated)
    const others = this.getOtherDynamicColliders(active.id);
    active.fixedUpdate(dt, input, terrain, collision, others);

    return { statusMessage };
  }

  updateVisuals(dt: number, terrain?: TerrainSurface): void {
    for (const v of this.vehicles.values()) {
      v.updateVisuals(dt);
    }

    // Keep visibly seated player locked onto active vehicle seat anchor
    const player = this.getWorkerPlayer();
    if (
      player &&
      this.boardingState === 'seated' &&
      this.activeId !== 'player' &&
      terrain
    ) {
      const active = this.getActive();
      const mount = active.getBoardingMountInfo?.(terrain);
      if (mount) {
        player.setPoseTransform(
          mount.seatNode.getPosition(),
          mount.seatNode.getRotation(),
          mount.pose,
          1,
        );
        player.updateVisuals();
      }
    } else if (player && this.activeId === 'player') {
      player.updateVisuals();
    }
  }
}
