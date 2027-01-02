// 開始年の移動は、同じ地物のほかの歴史の錨をまたげず、同じ年にも置けないこと。またがない移動では、終了の入力方法
// （終了を入力する順・歴史の錨を作る順）によらず結果が同じになること（B517・B518。要件定義書 §4.7 原則 4）。また、
// 続いている記録の全体の終了と時間的飛び地が変わらないこと。

import { fcSeed } from '../test-setup';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  applyPastEdit,
  changeStart,
  createAnchorEntry,
  effectiveEnd,
  validateSeries,
  normalizeSeries,
  resolveAt,
  setEnd,
  type AnchorEntry,
  type AnchorSeries,
  type SeriesResult,
} from './anchor-series';
import { anchorOf } from './deletion/fixtures';
import { getCalendar } from './time/calendar';
import { compare } from './time/normalized';
import { timePointYear, timePointYearMonth, timePointYearMonthDay, type TimePoint } from './time/time-point';

const cal = getCalendar('gregorian');
const y = timePointYear;

/** 名前（＝歴史の錨の id）・開始年・書かれた終わりの年。 */
type Span = readonly [name: string, start: number, end: number | null];

const entry = ([name, start, end]: Span): AnchorEntry =>
  createAnchorEntry(anchorOf(name, [], []), y(start), end === null ? null : y(end));
const seriesOf = (...spans: Span[]): AnchorSeries => normalizeSeries(spans.map(entry), cal);
/** 実際に効く終わりで読んだ記録。 */
const read = (s: AnchorSeries): Span[] =>
  s.entries.map((e, i) => [String(e.anchor.id), e.start.year, effectiveEnd(s.entries, i, cal)?.year ?? null]);
/** 記録に書かれた終わりのまま読んだ記録。 */
const written = (r: SeriesResult): Span[] => {
  if (!r.ok) throw new Error(r.reason.code);
  return r.series.entries.map((e) => [String(e.anchor.id), e.start.year, e.end?.year ?? null]);
};
const move = (s: AnchorSeries, name: string, to: number): SeriesResult =>
  changeStart(s, s.entries.find((e) => String(e.anchor.id) === name)!.anchor.id, y(to), cal);
const moved = (s: AnchorSeries, name: string, to: number): Span[] | string => {
  const r = move(s, name, to);
  return r.ok ? read(r.series) : r.reason.code;
};
/** `year` 年に始まる、1 つ古い（older）・1 つ新しい（newer）歴史の錨にぶつかるという断り。 */
const crosses = (side: 'older' | 'newer', year: number): SeriesResult => ({
  ok: false,
  reason: { code: 'startCrossesAnchor', side, anchorStart: y(year) },
});

