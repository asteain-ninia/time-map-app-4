// 存続期間の編集で、どの年にも存在しなくなった上位領域の記録を落とすか残すかの境目（B374）。画面からの形は
// `src/ui/app-vacated-aggregates-b374.test.tsx`、乱数の操作の列は `src/ui/interval-vacated-aggregates.property.test.tsx`。

import { describe, expect, it } from 'vitest';

import { changeStart, deleteAnchor } from '../anchor-series';
import { aggregate, fid, history, leafTile } from '../deletion/fixtures';
import { isDirectDomainLeaf } from '../feature';
import { existenceIndexOf, existenceIntervals } from '../hierarchy/existence';
import { neverExistingRecords } from '../persistence/consistency';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';

import { editFeatureInterval } from './interval-edit';

const CAL = getCalendar('gregorian');
const recordOf = (histories: readonly FeatureHistory[], id: string) => histories.find((h) => h.featureId === fid(id));
const spans = (histories: readonly FeatureHistory[], id: string) =>
  existenceIntervals(existenceIndexOf(histories, CAL), fid(id)).map((s) => [s.start.year, s.end?.year ?? null]);
function withoutAnchor(histories: readonly FeatureHistory[], id: string, index: number) {
  const anchorId = recordOf(histories, id)!.series.entries[index]!.anchor.id;
  const edited = editFeatureInterval(histories, fid(id), (series) => deleteAnchor(series, anchorId, CAL), CAL);
  if (!edited.ok) throw new Error(edited.reason?.code ?? '対象が無い');
  return edited;
}

describe('歴史の錨の削除で最後の下位領域を失った上位領域', () => {
  const e = leafTile('e', 0, 0, 8, 8);
  const inQ = leafTile('e', 0, 0, 8, 8, 'Q');
  const d = leafTile('d', 40, 0, 8, 8, 'Q');
  /** e は 1100 年に Q の下へ入る。Q は 1000〜1100 年が空の記録。d は Q の記録の無い年に Q を指す直轄領。 */
  const world = (domain: { year: number; end?: number } | null): readonly FeatureHistory[] => [
    history('e', [
      { year: 1000, features: [e.feature], vertices: e.vertices },
      { year: 1100, end: 1200, features: [inQ.feature], vertices: inQ.vertices },
    ]),
    history('Q', [
      { year: 1000, features: [aggregate('Q')], vertices: [] },
      { year: 1100, end: 1200, features: [aggregate('Q')], vertices: [] },
    ]),
    ...(domain === null ? [] : [history('d', [
      { ...domain, features: [{ ...d.feature, directDomain: true as const }], vertices: d.vertices },
    ])]),
  ];

  it('どこからも指されていなければ、記録も落とす', () => {
    const edited = withoutAnchor(world(null), 'e', 1);
    expect(recordOf(edited.histories, 'Q')).toBeUndefined();
    expect(edited.cascaded.map((c) => [String(c.featureId), c.whole, c.existsNowhere])).toEqual([['Q', true, true]]);
  });

  it('Q の記録より古い年の直轄領の記録に指されていれば、Q の記録と一緒にその記録も落とし、直轄領を現れさせない', () => {
    const before = world({ year: 900, end: 1000 });
    expect(spans(before, 'd')).toEqual([]);
    const edited = withoutAnchor(before, 'e', 1);
    expect(recordOf(edited.histories, 'Q')).toBeUndefined();
    expect(recordOf(edited.histories, 'd')).toBeUndefined();
    expect(recordOf(edited.histories, 'e')?.series.entries.map((x) => [x.start.year, x.end?.year])).toEqual([[1000, 1200]]);
    expect(edited.cascaded.map((c) => [String(c.featureId), c.whole, c.existsNowhere])).toEqual([['Q', true, true]]);
  });

  it('Q の終わった年からの直轄領の記録にだけ指されていれば、記録を落とし、直轄領だった面は印の無い最上位の面として同じ年に残る', () => {
    const before = world({ year: 1200 });
    expect(spans(before, 'd')).toEqual([[1200, null]]);
    const edited = withoutAnchor(before, 'e', 1);
    expect(recordOf(edited.histories, 'Q')).toBeUndefined();
    expect(spans(edited.histories, 'd')).toEqual([[1200, null]]);
    expect(recordOf(edited.histories, 'd')?.series.entries.map((x) => x.anchor.snapshot.features.map((f) => [isDirectDomainLeaf(f), f.parentId])))
      .toEqual([[[false, undefined]]]);
    expect(edited.cascaded.map((c) => [String(c.featureId), c.whole, c.existsNowhere])).toEqual([['Q', true, true]]);
  });

  it('存在しない年と、Q の終わった年からの両方の直轄領の記録に指されていれば、存在しない年の記録だけを Q の記録と一緒に落とす', () => {
    const marked = { features: [{ ...d.feature, directDomain: true as const }], vertices: d.vertices };
    const before = [...world(null), history('d', [{ year: 900, end: 1000, ...marked }, { year: 1200, ...marked }])];
    expect(spans(before, 'd')).toEqual([[1200, null]]);
    const edited = withoutAnchor(before, 'e', 1);
    expect(spans(edited.histories, 'd')).toEqual([[1200, null]]);
    expect(recordOf(edited.histories, 'Q')).toBeUndefined();
    expect(recordOf(edited.histories, 'd')?.series.entries.map((x) => [x.start.year, x.anchor.snapshot.features.map((f) => [isDirectDomainLeaf(f), f.parentId])]))
      .toEqual([[1200, [[false, undefined]]]]);
    expect(recordOf(edited.histories, 'd')?.series.entries[0]?.anchor.snapshot.vertices).toBe(recordOf(before, 'd')!.series.entries[1]!.anchor.snapshot.vertices);
  });
});

