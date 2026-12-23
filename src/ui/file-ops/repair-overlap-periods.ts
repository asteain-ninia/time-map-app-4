// 読み込みの断面検査が同じ組に返す2種類の重なりを、連続する期間ごとにまとめる。
import { INCONSISTENCY, type Inconsistency } from '../../domain/persistence/index';
import { distinctAnchorTimes } from '../../domain/persistence/consistency';
import type { DomainProject } from '../../domain/persistence/index';
import type { Calendar } from '../../domain/time/calendar';
import { compare, normalize } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';

export function isSpatialOverlap(inc: Inconsistency): boolean {
  return inc.kind === INCONSISTENCY.TerminalExclusion || inc.kind === INCONSISTENCY.AnchorSpatialOverlap;
}

function pairKey(inc: Inconsistency): string {
  return JSON.stringify([...inc.featureIds].map(String).sort());
}

export function sameOverlapPair(a: Inconsistency, b: Inconsistency): boolean {
  return isSpatialOverlap(a) && isSpatialOverlap(b) && a.featureIds.length === 2 && b.featureIds.length === 2 && pairKey(a) === pairKey(b);
}

export interface PeriodIssue {
  readonly inconsistency: Inconsistency;
  readonly slices?: readonly TimePoint[];
}

/** 境目の一つでも重なりが無ければ別の期間。無関係の地物の錨があっても連続性を保つ。 */
export function groupOverlapPeriods(issues: readonly Inconsistency[], project: DomainProject, calendar: Calendar): PeriodIssue[] {
  const times = distinctAnchorTimes(project.histories, calendar);
  const index = new Map(times.map((t, i) => [normalize(t, calendar), i]));
  const pairs = new Map<string, Map<number, Inconsistency>>();
  const result: PeriodIssue[] = [];
  for (const inc of issues) {
    const i = inc.atTime === undefined ? undefined : index.get(normalize(inc.atTime, calendar));
    if (!isSpatialOverlap(inc) || inc.featureIds.length !== 2 || i === undefined) {
      result.push({ inconsistency: inc });
      continue;
    }
    const key = pairKey(inc);
    const days = pairs.get(key) ?? new Map<number, Inconsistency>();
    // 従来の除外対象（先に出た地物）・表示順を保つ。
    if (!days.has(i)) days.set(i, inc);
    pairs.set(key, days);
  }
  for (const days of pairs.values()) {
    const sorted = [...days.keys()].sort((a, b) => a - b);
    for (let i = 0; i < sorted.length;) {
      const first = sorted[i]!;
      let last = first;
      while (++i < sorted.length && sorted[i] === last + 1) last = sorted[i]!;
      const old = days.get(first)!;
      const inc = { kind: old.kind, featureIds: old.featureIds, featureNames: old.featureNames, ...(old.detail === undefined ? {} : { detail: old.detail }) };
      result.push({ inconsistency: { ...inc, timeRange: { start: times[first]!, end: times[last + 1] ?? null } }, slices: times.slice(first, last + 1) });
    }
  }
  return result;
}

/** 照合は選んだ半開区間だけ。後の再発は別の選択。 */
export function overlapAtWithin(kept: Inconsistency, issue: Inconsistency, calendar: Calendar): boolean {
  if (!sameOverlapPair(kept, issue)) return false;
  const range = kept.timeRange;
  const time = issue.atTime ?? issue.timeRange?.start;
  if (time === undefined) return false;
  if (range === undefined) return kept.atTime !== undefined && compare(kept.atTime, time, calendar) === 0;
  return compare(range.start, time, calendar) <= 0 && (range.end === null || compare(time, range.end, calendar) < 0);
}
