// 集約地物の、下位領域の無い区間を、隣の年の下位領域を合わせた形の末端地物にする。
//
// - 開始年を、下位領域ができた年より古い年へ動かした期間: 下位領域ができた最初の年の形。
// - 終了年を、下位領域が全部終わった年より新しい年へ延ばした期間: 最後の年の形。
//
// 存続期間の編集（`interval-edit.ts`）と、読み込みの修復（`persistence/repair.ts`）が、同じ
// {@link makeAggregateLeafPeriod} を使う。
//
// 形は次の順に作る。
//
// 1. 写す年に存在する地物と頂点の表を作る。
// 2. 下位領域の和を取る（`resolveFeatureArea`）。経度の周をそろえ、集合演算が消した角を辺へ戻し、
//    経度 180 度以上の辺を分ける。世界を一周する輪があるか、和が世界を一周すれば、
//    `world-ring/feature-world-area.ts` で一周の輪にする。
// 3. 頂点と輪を作り（`buildLandShape`）、読み直した面積を確かめる（`shapeKeepsLand`）。
//    時期の違う下位領域の頂点は使い回さない。
// 4. 名前・種別ラベル・色・上位領域・作業メモ・参照名を全部写した末端地物を組み立てる。
// 5. 区間の境で系列を分け、区間の中の集約地物を置き換える。
//
// 新しい id は呼び手が {@link leafPeriodMint} で作るので、予告と確定で同じになる。

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { effectiveEnd, normalizeSeries, endTime, type AnchorEntry } from '../anchor-series';
import { applyAutoColors } from '../coloring/style-permission';
import type { WorldCoordinate } from '../coordinate';
import {
  FEATURE_KIND,
  commonOptionalOf,
  createLeafFeature,
  type Feature,
} from '../feature';
import { alignMultiPolygon } from '../geo/index';
import { samePointAcrossSeam, samePointKey } from '../geo/seam';
import { countLongEdgesInMultiPolygon, restoreDroppedPoints, subdivideLongEdges } from '../geo/long-edge';
import { isMultiPolygonEmpty } from '../geometry/index';
import {
  existingChildIntervals,
  existingSliceAt,
  existenceIndexOf,
  existenceIntervals,
  sliceVertexStore,
} from '../hierarchy/existence';
import { buildForest, descendantIds, type Forest } from '../hierarchy/forest';
import { resolveFeatureArea, SHAPE_RESOLUTION_FAILURE } from '../hierarchy/resolve-shape';
import { asRingId, asVertexId, type FeatureId, type VertexId } from '../ids';
import { liesMidEdge } from '../knife/split-geometry';
import type { FeatureHistory } from '../persistence/serialize';
import { collectLeafShapeVertices } from '../promotion/direct-domain';
import { deterministicMint } from '../promotion/materialize-over-time';
import { areasMatchWithinRounding, netLonLatArea } from '../promotion/subtract-across-seam';
import type { BuiltDirectDomainShape } from '../promotion/direct-domain';
import { buildLandShape, shapeKeepsLand, type Land } from '../promotion/land';
import type { Shape } from '../ring';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { createVertexStore, type VertexStore } from '../vertex';
import { circlingSum, resolveFeatureWorldArea } from '../world-ring/feature-world-area';
import { isCalculable, worldPerimeter } from '../world-ring/world-land';
import { worldAreaDeg2 } from '../world-ring/world-ring';

import { canonicalFeature } from './absorb-repeated-anchors';
import { endsBefore, insideAny, intersectIntervals, splitSeriesAt, type TimeInterval } from './series-intervals';

/** 末端地物にする区間の形を、どちら側の年から写すか。 */
export const LEAF_PERIOD_SOURCE = {
  /** 区間の終わりの年（下位領域ができた最初の年）の形。開始年を前へ動かした期間。 */
  Following: 'following',
  /**
   * 区間の始まりの直前の、下位領域が最後に存在した状態の形。終了年を延ばした期間（途中の空白も
   * 含む）に使う。
   */
  Preceding: 'preceding',
} as const;
export type LeafPeriodSource = (typeof LEAF_PERIOD_SOURCE)[keyof typeof LEAF_PERIOD_SOURCE];

