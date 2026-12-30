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
// 引き続けるある年の交点が、別の年の直轄領の辺の途中に乗る。B641・B729）。採番した頂点は 1 つの座標しか持たない（前の
// 区間の交点を同じ座標でだけ使い回す。`promote.ts` の `earlierMinted`）。
//
// 前からある角も、下位領域と直轄領の境の上にあるものは共有頂点にする（要件定義書の原則 9。B729。{@link shareCornersOnBorder}）。

import type { TimeInterval } from '../affiliation/series-intervals';
import { effectiveEnd } from '../anchor-series';
import { wayOfShortRingEdge, type EdgeWay } from '../editing/edge-way';
import {
  insertExactAreaVertex,
  insertVertexIntoAreaEdge,
  type StoredFace,
} from '../editing/shared-edge-insert';
import { isStrictEdgeSubdivision } from '../geo/strict-edge-subdivision';
import { breaksRingHierarchy } from '../editing/edge-insert-guards';
import { roleInRing, runsAlongEdge } from '../editing/shape-neutral-vertex';
import { FEATURE_KIND, type Feature, type LeafFeature } from '../feature';
import { buildForest, descendantIds } from '../hierarchy/forest';
import { asVertexId, idToString, type FeatureId, type VertexId } from '../ids';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import type { Ring } from '../ring';
import type { Calendar } from '../time/calendar';
import { compare, intervalsOverlap, sortUniqueTimes } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { getVertex, type Vertex, type VertexStore } from '../vertex';

import { existingSliceAt, sliceVertexStore } from '../hierarchy/existence';
import { landOfShape, landsShareLand } from './land';
import { descendantIdsEver, lazyMint } from './materialize-over-time';
import { LAT_MARGIN_DEG, midEdgeIndexOnRing } from './mid-edge-contact';

/**
 * 2 人目の削りで直轄領が参照しなくなった頂点（体は削る前の直轄領の歴史の錨から）と、それを入れる先の新しい面。
 * {@link shareDirectDomainCrossings} は、兄弟の下位領域がまだ参照していて、`into` か直轄領の辺の途中に乗るものを、
 * そこに入れる。
 */
export interface ReleasedVertices {
  readonly vertices: readonly Vertex[];
  readonly into: FeatureId;
}

/**
 * 直轄領 `directDomainId` の組み立てで新しく採番した頂点 `minted` のうち、ほかの面情報の辺の途中に乗るものを、その
 * 辺にも入れる（上の注記）。ある年の交点を下位領域が別の年にも使い続け、その年の直轄領の辺の途中に乗るなら、
 * 直轄領にも入れる。何も入らなければ `project` をそのまま返す。純粋。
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
    histories = shareAt(
      { ...project, histories },
      (features, store, tried) => findCrossing(features, store, directDomainId, minted, released, tried),
      t,
      calendar,
    );
  }
  return histories === project.histories ? project : { ...project, histories };
}

/**
 * ある年の地物 `features` の、辺の途中に `crossings` が乗る面情報の輪に、その頂点を入れたもの。所属変更の編集案が、
 * 確定後の土地（{@link shareDirectDomainCrossings} が交点を入れた形）で階層を検査するのに使う（B641）。記録に書き
 * 込むのは確定処理の側で、ここでは歴史の錨やほかの年を参照しない。`store` は `crossings` の体も持つこと。純粋関数。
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
 * 交点を入れる年の候補（古い順。同じ年は 1 度）: 直轄領の歴史の錨の開始年と、ほかの面情報を持つ歴史の錨のうち、
 * その錨の形で交点のどれかが辺の途中に乗るものの開始年。使わなくなった頂点（`released`）は、入れる先の新しい面の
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
  readonly exactOnly?: boolean;
  readonly vertex: Vertex;
  readonly owner: FeatureId;
  readonly start: VertexId;
  readonly end: VertexId;
  readonly way: EdgeWay | undefined;
}

/**
 * 年 `t` に `find` が見つける、辺の途中に乗る頂点を、1 つずつ入れる。同じ辺に頂点が 2 つ乗ることがあるので、1 つ
 * 入れるたびに探し直す（`ui/consistency-resolution.ts` の `shareTrimmedCorners` と同じ手順）。入れても何も
 * 変わらない・領土リングを壊す組み合わせは、もう試さない。
 */
