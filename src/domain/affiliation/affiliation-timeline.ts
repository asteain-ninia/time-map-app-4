// 所属変更の確定の前と後で、地物 1 件の「読まれる所属」が年ごとにどう移るかを
// 区間の列として組み立てる（B395。所有者の裁定 2026-12-22: 確認の文は確定前後の
// 差分から作る）。
//
// **なぜ差分だけでは足りないか。** 引き継ぎが止まる年に上位領域が再び現れる形
// （B395）では、その年からの所属は確定の前も後も同じ上位領域の下で、変わった
// 区間だけを列挙すると再び現れる年が出てこない。確定前から最上位だった地物では、
// 上位領域が居ない間の「最上位」も前後で同じで、不在そのものが消える。そこで
// ここは確定後の所属の移り変わり（年表）を区間の列で返し、前との比較は
// 「どこまで言うか」を決める材料として一緒に持たせる。文にするのは UI 層。
//
// 確定の処理は丸ごと仮実行しない。後の所属は確定と同じ引き継ぎの計画
// （`parent-carry.ts` の `planParentCarry`）から組み立てる: 確定の年から
// 引き継ぎが止まる所までは行き先、止まった先は記録どおり。親が存在するかは
// 読む側と同じ決まり（`hierarchy/existence.ts`）で数え、行き先については
// 「下位領域を得た年から存在する」分を足す（従来の `parentAbsenceWithin` と
// 同じ数え方）。自動で消える集約地物の計画まではここでは数えない。
//
// 純粋（I/O・時計・乱数なし）。

import { effectiveEnd, resolveAt } from '../anchor-series';
import {
  aggregateRecordIntervals,
  countedAsChildIntervals,
  existenceIntervals,
  type ExistenceIndex,
} from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

import { insideAny, intersectIntervals, mergeIntervals, type TimeInterval } from './series-intervals';

/** 年表の 1 区間。半開区間 [start, end) の間、値は変わらない。 */
export interface AffiliationSegment {
  readonly interval: TimeInterval;
  /** 移す地物自身がその区間に存在するか（確定の前後で同じ数え方）。 */
  readonly exists: boolean;
  /** 上位領域の下位領域として数えられる区間か（`countedAsChildIntervals`）。 */
  readonly countedAsChild: boolean;
  /** 記録が指す所属（確定の前）。最上位なら undefined。 */
  readonly recordedBeforeParentId: FeatureId | undefined;
  /** 記録が指す所属（確定の後）。上位領域が居ない年も指したままの値を保つ。 */
  readonly recordedAfterParentId: FeatureId | undefined;
  /** 読まれる所属（確定の前）。指す上位領域が居ない年は最上位（undefined）。 */
  readonly beforeParentId: FeatureId | undefined;
  /** 読まれる所属（確定の後）。指す上位領域が居ない年は最上位（undefined）。 */
  readonly afterParentId: FeatureId | undefined;
}

export interface AffiliationTimelineInput {
  readonly histories: readonly FeatureHistory[];
  /** `histories` の存在する区間の索引（画面が覚えたものを使い回す）。 */
  readonly index: ExistenceIndex;
  readonly targetId: FeatureId;
  /** 行き先の既にある上位領域。 */
  readonly destinationParentId: FeatureId;
  /** 確定の年。年表はこの年から先だけを返す。 */
  readonly at: TimePoint;
  /** 引き継ぎが止まる年（`ParentCarryPlan.stopsAt`）。止まらなければ null。 */
  readonly stopsAt: TimePoint | null;
  /**
   * 行き先が下位領域を得ている区間（各計画の `window` と `countedAsChildIntervals` が重なる区間の
   * 和）。行き先が集約地物で、下位領域がない年は存在しないものとして扱う場合、移した地物が
   * 下位領域になる年から存在し始める期間を算出するために必要。
   */
  readonly gainingDuring: readonly TimeInterval[];
}

/**
 * `at` に `targetId` を `destinationParentId` の下へ移すときの、確定の年以降の所属の年表。隣接して
 * 値が同じ区間はまとめる。存在しない年の区間も（exists: false で）返すため、呼び出し元は存在する
 * 区間だけを参照すればよい。
 */
