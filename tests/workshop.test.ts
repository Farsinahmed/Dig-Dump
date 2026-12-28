import { describe, expect, it } from 'vitest';
import { ForestTerrain } from '../src/world/forestTerrain';
import { CollisionWorld } from '../src/world/collisionWorld';
import { buildForestEnvironment } from '../src/world/forestEnvironment';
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
import { WorkerPlayer } from '../src/vehicles/player';
import { NullGraphicsDevice, Vec3 } from 'playcanvas';
import { ToonMaterialFactory } from '../src/core/toonMaterial';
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

function registerGarageColliders(collision: CollisionWorld): void {
  const wsX = WORKSHOP_BOUNDS.centerX;
  const wsZ = WORKSHOP_BOUNDS.centerZ;
  const wsHW = WORKSHOP_BOUNDS.halfWidth;
  const wsHD = WORKSHOP_BOUNDS.halfDepth;
  const doorHW = WORKSHOP_BOUNDS.doorHalfWidth;
  const pierW = (wsHW - doorHW) * 0.5;
  const pierCX = doorHW + pierW;
  const wallColMaxY = WORKSHOP_BOUNDS.floorY + WORKSHOP_BOUNDS.roofHeight - 0.12;

  collision.addStaticPlatform({
    id: 'ws-floor-deck',
    minX: wsX - wsHW - 0.35,
    maxX: wsX + wsHW + 0.35,
    minZ: wsZ - wsHD - 0.35,
    maxZ: wsZ + wsHD + 0.35,
    ignoreBelowY: -2.0,
    topY: WORKSHOP_BOUNDS.floorTopY,
  });
  collision.addStaticPlatform({
    id: 'ws-solid-roof',
    minX: wsX - wsHW - 0.72,
    maxX: wsX + wsHW + 0.72,
    minZ: wsZ - wsHD - 0.72,
    maxZ: wsZ + wsHD + 0.72,
    ignoreBelowY: WORKSHOP_BOUNDS.roofTopY - 1.35,
    topY: WORKSHOP_BOUNDS.roofTopY,
  });
  collision.addStaticObstacle({
    id: 'ws-wall-back',
    kind: 'obb',
    x: wsX,
    z: wsZ - wsHD,
    halfWidth: wsHW + 0.22,
    halfLength: 0.35,
    yawRad: 0,
    minY: 0,
    maxY: wallColMaxY,
  });
  collision.addStaticObstacle({
    id: 'ws-wall-left',
    kind: 'obb',
    x: wsX - wsHW,
    z: wsZ,
    halfWidth: 0.35,
    halfLength: wsHD + 0.15,
    yawRad: 0,
    minY: 0,
    maxY: wallColMaxY,
  });
  collision.addStaticObstacle({
    id: 'ws-wall-right',
    kind: 'obb',
    x: wsX + wsHW,
    z: wsZ,
    halfWidth: 0.35,
    halfLength: wsHD + 0.15,
    yawRad: 0,
    minY: 0,
    maxY: wallColMaxY,
  });
  collision.addStaticObstacle({
    id: 'ws-pier-fl',
    kind: 'obb',
    x: wsX - pierCX,
    z: wsZ + wsHD,
    halfWidth: pierW + 0.12,
    halfLength: 0.35,
    yawRad: 0,
    minY: 0,
    maxY: wallColMaxY,
  });
  collision.addStaticObstacle({
    id: 'ws-pier-fr',
    kind: 'obb',
    x: wsX + pierCX,
    z: wsZ + wsHD,
    halfWidth: pierW + 0.12,
    halfLength: 0.35,
    yawRad: 0,
    minY: 0,
    maxY: wallColMaxY,
  });
}

