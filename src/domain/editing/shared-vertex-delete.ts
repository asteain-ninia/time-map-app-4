// 頂点の削除で、隣り合う面が共有する、境の途中の一直線上の頂点を、共有する全部の面から消す。
//
// 片方からだけ消すと、もう片方の頂点が、まっすぐになった辺の途中に乗る。後でその頂点を動かすと
// 隙間ができる。一直線上の頂点は形を作っていないので、全部から消しても形は変わらない。
//
// - 削除の年 T に効く記録（無ければ T に錨を立てる）と、より新しい錨から消す。より古い年には残す。
// - 頂点を引く面の輪の全部で、両隣と一直線に並ぶときだけ消す。より新しい年に位置を変えた
//   記録があれば、その年からは残す。
// - 消す記録と効く年が重なる記録からも消す（{@link laterDropKeys}）。記録の途中の年から別の面が引き
//   始めたとき、片方だけに残るのを防ぐ。
// - ここで外さなかった、選んだ面のより新しい錨は、`vertex-delete-carry.ts` が見る。
//
// 消すのは面からだけ。どの頂点を消すかは、削除の前の T の断面で決める
// （{@link planCollinearDelete}）。選んだ面で角の頂点は、選んだ面からだけ消す。

import { createAnchorSnapshot, type Anchor, type AnchorSnapshot } from '../anchor';
import { applyPastEdit, effectiveEnd, resolveAt, withEntrySnapshot, type AnchorEntry, type AnchorSeries } from '../anchor-series';
import { FEATURE_KIND, referencedVertexIds, withLeafShape, type Feature, type LeafFeature } from '../feature';
import { samePointAcrossSeam } from '../geo/seam';
import { stringTupleKey, type FeatureId, type VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { effectiveStateAt } from '../promotion/materialize-over-time';
import { createShape, withRingVertexIds } from '../ring';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { createVertexStore, getVertex, type Vertex, type VertexStore } from '../vertex';
import { roleInRing, type RingRole } from './shape-neutral-vertex';

/** 面情報の地物の全部の輪での、頂点 `v` の役割を合わせたもの（1 つでも角なら角）。 */
function roleInFeature(feature: Feature, v: VertexId, store: VertexStore): RingRole {
  if (feature.kind !== FEATURE_KIND.Leaf) return 'absent';
  let role: RingRole = 'absent';
  for (const ring of feature.shape.rings) {
    const r = roleInRing(ring, v, store);
    if (r === 'corner') return 'corner';
    if (r === 'mid') role = 'mid';
  }
  return role;
}

/** 地物の並びの全部の輪での、頂点 `v` の役割を合わせたもの（1 つでも角なら角）。 */
function roleInFeatures(features: readonly Feature[], v: VertexId, store: VertexStore): RingRole {
  let role: RingRole = 'absent';
  for (const f of features) {
    const r = roleInFeature(f, v, store);
    if (r === 'corner') return 'corner';
    if (r === 'mid') role = 'mid';
  }
  return role;
}

/** 面情報の輪から頂点 `v` を外す（引いていなければ同じ値）。 */
function withoutVertex(feature: LeafFeature, v: VertexId): LeafFeature {
  if (!feature.shape.rings.some((r) => r.vertexIds.includes(v))) return feature;
  return withLeafShape(
    feature,
    createShape(
      feature.shape.rings.map((r) => (r.vertexIds.includes(v) ? withRingVertexIds(r, r.vertexIds.filter((x) => x !== v)) : r)),
    ),
  );
}

/**
 * `at` の年に、頂点を参照するすべての面のすべての輪で、両隣と一直線に並ぶ削除対象。隣がより新しい
 * 年から参照する頂点も含める。同じ境の上の頂点をまとめて選んだときは、直前の頂点を削除した状態で
 * 次の頂点を判定する。
 */
export function planCollinearDelete(
  histories: readonly FeatureHistory[],
  ownerId: FeatureId,
  vertexIds: readonly VertexId[],
  at: TimePoint,
  calendar: Calendar,
): readonly Vertex[] {
  const { features, store } = effectiveStateAt({ histories }, at, calendar);
  const owner = features.find((f) => f.id === ownerId);
  if (owner?.kind !== FEATURE_KIND.Leaf) return [];
  let current: readonly Feature[] = features;
  const out: Vertex[] = [];
  for (const v of vertexIds) {
    const own = current.find((f) => f.id === ownerId)!;
    if (roleInFeature(own, v, store) !== 'mid') continue;
    if (roleInFeatures(current, v, store) !== 'mid') continue;
    const body = getVertex(store, v)!; // 途中と判定した輪の頂点には体がある。
    current = current.map((f) => (f.kind === FEATURE_KIND.Leaf ? withoutVertex(f, v) : f));
    out.push(body);
  }
  return out;
}

/** 記録から、一直線上の頂点 `vertexIds` を順に外す。変わらなければ null。 */
function dropFromSnapshot(snapshot: AnchorSnapshot, vertexIds: readonly VertexId[]): AnchorSnapshot | null {
  let features: readonly Feature[] = snapshot.features;
  let changed = false;
  for (const v of vertexIds) {
    // 錨 1 つの中だけで決める。ほかの面は、自分の錨で同じ判定を通る。
    if (roleInFeatures(features, v, snapshot.vertices) !== 'mid') continue;
    features = features.map((f) => (f.kind === FEATURE_KIND.Leaf ? withoutVertex(f, v) : f));
    changed = true;
  }
  if (!changed) return null;
  // どこからも参照されなくなった頂点は、表から消す。残すと、隣が動かした後に古い座標が残る。
  const cited = new Set<VertexId>(features.flatMap((f) => referencedVertexIds(f)));
  const removed = new Set(vertexIds.filter((v) => !cited.has(v)));
  const store =
    removed.size === 0
      ? snapshot.vertices
      : createVertexStore([...snapshot.vertices.byId.values()].filter((b) => !removed.has(b.id)));
  return createAnchorSnapshot(features, store);
}

/**
 * 削除の前の記録 `before` の `at` の年に、頂点 `v` を参照する輪が 2 つ以上あり、その全部で両隣と
 * 一直線に並ぶか。
 */
function sharedMidAt(before: readonly FeatureHistory[], v: VertexId, at: TimePoint, calendar: Calendar): boolean {
  const { features, store } = effectiveStateAt({ histories: before }, at, calendar);
  let citing = 0;
  for (const f of features) {
    if (f.kind !== FEATURE_KIND.Leaf) continue;
    const role = roleInFeature(f, v, store);
    if (role === 'corner') return false;
    if (role === 'mid') citing += f.shape.rings.filter((r) => r.vertexIds.includes(v)).length;
  }
  return citing >= 2;
}

/** 錨の名前（持ち主と始まり）。確定の途中で作り直された錨とも突き合わせる。 */
const entryKey = (ownerId: FeatureId, start: TimePoint): string =>
  stringTupleKey([String(ownerId), JSON.stringify(start)]);

/**
 * `at` の年に一直線上の頂点 `v` を削除するとき、より新しい歴史の錨のうち `v` を外す対象
 * （{@link entryKey}）。削除前の記録 `before` をもとに決める。歴史の錨の開始年に共有される
 * 一直線上の頂点なら外す。外す記録と有効な年が重なり、`v` が途中にある歴史の錨も、対象が
 * 増えなくなるまで外す。
 */
function laterDropKeys(
  before: readonly FeatureHistory[],
  vertex: Vertex,
  at: TimePoint,
  calendar: Calendar,
): ReadonlySet<string> {
  interface Span {
    readonly key: string;
    readonly start: TimePoint;
    readonly end: TimePoint | null;
  }
  const dropped: Span[] = [];
  let waiting: Span[] = [];
  let stoppedAt: TimePoint | undefined;
  const v = vertex.id;
  for (const { featureId, series } of before) {
    series.entries.forEach((entry, e) => {
      const { features, vertices } = entry.anchor.snapshot;
      const body = getVertex(vertices, v);
      if (body === undefined) return;
      const role = roleInFeatures(features, v, vertices);
      if (role === 'absent') return;
      const end = effectiveEnd(series.entries, e, calendar);
      const span: Span = { key: entryKey(featureId, entry.start), start: entry.start, end };
      if (compare(entry.start, at, calendar) > 0) {
        if (!samePointAcrossSeam(body.coordinate, vertex.coordinate)) {
          if (stoppedAt === undefined || compare(entry.start, stoppedAt, calendar) < 0) stoppedAt = entry.start;
        } else if (role === 'mid') {
          waiting.push(span);
        }
      } else if (role === 'mid' && (end === null || compare(at, end, calendar) < 0)) {
        dropped.push({ ...span, start: at });
      }
    });
  }
  waiting = waiting.filter((span) => {
    if (stoppedAt !== undefined && compare(span.start, stoppedAt, calendar) >= 0) return false;
    if (!sharedMidAt(before, v, span.start, calendar)) return true;
    dropped.push(span);
    return false;
  });
  const overlaps = (p: Span, q: Span): boolean =>
    (q.end === null || compare(p.start, q.end, calendar) < 0) && (p.end === null || compare(q.start, p.end, calendar) < 0);
  for (;;) {
    const joined = waiting.filter((w) => dropped.some((d) => overlaps(w, d)));
    if (joined.length === 0) return new Set(dropped.map((d) => d.key));
    dropped.push(...joined);
    waiting = waiting.filter((w) => !joined.includes(w));
  }
}

/**
 * 一直線上の頂点 `vertices`（{@link planCollinearDelete}）を、確定後の記録 `histories` から外す。
 * `at` に有効な記録が無ければ、`makeAnchor` で歴史の錨を追加する。より新しい歴史の錨は、削除前の
 * 記録 `before` をもとに決める（{@link laterDropKeys}）。変更のない系列は同じ値を返す。
 */
export function dropSharedCollinearVertices(
  before: readonly FeatureHistory[],
  histories: readonly FeatureHistory[],
  vertices: readonly Vertex[],
  at: TimePoint,
  calendar: Calendar,
  makeAnchor: (snapshot: AnchorSnapshot, ownerId: FeatureId) => Anchor,
): readonly FeatureHistory[] {
  if (vertices.length === 0) return histories;
  const vertexIds = vertices.map((v) => v.id);
  const later = vertices.map((v) => ({ id: v.id, keys: laterDropKeys(before, v, at, calendar) }));
  let changedAny = false;
  const out = histories.map((history) => {
    let series: AnchorSeries = history.series;
    // T に効いている記録。中身が変わるときだけ T に錨を立てる（変わらない錨を増やさない）。
    const atT = resolveAt(series, at, calendar);
    const droppedAtT = atT.kind === 'present' ? dropFromSnapshot(atT.entry.anchor.snapshot, vertexIds) : null;
    if (droppedAtT !== null) {
      series = applyPastEdit(series, at, () => makeAnchor(droppedAtT, history.featureId), calendar, 'collinearVertexDeleted');
    }
    // T より後ろの錨。
    const entries = series.entries.map((entry): AnchorEntry => {
      if (compare(entry.start, at, calendar) <= 0) return entry;
      const key = entryKey(history.featureId, entry.start);
      const ids = later.filter(({ keys }) => keys.has(key)).map(({ id }) => id);
      const dropped = dropFromSnapshot(entry.anchor.snapshot, ids);
      return dropped === null ? entry : withEntrySnapshot(entry, dropped);
    });
    if (entries.some((e, i) => e !== series.entries[i])) series = { entries };
    if (series === history.series) return history;
    changedAny = true;
    return { featureId: history.featureId, series };
  });
  return changedAny ? out : histories;
}

/**
 * 削除を断る頂点と年。選んだ面では一直線上の頂点が、ほかの面では角になっている形を探す。
 * 選んだ面からだけ消すと、辺の途中にほかの面の角が乗る。
 *
 * `at` の断面に加えて、`at` で一直線上にある頂点は、より新しい年に頂点を引く記録の始まりの年も
 * 見る。どこかの年で角になり、削除がその年の記録に届くなら断る。届かなければ断らない。
 *
 * 最初に当たったものを返し、無ければ undefined。`histories` は削除の前の記録。
 */
export function findJunctionVertexDelete(
  histories: readonly FeatureHistory[],
  ownerId: FeatureId,
  vertexIds: readonly VertexId[],
  at: TimePoint,
  calendar: Calendar,
): { readonly vertexId: VertexId; readonly at: TimePoint } | undefined {
  const { features, store } = effectiveStateAt({ histories }, at, calendar);
  const owner = features.find((f) => f.id === ownerId);
  if (owner?.kind !== FEATURE_KIND.Leaf) return undefined;
  for (const v of vertexIds) {
    if (roleInFeature(owner, v, store) !== 'mid') continue;
    if (isJunction(features, v, store)) return { vertexId: v, at };
    const vertex = getVertex(store, v)!;
    let later: ReadonlySet<string> | undefined;
    for (const t of laterStartsCiting(histories, v, at, calendar)) {
      const slice = effectiveStateAt({ histories }, t, calendar);
      if (!isJunction(slice.features, v, slice.store)) continue;
      later ??= laterDropKeys(histories, vertex, at, calendar);
      if (dropReaches(histories, v, at, t, calendar, later)) {
        return { vertexId: v, at: t };
      }
    }
  }
  return undefined;
}

/**
 * `at` の年の削除で、年 `t` に効く記録のどれかから頂点 `v` が消えるか。書き換わるのは、
 * `at` に効く記録と、{@link laterDropKeys} の記録。
 */
function dropReaches(
  histories: readonly FeatureHistory[],
  v: VertexId,
  at: TimePoint,
  t: TimePoint,
  calendar: Calendar,
  later: ReadonlySet<string>,
): boolean {
  return histories.some((h) => {
    const r = resolveAt(h.series, t, calendar);
    if (r.kind !== 'present') return false;
    const { features, vertices } = r.entry.anchor.snapshot;
    if (roleInFeatures(features, v, vertices) !== 'mid') return false;
    return compare(r.entry.start, at, calendar) <= 0 || later.has(entryKey(h.featureId, r.entry.start));
  });
}

/** 頂点 `v` を引く面情報の輪のうち、途中のものと角のものが両方あるか。 */
function isJunction(features: readonly Feature[], v: VertexId, store: VertexStore): boolean {
  let mid = false;
  let corner = false;
  for (const f of features) {
    if (f.kind !== FEATURE_KIND.Leaf) continue;
    for (const ring of f.shape.rings) {
      const role = roleInRing(ring, v, store);
      if (role === 'mid') mid = true;
      else if (role === 'corner') corner = true;
    }
  }
  return mid && corner;
}

/** `at` より後に始まる記録のうち、頂点 `v` を参照する地物が載るものの始まり（古い順。重なりなし）。 */
function laterStartsCiting(
  histories: readonly FeatureHistory[],
  v: VertexId,
  at: TimePoint,
  calendar: Calendar,
): TimePoint[] {
  const byKey = new Map<string, TimePoint>();
  for (const h of histories) {
    for (const e of h.series.entries) {
      if (compare(e.start, at, calendar) <= 0) continue;
      if (!e.anchor.snapshot.vertices.byId.has(v)) continue;
      byKey.set(JSON.stringify(e.start), e.start);
    }
  }
  return [...byKey.values()].sort((a, b) => compare(a, b, calendar));
}
