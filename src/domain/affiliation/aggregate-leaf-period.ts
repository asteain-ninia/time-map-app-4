// 集約地物の、下位領域の居ない区間を、隣の年の下位領域を合わせた形（外形）の末端地物にする（B74・B151）。
//
// 所有者の答え（2026-12-10。`docs/ui-redesign/README.md` の A の表の B74 の行）:
//   - 集約地物の開始年を、下位領域ができた年より前へ動かした期間は、下位領域ができた最初の年の、下位領域を合わせた
//     形を写した末端地物にする。下位領域は延ばさない。
//   - 終了年を、下位領域が全部終わった年より後ろへ延ばした期間も同じく、最後の年の下位領域を合わせた形の末端地物
//     として続く。
//
// 存続期間の編集（`interval-edit.ts` の `editFeatureInterval`）と、読み込みの修復の「末端地物にする」（B151。
// B74-3 で `persistence/repair.ts` から呼ぶ）が通す 1 本（開発ガイド §5.44）。形の作り方を 2 つに分けない。
//
// 形の作り方:
//   1. 写す年に存在する地物と頂点の表を作る。
//   2. 下位領域の和を取る（`resolveFeatureArea`）。和は 1 つの連続の枠に揃え（`alignMultiPolygon`。§5.107・5.108）、
//      集合演算が消した下位領域の角を辺へ戻し、経度 180 度以上の辺を刻む（`geo/long-edge.ts`）。世界を一周する輪が
//      あれば、一周の輪を含む面の和を取る（`world-ring/feature-world-area.ts`）。
//   3. 頂点と輪を作る（`buildLandShape`。使い回す頂点は渡さない ―― 時期が違うので下位領域と頂点を共有する
//      理由が無く、食い違いの検査の種を増やさない）。組み立てた形を読み直して面積を確かめる（`shapeKeepsLand`）。
//   4. 末端地物を組む。id・名前・種別ラベル・色・上位領域・作業メモ・参照名を全部写す（`commonOptionalOf`。§5.17）。
//   5. 区間の境で系列を割り、区間の中の錨の集約地物を、その末端地物に置き換える（`splitSeriesAt`）。
//
// 採番は呼ぶ側が渡す（{@link leafPeriodMint}。プロジェクトの id を避ける決定的な採番なので、予告と確定が同じ id に
// なる）。純粋。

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
import { netLonLatArea } from '../promotion/subtract-across-seam';
import type { BuiltDirectDomainShape } from '../promotion/direct-domain';
import { buildLandShape, shapeKeepsLand, type Land } from '../promotion/land';
import type { Shape } from '../ring';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { createVertexStore, type VertexStore } from '../vertex';
import { resolveFeatureWorldArea } from '../world-ring/feature-world-area';
import { isCalculable } from '../world-ring/world-land';

import { canonicalFeature } from './absorb-repeated-anchors';
import { endsBefore, insideAny, intersectIntervals, splitSeriesAt, type TimeInterval } from './series-intervals';

/** 末端地物にする区間の形を、どちら側の年から写すか。 */
export const LEAF_PERIOD_SOURCE = {
  /** 区間の終わりの年（下位領域ができた最初の年）の形。開始年を前へ動かした期間。 */
  Following: 'following',
  /**
   * 区間の始まりの直前の年（下位領域が存在した最後の状態）の形。終了年をより新しい年へ延ばした期間
   * （途中の空白期間も含む）。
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
   * 形を取得した年。`Following` なら区間の終わり（下位領域ができた最初の年）。`Preceding` なら区間の始まりより
   * 古い年のうち、最も新しい記録の境目の年（そこから区間の始まりまで、どの地物の状態も変わらない）。
   */
  readonly shapeAt: TimePoint;
}

/** {@link makeAggregateLeafPeriod} が断る理由（`anchor-series.ts` の `RejectReason` の一部と同じ形）。 */
export type LeafPeriodRefusal =
  | { readonly code: 'leafPeriodShapeUnresolved' }
  | { readonly code: 'leafPeriodChildrenPresent' | 'leafPeriodFormerChildrenPresent'; readonly featureIds: readonly FeatureId[] };

