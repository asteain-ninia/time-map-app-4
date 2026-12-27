// 錨レーンの純粋ロジック（設計書 §F.2 の 7 規則）を固定する。
//
// **ここで守りたいのは「図形の数をデータ量から切り離す」ことそのもの**である。5 万錨を
// 入れても図形が軸の画素数を超えないこと・件数 1 は印で 2 以上は密度帯になること・
// 前後の錨へのジャンプが対数時間であること（二分探索の結果が線形走査と一致すること）を
// 固定する。

import { describe, expect, it } from 'vitest';

import { getCalendar } from '../../domain/time/calendar';
import {
  timePointYear,
  timePointYearMonthDay,
  type TimePoint,
} from '../../domain/time/time-point';

import {
  LANE_DENSE_ACTION,
  LANE_HIT,
  aggregateAnchorLane,
  densityRatio,
  fitLaneLabels,
  LANE_LABEL_GAP_PX,
  laneLabelSlots,
  laneDenseAction,
  laneHitTest,
  laneSourceOf,
  markColumnsOf,
  nextAnchorIndex,
  previousAnchorIndex,
  runSegments,
  yearAtPixel,
  zoomLaneStep,
} from './anchor-lane';
import { viewFromTimePoints, viewSpanDays } from './timebar';


const calendar = getCalendar('gregorian');

function view(minYear: number, maxYear: number, px: number) {
  return viewFromTimePoints(timePointYear(minYear), timePointYear(maxYear), px, calendar);
}

function sourceOfYears(years: readonly number[], runs?: readonly [number, number | null][]) {
  const starts: TimePoint[] = years.map((y) => timePointYear(y));
  const r = (runs ?? [[years[0] ?? 0, null]]).map(([s, e]) => ({
    start: timePointYear(s),
    end: e === null ? null : timePointYear(e),
  }));
  return laneSourceOf(starts, r, calendar);
}

describe('規則 3 — 1 パス集計（Uint32Array 1 本）', () => {
  it('視野の中の錨だけを画素の列へ数え込む', () => {
    const src = sourceOfYears([0, 100, 200, 5000]);
    const agg = aggregateAnchorLane(src, view(0, 1000, 100));
    // 5000 年は視野の外なので数えない。
    expect(agg.inView).toBe(3);
    expect(agg.width).toBe(100);
  });

  it('同じ画素列に 2 本以上あれば件数が積み上がる（個別の印は作らない）', () => {
    const src = sourceOfYears([1200, 1201, 1202]);
    const agg = aggregateAnchorLane(src, view(0, 10000, 100));
    expect(agg.maxCount).toBe(3);
    expect(agg.markCount).toBe(0);
    expect(agg.denseCount).toBe(1);
  });

  it('**図形の数は軸の画素数を超えない**（5 万錨でも）', () => {
    const years = Array.from({ length: 50_000 }, (_, i) => i);
    const src = sourceOfYears(years);
    const agg = aggregateAnchorLane(src, view(0, 50_000, 1568));
    expect(src.starts.length).toBe(50_000);
    expect(agg.shapeCount).toBeLessThanOrEqual(1568);
    expect(agg.shapeCount).toBe(agg.markCount + agg.denseCount);
  });

  it('渡した配列を使い回す（幅が同じなら確保し直さない）', () => {
    const src = sourceOfYears([0, 10]);
    const scratch = new Uint32Array(50);
    const a = aggregateAnchorLane(src, view(0, 100, 50), scratch);
    expect(a.counts).toBe(scratch);
    const b = aggregateAnchorLane(src, view(0, 100, 50), a.counts);
    expect(b.counts).toBe(scratch);
    // 前回の数が残らない（毎回ゼロで埋める）。
    expect(b.inView).toBe(2);
  });

  it('幅 0 / 幅の無い表示範囲では空の集計を返す', () => {
    const src = sourceOfYears([0]);
    expect(aggregateAnchorLane(src, view(0, 100, 0)).shapeCount).toBe(0);
    expect(aggregateAnchorLane(src, view(100, 100, 50)).shapeCount).toBe(0);
  });
});