/** 集約地物の、末端地物にした区間。 */
export interface LeafPeriod {
  readonly featureId: FeatureId;
  /** 末端地物にした区間（半開区間）。 */
  readonly interval: TimeInterval;
  /** どちら側の年から形を写したか。 */
  readonly source: LeafPeriodSource;
  /**
   * 形を取った年。`Following` なら区間の終わり（下位領域ができた最初の年）。`Preceding` なら、
   * 区間の始まりより古い、最も新しい記録の境目。そこから区間の始まりまで、どの地物も変わらない。
   */
  readonly shapeAt: TimePoint;
}

/**
 * {@link makeAggregateLeafPeriod} が断る理由。`anchor-series.ts` の `RejectReason` の一部と同じ
 * 形。
 */
export type LeafPeriodRefusal =
  | { readonly code: 'leafPeriodShapeUnresolved' }
  | { readonly code: 'leafPeriodChildrenPresent' | 'leafPeriodFormerChildrenPresent'; readonly featureIds: readonly FeatureId[] };

export type AggregateLeafPeriodResult =
  | { readonly ok: true; readonly histories: readonly FeatureHistory[]; readonly leafPeriod: LeafPeriod }
  | { readonly ok: false; readonly reason: LeafPeriodRefusal };

/**
 * 末端地物の頂点と輪の id を作る関数。`histories` にある id と `avoidIds` を避け、同じ入力からは
 * 同じ id を作るので、予告と確定が同じ記録になる。1 回の編集で区間を 2 つ以上作るときは、
 * 重ならないように同じ関数を使い続ける。`avoidIds` は、記録には無いが避ける id（吸着の控えが指す
 * 頂点）。
 */
export function leafPeriodMint(
  histories: readonly FeatureHistory[],
  avoidIds?: ReadonlySet<string>,
): (prefix: string) => string {
  return deterministicMint({ histories }, avoidIds);
}

/** `t` より古い、最も新しい記録の境目（どれかの歴史の錨の始まりか終わり）。無ければ null。 */
function latestBoundaryBefore(
  histories: readonly FeatureHistory[],
  t: TimePoint,
  calendar: Calendar,
): TimePoint | null {
  let best: TimePoint | null = null;
  const consider = (x: TimePoint | null): void => {
    if (x === null || compare(x, t, calendar) >= 0) return;
    if (best === null || compare(best, x, calendar) < 0) best = x;
  };
  for (const h of histories) {
    h.series.entries.forEach((entry, i) => {
      consider(entry.start);
      consider(effectiveEnd(h.series.entries, i, calendar));
    });
  }
  return best;
}

/** 集約地物 `id` の下位領域の和を、保存できる形の土地で返す。作れなければ undefined。 */
function outlineOf(forest: Forest, store: VertexStore, id: FeatureId): Land | undefined {
  const area = resolveFeatureArea(forest, store, id);
  if (area.status !== 'ok') {
    const circles = area.reason.kind === SHAPE_RESOLUTION_FAILURE.WorldCircling;
    const world = circles ? resolveFeatureWorldArea(forest, store, id) : undefined;
    return world === undefined || world.length === 0 || !isCalculable(world) ? undefined : { kind: 'world', shape: world };
  }
  if (isMultiPolygonEmpty(area.area)) return undefined;
  const aligned = alignMultiPolygon(area.area);
  const keepPoints = collectLeafShapeVertices(forest.byId, forest.childrenOf, store, [id]).map((v) => v.coordinate);
  const shape = subdivideLongEdges(restoreDroppedPoints(aligned, keepPoints));
  const planarDeg2 = netLonLatArea(aligned);
  // 世界を一周する和は、下位領域の境で切れている。そのまま記録すると、切り口が輪郭線になる。
  const world = circlingSum(forest, store, id, shape);
  if (world !== undefined && areasMatchWithinRounding(worldAreaDeg2(world), planarDeg2, worldPerimeter(world))) {
    return { kind: 'world', shape: world };
  }
  if (countLongEdgesInMultiPolygon(shape) > 0) return undefined;
  return { kind: 'planar', shape, area: planarDeg2 };
}

