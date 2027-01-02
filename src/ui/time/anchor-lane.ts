// 歴史の帯に描くものの計算。
//
// 歴史の錨は 1 つの地物に 5 万個あってもよいようにする。画素の列ごとに数え、1 個なら印、
// 2 個以上なら濃さで表すので、図形の数は幅の画素数を超えない。
//
// 重い計算は分けてある。年を日数に直すのは、選択が変わったときだけ（{@link AnchorLaneSource}）。
// 表示範囲や幅が変わったときは、数え直すだけ（{@link aggregateAnchorLane}）。
// 今の年が動いただけなら、どちらもしない。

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

/** 地物が存在する期間（日数）。`endDay` が null なら続いている。 */
export interface LaneRun {
  readonly startDay: number;
  readonly endDay: number | null;
}

/** 帯の元のデータ。選択が変わったときだけ作り直す。 */
export interface AnchorLaneSource {
  /** 歴史の錨の開始（日数）。古い順。 */
  readonly starts: Float64Array;
  /** 存続している期間。空白の期間は「区間と区間のあいだ」として残る。 */
  readonly runs: readonly LaneRun[];
}

/** 錨を 1 本も持たないレーン（選択が無いとき）。 */
export const EMPTY_LANE_SOURCE: AnchorLaneSource = {
  starts: new Float64Array(0),
  runs: [],
};

/**
 * 元のデータを作る。`starts` は古い順で渡す。ここでは並べ替えない。呼び出し側が、
 * 同じ順番で歴史の錨を持っているため。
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

/** 数えた結果。 */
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
  /** 描く図形の数。幅の画素数を超えない。 */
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

/** 画素の列ごとに数える。`scratch` を渡すと使い回す。 */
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
  // 範囲の右端は含まない。時間軸の終わりのときだけ、最後の列に入れる。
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

/** 歴史の錨が 1 個だけの列の位置（左端からの px）。`getAnchorMarkPositions()` が読む。 */
export function markColumnsOf(aggregate: AnchorLaneAggregate): readonly number[] {
  const out: number[] = [];
  for (let i = 0; i < aggregate.width; i += 1) {
    if (aggregate.counts[i] === 1) out.push(i);
  }
  return out;
}

