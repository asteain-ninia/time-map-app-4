import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../anchor-series';
import { aggregate, anchorOf, fid, leafTile } from '../deletion/fixtures';
import { isTopLevelByUser, withChosenParentId, type Feature } from '../feature';
import { existenceIndexOf, type ExistenceIndex } from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar, type Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import { timePointYear, timePointYearMonth, timePointYearMonthDay, type TimePoint } from '../time/time-point';
import { insideAny } from './series-intervals';
import {
  applyParentCarry,
  CARRY_ACROSS_ABSENCE,
  CARRY_DESTINATION,
  firstTimeUnder,
  planParentCarry,
  recordStarts,
  upcomingParentAbsence,
} from './parent-carry';

const calendar = getCalendar('gregorian');

/** 以前と同じ、時点ごとに正規化をやり直す比較。判定対象と最初の結果を照らし合わせる。 */
function referenceStarts(histories: readonly FeatureHistory[]): readonly TimePoint[] {
  const sorted = histories.flatMap((h) => h.series.entries.map((e) => e.start))
    .sort((a, b) => compare(a, b, calendar));
  return sorted.filter((t, i) => i === 0 || compare(sorted[i - 1]!, t, calendar) !== 0);
}

function referenceFirst(
  index: ExistenceIndex, featureId: FeatureId, ancestorId: FeatureId,
  from: TimePoint, until: TimePoint | null, starts: readonly TimePoint[],
): TimePoint | null {
  const times = [from, ...starts.filter(
    (t) => compare(t, from, calendar) > 0 && (until === null || compare(t, until, calendar) < 0),
  )];
  return times.find((time) => {
    const parentOf = (id: FeatureId): FeatureId | undefined =>
      index.spansOf.get(id)?.find(({ interval }) => insideAny(time, [interval], index.calendar))?.parentId;
    const seen = new Set<FeatureId>([featureId]);
    for (let parent = parentOf(featureId); parent !== undefined && !seen.has(parent); parent = parentOf(parent)) {
      if (parent === ancestorId) return true;
      seen.add(parent);
    }
    return false;
  }) ?? null;
}

function history(id: string, records: readonly { start: TimePoint; end: TimePoint | null; parent?: string }[]): FeatureHistory {
  return {
    featureId: fid(id),
    series: { entries: records.map(({ start, end, parent }, i) =>
      createAnchorEntry(anchorOf(`${id}-${String(i)}`, [aggregate(id, [], parent)], []), start, end)) },
  };
}

