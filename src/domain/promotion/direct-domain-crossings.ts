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
// 形を変えない頂点の部品。開発ガイド §5.44。B198）。辺を同じ座標で持つ全部の面情報の全部の歴史の錨に入れ、歴史の錨は
// 増やさない（B368）。T より前から続く下位領域の歴史の錨も、直轄領の新しい区間の年で割らずに、その錨のまま入れる。
// 前の年へ入れるとその年に新しい重なりか T 字ができる交点は、その年に錨を立てる今までの書き方で入れる。
// 入れると領土リングの検査が新しく違反を言う頂点は入れない（T 字のまま残す。B198 の (エ)）。
//
// 入れる相手は、交点が辺の途中に乗る全部の面情報。下位領域のほか、上位領域と辺を共有する外の隣にも乗る（はみ出した
// 下位領域がその隣に重なる形）。後始末は重なりの競合解決より先に走るので、ここで外の隣に入れないと、競合解決の削りが
// 削った角を隣の辺へ入れる処理（`shareTrimmedCorners`）は、削る前から下位領域が引いている交点を「新しい角」と数えず、
// 隣の辺の途中に交点が残る。
//
// 入れる年は、直轄領の歴史の錨が始まる年と、ほかの面情報の歴史の錨のうち交点がその辺の途中に乗る錨が始まる年。部品は辺の端が
// 動いた歴史の錨を飛ばすが、はみ出した外の角だけが動く年は直轄領を割らない（B208）ので、その年の下位領域の錨にも、その年に
// 効いている直轄領が引く交点を入れる必要がある。多くは最初の年の 1 回で全部の年に入り、後の年は探しても何も見つからない。
//
// 2 人目の削り（`settle-after-add.ts` の `carveDirectDomains`）では、もう 1 つ見る（審査の探針 7a・8）。前に入れた
// 交点を 1 人目が持ち続けたまま、2 人目がその交点を覆う辺で 1 人目と接すると、削った直轄領はその交点を角に持たなく
// なり、交点は 1 人目の角のまま 2 人目の辺の途中に乗る（1 人目の北の角へ吸着して、同じくはみ出す 2 人目を描く形）。
// そこで、削りで直轄領が引かなくなった頂点（`released`）のうち、新しい面の兄弟（同じ上位領域の下位領域）がまだ
// 引いていて、新しい面の辺の途中に乗るものを、新しい面にも入れる。直轄領を 1 から組み直す道（`materializeDirectDomainOverTime`）は、前の直轄領と
// 比べないので、この形を見ない。代わりに、採番した交点を直轄領自身にも入れる（上位領域の境が年によって違うと、下位領域が
// 引き続けるある年の交点が、別の年の直轄領の辺の途中に乗る。B641）。
//
// 入れるのは、組み立てで新しく採番した頂点と、上の引かなくなった頂点だけ（B198 の (ウ) と同じ。前からある上位領域の角まで入れると、その角を
// 動かしたとき下位領域の境まで付いてくる）。採番した頂点は 1 つの座標しか持たない（前の区間の交点を同じ座標でだけ
// 使い回す。`promote.ts` の `earlierMinted`）。

import { wayOfShortRingEdge, type EdgeWay } from '../editing/edge-way';
import { insertVertexIntoAreaEdge } from '../editing/shared-edge-insert';
import { breaksRingHierarchy } from '../editing/edge-insert-guards';
import { FEATURE_KIND, type Feature } from '../feature';
import { buildForest, descendantIds } from '../hierarchy/forest';
import { asVertexId, idToString, type FeatureId, type VertexId } from '../ids';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import type { Ring } from '../ring';
import type { Calendar } from '../time/calendar';
import { sortUniqueTimes } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { getVertex, type Vertex, type VertexStore } from '../vertex';

import { existingSliceAt, sliceVertexStore } from '../hierarchy/existence';
import { lazyMint } from './materialize-over-time';
import { LAT_MARGIN_DEG, midEdgeIndexOnRing } from './mid-edge-contact';

/**
 * ほかの面情報がまだ引いている頂点と、それを入れる先の面。2 つの使い方がある。
 * - 2 人目の削りで直轄領が引かなくなった頂点（体は削る前の直轄領の錨から）を、新しい面に入れる。
 * - 直轄領を組み立てたとき、ある年の交点を下位領域が別の年にも引き続けるなら、その年の直轄領に入れる（B641）。
 *
 * {@link shareDirectDomainCrossings} は、ほかの面情報がまだ引いていて、`into` の辺の途中に乗るものを `into` に入れる。
 */
export interface ReleasedVertices {
  readonly vertices: readonly Vertex[];
  readonly into: FeatureId;
}

/**
 * 直轄領 `directDomainId` の組み立てで新しく採番した頂点 `minted` のうち、ほかの面情報の辺の途中に乗るものを、
 * その辺にも入れる（上の注記）。何も入らなければ `project` をそのまま返す。純粋。
 */