/** レーンを押した／触れたときの答え。 */
export const LANE_HIT = {
  /** 錨が届かない。 */
  None: 'none',
  /** ちょうど 1 本。 */
  Single: 'single',
  /** 2 個以上。どれを指したかは決めない。 */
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

/** 印から何 px まで離れてよいか。 */
export const LANE_HIT_TOLERANCE_PX = 4;

/** `starts` のうち、`day` 以上の最初の番号。無ければ length。 */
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

/** `starts` のうち、`day` より後の最初の番号。無ければ length。 */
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
 * 右クリックした位置の年。1px が数年に当たることもあるので、月日は出さない。左クリックは
 * {@link laneTimeAtPixel} を使う。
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
 * 帯の、印の無い所を押したときの時刻。目盛りと同じ単位（年・月・日）で、その期間の始めにする。
 * 始めが画面の外なら、移動した後に表示範囲を寄せる。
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

/** 押した列・許容範囲の右端は含まない（半開区間）。時間軸の終端に達したときだけ含める。 */
function rightBoundOfHit(starts: Float64Array, view: TimeBarView, hi: number): number {
  return view.includesTimelineEnd === true && hi === (view.max as number)
    ? upperBound(starts, hi)
    : lowerBound(starts, hi);
}

/** `px` の前後 {@link LANE_HIT_TOLERANCE_PX} にある歴史の錨を、二分探索で数える。 */
export function laneHitTest(
  source: AnchorLaneSource,
  view: TimeBarView,
  px: number,
  tolerancePx: number = LANE_HIT_TOLERANCE_PX,
): LaneHit {
  if (source.starts.length === 0) return NO_HIT;
  const min = view.min as number;
  const max = view.max as number;

  // 押した列に 1 個だけなら、それを返す。先に前後 4px で数えると、隣に印があるだけで
  // 「2 個以上」になり、印を押しても飛ばない。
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

  // ほかは前後 `tolerancePx` で数える。画面の外のものは除く。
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

/** `day` より前に始まる、最後の歴史の錨の番号。無ければ -1。 */
export function previousAnchorIndex(starts: Float64Array, day: number): number {
  return lowerBound(starts, day) - 1;
}

/** `day` より後に始まる、最初の歴史の錨の番号。無ければ -1。 */
export function nextAnchorIndex(starts: Float64Array, day: number): number {
  const i = upperBound(starts, day);
  return i >= starts.length ? -1 : i;
}

/** 1 回の拡大の倍率。押すたびに少しずつ拡大し、やがて 1 個ずつの印に分かれる。 */
export const LANE_ZOOM_FACTOR = 4;

/**
 * 押した所へ 1 段拡大した範囲。その列の期間より狭くはしない。それ以上拡大しても、
 * 中身は変わらない。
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
  // 拡大は `timebar.zoomView` で行う。刻みは `ZOOM_STEP` の指数なので、目標の幅から逆算する。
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
 * 2 個以上ある所を押したとき、拡大するか、一覧を出すか。全部同じ年か、もう拡大できなければ、
 * 一覧を出す。「同じ日か」で見てはいけない。同じ日の歴史の錨は 2 個ありえないので、
 * 一覧が出なくなる。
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

/** 画面に出す帯 1 本（px）。視野の外は切り落とす。 */
export interface LaneSegment {
  readonly startPx: number;
  readonly endPx: number;
  /** この帯の終わりが画面の中にあるか。終わりの印を出すために使う。 */
  readonly closed: boolean;
}

/**
 * 存在する期間を、画素の区間にする。存在しない期間は、区間の間の空きになる。続いているものは
 * 右端まで伸ばす。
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
    out.push({ startPx, endPx, closed: run.endDay !== null && rawEnd <= view.pixelLength });
  }
  return out;
}

/** 濃さの割合（0〜1）。対数にする。そのままの比だと、2 個と 20 個を見分けられない。 */
export function densityRatio(count: number, maxCount: number): number {
  if (count <= 0 || maxCount <= 1) return count > 0 ? 1 : 0;
  return Math.min(1, Math.log(count) / Math.log(maxCount));
}

// 歴史の錨の名前。帯の中に入るものだけを出し、入らなければ出さない。置けるのは、その印の右から、
// 次の印・存在の終わり・画面の右端のうち、いちばん近い所まで。
//
// 「帯が幅の 8% 以上なら出す」という決め方は使わない。長い名前がはみ出し、短い名前が入るのに
// 出ない。
//
// 文字の幅は canvas で測るので、測る関数を受け取る。印の間が狭ければ測らないので、
// 歴史の錨が多くても、測るのは多くて 90 回ほど。

/** 印と札、札と次の印のあいだの余白（px）。 */
export const LANE_LABEL_GAP_PX = 4;
/** 置ける幅がこれ以下なら、測らない。どんな名前も入らない 0px にする。 */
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
 * 名前を置ける所を返す。`markHalfPx` は印の幅の半分、`rightLimitPx` は置いてよい右端（省略すれば
 * 軸の右端）。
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
  // 表示範囲の左外側から始まり、帯が表示範囲にかかっている錨も含める（直前の 1 本）。
  const first = Math.max(0, lowerBound(starts, view.min as number) - 1);
  const last = lowerBound(starts, view.max as number) - 1;
  const runs = source.runs;
  let r = 0;
  for (let i = first; i <= last; i += 1) {
    const day = starts[i] as number;
    // その錨が含まれる存続区間（どの区間にも入らない錨は、地物が存在しないのでラベルを出さない）。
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

/** 幅を測り、収まるものだけを残す。省略記号で縮めない。 */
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