describe('Part 2: Enlarged Heavy-Haul Garage, Solid Roof, Flat Hillside & Bay Menus', () => {
  it('sizes doorway & interior for the Mining Haul Truck, keeps floor flat with zero hillside poking, and activates bay menus inside & on apron', () => {
    expect(WORKSHOP_BOUNDS.halfWidth * 2).toBeGreaterThanOrEqual(22.0);
    expect(WORKSHOP_BOUNDS.halfDepth * 2).toBeGreaterThanOrEqual(20.0);
    expect(WORKSHOP_BOUNDS.doorHalfWidth * 2).toBeGreaterThanOrEqual(12.0);
    expect(WORKSHOP_BOUNDS.doorHeight).toBeGreaterThanOrEqual(6.5);

    const terrain = new ForestTerrain(null, null);
    const cx = WORKSHOP_BOUNDS.centerX;
    const cz = WORKSHOP_BOUNDS.centerZ;
    // Check whole garage interior, doorway, west ramp & outer perimeter stay flat at quarry slab level (0.25m)
    for (let z = cz - WORKSHOP_BOUNDS.halfDepth - 2; z <= cz + WORKSHOP_BOUNDS.halfDepth + 2; z += 2) {
      for (let x = cx - WORKSHOP_BOUNDS.halfWidth - 4; x <= cx + WORKSHOP_BOUNDS.halfWidth + 2; x += 2) {
        expect(terrain.sampleHeight(x, z)).toBeCloseTo(0.25, 2);
      }
    }

    expect(isVehicleInWorkshopBay('player', cx, cz)).toBe(false);
    expect(isVehicleInWorkshopBay('excavator', cx, cz)).toBe(true);
    expect(isVehicleInWorkshopBay('wheelLoader', cx, cz)).toBe(true);
    expect(isVehicleInWorkshopBay('jeep', cx, cz)).toBe(true);
    expect(isVehicleInWorkshopBay('dirtBike', cx, cz)).toBe(true);
    expect(isVehicleInWorkshopBay('haulTruck', cx, cz)).toBe(true);

    // Outside workshop interior, only haulTruck on the outdoor paint apron activates bay
    const apronX = (OUTDOOR_HAUL_PAINT_BAY.minX + OUTDOOR_HAUL_PAINT_BAY.maxX) * 0.5;
    const apronZ = (OUTDOOR_HAUL_PAINT_BAY.minZ + OUTDOOR_HAUL_PAINT_BAY.maxZ) * 0.5;
    expect(isVehicleInWorkshopBay('haulTruck', apronX, apronZ)).toBe(true);
    expect(isVehicleInWorkshopBay('jeep', apronX, apronZ)).toBe(false);
    expect(isVehicleInWorkshopBay('excavator', 0, 0)).toBe(false);

    expect(isPointInsideWorkshopRoof(cx, cz)).toBe(true);
    expect(isPointInsideWorkshopRoof(0, 0)).toBe(false);
  });

  it('supports Haul Truck driving in and turning inside while colliding solidly with walls, and supports vehicles & character on the solid roof without falling through', () => {
    const terrain = new ForestTerrain(null, null);
    const collision = new CollisionWorld(1180, null, null, true);
    registerGarageColliders(collision);

    const cx = WORKSHOP_BOUNDS.centerX;
    const cz = WORKSHOP_BOUNDS.centerZ;
    const frontApronZ = WORKSHOP_BOUNDS.centerZ + WORKSHOP_BOUNDS.halfDepth + 5.0;

    // 1) Drive MiningHaulTruck straight through doorway into center of garage, then steer/turn inside
    const haulTruck = new MiningHaulTruck(null, null, terrain, null, null);
    haulTruck.restore({ x: cx, y: terrain.sampleHeight(cx, frontApronZ), z: frontApronZ, yaw: 180 });
    haulTruck.enter();
    const dt = 1 / 60;
    for (let i = 0; i < 120; i++) {
      haulTruck.fixedUpdate(dt, { ...idleInput(), moveZ: 1 }, terrain, collision, []);
    }
    const insideTf = haulTruck.getTransform();
    expect(insideTf.position.z).toBeLessThan(WORKSHOP_BOUNDS.centerZ + WORKSHOP_BOUNDS.halfDepth - 2.0);
    expect(isVehicleInWorkshopBay('haulTruck', insideTf.position.x, insideTf.position.z)).toBe(true);
    const wheelContacts = haulTruck.getGroundContacts?.() ?? [];
    expect(wheelContacts.length).toBeGreaterThanOrEqual(4);
    for (const wc of wheelContacts) {
      expect(wc.y).toBeCloseTo(WORKSHOP_BOUNDS.floorTopY, 1);
    }

    // 2) Turn comfortably inside the 24x22m bay
    const yawBeforeTurn = insideTf.yaw;
    for (let i = 0; i < 90; i++) {
      haulTruck.fixedUpdate(dt, { ...idleInput(), moveZ: 1, moveX: 1 }, terrain, collision, []);
    }
    expect(Math.abs(haulTruck.getTransform().yaw - yawBeforeTurn)).toBeGreaterThan(15);

    // 3) Wall collider blocks Jeep from driving through the side wall
    const jeep = new OffRoadJeep(null, null, terrain, null, null);
    jeep.restore({ x: cx, y: WORKSHOP_BOUNDS.floorTopY, z: cz, yaw: 90 });
    jeep.enter();
    for (let i = 0; i < 140; i++) {
      jeep.fixedUpdate(dt, { ...idleInput(), moveZ: 1 }, terrain, collision, []);
    }
    expect(jeep.getTransform().position.x).toBeLessThan(cx + WORKSHOP_BOUNDS.halfWidth - 0.5);

    // 4) Solid Roof: Jeep and WorkerPlayer placed on roof stand/drive solidly at roofTopY without falling through
    const roofY = WORKSHOP_BOUNDS.roofTopY;
    jeep.restore({ x: cx, y: roofY, z: cz, yaw: 0 });
    for (let i = 0; i < 90; i++) {
      jeep.fixedUpdate(dt, { ...idleInput(), moveZ: 0.35 }, terrain, collision, []);
    }
    expect(jeep.getTransform().position.y).toBeGreaterThanOrEqual(roofY - 0.12);

    const player = new WorkerPlayer(new NullGraphicsDevice(), new ToonMaterialFactory(), terrain);
    player.setWorldYawPosition(cx, roofY, cz, 0, 'standing');
    for (let i = 0; i < 90; i++) {
      player.fixedUpdate(dt, { ...idleInput(), moveZ: 0.4 }, terrain, collision, []);
    }
    expect(player.getTransform().position.y).toBeGreaterThanOrEqual(roofY - 0.08);
    expect(player.getTransform().position.y).toBeLessThanOrEqual(roofY + 0.12);
    void buildForestEnvironment;
  });

  it('animates excavator tool swap smoothly and persists attachment + custom paint across serialize/restore', () => {
    const terrain = new ForestTerrain(null, null);
    const collision = new CollisionWorld(1180, null, null, true);

    const excavator = new Excavator(null, null, terrain, null);
    const haulTruck = new MiningHaulTruck(null, null, terrain, null, null);
    const loader = new WheelLoader(null, null, terrain, null, null);
    const jeep = new OffRoadJeep(null, null, terrain, null, null);
    const bike = new DirtBike(null, null, terrain, null, null, new Vec3(-10.2, 0, -12.6));

    excavator.enter();
    excavator.startAttachmentSwap('breaker');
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

    const bk2 = new DirtBike(null, null, terrain, null, null, new Vec3(-10.2, 0, -12.6));
    bk2.restore(bike.serialize());
    expect(bk2.getPaintColor()).toBe('#F4F1EA');
  });
});