function shareAt(
  project: Pick<DomainProject, 'histories' | 'snapMarks'>,
  find: (features: readonly Feature[], store: VertexStore, tried: ReadonlySet<string>) => Crossing | undefined,
  t: TimePoint,
  calendar: Calendar,
): readonly FeatureHistory[] {
  let histories = project.histories;
  const tried = new Set<string>();
  for (;;) {
    const slice = existingSliceAt(histories, t, calendar);
    const found = find(slice.features, sliceVertexStore(slice), tried);
    if (found === undefined) return histories;
    tried.add(crossingKey(found.vertex.id, found.owner));
    const mint = lazyMint({ ...project, histories });
    const edge = { startVertexId: found.start, endVertexId: found.end, way: found.way };
    const next = found.exactOnly === true
      ? insertExactAreaVertex(histories, edge, found.vertex, t, calendar, project.snapMarks)
      : insertVertexIntoAreaEdge(histories, edge, found.vertex, t, calendar, project.snapMarks, () => asVertexId(mint('v')));
    if (next.every((h, i) => h === histories[i])) continue;
    if (breaksRingHierarchy(histories, next, calendar)) continue;
    histories = next;
  }
}

function crossingKey(vertexId: VertexId, owner: FeatureId): string {
  return JSON.stringify([idToString(vertexId), idToString(owner)]);
}

/**
 * その年に、交点がほかの面情報の辺の途中に乗っている所を 1 つ。無ければ undefined。見る交点は 3 種類。
 * - 直轄領が引く、新しく採番した頂点（`minted`）。入れる先は直轄領のほかの全部の面情報。
 * - その年の直轄領は引いていないが、下位領域（子孫の末端も含む）が引く `minted`。入れる先は直轄領だけ。
 * - 直轄領が引いていない頂点（`released`。{@link ReleasedVertices}）のうち、入れる先の面の兄弟（同じ上位領域の下位領域。子孫の末端も
 *   含む）がまだ引いているもの。入れる先は `released.into` の面と、
 *   直轄領（削りの丸めで、まだ直轄領の辺の上にある頂点が落ちることがある）だけ。上位領域の外の面情報だけが引く頂点（外の隣と共有していた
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
  const elsewhere = [...minted].filter((id) => !ddCited.has(id));
  if (dd.parentId !== undefined && (elsewhere.length > 0 || (released !== undefined && released.vertices.length > 0))) {
    // 下位領域が引いている頂点の集合を 1 度だけ作る（頂点ごとに全部の輪を探さない）。
    const siblings = new Set(descendantIds(buildForest(features), dd.parentId));
    const citedBySiblings = (except: FeatureId | undefined): ReadonlySet<VertexId> => {
      const out = new Set<VertexId>();
      for (const f of features) {
        if (f.kind !== FEATURE_KIND.Leaf || f.id === directDomainId || f.id === except || !siblings.has(f.id)) continue;
        for (const ring of f.shape.rings) for (const id of ring.vertexIds) out.add(id);
      }
      return out;
    };
    const cited = citedBySiblings(undefined);
    for (const id of elsewhere) {
      if (cited.has(id)) candidates.push({ id, takes: (f) => f.id === directDomainId });
    }
    if (released !== undefined && released.vertices.length > 0) {
      const into = released.into;
      const citedByOthers = citedBySiblings(into);
      for (const v of released.vertices) {
        if (ddCited.has(v.id) || !citedByOthers.has(v.id)) continue;
        candidates.push({ id: v.id, takes: (f) => f.id === into || f.id === directDomainId });
      }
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

/**
 * 直轄領 `directDomainId` と、同じ上位領域の下位領域の境の途中に乗る、前からある角を共有頂点にする（B729）。
 * - 上位領域の元の角が下位領域の辺の途中に乗るとき、その角を下位領域に入れる。
 *   1 点で触れるだけの角は、どの年の辺も曲げずに共有できるものに限る。
 *   直轄領の辺がまっすぐ通る頂点のうち、その下位領域と重なる兄弟も引くものも入れない（重なりの解決が兄弟を削ると、
 *   直轄領から落とす。`direct-domain-released.ts`）。直轄領が折れる角は、解決の後も直轄領に残るので入れる。
 * - 下位領域の角が直轄領の辺の途中に乗るとき、その角を直轄領に入れる。下位領域を引いた土地から直轄領を組み立てる年には
 *   もう入っている。残るのは、上位領域の外から境に接するだけで、直轄領を削らない下位領域の角。
 *
 * 見る下位領域は、`within`（上位領域そのものか、その下位領域の 1 つ）と、その子孫の面。所属は年ごとに見る: 同じ地物でも、
 * 直轄領の上位領域の下にいない年の形は見ない。見る年は、直轄領と下位領域の歴史の錨の組のうち、どちらかの頂点がもう
 * 片方の辺の途中に乗るもの。入れる先は {@link insertVertexIntoAreaEdge} と同じで、同じ辺を持つ前後の歴史の錨にも入れる
 * （歴史の錨を増やさない。形は変わらない）。純粋。
 */
