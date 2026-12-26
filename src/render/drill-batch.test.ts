import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../domain/coordinate';
import { DEFAULT_ADD_STYLE, snapRingPrimitive } from './add-batch';
import { buildDrillPrimitives } from './drill-batch';

const at = createCoordinate(10, 20);
const ring = snapRingPrimitive(at, DEFAULT_ADD_STYLE);

describe('穴あけの吸着の予告', () => {
  it('1 点目を配置する前でも、地物の追加と同じ印を描く', () => {
    expect(buildDrillPrimitives({ region: [], preview: createCoordinate(11, 20), previewSnap: at })).toEqual([ring]);
  });

  it('配置した頂点の印より手前に描く', () => {
    const region = [createCoordinate(0, 0), at];
    expect(buildDrillPrimitives({ region, preview: at, previewSnap: at }).at(-1)).toEqual(ring);
    expect(buildDrillPrimitives({ region, preview: at, previewSnap: null })).not.toContainEqual(ring);
  });
});
