// ドメイン層（time）: 正規化された整数表現と、それに基づく基本計算。
//
// 正規化値は、指定された暦の基準時点（0 年 1 月 1 日）からの通算日数（整数）を表す不透明なブランド
// 付き整数である。基本単位（正規化値 1 単位 = 1 日）はここだけで定義し、他の関数では係数を掛け
// 直さない（教訓 5.16、二重のスケーリングを避ける）。比較・期間・包含の判定はすべてこの整数表現で
// 計算するため、浮動小数点誤差が発生せず（FR-70 / FR-72）、関数間の結果も一致する（単一の真実源）。

import {
  daysInMonth,
  daysInYear,
  monthsPerYear,
  type Calendar,
} from './calendar';
import {
  complete,
  type CompleteTimePoint,
  type TimePoint,
} from './time-point';

declare const normalizedBrand: unique symbol;

/**
 * 暦の基準時点からの通算日数を表す、不透明なブランド付き整数型。
 * 生の `number` と相互に代入できないため、正規化値と未正規化の数値を混同しない。
 */
export type Normalized = number & { readonly [normalizedBrand]: 'Normalized' };

/** 3 値の順序比較の結果。 */
export type Ordering = -1 | 0 | 1;

/**
 * 標準的なグレゴリオ暦の規則（4 で割り切れ、100 の倍数は除外するが 400 の倍数は含む）に基づく、
 * 半開区間 [0, n) 内のうるう年の個数を O(1) で求める。n < 0 のときは [n, 0) 内のうるう年の個数を
 * 負の数で返す。これにより、符号の規約を「基準時点から n 年までに累積したうるう日の数」に
 * 一致させる。
 *
 * 導出: n >= 1 のとき 0 年（うるう年）を数えて、[0, n) のうるう年の個数は ⌊(n-1)/4⌋ - ⌊(n-1)/100⌋ +
 * ⌊(n-1)/400⌋ + 1 となる。負の被除数にも正しく動作する床除算を使い、補助関数 g(k)（閉区間 [0, k]
 * のうるう年の個数）の差として表す。
 */
function floorDiv(a: number, b: number): number {
  return Math.floor(a / b);
}

/** k >= 0 のとき、閉区間 [0, k] に含まれるグレゴリオ暦のうるう年の個数を返す。 */
function gregorianLeapsThrough(k: number): number {
  // 0..k のうち、4 で割り切れる年の数から 100 の倍数を引き、400 の倍数を足す。
  return floorDiv(k, 4) - floorDiv(k, 100) + floorDiv(k, 400) + 1;
}

/**
 * 半開区間 [0, year) 内のグレゴリオ暦のうるう年の個数を O(1) で返す。
 * year < 0 のときは負の値を返す。
 */
function gregorianLeapsToYearStart(year: number): number {
  if (year > 0) return gregorianLeapsThrough(year - 1);
  if (year === 0) return 0;
  // 負の年の場合、[year, 0) 内のうるう年の個数を負にして返し、基準時点からの累積の符号に合わせる。
  // [year, -1] の個数は through(-1) - through(year-1) で求める。
  // k < 0 のときの through(k) は同じ床除算の式を用いた両端を含む個数である。
  return -(gregorianLeapsThrough(-1) - gregorianLeapsThrough(year - 1));
}

/**
 * 基準時点（0 年 1 月 1 日）から (year, 1 月 1 日) までの日数を返す。
 * 各年の実際の日数を整数演算だけで数えるため、うるう年を正確に反映する。
 *
 * グレゴリオ暦では O(1) で計算する。各年は `commonLen` 日にうるう年ごとに 1 日だけ加えた日数であり
 * （{@link daysInYear} を参照）、範囲内のうるう年の個数が閉じた式で求まるためである。
 * 独自のうるう年規則を持つ将来の独自暦では、代わりの処理として年ごとのループで正確に合計する。
 */
function daysToYearStart(calendar: Calendar, year: number): number {
  if (year === 0) return 0;
  if (calendar.id === 'gregorian') {
    const commonLen = calendar.commonMonthDays.reduce((sum, d) => sum + d, 0);
    return commonLen * year + gregorianLeapsToYearStart(year);
  }
  // 代わりの処理: 独自暦向けに各年の日数を順に合計する（O(|year|)）。
  let days = 0;
  if (year > 0) {
    for (let y = 0; y < year; y++) {
      days += daysInYear(calendar, y);
    }
  } else {
    // 負の年の場合は、`year` から 0 の手前までの各年の日数を引く。
    for (let y = -1; y >= year; y--) {
      days -= daysInYear(calendar, y);
    }
  }
  return days;
}

/**
 * TimePoint をブランド付き整数表現に正規化する。未指定の月日は、単一の補完経路を通じて暦の既定値（1
 * 月 1 日）で補完する。負の年（紀元前）は天文学的な連続年数で扱う。
 * 渡される値は暦に対して有効であることを前提とする（`validate` を参照）。
 */
export function normalize(point: TimePoint, calendar: Calendar): Normalized {
  const c: CompleteTimePoint = complete(point);
  let days = daysToYearStart(calendar, c.year);
  // 対象の月より前の各月の日数を加算する。
  for (let m = 1; m < c.month; m++) {
    days += daysInMonth(calendar, c.year, m);
  }
  // 日は 1 始まりであるため、1 日では 0 を加算する。
  days += c.day - 1;
  return days as Normalized;
}

/**
 * {@link normalize} の逆変換を行う。年・月・日がすべて確定した CompleteTimePoint を返す。
 * 元の未指定の粒度は意図的に復元できない。往復一致は補完後の完全な値に対して定義される（注意点:
 * 往復一致の基準は補完後の完全値）。
 */