describe('上位領域の開始年を動かして、上位領域がどの年にも存在しなくなる', () => {
  const d = leafTile('d', 0, 0, 20, 40, 'P');
  const dInQ = leafTile('d', 0, 0, 20, 40, 'Q');
  const c = leafTile('c', 20, 0, 20, 40, 'P', [d]);
  const cInQ = leafTile('c', 20, 0, 20, 40, 'Q', [d]);
  /** P は 1000 年から。直轄領 d は 1250 年に、州 c は 1300 年に Q の下へ移る。 */
  const before: readonly FeatureHistory[] = [
    history('P', [{ year: 1000, features: [aggregate('P')], vertices: [] }]),
    history('d', [
      { year: 1000, features: [{ ...d.feature, directDomain: true as const }], vertices: d.vertices },
      { year: 1250, features: [dInQ.feature], vertices: dInQ.vertices },
    ]),
    history('c', [
      { year: 1000, features: [c.feature], vertices: c.vertices },
      { year: 1300, features: [cInQ.feature], vertices: cInQ.vertices },
    ]),
    history('Q', [{ year: 1250, features: [aggregate('Q')], vertices: [] }]),
  ];
  const edit = (world: readonly FeatureHistory[] = before) => {
    const anchorId = recordOf(world, 'P')!.series.entries[0]!.anchor.id;
    const edited = editFeatureInterval(world, fid('P'), (series) => changeStart(series, anchorId, timePointYear(1800), CAL), CAL);
    if (!edited.ok) throw new Error(edited.reason?.code ?? '対象が無い');
    return edited;
  };
  /** P を連合 U の下に置く。`other` なら、U の下に別の国 R（州 r）も居る。 */
  const underUnion = (other: boolean): readonly FeatureHistory[] => {
    const r = leafTile('r', 60, 0, 8, 8, 'R');
    return [
      history('P', [{ year: 1000, features: [aggregate('P', 'U')], vertices: [] }]),
      ...before.filter((h) => h.featureId !== fid('P')),
      history('U', [{ year: 1000, features: [aggregate('U')], vertices: [] }]),
      ...(other
        ? [
            history('R', [{ year: 1000, features: [aggregate('R', 'U')], vertices: [] }]),
            history('r', [{ year: 1000, features: [r.feature], vertices: r.vertices }]),
          ]
        : []),
    ];
  };

  it('P だけを持つ連合も、同じ確定でどの年にも存在しなくなるので、記録を一緒に消す', () => {
    const world = underUnion(false);
    expect(spans(world, 'U')).toEqual([[1000, 1300]]);
    const { histories, cascaded } = edit(world);
    expect([recordOf(histories, 'P'), recordOf(histories, 'U')]).toEqual([undefined, undefined]);
    expect(recordOf(histories, 'd')?.series.entries.map((x) => [x.start.year, x.end?.year])).toEqual([[1250, undefined]]);
    expect(cascaded.map((c) => [String(c.featureId), c.whole])).toEqual([['U', true]]);
    expect(neverExistingRecords(histories, CAL)).toEqual([]);
  });

  it('連合にほかの国が残るなら、連合とその国の記録は変えない', () => {
    const world = underUnion(true);
    const { histories } = edit(world);
    expect(recordOf(histories, 'P')).toBeUndefined();
    for (const id of ['U', 'R', 'r', 'Q']) expect(recordOf(histories, id)).toBe(recordOf(world, id));
    expect(spans(histories, 'U')).toEqual([[1000, null]]);
    expect(neverExistingRecords(histories, CAL)).toEqual([]);
  });

  it('P の記録と、地図に出ていない年の直轄領の記録を消し、Q の下へ移った後の記録と州の記録は変えない', () => {
    expect(spans(before, 'd')).toEqual([[1000, null]]);
    const { histories } = edit();
    expect(recordOf(histories, 'P')).toBeUndefined();
    expect(recordOf(histories, 'd')?.series.entries.map((x) => [x.start.year, x.end?.year])).toEqual([[1250, undefined]]);
    expect(recordOf(histories, 'd')?.series.entries[0]).toEqual(recordOf(before, 'd')!.series.entries[1]);
    expect(recordOf(histories, 'd')?.series.entries[0]?.anchor).toBe(recordOf(before, 'd')!.series.entries[1]!.anchor);
    expect(recordOf(histories, 'Q')).toBe(recordOf(before, 'Q'));
    expect(spans(histories, 'd')).toEqual([[1250, null]]);
    expect(spans(histories, 'c')).toEqual([[1000, null]]);
    expect(recordOf(histories, 'c')?.series.entries[1]).toBe(recordOf(before, 'c')!.series.entries[1]);
    expect(recordOf(histories, 'c')?.series.entries[0]?.anchor.snapshot.features.map((f) => f.parentId)).toEqual([undefined]);
    expect(neverExistingRecords(histories, CAL)).toEqual([]);
  });
});

