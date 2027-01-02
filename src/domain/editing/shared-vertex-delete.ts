// 頂点の削除で、共有する一直線上の途中の頂点を、途中で引く全部の地物（面情報・線情報）から消す。
//
// 片方からだけ消すと、もう片方の頂点が、まっすぐになった辺の途中に乗る。後でその頂点を動かすと
// 隙間ができる。一直線上の途中の頂点は形を作っていないので、途中で引く全部から消しても形は変わらない。
// 角・端で引く地物には残す。面情報どうしで途中と角が重なる形は、{@link findJunctionVertexDelete} が
// 削除そのものを断る。
//
// - 削除の年 T に効く記録（無ければ T に錨を立てる）と、より新しい錨から消す。より古い年には残す。
// - 両隣と一直線に並ぶ地物からだけ消す。より新しい年に位置を変えた記録があれば、その年からは残す。
// - 消す記録と効く年が重なる記録からも消す（{@link laterDropKeys}）。記録の途中の年から別の地物が引き
//   始めたとき、片方だけに残るのを防ぐ。
// - ここで外さなかった、選んだ地物のより新しい錨は、`vertex-delete-carry.ts` が見る。
//
// どの頂点を消すかは、削除の前の T の断面で決める（{@link planCollinearDelete}）。選んだ地物で
// 角・端の頂点は、選んだ地物からだけ消す。

