// 変異検査（条件の反転・境の等号外し）で既存の検査が落ちなかった所を固定する。
// 対象は existence.ts と vacated-aggregates.ts。画面の文言には触れない。

import { describe, expect, it } from 'vitest';

import { dropVacatedAggregates } from '../affiliation/vacated-aggregates';
import { aggregate, fid, history, leafTile } from '../deletion/fixtures';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { createVertex } from '../vertex';
import { asVertexId } from '../ids';
import { createCoordinate } from '../coordinate';

import {
  existenceDiff,
  existenceIndexOf,
  existenceIntervals,
  firstOwnerHistories,
} from './existence';

const CAL = getCalendar('gregorian');
const idsOf = (histories: readonly FeatureHistory[]): string[] => histories.map((h) => String(h.featureId));
const spansOf = (histories: readonly FeatureHistory[], id: string) =>
  existenceIntervals(existenceIndexOf(histories, CAL), fid(id)).map((s) => [s.start.year, s.end?.year ?? null]);

describe('existence-mutation-gaps: 同じ地物の系列の重複', () => {
  it('重複があれば先の系列だけを返し、無ければ同じ配列を返す', () => {
    const a = leafTile('a', 0, 0, 8, 8);
    const first = history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]);
    const second = history('a', [{ year: 1200, features: [a.feature], vertices: a.vertices }]);
    const other = history('b', [{ year: 1000, features: [leafTile('b', 20, 0, 8, 8).feature], vertices: [] }]);
    expect(firstOwnerHistories([first, second, other])).toEqual([first, other]);
    const noDup = [first, other];
    expect(firstOwnerHistories(noDup)).toBe(noDup);
  });
});

describe('existence-mutation-gaps: 再び現れる形', () => {
  it('集約地物の記録で再び現れるなら、末端地物として現れたとは言わない', () => {
    const aInP = leafTile('A', 0, 0, 10, 10, 'P');
    const pLeaf = leafTile('P', 0, 0, 10, 10);
    // P は 500〜800 年は末端地物、1000 年からは集約地物。A が 1500〜1800 年に居ない間だけ P が消える。
    const pHistory = history('P', [
      { year: 500, end: 800, features: [pLeaf.feature], vertices: pLeaf.vertices },
      { year: 1000, features: [aggregate('P', ['A'])], vertices: [] },
    ]);
    const before: FeatureHistory[] = [
      pHistory,
      history('A', [{ year: 1000, features: [aInP.feature], vertices: aInP.vertices }]),
    ];
    const after: FeatureHistory[] = [
      pHistory,
      history('A', [
        { year: 1000, end: 1500, features: [aInP.feature], vertices: aInP.vertices },
        { year: 1800, features: [aInP.feature], vertices: aInP.vertices },
      ]),
    ];
    const [change] = existenceDiff(existenceIndexOf(before, CAL), existenceIndexOf(after, CAL), [fid('P')]);
    expect(change!.lost.map((l) => [l.interval.start.year, l.interval.end?.year, l.returnsAt?.year, l.returnsAsLeaf]))
      .toEqual([[1500, 1800, 1800, false]]);
  });
});

describe('existence-mutation-gaps: 所属の輪', () => {
  it('輪の中の集約地物は、輪の外の末端地物と自分の末端地物の記録で存在する区間が決まる', () => {
    const aLeaf = leafTile('A', 0, 0, 10, 10);
    const x = leafTile('x', 40, 0, 8, 8);
    const lInB = leafTile('L', 20, 0, 8, 8, 'B');
    const histories: FeatureHistory[] = [
      history('A', [{ year: 1000, features: [aggregate('A', ['B'], 'B')], vertices: [] }]),
      history('B', [{ year: 1000, features: [aggregate('B', ['A', 'L'], 'A')], vertices: [] }]),
      history('L', [{ year: 1200, features: [lInB.feature], vertices: lInB.vertices }]),
      // A の末端地物の記録は、ほかの系列の歴史の錨に載っている（1000〜1500 年）。
      history('x', [
        { year: 1000, end: 1500, features: [aLeaf.feature, x.feature], vertices: [...aLeaf.vertices, ...x.vertices] },
        { year: 1500, features: [x.feature], vertices: x.vertices },
      ]),
    ];
    expect(spansOf(histories, 'A')).toEqual([[1000, null]]);
    expect(spansOf(histories, 'B')).toEqual([[1000, null]]);
  });
});

