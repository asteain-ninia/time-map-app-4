// 利用者が置いた頂点が、隣の面の角とちょうど同じ位置に来たら、吸着したのと同じ 1 つの共有頂点にする
// （要件定義書 §4.7 の原則 8）。
//
// つなぐのは、その操作で置いた頂点と、前からそこにある隣の頂点だけ。前から別々にある
// 頂点どうしはつながない（共有解除で分けた頂点を、勝手につなぎ直さない）。

import type { TimeInterval } from '../affiliation/series-intervals';
import { effectiveEnd } from '../anchor-series';
import { FEATURE_KIND, referencedVertexIds, isAreaFeature } from '../feature';
import { samePointKey } from '../geo/seam';
import type { FeatureId, VertexId } from '../ids';
import type { DomainProject } from '../persistence/serialize';
import { LAT_MARGIN_DEG } from '../promotion/mid-edge-contact';
import type { Calendar } from '../time/calendar';
import { compare, intervalsOverlap, sortUniqueTimes } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { getVertex, type Vertex } from '../vertex';
import { isPole } from '../world-ring/pole-corner';
import { vertexRenamesOfSnapshot, type FeatureSnapshot } from './edit-flow';
import { existsDuring, newlyPlacedVertices, positionChanges } from './share-on-borders';
import { leavesAt } from './shared-edge-insert';
import { collapseTest } from './shape-neutral-vertex';
import { repointAllAsSnaps, snapTargetTracks, type JoinedPair } from './vertex-remap-snap';
import { vertexTracksAfter } from './vertex-track-follow';

/**
 * `candidates` のうち、この確定で置いた頂点を、`at` の年に同じ位置にある隣の頂点へ付け替える。
 * `at` の年から効く。
 *
 * 次の頂点はつながない。
 * - 同じ位置に、前からある別々の頂点が 2 つ以上あるもの。
 * - 重なりの解決で、同じ位置に前からあった別の頂点が、置いた頂点に替わっているもの。つなぐと、
 *   分けてある 2 つの頂点が 1 つになる。
 * - 同じ位置に、置いた別々の頂点が 2 つ以上あるもの。
 * - 同じ輪が両方を引いていて、付け替えると同じ頂点が 2 度並ぶもの。
 * - 置いた頂点か隣の頂点が、別の位置へ動く年からの記録。
 * - 確定の前の記録で、より新しい年に、2 つの頂点が同じ位置に別々にあるなら、その年からの錨。
 * - 線か点も引く頂点（面とは共有しない）と、極の点。
 * - 利用者が既存の頂点へ吸着させたもの。
 * - 引いている面どうしが重なるもの（`overlaps` が真）。重なりの解決が、削った面の角を残した面の
 *   角へ付け替えるので、先につなぐと残る頂点が変わる。
 *
 * 隣は、`at` の年に存在する面だけを見る。付け替えが無ければ `after` をそのまま返す。
 */