/** 年 `shapeAt` の、集約地物 `aggId` の下位領域の和を写した形。作れなければ undefined。 */
function childrenOutlineShape(
  forest: Forest,
  store: VertexStore,
  aggId: FeatureId,
  mint: (prefix: string) => string,
): BuiltDirectDomainShape | undefined {
  const outline = outlineOf(forest, store, aggId);
  if (outline === undefined) return undefined;
  const ids = { nextVertexId: () => asVertexId(mint('v')), nextRingId: () => asRingId(mint('r')) };
  const built = buildLandShape(outline, ids, []);
  return built !== undefined && shapeKeepsLand(built, outline) ? built : undefined;
}

/**
 * 2 つの輪が、同じ種類で、同じ点を同じ向きに回るか。始まる頂点は問わない。片方だけにある点が、
 * ほかの点を結ぶ辺の途中に乗っているだけなら、同じとみなす。隣に面を描くと、アプリが辺の途中に
 * 頂点を足すことがある。
 */
function sameRing(a: RingPoints, b: RingPoints): boolean {
  const [p, q] = [withoutMidEdge(a, b), withoutMidEdge(b, a)];
  const n = p.length;
  return a.type === b.type && n === q.length &&
    q.some((_, offset) => p.every((point, i) => point.key === q[(i + offset) % n]!.key));
}
/** `ring` の点から、`other` に無く、`other` にある両隣を結ぶ辺の途中に乗っている点を除いたもの。 */
function withoutMidEdge(ring: RingPoints, other: RingPoints): readonly RingPoint[] {
  const shared = new Set(other.points.map((p) => p.key));
  const { points } = ring;
  const n = points.length;
  const nextShared = (i: number, step: 1 | -1): RingPoint | undefined => {
    for (let k = 1; k < n; k += 1) {
      const point = points[(i + step * k + n * k) % n]!;
      if (shared.has(point.key)) return point;
    }
    return undefined;
  };
  return points.filter((p, i) => {
    if (shared.has(p.key) || p.at === undefined) return true;
    const [from, to] = [nextShared(i, -1)?.at, nextShared(i, 1)?.at];
    return from === undefined || to === undefined || !liesMidEdge(p.at, from, to);
  });
}
interface RingPoint {
  readonly key: string;
  readonly at: WorldCoordinate | undefined;
}
interface RingPoints {
  readonly type: string;
  readonly points: readonly RingPoint[];
}
const ringPointsOf = (shape: Shape, store: VertexStore): readonly RingPoints[] =>
  shape.rings.map((ring) => ({
    type: `${ring.kind} ${ring.circlingSide ?? ''}`,
    points: ring.vertexIds.map((id) => {
      const at = store.byId.get(id)?.coordinate;
      return { key: at === undefined ? '' : samePointKey(at), at };
    }),
  }));

/**
 * 地物 `aggId` の末端地物の記録 `entry` の形が、それより古い年に最後に存在した下位領域を合わせた
 * 形（`Preceding` で写す形）と同じか。`entry` の始まりの年に下位領域が存在すれば偽。
 */
export function copiesFormerChildren(
  histories: readonly FeatureHistory[],
  aggId: FeatureId,
  entry: AnchorEntry,
  calendar: Calendar,
): boolean {
  const { snapshot } = entry.anchor;
  const self = snapshot.features.find((f) => f.id === aggId);
  if (self?.kind !== FEATURE_KIND.Leaf) return false;
  // 下位領域が最後に無くなった年。
  let childless: TimePoint | null = null;
  for (const { interval } of existingChildIntervals(existenceIndexOf(histories, calendar), aggId)) {
    if (compare(interval.start, entry.start, calendar) > 0) continue;
    if (interval.end === null || compare(interval.end, entry.start, calendar) > 0) return false;
    if (childless === null || compare(childless, interval.end, calendar) < 0) childless = interval.end;
  }
  const shapeAt = childless === null ? null : latestBoundaryBefore(histories, childless, calendar);
  if (shapeAt === null) return false;
  const slice = existingSliceAt(histories, shapeAt, calendar);
  const forest = buildForest(slice.features);
  if (forest.byId.get(aggId)?.kind !== FEATURE_KIND.Aggregate) return false;
  const built = childrenOutlineShape(forest, sliceVertexStore(slice), aggId, leafPeriodMint(histories));
  if (built === undefined) return false;
  const left = [...ringPointsOf(built.shape, createVertexStore(built.vertices))];
  const own = ringPointsOf(self.shape, snapshot.vertices);
  return own.length === left.length && own.every((ring) => {
    const i = left.findIndex((other) => sameRing(ring, other));
    if (i >= 0) left.splice(i, 1);
    return i >= 0;
  });
}