describe('vacated-aggregates-mutation-gaps: 空の記録を落とす境目', () => {
  const eInQ = leafTile('e', 0, 0, 8, 8, 'Q');
  const eAlone = leafTile('e', 0, 0, 8, 8);
  /** before では e が Q の下に居て Q が存在し、after では e が離れて Q の空の記録だけが残る。 */
  const before: FeatureHistory[] = [
    history('e', [{ year: 1100, end: 1200, features: [eInQ.feature], vertices: eInQ.vertices }]),
    history('Q', [{ year: 1100, end: 1200, features: [aggregate('Q', ['e'])], vertices: [] }]),
  ];
  const afterWith = (q: FeatureHistory, extra: readonly FeatureHistory[] = []): FeatureHistory[] => [
    // e は Q の記録の年には居らず、ほかの年に存在する。
    history('e', [{ year: 1200, end: 1300, features: [eAlone.feature], vertices: eAlone.vertices }]),
    q,
    ...extra,
  ];
  const emptyQ = history('Q', [{ year: 1100, end: 1200, features: [aggregate('Q', ['e'])], vertices: [] }]);

  it('候補でない上位領域の空の記録は落とさない', () => {
    expect(idsOf(dropVacatedAggregates(before, afterWith(emptyQ), [], CAL))).toEqual(['e', 'Q']);
    expect(idsOf(dropVacatedAggregates(before, afterWith(emptyQ), [fid('Q')], CAL))).toEqual(['e']);
  });

  it('歴史の錨が空の系列は、候補でも落とさない', () => {
    const noEntries: FeatureHistory = { featureId: fid('Q'), series: { entries: [] } };
    expect(idsOf(dropVacatedAggregates(before, afterWith(noEntries), [fid('Q')], CAL))).toEqual(['e', 'Q']);
  });

  it('自分の集約地物の記録だけが載っていない歴史の錨は、空の記録と数えない', () => {
    const twoFeatures = history('Q', [
      { year: 1100, end: 1200, features: [aggregate('Q', ['e']), aggregate('R', [])], vertices: [] },
    ]);
    expect(idsOf(dropVacatedAggregates(before, afterWith(twoFeatures), [fid('Q')], CAL))).toEqual(['e', 'Q']);

    const withVertex = history('Q', [
      {
        year: 1100,
        end: 1200,
        features: [aggregate('Q', ['e'])],
        vertices: [createVertex(asVertexId('v-Q-0'), createCoordinate(0, 0))],
      },
    ]);
    expect(idsOf(dropVacatedAggregates(before, afterWith(withVertex), [fid('Q')], CAL))).toEqual(['e', 'Q']);

    const otherId = history('Q', [{ year: 1100, end: 1200, features: [aggregate('R', [])], vertices: [] }]);
    expect(idsOf(dropVacatedAggregates(before, afterWith(otherId), [fid('Q')], CAL))).toEqual(['e', 'Q']);

    const leafRecord = history('Q', [
      { year: 1100, end: 1200, features: [leafTile('Q', 0, 0, 8, 8).feature], vertices: [] },
    ]);
    expect(idsOf(dropVacatedAggregates(before, afterWith(leafRecord), [fid('Q')], CAL))).toEqual(['e', 'Q']);
  });

  it('上位領域を指す地物がその年に存在すれば落とさず、どの年にも存在しなくても落とさない', () => {
    const c = leafTile('c', 20, 0, 8, 8, 'Q');
    const listedExisting = history('Q', [{ year: 1100, end: 1200, features: [aggregate('Q', ['c'])], vertices: [] }]);
    const cHistory = history('c', [{ year: 1100, end: 1200, features: [c.feature], vertices: c.vertices }]);
    expect(idsOf(dropVacatedAggregates(before, afterWith(listedExisting, [cHistory]), [fid('Q')], CAL)))
      .toEqual(['e', 'Q', 'c']);

    // c は空の集約地物の記録だけで、どの年にも存在しない。それでも Q を指す間は Q を落とさない。
    const cEmpty = history('c', [{ year: 1100, end: 1200, features: [aggregate('c', [], 'Q')], vertices: [] }]);
    expect(idsOf(dropVacatedAggregates(before, afterWith(listedExisting, [cEmpty]), [fid('Q')], CAL)))
      .toEqual(['e', 'Q', 'c']);
  });

  it('直轄領の記録が確定の後の記録で指していれば残し、前の記録だけなら落とす', () => {
    const d = leafTile('d', 40, 0, 8, 8, 'Q');
    const domain = history('d', [
      { year: 900, end: 1000, features: [{ ...d.feature, directDomain: true as const }], vertices: d.vertices },
    ]);
    expect(idsOf(dropVacatedAggregates(before, afterWith(emptyQ, [domain]), [fid('Q')], CAL))).toEqual(['e', 'Q', 'd']);
    expect(idsOf(dropVacatedAggregates([...before, domain], afterWith(emptyQ), [fid('Q')], CAL))).toEqual(['e']);
  });
});
