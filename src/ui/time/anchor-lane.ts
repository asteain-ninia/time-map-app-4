// UI layer (U21 / 時刻レール): 錨レーンの純粋ロジック（設計書 §F.2 の 7 規則）。
//
// **描く図形の数をデータ量から切り離す**のがこの module の役目である。裁定 2 は
// 「(a) 印を出すのは選択中の地物だけ (b) 1 地物でも印が極めて多い前提で」と課しており、
// 設計は「1 地物が 5 万錨」を想定してよいと読む（§F.2）。素直に錨 1 本＝図形 1 個で
// 描くと 5 万個の図形になるので、**画素の列ごとに件数を数え、1 本なら印・2 本以上なら
// 密度帯**に畳む。図形の数は軸の画素数（1600 幅なら 1568）で頭打ちになる。
//
// **費用の置き場所を 2 つに分ける**（規則 3 と規則 4）。
//   - 選択が変わったとき … 系列を引き、U02 の正規化を 1 回だけ通して {@link AnchorLaneSource}
//     を作る。
//   - 表示範囲・幅が変わったとき … {@link aggregateAnchorLane} の 1 パスだけを走らせる。
//     **正規化はこの経路に 1 回も出てこない** ―― `normalize` はグレゴリオ暦なら O(1) だが
//     月の長さを 12 回足す定数費用があり、5 万錨 × 表示範囲の変化ごとに走らせると
//     受け入れ条件（再集計 16ms 以内）を素通しできない。
//
// **現在時刻が動いただけでは再集計しない**（規則 4）。再生ヘッドの位置を描き直すだけで
// よいので、再生中に毎フレーム 5 万錨を数え直すことは無い。
//
// 純粋（framework-free）なので node のテストで固定できる（教訓 5.41）。

import type { Calendar } from '../../domain/time/calendar';
import { denormalize, normalize, type Normalized } from '../../domain/time/normalized';
import { complete, timePointYear, timePointYearMonth, type TimePoint } from '../../domain/time/time-point';

import type { RailTickUnit } from './rail-ticks';

import {
  MIN_VIEW_DAYS,
  pixelToTime,
  ZOOM_STEP,
  viewSpanDays,
  zoomView,
  type TimeBarView,
} from './timebar';

/** 存続している期間 1 本（U02 正規化の日数）。`endDay` が null なら継続中。 */
export interface LaneRun {
  readonly startDay: number;
  readonly endDay: number | null;
}

/**
 * レーンの元データ。**選択が変わったときだけ**作り直す（規則 4 の再集計の契機とは連動しない）。
 * `starts` は昇順（系列の不変条件 INV-1 が保証する）で、二分探索の前提でもある。
 */
export interface AnchorLaneSource {
  /** 錨の開始（U02 正規化の日数）。昇順。 */
  readonly starts: Float64Array;
  /** 存続している期間。空白の期間は「区間と区間のあいだ」として残る（FR-60）。 */
  readonly runs: readonly LaneRun[];
}

/** 錨を 1 本も持たないレーン（選択が無いとき）。 */
export const EMPTY_LANE_SOURCE: AnchorLaneSource = {
  starts: new Float64Array(0),
  runs: [],
};

/**
 * 素材を組む。**U02 の正規化を通るのはここだけ**で、以降の集計・当たり判定・ジャンプは
 * すべて日数の整数で行う。
 *
 * **前提: `starts` は昇順**（系列の不変条件 INV-1「厳密に増加する開始時刻」）。ここで
 * 並べ替え直さないのは、呼び出し側が同じ添字で錨そのもの（`AnchorEntry`）を持って
 * いるからである ―― 日数だけを並べ替えると添字の対応が黙って壊れ、`[` `]` のジャンプが
 * 別の錨へ飛ぶ。選り分け（集約地物の下位領域）で間引いても順序は保たれる。
 */