/**
 * 集約地物 `aggId` の、下位領域の無い区間 `interval` を、`source` の側の年の下位領域を合わせた
 * 形の末端地物にする。書き換えるのは、この集約地物の、区間の中の歴史の錨だけ。
 *
 * 次のときは断る。
 *
 * - 写す形を作れない。写す年に集約地物か下位領域が存在しないときと、保存できる形にならないとき。
 * - 写す年の下位領域が、`interval` の中にもう存在する。開始の側は `leafPeriodChildrenPresent`、
 *   終わりの側は `leafPeriodFormerChildrenPresent`（ほかの上位領域の下か最上位で、
 *   まだ存在する）。同じ土地に重なるため。
 */
export function makeAggregateLeafPeriod(
  histories: readonly FeatureHistory[],
  aggId: FeatureId,
  interval: TimeInterval,
  source: LeafPeriodSource,
  calendar: Calendar,
  mint: (prefix: string) => string,
): AggregateLeafPeriodResult {
  const unresolved: AggregateLeafPeriodResult = { ok: false, reason: { code: 'leafPeriodShapeUnresolved' } };
  const shapeAt = source === LEAF_PERIOD_SOURCE.Following ? interval.end : latestBoundaryBefore(histories, interval.start, calendar);
  if (shapeAt === null) return unresolved;

  // 1. 写す年の状態。
  const slice = existingSliceAt(histories, shapeAt, calendar);
  const store = sliceVertexStore(slice);
  const forest = buildForest(slice.features);
  const agg = forest.byId.get(aggId);
  if (agg?.kind !== FEATURE_KIND.Aggregate) return unresolved;
  const descendants = descendantIds(forest, aggId);
  if (descendants.length === 0) return unresolved;

  // 写す形の元の下位領域が、区間の中にもう存在するなら断る。
  const existence = existenceIndexOf(histories, calendar);
  const present = descendants.filter((id) => intersectIntervals(existenceIntervals(existence, id), [interval], calendar).length > 0);
  if (present.length > 0) {
    const code = source === LEAF_PERIOD_SOURCE.Following ? 'leafPeriodChildrenPresent' : 'leafPeriodFormerChildrenPresent';
    return { ok: false, reason: { code, featureIds: present } };
  }

  // 2 と 3。下位領域の和を保存できる形にして、頂点と輪を作り、読み直した面積を確かめる。
  const built = childrenOutlineShape(forest, store, aggId, mint);
  if (built === undefined) return unresolved;

  // 5. 区間の境で割ってから置き換える。
  const index = histories.findIndex((h) => h.featureId === aggId);
  const own = histories[index];
  if (own === undefined) return unresolved;
  let series = splitSeriesAt(own.series, aggId, interval.start, calendar);
  if (interval.end !== null) series = splitSeriesAt(series, aggId, interval.end, calendar);

  // 4 と 5。区間の中の歴史の錨ごとに、その集約地物のプロパティから末端地物を組み立てる。
  let replaced = false;
  const entries = series.entries.map((entry): AnchorEntry => {
    if (!insideAny(entry.start, [interval], calendar)) return entry;
    const self = entry.anchor.snapshot.features.find((f) => f.id === aggId);
    if (self?.kind !== FEATURE_KIND.Aggregate) return entry;
    replaced = true;
    const leaf: Feature = createLeafFeature(self.id, self.attributes, self.color, built.shape, commonOptionalOf(self));
    const vertices = createVertexStore([...entry.anchor.snapshot.vertices.byId.values(), ...built.vertices]);
    return {
      anchor: createAnchor(
        entry.anchor.id,
        createAnchorSnapshot(
          entry.anchor.snapshot.features.map((f) => (f.id === aggId ? leaf : f)),
          vertices,
        ),
      ),
      start: entry.start,
      end: entry.end,
    };
  });
  if (!replaced) return unresolved;
  const updated: FeatureHistory = { featureId: aggId, series: normalizeSeries(entries, calendar) };
  return {
    ok: true,
    histories: histories.map((h, i) => (i === index ? updated : h)),
    leafPeriod: { featureId: aggId, interval, source, shapeAt },
  };
}