describe('changeStart — 続いている記録は途切れず、全体の終わりも変わらない（B517・B518）', () => {
  // 見た目が同じ記録の 2 つの書き方。左は終了年を設定してから歴史の錨を作った場合、右は作ってから
  // 設定した場合。
  const both = (first: Span[], later: Span[]): [string, AnchorSeries][] => [
    ['終わりを先に打つ', seriesOf(...first)],
    ['終わりを後で打つ', seriesOf(...later)],
  ];

  it.each(both([['前', 1000, 1500], ['後', 1500, 2000]], [['前', 1000, null], ['後', 1500, 2000]]))(
    'B517: より新しい年へ動かすと、空いた年は 1 つ前の姿が続く（%s）',
    (_, s) => {
      expect(moved(s, '後', 1600)).toEqual([['前', 1000, 1600], ['後', 1600, 2000]]);
      expect(moved(s, '後', 1300)).toEqual([['前', 1000, 1300], ['後', 1300, 2000]]);
      expect(moved(s, '後', 2000)).toBe('startNotBeforeEnd');
    },
  );

  it('B517: 月日で動かしても途切れない', () => {
    const s = seriesOf(['前', 1000, 1500], ['後', 1500, 2000]);
    const r = changeStart(s, s.entries[1]!.anchor.id, timePointYearMonth(1500, 6), cal);
    if (!r.ok) throw new Error(r.reason.code);
    expect(r.series.entries[0]!.end).toEqual(timePointYearMonth(1500, 6));
  });

  const three = both(
    [['前', 1000, 1500], ['中', 1500, 1700], ['後', 1700, 2000]],
    [['前', 1000, null], ['中', 1500, null], ['後', 1700, 2000]],
  );
  it.each(three)('B518: ほかの歴史の錨の間で動かしても、2000 年の終わりが残る（%s）', (_, s) => {
    expect(moved(s, '中', 1200)).toEqual([['前', 1000, 1200], ['中', 1200, 1700], ['後', 1700, 2000]]);
    expect(moved(s, '中', 1600)).toEqual([['前', 1000, 1600], ['中', 1600, 1700], ['後', 1700, 2000]]);
    expect(moved(s, '後', 1900)).toEqual([['前', 1000, 1500], ['中', 1500, 1900], ['後', 1900, 2000]]);
    expect(moved(s, '前', 800)).toEqual([['前', 800, 1500], ['中', 1500, 1700], ['後', 1700, 2000]]);
    expect(moved(s, '後', 2000)).toBe('startNotBeforeEnd');
  });

  it.each(three)('ほかの歴史の錨をまたぐ移動は、ぶつかる歴史の錨の年を言って断る（%s）', (_, s) => {
    expect(move(s, '後', 1200)).toEqual(crosses('older', 1500));
    expect(move(s, '後', 800)).toEqual(crosses('older', 1500));
    expect(move(s, '中', 900)).toEqual(crosses('older', 1000));
    expect(move(s, '中', 1800)).toEqual(crosses('newer', 1700));
    expect(move(s, '前', 1600)).toEqual(crosses('newer', 1500));
    expect(move(s, '前', 2000)).toEqual(crosses('newer', 1500));
  });

  it.each(three)('ほかの歴史の錨と同じ年への移動も断る（%s）', (_, s) => {
    expect(move(s, '後', 1500)).toEqual(crosses('older', 1500));
    expect(move(s, '中', 1700)).toEqual(crosses('newer', 1700));
    expect(move(s, '中', 1000)).toEqual(crosses('older', 1000));
  });

  it('またぐかどうかは、月・日まで含めて比べる', () => {
    const june = timePointYearMonth(1500, 6);
    const s = normalizeSeries(
      [entry(['前', 1000, null]), createAnchorEntry(anchorOf('後', [], []), june)],
      cal,
    );
    const to = (at: TimePoint): SeriesResult => changeStart(s, s.entries[0]!.anchor.id, at, cal);
    expect(to(y(1500)).ok).toBe(true);
    expect(to(timePointYearMonthDay(1500, 5, 31)).ok).toBe(true);
    const refused = { ok: false, reason: { code: 'startCrossesAnchor', side: 'newer', anchorStart: june } };
    // 1500 年 6 月と 1500 年 6 月 1 日は同じ時点。
    expect(to(timePointYearMonthDay(1500, 6, 1))).toEqual(refused);
    expect(to(timePointYearMonth(1500, 7))).toEqual(refused);
  });

  const apart = both(
    [['甲', 1000, 1200], ['乙', 1500, 1700], ['丙', 1700, 2000]],
    [['甲', 1000, 1200], ['乙', 1500, null], ['丙', 1700, 2000]],
  );
  it.each(apart)('時間的飛び地は、動かした歴史の錨が自分で覆う年のほかは埋まらない（%s）', (_, s) => {
    expect(moved(s, '丙', 1800)).toEqual([['甲', 1000, 1200], ['乙', 1500, 1800], ['丙', 1800, 2000]]);
    // 続いている期間の最初の歴史の錨をより新しい年へ動かした場合、元の位置の区間は引き継がれる
    // 歴史の錨がないため、存在しない区間になる。
    expect(moved(s, '乙', 1600)).toEqual([['甲', 1000, 1200], ['乙', 1600, 1700], ['丙', 1700, 2000]]);
    // 時間的飛び地の中へ。
    expect(moved(s, '乙', 1300)).toEqual([['甲', 1000, 1200], ['乙', 1300, 1700], ['丙', 1700, 2000]]);
    // 1 つ古い歴史の錨の終わりと同じ年・それより古い年へ動かすと、つながる。
    expect(moved(s, '乙', 1200)).toEqual([['甲', 1000, 1200], ['乙', 1200, 1700], ['丙', 1700, 2000]]);
    expect(moved(s, '乙', 1100)).toEqual([['甲', 1000, 1100], ['乙', 1100, 1700], ['丙', 1700, 2000]]);
    // 自分の終わり以降の、存在しない期間へは動かせない。
    expect(moved(s, '甲', 1200)).toBe('startNotBeforeEnd');
    expect(moved(s, '甲', 1300)).toBe('startNotBeforeEnd');
  });

  it.each(apart)('時間的飛び地を越えた所の歴史の錨も、またげない（%s）', (_, s) => {
    expect(move(s, '甲', 1500)).toEqual(crosses('newer', 1500));
    expect(move(s, '甲', 1600)).toEqual(crosses('newer', 1500));
    expect(move(s, '乙', 1000)).toEqual(crosses('older', 1000));
    expect(move(s, '丙', 1300)).toEqual(crosses('older', 1500));
  });
});

