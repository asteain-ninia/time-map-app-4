// 開始年を動かした後の記録が、書かれた終わりの書き方（終わりを打つ順・歴史の錨を作る順）によらず同じになること
// （B517・B518。要件定義書 §4.7 原則 3）と、続いている記録の全体の終わり・時間的飛び地を変えないこと。

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  applyPastEdit,
  changeStart,
  createAnchorEntry,
  effectiveEnd,
  isValidSeries,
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
import { timePointYear, timePointYearMonth, timePointYearMonthDay } from './time/time-point';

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

describe('changeStart — 続いている記録は途切れず、全体の終わりも変わらない（B517・B518）', () => {
  // 見た目が同じ記録の 2 つの書き方。左は終わりを打ってから歴史の錨を作った形、右は作ってから打った形。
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
  it.each(three)('B518: 別の歴史の錨を越えて動かしても、2000 年の終わりが残る（%s）', (_, s) => {
    expect(moved(s, '後', 1200)).toEqual([['前', 1000, 1200], ['後', 1200, 1500], ['中', 1500, 2000]]);
    expect(moved(s, '中', 1800)).toEqual([['前', 1000, 1700], ['後', 1700, 1800], ['中', 1800, 2000]]);
    expect(moved(s, '前', 1600)).toEqual([['中', 1500, 1600], ['前', 1600, 1700], ['後', 1700, 2000]]);
    expect(moved(s, '後', 800)).toEqual([['後', 800, 1000], ['前', 1000, 1500], ['中', 1500, 2000]]);
    // 全体の終わり以降へは、どの歴史の錨も動かせない。
    for (const name of ['前', '中', '後']) expect(moved(s, name, 2000)).toBe('startNotBeforeEnd');
  });

  it.each(three)('動かした先ちょうどの歴史の錨は置き換わり、終わりは残る（%s）', (_, s) => {
    expect(moved(s, '後', 1500)).toEqual([['前', 1000, 1500], ['後', 1500, 2000]]);
    expect(moved(s, '中', 1700)).toEqual([['前', 1000, 1700], ['中', 1700, 2000]]);
    expect(moved(s, '後', 1000)).toEqual([['後', 1000, 1500], ['中', 1500, 2000]]);
  });

  const apart = both(
    [['甲', 1000, 1200], ['乙', 1500, 1700], ['丙', 1700, 2000]],
    [['甲', 1000, 1200], ['乙', 1500, null], ['丙', 1700, 2000]],
  );
  it.each(apart)('時間的飛び地は、動かした歴史の錨が自分で覆う年のほかは埋まらない（%s）', (_, s) => {
    expect(moved(s, '丙', 1800)).toEqual([['甲', 1000, 1200], ['乙', 1500, 1800], ['丙', 1800, 2000]]);
    // 先頭の錨をより新しい年へ動かした跡は、続いていた前の錨が無いので存在しない年になる。
    expect(moved(s, '乙', 1600)).toEqual([['甲', 1000, 1200], ['乙', 1600, 1700], ['丙', 1700, 2000]]);
    // 時間的飛び地の中へ。
    expect(moved(s, '丙', 1300)).toEqual([['甲', 1000, 1200], ['丙', 1300, 1500], ['乙', 1500, 2000]]);
    // 時間的飛び地を越えて、前の続きの中へ。先頭でない錨は前の続きの終わりで終わる。
    expect(moved(s, '丙', 1100)).toEqual([['甲', 1000, 1100], ['丙', 1100, 1200], ['乙', 1500, 2000]]);
    // 先頭の錨は、自分が覆っていた年の終わりまで続く。
    expect(moved(s, '乙', 1100)).toEqual([['甲', 1000, 1100], ['乙', 1100, 1700], ['丙', 1700, 2000]]);
    // より新しい側の続きへは、越えて動かせない。
    expect(moved(s, '甲', 1300)).toBe('startNotBeforeEnd');
    expect(moved(s, '甲', 1600)).toBe('startNotBeforeEnd');
  });
});

