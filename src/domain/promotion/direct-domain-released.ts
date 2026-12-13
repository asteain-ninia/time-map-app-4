// B324 の C-2: 競合解決で削った面が引かなくなった頂点が、直轄領の境の途中に残ることがある。
// 形を作らない頂点は、既にある歴史の錨から落とす。別の地物が使う年まで続く錨は、頂点を残して境を揃える。

import { resolveAt } from '../anchor-series';
import { breaksCollinearRewrite, dropCollinearVertex, insertCollinearVertex } from '../editing/shape-neutral-vertex';
import { FEATURE_KIND, isDirectDomainLeaf, referencedVertexIds, type Feature } from '../feature';
import type { FeatureId, VertexId } from '../ids';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';
import { getVertex, type VertexStore } from '../vertex';

import { midEdgeIndexOnRing } from './mid-edge-contact';

/**
 * 削った面が `time` に引かなくなり、優先した面の辺の途中に乗る直轄領の頂点を落とす。
 * ほかの地物が引く年が重なる場合は、優先した面にも同じ頂点を入れて T 字を防ぐ。
 * いずれも歴史の錨を割らない。純粋。
 */
export function dropReleasedDirectDomainVertices(
  before: DomainProject,
  after: DomainProject,
  adjustId: FeatureId,
  priorityId: FeatureId,
  time: TimePoint,
  calendar: Calendar,
): DomainProject {
  const adjustBefore = locate(before.histories, adjustId, time, calendar);
  if (adjustBefore === undefined) return after;
  const adjustAfter = locate(after.histories, adjustId, time, calendar);
  const still = new Set(adjustAfter === undefined ? [] : referencedVertexIds(adjustAfter.feature));
  const released = new Set(referencedVertexIds(adjustBefore.feature).filter((id) => !still.has(id)));
  if (released.size === 0) return after;

  const targets = new Map<VertexId, Set<FeatureId>>();
  for (const { series } of after.histories) {
    const r = resolveAt(series, time, calendar);
    if (r.kind !== 'present') continue;
    for (const f of r.entry.anchor.snapshot.features) {
      if (!isDirectDomainLeaf(f)) continue;
      for (const id of referencedVertexIds(f)) {
        if (!released.has(id)) continue;
        const owners = targets.get(id) ?? new Set<FeatureId>();
        owners.add(f.id);
        targets.set(id, owners);
      }
    }
  }

  let histories = after.histories;
  for (const id of [...targets.keys()].sort()) {
    const owners = targets.get(id)!;
    const priority = locate(histories, priorityId, time, calendar);
    if (priority === undefined || priority.feature.kind !== FEATURE_KIND.Leaf) break;
    const vertex = [...owners].map((owner) => locate(histories, owner, time, calendar))
      .map((dd) => dd === undefined ? undefined : getVertex(dd.store, id))
      .find((body) => body !== undefined);
    if (vertex === undefined) continue;
    const edge = priority.feature.shape.rings.flatMap((ring) => {
      const i = midEdgeIndexOnRing(vertex.coordinate, ring, priority.store);
      return i < 0 ? [] : [{ a: ring.vertexIds[i]!, b: ring.vertexIds[(i + 1) % ring.vertexIds.length]! }];
    })[0];
    if (edge === undefined) continue;

    histories = dropCollinearVertex(histories, id, time, calendar, (f) => owners.has(f.id) && isDirectDomainLeaf(f));
    const retained = [...owners].some((owner) => {
      const dd = locate(histories, owner, time, calendar);
      return dd !== undefined && referencedVertexIds(dd.feature).includes(id);
    });
    if (!retained) continue;

    // 頂点を使い続ける年と同じ錨なら、直轄領から落とせない。優先した面でも引いて境をつなぐ。
    const shared = insertCollinearVertex(
      histories,
      { a: new Set([edge.a]), b: new Set([edge.b]) },
      [vertex],
      time,
      calendar,
      (f) => f.kind === FEATURE_KIND.Leaf,
    ).histories;
    if (!breaksCollinearRewrite(histories, shared, calendar)) histories = shared;
  }
  return histories === after.histories ? after : { ...after, histories };
}

/** その年に地物が載る歴史の錨から、地物と頂点表を引く。 */
function locate(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  time: TimePoint,
  calendar: Calendar,
): { readonly feature: Feature; readonly store: VertexStore } | undefined {
  for (const { series } of histories) {
    const r = resolveAt(series, time, calendar);
    if (r.kind !== 'present') continue;
    const snap = r.entry.anchor.snapshot;
    const feature = snap.features.find((f) => f.id === featureId);
    if (feature !== undefined) return { feature, store: snap.vertices };
  }
  return undefined;
}
