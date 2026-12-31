// 重なりの解決で削った面が使わなくなった頂点を、直轄領からも落とす。
//
// 直轄領は、重なりの解決より前に、削られる前の面の形で削ってある。その後で面が削られると、
// 面が使わなくなった角が、残した面の辺の途中に、直轄領だけの頂点として残る。残した面の角を
// 動かすと、直轄領の辺だけがその頂点で折れたままになり、重なりか隙間ができる。
//
// 落とすのは、次の両方を満たす頂点だけ。
//
// 1. その年に、削る前は削った面が使っていて、削った後は使わない。上位領域の元の輪から受け継いだ、
//    一直線上の頂点を落とさないため。
// 2. 残した面の、その年の辺の途中に乗る。
//
// 直轄領の歴史の錨のうち、頂点が一直線に乗り、効く年の間に直轄領のほかの誰も使わないものから
// 落とす。歴史の錨は分けない。落とせない歴史の錨が残した面の辺と年が重なるなら、どの歴史の錨からも
// 落とさず、残した面にも同じ頂点を入れる。
//
// その年に存在しない直轄領からは落とさない。同じ歴史の錨が新しい年まで続くと、編集していない年の
// 形が変わる。そういう記録は、頂点を使い続ける側に数える。
//
// 削った後の面で直轄領を削り直す案は採らない。削った後の面はもう直轄領と重ならないので、
// 何も起きない。追加の前の状態から削り直すには、重なりを探す前に直轄領を整える、
// 今の順番を変えることになる。

import { effectiveEnd } from '../anchor-series';
import { findHistoryIn, recordInSeriesAt } from '../editing/containing-history';
import { wayOfShortRingEdge } from '../editing/edge-way';
import { shareSplitVertices, shortRingFinish } from '../editing/shared-edge-insert';
import { breaksCollinearRewrite, dropCollinearVertex, insertCollinearVertex, type CollinearEdge } from '../editing/shape-neutral-vertex';
import { FEATURE_KIND, isDirectDomainLeaf, referencedVertexIds, type Feature } from '../feature';
import { existingSliceAt } from '../hierarchy/existence';
import { asVertexId, type FeatureId, type VertexId } from '../ids';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { intervalsOverlap } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { getVertex, type VertexStore } from '../vertex';

import { lazyMint } from './materialize-over-time';
import { midEdgeIndexOnRing } from './mid-edge-contact';

/**
 * 削った面が `time` で使わなくなり、残した面の辺の途中に乗る直轄領の頂点を削除する。削除し切れない
 * 年があれば、残した面に同じ頂点を追加する。歴史の錨は分けない。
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
  for (const { featureId, series } of after.histories) {
    const f = recordInSeriesAt(series, featureId, time, calendar)?.feature;
    if (f === undefined || !isDirectDomainLeaf(f)) continue;
    for (const id of referencedVertexIds(f)) {
      if (!released.has(id)) continue;
      const owners = targets.get(id) ?? new Set<FeatureId>();
      owners.add(featureId);
      targets.set(id, owners);
    }
  }

  if (targets.size === 0) return after;

  const existing = new Set(
    [before, after].flatMap((project) => existingSliceAt(project.histories, time, calendar).features.map((f) => f.id)),
  );
  let histories = after.histories;
  const mint = lazyMint(after);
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
      return i < 0 ? [] : [{ a: ring.vertexIds[i]!, b: ring.vertexIds[(i + 1) % ring.vertexIds.length]!, way: wayOfShortRingEdge(ring, i, priority.store) }];
    })[0];
    if (edge === undefined) continue;

    const ofOwners = (f: Feature): boolean => owners.has(f.id) && isDirectDomainLeaf(f);
    const dropped = dropCollinearVertex(histories, id, time, calendar, (f) => ofOwners(f) && existing.has(f.id));
    // 残ったかは、`time` だけでなく、残した面がその辺を持つすべての年で見る。直轄領の歴史の錨が
    // 分かれていて、新しい方にだけ残ることがある。
    if (!hangsOnPriority(dropped, id, ofOwners, priorityId, calendar)) {
      histories = dropped;
      continue;
    }

    // 直轄領の一部の歴史の錨からだけ削除すると、残した面に追加した頂点が、削除した年の直轄領の辺の
    // 途中に乗る。そのため、どの歴史の錨からも削除せずに追加する。
    const held: CollinearEdge = { a: new Set([edge.a]), b: new Set([edge.b]), way: edge.way };
    const mintVertex = (): VertexId => asVertexId(mint('v'));
    const inserted = insertCollinearVertex(
      histories,
      held,
      [vertex],
      time,
      calendar,
      (f) => f.kind === FEATURE_KIND.Leaf,
      'all',
      edge.way === undefined ? undefined : shortRingFinish(histories, () => held, id, time, calendar, mintVertex),
    ).histories;
    const shared = edge.way === undefined
      ? inserted
      : shareSplitVertices(histories, inserted, new Set([id]), time, calendar, after.snapMarks, mintVertex);
    // 追加しても優先した面の辺の途中に残る年があるなら、削除できた歴史の錨だけでも削除するほうを
    // 採る。
    const joined =
      (dropped === histories || !hangsOnPriority(shared, id, ofOwners, priorityId, calendar)) &&
      !breaksCollinearRewrite(histories, shared, calendar);
    histories = joined ? shared : dropped;
  }
  return histories === after.histories ? after : { ...after, histories };
}

/**
 * どこかの年に、`holds` の直轄領が使う頂点 `id` が、残した面 `priorityId` の、その頂点を使わない
 * 辺の途中に乗るか。年は、両方の歴史の錨の効く区間が重なるかで見る。
 */
function hangsOnPriority(
  histories: readonly FeatureHistory[],
  id: VertexId,
  holds: (f: Feature) => boolean,
  priorityId: FeatureId,
  calendar: Calendar,
): boolean {
  interface Span {
    readonly start: TimePoint;
    readonly end: TimePoint | null;
    readonly store: VertexStore;
    readonly feature: Feature;
  }
  const holders: Span[] = [];
  const priorities: Span[] = [];
  for (const { featureId, series: { entries } } of histories) {
    const isPriority = featureId === priorityId;
    entries.forEach((entry, i) => {
      const { features, vertices: store } = entry.anchor.snapshot;
      const feature = features.find((f) => f.id === featureId);
      if (feature === undefined) return;
      if (!isPriority && !(store.byId.has(id) && holds(feature) && referencedVertexIds(feature).includes(id))) return;
      (isPriority ? priorities : holders).push({
        start: entry.start,
        end: effectiveEnd(entries, i, calendar),
        store,
        feature,
      });
    });
  }
  return holders.some((held) => {
    const body = getVertex(held.store, id);
    return (
      body !== undefined &&
      priorities.some(
        (p) =>
          p.feature.kind === FEATURE_KIND.Leaf &&
          intervalsOverlap(held.start, held.end, p.start, p.end, calendar) &&
          !referencedVertexIds(p.feature).includes(id) &&
          p.feature.shape.rings.some((ring) => midEdgeIndexOnRing(body.coordinate, ring, p.store) >= 0),
      )
    );
  });
}

/** その年に効いている歴史の錨から、地物と頂点表を引く。 */
function locate(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  time: TimePoint,
  calendar: Calendar,
): { readonly feature: Feature; readonly store: VertexStore } | undefined {
  const own = findHistoryIn(histories, featureId);
  const record = own === undefined ? undefined : recordInSeriesAt(own.history.series, featureId, time, calendar);
  return record === undefined ? undefined : { feature: record.feature, store: record.entry.anchor.snapshot.vertices };
}