export function denormalize(value: Normalized, calendar: Calendar): CompleteTimePoint {
  let remaining = value as number;
  // 基準時点からの年を順にたどって該当する年を特定する。
  let year = 0;
  if (remaining >= 0) {
    for (;;) {
      const len = daysInYear(calendar, year);
      if (remaining < len) break;
      remaining -= len;
      year++;
    }
  } else {
    do {
      year--;
      remaining += daysInYear(calendar, year);
    } while (remaining < 0);
  }
  // remaining はこの時点で `year` 年内の 0 始まりの日数インデックスになっている。
  const months = monthsPerYear(calendar);
  let month = 1;
  while (month <= months) {
    const len = daysInMonth(calendar, year, month);
    if (remaining < len) break;
    remaining -= len;
    month++;
  }
  const day = remaining + 1;
  return { year, month, day };
}

/** 2 つの正規化値の整数の差（日数）: b - a。 */
function diff(a: Normalized, b: Normalized): number {
  return (b as number) - (a as number);
}

/**
 * 2 つの正規化値を 3 値で比較する。a の方が古ければ -1、同時なら 0、a の方が新しければ +1 を返す。
 * 整数型の基本単位だけで計算する。
 */
export function compareNormalized(a: Normalized, b: Normalized): Ordering {
  const d = diff(a, b);
  if (d > 0) return -1;
  if (d < 0) return 1;
  return 0;
}

/**
 * 暦のもとで 2 つの TimePoint を 3 値で比較する。他の箇所と同じ正規化を通すため、
 * 期間や包含の判定と結果が食い違わない（単一の真実源）。
 */
export function compare(a: TimePoint, b: TimePoint, calendar: Calendar): Ordering {
  return compareNormalized(normalize(a, calendar), normalize(b, calendar));
}

/**
 * `from` から `to` までの期間を、基本単位である日数（整数）で返す。
 * `to` の方が新しければ正、古ければ負、同時なら 0 になる。
 * 正規化値の差として計算し、係数は掛けない。
 */
export function durationNormalized(from: Normalized, to: Normalized): number {
  return diff(from, to);
}

/** 暦のもとで 2 つの TimePoint 間の日数を返す（to - from）。 */
export function duration(from: TimePoint, to: TimePoint, calendar: Calendar): number {
  return durationNormalized(normalize(from, calendar), normalize(to, calendar));
}

/**
 * 正規化値に対する状態継続の判定を行う。`point` が半開区間 [startInclusive, endExclusive) に
 * 含まれるなら true を返す。`endExclusive` が null のときは右側が開いた区間（終了なし、
 * 状態が永続する）となり、point >= start の判定だけを行う。
 * これは FR-55（状態は開始時刻から次の歴史の錨の開始時刻の直前まで継続する）を実装したものである。
 */
export function isWithinNormalized(
  point: Normalized,
  startInclusive: Normalized,
  endExclusive: Normalized | null,
): boolean {
  if (compareNormalized(point, startInclusive) < 0) return false;
  if (endExclusive === null) return true;
  return compareNormalized(point, endExclusive) < 0;
}

/**
 * 暦のもとで TimePoint に対する状態継続の判定を行う。他の処理と同じ正規化と比較を通す（単一の真実
 * 源）。`endExclusive === null` は終了のない区間を表す。
 */
export function isWithin(
  point: TimePoint,
  startInclusive: TimePoint,
  endExclusive: TimePoint | null,
  calendar: Calendar,
): boolean {
  return isWithinNormalized(
    normalize(point, calendar),
    normalize(startInclusive, calendar),
    endExclusive === null ? null : normalize(endExclusive, calendar),
  );
}

/**
 * 時刻が `intervals`（半開区間。終わりの null は終了なし）のどれかに含まれるかを判定する関数を
 * 返す。区間は 1 度だけ正規化する。多数の時刻と多数の区間を比較する箇所（どちらも歴史の錨の数に
 * 比例する）では、この関数を使う。
 */
export function intervalsTest(
  intervals: readonly { readonly start: TimePoint; readonly end: TimePoint | null }[],
  calendar: Calendar,
): (point: TimePoint) => boolean {
  const spans = intervals.map(({ start, end }) => ({
    start: normalize(start, calendar),
    end: end === null ? null : normalize(end, calendar),
  }));
  return (point) => {
    const at = normalize(point, calendar);
    return spans.some((span) => isWithinNormalized(at, span.start, span.end));
  };
}

/**
 * 半開区間 [aStart, aEnd) と [bStart, bEnd) が重なるかを判定する。終わりの null は終了なしを表す。
 * 端が接するだけの場合（`aEnd` と `bStart` が同じ時刻）は重ならない。
 */
export function intervalsOverlap(
  aStart: TimePoint,
  aEnd: TimePoint | null,
  bStart: TimePoint,
  bEnd: TimePoint | null,
  calendar: Calendar,
): boolean {
  return (bEnd === null || compare(aStart, bEnd, calendar) < 0) && (aEnd === null || compare(bStart, aEnd, calendar) < 0);
}

/**
 * 時刻を古い順に並べ、同じ時刻の 2 つ目以降を除外する。同じ時刻どうしでは、先に渡されたものを残す。
 */
export function sortUniqueTimes(times: readonly TimePoint[], calendar: Calendar): TimePoint[] {
  const sorted = [...times].sort((a, b) => compare(a, b, calendar));
  const out: TimePoint[] = [];
  for (const t of sorted) {
    const last = out[out.length - 1];
    if (last === undefined || compare(last, t, calendar) !== 0) out.push(t);
  }
  return out;
}
