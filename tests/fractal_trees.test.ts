import { describe, expect, it } from 'vitest';
import {
  buildFractalTreeRawData,
  type TreeSpecies,
} from '../src/world/fractalTreeBuilder';

describe('Section 4: Procedural 4-level fractal trees & separate leaf cards', () => {
  it('generates 9 distinct seeded variants across 3 species with 4 branching levels, roots, and separate alpha-cutout leaf cards', () => {
    const species: TreeSpecies[] = ['pine', 'oak', 'birch'];
    const signatures = new Set<string>();

    for (let sIdx = 0; sIdx < species.length; sIdx++) {
      const sp = species[sIdx];
      for (let v = 0; v < 3; v++) {
        const seed = 3100 + sIdx * 97 + v * 31;
        const data = buildFractalTreeRawData(sp, v, seed);

        expect(data.branchLevelCount).toBe(4);
        expect(data.rootCount).toBeGreaterThanOrEqual(4);
        expect(data.leafClusterCount).toBeGreaterThanOrEqual(8);
        expect(data.trunkBaseRadius).toBeGreaterThan(0.18);
        expect(data.maxHeight).toBeGreaterThan(4.5);

        // Separate geometry buffers for wood branches vs leaf cards
        expect(data.branchPositions.length).toBeGreaterThan(300);
        expect(data.leafPositions.length).toBeGreaterThan(150);
        expect(data.branchIndices.length).toBeGreaterThan(200);
        expect(data.leafIndices.length).toBeGreaterThan(100);

        // Check flared root vertices extend into the ground (minY < 0)
        let minY = Infinity;
        for (let i = 1; i < data.branchPositions.length; i += 3) {
          if (data.branchPositions[i] < minY) minY = data.branchPositions[i];
        }
        expect(minY).toBeLessThan(-0.1);

        // Check leaf cards have color variation across RGB entries
        const uniqueColors = new Set<number>();
        for (let i = 0; i < data.leafColors.length; i += 4) {
          uniqueColors.add(
            (data.leafColors[i] << 16) | (data.leafColors[i + 1] << 8) | data.leafColors[i + 2],
          );
        }
        expect(uniqueColors.size).toBeGreaterThanOrEqual(3);

        // Each seeded variant must produce unique vertex silhouettes
        const sig = `${sp}:${data.branchPositions.length}:${data.branchPositions[15].toFixed(3)}:${data.leafPositions[7].toFixed(3)}`;
        expect(signatures.has(sig)).toBe(false);
        signatures.add(sig);
      }
    }

    expect(signatures.size).toBe(9);
  });
});
