import { AffiliationDirectDomainError } from '../affiliation/direct-domain-refusal';
import { effectiveEnd } from '../anchor-series';
import { FEATURE_KIND, featureDisplayName, isDirectDomainLeaf, referencedVertexIds } from '../feature';
import type { FeatureId } from '../ids';
import type { DomainProject } from '../persistence/serialize';
import { effectiveStateAt } from '../promotion/materialize-over-time';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import type { Vertex } from '../vertex';
import { endsOf, vertexCoordKey } from '../vertex-weld';
import { withHistories } from './anchor-write';
import { applyVertexRemapToHistories, applyWeldSnap } from './vertex-remap-snap';

/** 直轄領のこの輪が続く間に、ほかの面が同じ位置で端を引く最初の年。 */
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

/** 普通の輪の両端が直轄領で一つになったら、片端だけを共有する隣の番号を残す。
 * 両端とも共有しているときは、重なりの解決と同じく、残った頂点へ隣も付け替える。 */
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
            result.histories, new Map([[kept.id, lost]]), [vertex], start, calendar, (f) => f.id === dd.id,
          ));
          continue;
        }
        result = applyWeldSnap(before, result, { dragged: lost, target: kept.id }, year, calendar);
        // 同じ輪に両端があるなど、隣を付け替えられない場合は共有を外したまま確定しない。
        const failedAt = sharedFrom(vertex);
        if (failedAt) {
          throw new AffiliationDirectDomainError(parent.id, featureDisplayName(parent), failedAt, 'build', undefined, operation, compare(failedAt, at, calendar) === 0);
        }
      }
    }
  }
  return result;
}
