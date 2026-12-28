import type { VehicleId } from '../vehicles/types';
import type { ModifiedMapCell } from '../world/terrainTypes';
import {
  FOREST_BRIDGE,
  FOREST_HALF_SIZE,
  LAKE_CENTER,
  WATERFALL_POS,
  getRiverPathPoints,
} from '../world/forestTerrain';
import {
  OFFROAD_SUMMIT_CENTER,
  getBikeAccessPathPolyline,
  getBikeTrackPolyline,
  getOffRoadClimbPolyline,
} from '../world/bikeTrackAndClimb';

export interface MapVehicleMarker {
  id: VehicleId;
  x: number;
  z: number;
  yawDeg: number;
}

export interface WorldMapRenderOptions {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  centerX: number;
  centerZ: number;
  /** View span in meters across canvas width/height. */
  viewSpanMeters: number;
  /** Map up-vector heading in world yaw degrees (+Z = 0, +X = 90). */
  mapUpYawDeg: number;
  activeId: VehicleId;
  markers: readonly MapVehicleMarker[];
  deformedCells?: readonly ModifiedMapCell[];
  showLabels?: boolean;
  showGrid?: boolean;
}

export interface MapPoint {
  px: number;
  py: number;
}

/**
 * Exact orthogonal world (X, Z) -> 2D map canvas projection matching PlayCanvas
 * right-handed top-down orientation where looking along `mapUpYawDeg` maps forward
 * up (-Y canvas) and screen-right `(-cos, sin)` to +X canvas.
 */
export function projectWorldToMap(
  worldX: number,
  worldZ: number,
  centerX: number,
  centerZ: number,
  mapUpYawDeg: number,
  pxPerMeter: number,
  halfW: number,
  halfH: number,
): MapPoint {
  const rad = (mapUpYawDeg * Math.PI) / 180;
  const fwdX = Math.sin(rad);
  const fwdZ = Math.cos(rad);
  const rightX = -Math.cos(rad);
  const rightZ = Math.sin(rad);

  const dx = worldX - centerX;
  const dz = worldZ - centerZ;

  const rightProj = dx * rightX + dz * rightZ;
  const fwdProj = dx * fwdX + dz * fwdZ;

  return {
    px: halfW + rightProj * pxPerMeter,
    py: halfH - fwdProj * pxPerMeter,
  };
}

export const VEHICLE_MAP_COLORS: Record<string, string> = {
  excavator: '#19c8c8',
  haulTruck: '#f2ae1a',
  wheelLoader: '#f2a91a',
  dirtBike: '#b788ff',
  jeep: '#39b54a',
  player: '#ffffff',
};

/**
 * Draws an accurate metric, rotated real-world map used by both the HUD mini-map
 * and full-screen map overlay.
 */