describe('規則 2 — 件数 1 は印、2 以上は密度帯', () => {
  it('件数 1 の列の位置を返す（観測口が読む）', () => {
    // **表示範囲は右端を含まない**（U09 の区間と同じ半開区間）ので、ちょうど右端の年は
    // 視野の外である。9900 年は最後の列（99）に入る。
    const src = sourceOfYears([0, 5000, 9900]);
    const agg = aggregateAnchorLane(src, view(0, 10000, 100));
    const marks = markColumnsOf(agg);
    expect(marks.length).toBe(3);
    expect(marks[0]).toBe(0);
    expect(marks[2]).toBe(99);
  });

  it('表示範囲の右端ちょうどの年は視野の外（半開区間）', () => {
    const src = sourceOfYears([10000]);
    expect(aggregateAnchorLane(src, view(0, 10000, 100)).inView).toBe(0);
  });

  it('密度の割合は対数で伸ばす（2 件と 20 件が見分けられる）', () => {
    expect(densityRatio(2, 50_000)).toBeLessThan(densityRatio(20, 50_000));
    expect(densityRatio(50_000, 50_000)).toBe(1);
    expect(densityRatio(0, 10)).toBe(0);
  });
});

describe('ヒットテストと前後ジャンプ（二分探索）', () => {
  it('±4px に 1 本だけなら「1 本」を返す', () => {
    const src = sourceOfYears([0, 5000, 10000]);
    const v = view(0, 10000, 100);
    const hit = laneHitTest(src, v, 50);
    expect(hit.kind).toBe(LANE_HIT.Single);
    expect(hit.count).toBe(1);
    expect(hit.firstIndex).toBe(1);
  });

  it('±4px に 2 本以上あれば「2 本以上」を返し、個別の錨は返さない', () => {
    const src = sourceOfYears([1200, 1210, 1220]);
    const v = view(0, 10000, 100);
    const hit = laneHitTest(src, v, 12);
    expect(hit.kind).toBe(LANE_HIT.Dense);
    expect(hit.count).toBe(3);
  });

  it('どこにも届かなければ「無し」', () => {
    const src = sourceOfYears([0]);
    expect(laneHitTest(src, view(0, 10000, 100), 80).kind).toBe(LANE_HIT.None);
  });

  it('前後の錨の添字が線形走査と一致する（対数時間の実装が正しい）', () => {
    const years = Array.from({ length: 2000 }, (_, i) => i * 3);
    const src = sourceOfYears(years);
    const starts = src.starts;
    for (const probe of [0, 1, 500, 1999, 5999]) {
      const day = starts[probe] ?? 0;
      let expectedPrev = -1;
      for (let i = 0; i < starts.length; i += 1) {
        if ((starts[i] as number) < day) expectedPrev = i;
      }
      let expectedNext = -1;
      for (let i = starts.length - 1; i >= 0; i -= 1) {
        if ((starts[i] as number) > day) expectedNext = i;
      }
      expect(previousAnchorIndex(starts, day)).toBe(expectedPrev);
      expect(nextAnchorIndex(starts, day)).toBe(expectedNext);
    }
  });

  it('端では止まる（-1 を返す）', () => {
    const src = sourceOfYears([100, 200]);
    expect(previousAnchorIndex(src.starts, src.starts[0] as number)).toBe(-1);
    expect(nextAnchorIndex(src.starts, src.starts[1] as number)).toBe(-1);
  });

  // --- `[` `]` の端と隙間（2026-09-07 の手直し。GPT の指摘）--------------------

  it('錨が 1 本も無ければ、前へも次へも -1（断りを出す側へ渡る）', () => {
    const src = sourceOfYears([]);
    expect(previousAnchorIndex(src.starts, 0)).toBe(-1);
    expect(nextAnchorIndex(src.starts, 0)).toBe(-1);
  });

  it('錨と錨のあいだに居るときは、その両隣を指す', () => {
    const src = sourceOfYears([100, 200, 300]);
    const between = ((src.starts[0] as number) + (src.starts[1] as number)) / 2;
    expect(previousAnchorIndex(src.starts, between)).toBe(0);
    expect(nextAnchorIndex(src.starts, between)).toBe(1);
  });

  it('同じ年に複数の錨があっても 1 本ずつ進む（年で丸めない）', () => {
    // 年の途中に始まる錨（1200 年 1 月 1 日 / 6 月 1 日 / 1201 年）。`]` は
    // **次の年**ではなく **次の錨**へ行く ―― 年で丸めると同じ年の 2 本目に永久に
    // 届かない（レールの逃げ道 3 が行き止まりになる）。
    const starts: TimePoint[] = [
      timePointYearMonthDay(1200, 1, 1),
      timePointYearMonthDay(1200, 6, 1),
      timePointYear(1201),
    ];
    const src = laneSourceOf(starts, [{ start: starts[0] as TimePoint, end: null }], calendar);
    const first = src.starts[0] as number;
    expect(nextAnchorIndex(src.starts, first)).toBe(1);
    expect(previousAnchorIndex(src.starts, src.starts[1] as number)).toBe(0);
    expect(nextAnchorIndex(src.starts, src.starts[1] as number)).toBe(2);
  });

  it('前後の添字は、日をずらしながら全域で線形走査と一致する', () => {
    const src = sourceOfYears([0, 3, 7, 8, 100, 1000]);
    const starts = src.starts;
    const lo = (starts[0] as number) - 5;
    const hi = (starts[starts.length - 1] as number) + 5;
    for (let day = lo; day <= hi; day += 37) {
      let prev = -1;
      for (let i = 0; i < starts.length; i += 1) if ((starts[i] as number) < day) prev = i;
      let next = -1;
      for (let i = starts.length - 1; i >= 0; i -= 1) if ((starts[i] as number) > day) next = i;
      expect(previousAnchorIndex(starts, day), `${String(day)} 日の前`).toBe(prev);
      expect(nextAnchorIndex(starts, day), `${String(day)} 日の次`).toBe(next);
    }
  });
});

