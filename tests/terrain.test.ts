import { describe, expect, it } from 'vitest';
import { TerrainField, type CellResolution, type ProtectedFootprint } from '../src/world/terrain';
import { ForestTerrain, getClosestRiverPoint } from '../src/world/forestTerrain';
import { getBikeTrackPolyline, getOffRoadClimbPolyline } from '../src/world/bikeTrackAndClimb';
import { migrateSaveState, CURRENT_SCHEMA_VERSION } from '../src/storage/saveManager';

function assertConserved(before: number, after: number, deltaExpected: number, eps = 1e-3): void {
  expect(Number.isFinite(after)).toBe(true);
  expect(Math.abs(after - (before + deltaExpected))).toBeLessThan(eps);
}

describe('TerrainField two-layer volume conservation', () => {
  for (const cellSize of [1.5, 1.0] as CellResolution[]) {
    describe(`cellSize = ${cellSize}m`, () => {
      it('conserves volume through dig into loose and packed ground, relax, and dump', () => {
        const terrain = new TerrainField({ cellSize });
        const initialVol = terrain.getTotalVolumeM3();
        let bucketM3 = 0;

        // Dig in Dig Pit (loose mound + packed ground)
        for (let i = 0; i < 6; i++) {
          const vBefore = terrain.getTotalVolumeM3();
          const dug = terrain.digBrush(-21, 12, 3.0, 2.5);
          expect(dug).toBeGreaterThan(0);
          bucketM3 += dug;
          assertConserved(vBefore, terrain.getTotalVolumeM3(), -dug);
        }

        // Dump onto flat staging area (adds to looseDepth + triggers slope relaxation)
        let truckM3 = bucketM3;
        bucketM3 = 0;
        const vBeforeDump = terrain.getTotalVolumeM3();
        const dumped = terrain.dumpBrush(-8, -14, 3.2, truckM3);
        expect(dumped).toBeGreaterThan(0);
        truckM3 -= dumped;
        assertConserved(vBeforeDump, terrain.getTotalVolumeM3(), dumped);

        // Overall system conservation: ground + bucket + truck === initial
        const systemTotal = terrain.getTotalVolumeM3() + bucketM3 + truckM3;
        expect(Math.abs(systemTotal - initialVol)).toBeLessThan(1e-3);
      });

      it('enforces maxDigDepth and maxPileHeight caps while conserving volume', () => {
        const terrain = new TerrainField({ cellSize, maxDigDepth: 2.0, maxPileHeight: 3.0 });
        const initialVol = terrain.getTotalVolumeM3();
        let bucketM3 = 0;

        // Repeatedly dig at one spot until floor cap stops extraction
        for (let i = 0; i < 30; i++) {
          bucketM3 += terrain.digBrush(-10, -15, 2.5, 4.0);
        }
        const idxCenter = terrain.gridIndex(
          Math.round((-10 + terrain.halfSize) / cellSize),
          Math.round((-15 + terrain.halfSize) / cellSize),
        );
        expect(terrain.baseHeight[idxCenter]).toBeGreaterThanOrEqual(
          terrain.minBaseHeight[idxCenter] - 1e-5,
        );
        assertConserved(initialVol, terrain.getTotalVolumeM3() + bucketM3, 0);

        // Repeatedly dump onto one spot until pile ceiling stops deposition
        let stored = 120;
        let totalDumped = 0;
        const vBeforePiles = terrain.getTotalVolumeM3();
        for (let i = 0; i < 20; i++) {
          const added = terrain.dumpBrush(0, -15, 2.4, Math.min(8.0, stored));
          stored -= added;
          totalDumped += added;
        }
        const idxDump = terrain.gridIndex(
          Math.round((0 + terrain.halfSize) / cellSize),
          Math.round((-15 + terrain.halfSize) / cellSize),
        );
        expect(terrain.surfaceHeightAtIndex(idxDump)).toBeLessThanOrEqual(
          terrain.maxSurfaceHeight[idxDump] + 1e-4,
        );
        assertConserved(vBeforePiles, terrain.getTotalVolumeM3(), totalDumped);
      });

      it('slope relaxation moves only looseDepth and keeps solid terraces/ramps sharp', () => {
        const terrain = new TerrainField({ cellSize });
        const baseSnapshot = new Float32Array(terrain.baseHeight);

        // Pile loose dirt right beside a jump ramp and stepped terraces
        const vBefore = terrain.getTotalVolumeM3();
        const added = terrain.dumpBrush(16, -12, 3.0, 12.0);
        const vAfterDump = terrain.getTotalVolumeM3();
        assertConserved(vBefore, vAfterDump, added);

        // Run extra aggressive relaxation passes
        terrain.relaxLooseDirt(0, terrain.cellsPerSide, 0, terrain.cellsPerSide, [], 10);
        assertConserved(vAfterDump, terrain.getTotalVolumeM3(), 0);

        // baseHeight across the entire map must be bit-identical
        for (let i = 0; i < baseSnapshot.length; i++) {
          expect(terrain.baseHeight[i]).toBe(baseSnapshot[i]);
        }
      });

      it('protects ground under vehicle circle & OBB footprints during dig, relax, and dump', () => {
        const terrain = new TerrainField({ cellSize });
        const footprints: ProtectedFootprint[] = [
          { kind: 'circle', x: -12, z: -14, radius: 2.8 },
          { kind: 'obb', x: 2, z: -16, halfWidth: 2.0, halfLength: 3.5, yawRad: 0.4 },
        ];

        const protectedIndices: number[] = [];
        for (let iz = 0; iz < terrain.vertsPerSide; iz++) {
          const z = terrain.gridToWorldZ(iz);
          for (let ix = 0; ix < terrain.vertsPerSide; ix++) {
            const x = terrain.gridToWorldX(ix);
            const inCircle = Math.hypot(x + 12, z + 14) <= 2.8;
            const dx = x - 2;
            const dz = z + 16;
            const c = Math.cos(-0.4);
            const s = Math.sin(-0.4);
            const lx = dx * c - dz * s;
            const lz = dx * s + dz * c;
            const inObb = Math.abs(lx) <= 2.0 && Math.abs(lz) <= 3.5;
            if (inCircle || inObb) {
              protectedIndices.push(terrain.gridIndex(ix, iz));
            }
          }
        }
        expect(protectedIndices.length).toBeGreaterThan(0);

        const initialProtectedH = protectedIndices.map((idx) => terrain.surfaceHeightAtIndex(idx));
        const v0 = terrain.getTotalVolumeM3();

        // Attempt dig overlapping circle footprint
        const dug = terrain.digBrush(-10, -14, 4.0, 4.0, footprints);
        assertConserved(v0, terrain.getTotalVolumeM3(), -dug);

        // Attempt dump overlapping OBB footprint
        const v1 = terrain.getTotalVolumeM3();
        const added = terrain.dumpBrush(4, -16, 4.2, 6.0, footprints);
        assertConserved(v1, terrain.getTotalVolumeM3(), added);

        // Verify zero change under every protected cell
        for (let i = 0; i < protectedIndices.length; i++) {
          expect(terrain.surfaceHeightAtIndex(protectedIndices[i])).toBe(initialProtectedH[i]);
        }
      });

      it('conserves volume at map edges and corners', () => {
        const terrain = new TerrainField({ cellSize });
        const edges: [number, number][] = [
          [-60, -60],
          [60, -60],
          [-60, 60],
          [60, 60],
          [0, -60],
          [60, 0],
        ];

        for (const [ex, ez] of edges) {
          const v0 = terrain.getTotalVolumeM3();
          const dug = terrain.digBrush(ex, ez, 3.2, 3.0);
          assertConserved(v0, terrain.getTotalVolumeM3(), -dug);

          const v1 = terrain.getTotalVolumeM3();
          const added = terrain.dumpBrush(ex, ez, 3.2, dug);
          assertConserved(v1, terrain.getTotalVolumeM3(), added);
          expect(Math.abs(added - dug)).toBeLessThan(1e-3);
        }
      });
    });
  }

  it('benchmarks 1.5m vs 1.0m brush deformation performance', () => {
    const results: Record<string, { cells: number; tris: number; avgStrokeMs: number }> = {};

    for (const cellSize of [1.5, 1.0] as CellResolution[]) {
      const terrain = new TerrainField({ cellSize });
      const t0 = performance.now();
      for (let i = 0; i < 20; i++) {
        const dug = terrain.digBrush(-21 + (i % 4), 12, 3.0, 2.0);
        terrain.dumpBrush(-8 + (i % 4), -14, 3.0, dug);
      }
      const elapsed = performance.now() - t0;
      const stats = terrain.getStats();
      results[`${cellSize}m`] = {
        cells: stats.cellsPerSide,
        tris: stats.totalTriangles,
        avgStrokeMs: Number((elapsed / 40).toFixed(3)),
      };
      expect(elapsed).toBeLessThan(2000);
    }

    // Log comparison metrics for Phase 2 resolution review
    console.info('Phase 2 Terrain Cell Benchmark:', JSON.stringify(results));
  });
});

