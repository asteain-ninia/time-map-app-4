// 重なりの解決で、どの地物を残しても存在すると言える地物を見分ける。確定の前の確認で使う。

import { mergeIntervals, type TimeInterval } from '../../domain/affiliation/series-intervals';
import type { Conflict } from '../../domain/consistency/index';
import { FEATURE_KIND } from '../../domain/feature';
import { buildForest, leafDescendantIds, walkToRoot } from '../../domain/hierarchy/forest';
import type { FeatureId } from '../../domain/ids';
import { distinctAnchorTimes } from '../../domain/persistence/consistency';
import type { DomainProject } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import { compare, isWithin, normalize } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import { surelyKeepsLand } from '../consistency-resolution';
import { existingFeaturesAt } from '../live-lookup';

export interface SurvivesOverlapChoices {
  /** その年に存在すると言えるか。 */
  readonly at: (id: FeatureId, time: TimePoint) => boolean;
  /** その年の直前に存在すると言えるか。 */
  readonly until: (id: FeatureId, end: TimePoint) => boolean;
  /** `start` から `end` の直前まで、途切れずに存在すると言えるか。 */
  readonly through: (id: FeatureId, start: TimePoint, end: TimePoint) => boolean;
  /** 試しで `start` 以降ずっと存在する地物が、どの選び方でも途中で存在しなくならないと言えるか。 */
  readonly gainedTail: (id: FeatureId, start: TimePoint) => boolean;
  /** 移した地物自身かその下の末端地物に、残す側によって途中で土地を失い得るものがあるか。 */
  readonly movedLeavesMayEnd: (ids: readonly FeatureId[], start: TimePoint) => boolean;
}

/**
 * `state` は、`conflicts` を見つけた、どの地物も削る前の記録。集約地物は、下位領域が 1 つでも
 * 残ると言えれば存在する。
 */
export function survivesOverlapChoices(
  state: DomainProject,
  conflicts: readonly Conflict[],
  calendar: Calendar,
): SurvivesOverlapChoices {
  const at = (id: FeatureId, time: TimePoint): boolean => {
    const forest = buildForest(existingFeaturesAt(state, time));
    if (!forest.byId.has(id)) return false;
    const under = leafDescendantIds(forest, id);
    return (under.length === 0 ? [id] : under).some((leaf) => surelyKeepsLand(state, leaf, conflicts, time));
  };
  // 記録は、歴史の錨の始まりと終わりの年にだけ変わる。
  let changes: readonly TimePoint[] | undefined;
  const changeTimes = (): readonly TimePoint[] => changes ??= distinctAnchorTimes(state.histories, calendar);
  const changesBefore = (end: TimePoint): readonly TimePoint[] =>
    changeTimes().filter((time) => compare(time, end, calendar) < 0);
  let overlapChanges: readonly TimePoint[] | undefined;
  const timesWithOverlap = (): readonly TimePoint[] => {
    if (overlapChanges !== undefined) return overlapChanges;
    // ずっと存在することは、すでに試しの記録で分かっている。重なりの無い年は調べ直さない。
    // 1 年だけの検出は、解決と同じくその年から先も重なりが続くとみなす。
    const windows = conflicts.flatMap(({ time }): TimeInterval[] =>
      time.kind === 'point' ? [{ start: time.at, end: null }] :
        time.spans.map(({ from, until }) => ({ start: from, end: until })));
    const spans = mergeIntervals(windows, calendar);
    const times = changeTimes();
    let i = 0;
    // 区間をつないでも、その途中で別の重なりが加わる時点は落とさない。
    const candidates = windows.map(({ start }) => start);
    for (const span of spans) {
      // 重なりの最中に形・所属・存在が変わり得る時点だけを調べる。
      while (i < times.length && compare(times[i]!, span.start, calendar) <= 0) i += 1;
      while (i < times.length && (span.end === null || compare(times[i]!, span.end, calendar) < 0)) {
        candidates.push(times[i]!);
        i += 1;
      }
    }
    return overlapChanges = [...new Map(candidates.map(time => [normalize(time, calendar), time])).values()]
      .sort((a, b) => compare(a, b, calendar));
  };
  const movedLeavesMayEnd = (ids: readonly FeatureId[], start: TimePoint): boolean => {
    const targets = new Set(ids);
    if (targets.size === 0 || conflicts.length === 0) return false;
    for (const time of [start, ...timesWithOverlap().filter(t => compare(t, start, calendar) > 0)]) {
      // 重なっている面だけを調べる。移さない外の面が削られることだけでは、この知らせを出さない。
      const candidates = new Set<FeatureId>();
      for (const conflict of conflicts) {
        const active = conflict.time.kind === 'point'
          ? compare(conflict.time.at, time, calendar) <= 0
          : conflict.time.spans.some(span => isWithin(time, span.from, span.until, calendar));
        if (active) {
          candidates.add(conflict.a.featureId);
          candidates.add(conflict.b.featureId);
        }
      }
      if (candidates.size === 0) continue;
      const forest = buildForest(existingFeaturesAt(state, time));
      for (const id of candidates) {
        if (forest.byId.get(id)?.kind !== FEATURE_KIND.Leaf) continue;
        const ancestry = walkToRoot(forest, id);
        const moved = targets.has(id) || (!ancestry.cyclic && ancestry.chain.some(ancestor => targets.has(ancestor)));
        if (moved && !surelyKeepsLand(state, id, conflicts, time)) return true;
      }
    }
    return false;
  };
  return {
    at,
    movedLeavesMayEnd,
    until: (id, end) => {
      const last = changesBefore(end).at(-1);
      return last !== undefined && at(id, last);
    },
    through: (id, start, end) =>
      at(id, start) && changesBefore(end).every((time) => compare(time, start, calendar) <= 0 || at(id, time)),
    gainedTail: (id, start) =>
      at(id, start) && timesWithOverlap().every((time) => compare(time, start, calendar) <= 0 || at(id, time)),
  };
}