// --- 当たり判定の手直し（2026-09-07）----------------------------------------

describe('当たり判定 — 押した画素列と、視野の外の錨', () => {
  it('押した列に錨が 1 本だけなら、隣の錨が ±4px に居ても「1 本」を返す', () => {
    // 実測: 1 万年の軸を 100px で見ると 1px ≒ 100 年。1200 年と 1210 年は
    // 別の画素列だが ±4px には両方入るので、旧版は「2 本以上」を返し、
    // **印を押しても飛べず 1 段拡大しか起きなかった**（何度押しても同じ）。
    const src = sourceOfYears([1200, 1500]);
    const v = view(0, 10000, 1000); // 1px = 10 年
    const px = ((1200 * 365.2425) / (10000 * 365.2425)) * 1000; // 1200 年の画素
    const hit = laneHitTest(src, v, px);
    expect(hit.kind).toBe(LANE_HIT.Single);
    expect(hit.firstIndex).toBe(0);
  });

  it('普通の表示窓の右端ちょうどに始まる錨は、集計にも当たり判定にも入らない', () => {
    // 時間軸全体の終端とは異なり、通常の表示範囲では右端の錨は数えない。当たり判定だけが
    // `upperBound` で右端を含めていたので、**印が 1 つも描かれていない列で「1 本ある」**と
    // 返していた（2026-09-07 の最終手直し）。
    const src = sourceOfYears([0, 10000]);
    const v = view(0, 10000, 100);
    const agg = aggregateAnchorLane(src, v);
    expect(agg.inView, '集計は普通の表示窓の右端の錨を数えない').toBe(1);
    // いちばん右の画素列を押しても、上限の錨には当たらない。
    expect(laneHitTest(src, v, 99.9).kind).toBe(LANE_HIT.None);
    expect(laneHitTest(src, v, 100).kind).toBe(LANE_HIT.None);
  });

  it('視野の外の錨は数えない（右端で「向こう側」を掴まない）', () => {
    // 集計は半開区間（右端の歴史の錨は数えない）なのに、当たり判定だけが表示範囲外の歴史の錨に
    // 反応していた。そのため、印が 1 つも描かれていない列を押すと「2 本以上」と表示されていた。
    const src = sourceOfYears([0, 5000, 10000]);
    const v = viewFromTimePoints(timePointYear(0), timePointYear(2000), 100, calendar);
    // 右端（2000 年）の 1px 手前。5000 年の錨は視野の外なので数えない。
    expect(laneHitTest(src, v, 99).kind).toBe(LANE_HIT.None);
  });
});

