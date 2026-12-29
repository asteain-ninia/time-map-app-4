// 利用者が置いた頂点が、隣の面情報の角とちょうど同じ位置に来たら、吸着したのと同じ 1 つの共有頂点にする（要件定義書 §4.7 の
// 原則 9）。面情報の追加と、頂点・面の移動・辺への頂点の追加・穴と飛び地の追加の、試し当てで通る。
//
// つなぐのは、その操作で新しくその位置に置いた頂点と、前からそこにある隣の頂点だけ。前から同じ位置に別々にある頂点どうしは
// つながない（利用者が共有解除（FR-33）で分けた頂点を、勝手につなぎ直さない）。純粋。

import { splitSeriesAtTimes, type TimeInterval } from '../affiliation/series-intervals';
import { effectiveEnd } from '../anchor-series';
import { FEATURE_KIND, referencedVertexIds } from '../feature';
import { samePointKey } from '../geo/seam';
import type { FeatureId, VertexId } from '../ids';
import type { DomainProject } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare, intervalsOverlap, sortUniqueTimes } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { getVertex, type Vertex } from '../vertex';
import { isPole } from '../world-ring/pole-corner';
import { vertexRenamesOfSnapshot, type FeatureSnapshot } from './edit-flow';
import { existsDuring, newlyPlacedVertices, positionChanges } from './share-on-borders';
import { leavesAt } from './shared-edge-insert';
import { collapseTest } from './shape-neutral-vertex';
import { isAreaFeature, repointAllAsSnaps, snapTargetTracks, type JoinedPair } from './vertex-remap-snap';