describe('B247: 所属先の最初の時点を探す判定', () => {
  it('後の月日に初めて入る。区間の終わりは含まず、結果は元の精度・時点を保つ', () => {
    const begin = timePointYear(-1);
    const reached = timePointYearMonthDay(0, 2, 29);
    const back = timePointYearMonth(0, 4);
    const resumes = timePointYearMonthDay(0, 6, 2);
    const histories = [
      history('A', [{ start: begin, end: null }]),
      history('G', [
        { start: begin, end: null }, { start: reached, end: back, parent: 'A' },
        { start: resumes, end: null, parent: 'A' },
      ]),
      history('D', [{ start: begin, end: null, parent: 'G' }]),
    ];
    expect(firstTimeUnder(histories, fid('D'), fid('A'), begin, null, calendar)).toBe(reached);
    expect(firstTimeUnder(histories, fid('D'), fid('A'), begin, reached, calendar)).toBeNull();
    expect(firstTimeUnder(histories, fid('D'), fid('A'), back, resumes, calendar)).toBeNull();
    expect(firstTimeUnder(histories, fid('D'), fid('A'), back, null, calendar)).toBe(resumes);
    const during = timePointYearMonth(0, 3);
    expect(firstTimeUnder(histories, fid('D'), fid('A'), during, back, calendar)).toBe(during);
  });

  it('同じ日に正規化される年・月・日は最初の記録の時点を残す', () => {
    const day = timePointYearMonthDay(0, 1, 1);
    const year = timePointYear(0);
    const month = timePointYearMonth(0, 1);
    const negative = timePointYearMonthDay(-1, 12, 31);
    const histories = [
      history('early-tie', [{ start: day, end: null }]),
      history('D', [{ start: negative, end: null, parent: 'G' }]),
      history('A', [{ start: negative, end: null }]),
      history('G', [{ start: year, end: null, parent: 'A' }]),
      history('late-tie', [{ start: month, end: null }]),
    ];
    const starts = recordStarts(histories, calendar);
    expect(starts).toHaveLength(2);
    expect(starts[0]).toBe(negative);
    expect(starts[1]).toBe(day);
    expect(firstTimeUnder(histories, fid('D'), fid('A'), negative, null, calendar)).toBe(day);
  });

  it('入り直す系列・途切れ・既存の輪・重複系列を含め、以前の比較と同じ時点を返す', () => {
    const fixtures = [
      timePointYear(-2), timePointYearMonth(-1, 2), timePointYearMonthDay(-1, 2, 10),
      timePointYear(0), timePointYearMonth(0, 2), timePointYearMonthDay(0, 2, 29),
      timePointYearMonthDay(0, 4, 10), timePointYear(1), timePointYearMonthDay(1, 12, 31),
    ];
    const ids = ['A', 'D', 'G', 'J', 'N'];
    const idAt = (i: number): FeatureId => fid(ids[i]!);
    let seed = 247004;
    const draw = (n: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % n;
    };
    for (let fixture = 0; fixture < 80; fixture += 1) {
      const histories = ids.map((id) =>
        history(id, fixtures.flatMap((t, i) => {
          if (draw(3) === 0) return [];
          const parent = ids[draw(ids.length + 1)];
          return [{ start: t, end: draw(3) === 0 ? (fixtures[i + 1] ?? null) : null,
            ...(parent === undefined || parent === id ? {} : { parent }) }];
        })),
      );
      if (fixture % 7 === 0) histories.push(history('D', [{ start: fixtures[0]!, end: null, parent: 'A' }]));
      const index = existenceIndexOf(histories, calendar);
      const expectedStarts = referenceStarts(histories);
      const starts = recordStarts(histories, calendar);
      expect(starts).toEqual(expectedStarts);
      starts.forEach((entry, i) => expect(entry).toBe(expectedStarts[i]));
      for (let i = 0; i < 16; i += 1) {
        const feature = idAt(draw(ids.length));
        const ancestor = idAt(draw(ids.length));
        const from = fixtures[draw(fixtures.length)]!;
        const until = fixtures[draw(fixtures.length + 1)] ?? null;
        const ordered = i % 6 === 0 ? [...starts].reverse() : starts;
        expect(firstTimeUnder(histories, feature, ancestor, from, until, calendar, ordered, index))
          .toBe(referenceFirst(index, feature, ancestor, from, until, ordered));
        // 候補を渡さない形（全部の系列の始まりを見る）も、以前の判定と同じ時点を返す。
        expect(firstTimeUnder(histories, feature, ancestor, from, until, calendar, undefined, index))
          .toBe(referenceFirst(index, feature, ancestor, from, until, starts));
        expect(firstTimeUnder(histories, feature, ancestor, from, until, calendar))
          .toBe(referenceFirst(index, feature, ancestor, from, until, starts));
      }
    }
  });

  it('重なる記録の先のものが終わって親が入れ替わる形でも、次に来る記録の始まりを返す', () => {
    // G の記録が 2 つ重なる: X の錨に載った G（0〜10 年、親は X）が先に効き、G 自身の
    // 記録（0 年から、親は A）は 10 年に先のものが終わってから表に出る。10 年に始まる
    // 記録は無いので、答えはその後に最初に来る記録の始まり（20 年の関係の無い地物）になる。
    const unrelatedStart = timePointYear(20);
    const histories: FeatureHistory[] = [
      {
        featureId: fid('X'),
        series: {
          entries: [
            createAnchorEntry(
              anchorOf('x-0', [aggregate('X', []), aggregate('G', [], 'X')], []),
              timePointYear(0),
              timePointYear(10),
            ),
            createAnchorEntry(anchorOf('x-1', [aggregate('X', [])], []), timePointYear(30), null),
          ],
        },
      },
      history('G', [{ start: timePointYear(0), end: null, parent: 'A' }]),
      history('D', [{ start: timePointYear(0), end: null, parent: 'G' }]),
      history('A', [{ start: timePointYear(0), end: null }]),
      history('unrelated', [{ start: unrelatedStart, end: null }]),
    ];
    const index = existenceIndexOf(histories, calendar);
    const starts = recordStarts(histories, calendar);
    expect(firstTimeUnder(histories, fid('D'), fid('A'), timePointYear(0), null, calendar, starts, index))
      .toBe(unrelatedStart);
    // 候補を渡さない形でも同じ。10 年から下に居るが、その区間に記録の始まりが無い間
    // （15 年まで）で区切れば当たらない。
    expect(firstTimeUnder(histories, fid('D'), fid('A'), timePointYear(0), null, calendar, undefined, index))
      .toBe(unrelatedStart);
    expect(firstTimeUnder(histories, fid('D'), fid('A'), timePointYear(0), timePointYear(15), calendar, undefined, index))
      .toBeNull();
    // 始まりの並びが逆でも、渡された順で最初に当たるものを返す（以前と同じ）。
    const reversed = [...starts].reverse();
    expect(firstTimeUnder(histories, fid('D'), fid('A'), timePointYear(0), null, calendar, reversed, index))
      .toBe(referenceFirst(index, fid('D'), fid('A'), timePointYear(0), null, reversed));
    // 10 年の前で区切れば、まだ X の下に居るので当たらない。
    expect(firstTimeUnder(histories, fid('D'), fid('A'), timePointYear(0), timePointYear(10), calendar, starts, index))
      .toBeNull();
  });

  it('関係の無い記録の始まりが何千件あっても、答えは変わらない', () => {
    const reached = timePointYear(3400);
    const histories: FeatureHistory[] = [
      history('A', [{ start: timePointYear(3000), end: null }]),
      history('G', [
        { start: timePointYear(3000), end: null },
        { start: reached, end: null, parent: 'A' },
      ]),
      history('D', [{ start: timePointYear(3000), end: null, parent: 'G' }]),
    ];
    for (let i = 0; i < 3000; i += 1) {
      histories.push(history(`p${String(i)}`, [{ start: timePointYear(3300 + i), end: null }]));
    }
    const index = existenceIndexOf(histories, calendar);
    const starts = recordStarts(histories, calendar);
    // 3400 年に G が A の下へ入る。3300 年から始まる関係の無い記録の始まりが並んでいても、
    // 最初に当たるのは 3400 年そのもの。
    expect(firstTimeUnder(histories, fid('D'), fid('A'), timePointYear(3200), null, calendar, starts, index))
      .toBe(reached);
    expect(firstTimeUnder(histories, fid('D'), fid('ZZ'), timePointYear(3200), null, calendar, starts, index))
      .toBeNull();
    // 候補を渡さない形でも答えは同じで、始まりの一覧は記録 1 式ごとに覚える。
    expect(firstTimeUnder(histories, fid('D'), fid('A'), timePointYear(3200), null, calendar, undefined, index))
      .toBe(reached);
    expect(firstTimeUnder(histories, fid('D'), fid('ZZ'), timePointYear(3200), null, calendar, undefined, index))
      .toBeNull();
    expect(recordStarts(histories, calendar)).toBe(starts);
    expect(recordStarts([...histories], calendar)).not.toBe(starts);
    expect(recordStarts([...histories], calendar)).toEqual(starts);
  });
});

