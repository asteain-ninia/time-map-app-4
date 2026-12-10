// B324 の C-1 — 直轄領を組み立てたときに新しく採番した頂点を、その頂点が辺の途中に乗る下位領域の輪にも入れて、
// 共有頂点にする。
//
// 下位領域が上位領域からはみ出していると、直轄領（元の形 − 下位領域の和）は、上位領域の辺と下位領域の辺の交点に
// 角を持つ。交点はどちらの頂点でもないので新しく採番する（`direct-domain.ts` の `buildDirectDomainShape`。B192・B193）。
// そのままでは交点が下位領域の頂点と頂点の間（辺の途中。T 字）に乗るだけで、下位領域はその頂点を引かない。あとで
// はみ出した下位領域の外の角を動かすと、下位領域の辺は交点で折れずにまっすぐ動き、直轄領の角は残るので、上位領域の
// 中に、どの地物の土地でもない隙間ができた。
//
// 入れ方は、重なりの競合解決の削りが優先した面の辺へ削った角を入れるのと同じ 1 本（`insertVertexIntoAreaEdge`。
// 開発ガイド §5.44。B198）。その年に効いている歴史の錨に入れ、辺の両端が動いていない後ろの歴史の錨へも引き継ぐ。
// 同じ辺を引くほかの面情報にも入る。入れると領土リングの検査が新しく違反を言う頂点は入れない（T 字のまま残す。
// B198 の (エ)）。
//
// 入れる年は、直轄領の歴史の錨が始まる年と、下位領域（上位領域の子孫の末端）の歴史の錨のうち交点がその辺の途中に
// 乗る錨が始まる年。後ろへの引き継ぎは辺の端が動いた歴史の錨を飛ばすが、はみ出した外の角だけが動く年は直轄領を
// 割らない（B208）ので、その年の下位領域の錨にも、その年に効いている直轄領が引く交点を入れる必要がある。
//
// 入れるのは、組み立てで新しく採番した頂点だけ（B198 の (ウ) と同じ。前からある上位領域の角まで入れると、その角を
// 動かしたとき下位領域の境まで付いてくる）。採番した頂点は 1 つの座標しか持たない（前の区間の交点を同じ座標でだけ
// 使い回す。`promote.ts` の `earlierMinted`）。

import { insertVertexIntoAreaEdge } from '../editing/apply-proposal';
import { breaksRingHierarchy } from '../editing/ring-hierarchy-guard';
import { FEATURE_KIND, type Feature } from '../feature';
import { buildForest, descendantIds } from '../hierarchy/forest';
import { idToString, type FeatureId, type VertexId } from '../ids';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { getVertex, type Vertex, type VertexStore } from '../vertex';

import { effectiveStateAt } from './materialize-over-time';
import { midEdgeIndexOnRing } from './mid-edge-contact';

/**
 * 直轄領 `directDomainId` の組み立てで新しく採番した頂点 `minted` のうち、上位領域の子孫の末端（下位領域）の辺の途中に
 * 乗るものを、その辺にも入れる（上の注記）。何も入らなければ `project` をそのまま返す。純粋。
 */
export function shareDirectDomainCrossings(
  project: DomainProject,
  directDomainId: FeatureId,
  minted: ReadonlySet<VertexId>,
  calendar: Calendar,
): DomainProject {
  if (minted.size === 0) return project;
  const own = project.histories.find((h) => h.featureId === directDomainId);
  if (own === undefined) return project;
  const bodies = new Map<VertexId, Vertex>();
  for (const entry of own.series.entries) {
    for (const id of minted) {
      const body = getVertex(entry.anchor.snapshot.vertices, id);
      if (body !== undefined && !bodies.has(id)) bodies.set(id, body);
    }
  }
  if (bodies.size === 0) return project;

  let histories = project.histories;
  for (const t of insertionTimes(project, own, [...bodies.values()], calendar)) {
    histories = shareAt({ ...project, histories }, directDomainId, minted, t, calendar);
  }
  return histories === project.histories ? project : { ...project, histories };
}

/**
 * 交点を入れる年の候補（古い順。同じ年は 1 度）: 直轄領の歴史の錨の始まりと、上位領域の子孫の末端を持つ歴史の錨の
 * うち、その錨の形で交点のどれかが辺の途中に乗るものの始まり。
 */
