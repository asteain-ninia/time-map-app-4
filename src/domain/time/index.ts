// ドメイン層（time）: 時刻モデルの公開インターフェース。
//
// フレームワークに依存しない純粋な時刻正規化と暦の計算ロジックを提供する。
// このモジュール内では Electron、React、Canvas、Zustand、I/O、システムクロックを一切参照しない
// （FR-72 / NFR 5.8）。すべての計算は引数として Calendar を受け取る。
// 基本単位（正規化値 1 単位 = 1 日）と 0 年を基準とする天文学的な規約は、それぞれ 1 か所だけで
// 定義する。

export {
  type CalendarId,
  type Calendar,
  getCalendar,
  monthsPerYear,
  daysInMonth,
  daysInYear,
} from './calendar';

export {
  type TimeGranularity,
  type TimePoint,
  type CompleteTimePoint,
  DEFAULT_MONTH,
  DEFAULT_DAY,
  timePointYear,
  timePointYearMonth,
  timePointYearMonthDay,
  complete,
  completeEquals,
  toYearPoint,
} from './time-point';

export {
  type Normalized,
  type Ordering,
  normalize,
  denormalize,
  compare,
  compareNormalized,
  duration,
  durationNormalized,
  isWithin,
  isWithinNormalized,
} from './normalized';

export {
  type TimeValidationError,
  type TimeValidation,
  MAX_YEAR,
  validate,
} from './validate';