export function shareDirectDomainCrossings<P extends Pick<DomainProject, 'histories' | 'snapMarks'>>(
  project: P,
  directDomainId: FeatureId,
  minted: ReadonlySet<VertexId>,
  calendar: Calendar,
  released?: ReleasedVertices,
): P {
  if (minted.size === 0 && (released === undefined || released.vertices.length === 0)) return project;
  const own = project.histories.find((h) => h.featureId === directDomainId);
  if (own === undefined) return project;
  const bodies = new Map<VertexId, Vertex>();
  for (const entry of own.series.entries) {
    for (const id of minted) {
      const body = getVertex(entry.anchor.snapshot.vertices, id);
      if (body !== undefined && !bodies.has(id)) bodies.set(id, body);
    }
  }
  if (bodies.size === 0 && (released === undefined || released.vertices.length === 0)) return project;

  let histories = project.histories;
  for (const t of insertionTimes(project, own, [...bodies.values()], released, calendar)) {
    histories = shareAt({ ...project, histories }, directDomainId, minted, released, t, calendar);
  }
  return histories === project.histories ? project : { ...project, histories };
}

/**
 * ある年の地物 `features` の、辺の途中に `crossings` が乗る面情報の輪に、その頂点を入れたもの。所属変更の編集案が、
 * 確定の後の土地（{@link shareDirectDomainCrossings} が交点を入れた形）で階層を検査するのに使う（B641）。記録に書く
 * のは確定の側で、ここでは歴史の錨やほかの年を見ない。`store` は `crossings` の体も持つこと。純粋。
 */
export function withCrossingsOnEdges(
  features: readonly Feature[],
  crossings: readonly Vertex[],
  store: VertexStore,
): readonly Feature[] {
  if (crossings.length === 0) return features;
  return features.map((f) => {
    if (f.kind !== FEATURE_KIND.Leaf || !f.shape.rings.some((r) => ringCarriesCrossing(r, store, crossings))) return f;
    const rings = f.shape.rings.map((ring) => {
      let next = ring;
      for (const v of crossings) {
        // 1〜2 点で世界を一周する輪へ入れるには割る点の採番が要る。ここでは入れず、確定が入れる。
        const i = wayOfShortRingEdge(next, 0, store) === undefined ? midEdgeIndexOnRing(v.coordinate, next, store) : -1;
        if (i >= 0) next = { ...next, vertexIds: [...next.vertexIds.slice(0, i + 1), v.id, ...next.vertexIds.slice(i + 1)] };
      }
      return next;
    });
    return { ...f, shape: { ...f.shape, rings } };
  });
}

/**
 * 交点を入れる年の候補（古い順。同じ年は 1 度）: 直轄領の歴史の錨の始まりと、ほかの面情報を持つ歴史の錨のうち、
 * その錨の形で交点のどれかが辺の途中に乗るものの始まり。引かなくなった頂点（`released`）は、入れる先の新しい面の
 * 錨だけで見る。輪ごとに緯度の幅を先に見て、交点の無い輪の辺は調べない。
 */
function insertionTimes(
  project: Pick<DomainProject, 'histories'>,
  own: FeatureHistory,
  crossings: readonly Vertex[],
  released: ReleasedVertices | undefined,
  calendar: Calendar,
): TimePoint[] {
  const times: TimePoint[] = own.series.entries.map((e) => e.start);
  for (const history of project.histories) {
    if (history === own) continue;
    for (const entry of history.series.entries) {
      const snap = entry.anchor.snapshot;
      const crosses = snap.features.some(
        (f) =>
          f.kind === FEATURE_KIND.Leaf &&
          f.id !== own.featureId &&
          f.shape.rings.some(
            (ring) =>
              ringCarriesCrossing(ring, snap.vertices, crossings) ||
              (released !== undefined &&
                f.id === released.into &&
                ringCarriesCrossing(ring, snap.vertices, released.vertices)),
          ),
      );
      if (crosses) times.push(entry.start);
    }
  }
  return sortUniqueTimes(times, calendar);
}

/** 輪の辺のどれかの途中に、`crossings` のどれかが乗るか。緯度の幅の外の交点は辺を調べない。 */
function ringCarriesCrossing(ring: Ring, store: VertexStore, crossings: readonly Vertex[]): boolean {
  let south = Number.POSITIVE_INFINITY;
  let north = Number.NEGATIVE_INFINITY;
  for (const id of ring.vertexIds) {
    const lat = getVertex(store, id)?.coordinate.lat;
    if (lat === undefined) continue;
    if (lat < south) south = lat;
    if (lat > north) north = lat;
  }
  return crossings.some(
    (v) =>
      v.coordinate.lat >= south - LAT_MARGIN_DEG &&
      v.coordinate.lat <= north + LAT_MARGIN_DEG &&
      midEdgeIndexOnRing(v.coordinate, ring, store) >= 0,
  );
}

/** 辺の途中に交点が乗っている所 1 つ。 */
interface Crossing {
  readonly vertex: Vertex;
  readonly owner: FeatureId;
  readonly start: VertexId;
  readonly end: VertexId;
  readonly way: EdgeWay | undefined;
}

