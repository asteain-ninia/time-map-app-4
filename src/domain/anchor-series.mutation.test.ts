// anchor-series.ts の変異検査（2026-12-27）で、既存の検査では落ちなかった
// 挙動の変わる変異を落とすために足した検査。対象は、空の入力の正規化、
// effectiveEnd の境界、hasGapAfter / continuousRunOf、長い系列の
// positionAfter と createSeriesResolver の凍結、withUniqueAnchorId の採番、
// setEnd / deleteAnchor の未知の id、並びの壊れた系列での隣の錨の選び方。

import { describe, expect, it } from 'vitest';

import { createAnchor } from './anchor';
import {
  applyPastEdit,
  continuousRunOf,
  createAnchorEntry,
  createSeriesResolver,
  deleteAnchor,
  effectiveEnd,
  hasGapAfter,
  normalizeSeries,
  positionAfter,
  resolveAt,
  setEnd,
  withUniqueAnchorId,
  type AnchorEntry,
  type AnchorSeries,
} from './anchor-series';
import { makeAnchor, makeSnapshot } from './anchor-series.arbitraries';
import { asAnchorId } from './ids';
import { getCalendar } from './time/calendar';
import { normalize } from './time/normalized';
import { timePointYear, timePointYearMonth } from './time/time-point';

const cal = getCalendar('gregorian');

function entry(idSeed: number, startYear: number, endYear: number | null): AnchorEntry {
  return createAnchorEntry(
    makeAnchor(idSeed, `-${idSeed}`),
    timePointYear(startYear),
    endYear === null ? null : timePointYear(endYear),
  );
}

describe('normalizeSeries: 空の入力', () => {
  it('空の入力は空の系列を返す（INV-5 の救済は縮退した錨があるときだけ）', () => {
    expect(normalizeSeries([], cal).entries).toEqual([]);
  });
});

describe('effectiveEnd', () => {
  it('自分の終わりが次の錨の始まりより後なら、次の錨の始まりで切る', () => {
    const entries = [entry(1, 100, 250), entry(2, 200, null)];
    expect(effectiveEnd(entries, 0, cal)).toEqual(timePointYear(200));
  });

  it('自分の終わりが次の錨の始まりと同じ時刻なら、自分の終わりを返す', () => {
    // 同じ時刻でも書き方が違う（年月と年だけ）ので、どちらを返したか分かる。
    const first = createAnchorEntry(makeAnchor(1), timePointYear(100), timePointYearMonth(200, 1));
    const entries = [first, entry(2, 200, null)];
    expect(effectiveEnd(entries, 0, cal)).toEqual(timePointYearMonth(200, 1));
  });

  it('終わりが無ければ次の錨の始まり、次も無ければ null', () => {
    const entries = [entry(1, 100, null), entry(2, 200, null)];
    expect(effectiveEnd(entries, 0, cal)).toEqual(timePointYear(200));
    expect(effectiveEnd(entries, 1, cal)).toBeNull();
    expect(effectiveEnd(entries, 2, cal)).toBeNull();
  });
});

describe('hasGapAfter / continuousRunOf', () => {
  // 0: 0-50（次まで途切れ）、1: 100-200、2: 200-（終わりなし）、
  // 3: 300-400、4: 400-450（次まで途切れ）、5: 500-
  const entries = [
    entry(0, 0, 50),
    entry(1, 100, 200),
    entry(2, 200, null),
    entry(3, 300, 400),
    entry(4, 400, 450),
    entry(5, 500, null),
  ];

  it('途切れは、明示の終わりより後に次の錨が始まるときだけある', () => {
    expect(hasGapAfter(entries, 0, cal)).toBe(true);
    expect(hasGapAfter(entries, 1, cal)).toBe(false);
    expect(hasGapAfter(entries, 2, cal)).toBe(false);
    expect(hasGapAfter(entries, 4, cal)).toBe(true);
    expect(hasGapAfter(entries, 5, cal)).toBe(false);
  });

  it('途切れずに続いている記録の範囲を返す', () => {
    expect(continuousRunOf(entries, 2, cal)).toEqual({ first: 1, last: 4 });
    expect(continuousRunOf(entries, 0, cal)).toEqual({ first: 0, last: 0 });
    expect(continuousRunOf(entries, 5, cal)).toEqual({ first: 5, last: 5 });
  });

  it('全部続いている系列では、範囲は両端まで届く', () => {
    const all = [entry(0, 0, null), entry(1, 100, null), entry(2, 200, null), entry(3, 300, null), entry(4, 400, null)];
    expect(continuousRunOf(all, 1, cal)).toEqual({ first: 0, last: 4 });
    expect(continuousRunOf(all, 4, cal)).toEqual({ first: 0, last: 4 });
  });
});

