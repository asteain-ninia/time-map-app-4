// 下位領域ごと終わる印（B730）を読み取る処理量。印の有無と終わったままの年は地物ごと・錨ごとに参照されるため、
// そのたびに全系列を走査したり、錨の配列をコピーしたりしないことを、記録を読んだ回数で確認する。印の無い
// プロジェクトでも同じ。
import { describe, expect, it } from 'vitest';

import { absorbRepeatedAnchorsAfterEdit } from '../affiliation/absorb-repeated-anchors';
import { endMarked } from '../anchor-series';
import { createCoordinate } from '../coordinate';
import { aggregate, fid, history, leafTile } from '../deletion/fixtures';
import { shareOnBorders } from '../editing/share-on-borders';
import { withLeafShape, type LeafFeature } from '../feature';
import { finishProcessSteps } from '../finish-steps';
import { asRingId, asVertexId } from '../ids';
import { neverExistingRecords } from '../persistence/consistency';
import type { FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex } from '../vertex';

const calendar = getCalendar('gregorian');

/** 要素を読んだ回数を数える配列（走査も、`slice`・`map` での写しも数える）。 */
function counted<T>(items: readonly T[]): { readonly array: readonly T[]; readonly reads: () => number } {
  let reads = 0;
  const array = new Proxy(items, {
    get(target, property, receiver) {
      if (typeof property === 'string' && /^\d+$/.test(property)) reads += 1;
      return Reflect.get(target, property, receiver) as unknown;
    },
  });
  return { array, reads: () => reads };
}

/** 国 `id`（1000〜1500 年）。`marked` なら下位領域ごと終わる。 */
function nation(id: string, marked: boolean): FeatureHistory {
  const made = history(id, [{ year: 1000, end: 1500, features: [aggregate(id)], vertices: [] }]);
  return { ...made, series: { entries: made.series.entries.map((e) => ({ ...e, end: endMarked(e.end!, marked) })) } };
}

/** 数を 4 倍にしたとき、読む回数も約 4 倍に収まる（二乗なら 16 倍）。 */
function expectLinear(readsFor: (count: number) => number): void {
  const [small, large] = [readsFor(100), readsFor(400)];
  expect(small).toBeGreaterThanOrEqual(100);
  expect(large).toBeLessThanOrEqual(5 * small);
}

describe.each([['印が無い', false], ['印がある', true]])('%s', (_, marked) => {
  it('境の頂点を隣と共有する処理は、面ごとに全部の系列を走査しない', () => {
    expectLinear((count) => {
      // L 字の面 L の凹みに、接しない四角形を並べる。各四角形は L を囲む矩形に入るため、どれも
      // 候補になる。
      const corners = ([[-50, -45], [50, -45], [50, -44], [-49, -44], [-49, 45], [-50, 45]] as const)
        .map(([lon, lat], i) => createVertex(asVertexId(`L${String(i)}`), createCoordinate(lon, lat)));
      const ring = createTerritoryRing(asRingId('L'), corners.map((v) => v.id));
      const face = withLeafShape(leafTile('L', 0, 0, 1, 1).feature as LeafFeature, createShape([ring]));
      const { array, reads } = counted([
        nation('N', marked),
        history('L', [{ year: 1000, features: [face], vertices: corners }]),
        ...Array.from({ length: count }, (__, i) => {
          const tile = leafTile(`q${String(i)}`, -48 + (i % 40) * 2, -40 + Math.floor(i / 40) * 2, 1, 1, 'N');
          return history(`q${String(i)}`, [{ year: 1000, features: [tile.feature], vertices: tile.vertices }]);
        }),
      ]);
      const placed = new Map(corners.map((v) => [v.id, new Set([fid('L')])]));
      const after = finishProcessSteps(shareOnBorders(array, placed, timePointYear(1000), calendar, () => asVertexId('new')));
      expect(after).toBe(array);
      return reads();
    });
  });

  it('どの年にも存在しない記録の一覧は、集約地物ごとに全部の系列を走査しない', () => {
    expectLinear((count) => {
      const { array, reads } = counted(Array.from({ length: count }, (__, i) => nation(`N${String(i)}`, marked)));
      expect(neverExistingRecords(array, calendar)).toHaveLength(count);
      return reads();
    });
  });

  it('同じ中身の歴史の錨をまとめる処理は、錨ごとに残りの錨を写さない', () => {
    expectLinear((count) => {
      const tile = leafTile('P', 0, 0, 10, 10, 'N');
      const made = history('P', Array.from({ length: count }, (__, i) => ({ year: 1000 + i * 2, features: [tile.feature], vertices: tile.vertices })));
      const { array, reads } = counted(made.series.entries);
      const after = [nation('N', marked), { featureId: fid('P'), series: { entries: array } }];
      const [, state] = absorbRepeatedAnchorsAfterEdit([], after, calendar);
      // 国が終わる年の錨は、まとめると州がその年から存在しなくなるため残る。
      expect(state!.series.entries.map((e) => e.start.year)).toEqual(marked && count > 250 ? [1000, 1500] : [1000]);
      return reads();
    });
  });
});