export function shareCornersOnBorder<P extends Pick<DomainProject, 'histories' | 'snapMarks'>>(
  project: P,
  directDomainId: FeatureId,
  within: FeatureId,
  calendar: Calendar,
): P {
  const domain = project.histories.find((h) => h.featureId === directDomainId);
  if (domain === undefined) return project;
  const faces = leafRecordsOf(domain, calendar);
  const times: TimePoint[] = [];
  const everWithin = descendantIdsEver(project, within);
  const regrouped = aggregateStarts(project, everWithin);
  for (const history of project.histories) {
    if (history === domain || (history.featureId !== within && !everWithin.has(history.featureId))) continue;
    for (const child of leafRecordsOf(history, calendar)) {
      for (const face of faces) {
        if (!intervalsOverlap(child.span.start, child.span.end, face.span.start, face.span.end, calendar)) continue;
        if (cornerOnBorder(face, child, NONE_TRIED) === undefined) continue;
        const from = compare(child.span.start, face.span.start, calendar) < 0 ? face.span.start : child.span.start;
        // 途中の集約地物の所属が変わると、面の歴史の錨が変わらない年からも下位領域になる。
        times.push(from, ...regrouped.filter((t) =>
          compare(from, t, calendar) < 0 && [child, face].every(({ span }) => span.end === null || compare(t, span.end, calendar) < 0)));
      }
    }
  }
  let histories = project.histories;
  for (const t of sortUniqueTimes(times, calendar)) {
    histories = shareAt(
      { ...project, histories },
      (features, store, tried) => {
        const face = features.find((f) => f.id === directDomainId);
        if (face === undefined || face.kind !== FEATURE_KIND.Leaf || face.parentId === undefined) return undefined;
        const forest = buildForest(features);
        const siblings = new Set(descendantIds(forest, face.parentId));
        const inside = new Set([within, ...descendantIds(forest, within)]);
        for (const child of features) {
          if (child.kind !== FEATURE_KIND.Leaf || child.id === directDomainId || !siblings.has(child.id) || !inside.has(child.id)) continue;
          const skipped = new Set(tried);
          for (;;) {
            const found = cornerOnBorder({ feature: face, store }, { feature: child, store }, skipped);
            if (found === undefined) break;
            if (found.owner !== child.id || !releasedByResolution(found.vertex.id, child, face, features, siblings, store)) return found;
            skipped.add(crossingKey(found.vertex.id, found.owner));
          }
        }
        return undefined;
      },
      t,
      calendar,
    );
  }
  return histories === project.histories ? project : { ...project, histories };
}

const NONE_TRIED: ReadonlySet<string> = new Set();

/** `history` の持ち主が面情報として載っている歴史の錨と、その実際に効く区間。 */
function leafRecordsOf(history: FeatureHistory, calendar: Calendar): readonly (StoredFace & { readonly span: TimeInterval })[] {
  const { entries } = history.series;
  return entries.flatMap((entry, i) => {
    const { features, vertices } = entry.anchor.snapshot;
    const feature = features.find((f) => f.id === history.featureId);
    if (feature === undefined || feature.kind !== FEATURE_KIND.Leaf) return [];
    return [{ feature, store: vertices, span: { start: entry.start, end: effectiveEnd(entries, i, calendar) } }];
  });
}