function insertionTimes(
  project: DomainProject,
  own: FeatureHistory,
  crossings: readonly Vertex[],
  calendar: Calendar,
): TimePoint[] {
  const times: TimePoint[] = own.series.entries.map((e) => e.start);
  const parents = new Set<FeatureId>();
  for (const entry of own.series.entries) {
    for (const f of entry.anchor.snapshot.features) {
      if (f.id === own.featureId && f.parentId !== undefined) parents.add(f.parentId);
    }
  }
  const under = subtreeIds(project.histories, parents);
  for (const history of project.histories) {
    if (history === own) continue;
    for (const entry of history.series.entries) {
      const snap = entry.anchor.snapshot;
      const crosses = snap.features.some(
        (f) =>
          f.kind === FEATURE_KIND.Leaf &&
          f.id !== own.featureId &&
          under.has(f.id) &&
          crossings.some((v) => f.shape.rings.some((ring) => midEdgeIndexOnRing(v.coordinate, ring, snap.vertices) >= 0)),
      );
      if (crosses) times.push(entry.start);
    }
  }
  times.sort((a, b) => compare(a, b, calendar));
  return times.filter((t, i) => i === 0 || compare(times[i - 1]!, t, calendar) !== 0);
}

/** どこかの歴史の錨で `roots` の下に居たことのある地物の id（年を問わない。候補を絞るだけなので広めでよい）。 */
function subtreeIds(histories: readonly FeatureHistory[], roots: ReadonlySet<FeatureId>): Set<FeatureId> {
  const childrenOf = new Map<FeatureId, Set<FeatureId>>();
  for (const history of histories) {
    for (const entry of history.series.entries) {
      for (const f of entry.anchor.snapshot.features) {
        if (f.parentId === undefined) continue;
        const kids = childrenOf.get(f.parentId) ?? new Set<FeatureId>();
        kids.add(f.id);
        childrenOf.set(f.parentId, kids);
      }
    }
  }
  const out = new Set<FeatureId>();
  const stack = [...roots];
  while (stack.length > 0) {
    const id = stack.pop()!;
    for (const kid of childrenOf.get(id) ?? []) {
      if (out.has(kid)) continue;
      out.add(kid);
      stack.push(kid);
    }
  }
  return out;
}

/** 辺の途中に交点が乗っている所 1 つ。 */
interface Crossing {
  readonly vertex: Vertex;
  readonly owner: FeatureId;
  readonly start: VertexId;
  readonly end: VertexId;
}

/**
 * 年 `t` に効いている直轄領が引く交点のうち、その年の上位領域の子孫の末端の辺の途中に乗るものを、1 つずつ入れる。
 * 同じ辺に交点が 2 つ乗ることがあるので、1 つ入れるたびに探し直す（`ui/consistency-binding.ts` の
 * `shareTrimmedCorners` と同じ回し方）。入れても何も変わらない・領土リングを壊す組は、もう試さない。
 */
function shareAt(
  project: DomainProject,
  directDomainId: FeatureId,
  minted: ReadonlySet<VertexId>,
  t: TimePoint,
  calendar: Calendar,
): readonly FeatureHistory[] {
  let histories = project.histories;
  const tried = new Set<string>();
  for (;;) {
    const state = effectiveStateAt({ ...project, histories }, t, calendar);
    const found = findCrossing(state.features, state.store, directDomainId, minted, tried);
    if (found === undefined) return histories;
    tried.add(crossingKey(found.vertex.id, found.owner));
    const next = insertVertexIntoAreaEdge(
      histories,
      { startVertexId: found.start, endVertexId: found.end },
      found.vertex,
      t,
      calendar,
    );
    if (next.every((h, i) => h === histories[i])) continue;
    if (breaksRingHierarchy(histories, next, calendar)) continue;
    histories = next;
  }
}

function crossingKey(vertexId: VertexId, owner: FeatureId): string {
  return JSON.stringify([idToString(vertexId), idToString(owner)]);
}

/** その年の直轄領が引く交点が、上位領域の子孫の末端の辺の途中に乗っている所を 1 つ。無ければ undefined。 */
function findCrossing(
  features: readonly Feature[],
  store: VertexStore,
  directDomainId: FeatureId,
  minted: ReadonlySet<VertexId>,
  tried: ReadonlySet<string>,
): Crossing | undefined {
  const dd = features.find((f) => f.id === directDomainId);
  if (dd === undefined || dd.kind !== FEATURE_KIND.Leaf || dd.parentId === undefined) return undefined;
  const under = new Set(descendantIds(buildForest(features), dd.parentId));
  const crossings = dd.shape.rings.flatMap((ring) => ring.vertexIds).filter((id) => minted.has(id));
  for (const id of crossings) {
    const vertex = getVertex(store, id);
    if (vertex === undefined) continue;
    for (const f of features) {
      if (f.kind !== FEATURE_KIND.Leaf || f.id === directDomainId || !under.has(f.id)) continue;
      if (tried.has(crossingKey(id, f.id))) continue;
      for (const ring of f.shape.rings) {
        if (ring.vertexIds.includes(id)) continue;
        const i = midEdgeIndexOnRing(vertex.coordinate, ring, store);
        if (i < 0) continue;
        const ids = ring.vertexIds;
        return { vertex, owner: f.id, start: ids[i]!, end: ids[(i + 1) % ids.length]! };
      }
    }
  }
  return undefined;
}