describe('changeStart — 終わりの書かれていなかった歴史の錨に、続きの途中で終わりを書き込まない（原則 3）', () => {
  it('動かした跡を埋める 1 つ前の歴史の錨も、動かした歴史の錨自身も、終わりなしのまま', () => {
    const two = seriesOf(['前', 1000, null], ['後', 1500, 2000]);
    expect(written(move(two, '後', 1600))).toEqual([['前', 1000, null], ['後', 1600, 2000]]);
    expect(written(move(two, '後', 1300))).toEqual([['前', 1000, null], ['後', 1300, 2000]]);
    const three = seriesOf(['前', 1000, null], ['中', 1500, null], ['後', 1700, 2000]);
    expect(written(move(three, '中', 1200))).toEqual([['前', 1000, null], ['中', 1200, null], ['後', 1700, 2000]]);
    expect(written(move(three, '中', 1600))).toEqual([['前', 1000, null], ['中', 1600, null], ['後', 1700, 2000]]);
  });

  it('もともと終わりが書かれていた歴史の錨は、動かした先の年が終わりに書かれる', () => {
    const two = seriesOf(['前', 1000, 1500], ['後', 1500, 2000]);
    expect(written(move(two, '後', 1600))).toEqual([['前', 1000, 1600], ['後', 1600, 2000]]);
  });

  it('終わり以降への移動を断る理由は、月日まで書かれた終わりを持つ', () => {
    const end = timePointYearMonthDay(1700, 3, 5);
    const s = normalizeSeries([entry(['前', 1000, 1500]), createAnchorEntry(anchorOf('後', [], []), y(1500), end)], cal);
    expect(move(s, '後', 1800)).toEqual({ ok: false, reason: { code: 'startNotBeforeEnd', runEnd: end } });
  });
});

// --- 乱数 -------------------------------------------------------------------

/** 続いている記録の並び（各要素は開始年の列と終わり）と、その 2 通りの書き方。 */
const twoWritingsArb = fc
  .record({
    cuts: fc.uniqueArray(fc.integer({ min: 0, max: 60 }), { minLength: 2, maxLength: 9 }),
    gaps: fc.array(fc.boolean(), { minLength: 9, maxLength: 9 }),
    openTail: fc.boolean(),
    one: fc.array(fc.boolean(), { minLength: 9, maxLength: 9 }),
    two: fc.array(fc.boolean(), { minLength: 9, maxLength: 9 }),
  })
  .map(({ cuts, gaps, openTail, one, two }) => {
    const years = [...cuts].sort((a, b) => a - b).map((t) => t * 10);
    const last = years.length - 1;
    // years[i]〜years[i+1] が i 番目の区間。gaps[i] の区間は時間的飛び地（先頭と、飛び地の次は飛び地にしない）。
    const present: number[] = [];
    for (let i = 0; i < last; i += 1) if (i === 0 || !(gaps[i]! && present.includes(i - 1))) present.push(i);
    const write = (explicit: readonly boolean[]): AnchorSeries =>
      seriesOf(...present.map((i): Span => {
        const tail = i === present[present.length - 1];
        const touching = present.includes(i + 1);
        const end = tail ? (openTail ? null : years[i + 1]!) : touching && !explicit[i]! ? null : years[i + 1]!;
        return [`a${String(i)}`, years[i]!, end];
      }));
    return { a: write(one), b: write(two) };
  });