export function affiliationTimeline(
  input: AffiliationTimelineInput,
): readonly AffiliationSegment[] {
  const { histories, index, targetId, destinationParentId, at, stopsAt, gainingDuring } = input;
  const calendar: Calendar = index.calendar;
  const entries = histories.find((h) => h.featureId === targetId)?.series.entries ?? [];
  const presence = existenceIntervals(index, targetId);
  const counted = countedAsChildIntervals(index, targetId);

  // 行き先が確定後に存在する区間: 元から存在する区間と、下位領域を得て存在し始める区間の和
  // （parentAbsenceWithin と同じ算出方法）。
  const destinationExistsAfter = mergeIntervals(
    [
      ...existenceIntervals(index, destinationParentId),
      ...intersectIntervals(aggregateRecordIntervals(index, destinationParentId), gainingDuring, calendar),
    ],
    calendar,
  );
  const existsAfter = (parentId: FeatureId): readonly TimeInterval[] =>
    parentId === destinationParentId ? destinationExistsAfter : existenceIntervals(index, parentId);

  // 区間の境目: 確定の年・止まる年・自分の記録の始まりと終わり・存在する区間の端・
  // 関係する親（行き先と、確定の年以降の記録が指す親）の存在する区間の端。
  const boundaries: TimePoint[] = [at];
  if (stopsAt !== null) boundaries.push(stopsAt);
  const addEnds = (intervals: readonly TimeInterval[]): void => {
    for (const iv of intervals) {
      boundaries.push(iv.start);
      if (iv.end !== null) boundaries.push(iv.end);
    }
  };
  addEnds(presence);
  addEnds(counted);
  addEnds(destinationExistsAfter);
  const parents = new Set<FeatureId>([destinationParentId]);
  entries.forEach((entry, i) => {
    boundaries.push(entry.start);
    const end = effectiveEnd(entries, i, calendar);
    if (end !== null) boundaries.push(end);
    const self = entry.anchor.snapshot.features.find((f) => f.id === targetId);
    if (self?.parentId !== undefined) parents.add(self.parentId);
  });
  for (const parentId of parents) addEnds(existenceIntervals(index, parentId));

  const starts = [...boundaries]
    .filter((t) => compare(t, at, calendar) >= 0)
    .sort((a, b) => compare(a, b, calendar))
    .filter((t, i, all) => i === 0 || compare(t, all[i - 1]!, calendar) !== 0);

  const segments: AffiliationSegment[] = [];
  starts.forEach((start, i) => {
    const end = starts[i + 1] ?? null;
    const resolved = resolveAt({ entries }, start, calendar);
    const recordedBefore =
      resolved.kind === 'present'
        ? resolved.entry.anchor.snapshot.features.find((f) => f.id === targetId)?.parentId
        : undefined;
    const carried = stopsAt === null || compare(start, stopsAt, calendar) < 0;
    const recordedAfter = carried ? destinationParentId : recordedBefore;
    const read = (
      recorded: FeatureId | undefined,
      exists: (id: FeatureId) => readonly TimeInterval[],
    ): FeatureId | undefined =>
      recorded !== undefined && insideAny(start, exists(recorded), calendar) ? recorded : undefined;
    const segment: AffiliationSegment = {
      interval: { start, end },
      exists: insideAny(start, presence, calendar),
      countedAsChild: insideAny(start, counted, calendar),
      recordedBeforeParentId: recordedBefore,
      recordedAfterParentId: recordedAfter,
      beforeParentId: read(recordedBefore, (id) => existenceIntervals(index, id)),
      afterParentId: read(recordedAfter, existsAfter),
    };
    const last = segments[segments.length - 1];
    if (
      last !== undefined &&
      last.interval.end !== null &&
      compare(last.interval.end, start, calendar) === 0 &&
      last.exists === segment.exists &&
      last.countedAsChild === segment.countedAsChild &&
      last.recordedBeforeParentId === segment.recordedBeforeParentId &&
      last.recordedAfterParentId === segment.recordedAfterParentId &&
      last.beforeParentId === segment.beforeParentId &&
      last.afterParentId === segment.afterParentId
    ) {
      segments[segments.length - 1] = { ...last, interval: { start: last.interval.start, end } };
    } else {
      segments.push(segment);
    }
  });
  return segments;
}

/**
 * 行き先が下位領域を得ている区間（{@link AffiliationTimelineInput.gainingDuring}）を計画の配列から
 * 算出する。`windowOf` は各地物の新しい所属が有効になる区間。
 */
export function gainingDuringOf(
  index: ExistenceIndex,
  windows: readonly { readonly targetId: FeatureId; readonly window: readonly TimeInterval[] }[],
): readonly TimeInterval[] {
  return mergeIntervals(
    windows.flatMap((w) =>
      intersectIntervals(w.window, countedAsChildIntervals(index, w.targetId), index.calendar),
    ),
    index.calendar,
  );
}