export function laneSourceOf(
  starts: readonly TimePoint[],
  runs: readonly { readonly start: TimePoint; readonly end: TimePoint | null }[],
  calendar: Calendar,
): AnchorLaneSource {
  const days = new Float64Array(starts.length);
  for (let i = 0; i < starts.length; i += 1) {
    const p = starts[i];
    days[i] = p === undefined ? 0 : (normalize(p, calendar) as number);
  }
  return {
    starts: days,
    runs: runs.map((r) => ({
      startDay: normalize(r.start, calendar) as number,
      endDay: r.end === null ? null : (normalize(r.end, calendar) as number),
    })),
  };
}

/** 1 パス集計の結果。図形の数は {@link AnchorLaneAggregate.shapeCount} で観測できる。 */
export interface AnchorLaneAggregate {
  /** 画素の列ごとの件数。長さは {@link width}。 */
  readonly counts: Uint32Array;
  /** 軸の画素数。 */
  readonly width: number;
  /** 視野に入った錨の本数。 */
  readonly inView: number;
  /** いちばん混んでいる列の件数（濃さと高さの基準）。 */
  readonly maxCount: number;
  /** 件数 1 の列の数（＝菱形の印の数）。 */
  readonly markCount: number;
  /** 件数 2 以上の列の数（＝密度帯の縦棒の数）。 */
  readonly denseCount: number;
  /** 描く図形の数。**軸の画素数を超えない**（受け入れ条件）。 */
  readonly shapeCount: number;
}

const EMPTY_COUNTS = new Uint32Array(0);

/** 空の集計（幅が 0、または錨が 1 本も無いとき）。 */
export const EMPTY_LANE_AGGREGATE: AnchorLaneAggregate = {
  counts: EMPTY_COUNTS,
  width: 0,
  inView: 0,
  maxCount: 0,
  markCount: 0,
  denseCount: 0,
  shapeCount: 0,
};

/**
 * 規則 3 の 1 パス集計。`Uint32Array` 1 本へ数え込むだけで、図形は 1 つも作らない。
 *
 * `scratch` を渡すと使い回す（幅が同じなら確保し直さない）。**渡さなければ毎回確保する**
 * ので、テストからは素直に呼べる。呼び出し側（レーンの hook）は自分の ref を渡して
 * 5 万錨の再集計で GC を起こさないようにする。
 */
export function aggregateAnchorLane(
  source: AnchorLaneSource,
  view: TimeBarView,
  scratch?: Uint32Array,
): AnchorLaneAggregate {
  const width = Math.max(0, Math.floor(view.pixelLength));
  const span = viewSpanDays(view);
  if (width <= 0 || span <= 0) return EMPTY_LANE_AGGREGATE;

  const counts =
    scratch !== undefined && scratch.length === width ? scratch : new Uint32Array(width);
  counts.fill(0);

  const min = view.min as number;
  const scale = width / span;
  const starts = source.starts;
  // 通常の表示範囲は半開区間。時間軸そのものの終端だけを最後の列に含める。浮動小数点の積で右端が
  // 偶然幅未満になっても重複して数えない。
  const max = view.max as number;
  const limit = lowerBound(starts, max);
  let inView = 0;
  for (let i = 0; i < limit; i += 1) {
    const x = ((starts[i] as number) - min) * scale;
    if (x < 0 || x >= width) continue;
    const column = x | 0;
    counts[column] = (counts[column] as number) + 1;
    inView += 1;
  }
  if (view.includesTimelineEnd === true) {
    const terminalCount = upperBound(starts, max) - limit;
    counts[width - 1] = (counts[width - 1] as number) + terminalCount;
    inView += terminalCount;
  }

  let maxCount = 0;
  let markCount = 0;
  let denseCount = 0;
  for (let i = 0; i < width; i += 1) {
    const c = counts[i] as number;
    if (c === 0) continue;
    if (c === 1) markCount += 1;
    else denseCount += 1;
    if (c > maxCount) maxCount = c;
  }

  return {
    counts,
    width,
    inView,
    maxCount,
    markCount,
    denseCount,
    shapeCount: markCount + denseCount,
  };
}

