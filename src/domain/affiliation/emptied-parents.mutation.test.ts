// emptied-parents.ts の変異検査で生き残った分岐を、直接呼んで固定する検査。
//
//   npx vitest run src/domain/affiliation/emptied-parents.mutation.test.ts

import { describe, expect, it } from 'vitest';

import { aggregate, fid, history, leafTile } from '../deletion/fixtures';
import type { ExistenceChange } from '../hierarchy/existence';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';

import {
  childrenToResyncAfterCut,
  emptiedPlansAfterVanish,
  emptiedPlansOfChanges,
  parentsWithin,
  planEmptiedParents,
  planIntervalEmptiedParents,
  recordWindowAt,
  recordsWithMovedParents,
  type EmptiedParentPlan,
} from './emptied-parents';
import { CARRY_DESTINATION, type ParentCarryPlan } from './parent-carry';
import type { TimeInterval } from './series-intervals';

const CAL = getCalendar('gregorian');
const Y = timePointYear;
const iv = (start: number, end: number | null): TimeInterval => ({ start: Y(start), end: end === null ? null : Y(end) });
const years = (intervals: readonly TimeInterval[]) => intervals.map((x) => [x.start.year, x.end?.year ?? null]);
const planShape = (plans: readonly EmptiedParentPlan[]) =>
  plans.map((p) => [String(p.featureId), p.emptiedAtStart, years(p.lost), p.returns.map((t) => t.year)]);

