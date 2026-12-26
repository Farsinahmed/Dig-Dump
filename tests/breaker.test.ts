import { describe, expect, it } from 'vitest';
import { ForestTerrain } from '../src/world/forestTerrain';
import { CollisionWorld } from '../src/world/collisionWorld';
import { BreakableRockSystem } from '../src/world/breakableRocks';
import { Excavator } from '../src/vehicles/excavator';
import { WheelLoader } from '../src/vehicles/wheelLoader';
import { MiningHaulTruck } from '../src/vehicles/miningHaulTruck';
import type { ControlInput } from '../src/vehicles/types';

function idleInput(overrides: Partial<ControlInput> = {}): ControlInput {
  return {
    moveX: 0,
    moveZ: 0,
    jumpHeld: false,
    jumpJustPressed: false,
    actionHeld: false,
    actionJustPressed: false,
    digJustPressed: false,
    digHeld: false,
    dropJustPressed: false,
    dropHeld: false,
    cancelJobJustPressed: false,
    enterExitJustPressed: false,
    resetJustPressed: false,
    resetCameraJustPressed: false,
    debugCollidersJustPressed: false,
    parkingBrakeJustPressed: false,
    hornJustPressed: false,
    headlightsJustPressed: false,
    bucketLiftHeld: 0,
    bucketLiftDelta: 0,
    bikeVariantJustPressed: false,
    cycleVehicleJustPressed: false,
    selectVehicleId: null,
    pointerX: 0,
    pointerY: 0,
    hasPointer: true,
    tapTriggered: false,
    tapX: 0,
    tapY: 0,
    orbitDeltaX: 0,
    orbitDeltaY: 0,
    zoomDelta: 0,
    isOrbitDragging: false,
    cameraYawRad: 0,
    ...overrides,
  };
}

describe('Section 2: Hydraulic Rock Breaker & Broken Chunk Scooping', () => {
  it('breaks a mineralized boulder into scoopable chunks, removes solid obstacle, and prevents scooping unbroken rock', () => {
    const terrain = new ForestTerrain(null, null);
    const collision = new CollisionWorld(1180, null, null, true);
    const rocks = new BreakableRockSystem(terrain, collision, null, null, [
      {
        id: 'test-ore-1',
        x: 6,
        z: 6,
        sx: 1.4,
        sy: 1.2,
        sz: 1.3,
        yaw: 15,
        kind: 'blockyBoulder',
        crack: 0.95,
        volumeM3: 4.8,
      },
    ]);

    const excavator = new Excavator(null, null, terrain, null);
    const truck = new MiningHaulTruck(null, null, terrain, null, null);
    const loader = new WheelLoader(null, null, terrain, null, null);

    excavator.restore({ x: 1.5, y: 0, z: 6, yaw: 90 });
    excavator.enter();
    truck.restore({ x: 1.5, y: 0, z: 0, yaw: 0 });
    loader.restore({ x: -1, y: 0, z: 6, yaw: 90 });

    excavator.setTransferHost({
      isTruckBedInRange: (x, z) => Math.hypot(x - 1.5, z) < 6,
      getTruckUnloadTarget: () => ({
        center: truck.getBedWorldCenter(),
        topY: truck.getBedTopY(),
        radius: 3.1,
      }),
      isTruckFull: () => truck.isFull(),
      tryLoadNearbyTruck: (_bx, _by, _bz, amt) => truck.addLoadM3(amt),
      onDirtMoved: () => {},
      hasBreakableRockNear: (x, z) => Boolean(rocks.hasRockNear(x, z, 2.2)),
      onBreakerStrike: (x, _y, z, dt) => {
        const r = rocks.applyHammerDamage(x, z, 2.4, 0.55 * dt);
        return { hitRock: r.hitRock, shattered: r.shattered };
      },
      tryScoopBrokenRock: (x, z, radius, maxTake) => rocks.scoopChunks(x, z, radius, maxTake),
    });

    loader.setTransferHost({
      tryLoadDumpTruck: (_bx, _by, _bz, amt) => truck.addLoadM3(amt),
      tryScoopBrokenRock: (x, z, radius, maxTake) => rocks.scoopChunks(x, z, radius, maxTake),
    });

    // Unbroken rock cannot be scooped
    expect(rocks.getIntactCount()).toBe(1);
    expect(rocks.getChunkCount()).toBe(0);
    expect(rocks.scoopChunks(6, 6, 4.0, 5.0)).toBe(0);
    expect(collision.getDebugStaticObstacles().some((o) => o.id === 'breakable-rock-test-ore-1')).toBe(
      true,
    );

    // Switch to Breaker; aiming at empty soil gives helpful prompt
    excavator.setAttachment('breaker');
    excavator.setHoverTarget(-5, terrain.sampleHeight(-5, 6), 6, true, false, false, false);
    const badMsg = excavator.handleAction(
      1 / 60,
      idleInput({ digJustPressed: true, digHeld: true }),
      terrain,
      [],
    );
    expect(badMsg).toBe('Aim at a marked breakable rock');

    // Aim at marked boulder and click-hold to hammer until it splits
    const rockEntry = rocks.getRocks()[0];
    excavator.setHoverTarget(rockEntry.spec.x, rockEntry.y + 0.6, rockEntry.spec.z, true, false, true, true);
    excavator.handleAction(
      1 / 60,
      idleInput({ digJustPressed: true, digHeld: true }),
      terrain,
      [],
    );

    for (let i = 0; i < 420 && rocks.getIntactCount() > 0; i++) {
      excavator.updateVisuals();
      excavator.fixedUpdate(1 / 60, idleInput({ digHeld: true }), terrain, collision, []);
      excavator.handleAction(1 / 60, idleInput({ digHeld: true }), terrain, []);
    }

    expect(rocks.getIntactCount()).toBe(0);
    expect(rocks.getChunkCount()).toBe(6);
    expect(rocks.getTotalBrokenChunkVolumeM3()).toBeCloseTo(4.8, 3);
    expect(collision.getDebugStaticObstacles().some((o) => o.id === 'breakable-rock-test-ore-1')).toBe(
      false,
    );

    // Wheel loader can scoop half of the broken chunks into its bucket & load into Haul Truck
    const takenLoader = rocks.scoopChunks(6, 6, 3.0, 2.0);
    expect(takenLoader).toBeCloseTo(2.0, 3);
    expect(rocks.getTotalBrokenChunkVolumeM3()).toBeCloseTo(2.8, 3);

    // Excavator with Bucket scoops the rest
    excavator.setAttachment('bucket');
    const takenExc = rocks.scoopChunks(6, 6, 3.0, 7.5);
    expect(takenExc).toBeCloseTo(2.8, 3);
    expect(rocks.getTotalBrokenChunkVolumeM3()).toBeCloseTo(0, 3);
    expect(rocks.getChunkCount()).toBe(0);

    // Save/Restore preserves broken rock & remaining chunk count
    const saved = rocks.serialize();
    const rocks2 = new BreakableRockSystem(terrain, new CollisionWorld(1180, null, null, true), null, null, [
      rockEntry.spec,
    ]);
    rocks2.restore(saved);
    expect(rocks2.getIntactCount()).toBe(0);
    expect(rocks2.getChunkCount()).toBe(0);
  });
});
