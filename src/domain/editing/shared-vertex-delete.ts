// 頂点の削除で、隣り合う面情報が共有する **境の途中の一直線上の頂点** を、共有している全部の面情報から消す
// （問 22。所有者の答え 2026-12-11「共有している全部の面情報から消す」）。
//
// 片方の面情報からだけ消すと、その面情報の辺はまっすぐになるが、もう片方は頂点を持ったままで、頂点がまっすぐになった
// 辺の途中に乗る（T 字）。後でもう片方のその頂点を動かすと、削除した側は付いて来ず、隙間ができた。一直線上の途中の
// 頂点は形を作っていないので、全部の面情報から消しても、どの面情報の形も変わらない。
//
// 消す範囲は辺に頂点を足す確定（`apply-proposal.ts` の `applyEdgeInsertToHistories`）と対になる形にする:
//   - 削除の年 T に効いている記録（無ければ T に錨を立てる）と、T より後ろの錨を見る。前の年の記録には頂点が残る（利用者が
//     自分でした削除は、まっすぐな所の頂点も角と同じに、見ている年から効く。所有者の答え 2026-12-13）。選んだ面情報の
//     後ろの錨も含む（頂点の削除そのものは T の錨しか書き換えない。後ろの錨に頂点が残ると、隣から消した年に T 字になる）。
//   - 錨ごとに、その頂点を引く面情報の輪の **全部** で頂点が両隣と一直線に並ぶときだけ消す。どれか 1 つの輪で角なら、
//     その錨は触らない（後の年に頂点が動いて角になった錨）。
//   - 頂点を消す記録と効く年が重なる記録からも消す（{@link laterDropKeys}）。錨の始まりの年の断面だけで決めると、記録の
//     途中の年から別の面情報がその点を引き始めたとき、片方にだけ頂点が残る。
//
// 消すのは面情報からだけ（線情報と面情報が頂点を共有する仕組みは外すと決まった。所有者の決定 2026-11-23）。
// どの頂点を消すかは、削除の前の T の断面で決める（{@link planSharedCollinearDelete}）。3 つ以上の面情報が集まる点
// （ほかの面情報には角）や、選んだ面情報で角の頂点は、今のまま選んだ面情報からだけ消す。純粋。

import { createAnchorSnapshot, type Anchor, type AnchorSnapshot } from '../anchor';
import { applyPastEdit, resolveAt, withEntrySnapshot, type AnchorEntry, type AnchorSeries } from '../anchor-series';
import { FEATURE_KIND, withLeafShape, type Feature, type LeafFeature } from '../feature';
import type { FeatureId, VertexId } from '../ids';
import { liesMidEdge } from '../knife/split-geometry';
import type { FeatureHistory } from '../persistence/serialize';
import { effectiveStateAt, entryEffectiveEnd } from '../promotion/materialize-over-time';
import { RING_KIND, createHoleRing, createShape, createTerritoryRing, type Ring } from '../ring';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { createVertexStore, getVertex, type VertexStore } from '../vertex';

/** 輪の中の頂点 `v` の出どころ: 引いていない・全部の出どころで両隣と一直線・どこかで角。 */
type RingRole = 'absent' | 'mid' | 'corner';

/** 輪 `ids`（閉じた輪）での頂点 `v` の役（{@link RingRole}）。頂点の体が引けなければ角と読む（消さない）。 */
function roleInRing(ids: readonly VertexId[], v: VertexId, store: VertexStore): RingRole {
  let role: RingRole = 'absent';
  const n = ids.length;
  for (let i = 0; i < n; i += 1) {
    if (ids[i] !== v) continue;
    // 3 点以下の輪から消すと輪にならない。
    if (n <= 3) return 'corner';
    const p = getVertex(store, v)?.coordinate;
    const a = getVertex(store, ids[(i + n - 1) % n]!)?.coordinate;
    const b = getVertex(store, ids[(i + 1) % n]!)?.coordinate;
    if (p === undefined || a === undefined || b === undefined || !liesMidEdge(p, a, b)) return 'corner';
    role = 'mid';
  }
  return role;
}

