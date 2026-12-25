// 所属変更の板の「後の記録への引き継ぎ」の予告の文（B160）。年の計算は確定と同じ `planParentCarry`。

import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../../domain/anchor-series';
import { CARRY_DESTINATION } from '../../domain/affiliation/parent-carry';
import { aggregate, anchorOf, eachInOwnSeries, fid, leafTile } from '../../domain/deletion/fixtures';
import type { Feature } from '../../domain/feature';
import { existingSliceAt } from '../../domain/hierarchy/existence';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear, timePointYearMonthDay } from '../../domain/time/time-point';

import { reparentAbsenceCrossingLines, reparentCarryNotice } from './carry-notice';
import { REPARENT_STRINGS } from './strings';

const calendar = getCalendar('gregorian');
const y = timePointYear;

/** その年に存在する地物（行き先が存在する地物なら、確定が読む地物と同じ）。 */
const existingAt = (histories: readonly FeatureHistory[], year: number): readonly Feature[] =>
  existingSliceAt(histories, y(year), calendar).features;

/**
 * 国 N（州 P・Q）が 0 年・3500 年に記録を持ち、Q だけ 3700 年に国 D へ移っている。国 D（州 D1）。どの地物も自分の
 * 歴史の錨を持つ（国の錨に並べて書き、州ごとの歴史の錨へ写す）。
 */
function histories(): readonly FeatureHistory[] {
  const p = leafTile('P', 0, 0, 10, 10, 'N');
  const q = leafTile('Q', 10, 0, 10, 10, 'N');
  const qd = leafTile('Q', 10, 0, 10, 10, 'D');
  const d1 = leafTile('D1', 0, 40, 10, 10, 'D');
  const n = (kids: string[]) => aggregate('N', kids);
  const vertices = [...p.vertices, ...q.vertices];
  return eachInOwnSeries([
    {
      featureId: fid('N'),
      series: {
        entries: [
          createAnchorEntry(anchorOf('n0', [n(['P', 'Q']), p.feature, q.feature], vertices), y(0), null),
          createAnchorEntry(anchorOf('n1', [n(['P', 'Q']), p.feature, q.feature], vertices), y(3500), null),
          createAnchorEntry(anchorOf('n2', [n(['P']), p.feature], p.vertices), y(3700), null),
        ],
      },
    },
    {
      featureId: fid('D'),
      series: {
        entries: [
          createAnchorEntry(anchorOf('d0', [aggregate('D', ['D1']), d1.feature], d1.vertices), y(0), null),
          createAnchorEntry(
            anchorOf('d1', [aggregate('D', ['D1', 'Q']), d1.feature, qd.feature], [...d1.vertices, ...q.vertices]),
            y(3700),
            null,
          ),
        ],
      },
    },
  ], calendar);
}

describe('reparentAbsenceCrossingLines', () => {
  it.each([
    ['年ちょうど', y(2100), y(2300), '2100年', '2300年', 'その年'],
    [
      '月日つき',
      timePointYearMonthDay(2100, 3, 1),
      timePointYearMonthDay(2100, 9, 1),
      '2100年3月1日',
      '2100年9月1日',
      '2100年9月1日',
    ],
  ])('存在しなくなる時点と再び存在する時点の言い方: %s', (_label, gone, back, from, to, thatTime) => {
    const c = leafTile('C', 0, 0, 10, 10, 'A');
    const u = leafTile('V', 40, 0, 10, 10, 'U');
    const records: readonly FeatureHistory[] = [
      { featureId: fid('U'), series: { entries: [createAnchorEntry(anchorOf('u', [aggregate('U', ['V'])], []), y(0), null)] } },
      { featureId: fid('V'), series: { entries: [createAnchorEntry(anchorOf('v', [u.feature], u.vertices), y(0), null)] } },
      { featureId: fid('A'), series: { entries: [createAnchorEntry(anchorOf('a', [aggregate('A', ['C'])], []), y(1500), null)] } },
      {
        featureId: fid('C'),
        series: {
          entries: [
            createAnchorEntry(anchorOf('c0', [c.feature], c.vertices), y(1500), gone),
            createAnchorEntry(anchorOf('c1', [c.feature], c.vertices), back, null),
          ],
        },
      },
    ];
    expect(
      reparentAbsenceCrossingLines(
        records,
        existingAt(records, 1500),
        [fid('A')],
        { kind: CARRY_DESTINATION.Existing, parentId: fid('U') },
        y(1500),
        calendar,
      ),
    ).toEqual([`「agg-A」は${from}から存在しなくなり、${to}から再び存在します。${thatTime}からの所属を選択してください。`]);
  });
});