import { createAnchorSnapshot, type Anchor, type AnchorSnapshot } from '../anchor';
import { applyPastEdit, effectiveEnd, resolveAt, withEntrySnapshot, type AnchorEntry, type AnchorSeries } from '../anchor-series';
import {
  FEATURE_KIND,
  referencedVertexIds,
  withLeafShape,
  withLineVertexIds,
  type Feature,
} from '../feature';
import { samePointAcrossSeam } from '../geo/seam';
import { stringTupleKey, type FeatureId, type VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { effectiveStateAt } from '../promotion/materialize-over-time';
import { createShape, withRingVertexIds } from '../ring';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { createVertexStore, getVertex, type Vertex, type VertexStore } from '../vertex';
import { liesMidWay, roleInRing, type RingRole } from './shape-neutral-vertex';

/**
 * 線情報での頂点 `v` の役割。端は角、両隣と一直線に並ぶ途中は途中、それ以外は角。
 * 座標が分からなければ、角とみなして消さない（輪と同じ）。
 */
function roleInLine(ids: readonly VertexId[], v: VertexId, store: VertexStore): RingRole {
  let role: RingRole = 'absent';
  for (let i = 0; i < ids.length; i += 1) {
    if (ids[i] !== v) continue;
    if (i === 0 || i === ids.length - 1) return 'corner';
    const p = getVertex(store, v)?.coordinate;
    const a = getVertex(store, ids[i - 1]!)?.coordinate;
    const b = getVertex(store, ids[i + 1]!)?.coordinate;
    if (p === undefined || a === undefined || b === undefined) return 'corner';
    if (!liesMidWay(p, a, b, undefined)) return 'corner';
    role = 'mid';
  }
  return role;
}

/** 地物での頂点 `v` の役割を合わせたもの（1 つでも角なら角）。点情報は角として引く。 */
function roleInFeature(feature: Feature, v: VertexId, store: VertexStore): RingRole {
  switch (feature.kind) {
    case FEATURE_KIND.Point:
      return feature.vertexId === v ? 'corner' : 'absent';
    case FEATURE_KIND.Line:
      return roleInLine(feature.vertexIds, v, store);
    case FEATURE_KIND.Leaf: {
      let role: RingRole = 'absent';
      for (const ring of feature.shape.rings) {
        const r = roleInRing(ring, v, store);
        if (r === 'corner') return 'corner';
        if (r === 'mid') role = 'mid';
      }
      return role;
    }
    case FEATURE_KIND.Aggregate:
      return 'absent';
  }
}

/** 地物の並びでの、頂点 `v` の役割を合わせたもの（1 つでも角なら角）。 */
function roleInFeatures(features: readonly Feature[], v: VertexId, store: VertexStore): RingRole {
  let role: RingRole = 'absent';
  for (const f of features) {
    const r = roleInFeature(f, v, store);
    if (r === 'corner') return 'corner';
    if (r === 'mid') role = 'mid';
  }
  return role;
}

/** 地物から頂点 `v` を外す（引いていなければ同じ値）。途中で引く地物にだけ使う。 */
function withoutVertex(feature: Feature, v: VertexId): Feature {
  if (feature.kind === FEATURE_KIND.Line) {
    return feature.vertexIds.includes(v)
      ? withLineVertexIds(feature, feature.vertexIds.filter((x) => x !== v))
      : feature;
  }
  if (feature.kind !== FEATURE_KIND.Leaf) return feature;
  if (!feature.shape.rings.some((r) => r.vertexIds.includes(v))) return feature;
  return withLeafShape(
    feature,
    createShape(
      feature.shape.rings.map((r) => (r.vertexIds.includes(v) ? withRingVertexIds(r, r.vertexIds.filter((x) => x !== v)) : r)),
    ),
  );
}

/** 頂点 `v` を途中で引く地物からだけ外す。角・端で引く地物には残す。 */
function withoutMidVertex(features: readonly Feature[], v: VertexId, store: VertexStore): readonly Feature[] {
  return features.map((f) => (roleInFeature(f, v, store) === 'mid' ? withoutVertex(f, v) : f));
}

/**
 * `at` の年に、選んだ地物で両隣と一直線に並ぶ削除対象。途中で引くほかの地物からも消し、角・端で
 * 引く地物には残す。同じ辺の上の頂点をまとめて選んだときは、直前の頂点を削除した状態で次の頂点を
 * 判定する。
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
  if (owner?.kind !== FEATURE_KIND.Leaf && owner?.kind !== FEATURE_KIND.Line) return [];
  let current: readonly Feature[] = features;
  const out: Vertex[] = [];
  for (const v of vertexIds) {
    const own = current.find((f) => f.id === ownerId)!;
    if (roleInFeature(own, v, store) !== 'mid') continue;
    const body = getVertex(store, v)!; // 途中と判定した頂点には体がある。
    current = withoutMidVertex(current, v, store);
    out.push(body);
  }
  return out;
}

/** 記録から、一直線上の頂点 `vertexIds` を順に外す。変わらなければ null。 */
function dropFromSnapshot(snapshot: AnchorSnapshot, vertexIds: readonly VertexId[]): AnchorSnapshot | null {
  let features: readonly Feature[] = snapshot.features;
  let changed = false;
  for (const v of vertexIds) {
    // 錨 1 つの中だけで決める。途中で引く地物からだけ外し、ほかの地物は自分の錨で同じ判定を通る。
    const next = withoutMidVertex(features, v, snapshot.vertices);
    if (next.some((f, i) => f !== features[i])) {
      features = next;
      changed = true;
    }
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
 * 削除の前の記録 `before` の `at` の年に、頂点 `v` を参照する輪・線が 2 つ以上あり、その全部で
 * 両隣と一直線に並ぶか。
 */
function sharedMidAt(before: readonly FeatureHistory[], v: VertexId, at: TimePoint, calendar: Calendar): boolean {
  const { features, store } = effectiveStateAt({ histories: before }, at, calendar);
  let citing = 0;
  for (const f of features) {
    const role = roleInFeature(f, v, store);
    if (role === 'corner') return false;
    if (role === 'mid') {
      citing += f.kind === FEATURE_KIND.Leaf ? f.shape.rings.filter((r) => r.vertexIds.includes(v)).length : 1;
    }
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
 * 最初に当たったものを返し、無ければ undefined。`histories` は削除の前の記録。線情報が角・端で
 * 引く形は、断る文が面情報向けのため、ここでは断らない。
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
    if (!features.some((f) => roleInFeature(f, v, vertices) === 'mid')) return false;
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