/**
 * 写した形のままか。輪の並び・親の輪・極の側・角の並び・頂点の共有・座標の全部が同じでなければ
 * 偽。id の違いと、経度 180 と -180 の違いだけは同じとみなす。歴史の錨の削除の
 * 判定（{@link copiesFormerChildren}）と違い、辺の途中の角も省かない。
 */
function exactCopiedShape(shape: Shape, store: VertexStore, built: BuiltDirectDomainShape): boolean {
  const rings = shape.rings;
  const expected = built.shape.rings;
  if (rings.length !== expected.length || store.byId.size !== built.vertices.length) return false;
  const expectedStore = createVertexStore(built.vertices);
  const ringOrder = new Map(rings.map((r, i) => [r.id, i]));
  const expectedOrder = new Map(expected.map((r, i) => [r.id, i]));
  const ids = new Map<VertexId, VertexId>();
  const used = new Set<VertexId>();
  return rings.every((r, i) => {
    const b = expected[i]!;
    return r.kind === b.kind && r.circlingSide === b.circlingSide &&
      (r.parentRingId === undefined || ringOrder.has(r.parentRingId)) &&
      (r.parentRingId === undefined ? undefined : ringOrder.get(r.parentRingId)) ===
      (b.parentRingId === undefined ? undefined : expectedOrder.get(b.parentRingId)) &&
      r.vertexIds.length === b.vertexIds.length && r.vertexIds.every((id, j) => {
        const other = b.vertexIds[j]!;
        const known = ids.get(id);
        if (known !== undefined) return known === other;
        if (used.has(other)) return false;
        const a = store.byId.get(id)?.coordinate;
        const p = expectedStore.byId.get(other)?.coordinate;
        if (a === undefined || p === undefined || !samePointAcrossSeam(a, p)) return false;
        ids.set(id, other);
        used.add(other);
        return true;
      });
  }) && ids.size === store.byId.size;
}

/**
 * 終了年を消した末端地物が、国の終わりを延ばしたときの写しのままなら、下位領域を失った集約地物の
 * 記録に戻す。写しかどうかの印は保存しないので、途切れずに続くすぐ前の集約地物と、下位領域から
 * 作り直した形に照らす。自動配色の塗り色と選択色のほかに違いがあれば、末端地物のまま残す。
 *
 * 開始の側を延ばしたもの、歴史の錨の削除、ふつうの面の終了年の解除は扱わない。より新しい別の
 * 記録も変えない。
 */
