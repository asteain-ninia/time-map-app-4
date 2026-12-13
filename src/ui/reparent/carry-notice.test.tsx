// 所属変更の板の「後の記録への引き継ぎ」の予告の文（B160）。年の計算は確定と同じ `planParentCarry`。

import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../../domain/anchor-series';
import { CARRY_DESTINATION } from '../../domain/affiliation/parent-carry';
import { aggregate, anchorOf, eachInOwnSeries, fid, leafTile } from '../../domain/deletion/fixtures';
import type { Feature } from '../../domain/feature';
import { existingSliceAt } from '../../domain/hierarchy/existence';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';

import { reparentCarryNotice } from './carry-notice';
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
      REPARENT_STRINGS.previewCarryLater(['3500年', '3700年']),
      // Q は 3700 年の記録で D の下に居る（元の所属 N と違う）ので止まる。
      REPARENT_STRINGS.previewCarryStops(['3700年']),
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