/**
 * 年 `t` に効いている直轄領が引く交点のうち、その年のほかの面情報の辺の途中に乗るものを、1 つずつ入れる。
 * 同じ辺に交点が 2 つ乗ることがあるので、1 つ入れるたびに探し直す（`ui/consistency-resolution.ts` の
 * `shareTrimmedCorners` と同じ回し方）。入れても何も変わらない・領土リングを壊す組は、もう試さない。
 */
function shareAt(
  project: Pick<DomainProject, 'histories' | 'snapMarks'>,
  directDomainId: FeatureId,
  minted: ReadonlySet<VertexId>,
  released: ReleasedVertices | undefined,
  t: TimePoint,
  calendar: Calendar,
): readonly FeatureHistory[] {
  let histories = project.histories;
  const tried = new Set<string>();
  for (;;) {
    const slice = existingSliceAt(histories, t, calendar);
    const found = findCrossing(slice.features, sliceVertexStore(slice), directDomainId, minted, released, tried);
    if (found === undefined) return histories;
    tried.add(crossingKey(found.vertex.id, found.owner));
    const mint = lazyMint({ ...project, histories });
    const next = insertVertexIntoAreaEdge(
      histories,
      { startVertexId: found.start, endVertexId: found.end, way: found.way },
      found.vertex,
      t,
      calendar,
      project.snapMarks,
      () => asVertexId(mint('v')),
    );
    if (next.every((h, i) => h === histories[i])) continue;
    if (breaksRingHierarchy(histories, next, calendar)) continue;
    histories = next;
  }
}

function crossingKey(vertexId: VertexId, owner: FeatureId): string {
  return JSON.stringify([idToString(vertexId), idToString(owner)]);
}

/**
 * その年に、交点がほかの面情報の辺の途中に乗っている所を 1 つ。無ければ undefined。見る交点は 2 種類。
 * - 直轄領が引く、新しく採番した頂点（`minted`）。入れる先は直轄領のほかの全部の面情報。
 * - 直轄領が引いていない頂点（`released`。{@link ReleasedVertices}）のうち、入れる先の面の兄弟（同じ上位領域の下位領域。子孫の末端も
 *   含む）がまだ引いているもの。入れる先は `released.into` の面だけ。上位領域の外の面情報だけが引く頂点（外の隣と共有していた
 *   上位領域の角など）は入れない（入れると、その面情報が頂点を動かしたとき、新しい面が上位領域の外で付いて動く。
 *   B198 の (ウ)）。別の年に別の座標を持つものは、その年と重なる歴史の錨には部品が入れない。
 */
function findCrossing(
  features: readonly Feature[],
  store: VertexStore,
  directDomainId: FeatureId,
  minted: ReadonlySet<VertexId>,
  released: ReleasedVertices | undefined,
  tried: ReadonlySet<string>,
): Crossing | undefined {
  const dd = features.find((f) => f.id === directDomainId);
  if (dd === undefined || dd.kind !== FEATURE_KIND.Leaf) return undefined;
  const ddCited = new Set(dd.shape.rings.flatMap((ring) => ring.vertexIds));
  const candidates: { readonly id: VertexId; readonly takes: (f: Feature) => boolean }[] = [];
  for (const id of ddCited) {
    if (minted.has(id)) candidates.push({ id, takes: (f) => f.id !== directDomainId });
  }
  if (released !== undefined && released.vertices.length > 0 && dd.parentId !== undefined) {
    const into = released.into;
    // 兄弟が引いている頂点の集合を 1 度だけ作る（頂点ごとに全部の輪を探さない）。
    const siblings = new Set(descendantIds(buildForest(features), dd.parentId));
    const citedBySiblings = new Set<VertexId>();
    for (const f of features) {
      if (f.kind !== FEATURE_KIND.Leaf || f.id === directDomainId || f.id === into || !siblings.has(f.id)) continue;
      for (const ring of f.shape.rings) for (const id of ring.vertexIds) citedBySiblings.add(id);
    }
    for (const v of released.vertices) {
      if (ddCited.has(v.id) || !citedBySiblings.has(v.id)) continue;
      candidates.push({ id: v.id, takes: (f) => f.id === into });
    }
  }
  for (const { id, takes } of candidates) {
    const vertex = getVertex(store, id);
    if (vertex === undefined) continue;
    for (const f of features) {
      if (f.kind !== FEATURE_KIND.Leaf || !takes(f)) continue;
      if (tried.has(crossingKey(id, f.id))) continue;
      for (const ring of f.shape.rings) {
        if (ring.vertexIds.includes(id)) continue;
        const i = midEdgeIndexOnRing(vertex.coordinate, ring, store);
        if (i < 0) continue;
        const ids = ring.vertexIds;
        return { vertex, owner: f.id, start: ids[i]!, end: ids[(i + 1) % ids.length]!, way: wayOfShortRingEdge(ring, i, store) };
      }
    }
  }
  return undefined;
}
