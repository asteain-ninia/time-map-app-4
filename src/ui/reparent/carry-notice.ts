// UI layer (reparent): **所属変更の板が出す、後の記録への引き継ぎの予告**（B160）。
//
// 年の計算は確定と同じ（`domain/affiliation/parent-carry.ts` の `planParentCarry` を、確定と同じく
// 確定の前の記録に当てる。教訓 5.26 / 5.29）。ここは文にするだけ。純粋。

import {
  createdAggregateEndsAt,
  planParentCarry,
  CARRY_DESTINATION,
  type CarryDestination,
} from '../../domain/affiliation/parent-carry';
import type { FeatureId } from '../../domain/ids';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import { formatTimePoint } from '../timeline/time-display';

import { REPARENT_STRINGS } from './strings';

/** 年の並びを古い順・重なりなしにして文字にする。 */
function yearLabels(times: readonly TimePoint[], calendar: Calendar): string[] {
  const sorted = [...times].sort((a, b) => compare(a, b, calendar));
  const out: TimePoint[] = [];
  for (const t of sorted) {
    const last = out[out.length - 1];
    if (last !== undefined && compare(last, t, calendar) === 0) continue;
    out.push(t);
  }
  return out.map(formatTimePoint);
}

/**
 * `at` に `targetIds` を `destination` へ移すときの予告の文（無ければ空）。
 * 1. 後の記録にも新しい所属を入れる年、2. 所属が別に決まっているので止まる年、
 * 3. 新しく作る上位領域が下位領域を全部失って終わる年。
 */
export function reparentCarryNotice(
  histories: readonly FeatureHistory[],
  targetIds: readonly FeatureId[],
  destination: CarryDestination,
  at: TimePoint,
  calendar: Calendar,
): readonly string[] {
  if (targetIds.length === 0) return [];
  const plans = planParentCarry(histories, targetIds, destination, at, calendar);
  const lines: string[] = [];
  const carried = yearLabels(
    plans.flatMap((p) => p.carried),
    calendar,
  );
  if (carried.length > 0) lines.push(REPARENT_STRINGS.previewCarryLater(carried));
  const stops = yearLabels(
    plans.flatMap((p) => (p.stopsAt === null ? [] : [p.stopsAt])),
    calendar,
  );
  // 素性の欄の「この姿は○年まで続きます」と同じく、効く範囲の終わりは引き継ぎが無くても言う。
  if (stops.length > 0) lines.push(REPARENT_STRINGS.previewCarryStops(stops));
  if (destination.kind === CARRY_DESTINATION.Created) {
    const end = createdAggregateEndsAt(plans, calendar);
    if (end !== null) lines.push(REPARENT_STRINGS.previewCreatedEnds(formatTimePoint(end)));
  }
  return lines;
}