const presentAt = (s: AnchorSeries, year: number): string | null => {
  const r = resolveAt(s, y(year), cal);
  return r.kind === 'present' ? String(r.entry.anchor.id) : null;
};
/** 途切れずに続いている記録ごとの [始まり, 終わり]。 */
const runs = (s: AnchorSeries): [number, number | null][] => {
  const out: [number, number | null][] = [];
  for (const [, start, end] of read(s)) {
    const prev = out[out.length - 1];
    if (prev !== undefined && prev[1] === start) prev[1] = end;
    else out.push([start, end]);
  }
  return out;
};
/** 動かす先。`near` なら両隣の歴史の錨の間（またがない年）、そうでなければどこでも。どちらも 5 年きざみ。 */
const targetYearArb = fc.record({ near: fc.boolean(), at: fc.integer({ min: 0, max: 130 }) });
const targetYear = (s: AnchorSeries, index: number, { near, at }: { near: boolean; at: number }): number => {
  if (!near) return (at - 5) * 5;
  const low = (s.entries[index - 1]?.start.year ?? -30) + 5;
  const high = (s.entries[index + 1]?.start.year ?? 640) - 5;
  return low + (at % ((high - low) / 5 + 1)) * 5;
};
const inRun = (run: readonly [number, number | null], t: number): boolean => t >= run[0] && (run[1] === null || t < run[1]);