export function joinPlacedCorners(
  before: DomainProject,
  after: DomainProject,
  candidates: ReadonlySet<VertexId>,
  at: TimePoint,
  calendar: Calendar,
  overlaps: (a: FeatureId, b: FeatureId) => boolean = () => false,
): DomainProject {
  const placed = newlyPlacedVertices(before.histories, after.histories, candidates, at, calendar);
  if (placed.size === 0) return after;
  const leaves = leavesAt(after.histories, at, calendar);
  // 同じ位置の頂点を探すのは、置いた頂点の緯度の範囲だけにする。全部の頂点の位置を文字列にして比べると、頂点の多い
  // 世界では、小さな穴 1 つの確定でもここが半分を占める。
  const drawn: { readonly id: VertexId; readonly spot: string }[] = [];
  let [south, north] = [Infinity, -Infinity];
  for (const { feature, store } of leaves) {
    for (const id of new Set(referencedVertexIds(feature))) {
      const body = placed.has(id) ? getVertex(store, id) : undefined;
      if (body === undefined || isPole(body.coordinate)) continue;
      drawn.push({ id, spot: samePointKey(body.coordinate) });
      south = Math.min(south, body.coordinate.lat - LAT_MARGIN_DEG);
      north = Math.max(north, body.coordinate.lat + LAT_MARGIN_DEG);
    }
  }
  const inBand = ({ coordinate: { lat } }: Vertex): boolean => lat >= south && lat <= north;
  const drawnSpots = new Set(drawn.map(({ spot }) => spot));
  /** 確定の前に、置いた頂点の位置にあった頂点。 */
  const stood = new Set<string>();
  for (const { feature, store } of leavesAt(before.histories, at, calendar)) {
    for (const id of referencedVertexIds(feature)) {
      const body = getVertex(store, id);
      if (body === undefined || !inBand(body)) continue;
      const spot = samePointKey(body.coordinate);
      if (drawnSpots.has(spot)) stood.add(`${id}|${spot}`);
    }
  }
  // 置いた位置に前から頂点が無ければ、つなぐ相手は無い。頂点を動かす確定は、ほとんどがここで終わる。
  if (stood.size === 0) return after;
  const spotOf = new Map(drawn.flatMap(({ id, spot }) => (stood.has(`${id}|${spot}`) ? [] : [[id, spot] as const])));
  const spots = new Set(spotOf.values());
  const exists = existsDuring(after.histories, calendar);
  /** 位置ごとの、前からそこにある隣の頂点。 */
  const standing = new Map<string, Map<VertexId, Vertex>>();
  for (const { feature, store } of leaves) {
    let seen: boolean | undefined;
    for (const id of referencedVertexIds(feature)) {
      const body = spotOf.has(id) ? undefined : getVertex(store, id);
      if (body === undefined || !inBand(body)) continue;
      const spot = samePointKey(body.coordinate);
      if (!spots.has(spot)) continue;
      seen ??= exists(feature, at, null).some(({ start }) => compare(start, at, calendar) === 0);
      if (seen && stood.has(`${id}|${spot}`)) standing.set(spot, (standing.get(spot) ?? new Map()).set(id, body));
    }
  }
  if (standing.size === 0) return after;
  const joinable = new Set([...spotOf.keys(), ...[...standing.values()].flatMap((here) => [...here.keys()])]);
  const holders = new Map<VertexId, FeatureId[]>();
  for (const { feature } of leaves) {
    for (const id of new Set(referencedVertexIds(feature))) {
      if (joinable.has(id)) holders.set(id, [...(holders.get(id) ?? []), feature.id]);
    }
  }
  const onOthers = new Set(after.histories.flatMap(({ series }) => series.entries.flatMap(({ anchor }) =>
    anchor.snapshot.features.flatMap((f) => (f.kind === FEATURE_KIND.Leaf ? [] : referencedVertexIds(f))))));
  const known = new Set(leavesAt(before.histories, at, calendar).flatMap(({ feature }) => referencedVertexIds(feature)));
  const renamed = new Set((after.snapMarks ?? []).map((m) => m.to));
  const placedAt = new Map<string, number>();
  for (const spot of spotOf.values()) placedAt.set(spot, (placedAt.get(spot) ?? 0) + 1);
  const wanted = [...spotOf].flatMap(([dragged, spot]) => {
    const here = [...(standing.get(spot) ?? [])];
    if (here.length !== 1 || placedAt.get(spot) !== 1 || onOthers.has(dragged) || onOthers.has(here[0]![0])) return [];
    const [target, targetBody] = here[0]!;
    if ((after.snapMarks ?? []).some((m) => m.to === dragged && m.from !== target && stood.has(`${m.from}|${spot}`))) return [];
    if (holders.get(dragged)!.some((a) => holders.get(target)!.some((b) => a !== b && overlaps(a, b)))) return [];
    return [{ pair: { dragged, target }, targetBody, spot }];
  });
  if (wanted.length === 0) return after;
  const tracks = snapTargetTracks(before, wanted, at, calendar);
  // 置いた側は今回の移動を反映した記録から、隣は付け替える前の記録から追う。
  const own = vertexTracksAfter(after.histories, after.snapMarks ?? [],
    new Map(wanted.map(({ pair, targetBody }) => [pair.dragged, targetBody.coordinate])), at, calendar);
  const apartFrom = apartYears(before.histories, wanted, at, calendar);
  const collapses = collapseTest(leaves.map(({ feature }) => feature));
  const pairs: JoinedPair[] = [];
  for (const { pair, targetBody } of wanted) {
    if (collapses(pair.dragged, pair.target)) continue;
    const ends = [
      positionChanges(targetBody.coordinate, at, tracks.get(pair.target)?.moves ?? [], calendar)[0],
      positionChanges(targetBody.coordinate, at, own.get(pair.dragged)?.moves ?? [], calendar)[0],
      apartFrom.get(pair.dragged),
    ];
    const until = sortUniqueTimes(ends.filter((t) => t !== undefined), calendar)[0] ?? null;
    collapses.join(pair.dragged, pair.target);
    // 描いたばかりの頂点は、ほかの記録が引いていないので、吸着の書き置きを残さない。
    const leaveMark = known.has(pair.dragged) || renamed.has(pair.dragged);
    pairs.push({ pair, targetBody, until, leaveMark });
  }
  if (pairs.length === 0) return after;
  return repointAllAsSnaps(after, pairs, tracks, at, calendar, isAreaFeature);
}

