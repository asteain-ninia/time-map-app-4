// B66: 錨の右クリック「○年に終わったことにする」の時点と可否を固定する。
//
// **月日つきの錨で、選んだ錨とは別の存続の区間を終わらせない**（GPT の審査）。年に丸めると、
// 「1100年〜1200年2月1日」と「1200年6月1日〜」の地物で後者の最初の錨を選んだとき、
// 1200 年 1 月 1 日に効いている前の区間の錨が引き直されて、前の区間が終わっていた。

import { describe, expect, it, vi } from 'vitest';

import { editFeatureInterval, planEnding } from '../../domain/affiliation/interval-edit';
import { endRunAt } from '../../domain/affiliation/series-intervals';
import { resolveAt, type AnchorEntry } from '../../domain/anchor-series';
import { anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import type { DomainProject, FeatureHistory } from '../../domain/persistence/serialize';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear, timePointYearMonthDay, type TimePoint } from '../../domain/time/time-point';

import { endAtAnchorRefusal, endAtAnchorTime } from './end-at-anchor';

vi.mock('../../domain/affiliation/interval-edit', async (importActual) => {
  const actual = await importActual<typeof import('../../domain/affiliation/interval-edit')>();
  return { ...actual, planEnding: vi.fn(actual.planEnding) };
});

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
  uiSettings: DEFAULT_UI_SETTINGS,
});

describe('B66 — 錨の時点で終わらせる（月日つきの錨）', () => {
  it('終わらせる時点は錨の開始そのもの（月日まで）', () => {
    const { entries } = history();
    expect(endAtAnchorTime(entries[1]!)).toEqual(timePointYearMonthDay(1200, 6, 1));
  });

  it('途切れた後の区間の最初の錨（1200年6月1日）は、何も残らないので断る', () => {
    const { histories, entries } = history();
    expect(endAtAnchorRefusal(rootOf(histories), fid('a'), entries[1]!, calendar)).toBe('nothing-left');
    // 最初の区間の最初の錨も同じ。
    expect(endAtAnchorRefusal(rootOf(histories), fid('a'), entries[0]!, calendar)).toBe('nothing-left');
  });

  it('初日と不在では影響を作らず、区間の途中だけ既存の検査を通す', () => {
    const { histories, entries } = history();
    const root = rootOf(histories);
    const plan = vi.mocked(planEnding);
    plan.mockClear();
    try {
      expect(endAtAnchorRefusal(root, fid('a'), entries[1]!, calendar)).toBe('nothing-left');
      expect(endAtAnchorRefusal(root, fid('missing'), entries[1]!, calendar)).toBe('absent');
      expect(plan).not.toHaveBeenCalled();
      expect(endAtAnchorRefusal(root, fid('a'), entries[2]!, calendar)).toBeNull();
      expect(plan).toHaveBeenCalledTimes(1);
      expect(plan).toHaveBeenCalledWith(root.histories, fid('a'), entries[2]!.start, calendar);
    } finally {
      plan.mockClear();
    }
  });

  it('区間の途中の錨（1300年）は押せて、その時点から先だけが終わる（前の区間は残る）', () => {
    const { histories, entries } = history();
    const target = entries[2]!;
    expect(endAtAnchorRefusal(rootOf(histories), fid('a'), target, calendar)).toBeNull();
    const at = endAtAnchorTime(target);
    const r = resolveAt(histories[0]!.series, at, calendar);
    if (r.kind !== 'present') throw new Error('1300 年に居ない');
    const result = editFeatureInterval(
      histories,
      fid('a'),
      (series) => endRunAt(series, fid('a'), r.entry.anchor.id, at, calendar),
      calendar,
    );
    if (!result.ok) throw new Error('断られた');
    const after = result.histories[0]!.series;
    // 1100 年の区間はそのまま、6 月の区間は 1300 年で終わる。
    expect(resolveAt(after, timePointYear(1150), calendar).kind).toBe('present');
    expect(resolveAt(after, timePointYearMonthDay(1200, 7, 1), calendar).kind).toBe('present');
    expect(resolveAt(after, timePointYear(1300), calendar).kind).not.toBe('present');
  });
});