describe('changeStart — 乱数（B517・B518）', () => {
  const runsPerProperty = { numRuns: 3000, seed: fcSeed(517518) };

  it('書かれた終わりの書き方が違っても、結果（断りも）が同じ', () => {
    let committed = 0;
    fc.assert(
      fc.property(twoWritingsArb, fc.nat(), targetYearArb, ({ a, b }, pick, target) => {
        expect(read(a)).toEqual(read(b));
        const index = pick % a.entries.length;
        const name = String(a.entries[index]!.anchor.id);
        const to = targetYear(a, index, target);
        const result = moved(a, name, to);
        expect(moved(b, name, to)).toEqual(result);
        if (typeof result !== 'string') committed += 1;
      }),
      runsPerProperty,
    );
    expect(committed).toBeGreaterThan(1000);
  });

  it('終わりを打つ順・歴史の錨を作る順を変えてから動かしても、結果が同じ', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.integer({ min: 1, max: 40 }), { minLength: 1, maxLength: 6 }).chain((years) =>
          fc.record({
            years: fc.constant(years),
            orders: fc.tuple(fc.shuffledSubarray(years, { minLength: years.length }), fc.shuffledSubarray(years, { minLength: years.length })),
            endAt: fc.tuple(fc.nat({ max: years.length }), fc.nat({ max: years.length })),
            pick: fc.nat({ max: years.length }),
            to: fc.integer({ min: -3, max: 52 }),
          }),
        ),
        ({ years, orders, endAt, pick, to }) => {
          const build = (order: readonly number[], when: number): AnchorSeries => {
            let s = seriesOf(['a0', 0, null]);
            const end = (): void => {
              const r = setEnd(s, s.entries[s.entries.length - 1]!.anchor.id, y(500), cal);
              if (!r.ok) throw new Error(r.reason.code);
              s = r.series;
            };
            order.forEach((t, k) => {
              if (k === when) end();
              s = applyPastEdit(s, y(t * 10), () => anchorOf(`a${String(t)}`, [], []), cal, 'userEdit');
            });
            if (when === order.length) end();
            return s;
          };
          const name = `a${String([0, ...years][pick]!)}`;
          const results = orders.map((order, i) => moved(build(order, endAt[i]!), name, to * 10));
          expect(results[1]).toEqual(results[0]);
        },
      ),
      runsPerProperty,
    );
  });

  it('ほかの歴史の錨をまたぐ・同じ年へ動かす移動は必ず断られ、またがない移動は自分の終わり以降のほかは通る', () => {
    const seen = { older: 0, newer: 0, end: 0, moved: 0 };
    fc.assert(
      fc.property(twoWritingsArb, fc.nat(), targetYearArb, ({ a }, pick, target) => {
        const index = pick % a.entries.length;
        const to = targetYear(a, index, target);
        const before = JSON.stringify(a);
        const r = move(a, String(a.entries[index]!.anchor.id), to);
        expect(JSON.stringify(a)).toBe(before);
        const older = a.entries[index - 1]?.start.year;
        const newer = a.entries[index + 1]?.start.year;
        const end = a.entries[index]!.end?.year;
        if (older !== undefined && to <= older) {
          expect(r).toEqual(crosses('older', older));
          seen.older += 1;
        } else if (newer !== undefined && to >= newer) {
          expect(r).toEqual(crosses('newer', newer));
          seen.newer += 1;
        } else if (end !== undefined && to >= end) {
          expect(r).toEqual({ ok: false, reason: { code: 'startNotBeforeEnd', runEnd: y(end) } });
          seen.end += 1;
        } else {
          expect(r.ok).toBe(true);
          seen.moved += 1;
        }
      }),
      runsPerProperty,
    );
    for (const count of Object.values(seen)) expect(count).toBeGreaterThan(100);
  });

  it('またがない移動では、歴史の錨の順・数・ほかの歴史の錨の中身と開始年と、続いている記録の終わりは変わらない', () => {
    fc.assert(
      fc.property(twoWritingsArb, fc.nat(), targetYearArb, ({ a }, pick, target) => {
        const index = pick % a.entries.length;
        const moving = a.entries[index]!;
        const name = String(moving.anchor.id);
        const to = targetYear(a, index, target);
        const r = move(a, name, to);
        if (!r.ok) return;
        expect(validateSeries(r.series, cal).ok).toBe(true);
        expect(r.series.entries.map((e) => e.start.year)).toEqual(a.entries.map((e, i) => (i === index ? to : e.start.year)));
        r.series.entries.forEach((e, i) => {
          expect(e.anchor).toBe(a.entries[i]!.anchor);
          // 終わりの書かれていなかった歴史の錨に、終わりを書き込まない（原則 3）。
          if (a.entries[i]!.end === null) expect(e.end).toBeNull();
        });
        const before = runs(a);
        const ownRun = before.findIndex((run) => inRun(run, moving.start.year));
        const isHead = before[ownRun]![0] === moving.start.year;
        for (let t = -30; t <= 640; t += 5) {
          const was = presentAt(a, t);
          const now = presentAt(r.series, t);
          // 新しく存在する年は、動かした先から元の開始年までの間で、動かした歴史の錨が覆う年だけ。
          if (was === null && now !== null) {
            expect([now, t >= to && t < moving.start.year]).toEqual([name, true]);
          }
          // 存在しなくなるのは、連続する期間の最初の歴史の錨が対象としていた年だけ。
          if (was !== null && now === null) expect([was, isHead]).toEqual([name, true]);
        }
        // 続いている記録の終わりはどれも同じ。1 つ古い期間の終わり以前へ動かしたときだけ、その期間と 1 つにつながる。
        const joined = before.findIndex((run, i) => isHead && i === ownRun - 1 && run[1] !== null && run[1] >= to);
        expect(runs(r.series).map((run) => run[1])).toEqual(before.filter((_, i) => i !== joined).map((run) => run[1]));
      }),
      runsPerProperty,
    );
  });

  it('動かして元の開始年へ戻すと、元の記録に戻る（1 つ古い期間とつながる移動を除く）', () => {
    let checked = 0;
    fc.assert(
      fc.property(twoWritingsArb, fc.nat(), targetYearArb, ({ a }, pick, target) => {
        const index = pick % a.entries.length;
        const moving = a.entries[index]!;
        const name = String(moving.anchor.id);
        const to = targetYear(a, index, target);
        const own = runs(a).find((run) => inRun(run, moving.start.year))!;
        if (runs(a).some((run) => run[0] !== own[0] && (inRun(run, to) || run[1] === to))) return;
        const there = move(a, name, to);
        if (!there.ok) return;
        expect(moved(there.series, name, moving.start.year)).toEqual(read(a));
        checked += 1;
      }),
      runsPerProperty,
    );
    expect(checked).toBeGreaterThan(1000);
  });

  it('入力の並びを書き換えない・同じ入力から同じ結果', () => {
    const s = seriesOf(['前', 1000, 1500], ['中', 1500, 1700], ['後', 1700, 2000]);
    const before = JSON.stringify(read(s));
    expect(move(s, '後', 1800)).toEqual(move(s, '後', 1800));
    expect(JSON.stringify(read(s))).toBe(before);
    expect(compare(s.entries[2]!.end!, y(2000), cal)).toBe(0);
  });
});