describe('changeStart — 終わりの書かれていなかった歴史の錨に、続きの途中で終わりを書き込まない（原則 1）', () => {
  it('動かした跡を埋める 1 つ前の歴史の錨も、動かした歴史の錨自身も、終わりなしのまま', () => {
    const two = seriesOf(['前', 1000, null], ['後', 1500, 2000]);
    expect(written(move(two, '後', 1600))).toEqual([['前', 1000, null], ['後', 1600, 2000]]);
    expect(written(move(two, '後', 1300))).toEqual([['前', 1000, null], ['後', 1300, 2000]]);
    const three = seriesOf(['前', 1000, null], ['中', 1500, null], ['後', 1700, 2000]);
    expect(written(move(three, '中', 1200))).toEqual([['前', 1000, null], ['中', 1200, null], ['後', 1700, 2000]]);
    expect(written(move(three, '前', 1600))).toEqual([['中', 1500, null], ['前', 1600, null], ['後', 1700, 2000]]);
  });

  it('続きの最後になった歴史の錨には、続き全体の終わりを書く', () => {
    const three = seriesOf(['前', 1000, null], ['中', 1500, null], ['後', 1700, 2000]);
    expect(written(move(three, '後', 1200))).toEqual([['前', 1000, null], ['後', 1200, null], ['中', 1500, 2000]]);
    expect(written(move(three, '中', 1800))).toEqual([['前', 1000, null], ['後', 1700, 1800], ['中', 1800, 2000]]);
  });

  it('もともと終わりが書かれていた歴史の錨は、動かした先の年が終わりに書かれる', () => {
    const two = seriesOf(['前', 1000, 1500], ['後', 1500, 2000]);
    expect(written(move(two, '後', 1600))).toEqual([['前', 1000, 1600], ['後', 1600, 2000]]);
  });

  it('全体の終わり以降への移動を断る理由は、動かす歴史の錨自身でなく、続き全体の終わりを持つ', () => {
    const end = timePointYearMonthDay(1700, 3, 5);
    const s = normalizeSeries([entry(['前', 1000, 1500]), createAnchorEntry(anchorOf('後', [], []), y(1500), end)], cal);
    expect(move(s, '前', 1800)).toEqual({ ok: false, reason: { code: 'startNotBeforeEnd', runEnd: end } });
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
const inRun = (run: readonly [number, number | null], t: number): boolean => t >= run[0] && (run[1] === null || t < run[1]);

describe('changeStart — 乱数（B517・B518）', () => {
  const runsPerProperty = { numRuns: 3000, seed: 517518 };

  it('書かれた終わりの書き方が違っても、結果（断りも）が同じ', () => {
    let committed = 0;
    fc.assert(
      fc.property(twoWritingsArb, fc.nat(), fc.integer({ min: -5, max: 125 }), ({ a, b }, pick, to5) => {
        expect(read(a)).toEqual(read(b));
        const name = String(a.entries[pick % a.entries.length]!.anchor.id);
        const result = moved(a, name, to5 * 5);
        expect(moved(b, name, to5 * 5)).toEqual(result);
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
              s = applyPastEdit(s, y(t * 10), () => anchorOf(`a${String(t)}`, [], []), cal);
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

  it('続いている記録の終わり・時間的飛び地・ほかの歴史の錨の中身と開始年は変わらない', () => {
    fc.assert(
      fc.property(twoWritingsArb, fc.nat(), fc.integer({ min: -5, max: 125 }), ({ a }, pick, to5) => {
        const to = to5 * 5;
        const index = pick % a.entries.length;
        const target = a.entries[index]!;
        const name = String(target.anchor.id);
        const r = move(a, name, to);
        if (!r.ok) return;
        expect(isValidSeries(r.series, cal)).toBe(true);
        for (const e of r.series.entries) {
          const was = a.entries.find((x) => x.anchor.id === e.anchor.id)!;
          expect(e.anchor).toBe(was.anchor);
          expect(e.start.year).toBe(e.anchor.id === target.anchor.id ? to : was.start.year);
        }
        // 終わりの書かれていなかった錨に終わりが書かれるのは、続きの最後になったときだけ。
        r.series.entries.forEach((e, i) => {
          const wasOpen = a.entries.find((x) => x.anchor.id === e.anchor.id)!.end === null;
          if (wasOpen && e.end !== null) expect(e.end.year).not.toBe(r.series.entries[i + 1]?.start.year);
        });
        // 消えるのは、動かした先ちょうどの 1 本だけ。
        expect(a.entries.length - r.series.entries.length)
          .toBe(a.entries.some((e, i) => i !== index && e.start.year === to) ? 1 : 0);
        const before = runs(a);
        const own = before.find((run) => inRun(run, target.start.year))!;
        const isHead = own[0] === target.start.year;
        for (let t = -30; t <= 640; t += 5) {
          const was = presentAt(a, t);
          const now = presentAt(r.series, t);
          // 新しく存在する年は、動かした先から元の開始年までの間で、動かした歴史の錨が覆う年だけ。
          if (was === null && now !== null) {
            expect([now, t >= to && t < target.start.year]).toEqual([name, true]);
          }
          // 存在しなくなるのは、先頭の歴史の錨が覆っていた年だけ。
          if (was !== null && now === null) expect([was, isHead]).toEqual([name, true]);
        }
        // 続いている記録の終わりはどれも同じ。例外は、ほかの続きの終わりちょうどへ動かして 1 つにつながる形と、
        // 先頭の歴史の錨がほかの続きへ入る・越える形（仕様の問い）。
        const joins = before.some((run) => run[1] === to);
        const headCrosses = isHead && before.some((run) => run[0] < own[0] && (run[0] > to || inRun(run, to)));
        if (!joins && !headCrosses) expect(runs(r.series).map((run) => run[1])).toEqual(before.map((run) => run[1]));
      }),
      runsPerProperty,
    );
  });

  it('動かして元の開始年へ戻すと、元の記録に戻る（置き換え・ほかの続きに接する移動を除く）', () => {
    let checked = 0;
    fc.assert(
      fc.property(twoWritingsArb, fc.nat(), fc.integer({ min: -5, max: 125 }), ({ a }, pick, to5) => {
        const to = to5 * 5;
        const target = a.entries[pick % a.entries.length]!;
        const name = String(target.anchor.id);
        if (a.entries.some((e) => e.start.year === to)) return;
        const own = runs(a).find((run) => inRun(run, target.start.year))!;
        if (runs(a).some((run) => run[0] !== own[0] && (inRun(run, to) || run[1] === to))) return;
        // 1 つ前の続きより古い年へ越えると、間の続きにぶつかって終わる（仕様の問い）。
        if (runs(a).some((run) => run[0] < own[0] && run[0] > to)) return;
        const there = move(a, name, to);
        if (!there.ok) return;
        expect(moved(there.series, name, target.start.year)).toEqual(read(a));
        checked += 1;
      }),
      runsPerProperty,
    );
    expect(checked).toBeGreaterThan(1000);
  });

  it('入力の並びを書き換えない・同じ入力から同じ結果', () => {
    const s = seriesOf(['前', 1000, 1500], ['中', 1500, 1700], ['後', 1700, 2000]);
    const before = JSON.stringify(read(s));
    expect(move(s, '後', 1200)).toEqual(move(s, '後', 1200));
    expect(JSON.stringify(read(s))).toBe(before);
    expect(compare(s.entries[2]!.end!, y(2000), cal)).toBe(0);
  });
});
