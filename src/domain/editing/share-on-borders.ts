// 利用者が置いた頂点が、ほかの面の辺の途中に乗ったら、その面にも同じ頂点を入れて、共有頂点にする。
// 形の編集（頂点・面の移動、辺への頂点の追加、穴・飛び地の追加）と錨編集の、確定の直前に通る。
//
// 入れるのは、編集した年から。その年に相手の歴史の錨が無ければ、1 本増える。分割・穴あけ・重なりの
// 解決でアプリが入れる頂点は、古い年へもさかのぼるので（`shared-edge-insert.ts`）、ここを通さない。
//
// 頂点が別の位置へ動く年があれば、相手の歴史の錨を分け、その手前まで共有する。純粋。

import { createAnchorSnapshot, type AnchorSnapshot } from '../anchor';
import { intersectIntervals, mergeIntervals, overlapsAny, splitSeriesAt, type TimeInterval } from '../affiliation/series-intervals';
import { timePointKey } from '../anchor-id';
import { effectiveEnd, withEntrySnapshot } from '../anchor-series';
import type { WorldCoordinate } from '../coordinate';
import { FEATURE_KIND, isDirectDomainLeaf, referencedVertexIds, withLeafShape, type Feature, type LeafFeature } from '../feature';
import { wrapLonDeg } from '../geo/longitude';
import { anchorLonToRef, samePointAcrossSeam, samePointKey } from '../geo/seam';
import { isStrictEdgeSubdivision } from '../geo/strict-edge-subdivision';
import { existenceIndexOf, existenceIntervals, hasEndWithChildren } from '../hierarchy/existence';
import type { FeatureId, VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { LAT_MARGIN_DEG, midEdgeIndexOnRing } from '../promotion/mid-edge-contact';
import { createShape, withRingVertexIds, type Ring } from '../ring';
import type { SnapMark } from '../snap-mark';
import type { Calendar } from '../time/calendar';
import { compare, intervalsOverlap, sortUniqueTimes } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { createVertexStore, getVertex, type Vertex, type VertexStore } from '../vertex';
import { isPole, isPoleLineEdge } from '../world-ring/pole-corner';
import { addToShortRing, wayOfShortRingEdge } from './edge-way';
import { BoxBuilder, nearRegion } from './rewrite-breaks';
import { leavesAt, unmovingVerticesAt } from './shared-edge-insert';
import { almostSameSpot, breaksCollinearRewrite, insertSeamsIntoSnapshot, runsAlongEdge, squaredDistance } from './shape-neutral-vertex';
import { vertexTracksAfter, type VertexTrack } from './vertex-track-follow';

/**
 * `candidates` のうち、確定で面情報に新しく置かれた頂点と、置いた面情報。`at` の年に `after` の
 * 面情報が参照し、同じ面情報が `before` ではその位置に頂点を持たなかったもの。同じ位置で id だけが
 * 変わった頂点は数えない。`only` を渡すと、その面情報だけを調べる。
 */
export function newlyPlacedVertices(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  candidates: ReadonlySet<VertexId>,
  at: TimePoint,
  calendar: Calendar,
  only?: FeatureId,
): ReadonlyMap<VertexId, ReadonlySet<FeatureId>> {
  const placed = new Map<VertexId, Set<FeatureId>>();
  for (const { feature, store } of leavesAt(after, at, calendar)) {
    if (only !== undefined && feature.id !== only) continue;
    const ids = referencedVertexIds(feature).filter((id) => candidates.has(id));
    if (ids.length === 0) continue;
    const old = leavesAt(before.filter((h) => h.featureId === feature.id), at, calendar).find((f) => f.feature.id === feature.id);
    const spotOf = (s: VertexStore, id: VertexId): string => {
      const body = getVertex(s, id);
      return body === undefined ? '' : samePointKey(body.coordinate);
    };
    const taken = new Set(old === undefined ? [] : referencedVertexIds(old.feature).map((id) => spotOf(old.store, id)));
    for (const id of ids) if (!taken.has(spotOf(store, id))) placed.set(id, (placed.get(id) ?? new Set()).add(feature.id));
  }
  return placed;
}

/**
 * 頂点 `placed` を、辺の途中にその頂点が乗っているほかの面情報へ、`at` の年から入れる。
 * 同じ境を別の頂点で持つ面がいくつかあれば、その全部に入れる。
 *
 * - 相手の頂点のすぐそば（{@link almostSameSpot}）には入れない。とても短い辺ができる。
 * - 入れるのは、頂点が動く年と、編集が止まる年のうち、古いほうの手前まで。
 * - 頂点を持つ面情報の別の輪（穴の縁の頂点が乗る、自分の外周など）には、ほかの面情報にも
 *   入るときだけ入れる。
 * - 1〜2 点で世界を一周する輪に入れて割った点も、同じ境を持つ面へ続けて入れる。
 * - 入れると、新しい重なり・辺の途中に乗る別の頂点・領土リングの異常ができるなら、入れない。
 *
 * どこにも入らなければ、`histories` をそのまま返す。
 */
export function* shareOnBorders(
  histories: readonly FeatureHistory[],
  placed: ReadonlyMap<VertexId, ReadonlySet<FeatureId>>,
  at: TimePoint,
  calendar: Calendar,
  mint: () => VertexId,
  exists: ExistsDuring = existsDuring(histories, calendar),
  until: TimePoint | null = null,
  marks: readonly SnapMark[] = [],
): Generator<void, readonly FeatureHistory[], void> {
  if (placed.size === 0) return histories;
  const positions = placementsOf(histories, new Set(placed.keys()), at, calendar, exists);
  const { changes: moves, tracks } = movements(histories, positions, marks, at, calendar);
  // 同じ期間の頂点は、まとめて入れる。境から離れて戻る頂点もあるので、位置が変わるたびに、
  // その年の境で調べる。
  const groups = new Map<string, ShareGroup>();
  const collect = (id: VertexId, sources: readonly Placement[], start: TimePoint, end: TimePoint | null): void => {
    if (!sources.some((p) => p.faces.length > 0)) return;
    const key = timePointKey(start) + '/' + (end === null ? '' : timePointKey(end));
    const group = groups.get(key) ?? { start, end, vertices: new Map<VertexId, readonly Placement[]>() };
    group.vertices.set(id, sources);
    groups.set(key, group);
  };
  const owned = (here: readonly Placement[], owners: ReadonlySet<FeatureId>): Placement[] =>
    here.map((p) => ({ ...p, faces: p.faces.filter((f) => owners.has(f.id)) }));
  const heirsOf = heirFinder(histories, calendar);
  const renumbered: (Heir & { readonly owners: ReadonlySet<FeatureId> })[] = [];
  const collectHeld = (id: VertexId, sources: readonly Placement[], all: readonly Placement[], owners: ReadonlySet<FeatureId>, within: TimeInterval): void => {
    const { spans, heirs } = heldSpans(sources, all, within, (spot, from, to) => heirsOf(owners, spot, from, to), calendar);
    for (const { start, end } of spans) collect(id, sources, start, end);
    for (const heir of heirs) if (!placed.has(heir.id)) renumbered.push({ ...heir, owners });
  };
  for (const [id, times] of moves) {
    const list = positions.get(id)!;
    const starts = [at, ...times.filter((t) => until === null || compare(t, until, calendar) < 0)];
    for (const [i, start] of starts.entries()) {
      const end = starts[i + 1] ?? until;
      const here = starts.length === 1 ? list : list.filter((p) => intervalsOverlap(start, end, p.start, p.end, calendar));
      // 動いた先では、置いた面が引いている期間だけ入れる。
      const owners = placed.get(id)!;
      collectHeld(id, i === 0 ? here : owned(here, owners), list, owners, { start, end });
    }
  }
  for (const { start, corners } of restoredCorners(histories, placed, moves, tracks, calendar)) {
    if (until !== null && compare(start, until, calendar) >= 0) continue;
    const bodies = placementsOf(histories, new Set(corners.keys()), start, calendar, exists);
    for (const [id, times] of movementTimes(histories, bodies, marks, start, calendar)) {
      const end = times.find((t) => until === null || compare(t, until, calendar) < 0) ?? until;
      const list = bodies.get(id)!;
      const here = list.filter((p) => intervalsOverlap(start, end, p.start, p.end, calendar));
      const owners = corners.get(id)!;
      collectHeld(id, owned(here, owners), list, owners, { start, end });
    }
  }
  const heirBodies = placementsOf(histories, new Set(renumbered.map((h) => h.id)), at, calendar, exists);
  for (const { id, start, end, owners } of renumbered) {
    const here = heirBodies.get(id)?.filter((p) => intervalsOverlap(start, end, p.start, p.end, calendar)) ?? [];
    collect(id, owned(here, owners), start, end);
  }
  // 古い年に終わる組から入れる。同じ年に終わるなら、新しい年に始まる組から。後の組が歴史の錨を
  // 分けると、先に入れた頂点が、置いた面のもう参照しない年にも反映されるためである。
  const ordered = [...groups.values()].sort((a, b) => compareEnds(a.end, b.end, calendar) || compare(b.start, a.start, calendar));
  // 同じ輪を異なる期間の組が割る場合だけ、その輪を持つ履歴で期間をそろえる。
  const batches = new Map<FeatureId, ShareGroup[]>();
  if (ordered.length > 1) {
    for (const history of histories) {
      const aligned = shortRingBatches(history, ordered, calendar);
      if (aligned) batches.set(history.featureId, aligned);
    }
  }
  let work = histories;
  for (const { start, end, vertices } of ordered) {
    yield;
    work = shareGroup(work, vertices, start, calendar, mint, exists, end, (id) => !batches.has(id));
  }
  for (const [owner, aligned] of batches) {
    for (const { start, end, vertices } of aligned) {
      yield;
      work = shareGroup(work, vertices, start, calendar, mint, exists, end, (id) => id === owner);
    }
  }
  return work;
}

const compareEnds = (a: TimePoint | null, b: TimePoint | null, calendar: Calendar): number =>
  a === null || b === null ? Number(a === null) - Number(b === null) : compare(a, b, calendar);

interface ShareGroup extends TimeInterval {
  readonly vertices: Map<VertexId, readonly Placement[]>;
}

const isShortRing = (ring: Ring): boolean => ring.circlingSide !== undefined && ring.vertexIds.length <= 2;

/** 一周する輪へ同時に入る角を、離れる年が違ってもまとめる。輪に乗らない角の年では分けない。 */
function shortRingBatches(history: FeatureHistory, groups: readonly ShareGroup[], calendar: Calendar): ShareGroup[] | undefined {
  const { entries } = history.series;
  if (!entries.some(({ anchor }) => anchor.snapshot.features.some((f) =>
    f.kind === FEATURE_KIND.Leaf && f.shape.rings.some(isShortRing)))) return undefined;
  const batches: ShareGroup[] = [];
  let combined = false;
  entries.forEach(({ start, anchor: { snapshot } }, i) => {
    const end = effectiveEnd(entries, i, calendar);
    const rings = snapshot.features.flatMap((f) => f.kind === FEATURE_KIND.Leaf ? f.shape.rings : []);
    const touching = groups.filter((g) => intervalsOverlap(g.start, g.end, start, end, calendar) &&
      [...g.vertices.values()].some((list) => list.some((p) => p.faces.length > 0 &&
        intervalsOverlap(p.start, p.end, start, end, calendar) &&
        rings.some((r) => borderEdgeUnder(p.body, [], r, snapshot.vertices) >= 0))));
    if (touching.length === 0) return;
    const times = sortUniqueTimes([start, ...touching.flatMap((g) => g.end ? [g.start, g.end] : [g.start])], calendar)
      .filter((t) => compare(t, start, calendar) >= 0 && (end === null || compare(t, end, calendar) < 0));
    for (const [k, from] of times.entries()) {
      const to = times[k + 1] ?? end;
      const active = touching.filter((g) => intervalsOverlap(g.start, g.end, from, to, calendar));
      if (active.length === 0) continue;
      if (active.length > 1) combined = true;
      batches.push({ start: from, end: to, vertices: new Map(active.flatMap((g) => [...g.vertices])) });
    }
  });
  return combined ? batches : undefined;
}

/** 置いた面が、置いた頂点と同じ位置を、別の番号の頂点で引く期間。 */
interface Heir { readonly id: VertexId; readonly start: TimePoint; readonly end: TimePoint | null }

/**
 * 頂点を入れる期間 `within` を、面が頂点を引いている間だけに切る。
 *
 * - 置いた面が、同じ位置を別の頂点で引く間は、その頂点（`heirs`）を代わりに入れる。
 * - どの面も引かず、より新しい年にまた引く間は、何も入れない。入れると、その間に隣の頂点を
 *   動かしたとき、また引く年の面まで動く。
 * - 二度と引かないなら切らない。隣の一直線上に頂点が残るだけなので、歴史の錨を増やさない。
 */
function heldSpans(
  sources: readonly Placement[],
  all: readonly Placement[],
  within: TimeInterval,
  heirsIn: (spot: string, start: TimePoint, end: TimePoint | null) => readonly Heir[],
  calendar: Calendar,
): { readonly spans: readonly TimeInterval[]; readonly heirs: readonly Heir[] } {
  const holding = sources.filter((p) => p.faces.length > 0);
  const spans: TimeInterval[] = [];
  const heirs: Heir[] = [];
  let { start } = within;
  const held = mergeIntervals(holding, calendar);
  for (const [i, { end }] of held.entries()) {
    if (end === null || (within.end !== null && compare(end, within.end, calendar) >= 0)) break;
    const back = held[i + 1]?.start ?? all.find((p) => p.faces.length > 0 && compare(p.start, end, calendar) >= 0)?.start;
    const resumes = back !== undefined && (within.end === null || compare(back, within.end, calendar) < 0);
    const taking = heirsIn(samePointKey(holding[0]!.body.coordinate), end, resumes ? back : within.end);
    if (back === undefined && taking.length === 0) break;
    spans.push({ start, end });
    heirs.push(...taking);
    if (!resumes) return { spans, heirs };
    start = back;
  }
  return { spans: [...spans, { start, end: within.end }], heirs };
}

/**
 * 面 `owners` が、位置ごとに、どの期間にどの頂点を参照するか。頂点だけを動かした歴史の錨は、地物は
 * 隣と同じで、頂点の表だけが違う。だから頂点の表ごとに作る。
 */
function heirFinder(histories: readonly FeatureHistory[], calendar: Calendar) {
  const tables = new Map<VertexStore, Map<LeafFeature, Map<string, VertexId>>>();
  return (owners: ReadonlySet<FeatureId>, spot: string, start: TimePoint, end: TimePoint | null): readonly Heir[] =>
    histories.flatMap(({ featureId, series: { entries } }) => !owners.has(featureId) ? [] : entries.flatMap((entry, i): Heir[] => {
      const until = effectiveEnd(entries, i, calendar);
      if (!intervalsOverlap(start, end, entry.start, until, calendar)) return [];
      const { features, vertices } = entry.anchor.snapshot;
      return features.flatMap((face) => {
        if (face.id !== featureId || face.kind !== FEATURE_KIND.Leaf) return [];
        const byFace = tables.get(vertices) ?? new Map<LeafFeature, Map<string, VertexId>>();
        tables.set(vertices, byFace);
        let table = byFace.get(face);
        if (!table) {
          table = new Map(referencedVertexIds(face).map((id) => [samePointKey(getVertex(vertices, id)!.coordinate), id]));
          byFace.set(face, table);
        }
        const id = table.get(spot);
        return id === undefined ? [] : [{
          id,
          start: compare(entry.start, start, calendar) < 0 ? start : entry.start,
          end: compareEnds(until, end, calendar) < 0 ? until : end,
        }];
      });
    }));
}

/** 隣の角が動く年に、置いた面が同じ位置で引き直す頂点。移動先の別の面からは配らない。 */
function restoredCorners(
  histories: readonly FeatureHistory[],
  placed: ReadonlyMap<VertexId, ReadonlySet<FeatureId>>,
  moves: ReadonlyMap<VertexId, readonly TimePoint[]>,
  tracks: ReadonlyMap<VertexId, VertexTrack>,
  calendar: Calendar,
): Iterable<{ start: TimePoint; corners: Map<VertexId, Set<FeatureId>> }> {
  // 共有中に位置を変えずに番号だけが替わることがある。記録から、動く年の手前の番号を取得する。
  const stops = new Map<FeatureId, Map<VertexId, TimePoint>>();
  for (const [id, [stop]] of moves) {
    if (!stop) continue;
    let previous = id;
    for (const move of tracks.get(id)?.moves ?? []) {
      if (compare(move.start, stop, calendar) >= 0) break;
      previous = move.id;
    }
    for (const face of placed.get(id)!) {
      const byId = stops.get(face) ?? new Map<VertexId, TimePoint>();
      byId.set(previous, stop);
      stops.set(face, byId);
    }
  }
  const groups = new Map<string, { start: TimePoint; corners: Map<VertexId, Set<FeatureId>> }>();
  for (const { featureId, series } of histories) {
    const wanted = stops.get(featureId);
    if (!wanted) continue;
    for (let i = 1; i < series.entries.length; i += 1) {
      const { start, anchor: { snapshot } } = series.entries[i]!;
      const before = series.entries[i - 1]!.anchor.snapshot;
      const owner = before.features.find((f) => f.id === featureId);
      if (owner?.kind !== FEATURE_KIND.Leaf) continue;
      const spots = new Set<string>();
      for (const id of referencedVertexIds(owner)) {
        const stop = wanted.get(id);
        // 番号が残っていれば、置いた角そのものが動いた年なので、元の位置に来た別の角は配らない。
        if (stop && compare(start, stop, calendar) === 0 && !snapshot.vertices.byId.has(id)) {
          spots.add(samePointKey(getVertex(before.vertices, id)!.coordinate));
        }
      }
      if (spots.size === 0) continue;
      for (const face of snapshot.features) {
        if (face.id !== featureId || face.kind !== FEATURE_KIND.Leaf) continue;
        for (const id of referencedVertexIds(face)) {
          if (placed.has(id)) continue;
          if (!spots.has(samePointKey(getVertex(snapshot.vertices, id)!.coordinate))) continue;
          const key = timePointKey(start);
          const group = groups.get(key) ?? { start, corners: new Map<VertexId, Set<FeatureId>>() };
          group.corners.set(id, (group.corners.get(id) ?? new Set()).add(featureId));
          groups.set(key, group);
        }
      }
    }
  }
  return groups.values();
}

/** 同じ年で共有を終える頂点をまとめて入れ、形と境のつながりを検査する。 */
function shareGroup(
  histories: readonly FeatureHistory[],
  positions: ReadonlyMap<VertexId, readonly Placement[]>,
  at: TimePoint,
  calendar: Calendar,
  mint: () => VertexId,
  exists: ExistsDuring,
  until: TimePoint | null,
  receives: (id: FeatureId) => boolean,
): readonly FeatureHistory[] {
  const { split, shared } = insertEverywhere(histories, positions, at, calendar, mint, exists, until, receives);
  if (shared.every((h, i) => h === histories[i])) return histories;
  if (!breaksCollinearRewrite(split, shared, calendar)) return shared;
  // 入れられない頂点だけを除く。半分ずつに分けて絞り、試す回数を抑える。
  if (positions.size === 1) return histories;
  const placed = [...positions];
  const half = Math.ceil(placed.length / 2);
  const first = shareGroup(histories, new Map(placed.slice(0, half)), at, calendar, mint, exists, until, receives);
  return shareGroup(first, new Map(placed.slice(half)), at, calendar, mint, exists, until, receives);
}

/** 地物の記録が効く期間 `[start, end)` のうち、その地物が存在する期間。 */
export type ExistsDuring = (feature: Feature, start: TimePoint, end: TimePoint | null) => readonly TimeInterval[];

/**
 * 記録 `histories` での {@link ExistsDuring}。面情報で、記録があっても存在しない年があるのは、
 * 直轄領と、上位領域と一緒に終わった地物だけ。
 */
export const existsDuring = (histories: readonly FeatureHistory[], calendar: Calendar): ExistsDuring => (feature, start, end) => {
  const whole = [{ start, end }];
  return isDirectDomainLeaf(feature) || hasEndWithChildren(histories)
    ? intersectIntervals(whole, existenceIntervals(existenceIndexOf(histories, calendar), feature.id), calendar)
    : whole;
};

/** 頂点の座標がある期間。`faces` は、その期間に存在して頂点を参照する面情報と、輪の上の両隣。 */
export interface Placement {
  readonly start: TimePoint;
  readonly end: TimePoint | null;
  readonly body: Vertex;
  readonly faces: readonly { readonly id: FeatureId; readonly directDomain: boolean; readonly neighbours: readonly Vertex[] }[];
}

/** 記録の順によらず、実際に面が頂点を持つ最も古い期間を選ぶ。 */
export function firstHeld(list: readonly Placement[], calendar: Calendar): Placement | undefined {
  let first: Placement | undefined;
  for (const p of list) {
    if (p.faces.length > 0 && (first === undefined || compare(p.start, first.start, calendar) < 0)) first = p;
  }
  return first;
}

/** 同じ位置のまま番号だけが替わる年を除き、位置が変わる年を古い順に返す。 */
export function positionChanges(
  base: WorldCoordinate,
  from: TimePoint,
  ordered: readonly { readonly start: TimePoint; readonly coordinate: WorldCoordinate }[],
  calendar: Calendar,
): readonly TimePoint[] {
  const changes: TimePoint[] = [];
  let point = base;
  for (const { start, coordinate } of ordered) {
    if (samePointAcrossSeam(point, coordinate) || compare(start, from, calendar) <= 0) continue;
    changes.push(start);
    point = coordinate;
  }
  return changes;
}

/** 同じ番号の座標の変化と、地図で動かして番号が替わるときの記録の両方を見る。 */
export function movementTimes(
  histories: readonly FeatureHistory[],
  positions: ReadonlyMap<VertexId, readonly Placement[]>,
  marks: readonly SnapMark[],
  at: TimePoint,
  calendar: Calendar,
): ReadonlyMap<VertexId, readonly TimePoint[]> {
  return movements(histories, positions, marks, at, calendar).changes;
}

function movements(
  histories: readonly FeatureHistory[],
  positions: ReadonlyMap<VertexId, readonly Placement[]>,
  marks: readonly SnapMark[],
  at: TimePoint,
  calendar: Calendar,
): { changes: ReadonlyMap<VertexId, readonly TimePoint[]>; tracks: ReadonlyMap<VertexId, VertexTrack> } {
  const changes = new Map<VertexId, readonly TimePoint[]>();
  const renamed = new Set(marks.filter((m) => positions.has(m.from) && compare(m.at, at, calendar) > 0).map((m) => m.from));
  const targets = new Map<VertexId, WorldCoordinate>();
  for (const [id, list] of positions) {
    const first = firstHeld(list, calendar);
    if (first === undefined) continue;
    const point = first.body.coordinate;
    const ordered = list.map(({ start, body }) => ({ start, coordinate: body.coordinate }))
      .sort((a, b) => compare(a.start, b.start, calendar));
    const from = compare(first.start, at, calendar) < 0 ? at : first.start;
    changes.set(id, positionChanges(point, from, ordered, calendar));
    if (renamed.has(id)) targets.set(id, point);
  }
  const tracks = vertexTracksAfter(histories, marks, targets, at, calendar);
  for (const [id, track] of tracks) {
    const moves = positionChanges(track.base, at, track.moves, calendar);
    changes.set(id, sortUniqueTimes([...changes.get(id)!, ...moves], calendar));
  }
  return { changes, tracks };
}

/** 頂点 `ids` の体がある期間（`at` より古い期間と、`until` 以降に始まる期間は除く）。 */
export function placementsOf(
  histories: readonly FeatureHistory[],
  ids: ReadonlySet<VertexId>,
  at: TimePoint,
  calendar: Calendar,
  exists: ExistsDuring,
  until: TimePoint | null = null,
): ReadonlyMap<VertexId, readonly Placement[]> {
  const out = new Map<VertexId, Placement[]>();
  for (const { series } of histories) {
    series.entries.forEach((entry, e) => {
      const { start } = entry;
      if (until !== null && compare(start, until, calendar) >= 0) return;
      const end = effectiveEnd(series.entries, e, calendar);
      if (end !== null && compare(end, at, calendar) <= 0) return;
      const { features, vertices } = entry.anchor.snapshot;
      const held = ids.size < vertices.byId.size
        ? [...ids].filter((id) => vertices.byId.has(id))
        : [...vertices.byId.keys()].filter((id) => ids.has(id));
      if (held.length === 0) return;
      const neighbours = new Map<VertexId, Map<LeafFeature, Vertex[]>>();
      const living = new Map<FeatureId, readonly TimeInterval[]>();
      for (const feature of features) {
        if (feature.kind !== FEATURE_KIND.Leaf) continue;
        for (const { vertexIds } of feature.shape.rings) {
          vertexIds.forEach((id, i) => {
            if (!ids.has(id)) return;
            if (!living.has(feature.id)) living.set(feature.id, exists(feature, start, end));
            const n = vertexIds.length;
            const beside = [vertexIds[(i + n - 1) % n]!, vertexIds[(i + 1) % n]!].flatMap((v) => getVertex(vertices, v) ?? []);
            const byFace = neighbours.get(id) ?? new Map<LeafFeature, Vertex[]>();
            byFace.set(feature, [...(byFace.get(feature) ?? []), ...beside]);
            neighbours.set(id, byFace);
          });
        }
      }
      for (const id of held) {
        const body = getVertex(vertices, id)!;
        const list = out.get(id) ?? [];
        // 頂点の座標は、どの地物も存在しない年の記録も含めて見る。1 つの頂点が、同じ年に 2 つの
        // 位置を持たないようにするため。
        list.push({ start, end, body, faces: [] });
        for (const [face, beside] of neighbours.get(id) ?? []) {
          for (const span of living.get(face.id)!) list.push({ ...span, body, faces: [{ id: face.id, directDomain: isDirectDomainLeaf(face), neighbours: beside }] });
        }
        out.set(id, list);
      }
    });
  }
  return out;
}

/** 緯度の順に並べた、頂点の位置。 */
export type Spots = readonly { readonly id: VertexId; readonly at: WorldCoordinate }[];

/** 面情報が引いている頂点の位置（極の点を除く）。 */
export const sortSpots = (placements: ReadonlyMap<VertexId, readonly Placement[]>): Spots =>
  sortedSpots([...placements].flatMap(([id, list]) => list.flatMap(({ body, faces }) =>
    faces.length === 0 || isPole(body.coordinate) ? [] : [{ id, at: body.coordinate }])));

/** 緯度の順に並べる。同じ頂点の同じ位置（歴史の錨の数だけある）は 1 つにまとめる。 */
export function sortedSpots(spots: Spots): Spots {
  const known = new Map<VertexId, WorldCoordinate[]>();
  return spots.filter(({ id, at }) => {
    const places = known.get(id);
    if (places === undefined) known.set(id, [at]);
    else if (places.some((p) => p.lon === at.lon && p.lat === at.lat)) return false;
    else places.push(at);
    return true;
  }).sort((a, b) => a.at.lat - b.at.lat);
}

/**
 * `spots` のうち、面情報 `feature` のどれかの辺のそばにある頂点。辺の途中かは
 * {@link borderEdgeUnder} で判定する。
 */
export function spotsNearEdges(feature: LeafFeature, store: VertexStore, spots: Spots): ReadonlySet<VertexId> {
  const near = new Set<VertexId>();
  for (const ring of feature.shape.rings) for (const id of edgesNearSpots(ring, store, spots).keys()) near.add(id);
  return near;
}

/** `spots` の頂点ごとの、輪 `ring` の、そばにある辺の番号（小さい順）。 */
export function edgesNearSpots({ vertexIds, circlingSide }: Ring, store: VertexStore, spots: Spots): ReadonlyMap<VertexId, readonly number[]> {
  const near = new Map<VertexId, number[]>();
  const anyLon = circlingSide !== undefined && vertexIds.length <= 2;
  let a = getVertex(store, vertexIds[0]!)?.coordinate;
  for (let i = 0; i < vertexIds.length; i += 1) {
    const b = getVertex(store, vertexIds[(i + 1) % vertexIds.length]!)?.coordinate;
    if (a !== undefined && b !== undefined) {
      const [minLat, maxLat] = [Math.min(a.lat, b.lat) - LAT_MARGIN_DEG, Math.max(a.lat, b.lat) + LAT_MARGIN_DEG];
      const bLon = anchorLonToRef(b.lon, a.lon);
      const reach = Math.abs(bLon - a.lon) / 2 + LAT_MARGIN_DEG;
      const middle = (a.lon + bLon) / 2;
      for (const k of spotsInBand(spots, minLat, maxLat, anyLon ? undefined : { middle, reach })) {
        if (!anyLon && Math.abs(wrapLonDeg(spots[k]!.at.lon - middle)) > reach) continue;
        const edges = near.get(spots[k]!.id);
        if (edges === undefined) near.set(spots[k]!.id, [i]);
        else if (edges.at(-1) !== i) edges.push(i);
      }
    }
    a = b;
  }
  return near;
}

/** 頂点がこれより少ない緯度の範囲は、経度で分けずに全部見る。 */
const FEW_SPOTS = 32;
/** 辺がこれより多くの経度の区分にわたるなら、区分に分けた表を使わない。 */
const FEW_LON_BINS = 8;
const lonBinOf = (lon: number): number => ((Math.floor(lon) % 360) + 360) % 360;
/** `spots` の番号を、経度 1 度ごとに分けた表（それぞれ緯度の順）。 */
const lonBinsCache = new WeakMap<Spots, ReadonlyMap<number, readonly number[]>>();

function lonBinsOf(spots: Spots): ReadonlyMap<number, readonly number[]> {
  const known = lonBinsCache.get(spots);
  if (known !== undefined) return known;
  const bins = new Map<number, number[]>();
  spots.forEach(({ at }, k) => {
    const bin = lonBinOf(at.lon);
    const list = bins.get(bin);
    if (list === undefined) bins.set(bin, [k]);
    else list.push(k);
  });
  lonBinsCache.set(spots, bins);
  return bins;
}

/**
 * 緯度 `minLat`〜`maxLat` の頂点の番号（小さい順）。同じ緯度に頂点が多いときは、`near` の経度から
 * 離れたものを大まかに除く。残りは、呼び出し側が経度で除く。
 */
function* spotsInBand(
  spots: Spots, minLat: number, maxLat: number, near: { readonly middle: number; readonly reach: number } | undefined,
): Generator<number, void, void> {
  const from = firstAtOrAbove(spots, minLat);
  const inBand = (k: number | undefined): k is number => k !== undefined && k < spots.length && spots[k]!.at.lat <= maxLat;
  if (near !== undefined && inBand(from + FEW_SPOTS)) {
    const west = Math.floor(near.middle - near.reach - LAT_MARGIN_DEG);
    const east = Math.floor(near.middle + near.reach + LAT_MARGIN_DEG);
    if (east - west < FEW_LON_BINS) {
      const bins = lonBinsOf(spots);
      const found: number[] = [];
      for (let lon = west; lon <= east; lon += 1) {
        const bin = bins.get(lonBinOf(lon)) ?? [];
        for (let j = firstIndex(bin.length, (i) => bin[i]! >= from); inBand(bin[j]); j += 1) found.push(bin[j]!);
      }
      yield* found.sort((a, b) => a - b);
      return;
    }
  }
  for (let k = from; inBand(k); k += 1) yield k;
}

/**
 * 0〜`length` のうち、`reached` が真になる最初の番号。真になった後は、ずっと真であること。
 * 無ければ `length`。
 */
function firstIndex(length: number, reached: (i: number) => boolean): number {
  let [lo, hi] = [0, length];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (reached(mid)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

const firstAtOrAbove = (spots: Spots, lat: number): number => firstIndex(spots.length, (i) => spots[i]!.at.lat >= lat);

/**
 * 頂点 `v` が途中に乗る、輪 `ring` の辺の番号（無ければ -1）。2 本の辺に乗るなら、`v` の両隣
 * `neighbours` への辺が沿うほうを選ぶ。極の線は境ではないので除く。`among` は
 * {@link midEdgeIndexOnRing} と同じ。
 */
export function borderEdgeUnder(
  v: Vertex, neighbours: readonly Vertex[], ring: Ring, store: VertexStore, among?: readonly number[], exactContact = false,
): number {
  const edgeOf = (i: number) => ({
    start: getVertex(store, ring.vertexIds[i]!)!,
    end: getVertex(store, ring.vertexIds[(i + 1) % ring.vertexIds.length]!)!,
    way: wayOfShortRingEdge(ring, i, store),
  });
  const usable = (i: number): boolean => {
    const { start, end } = edgeOf(i);
    if (isPoleLineEdge(start.coordinate, end.coordinate) || almostSameSpot(v, start) || almostSameSpot(v, end)) return false;
    // 極に触れる辺は、経線に沿う。経線から少しでも外れた点を入れると、
    // 極の頂点の経度がそろわなくなる。
    const foot = isPole(start.coordinate) ? end : isPole(end.coordinate) ? start : undefined;
    return foot === undefined || wrapLonDeg(foot.coordinate.lon - v.coordinate.lon) === 0;
  };
  const along = midEdgeIndexOnRing(v.coordinate, ring, store, (i) => usable(i) && runsAlongEdge(v, neighbours, edgeOf(i)), among);
  if (along >= 0) return along;
  // 直轄領と 1 点だけで接する角は、直轄領を作るときと同じく辺を曲げずに入る場合に限る。
  return midEdgeIndexOnRing(v.coordinate, ring, store, (i) => {
    if (!usable(i)) return false;
    if (!exactContact) return true;
    const { start, end } = edgeOf(i);
    return isStrictEdgeSubdivision(start.coordinate, end.coordinate, [v.coordinate]);
  }, among);
}

/** 境の途中へ入れる頂点と、それを引く面情報の輪の上の両隣。 */
export interface MidEdgeVertex { readonly body: Vertex; readonly neighbours: readonly Vertex[]; readonly exactContact?: boolean }

/**
 * 頂点 `added` を、面情報 `faceId` の辺の途中へまとめて入れたもの。結果は 1 つずつ入れるのと
 * 同じで、頂点の数だけ輪をたどり直さない。`takes` は、同じ辺を持つときに一緒に入れる地物。
 *
 * まとめると結果が変わりうるとき（すぐそばに並ぶ頂点・1〜2 点で世界を一周する輪・2 本の輪に乗る
 * 頂点）は `undefined` を返し、呼び手が 1 つずつ入れる。
 */
export function insertTogether(
  snap: AnchorSnapshot,
  faceId: FeatureId,
  added: readonly MidEdgeVertex[],
  takes: (feature: Feature) => boolean,
): { readonly snap: AnchorSnapshot; readonly inserted: ReadonlySet<VertexId> } | undefined {
  const face = snap.features.find((f) => f.id === faceId) as LeafFeature;
  const spots = added.map(({ body }) => ({ id: body.id, at: body.coordinate })).sort((a, b) => a.at.lat - b.at.lat);
  const inserted = new Set<VertexId>();
  const groups: { readonly a: VertexId; readonly b: VertexId; readonly bodies: Vertex[] }[] = [];
  for (const ring of face.shape.rings) {
    if (isShortRing(ring)) return undefined;
    const near = edgesNearSpots(ring, snap.vertices, spots);
    const byEdge = new Map<number, Vertex[]>();
    for (const { body, neighbours, exactContact } of added) {
      const among = near.get(body.id);
      const i = among === undefined ? -1 : borderEdgeUnder(body, neighbours, ring, snap.vertices, among, exactContact);
      if (i < 0) continue;
      if (inserted.has(body.id)) return undefined;
      inserted.add(body.id);
      const bodies = byEdge.get(i);
      if (bodies === undefined) byEdge.set(i, [body]);
      else bodies.push(body);
    }
    for (const [i, bodies] of byEdge) {
      const [a, b] = [ring.vertexIds[i]!, ring.vertexIds[(i + 1) % ring.vertexIds.length]!];
      const from = getVertex(snap.vertices, a)!.coordinate;
      const ordered = bodies.map((v) => [squaredDistance(from, v.coordinate), v] as const).sort((x, y) => x[0] - y[0]).map(([, v]) => v);
      if (ordered.some((v, k) => k > 0 && almostSameSpot(v, ordered[k - 1]!))) return undefined;
      groups.push({ a, b, bodies: ordered });
    }
  }
  let next = snap;
  for (const { a, b, bodies } of groups) {
    next = insertSeamsIntoSnapshot(
      next, { a: new Set([a]), b: new Set([b]) }, new Set(bodies.map((v) => v.id)),
      bodies.map((vertex) => ({ vertex, coordinate: vertex.coordinate })), takes, { skipListsCitingMarks: true },
    );
  }
  return { snap: next, inserted };
}

const isArea = (feature: Feature): boolean => feature.kind === FEATURE_KIND.Leaf;

/** 途中で長い辺を分割すると、次に入る角の位置に別の頂点を作ってしまう。輪ごとに一度だけ分割する。 */
function insertOnShortRing(
  snap: AnchorSnapshot, face: LeafFeature, ring: Ring, entering: readonly MidEdgeVertex[],
  splitId: (point: WorldCoordinate) => VertexId,
): { snap: AnchorSnapshot; inserted: VertexId[] } {
  const byEdge = new Map<number, Vertex[]>();
  const inserted: VertexId[] = [];
  for (const { body, neighbours } of entering) {
    if (ring.vertexIds.includes(body.id)) continue;
    const index = borderEdgeUnder(body, neighbours, ring, snap.vertices);
    if (index < 0) continue;
    const list = byEdge.get(index) ?? [];
    list.push(body);
    byEdge.set(index, list);
    inserted.push(body.id);
  }
  if (!inserted.length) return { snap, inserted };
  const ordered = addToShortRing(ring, snap.vertices, byEdge, splitId);
  const updated = withRingVertexIds(ring, ordered.map((v) => v.id));
  const shape = createShape(face.shape.rings.map((r) => r === ring ? updated : r));
  const features = snap.features.map((f) => f === face ? withLeafShape(face, shape) : f);
  const added = ordered.filter((v) => !snap.vertices.byId.has(v.id));
  const vertices = createVertexStore([...snap.vertices.byId.values(), ...added]);
  return { snap: createAnchorSnapshot(features, vertices), inserted };
}

/**
 * `at` より前から続く歴史の錨を、形を変えずに `at` で分けた系列。`at` にすでに歴史の錨があるか、
 * 地物が存在しなければ、同じ系列を返す。
 */
export function splitAt(history: FeatureHistory, at: TimePoint, calendar: Calendar): FeatureHistory {
  const series = splitSeriesAt(history.series, history.featureId, at, calendar, 'borderVertexShared');
  return series === history.series ? history : { featureId: history.featureId, series };
}

/** 期間 `span` の中に、`held` のどれにも入らない年があるか。 */
export function outlasts(span: TimeInterval, held: readonly TimeInterval[], calendar: Calendar): boolean {
  const covers = (t: TimePoint): boolean =>
    held.some((h) => compare(h.start, t, calendar) <= 0 && (h.end === null || compare(t, h.end, calendar) < 0));
  const within = (t: TimePoint | null): boolean =>
    t !== null && compare(t, span.start, calendar) > 0 && (span.end === null || compare(t, span.end, calendar) < 0);
  return !covers(span.start) || held.some(({ end }) => within(end) && !covers(end!));
}

/**
 * `at` の年から頂点を入れられるように、形を変えずに歴史の錨を分けた系列。
 * その年に存在しなければ、存在し始める年で分ける。記録だけがあって存在しない年には、頂点も歴史の
 * 錨も入れない。
 */
function splitForReceiving(history: FeatureHistory, at: TimePoint, calendar: Calendar, exists: ExistsDuring): FeatureHistory {
  const { entries } = history.series;
  return entries.reduce((parted, { start, anchor }, e) => {
    const end = effectiveEnd(entries, e, calendar);
    if (end !== null && compare(end, at, calendar) <= 0) return parted;
    const from = compare(start, at, calendar) < 0 ? at : start;
    const first = sortUniqueTimes(anchor.snapshot.features.filter(isArea).flatMap((f) => exists(f, from, end).map((span) => span.start)), calendar)[0];
    return first === undefined ? parted : splitAt(parted, first, calendar);
  }, history);
}

/**
 * 検査をせずに全部へ入れた記録 `shared` と、入れる前の記録 `split`。`split` は、歴史の錨の分け
 * 方を `shared` に合わせてある。何も入らなかった系列は、どちらも元のまま。
 */
function insertEverywhere(
  histories: readonly FeatureHistory[],
  initial: ReadonlyMap<VertexId, readonly Placement[]>,
  at: TimePoint,
  calendar: Calendar,
  mint: () => VertexId,
  exists: ExistsDuring,
  until: TimePoint | null,
  receives: (id: FeatureId) => boolean,
): { readonly split: readonly FeatureHistory[]; readonly shared: readonly FeatureHistory[] } {
  const split = [...histories];
  const shared = [...histories];
  let splits: Map<string, VertexId> | undefined;
  const splitId = (point: WorldCoordinate): VertexId => {
    splits ??= new Map(unmovingVerticesAt(shared, at, calendar));
    const key = samePointKey(point);
    const id = splits.get(key) ?? mint();
    splits.set(key, id);
    return id;
  };
  let placements = initial;
  while (placements.size > 0) {
    const region = new BoxBuilder();
    const spots = sortSpots(placements);
    for (const spot of spots) region.add(spot.at);
    const box = region.box();
    if (box === undefined) break;
    /** 次の回に配る頂点: 一周の輪を割った点と、以前は参照する面の無かった年まで入った頂点。 */
    const next = new Set<VertexId>();
    /** ほかの面情報へ入れた頂点と、その歴史の錨の期間。 */
    const given = new Map<VertexId, { readonly start: TimePoint; readonly end: TimePoint | null }[]>();
    for (const toOwnRings of [false, true]) {
      if (toOwnRings && given.size === 0) break;
      histories.forEach((original, h) => {
        if (placements === initial && !toOwnRings && !receives(original.featureId)) return;
        if (!nearRegion(shared[h]!, box)) return;
        // 編集が止まる年に元の位置へ戻る頂点も、その年の手前までは入れる。位置も、その期間だけで
        // 比べる。
        const receiver = shared[h] === original ? splitForReceiving(original, at, calendar, exists) : shared[h]!;
        const parted = until === null ? receiver : splitAt(receiver, until, calendar);
        parted.series.entries.forEach((entry, e) => {
          if (compare(entry.start, at, calendar) < 0 || (until !== null && compare(entry.start, until, calendar) >= 0)) return;
          const end = effectiveEnd(parted.series.entries, e, calendar);
          const during = (span: { readonly start: TimePoint; readonly end: TimePoint | null }): boolean =>
            intervalsOverlap(entry.start, end, span.start, span.end, calendar);
          let snap = entry.anchor.snapshot;
          for (const face of entry.anchor.snapshot.features.filter(isArea)) {
            const faceId = face.id;
            const living = exists(face, entry.start, end);
            if (living[0] === undefined || compare(living[0].start, entry.start, calendar) !== 0) continue;
            const faceIn = (s: AnchorSnapshot): LeafFeature => s.features.find((f) => f.id === faceId) as LeafFeature;
            const cited = new Set(referencedVertexIds(faceIn(snap)));
            const entering = [...spotsNearEdges(faceIn(snap), snap.vertices, spots)].flatMap((id): MidEdgeVertex[] => {
              if (cited.has(id) !== toOwnRings || (toOwnRings && given.get(id)?.some(during) !== true)) return [];
              const here = placements.get(id)!.filter(during);
              const body = here.find((p) => p.faces.length > 0 && overlapsAny(p.start, p.end, living, calendar))?.body;
              if (body === undefined || !here.every((p) => samePointAcrossSeam(p.body.coordinate, body.coordinate))) return [];
              return [{ body, neighbours: here.flatMap((p) => p.faces.flatMap((f) => f.neighbours)) }];
            });
            const together = entering.length < 2 ? undefined : insertTogether(snap, faceId, entering, isArea);
            if (together !== undefined) {
              snap = together.snap;
              if (!toOwnRings) for (const id of together.inserted) given.set(id, [...(given.get(id) ?? []), { start: entry.start, end }]);
              continue;
            }
            for (let r = 0; r < faceIn(snap).shape.rings.length; r += 1) {
              const originalRing = faceIn(snap).shape.rings[r]!;
              if (isShortRing(originalRing)) {
                const batch = insertOnShortRing(snap, faceIn(snap), originalRing, entering, splitId);
                snap = batch.snap;
                if (!toOwnRings) for (const id of batch.inserted) given.set(id, [...(given.get(id) ?? []), { start: entry.start, end }]);
                continue;
              }
              for (const { body, neighbours } of entering) {
                const { id } = body;
                const ring = faceIn(snap).shape.rings[r]!;
                const i = borderEdgeUnder(body, neighbours, ring, snap.vertices);
                if (i < 0) continue;
                const edge = {
                  a: new Set([ring.vertexIds[i]!]),
                  b: new Set([ring.vertexIds[(i + 1) % ring.vertexIds.length]!]),
                };
                const inserted = insertSeamsIntoSnapshot(
                  snap, edge, new Set([id]), [{ vertex: body, coordinate: body.coordinate }], isArea, { skipListsCitingMarks: true },
                );
                if (inserted === snap) continue;
                snap = inserted;
                if (!toOwnRings) given.set(id, [...(given.get(id) ?? []), { start: entry.start, end }]);
              }
            }
            for (const id of referencedVertexIds(faceIn(snap))) if (!cited.has(id) && !placements.has(id)) next.add(id);
          }
          if (snap === entry.anchor.snapshot) return;
          if (shared[h] === original) split[h] = shared[h] = parted;
          const entries = shared[h]!.series.entries.map((old, k) =>
            k === e ? withEntrySnapshot(old, createAnchorSnapshot(snap.features, snap.vertices)) : old);
          shared[h] = { featureId: original.featureId, series: { entries } };
        });
      });
    }
    for (const [id, spans] of given) {
      const held = placements.get(id)!.filter((p) => p.faces.length > 0);
      if (spans.some((span) => outlasts(span, held, calendar))) next.add(id);
    }
    if (next.size === 0) break;
    placements = placementsOf(shared, next, at, calendar, exists);
  }
  // 分けた所に頂点が入らなかったら、分けない。
  histories.forEach((original, h) => {
    if (split[h] === original) return;
    const parted = split[h]!.series.entries;
    const starts = new Set(original.series.entries.map(({ start }) => start));
    const idle = new Set(parted.flatMap((x, k) => (!starts.has(x.start) && shared[h]!.series.entries[k] === x ? [k] : [])));
    // 止まる年の記録は、直前の区間へ頂点を入れたときだけ残す。
    if (until !== null) {
      const stop = parted.findIndex((entry) => compare(entry.start, until, calendar) === 0);
      if (stop > 0 && shared[h]!.series.entries[stop - 1] !== parted[stop - 1]) idle.delete(stop);
    }
    if (idle.size === 0) return;
    const without = (entries: FeatureHistory['series']['entries']): FeatureHistory => ({
      featureId: original.featureId,
      series: { entries: entries.flatMap((x, k) => (idle.has(k) ? [] : [idle.has(k + 1) ? original.series.entries.find(({ start }) => start === x.start)! : x])) },
    });
    const kept = without(parted);
    shared[h] = without(shared[h]!.series.entries);
    split[h] = kept.series.entries.length === original.series.entries.length ? original : kept;
  });
  return { split, shared };
}
