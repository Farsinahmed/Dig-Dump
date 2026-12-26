import { describe, expect, it } from 'vitest';
import { ForestTerrain } from '../src/world/forestTerrain';
import { CollisionWorld } from '../src/world/collisionWorld';
import {
  OUTDOOR_HAUL_PAINT_BAY,
  WORKSHOP_BOUNDS,
  isPointInsideWorkshopRoof,
  isVehicleInWorkshopBay,
} from '../src/world/workshopBay';
import { Excavator } from '../src/vehicles/excavator';
import { MiningHaulTruck } from '../src/vehicles/miningHaulTruck';
import { WheelLoader } from '../src/vehicles/wheelLoader';
import { OffRoadJeep } from '../src/vehicles/offRoadJeep';
import { DirtBike } from '../src/vehicles/dirtBike';
import { Vec3 } from 'playcanvas';
import type { ControlInput } from '../src/vehicles/types';

function idleInput(): ControlInput {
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
  };
}

describe('Section 3: Enlarged Vehicle Workshop, Swap Animation & Vehicle Paint Persistence', () => {
  it('encloses Excavator, Loader, Jeep & Bike inside the bay, recognizes Haul Truck outside apron, and shields interior from rain', () => {
    expect(WORKSHOP_BOUNDS.halfWidth * 2).toBeGreaterThanOrEqual(12.0);
    expect(WORKSHOP_BOUNDS.doorHalfWidth * 2).toBeGreaterThanOrEqual(7.0);
    expect(WORKSHOP_BOUNDS.doorHeight).toBeGreaterThanOrEqual(5.0);

    const cx = WORKSHOP_BOUNDS.centerX;
    const cz = WORKSHOP_BOUNDS.centerZ;
    expect(isVehicleInWorkshopBay('player', cx, cz)).toBe(false);
    expect(isVehicleInWorkshopBay('excavator', cx, cz)).toBe(true);
    expect(isVehicleInWorkshopBay('wheelLoader', cx, cz)).toBe(true);
    expect(isVehicleInWorkshopBay('jeep', cx, cz)).toBe(true);
    expect(isVehicleInWorkshopBay('dirtBike', cx, cz)).toBe(true);

    // Outside workshop interior, only haulTruck on the outdoor paint apron activates bay
    const apronX = (OUTDOOR_HAUL_PAINT_BAY.minX + OUTDOOR_HAUL_PAINT_BAY.maxX) * 0.5;
    const apronZ = (OUTDOOR_HAUL_PAINT_BAY.minZ + OUTDOOR_HAUL_PAINT_BAY.maxZ) * 0.5;
    expect(isVehicleInWorkshopBay('haulTruck', apronX, apronZ)).toBe(true);
    expect(isVehicleInWorkshopBay('jeep', apronX, apronZ)).toBe(false);
    expect(isVehicleInWorkshopBay('excavator', 0, 0)).toBe(false);

    expect(isPointInsideWorkshopRoof(cx, cz)).toBe(true);
    expect(isPointInsideWorkshopRoof(0, 0)).toBe(false);
  });

  it('animates excavator tool swap smoothly and persists attachment + custom paint across serialize/restore', () => {
    const terrain = new ForestTerrain(null, null);
    const collision = new CollisionWorld(1180, null, null, true);

    const excavator = new Excavator(null, null, terrain, null);
    const haulTruck = new MiningHaulTruck(null, null, terrain, null, null);
    const loader = new WheelLoader(null, null, terrain, null, null);
    const jeep = new OffRoadJeep(null, null, terrain, null, null);
    const bike = new DirtBike(null, null, terrain, null, null, new Vec3(-15.5, 0, -13.2));

    excavator.enter();
    excavator.startAttachmentSwap('breaker');
    // Immediately at start, attachment hasn't swapped until mid-swing animation
    expect(excavator.getAttachment()).toBe('bucket');
    for (let i = 0; i < 60; i++) {
      excavator.fixedUpdate(1 / 60, idleInput(), terrain, collision, []);
    }
    expect(excavator.getAttachment()).toBe('breaker');

    excavator.setPaintColor('#E8323C');
    haulTruck.setPaintColor('#2B6CE6');
    loader.setPaintColor('#19C8C8');
    jeep.setPaintColor('#FF781F');
    bike.setPaintColor('#F4F1EA');

    const exc2 = new Excavator(null, null, terrain, null);
    exc2.restore(excavator.serialize());
    expect(exc2.getAttachment()).toBe('breaker');
    expect(exc2.getPaintColor()).toBe('#E8323C');

    const trk2 = new MiningHaulTruck(null, null, terrain, null, null);
    trk2.restore(haulTruck.serialize());
    expect(trk2.getPaintColor()).toBe('#2B6CE6');

    const ldr2 = new WheelLoader(null, null, terrain, null, null);
    ldr2.restore(loader.serialize());
    expect(ldr2.getPaintColor()).toBe('#19C8C8');

    const jp2 = new OffRoadJeep(null, null, terrain, null, null);
    jp2.restore(jeep.serialize());
    expect(jp2.getPaintColor()).toBe('#FF781F');

    const bk2 = new DirtBike(null, null, terrain, null, null, new Vec3(-15.5, 0, -13.2));
    bk2.restore(bike.serialize());
    expect(bk2.getPaintColor()).toBe('#F4F1EA');
  });
});
