// ドメイン層（time）: 暦設定に応じた TimePoint の検証。
//
// 範囲外の月、うるう年を考慮した範囲外の日、整数でない値、粒度の不一致を拒否する。
// 例外は投げず、機械的に判定できる理由を含む判別可能な結果を返す。
// これにより、呼び出し側やテストで拒否の理由を検証できる。
// また、ここでの範囲検査により、normalize および denormalize における検査なしの添字アクセス（注意
// 点: noUncheckedIndexedAccess の月構成テーブル）の安全性を確保する。

import { daysInMonth, monthsPerYear, type Calendar } from './calendar';
import type { TimePoint } from './time-point';

/** TimePoint の検証が失敗した理由。 */
export type TimeValidationError =
  | 'year-not-integer'
  | 'year-out-of-range'
  | 'month-not-integer'
  | 'day-not-integer'
  | 'month-out-of-range'
  | 'day-out-of-range';

export type TimeValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: TimeValidationError };

/**
 * 年の絶対値の上限（両端を含む）。天文学的な連続年数を使うため、有効な範囲は [-MAX_YEAR, MAX_YEAR]
 * である。
 *
 * 理由: 正規化表現は基準時点からの整数の日数（約 365.25 × year）である。
 * `year` が制限なく大きくなると次の 2 種類の不具合が発生し、どちらもこのモジュールが保証する不変
 * 条件を破る。
 *
 * 1. 精度の崩壊。`daysToYearStart` は `commonLen * year` を計算する。
 *    年が極端に大きいとこの積が `Number.MAX_SAFE_INTEGER` を超え、`+ day - 1` のオフセットが
 *    気付かれないまま失われる。結果として同じ年の異なる日が同じ整数に正規化され、
 *    compare / duration / isWithin が正確ではなくなる。これは浮動小数点誤差のない計算を保証する
 *    FR-70 / FR-72 に違反する。
 * 2. 無制限のループと処理の停止。`denormalize` と、`daysToYearStart` の独自暦における代わりの処理は
 *    1 年ずつ走査する。正規化値が事実上無限大になると、数百京回規模の反復が発生して処理が停止する。
 *
 * 永続化スキーマは年の検証をこのバリデータ経由で行うため（単一真実源）、細工された永続化
 * マニフェストからもこの上限に到達しうる。したがって、この上限はメモリ上だけでなく読み込み時の
 * 防御としても機能する。
 *
 * この値は、最悪ケースの正規化値の大きさ（366 × MAX_YEAR ≈ 3.66e8）が `Number.MAX_SAFE_INTEGER`（約
 * 9e15）を大きく下回るように選んだ。月や日のオフセット加算や減算に対してオーバーフローの余裕を
 * 確保しつつ、`denormalize` の年単位の走査も最大 MAX_YEAR 回に収まる。
 * 100 万年は歴史地図のプロジェクトが表現するどの時間範囲をも十分に上回るため、
 * 正当な歴上点が除外されることはない。
 */
export const MAX_YEAR = 1_000_000;

function isInteger(n: number): boolean {
  return Number.isInteger(n);
}

/**
 * `n` が永続化データとして有効な年（±{@link MAX_YEAR} 以内の整数）かどうかを返す。
 * これは永続化スキーマの `yearSchema` が、永続化されるすべての年フィールド（歴史の錨の開始・終了、
 * 属性の開始・終了、時間軸の上下限）に適用するのと同じ上限である。
 * UI の設定バリデータ（書き込み側）が読み込みスキーマ（読み込み側）と完全に同じ値を拒否できるように
 * 公開している。もし一致しないと、フォームでは受け入れられた年がスキーマでは拒否されるため、
 * 保存後の .gimoza ファイルを開き直せなくなる（教訓 6.4.15 片側 shim の防止 / round-trip 整合・書込
 * ⊆読込）。
 */
export function isPersistedYear(n: number): boolean {
  return Number.isInteger(n) && n >= -MAX_YEAR && n <= MAX_YEAR;
}

/**
 * 暦設定に対して TimePoint を検証する。年は負の値（天文学的な連続年数）を許容するが、
 * ±{@link MAX_YEAR} 以内の整数でなければならない。この上限は正規化後の日数を正確に保ち、
 * 年単位の走査回数を制限するためのものである。詳細は MAX_YEAR を参照。
 * 月は 1 以上 monthsPerYear 以下でなければならない。日は該当する年と月に対する 1 以上 daysInMonth
 * 以下でなければならず、うるう日はうるう年にのみ有効となる。
 * 粒度が year または yearMonth の場合は、存在しない要素の検査を省略する。
 */
export function validate(point: TimePoint, calendar: Calendar): TimeValidation {
  if (!isInteger(point.year)) {
    return { ok: false, error: 'year-not-integer' };
  }
  if (point.year < -MAX_YEAR || point.year > MAX_YEAR) {
    return { ok: false, error: 'year-out-of-range' };
  }

  if (point.granularity === 'year') {
    return { ok: true };
  }

  // 'yearMonth' と 'yearMonthDay' のどちらでも month が存在する。
  const { month } = point;
  if (!isInteger(month)) {
    return { ok: false, error: 'month-not-integer' };
  }
  if (month < 1 || month > monthsPerYear(calendar)) {
    return { ok: false, error: 'month-out-of-range' };
  }

  if (point.granularity === 'yearMonth') {
    return { ok: true };
  }

  const { day } = point;
  if (!isInteger(day)) {
    return { ok: false, error: 'day-not-integer' };
  }
  // month はすでに範囲検査済みのため、ここでは安全に daysInMonth を呼べる。
  const maxDay = daysInMonth(calendar, point.year, month);
  if (day < 1 || day > maxDay) {
    return { ok: false, error: 'day-out-of-range' };
  }

  return { ok: true };
}
