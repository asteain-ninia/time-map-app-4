// 利用者が置いた頂点が、隣の面情報の角とちょうど同じ位置に来たら、吸着したのと同じ 1 つの共有頂点にする（要件定義書 §4.7 の
// 原則 9）。面情報の追加と、頂点・面の移動・辺への頂点の追加・穴と飛び地の追加の、試し当てで通る。
//
// つなぐのは、その操作で新しくその位置に置いた頂点と、前からそこにある隣の頂点だけ。前から同じ位置に別々にある頂点どうしは
// つながない（利用者が共有解除（FR-33）で分けた頂点を、勝手につなぎ直さない）。純粋。

import type { TimeInterval } from '../affiliation/series-intervals';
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
import { newlyPlacedVertices } from './share-on-borders';
import { leavesAt } from './shared-edge-insert';
import { collapsesOnRepoint } from './shape-neutral-vertex';
import { finishSnap, isAreaFeature, repointAsSnap, snapTargetTracks } from './vertex-remap-snap';

/**
 * `candidates` のうち、この確定で新しく置かれた頂点を、`at` の年に同じ位置にある隣の頂点へ付け替える。`at` の年から効く。
 *
 * 次の頂点はつながない。
 * - 同じ位置に、前からある別々の頂点が 2 つ以上あるもの（どれかを選ぶと、分けてある頂点の一方だけとつながる）。
 * - 同じ輪が両方を引いていて、付け替えると同じ頂点が 2 度並ぶもの（FR-32）。
 * - 置いた頂点がその位置にある間に、隣の頂点が別の位置へ動くもの。つなぐと、吸着していない面の形がより新しい年で変わる
 *   （`docs/現状.md` の B974。利用者が吸着したなら一緒に動く）。
 * - 確定の前の記録で、より新しい年に、置いた頂点と隣の頂点が同じ位置に別々にあるなら、その年からの歴史の錨。
 * - 線情報か点情報も引く頂点（面情報とは共有しない。FR-30）・極の点。
 * - 利用者が前からある頂点へ吸着させたもの。同じ位置の別の頂点へは付け替えない。
 * - それを引く面情報と隣の頂点を引く面情報が重なるもの（`overlaps` が真を返す）。重なりの解決が、削った面の角を残した面の
 *   角へ付け替える（所有者の答え 2026-12-10）ので、先につなぐと残る頂点が変わる。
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
  const placed = new Set(newlyPlacedVertices(before.histories, after.histories, candidates, at, calendar));
  if (placed.size === 0) return after;
  const leaves = leavesAt(after.histories, at, calendar);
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
    for (const id of referencedVertexIds(feature)) {
      const body = spotOf.has(id) ? undefined : getVertex(store, id);
      if (body === undefined) continue;
      const spot = samePointKey(body.coordinate);
      if (spots.has(spot) && stood.has(`${id}|${spot}`)) standing.set(spot, (standing.get(spot) ?? new Map()).set(id, body));
    }
  }
  if (standing.size === 0) return after;
  const onOthers = new Set(after.histories.flatMap(({ series }) => series.entries.flatMap(({ anchor }) =>
    anchor.snapshot.features.flatMap((f) => (f.kind === FEATURE_KIND.Leaf ? [] : referencedVertexIds(f))))));
  const known = new Set(leavesAt(before.histories, at, calendar).flatMap(({ feature }) => referencedVertexIds(feature)));
  const renamed = new Set((after.snapMarks ?? []).map((m) => m.to));
  let work = after;
  for (const [dragged, spot] of spotOf) {
    const here = [...(standing.get(spot) ?? [])];
    if (here.length !== 1 || onOthers.has(dragged) || onOthers.has(here[0]![0])) continue;
    const [target, targetBody] = here[0]!;
    if (holders.get(dragged)!.some((a) => holders.get(target)!.some((b) => a !== b && overlaps(a, b)))) continue;
    if (leavesAt(work.histories, at, calendar).some(({ feature }) => collapsesOnRepoint(feature, dragged, target))) continue;
    const snap = { pair: { dragged, target }, targetBody };
    const tracks = snapTargetTracks(before, snap, at, calendar);
    const leaving = [...tracks.values()].flatMap(({ moves }) => moves).filter((m) => samePointKey(m.coordinate) !== spot);
    if (leaving.some(({ start }) => staysUntilAfter(work.histories, dragged, spot, start, calendar))) continue;
    const until = apartFrom(before.histories, dragged, target, spot, at, calendar);
    const histories = repointAsSnap(work.histories, snap, at, calendar, isAreaFeature, until);
    // 描いたばかりの頂点は、ほかの記録が引いていないので、吸着の書き置きを残さない。
    work = finishSnap(work, histories, snap, tracks, at, calendar, known.has(dragged) || renamed.has(dragged));
  }
  return work;
}

/** `at` より新しい歴史の錨のうち、`dragged` と `target` が同じ年に `spot` に別々にある、`dragged` の側の最初の錨の年。 */
function apartFrom(histories: DomainProject['histories'], dragged: VertexId, target: VertexId, spot: string, at: TimePoint, calendar: Calendar): TimePoint | null {
  const spansOf = (id: VertexId): TimeInterval[] => histories.flatMap(({ series }) => series.entries.flatMap(({ start, anchor }, e) => {
    const body = getVertex(anchor.snapshot.vertices, id);
    return body !== undefined && samePointKey(body.coordinate) === spot ? [{ start, end: effectiveEnd(series.entries, e, calendar) }] : [];
  }));
  const own = spansOf(dragged).filter(({ start }) => compare(start, at, calendar) > 0);
  if (own.length === 0) return null;
  const others = spansOf(target);
  const apart = own.filter((a) => others.some((b) => intervalsOverlap(a.start, a.end, b.start, b.end, calendar)));
  return sortUniqueTimes(apart.map(({ start }) => start), calendar)[0] ?? null;
}

/** 頂点 `id` を、`time` より新しい年まで `spot` の位置で持つ記録があるか。 */
function staysUntilAfter(histories: DomainProject['histories'], id: VertexId, spot: string, time: TimePoint, calendar: Calendar): boolean {
  return histories.some(({ series }) => series.entries.some(({ anchor }, e) => {
    const body = getVertex(anchor.snapshot.vertices, id);
    if (body === undefined || samePointKey(body.coordinate) !== spot) return false;
    const end = effectiveEnd(series.entries, e, calendar);
    return end === null || compare(time, end, calendar) < 0;
  }));
}
