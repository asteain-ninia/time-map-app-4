// 詳細のパネルの「続く」は、右の欄と同じ系列・同じ関数から出す（B183。バグ狩り 2026-11-08-4 の 1-7 の残り）。
//
// 「錨の無い地物では行ごと出さない」は右の欄と同じ決まり。下位領域も自分の系列を持つ（技術方針 §6.15）ので、
// 下位領域の文は下位領域の系列から出る。

import { describe, expect, it } from 'vitest';

import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS } from '../../domain/persistence/fixtures';
import type { DomainProject } from '../../domain/persistence/serialize';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';

import { detailLifetimeLabel } from './detail-lifetime';
import { existenceLabelOf } from './existence-label';

const CAL = getCalendar('gregorian');

/** 上位領域 agg と下位領域 a・b が自分の系列を持つ。a は 1000〜2000 年だけ居る。 */
function subRegionWithOwnSeries(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10, 'agg');
  const b = leafTile('b', 10, 0, 10, 10, 'agg');
  return {
    histories: [
      {
        featureId: fid('agg'),
        series: {
          entries: [
            { anchor: anchorOf('agg-1000', [aggregate('agg', ['a', 'b'])], []), start: timePointYear(1000), end: timePointYear(2000) },
            { anchor: anchorOf('agg-2000', [aggregate('agg', ['b'])], []), start: timePointYear(2000), end: null },
          ],
        },
      },
      {
        featureId: fid('a'),
        series: {
          entries: [{ anchor: anchorOf('a-1000', [a.feature], a.vertices), start: timePointYear(1000), end: timePointYear(2000) }],
        },
      },
      {
        featureId: fid('b'),
        series: { entries: [{ anchor: anchorOf('b-1000', [b.feature], b.vertices), start: timePointYear(1000), end: null }] },
      },
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
  };
}

describe('詳細のパネルの「続く」は右の欄と同じ文（B183）', () => {
  it('下位領域は、自分の系列から右の欄と同じ文が出る', () => {
    const root = subRegionWithOwnSeries();
    const ownSeries = root.histories[1]!.series;
    const expected = existenceLabelOf(ownSeries.entries, fid('a'), CAL);
    expect(expected).toBe('1000年 → 2000年');
    expect(detailLifetimeLabel(root, fid('a'), timePointYear(1500), CAL)).toBe(expected);
  });

  it('その年に存在しない地物でも、自分の系列から同じ文が出る（行が空にならない）', () => {
    const root = subRegionWithOwnSeries();
    expect(detailLifetimeLabel(root, fid('a'), timePointYear(2500), CAL)).toBe('1000年 → 2000年');
  });

  it('自分の系列が無い地物では undefined（右の欄と同じく行を出さない）', () => {
    const root = subRegionWithOwnSeries();
    expect(detailLifetimeLabel(root, fid('zzz'), timePointYear(1500), CAL)).toBeUndefined();
  });
});