/** 件数 1 の列の画素位置（左端からの px）。観測口 `getAnchorMarkPositions()` が読む。 */
export function markColumnsOf(aggregate: AnchorLaneAggregate): readonly number[] {
  const out: number[] = [];
  for (let i = 0; i < aggregate.width; i += 1) {
    if (aggregate.counts[i] === 1) out.push(i);
  }
  return out;
}

// --- 当たり判定と前後ジャンプ（規則 6 の逃げ道 3 つ） -----------------------

/** レーンを押した／触れたときの答え。 */
export const LANE_HIT = {
  /** 錨が届かない。 */
  None: 'none',
  /** ちょうど 1 本。 */
  Single: 'single',
  /** 2 本以上。**個別の錨は返さない**（規則 2）。 */
  Dense: 'dense',
} as const;

export type LaneHitKind = (typeof LANE_HIT)[keyof typeof LANE_HIT];

export interface LaneHit {
  readonly kind: LaneHitKind;
  /** 届いた錨の本数。 */
  readonly count: number;
  /** 届いた範囲の最初の錨の添字（`starts` の添字）。届かなければ -1。 */
  readonly firstIndex: number;
  /** 同じく最後の錨の添字。届かなければ -1。 */
  readonly lastIndex: number;
}

const NO_HIT: LaneHit = { kind: LANE_HIT.None, count: 0, firstIndex: -1, lastIndex: -1 };

/** ヒットの許容（px）。§F.2「±4px 以内の錨を返す」。 */
export const LANE_HIT_TOLERANCE_PX = 4;