export type AggregateLeafPeriodResult =
  | { readonly ok: true; readonly histories: readonly FeatureHistory[]; readonly leafPeriod: LeafPeriod }
  | { readonly ok: false; readonly reason: LeafPeriodRefusal };

/**
 * 末端地物の形（頂点・輪）に対する決定的な採番。`histories` のどこかにある id と `avoidIds` を避ける（時刻は 0 で
 * 固定。`promotion/materialize-over-time.ts` の `deterministicMint`）。同じ入力からは同じ id が生成されるため、
 * 実行前のプレビューと確定で同じ記録になる。1 回の編集で区間を 2 つ以上作るときは、id の衝突を避けるため同じ採番を
 * 使い回す。`avoidIds` は、記録には無いが避けるべき id（吸着情報が指す頂点。B213）。
 */
export function leafPeriodMint(
  histories: readonly FeatureHistory[],
  avoidIds?: ReadonlySet<string>,
): (prefix: string) => string {
  return deterministicMint({ histories }, avoidIds);
}

/** `t` より前で、いちばん遅い記録の境目（どれかの錨の始まりか、効く終わり）。無ければ null。 */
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

/**
 * 集約地物 `id` の下位領域の和を、保存可能な形の土地として返す。解決できない・土地が無い・保存できない場合は
 * undefined を返す。
 */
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
  if (countLongEdgesInMultiPolygon(shape) > 0) return undefined;
  return { kind: 'planar', shape, area: netLonLatArea(aligned) };
}

/** 年 `shapeAt` の、集約地物 `aggId` の下位領域の和を写した末端地物の形。作れないなら undefined。 */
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
 * 輪が同じ種類で、同じ点を同じ向きに回るかを判定する（開始頂点は問わない）。片方だけにある点が、ほかの点を結ぶ辺の
 * 途中に乗っているだけなら、形は同じなので差異とみなさない（隣に面を描くと、アプリが辺の途中に頂点を
 * 足すことがある）。
 */