/**
 * `candidates` のうち、この確定で新しく置かれた頂点を、`at` の年に同じ位置にある隣の頂点へ付け替える。`at` の年から効く。
 *
 * 次の頂点はつながない。
 * - 同じ位置に、前からある別々の頂点が 2 つ以上あるもの（どれかを選ぶと、分けてある頂点の一方だけとつながる）。
 * - 重なりの解決で、同じ位置に前からあった別の頂点が、置いた頂点に替わっているもの（つなぐと、分けてある 2 つの頂点が 1 つになる）。
 * - 同じ位置に、置いた別々の頂点が 2 つ以上あるもの（一緒に動かした、分けてある頂点。どちらもつなぐと 1 つになる）。
 * - 同じ輪が両方を引いていて、付け替えると同じ頂点が 2 度並ぶもの（FR-32）。
 * - 隣の頂点が別の位置へ動く年からの記録。そこからは元の頂点を使う。利用者が吸着したなら一緒に動く。
 * - 確定の前の記録で、より新しい年に、置いた頂点と隣の頂点が同じ位置に別々にあるなら、その年からの歴史の錨。
 * - 線情報か点情報も引く頂点（面情報とは共有しない。FR-30）・極の点。
 * - 利用者が前からある頂点へ吸着させたもの。同じ位置の別の頂点へは付け替えない。
 * - それを引く面情報と隣の頂点を引く面情報が重なるもの（`overlaps` が真を返す）。重なりの解決が、削った面の角を残した面の
 *   角へ付け替える（所有者の答え 2026-12-10）ので、先につなぐと残る頂点が変わる。
 *
 * 隣は、`at` の年に存在する面情報だけを見る。記録だけがあって存在しない年の角とはつながない。
 *
 * 付け替えが無ければ `after` をそのまま返す。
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
  const exists = existsDuring(after.histories, calendar);
  const stood = new Set<string>();
  for (const { feature, store } of leavesAt(before.histories, at, calendar)) {
    for (const id of referencedVertexIds(feature)) {
      const body = getVertex(store, id);
      if (body !== undefined) stood.add(`${id}|${samePointKey(body.coordinate)}`);
    }
  }
  const spotOf = new Map<VertexId, string>();
  const holders = new Map<VertexId, FeatureId[]>();
  for (const { feature, store } of leaves) {
    for (const id of new Set(referencedVertexIds(feature))) {
      holders.set(id, [...(holders.get(id) ?? []), feature.id]);
      const body = placed.has(id) ? getVertex(store, id) : undefined;
      if (body === undefined || isPole(body.coordinate)) continue;
      const spot = samePointKey(body.coordinate);
      if (!stood.has(`${id}|${spot}`)) spotOf.set(id, spot);
    }
  }
  const spots = new Set(spotOf.values());
  /** 位置ごとの、前からそこにある隣の頂点。 */
  const standing = new Map<string, Map<VertexId, Vertex>>();
  for (const { feature, store } of leaves) {
    let seen: boolean | undefined;
    for (const id of referencedVertexIds(feature)) {
      const body = spotOf.has(id) ? undefined : getVertex(store, id);
      if (body === undefined) continue;
      const spot = samePointKey(body.coordinate);
      if (!spots.has(spot)) continue;
      seen ??= exists(feature, at, null).some(({ start }) => compare(start, at, calendar) === 0);
      if (seen && stood.has(`${id}|${spot}`)) standing.set(spot, (standing.get(spot) ?? new Map()).set(id, body));
    }
  }
  if (standing.size === 0) return after;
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
  const apartFrom = apartYears(before.histories, wanted, at, calendar);
  const collapses = collapseTest(leaves.map(({ feature }) => feature));
  const pairs: JoinedPair[] = [];
  for (const { pair, targetBody } of wanted) {
    if (collapses(pair.dragged, pair.target)) continue;
    const move = positionChanges(targetBody.coordinate, at, tracks.get(pair.target)?.moves ?? [], calendar)[0];
    const apart = apartFrom.get(pair.dragged);
    const until = move && (!apart || compare(move, apart, calendar) < 0) ? move : apart ?? null;
    collapses.join(pair.dragged, pair.target);
    // 描いたばかりの頂点は、ほかの記録が引いていないので、吸着の書き置きを残さない。
    const leaveMark = known.has(pair.dragged) || renamed.has(pair.dragged);
    pairs.push({ pair, targetBody, until, leaveMark });
  }
  if (pairs.length === 0) return after;
  // 付け替える前に元の角を残す。置いた角が既にその位置を離れた記録は分けない。
  const ends = new Map<VertexId, TimePoint>();
  for (const { pair, until } of pairs) if (until !== null) ends.set(pair.dragged, until);
  const histories = ends.size === 0 ? after.histories : after.histories.map((history) => {
    const cuts = new Set<TimePoint>();
    history.series.entries.forEach(({ anchor, start }, i) => {
      const end = effectiveEnd(history.series.entries, i, calendar);
      for (const [id, v] of anchor.snapshot.vertices.byId) {
        const until = ends.get(id);
        if (until === undefined || cuts.has(until) || compare(start, until, calendar) >= 0) continue;
        if (end !== null && compare(until, end, calendar) >= 0) continue;
        if (samePointKey(v.coordinate) === spotOf.get(id)) cuts.add(until);
      }
    });
    if (cuts.size === 0) return history;
    const series = splitSeriesAtTimes(history.series, history.featureId, sortUniqueTimes([...cuts], calendar), calendar);
    return series === history.series ? history : { ...history, series };
  });
  return repointAllAsSnaps({ ...after, histories }, pairs, tracks, at, calendar, isAreaFeature);
}

/**
 * 提案 `snapshot` を確定した記録 `committed` で、番号が替わった頂点の古い番号→新しい番号の対応。動かした頂点と
 * 吸着した頂点の対応（{@link vertexRenamesOfSnapshot}）に、確定の中で同じ位置の隣の頂点に置き換わった分
 * （{@link joinPlacedCorners} と重なりの解決）を加えたもの。UI で選択中の頂点の選択を維持するために参照する。変更が
 * 無ければ undefined。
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
 * 頂点の組ごとに、`at` より新しい歴史の錨のうち、置いた頂点と隣の頂点が同じ年に同じ位置へ別々に存在する最初の錨の年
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
