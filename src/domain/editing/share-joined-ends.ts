import { AffiliationDirectDomainError } from '../affiliation/direct-domain-refusal';
import { effectiveEnd } from '../anchor-series';
import { FEATURE_KIND, featureDisplayName, isDirectDomainLeaf, referencedVertexIds } from '../feature';
import type { FeatureId } from '../ids';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { effectiveStateAt } from '../promotion/materialize-over-time';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import type { Vertex } from '../vertex';
import { endsOf, vertexCoordKey } from '../vertex-weld';
import { withHistories } from './anchor-write';
import { applyVertexRemapToHistories, applyWeldSnap } from './vertex-remap-snap';

/** 直轄領のこの輪が続く間に、ほかの面が同じ位置で端を参照する最初の年。 */
function firstSharedYear(
  root: DomainProject,
  directId: FeatureId,
  vertex: Vertex,
  start: TimePoint,
  end: TimePoint | null,
  calendar: Calendar,
): TimePoint | undefined {
  let first: TimePoint | undefined;
  for (const { featureId, series } of root.histories) {
    if (featureId === directId) continue;
    for (const [i, entry] of series.entries.entries()) {
      if (end && compare(entry.start, end, calendar) >= 0) break;
      const { features, vertices } = entry.anchor.snapshot;
      const body = vertices.byId.get(vertex.id);
      if (!body || vertexCoordKey(body.coordinate) !== vertexCoordKey(vertex.coordinate)) continue;
      const until = effectiveEnd(series.entries, i, calendar);
      if (until && compare(until, start, calendar) <= 0) continue;
      if (!features.some((f) => f.kind === FEATURE_KIND.Leaf && referencedVertexIds(f).includes(vertex.id))) continue;
      if (compare(entry.start, start, calendar) <= 0) return start;
      if (!first || compare(entry.start, first, calendar) < 0) first = entry.start;
      break;
    }
  }
  return first;
}

/** `end` かそれより新しい年に、中身の変わった歴史の錨があれば、その最初の年。 */
function changedFrom(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  end: TimePoint,
  calendar: Calendar,
): TimePoint | undefined {
  const old = new Map(before.map((h) => [h.featureId, new Set(h.series.entries.map(({ anchor }) => anchor.snapshot))]));
  return after
    .flatMap(({ featureId, series }) => series.entries.filter(({ start, anchor }) =>
      compare(start, end, calendar) >= 0 && !old.get(featureId)?.has(anchor.snapshot)))
    .map(({ start }) => start).sort((a, b) => compare(a, b, calendar))[0];
}

/**
 * 普通の輪の両端が直轄領で 1 つになったら、片端だけを共有する隣の番号を残す。
 * 両端とも共有しているときは、残った頂点へ隣も付け替える。
 */
export function shareJoinedEnds(
  before: DomainProject,
  after: DomainProject,
  parents: ReadonlySet<FeatureId>,
  at: TimePoint,
  calendar: Calendar,
  operation?: string,
): DomainProject {
  let result = after;
  for (const { featureId, series } of after.histories) {
    for (const [i, { start, anchor }] of series.entries.entries()) {
      const dd = anchor.snapshot.features.find((f) => f.id === featureId);
      if (dd?.kind !== FEATURE_KIND.Leaf || !isDirectDomainLeaf(dd) || !dd.parentId || !parents.has(dd.parentId) ||
          !dd.shape.rings.some((r) => r.circlingSide !== undefined) || compare(start, at, calendar) < 0) continue;
      const { features, store } = effectiveStateAt(before, start, calendar);
      const parent = features.find((f) => f.id === dd.parentId);
      const source = parent?.kind === FEATURE_KIND.Leaf ? parent : features.find((f) => f.id === dd.id);
      if (!parent || source?.kind !== FEATURE_KIND.Leaf) continue;
      const ends = endsOf(source.shape, store.byId);
      if (!ends.size) continue;
      const remaining = new Set(referencedVertexIds(dd));
      const end = effectiveEnd(series.entries, i, calendar);
      const sharedFrom = (vertex: Vertex) => firstSharedYear(result, dd.id, vertex, start, end, calendar);
      for (const [lost, ring] of ends) {
        if (remaining.has(lost)) continue;
        const vertex = store.byId.get(lost)!;
        const key = vertexCoordKey(vertex.coordinate);
        const kept = [...ring.byPoint.get(key)!.values()].find((v) => remaining.has(v.id));
        if (!kept) continue;
        const year = sharedFrom(vertex);
        if (!year) continue;
        if (!sharedFrom(kept)) {
          // 直轄領のこの錨だけを直す。隣の出現より古い年にも同じ端を使う。
          result = withHistories(result, applyVertexRemapToHistories(
            result.histories, new Map([[kept.id, lost]]), [vertex], start, calendar, 'vertexRepointed', (f) => f.id === dd.id,
          ));
          continue;
        }
        const shared = result.histories;
        result = applyWeldSnap(before, result, { dragged: lost, target: kept.id }, year, calendar);
        // 同じ輪に両端があるなど、隣を付け替えられない場合は、共有を外したまま確定しない。
        // 両端が別々の頂点に戻る年からの記録まで付け替わる場合も、隣の土地が変わるので確定しない。
        const failedAt = sharedFrom(vertex) ?? (end && changedFrom(shared, result.histories, end, calendar));
        if (failedAt) {
          throw new AffiliationDirectDomainError(parent.id, featureDisplayName(parent), failedAt, 'build', undefined, operation, compare(failedAt, at, calendar) === 0);
        }
      }
    }
  }
  return result;
}
