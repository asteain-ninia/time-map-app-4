// B324 の C-2 — 重なりの競合解決の削りで、削る面が引かなくなった頂点を、直轄領からも落とす（B368 の段 S4）。
//
// 面の中に 2 人目を描くと、追加の後始末（`editing/settle-after-add.ts` の `carveDirectDomains`）は、競合解決より先に、
// 削られる前の 2 人目で直轄領を削る。2 人目の角が 1 人目の辺の上に乗っていると、その角は直轄領の切り欠きの辺に入る
// （削りの戻す点。直轄領は下位領域の境の頂点を id で引く。B192）。そのあと競合解決が 2 人目を削ると、2 人目はその角を
// 引かなくなるが、直轄領は削り直さないので、角は直轄領だけが引く一直線上の頂点として 1 人目の辺の途中に残る（T 字）。
// 1 人目の角を後の年に動かすと、1 人目の辺はまっすぐ動き、直轄領の辺はその頂点で折れたまま残るので、上位領域の中に
// 重なりか隙間ができた。逆の向き（2 人目を残して 1 人目を削る）でも、1 人目の元の角が同じく残る。
//
// 見るのは、次の両方を満たす頂点だけ。
//   1. その年の削りの前は削る面が引いていて、削った後は引かない。上位領域の元の輪から受け継いだ一直線上の頂点
//      （上位領域が集約地物になった後は直轄領だけが引く）を落とさないための条件。
//   2. 優先した面の、その年の輪の辺の途中に乗る（T 字になっている）。
// 落とすのは、直轄領の既にある歴史の錨のうち、頂点が一直線に乗り、効く年の間に直轄領のほかの誰も引かないものから
// （`dropCollinearVertex`）。歴史の錨は割らない。削りが途中の年で止まり、その後の年に削る面が元の形でまた引く形では、
// その年まで効く錨には残る。残る錨が優先した面の辺と年が重なるなら、どの錨からも落とさず、優先した面にも同じ頂点を入れる。
//
// その年に存在しない直轄領（上位領域がまだ始まっていない年の記録など）からは落とさない（B1040）。同じ歴史の錨が後の年まで
// 続くと、編集していない年の形から頂点が消えるため。そういう直轄領の記録は、普通の面の記録と同じく、頂点を残す側に数える。
// 存在する直轄領だけから落とすと、2 つの直轄領がどちらも存在する年に、共有頂点が片側だけに残る。優先した面の辺と記録の年が
// 重なれば、上と同じく優先した面に頂点を入れる（境の共有の検査 `detectUnsharedSeamInconsistencies` も記録の年で見る）。
//
// 削り直す案（削った後の面で直轄領の削りをやり直す）は採らない。削った後の面は、もう直轄領と重ならないので削りが
// 何もしない。追加の前の状態から削り直すには、後始末を競合解決の後へ回す必要があり、重なりの検出が整えた後の状態を
// 見る作り（B39）とぶつかる。逆の向きの 1 人目の元の角は、2 人目を足す前から直轄領が引いているので、削り直しでも残る。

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
 * 削った面が `time` に使わなくなり、優先した面の辺の途中に乗る直轄領の頂点を落とす。落とし切れず、
 * 優先した面の辺の途中に残る年があるなら、優先した面にも同じ頂点を入れて T 字を防ぐ。いずれも
 * 歴史の錨を分割しない。純粋。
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
    // 残ったかは、押した年だけでなく、優先した面がその辺を持つ全部の年で見る（上位領域が途中の年に歴史の錨を持つと、
    // 直轄領の錨が分かれていて、後ろの錨にだけ残ることがある。S4 の審査の §1.1）。
    if (!hangsOnPriority(dropped, id, ofOwners, priorityId, calendar)) {
      histories = dropped;
      continue;
    }

    // 頂点を使い続ける年と同じ錨なら、直轄領から落とせない。優先した面にも入れないと、その年の境が共有頂点で
    // つながらない（進め役の判断 2026-12-13）。直轄領の一部の錨からだけ落とすと、優先した面に入れた頂点が、落とした
    // 年の直轄領の辺の途中に乗る逆向きの T 字になるので、どの錨からも落とさずに入れる。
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
    // 入れても優先した面の辺の途中に残る年があるなら、落とせた錨だけでも落とすほうを採る。
    const joined =
      (dropped === histories || !hangsOnPriority(shared, id, ofOwners, priorityId, calendar)) &&
      !breaksCollinearRewrite(histories, shared, calendar);
    histories = joined ? shared : dropped;
  }
  return histories === after.histories ? after : { ...after, histories };
}

/**
 * どこかの年に、`holds` の地物（直轄領）が使う頂点 `id` が、優先した面 `priorityId` の使っていない辺の途中に乗るか。
 * 年は、両方の歴史の錨の有効な区間が重なるかで見る。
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
