// 強調する辺の絞り込みを、本物の滑りの計算の結果で確かめる（FR-28）。
import { describe, expect, it } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../../domain/coordinate';
import { constrainSetSlide, constrainSlide, type BoundaryEdge } from '../../domain/editing';

import { touchedBoundaries } from './slide-highlight';

/** 斜めの辺だけでできた面情報。目盛り（1e-7 度）に乗らない位置で止まる。 */
function slanted(seed: number): { edges: BoundaryEdge[]; candidates: { featureId: string; polygon: ReturnType<typeof createCoordinate>[][] }[] } {
  const ring = [0, 1, 2, 3, 4].map((i) => {
    const angle = seed + (2 * Math.PI * i) / 5;
    return createCoordinate(30 + 10 * Math.cos(angle), 10 + 9 * Math.sin(angle));
  });
  const edges = ring.map((a, i) => ({ featureId: 'T', edgeKey: `r:${String(i)}`, a, b: ring[(i + 1) % 5]! }));
  return { edges, candidates: [{ featureId: 'T', polygon: [ring] }] };
}

/** その位置がどの辺からも離れているか（角を回り込んで、もう止められていない）。 */
const clear = (edges: readonly BoundaryEdge[], at: WorldCoordinate) => touchedBoundaries(edges, [at]).length === 0;

describe('止められた頂点には、強調する辺がある', () => {
  it('斜めの辺に止められたとき', () => {
    let stopped = 0;
    for (let i = 0; i < 200; i += 1) {
      const near = slanted(i * 0.031);
      const start = createCoordinate(12, 4 + (i % 13));
      const slid = constrainSlide({ ...near, start, target: createCoordinate(26 + (i % 7), 5 + (i % 11)) });
      if (!slid.collided || clear(near.edges, slid.position)) continue;
      stopped += 1;
      expect(touchedBoundaries(slid.boundaries, [slid.position]).length, String(i)).toBeGreaterThan(0);
    }
    expect(stopped).toBeGreaterThan(80);
  });

  it('一緒に動く頂点が斜めの辺に止められたとき', () => {
    let stopped = 0;
    for (let i = 0; i < 200; i += 1) {
      const near = slanted(i * 0.031);
      const primaryFrom = createCoordinate(12, -40);
      const from = createCoordinate(12, 4 + (i % 13));
      const slid = constrainSetSlide({
        edges: [], candidates: [], start: primaryFrom, primaryFrom,
        target: createCoordinate(26 + (i % 7), -41 + (i % 5)),
        companions: [{ vertexId: 'c', from, ...near }],
      });
      if (!slid.collided) continue;
      stopped += 1;
      const companion = {
        lon: from.lon + slid.position.lon - primaryFrom.lon,
        lat: from.lat + slid.position.lat - primaryFrom.lat,
      };
      expect(touchedBoundaries(slid.boundaries, [slid.position, companion]).length, String(i)).toBeGreaterThan(0);
    }
    expect(stopped).toBeGreaterThan(100);
  });
});