describe('reparentCarryNotice', () => {
  it('後の記録が元の所属のままなら引き継ぐ年を、所属が別に決まっている記録なら止まる年を言う', () => {
    const lines = reparentCarryNotice(
      histories(),
      existingAt(histories(), 3200),
      [fid('P'), fid('Q')],
      { kind: CARRY_DESTINATION.Existing, parentId: fid('D') },
      y(3200),
      calendar,
    );
    expect(lines).toEqual([
      REPARENT_STRINGS.previewCarryLater(['3500年', '3700年'], ['leaf-P']),
      // Q は 3700 年の記録で D の下に居る（元の所属 N と違う）ので止まる。範囲が違うので名前で言い分ける（B469）。
      REPARENT_STRINGS.previewCarryLater(['3500年'], ['leaf-Q']),
      REPARENT_STRINGS.previewCarryStops(['3700年'], ['leaf-Q']),
    ]);
  });

  it('新しく作る上位領域は、どの下位領域の新しい所属も止まる年に終わると言う', () => {
    const lines = reparentCarryNotice(
      histories(),
      existingAt(histories(), 3200),
      [fid('Q')],
      { kind: CARRY_DESTINATION.Created },
      y(3200),
      calendar,
    );
    expect(lines).toEqual([
      REPARENT_STRINGS.previewCarryLater(['3500年']),
      REPARENT_STRINGS.previewCarryStops(['3700年']),
      REPARENT_STRINGS.previewCreatedEnds('3700年'),
    ]);
  });

  it('自動で消える集約地物が、下位領域が戻る年に再び現れると言う（B229）', () => {
    // 連合 F ＞ 国 A ＞ 州 X ＞ 郡 X1。国 B（郡 C）は 3400 年から州 X の下位領域になる。3200 年に X1 を B へ移す。
    const x1 = leafTile('X1', 0, 0, 10, 10, 'X');
    const c = leafTile('C', 20, 0, 10, 10, 'B');
    const own = (id: string, records: ReadonlyArray<readonly [number, Parameters<typeof anchorOf>[1][number]]>) => ({
      featureId: fid(id),
      series: {
        entries: records.map(([start, feature]) =>
          createAnchorEntry(
            anchorOf(`${id}-${String(start)}`, [feature], [...x1.vertices, ...c.vertices]),
            y(start),
            null,
          ),
        ),
      },
    });
    const union: readonly FeatureHistory[] = [
      own('F', [[0, aggregate('F', ['A'])]]),
      own('A', [[0, aggregate('A', ['X'], 'F')]]),
      own('X', [
        [0, aggregate('X', ['X1'], 'A')],
        [3400, aggregate('X', ['B', 'X1'], 'A')],
      ]),
      own('X1', [[0, x1.feature]]),
      own('B', [
        [0, aggregate('B', ['C'])],
        [3400, aggregate('B', ['C'], 'X')],
      ]),
      own('C', [[0, c.feature]]),
    ];
    const toB = { kind: CARRY_DESTINATION.Existing, parentId: fid('B') } as const;
    expect(reparentCarryNotice(union, existingAt(union, 3200), [fid('X1')], toB, y(3200), calendar)).toEqual([
      REPARENT_STRINGS.previewEmptiedReturns('agg-X・agg-A・agg-F', '3400年'),
    ]);
    // 3500 年に移すなら、州 X には B が残るので何も消えず、何も言わない。
    expect(
      reparentCarryNotice(union, existingAt(union, 3500), [fid('X1')], { kind: CARRY_DESTINATION.Top }, y(3500), calendar),
    ).toEqual([]);
  });

  it('後の年にだけ存在しなくなる上位領域と、その年の記録への引き継ぎを言う（B242・B241）', () => {
    // 最上位の P と、国 A のただ 1 つの州 R を 3200 年に D へ移す。P は 3400 年から A を下位領域に持つ
    // 集約地物になり、3500 年に州 S が A に入る。A は 3200〜3500 年、P は 3400〜3500 年に存在しない。
    // P の 3400 年の記録は切らない（存在しないことは読む側が決める）ので、引き継ぐ年は記録の始まりの 3400 年。
    const r = leafTile('R', 0, 0, 10, 10, 'A');
    const sLeaf = leafTile('S', 20, 0, 10, 10, 'D');
    const sInA = leafTile('S', 20, 0, 10, 10, 'A');
    const pLeaf = leafTile('P', 0, 40, 10, 10);
    const d1 = leafTile('D1', 0, 80, 10, 10, 'D');
    const own = (id: string, records: ReadonlyArray<readonly [number, Feature]>) => ({
      featureId: fid(id),
      series: {
        entries: records.map(([start, feature]) =>
          createAnchorEntry(anchorOf(`${id}-${String(start)}`, [feature], [...r.vertices, ...sLeaf.vertices, ...pLeaf.vertices, ...d1.vertices]), y(start), null),
        ),
      },
    });
    const histories: readonly FeatureHistory[] = [
      own('P', [[0, pLeaf.feature], [3400, aggregate('P', ['A'])]]),
      own('A', [[0, aggregate('A', ['R'])], [3400, aggregate('A', ['R'], 'P')], [3500, aggregate('A', ['S'], 'P')]]),
      own('R', [[0, r.feature]]),
      own('S', [[0, sLeaf.feature], [3500, sInA.feature]]),
      own('D', [[0, aggregate('D', ['D1', 'S'])], [3500, aggregate('D', ['D1'])]]),
      own('D1', [[0, d1.feature]]),
    ];
    expect(
      reparentCarryNotice(histories, existingAt(histories, 3200), [fid('P'), fid('R')], { kind: CARRY_DESTINATION.Existing, parentId: fid('D') }, y(3200), calendar),
    ).toEqual([
      REPARENT_STRINGS.previewCarryLater(['3400年'], ['leaf-P']),
      '「leaf-P」は下位領域をすべて失うため、3400年から存在しなくなります。',
      REPARENT_STRINGS.previewEmptiedReturns('agg-A・leaf-P', '3500年'),
    ]);
  });

  it('一度戻ってまた消える上位領域は、戻る年と再び消える年の両方を言う（B339）', () => {
    // 集約地物 P の下位領域 A・B。A は 2501 年から P の下、3500 年に最上位へ移る記録を持つ。
    // 2500 年に B を D へ移すと、P は 2500 年に消え、2501 年に戻り、3500 年からまた消える。
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const aTop = leafTile('A', 0, 0, 10, 10);
    const b = leafTile('B', 20, 0, 10, 10, 'P');
    const d1 = leafTile('D1', 0, 40, 10, 10, 'D');
    const own = (id: string, records: ReadonlyArray<readonly [number, Feature]>) => ({
      featureId: fid(id),
      series: {
        entries: records.map(([start, feature]) =>
          createAnchorEntry(anchorOf(`${id}-${String(start)}`, [feature], [...a.vertices, ...b.vertices, ...d1.vertices]), y(start), null),
        ),
      },
    });
    const histories: readonly FeatureHistory[] = [
      own('P', [[1000, aggregate('P', ['A', 'B'])]]),
      own('A', [[2501, a.feature], [3500, aTop.feature]]),
      own('B', [[1000, b.feature]]),
      own('D', [[1000, aggregate('D', ['D1'])]]),
      own('D1', [[1000, d1.feature]]),
    ];
    expect(
      reparentCarryNotice(histories, existingAt(histories, 2500), [fid('B')], { kind: CARRY_DESTINATION.Existing, parentId: fid('D') }, y(2500), calendar),
    ).toEqual([
      REPARENT_STRINGS.previewEmptiedReturns('agg-P', '2501年'),
      '「agg-P」は再び下位領域をすべて失うため、3500年から存在しなくなります。',
    ]);
  });

  it('上位領域が居ない年にただ 1 つの下位領域を外すと、上位領域が戻る年から消えると言う（B271）', () => {
    // 集約地物 P は 1100〜1500 年と 1600 年から存在し、下位領域は州 C だけ。C は所属を外さずに
    // P を指し続ける（1500〜1600 年は読む側で最上位と読む。B191）。1550 年に C を最上位へ移すと、
    // P は 1600 年に下位領域を持たずに戻るので、その年から自動で消える。確定の年に P は居ない。
    const c = leafTile('C', 0, 0, 10, 10, 'P');
    const histories: readonly FeatureHistory[] = [
      {
        featureId: fid('P'),
        series: {
          entries: [
            createAnchorEntry(anchorOf('P-1100', [aggregate('P', ['C'])], c.vertices), y(1100), y(1500)),
            createAnchorEntry(anchorOf('P-1600', [aggregate('P', ['C'])], c.vertices), y(1600), null),
          ],
        },
      },
      {
        featureId: fid('C'),
        series: { entries: [createAnchorEntry(anchorOf('C-1100', [c.feature], c.vertices), y(1100), null)] },
      },
    ];
    expect(
      reparentCarryNotice(histories, existingAt(histories, 1550), [fid('C')], { kind: CARRY_DESTINATION.Top }, y(1550), calendar),
    ).toEqual([REPARENT_STRINGS.previewEmptiedLater('agg-P', '1600年')]);
  });

  it('移した後、兄弟が終わって途中の年だけ空になる上位領域も、消える年と戻る年を言う（B271）', () => {
    // 国 P の州 A・B。B は 2000 年で終わり、州 S が 2500 年に P へ入る。1500 年に A を最上位へ移すと
    // P は B が残るので確定の年には消えないが、2000〜2500 年は下位領域が居ない。
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const b = leafTile('B', 20, 0, 10, 10, 'P');
    const sTop = leafTile('S', 40, 0, 10, 10);
    const sInP = leafTile('S', 40, 0, 10, 10, 'P');
    const vertices = [...a.vertices, ...b.vertices, ...sTop.vertices];
    const own = (
      id: string,
      records: ReadonlyArray<readonly [number, Feature, number | null]>,
    ): FeatureHistory => ({
      featureId: fid(id),
      series: {
        entries: records.map(([start, feature, end]) =>
          createAnchorEntry(anchorOf(`${id}-${String(start)}`, [feature], vertices), y(start), end === null ? null : y(end)),
        ),
      },
    });
    const histories: readonly FeatureHistory[] = [
      own('P', [[1000, aggregate('P', ['A', 'B']), null]]),
      own('A', [[1000, a.feature, null]]),
      own('B', [[1000, b.feature, 2000]]),
      own('S', [
        [1000, sTop.feature, null],
        [2500, sInP.feature, null],
      ]),
    ];
    expect(
      reparentCarryNotice(histories, existingAt(histories, 1500), [fid('A')], { kind: CARRY_DESTINATION.Top }, y(1500), calendar),
    ).toEqual([
      REPARENT_STRINGS.previewEmptiedLater('agg-P', '2000年'),
      REPARENT_STRINGS.previewEmptiedReturns('agg-P', '2500年'),
    ]);
  });

  it('後の記録が無ければ何も言わない', () => {
    expect(
      reparentCarryNotice(
        histories(),
        existingAt(histories(), 3800),
        [fid('P')],
        { kind: CARRY_DESTINATION.Top },
        y(3800),
        calendar,
      ),
    ).toEqual([]);
  });

  it('年が 3 つ以上なら 2 つと件数で言う（素性の欄の予告と同じ作法）', () => {
    expect(REPARENT_STRINGS.previewCarryLater(['1年', '2年', '3年', '4年'])).toContain('1年・2年ほか 2 件');
  });
});