describe('規則 6 — 逃げ道（1 段拡大と束の吹き出し）', () => {
  it('1 段拡大は表示範囲を狭め、押した位置の年を保つ', () => {
    const v = view(0, 10000, 1000);
    const zoomed = zoomLaneStep(v, 500, calendar);
    expect(viewSpanDays(zoomed)).toBeLessThan(viewSpanDays(v));
    // 押した位置の年が、拡大後もだいたい同じ位置に居る。
    const before = yearAtPixel(500, v, calendar).year;
    const after = yearAtPixel(500, zoomed, calendar).year;
    expect(Math.abs(after - before)).toBeLessThanOrEqual(10);
  });

  it('別の年にまたがるうちは「1 段拡大」、同じ年に重なっていれば「束の吹き出し」', () => {
    const spread = sourceOfYears([1200, 1300, 1400]);
    const v = view(0, 10000, 100);
    expect(laneDenseAction(spread, v, laneHitTest(spread, v, 13), calendar)).toBe(
      LANE_DENSE_ACTION.Zoom,
    );
    // **同じ年**（開始は厳密に増加するので月日で分かれている）。ここが「日で見る」形だと
    // 束は永久に出ない ―― 同じ日の錨は 2 本と存在し得ないからである。
    const sameYear = laneSourceOf(
      [1, 2, 3].map((m) => ({ granularity: 'yearMonth' as const, year: 1200, month: m })),
      [{ start: timePointYear(1200), end: null }],
      calendar,
    );
    expect(laneDenseAction(sameYear, v, laneHitTest(sameYear, v, 12), calendar)).toBe(
      LANE_DENSE_ACTION.Bundle,
    );
  });
});

describe('存続している期間の帯（FR-60: 空白はそのまま空白）', () => {
  it('区間を画素に直し、視野の外は切り落とす', () => {
    const src = sourceOfYears([0, 500], [
      [0, 200],
      [400, null],
    ]);
    const segs = runSegments(src, view(0, 1000, 100));
    expect(segs.length).toBe(2);
    expect(segs[0]?.startPx).toBeCloseTo(0, 0);
    expect(segs[0]?.endPx).toBeCloseTo(20, 0);
    expect(segs[1]?.startPx).toBeCloseTo(40, 0);
    expect(segs[1]?.endPx).toBe(100);
  });
});

describe('位置 → 時刻は年に丸める（§O の B-4）', () => {
  it('月日を作らない', () => {
    const point = yearAtPixel(37, view(0, 10000, 100), calendar);
    expect(point.granularity).toBe('year');
  });
});

