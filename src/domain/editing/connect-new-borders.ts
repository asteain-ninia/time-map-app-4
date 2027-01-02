// 確定で新しくできた境を、両側の面が同じ頂点で持つようにする（要件定義書 §4.7 の原則 8）。
//
// 片方だけが持つ頂点は、次のように入れる。
//
// - 利用者が描いた頂点: 隣にも、描いた年から入れる（`share-on-borders.ts`）。
// - 重なりの解決で面に付いた角: 位置が変わらなければ、錨を増やさずに入れる
//   （{@link shareResolvedCorners}）。
// - 隣が前から持っている頂点: 新しい境を持つ面に、隣がその頂点を持つ年から入れる
//   （{@link followHoldersByYear}）。先に面を描いてから隣の頂点を追加・削除したのと同じ記録になる。
//
// 確定の前からあった、つながっていない境には触らない。

import { overlapsAny, type TimeInterval } from '../affiliation/series-intervals';
import { createAnchorSnapshot, type AnchorSnapshot } from '../anchor';
import { timePointKey } from '../anchor-id';
import { applyPastEdit, effectiveEnd, resolveAt, withEntrySnapshot } from '../anchor-series';
import { FEATURE_KIND, pruneVertexStore, referencedVertexIds, withLeafShape, type Feature, type LeafFeature } from '../feature';
import { samePointAcrossSeam, samePointKey } from '../geo/seam';
import { isStrictEdgeSubdivision } from '../geo/strict-edge-subdivision';
import type { FeatureId, VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { createShape, withRingVertexIds } from '../ring';
import type { SnapMark } from '../snap-mark';
import type { Calendar } from '../time/calendar';
import { compare, intervalsOverlap, sortUniqueTimes } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { getVertex, type Vertex, type VertexStore } from '../vertex';
import { midEdgeIndexOnRing } from '../promotion/mid-edge-contact';
import { isPoleLineEdge } from '../world-ring/pole-corner';
import { anchorFor } from './anchor-write';
import { wayOfShortRingEdge } from './edge-way';
import { BoxBuilder, nearRegion } from './rewrite-breaks';
import {
  borderEdgeUnder, edgesNearSpots, firstHeld, insertTogether, movementTimes, outlasts, placementsOf, shareOnBorders, sortedSpots, sortSpots, splitAt, spotsNearEdges,
  type ExistsDuring, type MidEdgeVertex, type Placement,
} from './share-on-borders';
import { insertExactAreaVertex, insertVertexIntoAreaEdge } from './shared-edge-insert';
import { almostSameSpot, breaksCollinearRewrite, insertSeamsIntoSnapshot, roleInRing } from './shape-neutral-vertex';

const isArea = (feature: Feature): feature is LeafFeature => feature.kind === FEATURE_KIND.Leaf;
const faceIn = (snap: AnchorSnapshot, id: FeatureId): LeafFeature | undefined =>
  snap.features.filter(isArea).find((f) => f.id === id);

/** 記録のどこかで面情報が引く頂点。 */
export function citedAnywhere(histories: readonly FeatureHistory[]): ReadonlySet<VertexId> {
  const out = new Set<VertexId>();
  for (const { series } of histories) {
    for (const { anchor } of series.entries) {
      for (const f of anchor.snapshot.features) if (isArea(f)) for (const id of referencedVertexIds(f)) out.add(id);
    }
  }
  return out;
}

/**
 * 面 `faceId` が、どれかの年に、頂点 `drawn` と同じ位置で持つ頂点。描いた角は、重なりの解決で
 * 隣の頂点に替わっていることがあるので、位置で探す。
 */
export function vertexIdsAtSpots(histories: readonly FeatureHistory[], faceId: FeatureId, drawn: readonly Vertex[]): ReadonlySet<VertexId> {
  const spots = new Set(drawn.map((v) => samePointKey(v.coordinate)));
  const out = new Set<VertexId>();
  for (const { anchor } of histories.find((h) => h.featureId === faceId)?.series.entries ?? []) {
    for (const v of anchor.snapshot.vertices.byId.values()) if (spots.has(samePointKey(v.coordinate))) out.add(v.id);
  }
  return out;
}

/** `before` では引いていず `after` で引く頂点と、それを引く面の表。 */
export function newlyCited(before: readonly FeatureHistory[], after: readonly FeatureHistory[]): ReadonlyMap<VertexId, ReadonlySet<FeatureId>> {
  const old = new Map(before.map((h) => [h.featureId, h] as const));
  const out = new Map<VertexId, Set<FeatureId>>();
  for (const history of after) {
    const was = old.get(history.featureId);
    if (was === history) continue;
    const known = citedAnywhere(was === undefined ? [] : [was]);
    for (const id of citedAnywhere([history])) if (!known.has(id)) out.set(id, (out.get(id) ?? new Set()).add(history.featureId));
  }
  return out;
}

/** 切り口は、端から数目盛りでも、辺を正確に分けるなら別の頂点として残す。 */
function cutEdgeUnder(face: LeafFeature, store: VertexStore, body: Vertex, neighbours: readonly Vertex[]) {
  for (const ring of face.shape.rings) {
    const ids = ring.vertexIds;
    const close = midEdgeIndexOnRing(body.coordinate, ring, store, (i) => {
      const a = getVertex(store, ids[i]!)!;
      const b = getVertex(store, ids[(i + 1) % ids.length]!)!;
      return (almostSameSpot(body, a) || almostSameSpot(body, b)) && !isPoleLineEdge(a.coordinate, b.coordinate) &&
        isStrictEdgeSubdivision(a.coordinate, b.coordinate, [body.coordinate]);
    });
    const i = close >= 0 ? close : borderEdgeUnder(body, neighbours, ring, store);
    if (i >= 0) return {
      exactOnly: close >= 0,
      startVertexId: ids[i]!,
      endVertexId: ids[(i + 1) % ids.length]!,
      way: wayOfShortRingEdge(ring, i, store),
    };
  }
  return undefined;
}

/**
 * 重なりの解決で面に付いた頂点 `corners`（{@link newlyCited}）が、別の面の境の途中にあれば、
 * そこにも入れる。その境を持つ全部の錨に、錨を増やさずに入れる。位置が変わる頂点は、
 * 動く年まで入れる。
 */
export function* shareResolvedCorners(
  histories: readonly FeatureHistory[],
  corners: ReadonlyMap<VertexId, ReadonlySet<FeatureId>>,
  at: TimePoint,
  calendar: Calendar,
  mint: () => VertexId,
  exists: ExistsDuring,
  marks: readonly SnapMark[] = [],
): Generator<void, readonly FeatureHistory[], void> {
  let work = histories;
  const placements = new Map<VertexId, readonly Placement[]>();
  const moving = new Map<string, { from: TimePoint; corners: Map<VertexId, ReadonlySet<FeatureId>> }>();
  const positions = placementsOf(histories, new Set(corners.keys()), at, calendar, exists);
  const moves = movementTimes(histories, positions, marks, at, calendar);
  for (const [id, list] of positions) {
    const added = list.map((p) => ({ ...p, faces: p.faces.filter((f) => corners.get(id)!.has(f.id)) }));
    const first = firstHeld(added, calendar);
    if (first === undefined) continue;
    if (moves.get(id)?.length === 0 && list.every((p) => samePointAcrossSeam(p.body.coordinate, first.body.coordinate))) {
      placements.set(id, added);
    } else {
      const from = compare(first.start, at, calendar) > 0 ? first.start : at;
      const key = timePointKey(from);
      const group = moving.get(key) ?? { from, corners: new Map<VertexId, ReadonlySet<FeatureId>>() };
      group.corners.set(id, corners.get(id)!);
      moving.set(key, group);
    }
  }
  for (const group of moving.values()) {
    work = yield* shareOnBorders(work, group.corners, group.from, calendar, mint, exists, null, marks);
  }
  const spots = sortSpots(placements);
  const region = new BoxBuilder();
  for (const spot of spots) region.add(spot.at);
  const box = region.box();
  if (box === undefined) return work;
  work.forEach((history, h) => {
    if (!nearRegion(history, box)) return;
    for (let e = 0; e < work[h]!.series.entries.length; e += 1) {
      const entryOf = () => work[h]!.series.entries[e]!;
      const end = effectiveEnd(work[h]!.series.entries, e, calendar);
      for (const receiver of entryOf().anchor.snapshot.features.filter(isArea)) {
        const faceId = receiver.id;
        const living = exists(receiver, entryOf().start, end);
        const first = entryOf().anchor.snapshot;
        let face = faceIn(first, faceId)!;
        let cited = new Set(referencedVertexIds(face));
        // 切り口を全部引いている面（削った面など）には、入れるものが無い。
        if (spots.every(({ id }) => cited.has(id))) continue;
        for (const id of spotsNearEdges(face, first.vertices, spots)) {
          if (cited.has(id)) continue;
          for (const held of placements.get(id)!) {
            if (held.faces.length === 0 || !overlapsAny(held.start, held.end, living, calendar)) continue;
            const { vertices } = entryOf().anchor.snapshot;
            const edge = cutEdgeUnder(face, vertices, held.body, held.faces.flatMap((f) => f.neighbours));
            if (edge === undefined) continue;
            const when = [at, held.start, entryOf().start].reduce((a, b) => (compare(a, b, calendar) >= 0 ? a : b));
            const next = edge.exactOnly
              ? insertExactAreaVertex(work, edge, held.body, when, calendar)
              : insertVertexIntoAreaEdge(work, edge, held.body, when, calendar, undefined, mint);
            if (next.every((x, k) => x === work[k])) continue;
            // 辺がまっすぐな年だけに入れ、壊れる場合は入れない。
            const parted = work.map((x, k) => (next[k] === x ? x : partedLike(x, next[k]!, calendar)));
            if (breaksCollinearRewrite(parted, next, calendar)) continue;
            work = next;
            face = faceIn(entryOf().anchor.snapshot, faceId)!;
            cited = new Set(referencedVertexIds(face));
            if (cited.has(id)) break;
          }
        }
      }
    }
  });
  return work;
}

/** 履歴 `history` を、`like` の錨の並びに合わせて、形を変えずに分ける。 */
const partedLike = (history: FeatureHistory, like: FeatureHistory, calendar: Calendar): FeatureHistory =>
  like.series.entries.reduce((h, { start }) => splitAt(h, start, calendar), history);

/** 面情報の歴史の錨 1 つの中で、頂点の出入りの組が同じ区間と、その写し。 */
interface Stretch { readonly start: TimePoint; readonly snapshot: AnchorSnapshot }

/**
 * 面 `faceId` の境の途中にある隣の頂点を、隣がその頂点を持つ年から入れる（`at` の年から）。
 * 隣が錨の途中の年から持つなら、その年で `faceId` の錨を分ける。
 *
 * 外すのは、頂点が動く年か、同じ境をその頂点なしで持つ面がある年から。隣が終わって
 * 相手がいなくなっただけなら、残して錨を分けない。分けると、その後の編集が分けた年より先へ
 * 届かなくなる。
 *
 * 面の歴史の錨ごとに区切る。隣にも歴史の錨が多いと、全体では数秒かかるため。
 *
 * `droppable` は、確定で `faceId` に入れてあった隣の頂点。確定の前（`before`）から途中に
 * 乗っていた頂点は入れない。
 */
export function* followHoldersByYear(
  before: readonly FeatureHistory[],
  histories: readonly FeatureHistory[],
  faceId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
  exists: ExistsDuring,
  { droppable = new Set(), marks = [], withheld }: {
    readonly droppable?: ReadonlySet<VertexId>;
    readonly marks?: readonly SnapMark[] | undefined;
    /** 削り直しで輪の折り返しを防ぐために戻さなかった頂点。 */
    readonly withheld?: ReadonlySet<VertexId> | undefined;
  } = {},
): Generator<void, readonly FeatureHistory[], void> {
  const h = histories.findIndex((x) => x.featureId === faceId);
  const history = histories[h];
  if (history === undefined) return histories;
  const old = before.find((x) => x.featureId === faceId);
  let work = histories;
  const spans = history.series.entries.map(({ start }, e) => ({ start, end: effectiveEnd(history.series.entries, e, calendar) }));
  for (const span of spans) {
    if (compare(span.start, at, calendar) < 0) continue;
    yield;
    const entry = resolveAt(work[h]!.series, span.start, calendar);
    if (entry.kind !== 'present') continue;
    const snap = entry.entry.anchor.snapshot;
    const face = faceIn(snap, faceId);
    if (face === undefined || exists(face, span.start, span.end).length === 0) continue;
    const held = neighboursOnBorder(work, h, face, snap, span, droppable, calendar, exists, withheld);
    if (held.size === 0) continue;
    const open = openBorders(work, h, held, snap, span, calendar, exists);
    const moves = movementTimes(work, held, marks, span.start, calendar);
    const changes = [...moves.values()].flat();
    const times = sortUniqueTimes([span.start, ...changes, ...[...held.values(), ...open.values()].flat().flatMap((p) => [p.start, ...(p.end === null ? [] : [p.end])])], calendar)
      .filter((t) => compare(t, span.start, calendar) >= 0 && (span.end === null || compare(t, span.end, calendar) < 0));
    const write = (ids: ReadonlySet<VertexId>): readonly FeatureHistory[] => {
      const stretches: Stretch[] = [];
      let last: ReadonlyMap<VertexId, readonly Placement[]> | undefined;
      for (const [i, t] of times.entries()) {
        // 対象が存在しない年には足さない。区間の途中から存在するなら、その年から足す。
        const from = exists(face, t, times[i + 1] ?? span.end)[0]?.start;
        if (stretches.length === 0 && (from === undefined || compare(from, span.start, calendar) > 0)) stretches.push({ start: span.start, snapshot: snap });
        if (from === undefined) continue;
        const before = last;
        const shared = sharedAt(i, ids, before);
        last = shared;
        if (before !== undefined && before.size === shared.size && [...shared].every(([id, list]) => {
          const previous = before.get(id);
          return previous !== undefined && spotOf(id, previous) === spotOf(id, list);
        })) continue;
        const snapshot = withNeighbours(shared, ids);
        if (stretches.length === 0 || !sameVertices(stretches.at(-1)!.snapshot, snapshot, faceId)) stretches.push({ start: from, snapshot });
      }
      if (stretches.length === 1 && sameVertices(stretches[0]!.snapshot, snap, faceId)) return work;
      let series = work[h]!.series;
      for (const { start, snapshot } of stretches) {
        series = compare(start, span.start, calendar) === 0
          ? { entries: series.entries.map((x) => (x.start === entry.entry.start ? withEntrySnapshot(x, snapshot) : x)) }
          : applyPastEdit(series, start, () => anchorFor(snapshot.features, snapshot.vertices, faceId, start), calendar, 'borderVertexShared');
      }
      return work.map((x, k) => (k === h ? { featureId: faceId, series } : x));
    };
    const cited = new Set(referencedVertexIds(face));
    // 期間は、`times` の何番目から何番目の手前までかで持つ。時刻の比較が確定の時間の大半を
    // 占めるため。
    const indexOf = (time: TimePoint): number => {
      let [lo, hi] = [0, times.length];
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (compare(times[mid]!, time, calendar) < 0) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    const indexed = <P extends TimeInterval>(p: P) => ({ p, from: indexOf(p.start), to: p.end === null ? times.length : indexOf(p.end) });
    const spots = new Map<Vertex, string>();
    const spotOf = (id: VertexId, list: readonly Placement[]): string => {
      const body = list.find((p) => p.faces.length > 0)?.body ?? snap.vertices.byId.get(id)!;
      const spot = spots.get(body) ?? samePointKey(body.coordinate);
      spots.set(body, spot);
      return spot;
    };
    const heldAt = new Map([...held].map(([id, list]) => [id, list.map(indexed)] as const));
    const movedAt = new Map([...moves].map(([id, times]) => [id, new Set(times.map(indexOf))] as const));
    const openAt = new Map([...open].map(([id, list]) => [id, list.map(indexed)] as const));
    /** `times` の `i` 番目の年に持つ隣の頂点と、その期間。`carried` は、すぐ前の区間で持つ頂点。 */
    const sharedAt = (i: number, ids: ReadonlySet<VertexId>, carried: ReadonlyMap<VertexId, readonly Placement[]> | undefined): ReadonlyMap<VertexId, readonly Placement[]> => {
      const covers = (x: { readonly from: number; readonly to: number }): boolean => x.from <= i && i < x.to;
      const out = new Map<VertexId, readonly Placement[]>();
      /** 位置ごとの、この年に隣が持つ頂点と、相手の居なくなった頂点。 */
      const holding = new Map<string, readonly VertexId[]>();
      const left: (readonly [VertexId, string])[] = [];
      for (const id of ids) {
        const here = heldAt.get(id)!.filter(covers).map(({ p }) => p);
        const shared = here.some((p) => p.faces.length > 0);
        // 位置が変わったら、元の位置を持ち越さず、移った位置で入れ直す。
        if (!shared && (!(carried ?? cited).has(id) || movedAt.get(id)?.has(i))) continue;
        // 相手が存在しなくなった年は、直前の区間で共有した位置で、別の隣の辺に乗るかを調べる。
        const last = shared ? undefined : carried?.get(id)?.find((p) => p.faces.length > 0);
        const list = last === undefined ? here : [...here, last];
        const spot = spotOf(id, list);
        if (!shared && openAt.get(id)?.some((x) => covers(x) && x.p.spot === spot)) continue;
        if (shared && cited.has(id) && droppable.has(id) && spot !== samePointKey(snap.vertices.byId.get(id)!.coordinate)) continue;
        if (!cited.has(id)) {
          const body = list.find((p) => p.faces.length > 0)?.body;
          if (body === undefined || !list.every((p) => samePointAcrossSeam(p.body.coordinate, body.coordinate))) continue;
          if (wasLooseAt(old, body, times[i]!, calendar)) continue;
        }
        out.set(id, list);
        if (shared) holding.set(spot, [...(holding.get(spot) ?? []), id]);
        else if (!cited.has(id)) left.push([id, spot]);
      }
      // 隣が同じ位置に別の番号の頂点を持つ年からは、その頂点を使う。同じ年に両方を持っていたなら、
      // 別々の頂点なので替えない。
      const held = (id: VertexId) => heldAt.get(id)!.filter(({ p }) => p.faces.length > 0);
      for (const [id, spot] of left) {
        const others = holding.get(spot) ?? [];
        if (others.length === 1 && !held(id).some((x) => held(others[0]!).some((y) => x.from < y.to && y.from < x.to))) out.delete(id);
      }
      return out;
    };
    const withNeighbours = (shared: ReadonlyMap<VertexId, readonly Placement[]>, ids: ReadonlySet<VertexId>): AnchorSnapshot => {
      let next = snap;
      const entering: MidEdgeVertex[] = [];
      for (const id of ids) {
        const here = shared.get(id);
        if (here === undefined && cited.has(id) && droppable.has(id)) next = withoutCollinear(next, faceId, id);
        if (here === undefined || cited.has(id)) continue;
        const faces = here.flatMap((p) => p.faces);
        entering.push({
          body: here.find((p) => p.faces.length > 0)!.body,
          neighbours: faces.flatMap((f) => f.neighbours),
          exactContact: faces.some((f) => f.directDomain),
        });
      }
      const enter = (from: AnchorSnapshot, list: readonly MidEdgeVertex[]): AnchorSnapshot =>
        (list.length < 2 ? undefined : insertTogether(from, faceId, list, (f) => f.id === faceId))?.snap ??
        list.reduce((s, v) => insertInto(s, faceId, v), from);
      let done = enter(next, entering);
      // 頂点が入ると、辺が目盛りの分だけ折れて、直轄領の角がちょうど乗ることがある。
      // 入るものが無くなるまで調べ直す。
      for (let before = next; done !== before;) {
        const inside = referencedVertexIds(faceIn(done, faceId)!);
        const rest = entering.filter((v) => v.exactContact === true && !inside.includes(v.body.id));
        before = done;
        done = enter(done, rest);
      }
      return done;
    };
    const tryWrite = (ids: ReadonlySet<VertexId>): readonly FeatureHistory[] | undefined => {
      const next = write(ids);
      if (next === work) return work;
      const parted = work.map((x, k) => (k === h ? partedLike(x, next[h]!, calendar) : x));
      return breaksCollinearRewrite(parted, next, calendar) ? undefined : next;
    };
    // 入れられない頂点だけを除く。頂点が多くても試す回数が増えないように、半分ずつに分けて絞る。
    let done = work;
    let kept: readonly VertexId[] = [];
    const take = (some: readonly VertexId[]): void => {
      const next = tryWrite(new Set([...kept, ...some]));
      if (next !== undefined) {
        kept = [...kept, ...some];
        done = next;
      } else if (some.length > 1) {
        const half = Math.ceil(some.length / 2);
        take(some.slice(0, half));
        take(some.slice(half));
      }
    };
    take([...held.keys()]);
    work = done;
  }
  return work;
}

/**
 * `span` の間に、面 `face` の境の途中に乗る隣の頂点と、`droppable` のうち面が参照する頂点の、
 * それぞれの期間。
 */
function neighboursOnBorder(
  histories: readonly FeatureHistory[],
  own: number,
  face: LeafFeature,
  snap: AnchorSnapshot,
  span: { readonly start: TimePoint; readonly end: TimePoint | null },
  droppable: ReadonlySet<VertexId>,
  calendar: Calendar,
  exists: ExistsDuring,
  withheld: ReadonlySet<VertexId> | undefined,
): ReadonlyMap<VertexId, readonly Placement[]> {
  const region = new BoxBuilder();
  for (const id of referencedVertexIds(face)) region.add(snap.vertices.byId.get(id)?.coordinate);
  const box = region.box();
  // 世界を一周する輪は、頂点の範囲が土地の範囲と違うので、すべての隣を確認する。
  const circling = face.shape.rings.some((r) => r.circlingSide !== undefined);
  const near = histories.filter((x, k) => k !== own && (circling || nearRegion(x, box)));
  const cited = new Set(referencedVertexIds(face));
  const around = new Set<VertexId>();
  const spots: { id: VertexId; at: Vertex['coordinate'] }[] = [];
  for (const { series } of near) {
    series.entries.forEach(({ start, anchor: { snapshot } }, e) => {
      if (!intervalsOverlap(span.start, span.end, start, effectiveEnd(series.entries, e, calendar), calendar)) return;
      for (const f of snapshot.features) {
        if (!isArea(f)) continue;
        for (const id of referencedVertexIds(f)) {
          const body = snapshot.vertices.byId.get(id);
          if (body !== undefined && !cited.has(id)) spots.push({ id, at: body.coordinate });
        }
      }
    });
  }
  const sorted = sortedSpots(spots);
  const edges = face.shape.rings.map((ring) => [ring, edgesNearSpots(ring, snap.vertices, sorted)] as const);
  for (const [, near] of edges) for (const id of near.keys()) around.add(id);
  for (const id of droppable) if (cited.has(id)) around.add(id);
  for (const id of withheld ?? []) around.delete(id);
  if (around.size === 0) return new Map();
  const out = new Map<VertexId, readonly Placement[]>();
  const placements = placementsOf(histories.filter((_, k) => k !== own), around, span.start, calendar, exists, span.end);
  for (const id of around) {
    const list = (placements.get(id) ?? []).filter((p) => intervalsOverlap(span.start, span.end, p.start, p.end, calendar));
    const onBorder = edges.some(([ring, near]) => {
      const among = near.get(id);
      return among !== undefined && list.some((p) => p.faces.length > 0 && borderEdgeUnder(p.body, [], ring, snap.vertices, among) >= 0);
    });
    if (onBorder || (droppable.has(id) && cited.has(id))) out.set(id, list);
  }
  return out;
}

/** `held` の頂点を持つ隣がない年がある頂点について、その頂点を含めずに同じ境界を持つ面がある期間。 */
function openBorders(
  histories: readonly FeatureHistory[],
  own: number,
  held: ReadonlyMap<VertexId, readonly Placement[]>,
  snap: AnchorSnapshot,
  span: TimeInterval,
  calendar: Calendar,
  exists: ExistsDuring,
): ReadonlyMap<VertexId, readonly (TimeInterval & { spot: string })[]> {
  const bodies = new Map<VertexId, Map<string, Vertex>>();
  for (const [id, list] of held) {
    const shared = list.filter((p) => p.faces.length > 0);
    if (!outlasts(span, shared, calendar)) continue;
    const positions = new Map(shared.map(({ body }) => [samePointKey(body.coordinate), body]));
    const ownBody = snap.vertices.byId.get(id);
    if (ownBody !== undefined) positions.set(samePointKey(ownBody.coordinate), ownBody);
    bodies.set(id, positions);
  }
  const spots = [...bodies.values()].flatMap((positions) => [...positions.values()].map(({ id, coordinate }) => ({ id, at: coordinate })))
    .sort((a, b) => a.at.lat - b.at.lat);
  const out = new Map<VertexId, (TimeInterval & { spot: string })[]>();
  const region = new BoxBuilder();
  for (const spot of spots) region.add(spot.at);
  const box = region.box();
  if (box === undefined) return out;
  histories.forEach((history, k) => {
    if (k === own || !nearRegion(history, box)) return;
    history.series.entries.forEach(({ start, anchor: { snapshot } }, e) => {
      const end = effectiveEnd(history.series.entries, e, calendar);
      if (!intervalsOverlap(span.start, span.end, start, end, calendar)) return;
      for (const face of snapshot.features.filter(isArea)) {
        const cited = new Set(referencedVertexIds(face));
        let living: readonly TimeInterval[] | undefined;
        for (const ring of face.shape.rings) {
          for (const [id, among] of edgesNearSpots(ring, snapshot.vertices, spots)) {
            if (cited.has(id)) continue;
            for (const [spot, body] of bodies.get(id)!) {
              if (borderEdgeUnder(body, [], ring, snapshot.vertices, among) < 0) continue;
              living ??= exists(face, start, end);
              out.set(id, [...(out.get(id) ?? []), ...living.map((p) => ({ ...p, spot }))]);
            }
          }
        }
      }
    });
  });
  return out;
}

/** 確定の前の面 `old` が、`t` の年に、`body` を途中に乗せた辺をすでに持っていたか。 */
function wasLooseAt(old: FeatureHistory | undefined, body: Vertex, t: TimePoint, calendar: Calendar): boolean {
  if (old === undefined) return false;
  const resolution = resolveAt(old.series, t, calendar);
  if (resolution.kind !== 'present') return false;
  const { features, vertices } = resolution.entry.anchor.snapshot;
  return features.filter(isArea).some((f) => f.id === old.featureId && f.shape.rings.some((r) => borderEdgeUnder(body, [], r, vertices) >= 0));
}

function insertInto(snap: AnchorSnapshot, faceId: FeatureId, { body, neighbours, exactContact }: MidEdgeVertex): AnchorSnapshot {
  const face = faceIn(snap, faceId)!;
  for (const ring of face.shape.rings) {
    const i = borderEdgeUnder(body, neighbours, ring, snap.vertices, undefined, exactContact);
    if (i < 0) continue;
    const way = wayOfShortRingEdge(ring, i, snap.vertices);
    // 1〜2 点で世界を一周する輪は、頂点を足すと半周以上の辺が残り、割る点も面ごとに決まらないので、
    // 足さない。
    if (way !== undefined) continue;
    return insertSeamsIntoSnapshot(
      snap,
      { a: new Set([ring.vertexIds[i]!]), b: new Set([ring.vertexIds[(i + 1) % ring.vertexIds.length]!]) },
      new Set([body.id]),
      [{ vertex: body, coordinate: body.coordinate }],
      (f) => f.id === faceId,
      { skipListsCitingMarks: true },
    );
  }
  return snap;
}

/** 面 `faceId` の輪から、一直線に並ぶ頂点 `id` を外した記録。曲がっている輪があれば、そのまま。 */
function withoutCollinear(snap: AnchorSnapshot, faceId: FeatureId, id: VertexId): AnchorSnapshot {
  const face = faceIn(snap, faceId)!;
  if (face.shape.rings.some((r) => roleInRing(r, id, snap.vertices) === 'corner')) return snap;
  const rings = face.shape.rings.map((r) => (r.vertexIds.includes(id) ? withRingVertexIds(r, r.vertexIds.filter((v) => v !== id)) : r));
  const features = snap.features.map((f) => (f.id === faceId ? withLeafShape(face, createShape(rings)) : f));
  return createAnchorSnapshot(features, pruneVertexStore(snap.vertices, features));
}

function sameVertices(a: AnchorSnapshot, b: AnchorSnapshot, faceId: FeatureId): boolean {
  if (a === b) return true;
  const [x, y] = [faceIn(a, faceId), faceIn(b, faceId)];
  return x !== undefined && y !== undefined && x.shape.rings.every((r, i) => {
    const other = y.shape.rings[i]!.vertexIds;
    return r.vertexIds.length === other.length && r.vertexIds.every((id, k) =>
      id === other[k] && samePointAcrossSeam(a.vertices.byId.get(id)!.coordinate, b.vertices.byId.get(id)!.coordinate));
  });
}