/** `ids` のうち集約地物の年のある地物の、歴史の錨の始まり。 */
function aggregateStarts(project: Pick<DomainProject, 'histories'>, ids: ReadonlySet<FeatureId>): readonly TimePoint[] {
  return project.histories
    .filter((h) => ids.has(h.featureId) && h.series.entries.some((e) =>
      e.anchor.snapshot.features.some((f) => f.id === h.featureId && f.kind === FEATURE_KIND.Aggregate)))
    .flatMap((h) => h.series.entries.map((e) => e.start));
}

/** 直轄領 `face` の辺がまっすぐ通る頂点 `id` を、`child` と重なる兄弟（`siblings`）が引くか。 */
function releasedByResolution(
  id: VertexId,
  child: LeafFeature,
  face: LeafFeature,
  features: readonly Feature[],
  siblings: ReadonlySet<FeatureId>,
  store: VertexStore,
): boolean {
  if (face.shape.rings.some((ring) => roleInRing(ring, id, store) === 'corner')) return false;
  const holders = features.filter(
    (f): f is LeafFeature =>
      f.kind === FEATURE_KIND.Leaf && f.id !== child.id && f.id !== face.id && siblings.has(f.id) &&
      f.shape.rings.some((ring) => ring.vertexIds.includes(id)),
  );
  if (holders.length === 0) return false;
  const land = landOfShape(child.shape, store);
  return holders.some((holder) => {
    const other = landOfShape(holder.shape, store);
    return land !== undefined && other !== undefined && landsShareLand(land, other);
  });
}

/** 直轄領 `face` と下位領域 `child` の境の途中に乗る角を 1 つ（{@link shareCornersOnBorder}）。 */
function cornerOnBorder(face: StoredFace, child: StoredFace, tried: ReadonlySet<string>): Crossing | undefined {
  return cornerOnEdgesOf(face, child, true, tried) ?? cornerOnEdgesOf(child, face, false, tried);
}

/** `from` の角のうち、`onto` が引かず、`onto` の辺の途中に乗るもの。直轄領から渡す角は接し方を調べる。 */
function cornerOnEdgesOf(from: StoredFace, onto: StoredFace, fromDomain: boolean, tried: ReadonlySet<string>): Crossing | undefined {
  const cited = new Set(onto.feature.shape.rings.flatMap((ring) => ring.vertexIds));
  for (const ring of onto.feature.shape.rings) {
    const ids = ring.vertexIds;
    const bands = ids.map((id, i) => {
      const [a, b] = [getVertex(onto.store, id), getVertex(onto.store, ids[(i + 1) % ids.length]!)];
      if (a === undefined || b === undefined) return undefined;
      const [p, q] = [a.coordinate.lat, b.coordinate.lat];
      return { south: Math.min(p, q) - LAT_MARGIN_DEG, north: Math.max(p, q) + LAT_MARGIN_DEG };
    });
    for (const { vertexIds } of from.feature.shape.rings) {
      for (const [k, id] of vertexIds.entries()) {
        if (cited.has(id) || tried.has(crossingKey(id, onto.feature.id))) continue;
        const vertex = getVertex(from.store, id);
        if (vertex === undefined) continue;
        const { lat } = vertex.coordinate;
        if (!bands.some((band) => band !== undefined && lat >= band.south && lat <= band.north)) continue;
        const i = midEdgeIndexOnRing(vertex.coordinate, ring, onto.store);
        if (i < 0) continue;
        const [start, end] = [ids[i]!, ids[(i + 1) % ids.length]!];
        const way = wayOfShortRingEdge(ring, i, onto.store);
        if (fromDomain) {
          const neighbours = [vertexIds[(k + vertexIds.length - 1) % vertexIds.length]!, vertexIds[(k + 1) % vertexIds.length]!]
            .flatMap((n) => getVertex(from.store, n) ?? []);
          const edge = { start: getVertex(onto.store, start)!, end: getVertex(onto.store, end)!, way };
          if (!runsAlongEdge(vertex, neighbours, edge)) {
            if (!isStrictEdgeSubdivision(edge.start.coordinate, edge.end.coordinate, [vertex.coordinate])) continue;
            return { vertex, owner: onto.feature.id, start, end, way, exactOnly: true };
          }
        }
        return { vertex, owner: onto.feature.id, start, end, way };
      }
    }
  }
  return undefined;
}