describe('Part 3: Dig Anywhere, Grass Cleanup, Mini-map Data, Seamless Chunk Borders & Sparse Saves', () => {
  it('deforms soil everywhere (forest, hills, riverbanks, bike track, off-road climb) while keeping concrete & cliffs protected', () => {
    const terrain = new ForestTerrain(null, null);
    const rv = getClosestRiverPoint(60, -140);
    const bankX = rv.x - rv.dirZ * (rv.halfWidth + 1.5);
    const bankZ = rv.z + rv.dirX * (rv.halfWidth + 1.5);
    const trackPt = getBikeTrackPolyline(1)[4];
    const climbPt = getOffRoadClimbPolyline(1)[12];

    const soilSpots: Array<[string, number, number]> = [
      ['forest', -160, 140],
      ['hill', 260, -210],
      ['riverbank', bankX, bankZ],
      ['bikeTrack', trackPt.x, trackPt.z],
      ['offRoadSlope', climbPt.x, climbPt.z],
    ];

    for (const [label, x, z] of soilSpots) {
      const before = terrain.sampleHeight(x, z);
      const dug = terrain.digBrush(x, z, 3.0, 5.5);
      expect(dug, `${label} should be diggable`).toBeGreaterThan(2.0);
      const after = terrain.sampleHeight(x, z);
      expect(after, `${label} height should drop`).toBeLessThan(before - 0.15);
      expect(terrain.isSoilDisturbedAt(x, z, 1.8)).toBe(true);
    }

    // Concrete garage floor & bridge abutment remain protected
    expect(terrain.digBrush(-25, -25, 2.5, 4.0)).toBe(0);
    expect(terrain.digBrush(59.5, 0, 2.0, 4.0)).toBe(0);
  });

  it('keeps chunk boundaries seamless, exposes deformed cells for mini-map, and saves only actually changed chunks', () => {
    const terrain = new ForestTerrain(null, null);
    expect(terrain.exportModifiedChunks().length).toBe(0);

    // Dig straddling exact chunk boundary x = -80, z = 0 (corner shared by 4 chunks!)
    const before = terrain.sampleHeight(-80, 0);
    const dug = terrain.digBrush(-80, 0, 3.2, 6.0);
    expect(dug).toBeGreaterThan(2.5);
    expect(terrain.sampleHeight(-80, 0)).toBeLessThan(before - 0.15);

    // Adjacent corner neighbors stay continuous across seam (no cliff/step gap across -80 or 0)
    const hCenter = terrain.sampleHeight(-80, 0);
    const hNegX = terrain.sampleHeight(-80.2, 0);
    const hPosX = terrain.sampleHeight(-79.8, 0);
    expect(Math.abs(hPosX - hCenter)).toBeLessThan(0.18);
    expect(Math.abs(hNegX - hCenter)).toBeLessThan(0.18);

    // Mini-map deformed cell feed includes negative deltaH hole
    const cells = terrain.getModifiedCellsForMap();
    expect(cells.some((c) => c.deltaH < -0.14 && Math.hypot(c.x + 80, c.z) < 6)).toBe(true);

    // Only touched corner chunks (~4) are exported, never all 900 world chunks
    const exported = terrain.exportModifiedChunks();
    expect(exported.length).toBeGreaterThanOrEqual(1);
    expect(exported.length).toBeLessThanOrEqual(4);

    // Track/slope deformation survives IndexedDB migration + importModifiedChunks without getting wiped
    const trackPt = getBikeTrackPolyline(1)[8];
    terrain.digBrush(trackPt.x, trackPt.z, 3.0, 4.5);
    const expectedTrackY = terrain.sampleHeight(trackPt.x, trackPt.z);
    const saved = migrateSaveState({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      savedAt: Date.now(),
      terrain: { cellSize: terrain.cellSize, modifiedChunks: terrain.exportModifiedChunks() },
      activeVehicle: 'excavator',
      vehicles: {},
      dirtMovedM3: 10,
      inventory: {},
      settings: { quality: 'high', muted: false },
    });
    expect(saved).not.toBeNull();
    const reloaded = new ForestTerrain(null, null);
    expect(reloaded.importModifiedChunks(saved!.terrain.modifiedChunks!)).toBe(true);
    expect(reloaded.sampleHeight(trackPt.x, trackPt.z)).toBeCloseTo(expectedTrackY, 3);
  });
});
