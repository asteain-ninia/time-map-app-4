// 直轄領を組み立てたときに採番した頂点を、その頂点が辺の途中に乗る面の輪にも入れて、
// 共有頂点にする。
//
// 下位領域が上位領域からはみ出していると、直轄領は、上位領域の辺と下位領域の辺の交点に角を持つ。
// 交点が下位領域の辺の途中に乗るだけだと、後ではみ出した角を動かしたときに、下位領域の辺はまっすぐ
// 動き、直轄領の角は残るので、上位領域の中に隙間ができる。
//
// - 入れる処理は {@link insertVertexIntoAreaEdge}。辺を同じ座標で持つすべての歴史の錨に入れ、
//   歴史の錨は増やさない。入れると領土の輪の検査に新しく引っかかる頂点は、入れない。
// - 相手は、交点が辺の途中に乗るすべての面。上位領域と辺を共有する外の隣も含む。重なりの解決はこの
//   後に動き、前からある交点を新しい角と数えないので、ここで入れないと残る。
// - 見る年は、直轄領の歴史の錨が始まる年と、ほかの面の歴史の錨のうち交点が辺の途中に乗るものが
//   始まる年。はみ出した角だけが動く年は、直轄領の歴史の錨が分かれないため、下位領域の側の年も
//   見る。
//
// 2 つ目の下位領域を描いて直轄領を削ると、1 つ目の下位領域が持つ交点を、
// 直轄領が使わなくなることがある。その交点（`released`）が新しい面の辺の途中に乗るなら、
// 新しい面にも入れる。
//
// 直轄領を組み立て直すときは、採番した交点を直轄領自身にも入れる。上位領域の境が年によって違うと、
// ある年の交点が、別の年の直轄領の辺の途中に乗る。
//
// 前からある角も、下位領域と直轄領の境の上にあるものは共有頂点にする
// （{@link shareCornersOnBorder}）。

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
import { buildForest, descendantIds, descendantIdsEver } from '../hierarchy/forest';
import { asVertexId, idToString, type FeatureId, type VertexId } from '../ids';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import type { Ring } from '../ring';
import type { Calendar } from '../time/calendar';
import { compare, intervalsOverlap, sortUniqueTimes } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { getVertex, type Vertex, type VertexStore } from '../vertex';

import { existingSliceAt, sliceVertexStore } from '../hierarchy/existence';
import { landOfShape, landsShareLand } from './land';
import { lazyMint } from '../project-ids';
import { LAT_MARGIN_DEG, midEdgeIndexOnRing } from './mid-edge-contact';

/**
 * 直轄領を削って使わなくなった頂点（座標は削る前の歴史の錨から取る）と、それを入れる先の新しい
 * 面。兄弟の下位領域がまだ使っているものだけを入れる。
 */
export interface ReleasedVertices {
  readonly vertices: readonly Vertex[];
  readonly into: FeatureId;
}

/**
 * 直轄領 `directDomainId` の組み立てで採番した頂点 `minted` を、辺の途中に乗る面にも入れる。
 * 別の年の直轄領の辺の途中に乗るなら、直轄領にも入れる。何も入らなければ `project` をそのまま
 * 返す。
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
 * ある年の地物 `features` のうち、辺の途中に `crossings` が乗る面の輪に、その頂点を入れたもの。
 * 所属変更の案について、確定した後の土地で階層を検査するために使う。`store` は `crossings` の頂点も
 * 持つこと。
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
        // 1〜2 点で世界を一周する輪へ入れるには分割点の採番が必要になる。ここでは入れず、確定処理で
        // 入れる。
        const i = wayOfShortRingEdge(next, 0, store) === undefined ? midEdgeIndexOnRing(v.coordinate, next, store) : -1;
        if (i >= 0) next = { ...next, vertexIds: [...next.vertexIds.slice(0, i + 1), v.id, ...next.vertexIds.slice(i + 1)] };
      }
      return next;
    });
    return { ...f, shape: { ...f.shape, rings } };
  });
}

/**
 * 交点を入れる年の候補（古い順、重複なし）。`released` は、入れる先の新しい面の歴史の錨だけで
 * 見る。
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

/** 輪の辺の途中に、`crossings` のどれかが乗るか。 */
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
 * 年 `t` に `find` が見つける頂点を、1 つずつ入れる。同じ辺に
 * 2 つ乗ることがあるので、入れるたびに探し直す。入れても変わらない組み合わせや、領土の輪を壊す
 * 組み合わせは、もう試さない。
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
 * その年に、交点が面の辺の途中に乗っている所を 1 つ。見る交点は 3 種類。
 *
 * - 直轄領が使う `minted`。入れる先は、直轄領のほかのすべての面。
 * - 直轄領は使わず、下位領域（子孫も含む）が使う `minted`。入れる先は直轄領だけ。
 * - `released` のうち、入れる先の面の兄弟（子孫も含む）がまだ使うもの。入れる先は
 *   `released.into` と直轄領だけ。上位領域の外の面だけが使う頂点は入れない。入れると、
 *   外の面が頂点を動かしたときに、新しい面も付いて動く。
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
    // 下位領域が参照している頂点の集合を 1 度だけ作る（頂点ごとにすべての輪を探さない）。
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
 * 直轄領 `directDomainId` と、同じ上位領域の下位領域の境に乗る、前からある角を共有頂点にする。
 *
 * - 上位領域の元の角が下位領域の辺の途中に乗るとき、その角を下位領域に入れる。1 点で触れるだけの
 *   角は、どの年の辺も曲げずに共有できるものだけを入れる。直轄領の辺がまっすぐ通る頂点のうち、
 *   その下位領域と重なる兄弟も使うものは入れない（重なりの解決が、直轄領から落とす。
 *   `direct-domain-released.ts`）。
 * - 下位領域の角が直轄領の辺の途中に乗るとき、その角を直轄領に入れる。上位領域の外から境に
 *   接するだけの下位領域で起きる。
 *
 * 見る下位領域は、`within`（上位領域そのものか、その下位領域の 1 つ）と、その子孫の面。
 * 所属は年ごとに見る。歴史の錨は増やさず、形も変えない。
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

/** `history` の持ち主が面情報として載っている歴史の錨と、その実際に有効な区間。 */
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

/** 直轄領 `face` の辺がまっすぐ通る頂点 `id` を、`child` と重なる兄弟（`siblings`）が使うか。 */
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

/** 直轄領 `face` と下位領域 `child` の境の途中に乗る角を 1 つ。 */
function cornerOnBorder(face: StoredFace, child: StoredFace, tried: ReadonlySet<string>): Crossing | undefined {
  return cornerOnEdgesOf(face, child, true, tried) ?? cornerOnEdgesOf(child, face, false, tried);
}

/**
 * `from` の角のうち、`onto` が使わず、`onto` の辺の途中に乗るもの。直轄領から渡す角は、
 * 接し方も調べる。
 */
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