describe('長い系列（128 本）の positionAfter / createSeriesResolver', () => {
  function longSeries(): AnchorSeries {
    return {
      entries: Array.from({ length: 128 }, (_, i) => entry(i, i * 2, null)),
    };
  }

  it('positionAfter は、指定した時刻より後に始まる最初の錨の番号を返す', () => {
    const s = longSeries();
    expect(positionAfter(s, timePointYear(10), cal)).toBe(6);
    expect(positionAfter(s, timePointYear(11), cal)).toBe(6);
    expect(positionAfter(s, timePointYear(-1), cal)).toBe(0);
    expect(positionAfter(s, timePointYear(254), cal)).toBe(128);
  });

  it('127 本では positionAfter は答えず、配列も凍らせない', () => {
    const s: AnchorSeries = {
      entries: Array.from({ length: 127 }, (_, i) => entry(i, i * 2, null)),
    };
    expect(positionAfter(s, timePointYear(10), cal)).toBeUndefined();
    createSeriesResolver(s, cal);
    expect(Object.isFrozen(s.entries)).toBe(false);
  });

  it('128 本では positionAfter / resolveAt が配列を凍らせる（覚えた並びを古くしないため）', () => {
    const a = longSeries();
    positionAfter(a, timePointYear(10), cal);
    expect(Object.isFrozen(a.entries)).toBe(true);

    const b = longSeries();
    resolveAt(b, timePointYear(10), cal);
    expect(Object.isFrozen(b.entries)).toBe(true);
  });

  it('applyPastEdit で 128 本になった系列は凍る', () => {
    const s: AnchorSeries = {
      entries: Array.from({ length: 127 }, (_, i) => entry(i, i * 2, null)),
    };
    const next = applyPastEdit(s, timePointYear(253), () => makeAnchor(999), cal);
    expect(next.entries).toHaveLength(128);
    expect(Object.isFrozen(next.entries)).toBe(true);
    // 書いた後の系列も「正規化しても変わらない」と覚えているので、positionAfter が答える。
    expect(positionAfter(next, timePointYear(10), cal)).toBe(6);
  });

  it('createSeriesResolver は長い系列の配列を凍らせ、短い系列は凍らせない', () => {
    const long = longSeries();
    const resolve = createSeriesResolver(long, cal);
    expect(Object.isFrozen(long.entries)).toBe(true);
    expect(resolve(normalize(timePointYear(10), cal)).kind).toBe('present');

    const short: AnchorSeries = { entries: [entry(1, 100, null)] };
    createSeriesResolver(short, cal);
    expect(Object.isFrozen(short.entries)).toBe(false);
  });
});

describe('withUniqueAnchorId', () => {
  it('衝突したら #2、#3 と順に空きを探す', () => {
    const entries = [
      createAnchorEntry(createAnchor(asAnchorId('a-1'), makeSnapshot(1)), timePointYear(100)),
      createAnchorEntry(createAnchor(asAnchorId('a-1#2'), makeSnapshot(2)), timePointYear(200)),
    ];
    const anchor = createAnchor(asAnchorId('a-1'), makeSnapshot(3));
    expect(withUniqueAnchorId(entries, anchor).id).toBe(asAnchorId('a-1#3'));
  });

  it('衝突しなければ入力をそのまま返す', () => {
    const entries = [entry(1, 100, null)];
    const anchor = makeAnchor(2);
    expect(withUniqueAnchorId(entries, anchor)).toBe(anchor);
  });
});

describe('setEnd / deleteAnchor: 未知の id', () => {
  const s: AnchorSeries = { entries: [entry(1, 100, null), entry(2, 200, null)] };

  it('setEnd は未知の id を anchorNotFound で断る', () => {
    const res = setEnd(s, asAnchorId('no-such'), timePointYear(150), cal);
    expect(res).toEqual({ ok: false, reason: { code: 'anchorNotFound', id: asAnchorId('no-such') } });
  });

  it('deleteAnchor は未知の id を anchorNotFound で断る', () => {
    const res = deleteAnchor(s, asAnchorId('no-such'), cal);
    expect(res).toEqual({ ok: false, reason: { code: 'anchorNotFound', id: asAnchorId('no-such') } });
  });
});

describe('並びの壊れた系列での隣の錨の選び方', () => {
  it('deleteAnchor: 1 つ前の錨は、始まりが最も新しいもので、並びの順ではない', () => {
    // 並びは [200 年（350 年で終わる）, 100 年（終わりなし）, 300 年（400 年で終わる）]。
    // 300 年の錨を消すと、終わり 400 年は 1 つ前の 200 年の錨が引き継ぐ。
    const near = entry(2, 200, 350);
    const far = entry(1, 100, null);
    const target = entry(3, 300, 400);
    const res = deleteAnchor({ entries: [near, far, target] }, target.anchor.id, cal);
    expect(res.ok).toBe(true);
    if (res.ok) {
      const byStart = new Map(res.series.entries.map((e) => [e.anchor.id, e]));
      expect(byStart.get(near.anchor.id)?.end).toEqual(timePointYear(400));
      expect(byStart.get(far.anchor.id)?.end).toBeNull();
    }
  });

  it('deleteAnchor: 始まりが同じ 1 つ前の錨が 2 本あれば、並びで先のものが引き継ぎ先になる', () => {
    // 200 年の錨が 2 本（先は 150 年で終わって途切れ、後は 350 年で終わる）。
    // 引き継ぎ先は先の錨で、途切れているので終わり 400 年は引き継がれない。
    // 正規化で同じ始まりは後の錨が残るので、残る錨の終わりは 350 年のまま。
    const first = entry(2, 200, 150);
    const second = entry(4, 200, 350);
    const target = entry(3, 300, 400);
    const res = deleteAnchor({ entries: [first, second, target] }, target.anchor.id, cal);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.series.entries).toHaveLength(1);
      expect(res.series.entries[0]?.anchor.id).toBe(second.anchor.id);
      expect(res.series.entries[0]?.end).toEqual(timePointYear(350));
    }
  });

  it('setEnd: 次の錨は、始まりが最も古いもので、並びの順ではない', () => {
    // 並びは [100 年, 300 年, 200 年]。100 年の錨の終わりを 250 年にすると、
    // 次の 200 年の錨の中に入るので断られる。
    const s: AnchorSeries = { entries: [entry(1, 100, null), entry(3, 300, null), entry(2, 200, null)] };
    const res = setEnd(s, s.entries[0]!.anchor.id, timePointYear(250), cal);
    expect(res).toEqual({ ok: false, reason: { code: 'endBeyondNextEnd' } });
  });
});