export function restoreUnchangedLeafExtension(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  featureId: FeatureId,
  clearedAt: TimePoint,
  calendar: Calendar,
  pendingAttributeAt?: TimePoint,
): readonly FeatureHistory[] {
  const own = before.find((h) => h.featureId === featureId);
  const updated = after.find((h) => h.featureId === featureId);
  if (own === undefined || updated === undefined) return after;
  const entries = own.series.entries;
  const endIndex = entries.findIndex((e) => compare(e.start, clearedAt, calendar) === 0);
  const last = entries[endIndex];
  if (last === undefined || last.end === null) return after;
  const now = updated.series.entries;
  const cleared = now[endIndex];
  if (cleared === undefined || cleared.anchor !== last.anchor || cleared.end !== null ||
    now.length !== entries.length || !endsBefore(effectiveEnd(entries, endIndex, calendar), effectiveEnd(now, endIndex, calendar), calendar)) return after;

  // 直前の集約地物まで途切れずに続く末端地物を、ひと続きとして調べる。途中に違う内容があれば、
  // 一部だけを戻すことはしない。
  let startIndex = endIndex;
  const selfOf = (entry: AnchorEntry): Feature | undefined => {
    const fs = entry.anchor.snapshot.features;
    return fs.length === 1 && fs[0]?.id === featureId ? fs[0] : undefined;
  };
  if (selfOf(last)?.kind !== FEATURE_KIND.Leaf) return after;
  while (startIndex > 0) {
    const prev = entries[startIndex - 1]!;
    const end = effectiveEnd(entries, startIndex - 1, calendar);
    if (end === null || compare(end, entries[startIndex]!.start, calendar) !== 0) return after;
    if (selfOf(prev)?.kind !== FEATURE_KIND.Leaf) break;
    startIndex -= 1;
  }
  const prior = entries[startIndex - 1];
  const aggregate = prior === undefined ? undefined : selfOf(prior);
  if (prior === undefined || aggregate?.kind !== FEATURE_KIND.Aggregate || prior.anchor.snapshot.vertices.byId.size !== 0 ||
    now[startIndex - 1]?.anchor !== prior.anchor) return after;
  const start = entries[startIndex]!.start;
  // 同じ［保存］の次の操作でプロパティを直す年も、直した写しとして残す。
  if (pendingAttributeAt !== undefined &&
    insideAny(pendingAttributeAt, [{ start, end: effectiveEnd(now, endIndex, calendar) }], calendar)) return after;
  const interval = { start, end: endTime(last.end) };
  const existence = existenceIndexOf(before, calendar);
  const children = existingChildIntervals(existence, featureId);
  if (!children.some(({ interval: child }) => child.end !== null && compare(child.end, start, calendar) === 0) ||
    children.some(({ interval: child }) => intersectIntervals([child], [interval], calendar).length > 0)) return after;
  const shapeAt = latestBoundaryBefore(before, start, calendar);
  if (shapeAt === null) return after;
  const slice = existingSliceAt(before, shapeAt, calendar);
  const forest = buildForest(slice.features);
  if (forest.byId.get(featureId)?.kind !== FEATURE_KIND.Aggregate) return after;
  // 延長の写しを作る条件（元の下位領域がこの期間に存在しない）に合わなければ、
  // ふつうの末端地物として残す。
  if (descendantIds(forest, featureId).some((id) =>
    intersectIntervals(existenceIntervals(existence, id), [interval], calendar).length > 0)) return after;
  const built = childrenOutlineShape(forest, sliceVertexStore(slice), featureId, leafPeriodMint(before));
  if (built === undefined) return after;

  for (let i = startIndex; i <= endIndex; i += 1) {
    const entry = entries[i]!;
    const self = selfOf(entry);
    if (self?.kind !== FEATURE_KIND.Leaf || now[i]?.anchor !== entry.anchor) return after;
    const noShape: Shape = { rings: [] };
    const expected = createLeafFeature(featureId, aggregate.attributes, aggregate.color, noShape, commonOptionalOf(aggregate));
    // 自動配色による塗り色と選択色の違いだけは、利用者が直したものとはみなさない。
    // 自動配色の可否・パレット・透明度・境界の色・手動の色と、直轄領の色の印がある記録は、
    // 違えば残す。
    const color = aggregate.color.autoColorEnabled && self.color.autoColorEnabled && self.directDomainColorByUser !== true
      ? applyAutoColors(self.color, aggregate.color.fillColor, aggregate.color.selectedColor)
      : self.color;
    if (JSON.stringify(canonicalFeature({ ...self, color, shape: noShape })) !== JSON.stringify(canonicalFeature(expected)) ||
      !exactCopiedShape(self.shape, entry.anchor.snapshot.vertices, built)) return after;
  }
  // 形の合った歴史の錨を全部、集約地物の写しに戻す。同じ中身の歴史の錨は、後の段で消える。
  const snapshot = prior.anchor.snapshot;
  const series = normalizeSeries(now.map((entry, i) => i < startIndex || i > endIndex ? entry : {
    ...entry,
    anchor: createAnchor(entry.anchor.id, snapshot),
  }), calendar);
  return after.map((h) => h === updated ? { featureId, series } : h);
}