describe('B389: 選び直した最上位で引き継ぎを止める', () => {
  const historiesWithMarks = (marks: readonly boolean[]): readonly FeatureHistory[] => {
    const { feature, vertices } = leafTile('A', 0, 0, 10, 10);
    const years = [1200, 1900, 1950, 2000];
    return [{
      featureId: fid('A'),
      series: { entries: years.map((year, i) => createAnchorEntry(
        anchorOf(`a-${String(year)}`, [marks[i] === true ? withChosenParentId(feature, undefined) : feature], vertices),
        timePointYear(year),
        null,
      )) },
    }];
  };
  const planAt1500 = (marks: readonly boolean[]) =>
    planParentCarry(
      historiesWithMarks(marks),
      [fid('A')],
      { kind: CARRY_DESTINATION.Existing, parentId: fid('U') },
      timePointYear(1500),
      calendar,
    )[0]!;

  it('印の無い最上位を挟んで印が再び付いた記録は、選び直しとして止める', () => {
    const plan = planAt1500([true, false, true, true]);
    expect(plan.carried).toEqual([timePointYear(1900)]);
    expect(plan.stopsAt).toEqual(timePointYear(1950));
  });

  it('印が続く記録は、元の印の写しとして引き継ぐ', () => {
    const plan = planAt1500([true, true, true, true]);
    expect(plan.carried).toEqual([timePointYear(1900), timePointYear(1950), timePointYear(2000)]);
    expect(plan.stopsAt).toBeNull();
  });
});