/** P（集約）＞A（末端）。どちらも 1000 年から終わりなし。 */
function parentAndLeaf(): FeatureHistory[] {
  const a = leafTile('A', 0, 0, 10, 10, 'P');
  return [
    history('P', [{ year: 1000, features: [aggregate('P', ['A'])], vertices: [] }]),
    history('A', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
  ];
}

function carryPlan(over: Partial<ParentCarryPlan> = {}): ParentCarryPlan {
  return {
    targetId: fid('A'),
    oldParentId: fid('P'),
    carried: [],
    stopsAt: null,
    cycleAt: null,
    window: [iv(1500, null)],
    absenceCrossings: [],
    splitAt: null,
    ...over,
  };
}

describe('存在の差を計画の形にする', () => {
  const change = (lost: ExistenceChange['lost']): ExistenceChange => ({
    featureId: fid('P'),
    lost,
    gained: [],
    whole: false,
  });
  const lost = (start: number, end: number | null, returnsAt: number | null) => ({
    interval: iv(start, end),
    returnsAt: returnsAt === null ? null : Y(returnsAt),
    returnsAsLeaf: false,
  });

  it('存在しなくなる区間が無ければ計画は無い', () => {
    expect(emptiedPlansOfChanges([change([])], Y(1500), CAL)).toEqual([]);
  });

  it('確定の年から居なくなり戻らなければ、確定の年に消える計画で戻る年は無い', () => {
    expect(planShape(emptiedPlansOfChanges([change([lost(1500, null, null)])], Y(1500), CAL))).toEqual([
      ['P', true, [[1500, null]], []],
    ]);
  });

  it('確定より後の年に居なくなり戻るなら、確定の年には消えず戻る年が並ぶ', () => {
    expect(planShape(emptiedPlansOfChanges([change([lost(1600, 1700, 1700)])], Y(1500), CAL))).toEqual([
      ['P', false, [[1600, 1700]], [1700]],
    ]);
  });

  it('次の区間より前に戻る年だけが戻る年になり、戻らない区間は並ばない', () => {
    const plans = emptiedPlansOfChanges(
      [change([lost(1500, 1600, 1700), lost(1800, 1900, null)])],
      Y(1500),
      CAL,
    );
    expect(planShape(plans)).toEqual([['P', true, [[1500, 1600], [1800, 1900]], [1700]]]);
  });

  it('次の区間が始まった後や、ちょうど次の区間の始まりに戻る年は戻ったことにならない', () => {
    const after = emptiedPlansOfChanges(
      [change([lost(1500, 1600, 1850), lost(1800, 1900, 1900)])],
      Y(1500),
      CAL,
    );
    expect(planShape(after)).toEqual([['P', true, [[1500, 1600], [1800, 1900]], [1900]]]);
    const exactly = emptiedPlansOfChanges(
      [change([lost(1500, 1600, 1800), lost(1800, 1900, 1900)])],
      Y(1500),
      CAL,
    );
    expect(planShape(exactly)).toEqual([['P', true, [[1500, 1600], [1800, 1900]], [1900]]]);
  });
});

describe('形を無くす確定の予告', () => {
  it('唯一の下位領域が居なくなると上位領域が確定の年から居なくなる', () => {
    const before = parentAndLeaf();
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const after: FeatureHistory[] = [
      before[0]!,
      history('A', [{ year: 1000, end: 1500, features: [a.feature], vertices: a.vertices }]),
    ];
    expect(planShape(emptiedPlansAfterVanish(before, () => after, fid('A'), Y(1500), CAL))).toEqual([
      ['P', true, [[1500, null]], []],
    ]);
  });

  it('上位領域を指していない地物では確定を当てずに空を返す', () => {
    const a = leafTile('A', 0, 0, 10, 10);
    const before = [history('A', [{ year: 1000, features: [a.feature], vertices: a.vertices }])];
    const afterOf = () => {
      throw new Error('当ててはいけない');
    };
    expect(emptiedPlansAfterVanish(before, afterOf, fid('A'), Y(1500), CAL)).toEqual([]);
  });

  it('その年に記録の無い地物では確定を当てずに空を返す', () => {
    const afterOf = () => {
      throw new Error('当ててはいけない');
    };
    expect(emptiedPlansAfterVanish(parentAndLeaf(), afterOf, fid('A'), Y(500), CAL)).toEqual([]);
  });
});

describe('所属変更の予告', () => {
  it('唯一の下位領域が最上位へ移ると上位領域が確定の年から居なくなる', () => {
    const plans = planEmptiedParents(
      parentAndLeaf(),
      [carryPlan()],
      { kind: CARRY_DESTINATION.Top },
      Y(1500),
      CAL,
    );
    expect(planShape(plans)).toEqual([['P', true, [[1500, null]], []]]);
  });

  it('元の上位領域が無ければ空を返す', () => {
    const plans = planEmptiedParents(
      parentAndLeaf(),
      [carryPlan({ oldParentId: undefined })],
      { kind: CARRY_DESTINATION.Top },
      Y(1500),
      CAL,
    );
    expect(plans).toEqual([]);
  });

  it('移す地物の所属が既に行き先と同じなら空を返す', () => {
    const a = leafTile('A', 0, 0, 10, 10, 'Q');
    const histories: FeatureHistory[] = [
      history('P', [{ year: 1000, features: [aggregate('P', ['A'])], vertices: [] }]),
      history('A', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
    ];
    const plans = planEmptiedParents(
      histories,
      [carryPlan()],
      { kind: CARRY_DESTINATION.Existing, parentId: fid('Q') },
      Y(1500),
      CAL,
    );
    expect(plans).toEqual([]);
  });
});

describe('移す地物の所属だけを差し替えた記録', () => {
  const parentsOf = (histories: readonly FeatureHistory[]) =>
    histories.map((h) => [
      String(h.featureId),
      h.series.entries.map((e) => [
        e.start.year,
        e.anchor.snapshot.features.map((f) => [String(f.id), f.parentId === undefined ? null : String(f.parentId)]),
      ]),
    ]);

  it('確定の年から先の、移す地物だけの所属を差し替え、ほかの地物と記録はそのまま', () => {
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const b = leafTile('B', 20, 0, 10, 10, 'R');
    const histories: FeatureHistory[] = [
      history('A', [{ year: 1000, features: [a.feature, b.feature], vertices: [...a.vertices, ...b.vertices] }]),
      history('B', [{ year: 1000, features: [b.feature], vertices: b.vertices }]),
    ];
    const moved = recordsWithMovedParents(histories, [carryPlan()], fid('Q'), Y(1500), CAL);
    expect(parentsOf(moved)).toEqual([
      ['A', [[1000, [['A', 'P'], ['B', 'R']]], [1500, [['A', 'Q'], ['B', 'R']]]]],
      ['B', [[1000, [['B', 'R']]]]],
    ]);
    expect(moved[1]).toBe(histories[1]);
  });

  it('錨に移す地物だけが載っていても差し替える', () => {
    const moved = recordsWithMovedParents(parentAndLeaf(), [carryPlan()], fid('Q'), Y(1500), CAL);
    // 並びは [P, A]。A は 1500 年から Q の下。
    expect(parentsOf(moved)[1]).toEqual(['A', [[1000, [['A', 'P']]], [1500, [['A', 'Q']]]]]);
  });

  it('引き継ぎが止まる年からは記録どおりの所属に戻る', () => {
    const moved = recordsWithMovedParents(
      parentAndLeaf(),
      [carryPlan({ stopsAt: Y(1700), window: [iv(1500, 1700)] })],
      fid('Q'),
      Y(1500),
      CAL,
    );
    expect(parentsOf(moved)[1]).toEqual([
      'A',
      [[1000, [['A', 'P']]], [1500, [['A', 'Q']]], [1700, [['A', 'P']]]],
    ]);
  });

  it('新しい所属が効く区間が無ければ記録をそのまま返す', () => {
    const histories = parentAndLeaf();
    expect(recordsWithMovedParents(histories, [carryPlan({ window: [] })], fid('Q'), Y(1500), CAL)).toBe(histories);
  });

  it('移す地物の記録が無ければ記録をそのまま返す', () => {
    const histories = parentAndLeaf();
    const plan = carryPlan({ targetId: fid('Z') });
    expect(recordsWithMovedParents(histories, [plan], fid('Q'), Y(1500), CAL)).toBe(histories);
  });

  it('所属が既に行き先と同じなら記録をそのまま返す', () => {
    const a = leafTile('A', 0, 0, 10, 10, 'Q');
    const histories = [history('A', [{ year: 1000, features: [a.feature], vertices: a.vertices }])];
    expect(recordsWithMovedParents(histories, [carryPlan()], fid('Q'), Y(1500), CAL)).toBe(histories);
  });
});

describe('区間で居なくなる地物の上位領域の計画', () => {
  it('唯一の下位領域が居ない区間だけ上位領域が居なくなり、戻る年が並ぶ', () => {
    const plans = planIntervalEmptiedParents(parentAndLeaf(), fid('A'), [iv(1100, 1200)], CAL);
    expect(planShape(plans)).toEqual([['P', false, [[1100, 1200]], [1200]]]);
  });

  it('居なくなる区間が複数あれば、そのたびに戻る年が並ぶ', () => {
    const plans = planIntervalEmptiedParents(parentAndLeaf(), fid('A'), [iv(1100, 1200), iv(1300, 1400)], CAL);
    expect(planShape(plans)).toEqual([['P', false, [[1100, 1200], [1300, 1400]], [1200, 1400]]]);
  });

  it('戻らない区間では戻る年は並ばない', () => {
    const plans = planIntervalEmptiedParents(parentAndLeaf(), fid('A'), [iv(1100, null)], CAL);
    expect(planShape(plans)).toEqual([['P', false, [[1100, null]], []]]);
  });

  it('居なくなる区間が無い、または上位領域が居なければ空を返す', () => {
    expect(planIntervalEmptiedParents(parentAndLeaf(), fid('A'), [], CAL)).toEqual([]);
    const a = leafTile('A', 0, 0, 10, 10);
    const alone = [history('A', [{ year: 1000, features: [a.feature], vertices: a.vertices }])];
    expect(planIntervalEmptiedParents(alone, fid('A'), [iv(1100, 1200)], CAL)).toEqual([]);
  });

  it('上の上位領域が先に並んでいても、下が居なくなる区間まで上も居なくなる', () => {
    // A は 1000〜1100 年は T の下、1100 年からは B の下。B は T の下。
    // A が 1000〜1200 年居なくなると、B は 1100〜1200 年、T は 1000〜1200 年居なくなる。
    const aUnderT = leafTile('A', 0, 0, 10, 10, 'T');
    const aUnderB = leafTile('A', 0, 0, 10, 10, 'B');
    const histories: FeatureHistory[] = [
      history('A', [
        { year: 1000, features: [aUnderT.feature], vertices: aUnderT.vertices },
        { year: 1100, features: [aUnderB.feature], vertices: aUnderB.vertices },
      ]),
      history('B', [{ year: 1100, features: [aggregate('B', ['A'], 'T')], vertices: [] }]),
      history('T', [{ year: 1000, features: [aggregate('T', ['A', 'B'])], vertices: [] }]),
    ];
    const plans = planIntervalEmptiedParents(histories, fid('A'), [iv(1000, 1200)], CAL);
    expect(planShape(plans)).toEqual([
      ['T', false, [[1000, 1200]], [1200]],
      ['B', false, [[1100, 1200]], [1200]],
    ]);
  });

  it('ほかの下位領域が居る年は上位領域は居なくならない', () => {
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const b = leafTile('B', 20, 0, 10, 10, 'P');
    const histories: FeatureHistory[] = [
      history('P', [{ year: 1000, features: [aggregate('P', ['A', 'B'])], vertices: [] }]),
      history('A', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
      history('B', [{ year: 1000, end: 1150, features: [b.feature], vertices: b.vertices }]),
    ];
    // B が 1150 年まで居るので、P が居なくなるのは 1150〜1200 年だけ。
    const plans = planIntervalEmptiedParents(histories, fid('A'), [iv(1100, 1200)], CAL);
    expect(planShape(plans)).toEqual([['P', false, [[1150, 1200]], [1200]]]);
  });
});

describe('その年に効いている記録の区間', () => {
  it('その年から、効いている記録の終わりまでの区間を返す', () => {
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const histories = [
      history('A', [
        { year: 1000, end: 1200, features: [a.feature], vertices: a.vertices },
        { year: 1200, features: [a.feature], vertices: a.vertices },
      ]),
    ];
    expect(recordWindowAt(histories, fid('A'), Y(1100), CAL)).toEqual(iv(1100, 1200));
    expect(recordWindowAt(histories, fid('A'), Y(1300), CAL)).toEqual(iv(1300, null));
  });

  it('記録が始まる前と、効いている錨にその地物が載っていない年は無い', () => {
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const b = leafTile('B', 20, 0, 10, 10, 'P');
    const histories = [
      history('A', [
        { year: 1000, features: [a.feature], vertices: a.vertices },
        { year: 1200, features: [b.feature], vertices: b.vertices },
      ]),
    ];
    expect(recordWindowAt(histories, fid('A'), Y(500), CAL)).toBeUndefined();
    expect(recordWindowAt(histories, fid('A'), Y(1300), CAL)).toBeUndefined();
    expect(recordWindowAt(histories, fid('Z'), Y(1100), CAL)).toBeUndefined();
  });
});

describe('区間の中で指していた上位領域', () => {
  it('区間と重なる記録で指していた上位領域だけを、重複なしで返す', () => {
    const aUnderP = leafTile('A', 0, 0, 10, 10, 'P');
    const aUnderQ = leafTile('A', 0, 0, 10, 10, 'Q');
    const histories = [
      history('A', [
        { year: 1000, features: [aUnderP.feature], vertices: aUnderP.vertices },
        { year: 1100, features: [aUnderP.feature], vertices: aUnderP.vertices },
        { year: 1200, features: [aUnderQ.feature], vertices: aUnderQ.vertices },
      ]),
    ];
    expect(parentsWithin(histories, fid('A'), [iv(1050, 1150)], CAL)).toEqual([fid('P')]);
    expect(parentsWithin(histories, fid('A'), [iv(1300, 1400)], CAL)).toEqual([fid('Q')]);
    expect(parentsWithin(histories, fid('A'), [iv(500, 600)], CAL)).toEqual([]);
  });

  it('最上位の記録、自分を指す記録、その地物が載っていない錨は数えない', () => {
    const aTop = leafTile('A', 0, 0, 10, 10);
    const aSelf = leafTile('A', 0, 0, 10, 10, 'A');
    const b = leafTile('B', 20, 0, 10, 10, 'R');
    const histories = [
      history('A', [
        { year: 1000, features: [aTop.feature, b.feature], vertices: [...aTop.vertices, ...b.vertices] },
        { year: 1200, features: [aSelf.feature], vertices: aSelf.vertices },
        { year: 1400, features: [b.feature], vertices: b.vertices },
      ]),
    ];
    expect(parentsWithin(histories, fid('A'), [iv(1000, 1600)], CAL)).toEqual([]);
  });
});

describe('切った区間に上位領域だった組', () => {
  it('切った区間と重なる年に指していた上位領域と、切った下位領域の組だけを返す', () => {
    const leaf = (id: string, x: number, parent?: string) => leafTile(id, x, 0, 10, 10, parent);
    const a = leaf('A', 0, 'P');
    const b = leaf('B', 20, 'P');
    const c = leaf('C', 40, 'P');
    const d = leaf('D', 60);
    const e = leaf('E', 80, 'Q');
    const histories: FeatureHistory[] = [
      history('A', [
        { year: 1000, features: [a.feature], vertices: a.vertices },
        { year: 1050, features: [a.feature], vertices: a.vertices },
      ]),
      history('B', [{ year: 1000, features: [b.feature], vertices: b.vertices }]),
      history('C', [{ year: 1000, features: [c.feature], vertices: c.vertices }]),
      history('D', [{ year: 1000, features: [d.feature], vertices: d.vertices }]),
      history('E', [{ year: 2000, features: [e.feature], vertices: e.vertices }]),
    ];
    const plans: EmptiedParentPlan[] = ['A', 'B', 'D', 'E'].map((id) => ({
      featureId: fid(id),
      emptiedAtStart: false,
      lost: [iv(1100, 1200)],
      returns: [],
    }));
    const out = childrenToResyncAfterCut(histories, plans, CAL);
    expect([...out].map(([parent, children]) => [String(parent), [...children].map(String).sort()])).toEqual([
      ['P', ['A', 'B']],
    ]);
  });

  it('計画が無ければ空を返す', () => {
    expect(childrenToResyncAfterCut(parentAndLeaf(), [], CAL)).toEqual(new Map());
  });
});