function sameRing(a: RingPoints, b: RingPoints): boolean {
  const [p, q] = [withoutMidEdge(a, b), withoutMidEdge(b, a)];
  const n = p.length;
  return a.type === b.type && n === q.length &&
    q.some((_, offset) => p.every((point, i) => point.key === q[(i + offset) % n]!.key));
}
/** `ring` の点から、`other` に無く、`other` にもある両隣を結ぶ辺の途中に乗っている点を除いたもの。 */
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
 * 地物 `aggId` の末端地物の記録 `entry` の形が、それより古い年に最後に存在した下位領域を合わせた形
 * （{@link makeAggregateLeafPeriod} が `Preceding` で写す形）と同じかを判定する。`entry` の始まりの年に下位領域が
 * 存在すれば偽。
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
  // 下位領域が最後に居なくなった年。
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
 * 集約地物 `aggId`（自分の系列を持つ）の区間 `interval` を、`source` の側の年の下位領域を合わせた形の末端地物にする。
 * `interval` は下位領域の居ない区間であること（`interval-edit.ts` の `emptyAggregateIntervals` が返す区間の中）。
 *
 * 断るのは次の 2 つ。
 * - 写す形が作れない（写す年に、この集約地物か下位領域が居ない・和が解けない・保存できる形にならない）。
 * - 写す形の元になる下位領域（写す年の子孫）が、`interval` の中にすでに地物として居る（質問 b。README の B-2 の
 *   仮決定 4: 開始年を動かさずに理由を言う）。開始の側（`Following`）は `leafPeriodChildrenPresent`（後の下位領域が
 *   既に居る）、終わりの側（`Preceding`）は `leafPeriodFormerChildrenPresent`（元の下位領域がほかの上位領域の下や
 *   最上位としてまだ居る）。終わりの側も同じく断るのは、所有者の答え「終了年の側は始まりの側と同じにする」による
 *   進め役の決定（2026-12-11）。重なる下位領域ごとに競合解決プロセスを出す形（質問 b の (ア)）は採らない。
 *
 * 書き換えるのは、この集約地物自身の歴史の、区間の中の錨だけ（記録の置き場は自分の歴史の錨の 1 通り。B58。ほかの
 * 地物の記録は、この歴史の錨には載っていない）。区間の外の記録は変えない。純粋。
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

  // 質問 b: 写す形の元になる下位領域が、区間内にすでに存在するなら断る（開始側・
  // 終了側のどちらも）。
  const existence = existenceIndexOf(histories, calendar);
  const present = descendants.filter((id) => intersectIntervals(existenceIntervals(existence, id), [interval], calendar).length > 0);
  if (present.length > 0) {
    const code = source === LEAF_PERIOD_SOURCE.Following ? 'leafPeriodChildrenPresent' : 'leafPeriodFormerChildrenPresent';
    return { ok: false, reason: { code, featureIds: present } };
  }

  // 2・3. 下位領域の和を、保存できる連続の形にし、頂点と輪を作る（下位領域の頂点は使い回さない）。読み直した面積を確かめる。
  const built = childrenOutlineShape(forest, store, aggId, mint);
  if (built === undefined) return unresolved;

  // 5. 区間の境で割ってから置き換える。
  const index = histories.findIndex((h) => h.featureId === aggId);
  const own = histories[index];
  if (own === undefined) return unresolved;
  let series = splitSeriesAt(own.series, aggId, interval.start, calendar);
  if (interval.end !== null) series = splitSeriesAt(series, aggId, interval.end, calendar);

  // 4. 末端地物（同じ id。全部の欄を写す）。区間の中の錨ごとに、その錨の集約地物の欄から組む。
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
 * 採番だけを除いて写した形の記録を比べる。輪の並び・親の輪・極の側・角の並び・頂点の共有・座標が全部同じでなければ、
 * 写したままとは断定しない（経度 ±180 度の表記差は同じ点）。錨の削除の判定（`copiesFormerChildren`）とは違い、辺の途中の角を省く比較もしない。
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
 * B994（所有者 2026-12-30）: 終了年を消した末端地物が、国の終わりを延ばしたときの写しのままなら、下位領域を
 * 失った集約地物の記録に戻す。印は保存しない。直前の集約地物からの切れ目のない続きと、現在の下位領域から
 * 作り直した写しを照合する。自動配色の塗り色・選択色以外に違いがある、又は証拠がそろわないなら、解除された末端地物の記録を残す。
 * 開始側の延長・錨の削除・通常の面の終了年の解除は扱わない。より新しい別の記録も動かさない。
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

  // 直前の集約地物まで、途切れずに続く末端地物をひと続きとして読む。途中に別の内容があれば一部だけ戻さない。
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
  // 同じ［保存］の次の操作で欄を直す年も、すでに直した写しと同じく残す（開始をずらした別の操作には及ばない）。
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
  // そもそも延長の写しを作る条件（元の下位領域も期間内に居ない）が満たされなければ、通常の末端地物として残す。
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
    // B994: 自動配色による塗り色・選択色の差だけは、利用者が写しを直した証拠にならない。自動配色の許可、
    // パレット・透明度・境界色と手動で選んだ色は引き続き厳密に見る。直轄領の色の印がある記録も含めて守る。
    const color = aggregate.color.autoColorEnabled && self.color.autoColorEnabled && self.directDomainColorByUser !== true
      ? applyAutoColors(self.color, aggregate.color.fillColor, aggregate.color.selectedColor)
      : self.color;
    if (JSON.stringify(canonicalFeature({ ...self, color, shape: noShape })) !== JSON.stringify(canonicalFeature(expected)) ||
      !exactCopiedShape(self.shape, entry.anchor.snapshot.vertices, built)) return after;
  }
  // 形が一致したすべての錨を、同じ欄を持つ集約地物の写しに戻す。後段の同じ中身の錨を吸収する処理に任せる。
  const snapshot = prior.anchor.snapshot;
  const series = normalizeSeries(now.map((entry, i) => i < startIndex || i > endIndex ? entry : {
    ...entry,
    anchor: createAnchor(entry.anchor.id, snapshot),
  }), calendar);
  return after.map((h) => h === updated ? { featureId, series } : h);
}