describe('B389: 形だけ無い期間を越えるかどうかを選ぶ（復活裁定 1=(エ)）', () => {
  // A（子 C を持つ集約地物）は記録が連続したまま、C が終わる 2100〜2300 年は
  // 存在しないと読む。1500 年に A を U の下へ移す。
  const histories = (): readonly FeatureHistory[] => {
    const c = leafTile('C', 0, 0, 10, 10, 'A');
    return [
      {
        featureId: fid('A'),
        series: {
          entries: [
            createAnchorEntry(anchorOf('a-1500', [aggregate('A', ['C'])], []), timePointYear(1500), null),
          ],
        },
      },
      {
        featureId: fid('C'),
        series: {
          entries: [
            createAnchorEntry(anchorOf('c-1500', [c.feature], c.vertices), timePointYear(1500), timePointYear(2100)),
            createAnchorEntry(anchorOf('c-2300', [c.feature], c.vertices), timePointYear(2300), null),
          ],
        },
      },
    ];
  };
  const plan = (carryAcrossAbsence?: (typeof CARRY_ACROSS_ABSENCE)[keyof typeof CARRY_ACROSS_ABSENCE]) =>
    planParentCarry(
      histories(),
      [fid('A')],
      { kind: CARRY_DESTINATION.Existing, parentId: fid('U') },
      timePointYear(1500),
      calendar,
      undefined,
      carryAcrossAbsence === undefined ? {} : { carryAcrossAbsence },
    )[0]!;

  it('越える所を計画に持たせ、選択が無ければ従来どおり越える', () => {
    const p = plan();
    expect(p.absenceCrossings).toEqual([
      { absentFrom: timePointYear(2100), reappearsAt: timePointYear(2300) },
    ]);
    expect(p.stopsAt).toBeNull();
    expect(p.splitAt).toBeNull();
  });

  it('止める選択では再び現れる年で止まり、錨を割って後ろ側は記録どおりに保つ', () => {
    const p = plan(CARRY_ACROSS_ABSENCE.Stop);
    expect(p.stopsAt).toEqual(timePointYear(2300));
    expect(p.splitAt).toEqual(timePointYear(2300));
    const applied = applyParentCarry(histories(), [p], () => fid('U'), calendar);
    const a = applied.find((h) => h.featureId === fid('A'))!;
    expect(a.series.entries.map((e) => e.start)).toEqual([timePointYear(1500), timePointYear(2300)]);
    const parentAt = (i: number) =>
      a.series.entries[i]!.anchor.snapshot.features.find((f) => f.id === fid('A'))?.parentId;
    // 前側は確定の側が書き換えるのでここでは元のまま。後ろ側も元のまま（最上位）。
    expect(parentAt(0)).toBeUndefined();
    expect(parentAt(1)).toBeUndefined();
  });
});