describe('B124 — 錨の名前の札は、帯に入るときだけ出す', () => {
  const MARK = 5;
  /** 1 文字 10px で測る（canvas の代わり）。 */
  const measure = (text: string): number => text.length * 10;

  it('帯は「印の右」から「次の錨の印の手前」まで。名前が入る錨だけ札になる', () => {
    // 0〜1000 年を 1000px で見る（1 年 ≒ 1px）。錨は 100・400・410 年。
    const src = sourceOfYears([100, 400, 410]);
    const v = view(0, 1000, 1000);
    const slots = laneLabelSlots(src, v, MARK);
    // 410 年は 400 年の 10px 先なので、400 年の帯は床に届かず置き場所が無い。
    expect(slots.map((s) => s.index)).toEqual([0, 2]);
    const s0 = slots[0]!;
    expect(s0.startPx).toBeCloseTo(100 + MARK + LANE_LABEL_GAP_PX, 0);
    expect(s0.endPx).toBeCloseTo(400 - MARK - LANE_LABEL_GAP_PX, 0);
    // 最後の錨は継続中なので、帯は軸の右端まで。
    expect(slots[1]!.endPx).toBeCloseTo(1000 - MARK - LANE_LABEL_GAP_PX, 0);

    const names = ['ローマ', 'ローマ帝国', '東ローマ帝国'];
    const labels = fitLaneLabels(slots, (i) => names[i] ?? '', measure);
    expect(labels.map((l) => l.text)).toEqual(['ローマ', '東ローマ帝国']);
  });

  it('文字の幅が帯の幅を超えたら出さない（省略記号で縮めない）', () => {
    const src = sourceOfYears([100, 200]);
    const slots = laneLabelSlots(src, view(0, 1000, 1000), MARK);
    // 100 年の帯で使える幅は 100 − 5×2 − 4×2 = 82px。8 文字（80px）は入り、9 文字は入らない。
    const width = slots[0]!.endPx - slots[0]!.startPx;
    expect(width).toBeCloseTo(82, 0);
    expect(fitLaneLabels([slots[0]!], () => 'あ'.repeat(8), measure)).toHaveLength(1);
    expect(fitLaneLabels([slots[0]!], () => 'あ'.repeat(9), measure)).toHaveLength(0);
  });

  it('存続が途切れたら、帯はそこで終わる（空白の期間に名前を書かない）', () => {
    // 100 年に始まり 150 年で終わり、600 年に再び現れる。
    const src = sourceOfYears(
      [100, 600],
      [
        [100, 150],
        [600, null],
      ],
    );
    const slots = laneLabelSlots(src, view(0, 1000, 1000), MARK);
    expect(slots[0]!.endPx).toBeCloseTo(150 - MARK - LANE_LABEL_GAP_PX, 0);
  });

  it('印が左の外にあっても、帯が中へ掛かっていれば左端から書く', () => {
    const src = sourceOfYears([100, 800]);
    const slots = laneLabelSlots(src, view(500, 1000, 500), MARK);
    expect(slots[0]!.index).toBe(0);
    expect(slots[0]!.startPx).toBe(LANE_LABEL_GAP_PX);
  });

  it('右の断り書きの分だけ右端を縮められる', () => {
    const src = sourceOfYears([100]);
    const slots = laneLabelSlots(src, view(0, 1000, 1000), MARK, 700);
    expect(slots[0]!.endPx).toBeCloseTo(700 - LANE_LABEL_GAP_PX, 0);
  });

  it('12px に満たない幅でも、収まる短い名前は出す（測る前に捨てない）', () => {
    // 印の間隔 29px: 使える幅は 29 − 5×2 − 4×2 = 11px。
    const src = sourceOfYears([100, 129]);
    const slots = laneLabelSlots(src, view(0, 1000, 1000), MARK);
    expect(slots[0]?.index).toBe(0);
    expect(slots[0]!.endPx - slots[0]!.startPx).toBeCloseTo(11, 0);
    expect(fitLaneLabels([slots[0]!], () => 'I', () => 3).map((l) => l.text)).toEqual(['I']);
  });

  it('名前の無い錨は出さない', () => {
    const src = sourceOfYears([100]);
    const slots = laneLabelSlots(src, view(0, 1000, 1000), MARK);
    expect(fitLaneLabels(slots, () => '', measure)).toEqual([]);
  });

  it('5 万錨が表示範囲に入っていても、文字を 1 つも測らない（帯がどれも 1px に満たない）', () => {
    const years = Array.from({ length: 50_000 }, (_, i) => i * 0.2);
    const starts = years.map((_, i) =>
      timePointYearMonthDay(Math.floor(i / 5), (i % 5) + 1, 1),
    );
    const src = laneSourceOf(starts, [{ start: starts[0]!, end: null }], calendar);
    const v = view(0, 10_000, 1568);
    let measured = 0;
    const slots = laneLabelSlots(src, v, MARK);
    fitLaneLabels(slots, () => '名前', (t) => {
      measured += 1;
      return t.length;
    });
    // 最後の 1 本だけは右端まで帯が伸びるので置き場所になりうる。それ以外は間隔が印より狭く、
    // 置き場所が無い。
    expect(slots.length).toBeLessThanOrEqual(1);
    expect(measured).toBeLessThanOrEqual(1);
  });
});
