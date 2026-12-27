// 錨の右クリック［○年で終了する］の時点と可否を固定する。歴史の錨の始まる時点では、終了年の欄と同じく終了できない。
//
// **月日つきの錨で、選んだ錨とは別の存続の区間を見ない**（GPT の審査）。年に丸めると、
// 「1100年〜1200年2月1日」と「1200年6月1日〜」の地物で後者の最初の錨を選んだとき、
// 1200 年 1 月 1 日に効いている前の区間の錨で答えてしまう。

import { describe, expect, it } from 'vitest';

import type { AnchorEntry } from '../../domain/anchor-series';
import { anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS } from '../../domain/persistence/fixtures';
import type { DomainProject, FeatureHistory } from '../../domain/persistence/serialize';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear, timePointYearMonthDay, type TimePoint } from '../../domain/time/time-point';

import { endAtAnchorRefusal, endAtAnchorTime } from './end-at-anchor';

const calendar = getCalendar('gregorian');
const tile = leafTile('a', 0, 0, 10, 10);

function entry(id: string, start: TimePoint, end: TimePoint | null): AnchorEntry {
  return { anchor: anchorOf(id, [tile.feature], tile.vertices), start, end };
}

/** 「1100年〜1200年2月1日」「1200年6月1日〜」「1300年〜」（後ろの 2 本は続いている）。 */
function history(): { histories: readonly FeatureHistory[]; entries: readonly AnchorEntry[] } {
  const entries = [
    entry('a-1100', timePointYear(1100), timePointYearMonthDay(1200, 2, 1)),
    entry('a-1200-06', timePointYearMonthDay(1200, 6, 1), null),
    entry('a-1300', timePointYear(1300), null),
  ];
  return { histories: [{ featureId: fid('a'), series: { entries } }], entries };
}

const rootOf = (histories: readonly FeatureHistory[]): DomainProject => ({
  histories,
  settings: DEFAULT_SETTINGS,
  baseMap: DEFAULT_BASEMAP,
});

describe('錨の時点で終わらせる（月日つきの錨）', () => {
  it('終わらせる時点は錨の開始そのもの（月日まで）', () => {
    const { entries } = history();
    expect(endAtAnchorTime(entries[1]!)).toEqual(timePointYearMonthDay(1200, 6, 1));
  });

  it('途切れた後の区間の最初の錨（1200年6月1日）は、何も残らないので断る', () => {
    const { histories, entries } = history();
    expect(endAtAnchorRefusal(rootOf(histories), fid('a'), entries[1]!, calendar)).toBe('endNotAfterStart');
    // 最初の区間の最初の錨も同じ。
    expect(endAtAnchorRefusal(rootOf(histories), fid('a'), entries[0]!, calendar)).toBe('endNotAfterStart');
  });

  it('その時点に存在しない地物は、そう断る', () => {
    const { histories, entries } = history();
    expect(endAtAnchorRefusal(rootOf(histories), fid('missing'), entries[1]!, calendar)).toBe('absent');
  });

  it('前の記録から続いている錨（1300年）は、終了してもその錨が残るので断る', () => {
    const { histories, entries } = history();
    expect(endAtAnchorRefusal(rootOf(histories), fid('a'), entries[2]!, calendar)).toBe('endHereAtLaterAnchor');
  });
});