export function renderWorldMapCanvas(opts: WorldMapRenderOptions): void {
  const { ctx, width, height, centerX, centerZ, viewSpanMeters, mapUpYawDeg, activeId, markers } =
    opts;
  const halfW = width * 0.5;
  const halfH = height * 0.5;
  const pxPerMeter = Math.min(width, height) / Math.max(40, viewSpanMeters);

  const toMap = (wx: number, wz: number) =>
    projectWorldToMap(wx, wz, centerX, centerZ, mapUpYawDeg, pxPerMeter, halfW, halfH);

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#29552b';
  ctx.fillRect(0, 0, width, height);

  // Subtle world boundary box (2.4 km x 2.4 km)
  const corners = [
    toMap(-FOREST_HALF_SIZE, -FOREST_HALF_SIZE),
    toMap(FOREST_HALF_SIZE, -FOREST_HALF_SIZE),
    toMap(FOREST_HALF_SIZE, FOREST_HALF_SIZE),
    toMap(-FOREST_HALF_SIZE, FOREST_HALF_SIZE),
  ];
  ctx.fillStyle = '#336634';
  ctx.beginPath();
  ctx.moveTo(corners[0].px, corners[0].py);
  for (let i = 1; i < 4; i++) ctx.lineTo(corners[i].px, corners[i].py);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Optional metric grid lines on full map (every 200 m)
  if (opts.showGrid) {
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 1;
    for (let g = -1000; g <= 1000; g += 200) {
      const a = toMap(g, -FOREST_HALF_SIZE);
      const b = toMap(g, FOREST_HALF_SIZE);
      ctx.beginPath();
      ctx.moveTo(a.px, a.py);
      ctx.lineTo(b.px, b.py);
      ctx.stroke();

      const c = toMap(-FOREST_HALF_SIZE, g);
      const d = toMap(FOREST_HALF_SIZE, g);
      ctx.beginPath();
      ctx.moveTo(c.px, c.py);
      ctx.lineTo(d.px, d.py);
      ctx.stroke();
    }
  }

  // Base clearing / quarry pad at (0, 0)
  const basePt = toMap(0, 0);
  const baseRad = Math.max(4.5, 42 * pxPerMeter);
  ctx.fillStyle = 'rgba(223, 150, 74, 0.85)';
  ctx.beginPath();
  ctx.arc(basePt.px, basePt.py, baseRad, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#9e3f18';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // Dirt Bike Track access path & closed loop outside NW quarry
  const accessPts = getBikeAccessPathPolyline(2);
  if (accessPts.length > 1) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(138, 74, 32, 0.9)';
    ctx.lineWidth = Math.max(2.2, 7.2 * pxPerMeter);
    ctx.beginPath();
    for (let i = 0; i < accessPts.length; i++) {
      const m = toMap(accessPts[i].x, accessPts[i].z);
      if (i === 0) ctx.moveTo(m.px, m.py);
      else ctx.lineTo(m.px, m.py);
    }
    ctx.stroke();

    ctx.strokeStyle = '#e09850';
    ctx.lineWidth = Math.max(1.2, 4.4 * pxPerMeter);
    ctx.stroke();
  }

  const bikeLoopPts = getBikeTrackPolyline(2);
  if (bikeLoopPts.length > 2) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(138, 74, 32, 0.92)';
    ctx.lineWidth = Math.max(2.8, 9.6 * pxPerMeter);
    ctx.beginPath();
    for (let i = 0; i < bikeLoopPts.length; i++) {
      const m = toMap(bikeLoopPts[i].x, bikeLoopPts[i].z);
      if (i === 0) ctx.moveTo(m.px, m.py);
      else ctx.lineTo(m.px, m.py);
    }
    ctx.closePath();
    ctx.stroke();

    ctx.strokeStyle = '#e89c52';
    ctx.lineWidth = Math.max(1.6, 6.2 * pxPerMeter);
    ctx.stroke();
  }

  // Winding South Off-Road Climb Route & Summit Overlook
  const climbPts = getOffRoadClimbPolyline(2);
  if (climbPts.length > 1) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(104, 62, 30, 0.92)';
    ctx.lineWidth = Math.max(2.2, 8.8 * pxPerMeter);
    ctx.beginPath();
    for (let i = 0; i < climbPts.length; i++) {
      const m = toMap(climbPts[i].x, climbPts[i].z);
      if (i === 0) ctx.moveTo(m.px, m.py);
      else ctx.lineTo(m.px, m.py);
    }
    ctx.stroke();

    ctx.strokeStyle = '#cd8650';
    ctx.lineWidth = Math.max(1.2, 5.2 * pxPerMeter);
    ctx.stroke();
  }

  // Riverbank & variable-width flowing river polygon + Terminal Lake
  const pts = getRiverPathPoints();
  if (pts.length > 1) {
    ctx.fillStyle = '#2ab6dc';
    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const rx = -p.dirZ;
      const rz = p.dirX;
      const m = toMap(p.x - rx * p.halfWidth, p.z - rz * p.halfWidth);
      if (i === 0) ctx.moveTo(m.px, m.py);
      else ctx.lineTo(m.px, m.py);
    }
    for (let i = pts.length - 1; i >= 0; i--) {
      const p = pts[i];
      const rx = -p.dirZ;
      const rz = p.dirX;
      const m = toMap(p.x + rx * p.halfWidth, p.z + rz * p.halfWidth);
      ctx.lineTo(m.px, m.py);
    }
    ctx.closePath();
    ctx.fill();

    // Lake basin
    const lakePt = toMap(LAKE_CENTER.x, LAKE_CENTER.z);
    ctx.fillStyle = '#1b89aa';
    ctx.beginPath();
    ctx.arc(lakePt.px, lakePt.py, Math.max(4, LAKE_CENTER.radius * pxPerMeter), 0, Math.PI * 2);
    ctx.fill();
  }

  // Live Terrain Excavations (dug trenches/holes) & Dumped Spoil Heaps
  if (opts.deformedCells && opts.deformedCells.length > 0) {
    const cellPx = Math.max(2.0, 4.4 * pxPerMeter);
    const halfCell = cellPx * 0.5;
    for (let i = 0; i < opts.deformedCells.length; i++) {
      const c = opts.deformedCells[i];
      const mp = toMap(c.x, c.z);
      if (mp.px < -cellPx || mp.px > width + cellPx || mp.py < -cellPx || mp.py > height + cellPx) {
        continue;
      }
      ctx.fillStyle = c.flooded
        ? 'rgba(32, 149, 196, 0.92)'
        : c.deltaH < 0
          ? 'rgba(91, 35, 13, 0.88)'
          : 'rgba(232, 155, 78, 0.86)';
      ctx.fillRect(mp.px - halfCell, mp.py - halfCell, cellPx, cellPx);
    }
  }

  // Timber Bridge accurately rotated at (76, 0)
  const brA = toMap(FOREST_BRIDGE.x - FOREST_BRIDGE.halfX, FOREST_BRIDGE.z);
  const brB = toMap(FOREST_BRIDGE.x + FOREST_BRIDGE.halfX, FOREST_BRIDGE.z);
  ctx.strokeStyle = '#d8a24a';
  ctx.lineWidth = Math.max(2.5, FOREST_BRIDGE.halfZ * 2 * pxPerMeter);
  ctx.lineCap = 'butt';
  ctx.beginPath();
  ctx.moveTo(brA.px, brA.py);
  ctx.lineTo(brB.px, brB.py);
  ctx.stroke();

  // Waterfall Plunge Pool & Foam Ring at (-860, -880)
  const wfPt = toMap(WATERFALL_POS.x, WATERFALL_POS.z);
  const wfR = Math.max(3.5, 22 * pxPerMeter);
  ctx.fillStyle = '#dcfaff';
  ctx.beginPath();
  ctx.arc(wfPt.px, wfPt.py, wfR, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#7cebff';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  if (opts.showLabels) {
    ctx.font = '700 12px Nunito, system-ui, sans-serif';
    ctx.textAlign = 'center';
    const label = (txt: string, p: MapPoint, dy = -12) => {
      ctx.fillStyle = 'rgba(0,0,0,0.65)';
      ctx.fillText(txt, p.px + 1, p.py + dy + 1);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(txt, p.px, p.py + dy);
    };
    label('Waterfall', wfPt, -wfR - 6);
    label('Quarry Base', basePt, -baseRad - 6);
    label('Lake', toMap(LAKE_CENTER.x, LAKE_CENTER.z), 4);
    if (viewSpanMeters < 1100) {
      label('Bike Track', toMap(-80, -88), -6);
      label('Summit Climb', toMap(OFFROAD_SUMMIT_CENTER.x, OFFROAD_SUMMIT_CENTER.z), 12);
      label('Bridge', toMap(FOREST_BRIDGE.x, FOREST_BRIDGE.z), 15);
    }
  }

  // Vehicle & Player Directional Markers
  for (const m of markers) {
    const pos = toMap(m.x, m.z);
    // Relative heading angle on screen canvas (0 rad = UP = -canvasY, clockwise positive)
    const relRad = ((m.yawDeg - mapUpYawDeg) * Math.PI) / 180;
    const isAct = m.id === activeId;
    const baseRad = isAct ? 6.2 : 4.2;
    const rad = m.id === 'haulTruck' ? baseRad * 1.25 : baseRad;

    ctx.save();
    ctx.translate(pos.px, pos.py);
    // Right in PlayCanvas (+rightProj) vs relYaw: when yaw increases by +delta (turning left in RH? Wait:
    // fwd(yaw) = (sin yaw, cos yaw). For mapUp=0 (fwd=+Z up, right=-X=+canvasX):
    // delta rightProj = -sin(yaw), delta fwdProj = cos(yaw) -> screen x = -sin(relRad), screen y = -cos(relRad)!
    // Rotating canvas by `-relRad` maps `(0, -1)` (canvas UP) to `(+sin(relRad), -cos(relRad))` Wait:
    // canvas rotate(theta) maps (0,-1) to (sin theta, -cos theta)! We want (-sin(relRad), -cos(relRad)), so rotate(-relRad)!
    ctx.rotate(-relRad);

    ctx.fillStyle = VEHICLE_MAP_COLORS[m.id] ?? '#ffffff';
    ctx.strokeStyle = '#111111';
    ctx.lineWidth = isAct ? 1.8 : 1.2;

    ctx.beginPath();
    ctx.moveTo(0, -rad * 1.35);
    ctx.lineTo(rad * 0.85, rad * 0.95);
    ctx.lineTo(0, rad * 0.48);
    ctx.lineTo(-rad * 0.85, rad * 0.95);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // World North (-Z) compass indicator projected directly with identical transform
  const nRef = toMap(centerX, centerZ - 1000);
  const nvx = nRef.px - halfW;
  const nvy = nRef.py - halfH;
  const nLen = Math.hypot(nvx, nvy) || 1;
  const nDist = Math.min(halfW, halfH) - 10;
  const nx = halfW + (nvx / nLen) * nDist;
  const ny = halfH + (nvy / nLen) * nDist;
  ctx.fillStyle = 'rgba(20, 20, 20, 0.72)';
  ctx.beginPath();
  ctx.arc(nx, ny, 7.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ff6b6b';
  ctx.font = '900 9px Nunito, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('N', nx, ny + 0.5);
}