/** 面情報の地物の全部の輪での、頂点 `v` の役を合わせたもの（1 つでも角なら角）。 */
function roleInFeature(feature: Feature, v: VertexId, store: VertexStore): RingRole {
  if (feature.kind !== FEATURE_KIND.Leaf) return 'absent';
  let role: RingRole = 'absent';
  for (const ring of feature.shape.rings) {
    const r = roleInRing(ring.vertexIds, v, store);
    if (r === 'corner') return 'corner';
    if (r === 'mid') role = 'mid';
  }
  return role;
}

/** 地物の並びの全部の輪での、頂点 `v` の役を合わせたもの（1 つでも角なら角）。 */
function roleInFeatures(features: readonly Feature[], v: VertexId, store: VertexStore): RingRole {
  let role: RingRole = 'absent';
  for (const f of features) {
    const r = roleInFeature(f, v, store);
    if (r === 'corner') return 'corner';
    if (r === 'mid') role = 'mid';
  }
  return role;
}

function withRingVertexIds(ring: Ring, vertexIds: readonly VertexId[]): Ring {
  return ring.kind === RING_KIND.Hole
    ? createHoleRing(ring.id, vertexIds, ring.parentRingId)
    : createTerritoryRing(ring.id, vertexIds, ring.parentRingId);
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
 * 地物の並び `features` で、頂点 `v` を引く面情報が 2 つ以上の輪で引いていて、その全部で両隣と一直線に並ぶなら、
 * 全部の面情報から外した並びを返す。当てはまらなければ null。
 */
function dropIfSharedMid(features: readonly Feature[], v: VertexId, store: VertexStore): Feature[] | null {
  let citing = 0;
  for (const f of features) {
    if (f.kind !== FEATURE_KIND.Leaf) continue;
    const role = roleInFeature(f, v, store);
    if (role === 'corner') return null;
    if (role === 'mid') citing += f.shape.rings.filter((r) => r.vertexIds.includes(v)).length;
  }
  if (citing < 2) return null;
  return features.map((f) => (f.kind === FEATURE_KIND.Leaf ? withoutVertex(f, v) : f));
}

/**
 * 頂点の削除の前の記録 `histories` で、地物 `ownerId` から `vertexIds`（削除した順）を年 `at` に削除するとき、共有している
 * 全部の面情報から消す頂点（削除した順）。`at` の断面で、頂点を引く面情報の輪の全部（選んだ面情報を含めて 2 つ以上）で
 * 両隣と一直線に並ぶ頂点だけ。前の頂点を消した後の形で次の頂点を見る（同じ境の上の 2 つの頂点をまとめて選んだとき）。純粋。
 */
export function planSharedCollinearDelete(
  histories: readonly FeatureHistory[],
  ownerId: FeatureId,
  vertexIds: readonly VertexId[],
  at: TimePoint,
  calendar: Calendar,
): readonly VertexId[] {
  const { features, store } = effectiveStateAt({ histories }, at, calendar);
  const owner = features.find((f) => f.id === ownerId);
  if (owner?.kind !== FEATURE_KIND.Leaf) return [];
  let current: readonly Feature[] = features;
  const out: VertexId[] = [];
  for (const v of vertexIds) {
    const own = current.find((f) => f.id === ownerId);
    if (own === undefined || roleInFeature(own, v, store) !== 'mid') continue;
    const dropped = dropIfSharedMid(current, v, store);
    if (dropped === null) continue;
    current = dropped;
    out.push(v);
  }
  return out;
}

/** 写し `snapshot` から、共有している一直線上の途中の頂点 `vertexIds` を順に外す。変わらなければ null。 */
function dropFromSnapshot(snapshot: AnchorSnapshot, vertexIds: readonly VertexId[]): AnchorSnapshot | null {
  let features: readonly Feature[] = snapshot.features;
  let changed = false;
  for (const v of vertexIds) {
    // 1 つの錨（持ち主 1 つ。B58）の中だけで決める。ほかの面情報は自分の錨で同じ判定を通る。
    if (roleInFeatures(features, v, snapshot.vertices) !== 'mid') continue;
    features = features.map((f) => (f.kind === FEATURE_KIND.Leaf ? withoutVertex(f, v) : f));
    changed = true;
  }
  if (!changed) return null;
  // 誰も引かなくなった頂点の体は落とす（残すと、隣が動かした後に古い座標の体が残る。B204）。
  const cited = new Set<VertexId>();
  for (const f of features) {
    if (f.kind === FEATURE_KIND.Leaf) for (const r of f.shape.rings) for (const id of r.vertexIds) cited.add(id);
    else if (f.kind === FEATURE_KIND.Line) for (const id of f.vertexIds) cited.add(id);
    else if (f.kind === FEATURE_KIND.Point) cited.add(f.vertexId);
  }
  const removed = new Set(vertexIds.filter((v) => !cited.has(v)));
  const store =
    removed.size === 0
      ? snapshot.vertices
      : createVertexStore([...snapshot.vertices.byId.values()].filter((b) => !removed.has(b.id)));
  return createAnchorSnapshot(features, store);
}

/**
 * 削除の前の記録 `before` の年 `at` の断面で、頂点 `v` を引く面情報の輪の全部（2 つ以上）で、`v` が両隣と一直線に並ぶか。
 */
function sharedMidAt(before: readonly FeatureHistory[], v: VertexId, at: TimePoint, calendar: Calendar): boolean {
  const { features, store } = effectiveStateAt({ histories: before }, at, calendar);
  return dropIfSharedMid(features, v, store) !== null;
}

/** 錨の名前（持ち主と始まり）。確定の途中で作り直された錨とも突き合わせる。 */
const entryKey = (ownerId: FeatureId, start: TimePoint): string => `${String(ownerId)}|${JSON.stringify(start)}`;

/**
 * 年 `at` に共有している一直線上の途中の頂点 `v` を全部の面情報から消すとき、`at` より後ろの錨のうち `v` を外すもの
 * （{@link entryKey}）。削除の前の記録 `before` で決める。錨の始まりの年の断面で共有する一直線上の途中の頂点なら外し、
 * 外す記録（`at` に効いている記録を含む）と効く年が重なる、`v` が途中の錨も、増えなくなるまで外す。純粋。
 */
function laterDropKeys(
  before: readonly FeatureHistory[],
  v: VertexId,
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
  for (const { featureId, series } of before) {
    series.entries.forEach((entry, e) => {
      const { features, vertices } = entry.anchor.snapshot;
      if (!vertices.byId.has(v) || roleInFeatures(features, v, vertices) !== 'mid') return;
      const end = entryEffectiveEnd(series.entries, e, calendar);
      const span: Span = { key: entryKey(featureId, entry.start), start: entry.start, end };
      if (compare(entry.start, at, calendar) > 0) {
        (sharedMidAt(before, v, entry.start, calendar) ? dropped : waiting).push(span);
      } else if (end === null || compare(at, end, calendar) < 0) {
        dropped.push({ ...span, start: at });
      }
    });
  }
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
 * 共有している一直線上の途中の頂点 `vertexIds`（{@link planSharedCollinearDelete}）を、確定の後の記録 `histories` の、年 `at`
 * に効いている記録（無ければ `at` に錨を立てる。`makeAnchor` は錨の作り方）と、`at` より後ろの錨から外す（このモジュールの
 * 頭の注記）。後ろのどの錨から外すかは、削除の前の記録 `before` で決める（{@link laterDropKeys}）。変わらない系列は同じ値を
 * 返す。純粋。
 */
export function dropSharedCollinearVertices(
  before: readonly FeatureHistory[],
  histories: readonly FeatureHistory[],
  vertexIds: readonly VertexId[],
  at: TimePoint,
  calendar: Calendar,
  makeAnchor: (snapshot: AnchorSnapshot, ownerId: FeatureId) => Anchor,
): readonly FeatureHistory[] {
  if (vertexIds.length === 0) return histories;
  const later = vertexIds.map((v) => ({ v, keys: laterDropKeys(before, v, at, calendar) }));
  let changedAny = false;
  const out = histories.map((history) => {
    let series: AnchorSeries = history.series;
    // T に効いている記録。中身が変わるときだけ T に錨を立てる（変わらない錨を増やさない）。
    const atT = resolveAt(series, at, calendar);
    const droppedAtT = atT.kind === 'present' ? dropFromSnapshot(atT.entry.anchor.snapshot, vertexIds) : null;
    if (droppedAtT !== null) {
      series = applyPastEdit(series, at, () => makeAnchor(droppedAtT, history.featureId), calendar);
    }
    // T より後ろの錨。
    const entries = series.entries.map((entry): AnchorEntry => {
      if (compare(entry.start, at, calendar) <= 0) return entry;
      const key = entryKey(history.featureId, entry.start);
      const ids = later.filter(({ keys }) => keys.has(key)).map(({ v }) => v);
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
 * 頂点の削除を断る形（B-2 の仮決定 28。直轄領の枝の審査の低い指摘 7）: 選んだ面情報では両隣と一直線に並ぶ途中の頂点が、
 * ほかの面情報の角になっている（3 つ以上の面情報が集まる点）。選んだ面情報からだけ消すと、その辺の途中にほかの面情報の角が乗り、
 * 境が共有頂点でつながらなくなる。
 *
 * 削除の年 `at` の断面で角になっているものに加えて、全部の面情報から消す頂点（`at` で共有している一直線上の途中の頂点）は、
 * 後ろの年に頂点を引く記録の始まりの年の断面も見る。どこかの年で、ある面情報には途中・ほかの面情報には角になり、その年に
 * 効く記録のどれかから削除が頂点を消す（{@link dropSharedCollinearVertices} が書き換える記録）なら断る（その年から先で境が
 * 共有頂点でつながらなくなる。境のために歴史の錨は増やさない）。削除がその年の記録に届かなければ断らない（再審査の低い指摘 1 の (a)）。
 *
 * 最初に当たった頂点と年を返す。当たらなければ undefined。削除の前の記録 `histories` に当てる。純粋。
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
    if (dropIfSharedMid(features, v, store) === null) continue; // 共有していない: 選んだ面情報のその年だけから消す（今のまま）。
    for (const t of laterStartsCiting(histories, v, at, calendar)) {
      const slice = effectiveStateAt({ histories }, t, calendar);
      if (isJunction(slice.features, v, slice.store) && dropReaches(histories, v, at, t, calendar)) {
        return { vertexId: v, at: t };
      }
    }
  }
  return undefined;
}

/**
 * 年 `at` に共有している一直線上の途中の頂点 `v` を全部の面情報から消すとき（{@link dropSharedCollinearVertices}）、年 `t` に
 * 効く記録のどれかから `v` が消えるか。`at` に効いていた記録（`at` で割って書き換える）と、`at` より後ろに始まる
 * {@link laterDropKeys} の記録が書き換わる。その記録の中で `v` が途中（角でない）なら消える。
 */
function dropReaches(
  histories: readonly FeatureHistory[],
  v: VertexId,
  at: TimePoint,
  t: TimePoint,
  calendar: Calendar,
): boolean {
  const later = laterDropKeys(histories, v, at, calendar);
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
      const role = roleInRing(ring.vertexIds, v, store);
      if (role === 'mid') mid = true;
      else if (role === 'corner') corner = true;
    }
  }
  return mid && corner;
}

/** `at` より後ろに始まる記録のうち、頂点 `v` を引く地物が載っている記録の始まり（古い順・重複なし）。 */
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
