// 形を変えない頂点をより古い年の歴史の錨へ入れるとき、その年に新しい T 字（頂点が、頂点を共有しない隣の辺の途中に乗る
// 形）ができるなら入れない、という判定。同じ 2 つの面情報の T 字が、別の年や辺の別の場所に前からあっても、新しく
// 増えた T 字を見落とさない。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createLeafFeature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear as Y } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';
import { insertCollinearVertex, NOT_APPLIED } from './shape-neutral-vertex';

const CAL = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');
const v = (id: string, lon: number, lat: number): Vertex => createVertex(asVertexId(id), createCoordinate(lon, lat));

/** 面情報 `id` の履歴。記録は［始まり, 終わり（無ければ null）, 外周の頂点］。 */
function hist(id: string, records: readonly (readonly [number, number | null, readonly Vertex[]])[]): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: {
      entries: records.map(([start, end, corners]) => {
        const ring = createTerritoryRing(asRingId(`r-${id}`), corners.map((c) => c.id));
        const feature = createLeafFeature(asFeatureId(id), createBasicAttributes(id, 0, 9999), COLOR, createShape([ring]));
        return createAnchorEntry(
          createAnchor(asAnchorId(`${id}-${String(start)}`), createAnchorSnapshot([feature], createVertexStore(corners))),
          Y(start),
          end === null ? null : Y(end),
        );
      }),
    },
  };
}

/** K（0..10 × 0..10）。1000 年から終わらない。東の辺は s1(10,0)–s2(10,10)。 */
const K = hist('K', [[1000, null, [v('k0', 0, 0), v('s1', 10, 0), v('s2', 10, 10), v('k3', 0, 10)]]]);
/** K の東に接する W。西の辺は (10,south)–(10,north) で、K と頂点を共有しない（角が K の東の辺の途中に乗れば T 字）。 */
const west = (south: number, north: number): Vertex[] => [
  v('w0', 10, south),
  v('w1', 20, south),
  v('w2', 20, north),
  v('w3', 10, north),
];
/** 1500 年に K の東の辺の途中 (10,5) へ頂点を入れる。 */
const insertAt1500 = (histories: readonly FeatureHistory[]) =>
  insertCollinearVertex(
    histories,
    { a: new Set([asVertexId('s1')]), b: new Set([asVertexId('s2')]) },
    [v('m', 10, 5)],
    Y(1500),
    CAL,
  );

describe('前の年の錨へ頂点を入れると T 字が増えるなら、入れない', () => {
  it('同じ 2 つの面情報の T 字が別の年（1000 年）に前からあっても、1100 年に増える T 字を見落とさない', () => {
    // 1100 年の W は K の東の辺と同じ長さで接する（角は K と同じ座標の別の頂点なので、T 字は無い）。
    const histories = [K, hist('W', [[1000, 1100, west(6, 9)], [1100, 1200, west(0, 10)]])];
    const r = insertAt1500(histories);
    expect(r.notApplied).toBe(NOT_APPLIED.EarlierTJunction);
    expect(r.histories).toBe(histories);
  });

  it('同じ 2 つの面情報の T 字が同じ年の、辺の別の所に前からあっても、増える T 字を見落とさない', () => {
    const histories = [K, hist('W', [[1000, 1200, west(3, 9)]])];
    const r = insertAt1500(histories);
    expect(r.notApplied).toBe(NOT_APPLIED.EarlierTJunction);
    expect(r.histories).toBe(histories);
  });

  it('前からある T 字が増えないなら、前の年の錨へ入れる', () => {
    // W の西の辺は (10,6)–(10,9) で、(10,5) は乗らない。W の角が K の辺の途中に乗る T 字は、前と同じ 2 つのまま。
    const r = insertAt1500([K, hist('W', [[1000, 1200, west(6, 9)]])]);
    expect(r.applied).toBe(true);
    expect(r.histories[0]!.series.entries.map((e) => e.start.year)).toEqual([1000]);
  });
});