it('その年には存在せずほかの年に存在する国が連合を上位領域に指していても、連合の記録を落とす', () => {
  // Q は 1300 年に a を持って連合 U の下にいて、1400 年からは b を持って最上位。a の 1300 年の歴史の錨を消すと、Q は
  // 1300〜1400 年に存在しなくなり、U はどの年にも存在しなくなる。
  const a = leafTile('a', 0, 0, 8, 8);
  const inQ = leafTile('a', 0, 0, 8, 8, 'Q');
  const b = leafTile('b', 20, 0, 8, 8, 'Q');
  const before = [
    history('a', [
      { year: 1200, features: [a.feature], vertices: a.vertices },
      { year: 1300, end: 1400, features: [inQ.feature], vertices: inQ.vertices },
    ]),
    history('b', [{ year: 1400, features: [b.feature], vertices: b.vertices }]),
    history('Q', [
      { year: 1300, features: [aggregate('Q', 'U')], vertices: [] },
      { year: 1400, features: [aggregate('Q')], vertices: [] },
    ]),
    history('U', [{ year: 1300, end: 1400, features: [aggregate('U')], vertices: [] }]),
  ];
  const { histories } = withoutAnchor(before, 'a', 1);
  expect(recordOf(histories, 'U')).toBeUndefined();
  expect(spans(histories, 'Q')).toEqual([[1400, null]]);
  expect(spans(histories, 'a')).toEqual([[1200, 1400]]);
});