/**
 * 提案 `snapshot` を確定した記録 `committed` での、元の番号 → 新しい番号。
 * {@link vertexRenamesOfSnapshot} に、確定の中で同じ位置の隣の頂点に替わった分を加える。
 * 画面の選択を保つために使う。変わらなければ undefined。
 */
export function vertexRenamesOfCommit(
  snapshot: FeatureSnapshot,
  committed: DomainProject,
  at: TimePoint,
  calendar: Calendar,
): ReadonlyMap<VertexId, VertexId> | undefined {
  const renames = vertexRenamesOfSnapshot(snapshot);
  const owner = snapshot.feature?.id;
  const face = leavesAt(committed.histories.filter((h) => h.featureId === owner), at, calendar).find(({ feature }) => feature.id === owner);
  if (face === undefined) return renames;
  const cited = new Set(referencedVertexIds(face.feature));
  const gone = snapshot.vertices.filter(({ id }) => !cited.has(id));
  if (gone.length === 0) return renames;
  const standing = new Map([...cited].flatMap((id) => {
    const body = getVertex(face.store, id);
    return body === undefined ? [] : [[samePointKey(body.coordinate), id] as const];
  }));
  const joined = new Map(gone.flatMap(({ id, coordinate }) => {
    const now = standing.get(samePointKey(coordinate));
    return now === undefined ? [] : [[id, now] as const];
  }));
  if (joined.size === 0) return renames;
  return new Map([...joined, ...[...(renames ?? [])].map(([from, to]) => [from, joined.get(to) ?? to] as const)]);
}

/** 頂点ごとの、決めた位置 `spots` にある歴史の錨の期間。 */
function spansAtSpots(histories: DomainProject['histories'], spots: ReadonlyMap<VertexId, string>, calendar: Calendar): ReadonlyMap<VertexId, readonly TimeInterval[]> {
  const out = new Map<VertexId, TimeInterval[]>();
  if (spots.size === 0) return out;
  for (const { series } of histories) {
    series.entries.forEach(({ start, anchor: { snapshot: { vertices } } }, e) => {
      const ids = spots.size < vertices.byId.size ? spots.keys() : vertices.byId.keys();
      for (const id of ids) {
        const spot = spots.get(id);
        const body = spot === undefined ? undefined : getVertex(vertices, id);
        if (body === undefined || samePointKey(body.coordinate) !== spot) continue;
        out.set(id, [...(out.get(id) ?? []), { start, end: effectiveEnd(series.entries, e, calendar) }]);
      }
    });
  }
  return out;
}

/**
 * 頂点の組ごとに、`at` より新しい錨のうち、2 つの頂点が同じ年に同じ位置に別々にある、最初の錨の年
 * （置いた頂点の側）。
 */
function apartYears(
  histories: DomainProject['histories'],
  wanted: readonly { readonly pair: JoinedPair['pair']; readonly spot: string }[],
  at: TimePoint,
  calendar: Calendar,
): ReadonlyMap<VertexId, TimePoint> {
  const own = spansAtSpots(histories, new Map(wanted.map(({ pair, spot }) => [pair.dragged, spot])), calendar);
  const again = wanted.filter(({ pair }) => own.get(pair.dragged)?.some(({ start }) => compare(start, at, calendar) > 0) === true);
  const others = spansAtSpots(histories, new Map(again.map(({ pair, spot }) => [pair.target, spot])), calendar);
  return new Map(again.flatMap(({ pair }) => {
    const apart = own.get(pair.dragged)!.filter((a) =>
      compare(a.start, at, calendar) > 0 && others.get(pair.target)?.some((b) => intervalsOverlap(a.start, a.end, b.start, b.end, calendar)) === true);
    const first = sortUniqueTimes(apart.map(({ start }) => start), calendar)[0];
    return first === undefined ? [] : [[pair.dragged, first] as const];
  }));
}
