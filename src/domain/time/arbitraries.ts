// ドメイン層（time）で共有する fast-check ジェネレーター（技術方針 R7）。
//
// ここで 1 度だけ定義し、すべてのプロパティテストで再利用する。
// これにより、負の年（紀元前）、うるう年、歴史の錨の境界、未指定の粒度といった境界ケースを一貫して
// 生成する。ジェネレーターは実際の生成ヘルパーを通して TimePoint を組み立て（教訓 5.39: テスト
// データはリテラルではなくファクトリー関数で作る）、暦上有効な歴上点だけを返す。
//
// このファイルは devDependency の fast-check をインポートする。
// 検証対象のモデルの隣に置く目的でのみ `src/domain` 配下に置いているが、`*.test.ts`
// ファイルからだけ利用し、本番コードからは参照しない。

import fc from 'fast-check';

import { daysInMonth, monthsPerYear, type Calendar, getCalendar } from './calendar';
import {
  timePointYear,
  timePointYearMonth,
  timePointYearMonthDay,
  type TimePoint,
} from './time-point';

/** テスト対象の暦の集合。現在はグレゴリオ暦のみ。 */
export function calendarArb(): fc.Arbitrary<Calendar> {
  return fc.constantFrom(getCalendar('gregorian'));
}

/**
 * 紀元前（負の値）、0 年の境界、西暦にまたがる年。`normalize` / `denormalize` の線形走査が
 * 重くなりすぎないように範囲を抑えつつ、うるう年の境界と 0 年のまたぎを検証できる幅にしている。
 */
export function yearArb(): fc.Arbitrary<number> {
  return fc.integer({ min: -800, max: 2400 });
}

/**
 * 任意の粒度（year / yearMonth / yearMonthDay）を持つ、暦上有効な TimePoint。
 * 月と日は対象の年に収まる範囲から選ぶため、うるう日はうるう年にだけ生成される。
 * 生成ヘルパーを通して作成する。
 */
export function timePointArb(calendar: Calendar): fc.Arbitrary<TimePoint> {
  const months = monthsPerYear(calendar);
  return yearArb().chain((year) =>
    fc.oneof(
      fc.constant(timePointYear(year)),
      fc
        .integer({ min: 1, max: months })
        .map((month) => timePointYearMonth(year, month)),
      fc.integer({ min: 1, max: months }).chain((month) =>
        fc
          .integer({ min: 1, max: daysInMonth(calendar, year, month) })
          .map((day) => timePointYearMonthDay(year, month, day)),
      ),
    ),
  );
}

/** 同じ暦を共有する、暦上有効な TimePoint の組。 */
export function timePointPairArb(
  calendar: Calendar,
): fc.Arbitrary<readonly [TimePoint, TimePoint]> {
  return fc.tuple(timePointArb(calendar), timePointArb(calendar));
}

/** 推移律などの性質を検証するための、暦上有効な TimePoint の 3 つ組。 */
export function timePointTripleArb(
  calendar: Calendar,
): fc.Arbitrary<readonly [TimePoint, TimePoint, TimePoint]> {
  return fc.tuple(
    timePointArb(calendar),
    timePointArb(calendar),
    timePointArb(calendar),
  );
}