/** `starts` のうち `day` 以上の最初の添字（lower bound）。無ければ length。 */
export function lowerBound(starts: Float64Array, day: number): number {
  let lo = 0;
  let hi = starts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((starts[mid] as number) < day) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** `starts` のうち `day` より大きい最初の添字（upper bound）。無ければ length。 */
export function upperBound(starts: Float64Array, day: number): number {
  let lo = 0;
  let hi = starts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((starts[mid] as number) <= day) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** 画素位置 → 日数（端は視野の外へ出さない）。 */
export function pixelToDay(px: number, view: TimeBarView): number {
  const span = viewSpanDays(view);
  if (view.pixelLength <= 0 || span <= 0) return view.min as number;
  const f = px / view.pixelLength;
  return (view.min as number) + f * span;
}

/** 日数 → 画素位置（視野の外でもそのまま返す。描画側が捨てる）。 */
export function dayToPixel(day: number, view: TimeBarView): number {
  const span = viewSpanDays(view);
  if (span <= 0) return 0;
  return ((day - (view.min as number)) / span) * view.pixelLength;
}

/**
 * 右クリックの年指定に使うピクセル位置に対応する時刻。**年に丸める**（設計書 §O の B-4 / 増分 2 の中身 1c）。1px が数年に
 * 当たる軸では位置から算出した月日に意味が無く、編集時刻は現在時刻に一本化されているので、丸めずに
 * 置くと月日つきの錨が保存ファイルに増える。**この年の丸めはここ 1 か所だけ**にして、
 * 利用側が個別に対策しなくてよい形にする（教訓 5.29）。左クリックの帯は B1058 の別の決まり。
 */
export function yearAtPixel(
  px: number,
  view: TimeBarView,
  calendar: Calendar,
): TimePoint {
  const day = Math.round(pixelToDay(px, view));
  return timePointYear(denormalize(day as Normalized, calendar).year);
}

/**
 * 空の帯を押した位置に対応する時刻（B1058）。目盛りと同じ粒度で、月・年なら各期間の始め。
 * 窓の左端が期間の途中でも、押した月・年を変えない。始めが窓の外なら時刻移動の確定後に窓を寄せる。
 * 錨の印、右クリック、スライダー、再生の換算はここを通さない。
 */
export function laneTimeAtPixel(
  px: number,
  view: TimeBarView,
  calendar: Calendar,
  unit: RailTickUnit,
): TimePoint {
  const day = pixelToTime(px, view, calendar);
  if (unit === 'day') return day;
  const { year, month } = complete(day);
  return unit === 'year' ? timePointYear(year) : timePointYearMonth(year, month);
}

/** 押した列・許容範囲の右端は半開。時間軸の終端へ届いたときだけ閉じる。 */
function rightBoundOfHit(starts: Float64Array, view: TimeBarView, hi: number): number {
  return view.includesTimelineEnd === true && hi === (view.max as number)
    ? upperBound(starts, hi)
    : lowerBound(starts, hi);
}

/**
 * `px` の前後 {@link LANE_HIT_TOLERANCE_PX} に入る錨を **二分探索** で数える（§F.2 の
 * ヒットテスト）。5 万件の錨でも O(log n) で、受け入れ条件の 1ms を満たす。
 */
export function laneHitTest(
  source: AnchorLaneSource,
  view: TimeBarView,
  px: number,
  tolerancePx: number = LANE_HIT_TOLERANCE_PX,
): LaneHit {
  if (source.starts.length === 0) return NO_HIT;
  const min = view.min as number;
  const max = view.max as number;

  // ①**押した画素列そのものに 1 本だけなら、その錨を返す**（2026-09-07 の手直し）。
  //
  // 旧版はいきなり ±4px で数えていたので、**隣の印が 4px 未満のところにあると
  // 「2 本以上」になり、印を狙って押しても飛ばずに 1 段拡大した**（実機で再現）。
  // 描いてあるのは画素の列なので、**列の中に 1 本しか無いなら、それが押されたもの**
  // である（描画と当たり判定を同じ単位で見る＝教訓 5.29）。
  const columnDays = view.pixelLength > 0 ? viewSpanDays(view) / view.pixelLength : 0;
  if (columnDays > 0) {
    const column = Math.floor(px);
    const colLo = Math.max(min, pixelToDay(column, view));
    const colHi = Math.min(max, pixelToDay(column + 1, view));
    if (colHi > colLo) {
      // 集計と同じく列は半開区間。ただし時間軸そのものの終端は最後の列に入る。
      const cFirst = lowerBound(source.starts, colLo);
      const cLast = rightBoundOfHit(source.starts, view, colHi) - 1;
      if (cLast === cFirst && cFirst >= 0 && cFirst < source.starts.length) {
        return { kind: LANE_HIT.Single, count: 1, firstIndex: cFirst, lastIndex: cFirst };
      }
    }
  }

  // ②それ以外は ±`tolerancePx` で数える。集計と同じ境界条件で視野外の錨を除く。
  const lo = Math.max(min, pixelToDay(px - tolerancePx, view));
  const hi = Math.min(max, pixelToDay(px + tolerancePx, view));
  if (hi <= lo) return NO_HIT;
  const first = lowerBound(source.starts, lo);
  const last = rightBoundOfHit(source.starts, view, hi) - 1;
  if (last < first) return NO_HIT;
  const count = last - first + 1;
  return {
    kind: count === 1 ? LANE_HIT.Single : LANE_HIT.Dense,
    count,
    firstIndex: first,
    lastIndex: last,
  };
}

/**
 * 1 つ前の錨の添字（`day` より **前** に始まる最後の錨）。端では -1。
 * 二分探索なので対数時間（受け入れ条件「`[` `]` のジャンプが対数時間」）。
 */
export function previousAnchorIndex(starts: Float64Array, day: number): number {
  return lowerBound(starts, day) - 1;
}

/** 1 つ次の錨の添字（`day` より **後** に始まる最初の錨）。端では -1。 */
export function nextAnchorIndex(starts: Float64Array, day: number): number {
  const i = upperBound(starts, day);
  return i >= starts.length ? -1 : i;
}

// --- 逃げ道 1（1 段拡大）と逃げ道 2（束の吹き出し） -------------------------

/**
 * 1 段階あたりの拡大率。**「その範囲へ 1 段」**（§F.2 規則 6-1）は「押すたびに軸が狭まり、やがて
 * 件数 1 の印に分かれる」ことなので、1 回で列の幅まで飛ばさず一定の倍率で拡大する。4 倍だと 1
 * 万年の軸は 7 回で 1 年強まで狭まる。
 */
export const LANE_ZOOM_FACTOR = 4;

/**
 * 押した画素列へ 1 段拡大した表示範囲を返す。**その列の時間範囲より狭くはしない**（それ
 * 以上拡大しても列の中身は変わらないので、拡大し続ける意味がない）。
 */
export function zoomLaneStep(
  view: TimeBarView,
  focusPx: number,
  calendar: Calendar,
): TimeBarView {
  const span = viewSpanDays(view);
  if (span <= 0 || view.pixelLength <= 0) return view;
  const columnSpan = span / view.pixelLength;
  const target = Math.max(span / LANE_ZOOM_FACTOR, columnSpan, MIN_VIEW_DAYS);
  if (target >= span) return view;
  // 拡大の処理は `timebar.zoomView` に一本化する（教訓 5.29 単一の判定）。刻みは `ZOOM_STEP` の
  // 指数なので、目標の幅から刻み数を割り出して渡す。
  const notches = Math.log(target / span) / Math.log(ZOOM_STEP);
  return zoomView(view, notches, focusPx, calendar);
}

/** 密集した列を押したときの行き先。 */
export const LANE_DENSE_ACTION = {
  /** まだほどける ⇒ 1 段拡大する（逃げ道 1）。 */
  Zoom: 'zoom',
  /** これ以上ほどけない ⇒ 束の吹き出しを出す（逃げ道 2）。 */
  Bundle: 'bundle',
} as const;

export type LaneDenseAction =
  (typeof LANE_DENSE_ACTION)[keyof typeof LANE_DENSE_ACTION];

/**
 * 密集した列を押したときに拡大でほどけるか（§F.2 規則 6）。
 *
 * **「十分に拡大しても同じ画素に重なるとき（1 年に複数の錨があるとき）」が束の出番**である
 * ―― 条文のこの括弧が判定そのものになる。届いた錨が全部同じ年なら、月日まで並べて
 * 読み分けられる一覧（束の吹き出し）へ切り替える。
 *
 * **「同じ日か」で見てはいけない。** 系列の不変条件 INV-1 は開始時刻が厳密に増加すること
 * を保証するので、同じ日の錨は 2 本と存在し得ない ―― 日で見ると束は**永久に出ない**
 * （＝逃げ道 2 が死んだ枝になる）。表示範囲が下限まで寄っているときも束にする。
 */
export function laneDenseAction(
  source: AnchorLaneSource,
  view: TimeBarView,
  hit: LaneHit,
  calendar: Calendar,
): LaneDenseAction {
  if (hit.kind !== LANE_HIT.Dense) return LANE_DENSE_ACTION.Zoom;
  const first = source.starts[hit.firstIndex];
  const last = source.starts[hit.lastIndex];
  if (first === undefined || last === undefined) return LANE_DENSE_ACTION.Zoom;
  if (viewSpanDays(view) <= MIN_VIEW_DAYS) return LANE_DENSE_ACTION.Bundle;
  const firstYear = denormalize(Math.round(first) as Normalized, calendar).year;
  const lastYear = denormalize(Math.round(last) as Normalized, calendar).year;
  return firstYear === lastYear ? LANE_DENSE_ACTION.Bundle : LANE_DENSE_ACTION.Zoom;
}

// --- 存続している期間の帯 ---------------------------------------------------

/** 画面に出す帯 1 本（px）。視野の外は切り落とす。 */
export interface LaneSegment {
  readonly startPx: number;
  readonly endPx: number;
  /**
   * その帯が **終わっているか**（終了が設定されていて、その位置が表示範囲の中にある）。終端の印を
   * 表示するのに使う（司令塔の決定 (12)：「この年で終了する」を押したあと、終端がレーンで見える）。
   */
  readonly closed: boolean;
}

/**
 * 存続している期間を画素の区間に直す。**空白の期間（穴）は区間と区間のあいだとして
 * 残る**（FR-60 の条文どおり）。継続中（`endDay === null`）は右端まで伸ばす。
 */
export function runSegments(
  source: AnchorLaneSource,
  view: TimeBarView,
): readonly LaneSegment[] {
  const out: LaneSegment[] = [];
  if (view.pixelLength <= 0 || viewSpanDays(view) <= 0) return out;
  for (const run of source.runs) {
    const rawStart = dayToPixel(run.startDay, view);
    const rawEnd =
      run.endDay === null ? view.pixelLength : dayToPixel(run.endDay, view);
    const startPx = Math.max(0, Math.min(view.pixelLength, rawStart));
    const endPx = Math.max(0, Math.min(view.pixelLength, rawEnd));
    if (endPx <= startPx) {
      // 時間軸の終端で初めて存在する場合にも、その1画素を残す。
      if (view.includesTimelineEnd === true && run.startDay === (view.max as number)
        && (run.endDay === null || run.endDay > run.startDay)) {
        out.push({ startPx: Math.max(0, view.pixelLength - 1), endPx: view.pixelLength, closed: false });
      }
      continue;
    }
    // 「終わっている」帯かどうかを持たせる（司令塔の決定 (12)）。終端の印を錨の菱形と区別できる形で
    // 表示するために、描画側が必要とする。
    out.push({ startPx, endPx, closed: run.endDay !== null && rawEnd <= view.pixelLength });
  }
  return out;
}

/**
 * 密度帯の高さの割合（0〜1）。件数が増えるほど高く・濃くする。**対数**で伸ばすのは、
 * 1 対 50000 の比を線形で描くと 2 件と 20 件が見分けられなくなるためである。
 */
export function densityRatio(count: number, maxCount: number): number {
  if (count <= 0 || maxCount <= 1) return count > 0 ? 1 : 0;
  return Math.min(1, Math.log(count) / Math.log(maxCount));
}

// --- 錨の名前の札（B124、2026-11-03 の所有者の裁定） -------------------------
//
// **札は帯の中にだけ書く。入らなければ出さない。** 判定は「その錨の帯の幅」と「名前の文字の
// 幅」で行う（裁定。設計書 §F.2 規則 7 の「錨名称ラベルの表示可否判定」）。帯 1 本は、その錨の
// 印から **次の錨の印・存続の終わり・表示範囲の右端のうち最も手前** までで、その中の
// 「印の右から、次の印の手前まで」が札を置ける幅になる。
//
// 旧版の `shouldShowLabel`（帯が軸の 8% 以上なら出す）は文字の幅を見ていなかったので、
// 長い名前は 8% の帯からはみ出し、短い名前は 8% 未満の帯に入るのに出なかった。本番から
// 呼ばれないまま取り除かれていた（`docs/実装済み.md` 2026-11-01）。比率の閾値は戻さない。
//
// **文字の幅を測るのは canvas の側**（`measureText`）で、ここは測る口を受け取るだけにして
// node で固定できる形にする（教訓 5.41）。**測る回数は名前の長さでなく軸の幅で頭打ちになる** ――
// 置き場所を持てる錨は、印 2 つ分と余白 2 つ分（18px）より広い間隔の錨だけなので、1568px の軸で
// 多くて 90 本ほど。5 万錨が表示範囲に入っていても、間隔はどれも 1px に満たないので置き場所が
// 無く、文字は 1 つも測らない。

/** 印と札、札と次の印のあいだの余白（px）。 */
export const LANE_LABEL_GAP_PX = 4;
/**
 * ラベルを置ける幅がこれ以下なら、幅を測る前に除外する。**どんな名前も絶対に入らない幅**にする
 * （0px。文字は幅を持つ）。旧版は 12px で切っていたので、幅 11px に収まる「I」のような短い名前まで
 * 測らずに除外していた（GPT の審査）。処理速度はこの下限値ではなく、上の「軸の幅で頭打ち」で保つ。
 */
export const LANE_LABEL_MIN_SLOT_PX = 0;

/** 札を置ける場所 1 つ。 */
export interface LaneLabelSlot {
  /** `source.starts` の添字（＝レーンが描いている錨の添字）。 */
  readonly index: number;
  /** 札の左端（印の右。印が表示範囲の左の外なら左端から）。 */
  readonly startPx: number;
  /** 札が使える右端。 */
  readonly endPx: number;
}

/**
 * 表示範囲に帯が掛かる錨ごとに、ラベルを置ける場所を返す。幅が下限値に届かないものは返さない。
 * `markHalfPx` は印（菱形）の半幅、`rightLimitPx` はラベルを置いてよい右端（上位領域の名前の注記が
 * レーンの右に重なるときに縮める。省略すると軸の右端）。
 */
export function laneLabelSlots(
  source: AnchorLaneSource,
  view: TimeBarView,
  markHalfPx: number,
  rightLimitPx: number = view.pixelLength,
): readonly LaneLabelSlot[] {
  const out: LaneLabelSlot[] = [];
  const starts = source.starts;
  const width = view.pixelLength;
  if (starts.length === 0 || width <= 0 || viewSpanDays(view) <= 0) return out;
  const right = Math.min(width, rightLimitPx);
  // 表示範囲の左の外に始まって、帯が中へ掛かっている錨も含める（直前の 1 本）。
  const first = Math.max(0, lowerBound(starts, view.min as number) - 1);
  const last = lowerBound(starts, view.max as number) - 1;
  const runs = source.runs;
  let r = 0;
  for (let i = first; i <= last; i += 1) {
    const day = starts[i] as number;
    // その錨が居る存続の区間（どの区間にも入らない錨は、地物が居ないので札を出さない）。
    let run = runs[r];
    while (run !== undefined && run.endDay !== null && run.endDay <= day) {
      r += 1;
      run = runs[r];
    }
    if (run === undefined || run.startDay > day) continue;
    const next = starts[i + 1];
    let bandEnd = run.endDay ?? Number.POSITIVE_INFINITY;
    if (next !== undefined && next < bandEnd) bandEnd = next;
    const markPx = dayToPixel(day, view);
    const endEdge = bandEnd === Number.POSITIVE_INFINITY ? width : dayToPixel(bandEnd, view);
    const startPx = markPx < 0 ? LANE_LABEL_GAP_PX : markPx + markHalfPx + LANE_LABEL_GAP_PX;
    const endPx = Math.min(endEdge - markHalfPx, right) - LANE_LABEL_GAP_PX;
    if (endPx - startPx <= LANE_LABEL_MIN_SLOT_PX) continue;
    out.push({ index: i, startPx, endPx });
  }
  return out;
}

/** 描く札 1 枚。 */
export interface LaneLabel {
  readonly index: number;
  readonly x: number;
  readonly text: string;
  readonly width: number;
}

/**
 * 配置場所ごとに名前の幅を測り、**収まるものだけ**をラベルにする（収まらなければ出さない。
 * 省略記号で縮めることもしない）。名前の無い錨（空文字）は出さない。
 */
export function fitLaneLabels(
  slots: readonly LaneLabelSlot[],
  nameAt: (index: number) => string,
  measure: (text: string) => number,
): readonly LaneLabel[] {
  const out: LaneLabel[] = [];
  for (const slot of slots) {
    const text = nameAt(slot.index);
    if (text === '') continue;
    const w = measure(text);
    if (w > slot.endPx - slot.startPx) continue;
    out.push({ index: slot.index, x: slot.startPx, text, width: w });
  }
  return out;
}