describe('変異検査で残った境目（parent-carry）', () => {
  const leafHistory = (
    id: string,
    records: readonly { start: number; end?: number | null; parent?: string }[],
  ): FeatureHistory => ({
    featureId: fid(id),
    series: {
      entries: records.map(({ start, end, parent }, i) => {
        const tile = leafTile(id, 0, 0, 10, 10, parent);
        return createAnchorEntry(
          anchorOf(`${id}-${String(i)}`, [tile.feature], tile.vertices),
          timePointYear(start),
          end === undefined || end === null ? null : timePointYear(end),
        );
      }),
    },
  });

  it('重なる記録が何枚も終わる順でも、親の移り変わりを取り違えない', () => {
    // G の記録がほかの地物の錨に重なって載り、先に効く記録が終わるたびに次の記録の親が出る。
    const overlapping = (
      spans: readonly { start: number; end: number; parent: string }[],
      unrelatedStarts: readonly number[],
    ): readonly FeatureHistory[] => [
      ...spans.map((span, i): FeatureHistory => ({
        featureId: fid(`X${String(i)}`),
        series: {
          entries: [
            createAnchorEntry(
              anchorOf(`x${String(i)}`, [aggregate(`X${String(i)}`, []), aggregate('G', [], span.parent)], []),
              timePointYear(span.start),
              timePointYear(span.end),
            ),
          ],
        },
      })),
      history('D', [{ start: timePointYear(0), end: null, parent: 'G' }]),
      history('A', [{ start: timePointYear(0), end: null }]),
      ...unrelatedStarts.map((start, i) => history(`u${String(i)}`, [{ start: timePointYear(start), end: null }])),
    ];
    // 35 年からは X の下のまま（A の下には戻らない）。
    const first = overlapping(
      [
        { start: 5, end: 35, parent: 'X' },
        { start: 0, end: 30, parent: 'A' },
        { start: 0, end: 50, parent: 'X' },
        { start: 0, end: 40, parent: 'A' },
        { start: 0, end: 20, parent: 'A' },
      ],
      [36],
    );
    expect(firstTimeUnder(first, fid('D'), fid('A'), timePointYear(6), null, calendar)).toBeNull();
    // 35 年から A の下に入り、36 年の記録の始まりで答える。
    const second = overlapping(
      [
        { start: 5, end: 35, parent: 'X' },
        { start: 5, end: 55, parent: 'A' },
        { start: 0, end: 10, parent: 'A' },
        { start: 0, end: 10, parent: 'X' },
        { start: 0, end: 40, parent: 'X' },
      ],
      [36, 41],
    );
    expect(firstTimeUnder(second, fid('D'), fid('A'), timePointYear(11), null, calendar)).toEqual(
      timePointYear(36),
    );
  });

  it('下に居る区間に記録の始まりが無ければ、その区間の終わりの年では答えない', () => {
    const histories: FeatureHistory[] = [
      {
        featureId: fid('X0'),
        series: {
          entries: [
            createAnchorEntry(
              anchorOf('x0', [aggregate('X0', []), aggregate('G', [], 'X')], []),
              timePointYear(0),
              timePointYear(10),
            ),
          ],
        },
      },
      {
        featureId: fid('X1'),
        series: {
          entries: [
            createAnchorEntry(
              anchorOf('x1', [aggregate('X1', []), aggregate('G', [], 'A')], []),
              timePointYear(0),
              timePointYear(20),
            ),
          ],
        },
      },
      history('G', [{ start: timePointYear(20), end: null, parent: 'X' }]),
      history('D', [{ start: timePointYear(0), end: null, parent: 'G' }]),
      history('A', [{ start: timePointYear(0), end: null }]),
    ];
    // G が A の下に居るのは 10〜20 年で、その間に始まる記録は無い。20 年はもう X の下である。
    expect(firstTimeUnder(histories, fid('D'), fid('A'), timePointYear(0), null, calendar)).toBeNull();
  });

  it('区切りの年ちょうどに始まる記録では答えない', () => {
    const histories: FeatureHistory[] = [
      {
        featureId: fid('X0'),
        series: {
          entries: [
            createAnchorEntry(
              anchorOf('x0', [aggregate('X0', []), aggregate('G', [], 'X')], []),
              timePointYear(0),
              timePointYear(10),
            ),
          ],
        },
      },
      history('G', [{ start: timePointYear(0), end: timePointYear(30), parent: 'A' }]),
      history('D', [{ start: timePointYear(0), end: null, parent: 'G' }]),
      history('A', [{ start: timePointYear(0), end: null }]),
      history('unrelated', [{ start: timePointYear(20), end: null }]),
    ];
    expect(
      firstTimeUnder(histories, fid('D'), fid('A'), timePointYear(0), timePointYear(20), calendar),
    ).toBeNull();
    expect(
      firstTimeUnder(histories, fid('D'), fid('A'), timePointYear(0), timePointYear(21), calendar),
    ).toEqual(timePointYear(20));
  });

  it('索引と違う暦で聞かれても、索引の暦で親をたどる', () => {
    const histories = [
      history('A', [{ start: timePointYear(0), end: null }]),
      history('G', [
        { start: timePointYear(0), end: timePointYear(10), parent: 'X' },
        { start: timePointYear(10), end: timePointYear(11), parent: 'A' },
        { start: timePointYear(11), end: null, parent: 'X' },
      ]),
      history('D', [{ start: timePointYear(0), end: null, parent: 'G' }]),
    ];
    const index = existenceIndexOf(histories, calendar);
    // 1 年が長い暦。同じ年でも日数への直し方が違う。
    const longYear: Calendar = {
      id: 'gregorian',
      commonMonthDays: [40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40],
      isLeapYear: () => false,
      leapMonthIndex: 2,
    };
    expect(
      firstTimeUnder(histories, fid('D'), fid('A'), timePointYear(0), null, longYear, [timePointYear(10)], index),
    ).toEqual(timePointYear(10));
    expect(firstTimeUnder(histories, fid('D'), fid('A'), timePointYear(0), null, longYear, undefined, index)).toEqual(
      timePointYear(10),
    );
  });

  it('選んだ錨の期間だけ書き換える指定では、その年の記録の手前で止まる', () => {
    const histories = [
      leafHistory('A', [
        { start: 1000, parent: 'O' },
        { start: 1100, parent: 'O' },
        { start: 1200, parent: 'O' },
      ]),
      leafHistory('O', [{ start: 1000 }]),
    ];
    const plan = planParentCarry(
      histories,
      [fid('A')],
      { kind: CARRY_DESTINATION.Existing, parentId: fid('U') },
      timePointYear(1000),
      calendar,
      undefined,
      { onlyUntil: { until: timePointYear(1100) } },
    )[0]!;
    expect(plan.carried).toEqual([]);
    expect(plan.stopsAt).toEqual(timePointYear(1100));
  });

  it('元の上位領域が居ない年の最上位の記録は続きとして引き継ぎ、対象の載っていない記録では止まる', () => {
    const histories = [
      leafHistory('A', [
        { start: 1000, parent: 'O' },
        { start: 1100, parent: 'O' },
        { start: 1200 },
        { start: 1300 },
      ]),
      leafHistory('O', [{ start: 1000, end: 1150 }]),
    ];
    const plan = planParentCarry(
      histories,
      [fid('A')],
      { kind: CARRY_DESTINATION.Existing, parentId: fid('U') },
      timePointYear(1000),
      calendar,
    )[0]!;
    expect(plan.carried).toEqual([timePointYear(1100), timePointYear(1200), timePointYear(1300)]);
    expect(plan.stopsAt).toBeNull();

    // 1200 年の記録に対象が載っていない形では、その記録で止まる。
    const absent: FeatureHistory[] = [
      {
        featureId: fid('A'),
        series: {
          entries: [
            ...leafHistory('A', [
              { start: 1000, parent: 'O' },
              { start: 1100, parent: 'O' },
            ]).series.entries,
            createAnchorEntry(anchorOf('a-1200', [], []), timePointYear(1200), null),
          ],
        },
      },
      leafHistory('O', [{ start: 1000, end: 1150 }]),
    ];
    const stopped = planParentCarry(
      absent,
      [fid('A')],
      { kind: CARRY_DESTINATION.Existing, parentId: fid('U') },
      timePointYear(1000),
      calendar,
    )[0]!;
    expect(stopped.carried).toEqual([timePointYear(1100)]);
    expect(stopped.stopsAt).toEqual(timePointYear(1200));
  });

  it('自分の記録に対象が載っていない地物は、ほかの記録で存在していても空の計画になる', () => {
    const tile = leafTile('A', 0, 0, 10, 10, 'O');
    const histories: FeatureHistory[] = [
      {
        featureId: fid('A'),
        series: {
          entries: [createAnchorEntry(anchorOf('a-1000', [], []), timePointYear(1000), null)],
        },
      },
      {
        featureId: fid('X'),
        series: {
          entries: [
            createAnchorEntry(anchorOf('x-1000', [aggregate('X', []), tile.feature], tile.vertices), timePointYear(1000), null),
          ],
        },
      },
    ];
    const plan = planParentCarry(
      histories,
      [fid('A')],
      { kind: CARRY_DESTINATION.Existing, parentId: fid('U') },
      timePointYear(1000),
      calendar,
    )[0]!;
    expect(plan.carried).toEqual([]);
    expect(plan.stopsAt).toBeNull();
    expect(plan.oldParentId).toBeUndefined();
  });

  it('行き先が解散の年の直轄領なら、直轄領に戻る年の手前で止まる', () => {
    const ddTile = leafTile('D', 20, 0, 10, 10, 'B');
    const dd: Feature = { ...ddTile.feature, directDomain: true };
    const histories: FeatureHistory[] = [
      {
        featureId: fid('B'),
        series: {
          entries: [
            createAnchorEntry(anchorOf('b-1500', [aggregate('B', ['D'])], []), timePointYear(1500), timePointYear(1700)),
            createAnchorEntry(anchorOf('b-1900', [aggregate('B', ['D'])], []), timePointYear(1900), null),
          ],
        },
      },
      {
        featureId: fid('D'),
        series: {
          entries: [createAnchorEntry(anchorOf('d-1000', [dd], ddTile.vertices), timePointYear(1000), null)],
        },
      },
      leafHistory('A', [
        { start: 1800, parent: 'O' },
        { start: 1850, parent: 'O' },
        { start: 1900, parent: 'O' },
        { start: 1950, parent: 'O' },
      ]),
      leafHistory('O', [{ start: 1800 }]),
    ];
    const destination = { kind: CARRY_DESTINATION.Existing, parentId: fid('D') } as const;
    const plan = planParentCarry(histories, [fid('A')], destination, timePointYear(1800), calendar)[0]!;
    expect(plan.carried).toEqual([timePointYear(1850)]);
    expect(plan.stopsAt).toEqual(timePointYear(1900));
    expect(plan.splitAt).toEqual(timePointYear(1900));

    // 合体の後も続く結ぶ対象は、戻る年を越えて引き継ぐ。
    const across = planParentCarry(histories, [fid('A')], destination, timePointYear(1800), calendar, undefined, {
      acrossDestinationReturn: true,
    })[0]!;
    expect(across.carried).toEqual([timePointYear(1850), timePointYear(1900), timePointYear(1950)]);
    expect(across.stopsAt).toBeNull();
    expect(across.splitAt).toBeNull();

    // 戻る年ちょうどに所属が変わる記録で止まる形では、錨を割らない。
    const changed: FeatureHistory[] = [
      ...histories.slice(0, 2),
      leafHistory('A', [
        { start: 1800, parent: 'O' },
        { start: 1850, parent: 'O' },
        { start: 1900, parent: 'X' },
      ]),
      leafHistory('O', [{ start: 1800 }]),
    ];
    const stopped = planParentCarry(changed, [fid('A')], destination, timePointYear(1800), calendar)[0]!;
    expect(stopped.carried).toEqual([timePointYear(1850)]);
    expect(stopped.stopsAt).toEqual(timePointYear(1900));
    expect(stopped.splitAt).toBeNull();
  });

  it('形だけ無い期間の越え方は、確定の年より前の期間や止まる年ちょうどでは数えない', () => {
    const child = leafTile('C', 0, 0, 10, 10, 'A');
    const aggregateA = (records: readonly { start: number; parent?: string }[]): FeatureHistory => ({
      featureId: fid('A'),
      series: {
        entries: records.map(({ start, parent }, i) =>
          createAnchorEntry(anchorOf(`a-${String(i)}`, [aggregate('A', ['C'], parent)], []), timePointYear(start), null),
        ),
      },
    });
    const childHistory: FeatureHistory = {
      featureId: fid('C'),
      series: {
        entries: [
          createAnchorEntry(anchorOf('c-1500', [child.feature], child.vertices), timePointYear(1500), timePointYear(1800)),
          createAnchorEntry(anchorOf('c-1900', [child.feature], child.vertices), timePointYear(1900), timePointYear(2100)),
          createAnchorEntry(anchorOf('c-2300', [child.feature], child.vertices), timePointYear(2300), null),
        ],
      },
    };
    const destination = { kind: CARRY_DESTINATION.Existing, parentId: fid('U') } as const;
    // 1800〜1900 年の不在は確定（2000 年）より前なので数えない。
    const plan = planParentCarry(
      [aggregateA([{ start: 1500 }]), childHistory],
      [fid('A')],
      destination,
      timePointYear(2000),
      calendar,
    )[0]!;
    expect(plan.absenceCrossings).toEqual([
      { absentFrom: timePointYear(2100), reappearsAt: timePointYear(2300) },
    ]);

    // 再び現れる年ちょうどに所属が変わる記録で止まる形では、越える所として数えない。
    const stopped = planParentCarry(
      [aggregateA([{ start: 1500 }, { start: 2300, parent: 'X' }]), childHistory],
      [fid('A')],
      destination,
      timePointYear(1500),
      calendar,
    )[0]!;
    expect(stopped.stopsAt).toEqual(timePointYear(2300));
    expect(stopped.absenceCrossings).toEqual([
      { absentFrom: timePointYear(1800), reappearsAt: timePointYear(1900) },
    ]);

    // 再び現れる年の記録まで引き継ぐ形で「止める」を選ぶと、その記録は引き継がない。
    const childOnce: FeatureHistory = {
      featureId: fid('C'),
      series: {
        entries: [
          createAnchorEntry(anchorOf('c-1500', [child.feature], child.vertices), timePointYear(1500), timePointYear(2100)),
          createAnchorEntry(anchorOf('c-2300', [child.feature], child.vertices), timePointYear(2300), null),
        ],
      },
    };
    const carryStop = planParentCarry(
      [aggregateA([{ start: 1500 }, { start: 2300 }]), childOnce],
      [fid('A')],
      destination,
      timePointYear(1500),
      calendar,
      undefined,
      { carryAcrossAbsence: CARRY_ACROSS_ABSENCE.Stop },
    )[0]!;
    expect(carryStop.carried).toEqual([]);
    expect(carryStop.stopsAt).toEqual(timePointYear(2300));
    expect(carryStop.splitAt).toEqual(timePointYear(2300));
  });

  it('形だけ無い期間が無ければ、「止める」を選んでも止まらない', () => {
    const histories = [
      leafHistory('A', [
        { start: 1000, parent: 'O' },
        { start: 1100, parent: 'O' },
      ]),
      leafHistory('O', [{ start: 1000 }]),
    ];
    const plan = planParentCarry(
      histories,
      [fid('A')],
      { kind: CARRY_DESTINATION.Existing, parentId: fid('U') },
      timePointYear(1000),
      calendar,
      undefined,
      { carryAcrossAbsence: CARRY_ACROSS_ABSENCE.Stop },
    )[0]!;
    expect(plan.carried).toEqual([timePointYear(1100)]);
    expect(plan.stopsAt).toBeNull();
    expect(plan.splitAt).toBeNull();
  });

  it('引き継ぎ先が既に選んだ所属なら記録を書き換えず、最上位なら印を立てる', () => {
    const basePlan = {
      targetId: fid('A'),
      oldParentId: undefined,
      carried: [timePointYear(1100)],
      stopsAt: null,
      cycleAt: null,
      window: [],
      absenceCrossings: [],
      splitAt: null,
    } as const;
    const underU = [leafHistory('A', [{ start: 1000, parent: 'U' }, { start: 1100, parent: 'U' }])];
    expect(applyParentCarry(underU, [basePlan], () => fid('U'), calendar)).toBe(underU);

    const top = [leafHistory('A', [{ start: 1000 }, { start: 1100 }])];
    const applied = applyParentCarry(top, [basePlan], () => undefined, calendar);
    const feature = applied[0]!.series.entries[1]!.anchor.snapshot.features.find((f) => f.id === fid('A'))!;
    expect(isTopLevelByUser(feature)).toBe(true);
  });

  it('押す前の予告でも「止める」選択が効き、止まった後の親の不在は言わない', () => {
    const childC = leafTile('C', 0, 0, 10, 10, 'A');
    const childQ = leafTile('Q', 20, 0, 10, 10, 'P');
    const histories: FeatureHistory[] = [
      {
        featureId: fid('A'),
        series: {
          entries: [createAnchorEntry(anchorOf('a-1500', [aggregate('A', ['C'])], []), timePointYear(1500), null)],
        },
      },
      {
        featureId: fid('C'),
        series: {
          entries: [
            createAnchorEntry(anchorOf('c-1500', [childC.feature], childC.vertices), timePointYear(1500), timePointYear(2100)),
            createAnchorEntry(anchorOf('c-2300', [childC.feature], childC.vertices), timePointYear(2300), null),
          ],
        },
      },
      {
        featureId: fid('P'),
        series: {
          entries: [
            createAnchorEntry(anchorOf('p-1500', [aggregate('P', ['Q'])], []), timePointYear(1500), timePointYear(2350)),
            createAnchorEntry(anchorOf('p-2400', [aggregate('P', ['Q'])], []), timePointYear(2400), null),
          ],
        },
      },
      {
        featureId: fid('Q'),
        series: {
          entries: [
            createAnchorEntry(anchorOf('q-1500', [childQ.feature], childQ.vertices), timePointYear(1500), timePointYear(2350)),
            createAnchorEntry(anchorOf('q-2400', [childQ.feature], childQ.vertices), timePointYear(2400), null),
          ],
        },
      },
    ];
    // 越える選択では、親 P が 2350〜2400 年に居ないことを言う。
    expect(upcomingParentAbsence(histories, fid('P'), timePointYear(1500), [fid('A')], calendar)).toEqual({
      from: timePointYear(2350),
      reappearsAt: timePointYear(2400),
    });
    // 止める選択では引き継ぎが 2300 年で止まるので、その後の不在は言わない。
    expect(
      upcomingParentAbsence(
        histories,
        fid('P'),
        timePointYear(1500),
        [fid('A')],
        calendar,
        undefined,
        CARRY_ACROSS_ABSENCE.Stop,
      ),
    ).toBeNull();
  });
});
