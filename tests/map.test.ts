import { describe, expect, it } from 'vitest';
import { projectWorldToMap } from '../src/ui/mapRenderer';

describe('World Map real-world coordinate & rotation accuracy', () => {
  it('aligns map forward up and screen-right with PlayCanvas 3D camera orientation', () => {
    // Player at origin facing +Z (mapUpYawDeg = 0)
    // In PlayCanvas right-handed coords looking toward +Z, +X (Bridge at +76, 0) is to screen LEFT (-X_canvas),
    // and -X (Excavator at -15, 0) is to screen RIGHT (+X_canvas)
    const bridge = projectWorldToMap(76, 0, 0, 0, 0, 1, 50, 50);
    expect(bridge.px).toBeCloseTo(50 - 76, 4);
    expect(bridge.py).toBeCloseTo(50, 4);

    // Target 40m dead ahead along +Z projects straight UP (-canvasY)
    const ahead = projectWorldToMap(0, 40, 0, 0, 0, 1, 50, 50);
    expect(ahead.px).toBeCloseTo(50, 4);
    expect(ahead.py).toBeCloseTo(50 - 40, 4);

    // Facing East (+X, mapUpYawDeg = +90): Bridge at (+76, 0) projects straight UP (-canvasY)!
    const bridgeAheadEast = projectWorldToMap(76, 0, 0, 0, 90, 0.5, 50, 50);
    expect(bridgeAheadEast.px).toBeCloseTo(50, 4);
    expect(bridgeAheadEast.py).toBeCloseTo(50 - 38, 4);
  });
});
