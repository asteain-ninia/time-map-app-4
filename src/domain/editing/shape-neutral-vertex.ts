// 形を変えない頂点の書き換え（技術方針 §6.24）。
//
// 辺の途中に一直線に並ぶ頂点は、形を作らない。最初からあった記録と後から足した記録は、
// 同じ地図になる。だから、そういう頂点は、同じ辺を同じ座標で持つ全部の面の全部の錨に、
// 錨を増やさずに入れる。隣にだけ入れると、元の地物の辺の途中に隣の頂点が乗る。
//
// - {@link insertCollinearVertex}: 辺 a–b の途中に、一直線の頂点を足す。
// - {@link renameVertexAtSamePoint}: 頂点を、同じ座標にある別の頂点へ付け替える。
// - {@link dropCollinearVertex}: 一直線の頂点を外す。
// - {@link closeOverTime}: 上の処理の中核。書き換えてよい錨を、年の重なりで決める。
//
// 輪への並べ方（{@link edgeIndexFor}・{@link spliceSeamsAfter}）と差し込み
// （{@link insertSeamsIntoFeature} ほか）もここに置き、確定の手順もこれを使う。どの関数も入力を
// 書き換えず、変化が無ければ同じ値を返す。

import { createAnchorSnapshot, type AnchorSnapshot } from '../anchor';
import { effectiveEnd, resolveAt, withEntrySnapshot, type AnchorEntry } from '../anchor-series';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import {
  FEATURE_KIND,
  pruneVertexStore,
  referencedVertexIds,
  withLeafShape,
  withLineVertexIds,
  type Feature,
  type LeafFeature,
  type LineFeature,
} from '../feature';
import { wrapLonDeg } from '../geo/longitude';
import { isStrictEdgeSubdivision } from '../geo/strict-edge-subdivision';
import { samePointAcrossSeam } from '../geo/seam';
import { quantizedEqual } from '../geometry/index';
import { QUANTIZE_SCALE, quantizeScalar } from '../geometry/quantize';
import { stringTupleKey, type FeatureId, type VertexId } from '../ids';
import { liesMidEdge, liesMidSegment } from '../knife/split-geometry';
import type { FeatureHistory } from '../persistence/serialize';
import { createShape, minRingVertexCount, withRingVertexIds, type Ring } from '../ring';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { createVertex, createVertexStore, forEachHeldVertex, getVertex, type Vertex, type VertexStore } from '../vertex';
import { vertexNamesOver, type SnapMark } from '../snap-mark';
import { breaksRingHierarchy, ringHierarchyBreakingEntries } from './edge-insert-guards';
import { ringEdgeSteps, wayOfStep, type EdgeWay } from './edge-way';
import { repointThroughRemap } from './vertex-repoint';
import {
  BoxBuilder,
  REWRITE_BREAK,
  newBreakWithin,
  type Box,
  type RewriteBreak,
  type RewriteScope,
  type RewrittenSpan,
} from './rewrite-breaks';

/** 辺の途中へ入れる頂点: 体と、並べる順を決める座標。 */
export interface SeamInsertion {
  readonly vertex: Vertex;
  readonly coordinate: WorldCoordinate;
}

/** 地物の、辺を持つ入れ物（輪・線）の頂点 id の並びと、最後→最初の辺があるか。 */
export interface EdgeBearingList {
  readonly ids: readonly VertexId[];
  /** 輪は閉じている（最後→最初も辺）。線は開いていて、その辺が無い。 */
  readonly closed: boolean;
  /** 世界を一周する輪か。 */
  readonly circling?: boolean;
}

/** 地物で辺を持つ要素のすべて（面情報は輪ごと、線情報は線 1 本。ほかは無い）。 */
export function vertexIdLists(feature: Feature): readonly EdgeBearingList[] {
  switch (feature.kind) {
    case FEATURE_KIND.Line:
      return [{ ids: feature.vertexIds, closed: false }];
    case FEATURE_KIND.Leaf:
      return (feature as LeafFeature).shape.rings.map((r) => ({
        ids: r.vertexIds,
        closed: true,
        circling: r.circlingSide !== undefined,
      }));
    default:
      return [];
  }
}

/** 同じ輪・線が付け替え元と先の両方を参照する（付け替えると同じ頂点が 2 度並ぶ。FR-32）。 */
export function collapsesOnRepoint(feature: Feature, from: VertexId, to: VertexId): boolean {
  return vertexIdLists(feature).some(({ ids }) => ids.includes(from) && ids.includes(to));
}

/**
 * 多くの組を順に付け替えるときの {@link collapsesOnRepoint}。{@link CollapseTest.join} で付け替えた
 * 後の輪・線として判定する。
 */
export interface CollapseTest {
  (from: VertexId, to: VertexId): boolean;
  join(from: VertexId, to: VertexId): void;
}

/** 地物 `features` の、{@link CollapseTest}。どの輪・線がどの頂点を引くかの表を 1 度だけ作る。 */
export function collapseTest(features: readonly Feature[]): CollapseTest {
  const listsOf = new Map<VertexId, Set<number>>();
  features.flatMap(vertexIdLists).forEach(({ ids }, i) => {
    for (const id of ids) {
      const lists = listsOf.get(id);
      if (lists === undefined) listsOf.set(id, new Set([i]));
      else lists.add(i);
    }
  });
  const test = (from: VertexId, to: VertexId): boolean => [...(listsOf.get(from) ?? [])].some((i) => listsOf.get(to)?.has(i) === true);
  return Object.assign(test, {
    join: (from: VertexId, to: VertexId): void => {
      listsOf.set(to, new Set([...(listsOf.get(to) ?? []), ...(listsOf.get(from) ?? [])]));
      listsOf.delete(from);
    },
  });
}

/**
 * 両端が start と end（向きは問わない）で、まだ切り口の入っていない辺の番号 i（i → i+1）。
 * 無ければ -1。輪は最後→最初も辺に数え、線（`closed = false`）では数えない。
 *
 * 1 点の輪は世界を一周する円で、自分へ戻る辺を 1 本持つ。2 点の輪は 2 本の辺が同じ
 * 組に当たるので、先の辺を返す。向きで選ぶのは {@link uncutEdgeIndexIn}。
 */
export function edgeIndexFor(
  ids: readonly VertexId[],
  startIds: ReadonlySet<VertexId>,
  endIds: ReadonlySet<VertexId>,
  seamIds: ReadonlySet<VertexId>,
  closed: boolean,
): number {
  const n = ids.length;
  const edgeCount = closed ? n : n - 1;
  for (let i = 0; i < edgeCount; i += 1) {
    const a = ids[i];
    const b = ids[(i + 1) % n];
    if (a === undefined || b === undefined) continue;
    if (seamIds.has(a) || seamIds.has(b)) continue; // 既にここで切ってある（当て直しても同じ）。
    const forward = startIds.has(a) && endIds.has(b);
    const backward = endIds.has(a) && startIds.has(b);
    if (forward || backward) return i;
  }
  return -1;
}

/**
 * `ids` の `index`（辺の始点）のすぐ後に、切り口を全部入れる。順は、始点からの距離の近い順。
 * もうある切り口は飛ばすので、当て直しても同じになる。
 *
 * まとめて入れるので、同じ辺に 2 つ以上あっても正しい順に並ぶ。半周以上の辺は、
 * 短いほうの距離では正しく並ばないので、`way` の向きに進んだ経度で並べる。
 */
export function spliceSeamsAfter(
  ids: readonly VertexId[],
  index: number,
  seams: readonly SeamInsertion[],
  store: VertexStore,
  way?: EdgeWay,
): VertexId[] {
  const next = [...ids];
  const present = new Set(ids);
  const toInsert = seams.filter((s) => !present.has(s.vertex.id));
  if (toInsert.length === 0) return next;
  const startId = ids[index];
  const startV = startId === undefined ? undefined : getVertex(store, startId);
  const from = startV?.coordinate;
  const far = (p: WorldCoordinate): number => {
    if (from === undefined) return 0; // 始まりの座標が無い → 渡された順。
    if (way?.long !== true) return squaredDistance(from, p);
    return Math.abs(placedAlongLongWay(p, from, from, way).point.lon - from.lon);
  };
  const ordered = [...toInsert].sort((p, q) => far(p.coordinate) - far(q.coordinate));
  next.splice(index + 1, 0, ...ordered.map((s) => s.vertex.id));
  return next;
}

/**
 * 2 つの座標の平面上の距離の 2 乗（順を決めるだけに使う）。経度の差は短いほうで測る。
 * そのまま引くと、日付変更線をまたぐ辺で遠近が逆になる。
 */
export function squaredDistance(a: WorldCoordinate, b: WorldCoordinate): number {
  const dLon = wrapLonDeg(a.lon - b.lon);
  const dLat = a.lat - b.lat;
  return dLon * dLon + dLat * dLat;
}

/**
 * 辺 a–b を持つ輪・線の選び方。{@link hasUncutEdge} と {@link insertSeamsIntoFeature} に
 * 同じものを渡す。
 */
export interface EdgeHolderOptions {
  /**
   * 真なら面だけを対象にする。面は面とだけ頂点を共有するので、分割・穴あけの切り口で使う。
   * 省けば線も対象にする。
   */
  readonly areasOnly?: boolean;
  /**
   * 真なら、`marks` のどれかをもう引いている輪・線を対象にしない。印が、入れる頂点
   * 1 つの別名のとき（足した頂点の番号と、吸着先の番号）に使う。
   *
   * 印が別々の頂点のとき（分割の切り口の組など）は使わない。輪・線がもう引く頂点だけを飛ばし、
   * 残りは入れる。
   */
  readonly skipListsCitingMarks?: boolean;
}

/** {@link insertSeamsIntoFeature} の選び方。 */
export interface SeamInsertOptions extends EdgeHolderOptions {
  /**
   * 見つけた辺の両端から、その辺へ入れる頂点を選び直す。省略すると `seams` のすべて。空を返した輪・
   * 線には入れない。より新しい歴史の錨では端が動いていることがあるので、その錨の辺に乗る切り
   * 口だけを選ぶのに使う。
   */
  readonly pick?: (edgeStart: VertexId, edgeEnd: VertexId) => readonly SeamInsertion[];
}

/**
 * 頂点を入れる辺の番号（{@link edgeIndexFor}）。対象にしない輪・線と、辺の無い輪・線は -1。
 *
 * 辺の進み方（`edge.way`）が分かっていれば、同じ向きの辺だけを返す。2 点の一周の輪は、
 * 同じ両端の辺を 2 本持つ。半周以上の辺は、同じ両端を短いほうでつなぐ辺とは別の辺になる。
 *
 * 2 本の辺がどちらもちょうど半周の輪では、先に片方へ頂点を入れると、残った辺の進み方を座標から
 * 読めない。同じ両端を結ぶ辺は残った 1 本だけなので、それを返す。
 */
function uncutEdgeIndexIn(
  { ids, closed, circling = false }: EdgeBearingList,
  edge: CollinearEdge,
  marks: ReadonlySet<VertexId>,
  options: EdgeHolderOptions,
  store: VertexStore | undefined,
): number {
  if (options.skipListsCitingMarks === true && ids.some((id) => marks.has(id))) return -1;
  const found = edgeIndexFor(ids, edge.a, edge.b, marks, closed);
  const { way } = edge;
  const pair = circling && ids.length === 2;
  if (found < 0 || way === undefined || store === undefined || ids.length === 1 || !(pair || way.long)) return found;
  const steps = ringEdgeSteps(ids, circling, store);
  if (steps === undefined && !pair) return found;
  const matches = (i: number): boolean => {
    const step = steps?.[i] ?? 0;
    return step !== 0 && (step > 0) === (edge.a.has(ids[i]!) ? way.eastward : !way.eastward);
  };
  return (pair ? [0, 1] : [found]).find(matches) ?? -1;
}

/**
 * 地物の輪・線に、まだ印 `marks` の頂点が入っていない辺 a–b（向きは問わない）があるか。
 * `store` は、辺の進み方で選ぶときの座標に使う。
 */
export function hasUncutEdge(
  feature: Feature,
  edge: CollinearEdge,
  marks: ReadonlySet<VertexId>,
  options: EdgeHolderOptions = {},
  store?: VertexStore,
): boolean {
  if (options.areasOnly === true && feature.kind !== FEATURE_KIND.Leaf) return false;
  return vertexIdLists(feature).some((list) => uncutEdgeIndexIn(list, edge, marks, options, store) >= 0);
}

/**
 * 地物の輪・線のうち辺 a–b を持つものへ、`seams` を辺の始まりから近い順に入れる。分割・穴あけの
 * 切り口、辺に足した頂点、形を変えない頂点が共有する。
 *
 * - `marks` は「この辺はもう切ってある」と読む印。入れる頂点より多いことがあるので、別に渡す。
 * - `store` は辺の端の座標を引くためだけに使う。入れた頂点を頂点の表へ足すのは呼び出し側。
 * - 1 つも入らなければ、同じ値を返す。
 */
export function insertSeamsIntoFeature(
  feature: Feature,
  edge: CollinearEdge,
  marks: ReadonlySet<VertexId>,
  seams: readonly SeamInsertion[],
  store: VertexStore,
  options: SeamInsertOptions = {},
): Feature {
  if (options.areasOnly === true && feature.kind !== FEATURE_KIND.Leaf) return feature;
  const spliced = (list: EdgeBearingList): VertexId[] | null => {
    const i = uncutEdgeIndexIn(list, edge, marks, options, store);
    if (i < 0) return null;
    const { ids } = list;
    const chosen = options.pick === undefined ? seams : options.pick(ids[i]!, ids[(i + 1) % ids.length]!);
    const next = spliceSeamsAfter(ids, i, chosen, store, wayFrom(edge, ids[i]!));
    return next.length === ids.length ? null : next;
  };
  switch (feature.kind) {
    case FEATURE_KIND.Line: {
      const ids = spliced({ ids: feature.vertexIds, closed: false });
      return ids === null ? feature : (withLineVertexIds(feature as LineFeature, ids) as Feature);
    }
    case FEATURE_KIND.Leaf: {
      let changed = false;
      const rings: Ring[] = (feature as LeafFeature).shape.rings.map((ring) => {
        const ids = spliced({ ids: ring.vertexIds, closed: true, circling: ring.circlingSide !== undefined });
        if (ids === null) return ring;
        changed = true;
        return withRingVertexIds(ring, ids);
      });
      return changed ? (withLeafShape(feature as LeafFeature, createShape(rings)) as Feature) : feature;
    }
    default:
      return feature;
  }
}

/**
 * 錨 1 つの記録の、`takes` が選ぶ地物に {@link insertSeamsIntoFeature} を適用する。頂点は、表に同じ
 * 番号が無いときだけ足す。1 つも入らなければ同じ値を返す。
 */
export function insertSeamsIntoSnapshot(
  snap: AnchorSnapshot,
  edge: CollinearEdge,
  marks: ReadonlySet<VertexId>,
  seams: readonly SeamInsertion[],
  takes: (feature: Feature) => boolean,
  options: EdgeHolderOptions = {},
): AnchorSnapshot {
  const missing = seams.filter((s) => getVertex(snap.vertices, s.vertex.id) === undefined).map((s) => s.vertex);
  const store = missing.length === 0 ? snap.vertices : createVertexStore([...snap.vertices.byId.values(), ...missing]);
  let changed = false;
  const features = snap.features.map((f) => {
    if (!takes(f)) return f;
    const out = insertSeamsIntoFeature(f, edge, marks, seams, store, options);
    if (out !== f) changed = true;
    return out;
  });
  return changed ? createAnchorSnapshot(features, store) : snap;
}

/** `accepted[履歴の番号][錨の番号]` が真なら、その錨を書き換えてよい。 */
export type AcceptedAnchors = readonly (readonly boolean[])[];

/**
 * 書き換えてよい錨を、年の重なりで決める。
 *
 * 1. `related` が真の錨を全部集める。
 * 2. そのうち `localOk` が真の錨を候補にする。
 * 3. 候補でない錨と、効く年が重なる候補を外す。外した錨も候補でないほうに数え、
 *    外すものが無くなるまで繰り返す。
 *
 * 同じ年に、片方の面だけに頂点が入るのを防ぐ。端を別々の番号の組で渡すと、付け替えの前と後の
 * 番号が同じ年に別の座標を持つことがある。そのため、頂点が辺の途中に乗らない錨は `related` に
 * 数えないこと。
 *
 * 錨の効く期間は、記録の開始から `effectiveEnd` まで（存在する期間ではない。教訓 §5.114）。
 */
export function closeOverTime(
  histories: readonly FeatureHistory[],
  related: (snapshot: AnchorSnapshot, start: TimePoint) => boolean,
  localOk: (snapshot: AnchorSnapshot, start: TimePoint) => boolean,
  calendar: Calendar,
): AcceptedAnchors {
  const accepted: boolean[][] = histories.map((history) => history.series.entries.map(() => false));
  const candidates: AnchorRef[] = [];
  const refused: AnchorRef[] = [];
  histories.forEach((history, h) => {
    const entries = history.series.entries;
    entries.forEach((entry, e) => {
      const snap = entry.anchor.snapshot;
      if (!related(snap, entry.start)) return;
      const ref = { h, e, start: entry.start, end: effectiveEnd(entries, e, calendar) };
      if (localOk(snap, entry.start)) candidates.push(ref);
      else refused.push(ref);
    });
  });
  for (const c of withoutOverlapping(candidates, refused, calendar)) accepted[c.h]![c.e] = true;
  return accepted;
}

/** 錨 1 つの場所（履歴の番号・錨の番号）と、効く区間（記録の断面）。 */
interface AnchorRef {
  readonly h: number;
  readonly e: number;
  readonly start: TimePoint;
  readonly end: TimePoint | null;
}

/** 候補から、断られた錨と有効な年が重なるものを外す。外した錨と重なるものも、無くなるまで外す。 */
function withoutOverlapping(
  candidates: readonly AnchorRef[],
  refused: readonly AnchorRef[],
  calendar: Calendar,
): readonly AnchorRef[] {
  const overlaps = (p: AnchorRef, q: AnchorRef): boolean =>
    (q.end === null || compare(p.start, q.end, calendar) < 0) &&
    (p.end === null || compare(q.start, p.end, calendar) < 0);
  let remaining = candidates;
  let blockers = refused;
  while (blockers.length > 0) {
    const dropped = new Set(remaining.filter((c) => blockers.some((b) => overlaps(c, b))));
    if (dropped.size === 0) break;
    remaining = remaining.filter((c) => !dropped.has(c));
    blockers = [...dropped];
  }
  return remaining;
}

/**
 * 頂点を入れる辺。両端の番号、その輪・線の頂点の列、2 点以下の一周の輪なら始点から終点への進み
 * 方。
 */
type HeldEdge = readonly [VertexId, VertexId, readonly VertexId[], EdgeWay | undefined];

/** 半周以上の辺 a → b の終点と、その辺の経度の範囲へ移した点 p（連続経度）。 */
export function placedAlongLongWay(
  p: WorldCoordinate,
  a: WorldCoordinate,
  b: WorldCoordinate,
  { eastward }: EdgeWay,
): { readonly end: WorldCoordinate; readonly point: WorldCoordinate } {
  const sign = eastward ? 1 : -1;
  // a から進む向きへ 0 度より大きく 360 度以下。
  const ahead = (lon: number): number => 360 - ((((sign * (a.lon - lon)) % 360) + 360) % 360);
  return {
    end: createCoordinate(a.lon + sign * ahead(b.lon), b.lat),
    point: createCoordinate(a.lon + sign * ahead(p.lon), p.lat),
  };
}

/**
 * 点 p が `way` の向きに進む辺 a → b の途中に乗るか。半周未満の辺と向きの分からない辺は
 * {@link liesMidEdge} で判定する。
 */
export function liesMidWay(p: WorldCoordinate, a: WorldCoordinate, b: WorldCoordinate, way: EdgeWay | undefined): boolean {
  if (way?.long !== true) return liesMidEdge(p, a, b);
  const { end, point } = placedAlongLongWay(p, a, b, way);
  return liesMidSegment(point, a, end);
}

/**
 * 辺 a–b の両端の番号。より新しい錨に付け替えの前の番号が残ることがあるので、どちらの端も番号の
 * 組で渡す。
 */
export interface CollinearEdge {
  readonly a: ReadonlySet<VertexId>;
  readonly b: ReadonlySet<VertexId>;
  /** a から b への進み方。省けば、両端を短いほうでつなぐ辺。 */
  readonly way?: EdgeWay | undefined;
}

/** 辺 `edge` の、端 `start` からの進み方。 */
export const wayFrom = ({ a, way }: CollinearEdge, start: VertexId): EdgeWay | undefined =>
  way === undefined || a.has(start) ? way : { ...way, eastward: !way.eastward };

/**
 * 辺 a–b の両端の番号を、歴史の錨が始まる年ごとに返す（{@link edgeOverTime}）。同じ組なら同じ値を
 * 返す。
 */
export type EdgeOverTime = (start: TimePoint) => CollinearEdge;

/**
 * `at` の年の辺 `edge` の両端を、記録 `marks` に基づいて、ほかの年の番号に読み替える
 * （{@link vertexNamesOver}）。
 */
export function edgeOverTime(
  marks: readonly SnapMark[] | undefined,
  edge: CollinearEdge,
  at: TimePoint,
  calendar: Calendar,
): EdgeOverTime {
  const namesOfA = vertexNamesOver(marks, edge.a, at, calendar);
  const namesOfB = vertexNamesOver(marks, edge.b, at, calendar);
  const made: CollinearEdge[] = [edge];
  return (start) => {
    const a = namesOfA(start);
    const b = namesOfB(start);
    const known = made.find((e) => e.a === a && e.b === b);
    if (known !== undefined) return known;
    const next = { a, b, way: edge.way };
    made.push(next);
    return next;
  };
}

/** 候補が尽きて、T の時点の辺にも入れられなかった頂点が残ったか。 */
export const LEFTOVER = {
  None: 'none',
  TJunction: 'tJunction',
} as const;
export type Leftover = (typeof LEFTOVER)[keyof typeof LEFTOVER];

/** 部品が何も書かなかった理由（`applied` が偽のとき）。 */
export const NOT_APPLIED = {
  /** 書いた（`applied` が真）。 */
  None: 'none',
  /** 頂点が T の時点の辺の上に乗らない（形が変わる）。 */
  OffEdge: 'offEdge',
  /** T の時点で辺の両端の体がどの錨にも無い（確かめられない）。 */
  Unverifiable: 'unverifiable',
  /**
   * より古い年へ入れると、その年に新しい重なりができる。呼び出し側は、操作した年に錨を作って
   * 記録する。
   */
  EarlierOverlap: 'earlierOverlap',
  /**
   * より古い年へ入れると、その年に新しい T 字ができる（同じ境を別の番号の頂点で持つ隣がある）。呼び
   * 出し側は、操作した年に錨を作って記録する。
   */
  EarlierTJunction: 'earlierTJunction',
} as const;
export type NotApplied = (typeof NOT_APPLIED)[keyof typeof NOT_APPLIED];

export interface ShapeNeutralResult {
  readonly histories: readonly FeatureHistory[];
  /** 偽なら、何も書いていない（理由は `notApplied`）。 */
  readonly applied: boolean;
  readonly notApplied: NotApplied;
  /**
   * `tJunction` なら、操作した年に有効な錨のどれかに、入れられなかった頂点がある。データ整合性
   * チェックが、辺の途中に乗る頂点（T 字）として検出する。
   */
  readonly leftover: Leftover;
}

/**
 * 頂点 `vertices` と同じ番号で、同じ点なのに表記だけ違う座標（経度 180 と -180 など）を、
 * 渡された表記へそろえる。経度を 360 度の整数倍だけずらす。ずらしても記録として同じにならない
 * 座標（`quantizedEqual`）は触らない。
 *
 * そろえずに頂点を足すと、同じ年に同じ番号の表記が割れて、データ整合性チェックが食い違いと言う。
 * 形は変わらないので、錨は増やさない。そろえるものが無ければ同じ値を返す。
 */
export function alignVertexNotation(
  histories: readonly FeatureHistory[],
  vertices: readonly Vertex[],
): readonly FeatureHistory[] {
  if (vertices.length === 0) return histories;
  let changed = false;
  const next = histories.map((history) => {
    let touched = false;
    const entries = history.series.entries.map((entry) => {
      const snap = entry.anchor.snapshot;
      let bodies: Vertex[] | undefined;
      for (const vertex of vertices) {
        const body = getVertex(snap.vertices, vertex.id);
        if (body === undefined || quantizedEqual(body.coordinate, vertex.coordinate)) continue;
        if (!samePointAcrossSeam(body.coordinate, vertex.coordinate)) continue;
        const lon = body.coordinate.lon + 360 * Math.round((vertex.coordinate.lon - body.coordinate.lon) / 360);
        const aligned = createVertex(vertex.id, createCoordinate(quantizeScalar(lon), body.coordinate.lat));
        if (!quantizedEqual(aligned.coordinate, vertex.coordinate)) continue;
        bodies ??= [...snap.vertices.byId.values()];
        bodies[bodies.findIndex((v) => v.id === vertex.id)] = aligned;
      }
      if (bodies === undefined) return entry;
      touched = true;
      return withEntrySnapshot(entry, createAnchorSnapshot(snap.features, createVertexStore(bodies)));
    });
    if (!touched) return history;
    changed = true;
    return { featureId: history.featureId, series: { entries } };
  });
  return changed ? next : histories;
}

/**
 * 頂点 `vertices`（どれも T の年に辺 a–b の途中に乗る）を、辺 a–b を持つ全部の錨へ入れる。
 * 錨は増やさず、期間も変えない。
 *
 * 入れる錨の決め方（頂点ごと）:
 * - `takes` が選ぶ地物の輪・線に a と b が続けて並び（向きは問わない）、その錨の座標で頂点が辺の
 *   途中に乗り、まだ引いていない。
 * - その番号を別の座標で持つ錨と、それに年が重なる錨には入れない（{@link closeOverTime}）。
 *   表記だけの違いは、先にそろえる（{@link alignVertexNotation}）。
 * - 頂点が辺の途中に乗らない錨は、その年は頂点の乗る辺を引いていないとみなす。入れる先にも、
 *   ほかの錨を外す理由にもしない。
 * - T より後に始まり、辺の端が動いている錨へは、入れてもその年に新しい重なり・T
 *   字ができないときだけ入れる。`later` ならより新しい錨だけ、`laterMovedEdges` なら、
 *   そのうち端の動いた錨だけを見る。
 * - 辺 a–b を途中の頂点で分けて引く錨には、`scope` が `all` か `exact`（辺を正確に分ける
 *   年だけ）のときに入れる（{@link insertIntoDividedEdges}）。
 *
 * 座標は渡されたとおりに書き、経度を畳まない。畳むのは座標を作る側（`storedCoordinate`）の
 * 仕事で、ここで変えると、同じ番号の記録が錨ごとに割れる（教訓 §5.107）。
 *
 * `finish` は、頂点を入れた後の仕上げ（2 点の一周の輪に残った長い辺を割る）。
 *
 * T の年に頂点が辺の途中に乗らないか、両端の座標が分からなければ、何も書かず `applied` は偽。
 * 変わらない履歴は同じ値を返す。
 */
export function insertCollinearVertex(
  histories: readonly FeatureHistory[],
  edge: CollinearEdge | EdgeOverTime,
  vertices: readonly Vertex[],
  at: TimePoint,
  calendar: Calendar,
  takes: (feature: Feature) => boolean = () => true,
  scope: 'all' | 'exact' | 'later' | 'laterMovedEdges' = 'all',
  finish: (snapshot: AnchorSnapshot, start: TimePoint) => AnchorSnapshot = (snapshot) => snapshot,
): ShapeNeutralResult {
  if (vertices.length === 0) return { histories, applied: true, notApplied: NOT_APPLIED.None, leftover: LEFTOVER.None };
  const notApplied = (why: NotApplied): ShapeNeutralResult => ({ histories, applied: false, notApplied: why, leftover: LEFTOVER.None });
  const edgeFrom: EdgeOverTime = typeof edge === 'function' ? edge : () => edge;
  const ends = edgeEndsAt(histories, edgeFrom(at), at, calendar);
  if (ends === undefined) return notApplied(NOT_APPLIED.Unverifiable);
  if (!vertices.every((v) => liesMidWay(v.coordinate, ends.a, ends.b, edgeFrom(at).way))) return notApplied(NOT_APPLIED.OffEdge);
  const insertedIds: ReadonlySet<VertexId> = new Set(vertices.map((v) => v.id));

  // 錨の中の、辺 a–b に当たる辺。何度も参照するので、記録と端の組ごとに保持しておく。開始が異なる
  // 錨が同じ記録を持つことがある。
  const heldMemo = new WeakMap<AnchorSnapshot, Map<CollinearEdge, readonly HeldEdge[]>>();
  const heldEdges = (snap: AnchorSnapshot, start: TimePoint): readonly HeldEdge[] => {
    const here = edgeFrom(start);
    let memo = heldMemo.get(snap);
    if (memo === undefined) {
      memo = new Map();
      heldMemo.set(snap, memo);
    }
    const known = memo.get(here);
    if (known !== undefined) return known;
    const out: HeldEdge[] = [];
    memo.set(here, out);
    if (!storeHoldsAny(snap.vertices, here.a) || !storeHoldsAny(snap.vertices, here.b)) return out;
    for (const f of snap.features) {
      if (!takes(f)) continue;
      for (const list of vertexIdLists(f)) {
        const { ids } = list;
        const i = uncutEdgeIndexIn(list, here, insertedIds, {}, snap.vertices);
        if (i < 0) continue;
        // 3 点以上で進み方を読めない一周の輪は、片方の半周の辺に頂点を入れた途中の
        // 輪（{@link uncutEdgeIndexIn}）。
        const wayInCircling = (): EdgeWay | undefined => {
          const step = ringEdgeSteps(ids, true, snap.vertices)?.[i];
          if (ids.length > 2) return step === undefined ? wayFrom(here, ids[i]!) : undefined;
          return step === undefined ? undefined : wayOfStep(step);
        };
        const way = list.circling === true ? wayInCircling() : undefined;
        out.push([ids[i]!, ids[(i + 1) % ids.length]!, ids, way]);
      }
    }
    return out;
  };
  // 頂点 v が、その錨の座標で辺 a–b の途中に乗るか。端の座標は問わない。より新しい年に端が辺の線に
  // 沿って動いても、v が辺の上にあれば形は変わらない。
  const carriesAt = ([p, q, , way]: HeldEdge, snap: AnchorSnapshot, v: Vertex): boolean => {
    const vp = getVertex(snap.vertices, p);
    const vq = getVertex(snap.vertices, q);
    if (vp === undefined || vq === undefined) return false;
    if (scope === 'exact') return way === undefined && isStrictEdgeSubdivision(vp.coordinate, vq.coordinate, [v.coordinate]);
    return liesMidWay(v.coordinate, vp.coordinate, vq.coordinate, way);
  };
  // その錨が、v を途中に乗せる辺 a–b を引いているか。引いていない錨は、入れる先にも、ほかの錨を外す
  // 理由にもしない。付け替える前の番号の端だけが動いた錨が、付け替えた後の辺を引く錨を
  // 外してしまうのを防ぐ。
  const carries = (snap: AnchorSnapshot, start: TimePoint, v: Vertex): boolean =>
    heldEdges(snap, start).some((held) => carriesAt(held, snap, v));
  // その錨で頂点 v を入れてよいか（局所の条件）。
  const takesHere = (snap: AnchorSnapshot, start: TimePoint, v: Vertex): boolean => {
    if (heldBodyDiffers(snap.vertices, v)) return false;
    return heldEdges(snap, start).every((held) => {
      if (held[2].includes(v.id)) return false; // 同じ輪に 2 度引かせない。
      return carriesAt(held, snap, v);
    });
  };
  // T より後に始まり、辺の端が T の年と違う点にある錨。
  const endsMovedLater = (entry: AnchorEntry): boolean => {
    if (compare(entry.start, at, calendar) <= 0) return false;
    const snap = entry.anchor.snapshot;
    const here = edgeFrom(entry.start);
    return heldEdges(snap, entry.start).some(([p, q]) =>
      [p, q].some((id) => {
        const body = getVertex(snap.vertices, id);
        return body !== undefined && !samePointAcrossSeam(body.coordinate, here.a.has(id) ? ends.a : ends.b);
      }),
    );
  };
  const laterEntry = (entry: AnchorEntry): boolean =>
    scope === 'laterMovedEdges' ? endsMovedLater(entry) : compare(entry.start, at, calendar) > 0;
  const written = (next: readonly FeatureHistory[], leftover: Leftover): ShapeNeutralResult =>
    ({ histories: next, applied: true, notApplied: NOT_APPLIED.None, leftover });
  const laterOnly = scope === 'later' || scope === 'laterMovedEdges';
  if (laterOnly && !histories.some(({ series }) =>
    series.entries.some((entry) => laterEntry(entry) && heldEdges(entry.anchor.snapshot, entry.start).length > 0),
  )) {
    return written(histories, LEFTOVER.None);
  }

  // 同じ点の別の表記を、足す頂点の表記へそろえてから判定する。足す錨が無ければ、下の return で元の
  // 記録に戻す。
  const aligned = alignVertexNotation(histories, vertices);

  const perVertex = vertices.map((v) =>
    closeOverTime(
      aligned,
      (snap, start) => carries(snap, start, v) || heldBodyDiffers(snap.vertices, v),
      (snap, start) => carries(snap, start, v) && takesHere(snap, start, v),
      calendar,
    ),
  );

  /** 受け入れた錨のうち `into` が選ぶものへ頂点を入れる。 */
  const rewriteAccepted = (into: (entry: AnchorEntry) => boolean): Rewritten => {
    let leftover: Leftover = LEFTOVER.None;
    let changed = false;
    // 頂点が、辺の線からわずかに外れて入った錨（斜めの辺で目盛りに丸めた頂点）。より古い年の
    // 重なりは、これだけを調べる。
    const bent = new Set<AnchorEntry>();
    // 書き換えた歴史の錨の、頂点を入れた辺と頂点の外接矩形（前の年を調べる地物を、この近くに
    // 絞る）。
    const region = new BoxBuilder();
    const next = aligned.map((history, h) => {
      let touched = false;
      const entries = history.series.entries.map((entry, e) => {
        const snap = entry.anchor.snapshot;
        const accepted = vertices.filter((_, k) => perVertex[k]![h]![e] === true);
        // 入れる先から外した歴史の錨も、操作した年に効いていれば、T 字が残るものとして数える。
        const missed = vertices.some(
          (v, k) => carries(snap, entry.start, v) && (perVertex[k]![h]![e] !== true || !into(entry)),
        );
        if (missed && effectiveAt(history.series.entries, e, at, calendar)) leftover = LEFTOVER.TJunction;
        if (accepted.length === 0 || !into(entry)) return entry;
        const seams = accepted.map((v) => ({ vertex: v, coordinate: v.coordinate }));
        const rewritten = insertSeamsIntoSnapshot(snap, edgeFrom(entry.start), insertedIds, seams, takes);
        if (rewritten === snap) return entry;
        touched = true;
        const out = withEntrySnapshot(entry, finish(rewritten, entry.start));
        // 頂点が辺の線にちょうど乗るなら、形は全く変わらないので、より古い年の重なりを調べない。
        if (!accepted.every((v) => heldEdges(snap, entry.start).every((held) => exactlyOnLine(snap, held, v)))) bent.add(out);
        for (const [p, q] of heldEdges(snap, entry.start)) {
          region.add(getVertex(snap.vertices, p)?.coordinate);
          region.add(getVertex(snap.vertices, q)?.coordinate);
        }
        for (const v of accepted) region.add(v.coordinate);
        return out;
      });
      if (!touched) return history;
      changed = true;
      return { featureId: history.featureId, series: { entries } };
    });
    return { next, bent, region: region.box(), leftover, changed };
  };
  if (laterOnly) {
    const { next, leftover } = rewriteWithoutBreaks(aligned, rewriteAccepted, laterEntry, calendar);
    return written(next ?? histories, leftover);
  }
  const everywhere = rewriteAccepted(() => true);
  // 端が動いた後の年の錨へ入れると、新しい重なり・T 字ができるなら入れない。入れなくても、
  // その年の辺は、どの面も頂点を持たないままでそろう。
  const broken = breaksWithin(aligned, everywhere.next, everywhere.bent, everywhere.region, calendar, (entry, old) =>
    endsMovedLater(old) ? { start: entry.start } : undefined,
  );
  const baseInto = broken === REWRITE_BREAK.None ? () => true : (entry: AnchorEntry) => !endsMovedLater(entry);
  let trial = broken === REWRITE_BREAK.None ? everywhere : rewriteAccepted(baseInto);
  // 領土の輪を新しく壊す錨には入れず、残りの年はつなぐ。頂点が辺の線にちょうど乗る錨だけなら、
  // 形は変わらないので調べない。
  //
  // 操作した年に効く錨は外さない。外すと境がそろわず重なりができ、穴のはみ出しを断る検査より先に、
  // 重なりの解決の画面が出る。
  const effectiveEntries = new Set<AnchorEntry>();
  for (const history of aligned) {
    history.series.entries.forEach((entry, e) => {
      if (effectiveAt(history.series.entries, e, at, calendar)) effectiveEntries.add(entry);
    });
  }
  const ringRejected = new Set<AnchorEntry>();
  while (trial.changed && trial.bent.size > 0) {
    const ringBreaking = ringHierarchyBreakingEntries(aligned, trial.next, calendar);
    if (ringBreaking.size === 0) break;
    let grew = false;
    for (const entry of ringBreaking) {
      if (!effectiveEntries.has(entry) && !ringRejected.has(entry)) {
        ringRejected.add(entry);
        grew = true;
      }
    }
    if (!grew) break;
    trial = rewriteAccepted((entry) => baseInto(entry) && !ringRejected.has(entry));
  }
  const { next, bent, region, leftover, changed } = trial;
  // 辺を途中の頂点で分けて引く錨へも入れる。
  const withDivided = (whole: readonly FeatureHistory[]): readonly FeatureHistory[] =>
    insertIntoDividedEdges(whole, holdersOfEdge(histories, edgeFrom, takes), edgeFrom, [ends.a, ends.b], vertices, calendar, takes, scope === 'exact');
  if (!changed) return written(withDivided(histories), leftover);
  const earlier = earlierYearsBreak(aligned, next, bent, region, at, calendar);
  if (earlier !== NOT_APPLIED.None) return notApplied(earlier);
  return written(withDivided(next), leftover);
}

/**
 * 頂点を入れた後の履歴と、入れた錨の控え（{@link insertCollinearVertex}・
 * {@link insertIntoDividedEdges}）。
 */
interface Rewritten {
  readonly next: readonly FeatureHistory[];
  /** 頂点が辺の線からわずかに外れて入った錨。 */
  readonly bent: ReadonlySet<AnchorEntry>;
  /** 書き換えた辺と頂点の外接矩形。 */
  readonly region: Box | undefined;
  readonly leftover: Leftover;
  readonly changed: boolean;
}

/**
 * `candidate` の錨のうち、頂点を入れると新しい重なり・T 字ができるものと、領土の輪を新しく
 * 壊すものを外して入れる。どれにも入れられなければ `next` は undefined。`rewrite` は、
 * 選んだ錨へ入れた結果を返す。
 *
 * `canReduce` を渡すと、壊れる錨は外す前に、入れる頂点を減らして試す（`rewrite` の第
 * 2 引数が真になる）。同じ年に、減らせる錨と減らせない錨があれば、減らせるほうだけを先に減らす。
 * 減らした側まで一緒に外さないため。
 */
function rewriteWithoutBreaks(
  before: readonly FeatureHistory[],
  rewrite: (into: (entry: AnchorEntry) => boolean, reduced: (entry: AnchorEntry) => boolean) => Rewritten,
  candidate: (entry: AnchorEntry) => boolean,
  calendar: Calendar,
  canReduce: (entry: AnchorEntry) => boolean = () => false,
): { readonly next: readonly FeatureHistory[] | undefined; readonly leftover: Leftover } {
  const rejected = new Set<AnchorEntry>();
  const reduced = new Set<AnchorEntry>();
  const canRewrite = (entry: AnchorEntry): boolean => !rejected.has(entry) && candidate(entry);
  const isReduced = (entry: AnchorEntry): boolean => reduced.has(entry);
  let trial = rewrite(canRewrite, isReduced);
  while (trial.changed) {
    const { next, bent, region, leftover } = trial;
    // 頂点が辺の線にちょうど乗る歴史の錨だけなら形は変わらないので、領土リングは調べない。
    const ringBreaking = bent.size === 0 ? new Set<AnchorEntry>() : ringHierarchyBreakingEntries(before, next, calendar);
    if (
      ringBreaking.size === 0 &&
      breaksWithin(before, next, bent, region, calendar, (entry) => ({ start: entry.start })) === REWRITE_BREAK.None
    ) {
      return { next, leftover };
    }
    // 新しい食い違いが生じる期間の歴史の錨を外し、残りの組み合わせでも境が揃うかを確かめる。
    const breaking = new Set<AnchorEntry>(ringBreaking);
    next.forEach((history, h) => {
      if (history === before[h]) return;
      history.series.entries.forEach((entry, e) => {
        const old = before[h]!.series.entries[e]!;
        if (entry === old) return;
        const broken = breaksWithin(before, next, bent, region, calendar, (one) =>
          one === entry ? { start: entry.start } : undefined,
        );
        if (broken !== REWRITE_BREAK.None) breaking.add(old);
      });
    });
    const reducible = [...breaking].filter((entry) => !reduced.has(entry) && !rejected.has(entry) && canReduce(entry));
    if (reducible.length > 0) for (const entry of reducible) reduced.add(entry);
    else {
      const previousSize = rejected.size;
      for (const entry of breaking) rejected.add(entry);
      if (rejected.size === previousSize) break;
    }
    trial = rewrite(canRewrite, isReduced);
  }
  return { next: undefined, leftover: trial.leftover };
}

/** 輪が a–b を途中の点で分けてまっすぐ結ぶとき、その部分の各辺の始まりの添字。 */
function subdivisions(ids: readonly VertexId[], edge: CollinearEdge, store: VertexStore): ReadonlySet<number> {
  const starts = new Set<number>();
  if (edge.way === undefined) {
    for (const [i, id] of ids.entries()) {
      const opposite = edge.a.has(id) ? edge.b : edge.b.has(id) ? edge.a : undefined;
      if (opposite === undefined) continue;
      const start = getVertex(store, id);
      if (start === undefined) continue;
      const middle: WorldCoordinate[] = [];
      for (let k = 1; k < ids.length; k += 1) {
        const next = getVertex(store, ids[(i + k) % ids.length]!);
        if (next === undefined) break;
        if (opposite.has(next.id)) {
          if (middle.length > 0 && isStrictEdgeSubdivision(start.coordinate, next.coordinate, middle)) {
            for (let n = 0; n < k; n += 1) starts.add((i + n) % ids.length);
          }
          break;
        }
        middle.push(next.coordinate);
      }
    }
  }
  return starts;
}

/** どれかの錨で辺 a–b を引く地物。 */
function holdersOfEdge(
  histories: readonly FeatureHistory[],
  edgeFrom: EdgeOverTime,
  takes: (feature: Feature) => boolean,
): ReadonlySet<FeatureId> {
  const out = new Set<FeatureId>();
  for (const { series } of histories) {
    for (const { anchor: { snapshot }, start } of series.entries) {
      const edge = edgeFrom(start);
      if (!storeHoldsAny(snapshot.vertices, edge.a) || !storeHoldsAny(snapshot.vertices, edge.b)) continue;
      for (const f of snapshot.features) {
        if (!out.has(f.id) && takes(f) && hasUncutEdge(f, edge, NO_VERTICES, {}, snapshot.vertices)) out.add(f.id);
      }
    }
  }
  return out;
}

/** 途中の頂点で分かれた辺 1 本（両端の id）と、その途中に乗る頂点。 */
interface DividedEdge {
  readonly p: VertexId;
  readonly q: VertexId;
  readonly vertex: Vertex;
}

/**
 * 頂点 `vertices` を、辺 a–b を途中の頂点で分けて引く錨へも入れる。境の一部をほかの面が削った
 * 年などは、a と b が続けて並ばない。その年の輪の辺を座標で探し、頂点が途中に乗り、辺
 * a–b に沿うもの（{@link runsAlongEdge}）へ入れる。
 *
 * - 対象は、辺 a–b をどれかの錨で引く地物（`holders`）、a–b をまっすぐ分けて引く面と、
 *   分かれた辺を同じ両端で引く隣。たまたま同じ線の上を通るだけの地物には入れない。
 * - 頂点の番号を別の座標で持つ錨と、それに年が重なる錨には入れない（{@link closeOverTime}）。
 * - 新しい重なり・T 字ができる錨と、領土の輪を壊す錨には入れない
 *   （{@link rewriteWithoutBreaks}）。
 * - どの年も分けて引く面には、辺を正確に分ける頂点だけを入れる。端に近くてもよい。
 * - 1〜2 点で世界を一周する輪は見ない。入れた後に長い辺を割る仕上げが要る。
 *
 * 入れる錨が無ければ同じ値を返す。
 */
function insertIntoDividedEdges(
  histories: readonly FeatureHistory[],
  holders: ReadonlySet<FeatureId>,
  edgeFrom: EdgeOverTime,
  ends: readonly [WorldCoordinate, WorldCoordinate],
  vertices: readonly Vertex[],
  calendar: Calendar,
  takes: (feature: Feature) => boolean,
  exactOnly: boolean,
): readonly FeatureHistory[] {
  const entries = histories.flatMap(({ series }) => series.entries.map(({ anchor, start }) => ({ snap: anchor.snapshot, start })));
  const endpoints = ends.map((coordinate) => ({ coordinate }));
  // 半周以上の辺 a–b は、端までの短いほうの線が反対回りになるので、分かれた辺の両端が a–b の
  // 上にあるかで見る。
  const liesAlong = (vertex: Vertex, p: Vertex, q: Vertex, way: EdgeWay | undefined): boolean =>
    way?.long === true
      ? [p, q].every(({ coordinate }) =>
          ends.some((end) => samePointAcrossSeam(end, coordinate)) || liesMidWay(coordinate, ends[0], ends[1], way))
      : runsAlongEdge(vertex, endpoints, { start: p, end: q, way: undefined });
  // 隣が a–b の一部しか持たない場合も、同じ区間の両側に同じ頂点を入れる。面を調べる順にはよらない。
  const cutKey = ({ p, q, vertex }: DividedEdge) => stringTupleKey([...[String(p), String(q)].sort(), String(vertex.id)]);
  const straightCuts = new Set<string>();
  const pairKey = (p: VertexId, q: VertexId): string => stringTupleKey([String(p), String(q)].sort());
  /** 頂点が辺をちょうど分け、入れても形が少しも変わらないか。 */
  const splitsExactly = ({ p, q, vertex }: DividedEdge, store: VertexStore): boolean => {
    const [from, to] = [getVertex(store, p), getVertex(store, q)];
    return from !== undefined && to !== undefined && isStrictEdgeSubdivision(from.coordinate, to.coordinate, [vertex.coordinate]);
  };
  const dividedIn = (feature: Feature, snap: AnchorSnapshot, start: TimePoint, mode: 'straight' | 'holder'): readonly DividedEdge[] => {
    const store = snap.vertices;
    const out: DividedEdge[] = [];
    // 辺 a–b をそのまま引く地物は、両端の番号で探すほうの処理が決める。
    const whole = edgeFrom(start);
    if (hasUncutEdge(feature, whole, NO_VERTICES, {}, store)) return out;
    for (const { ids, closed, circling = false } of vertexIdLists(feature)) {
      if (circling && ids.length <= 2) continue;
      const missing = vertices.filter((v) => !ids.includes(v.id));
      if (missing.length === 0) continue;
      const parts = mode === 'straight' ? subdivisions(ids, whole, store) : undefined;
      if (parts?.size === 0) continue;
      const bodies = ids.map((id) => getVertex(store, id));
      for (let i = 0; i < (closed ? ids.length : ids.length - 1); i += 1) {
        if (parts !== undefined && !parts.has(i)) continue;
        const p = bodies[i];
        const q = bodies[(i + 1) % ids.length];
        if (p === undefined || q === undefined) continue;
        for (const vertex of missing) {
          const { lat } = vertex.coordinate;
          if (lat < Math.min(p.coordinate.lat, q.coordinate.lat) - EDGE_LAT_SLACK) continue;
          if (lat > Math.max(p.coordinate.lat, q.coordinate.lat) + EDGE_LAT_SLACK) continue;
          if (!liesMidEdge(vertex.coordinate, p.coordinate, q.coordinate)) continue;
          const edge = { p: p.id, q: q.id, vertex };
          const close = almostSameSpot(vertex, p) || almostSameSpot(vertex, q);
          if (mode === 'holder' && close && !straightCuts.has(cutKey(edge))) continue;
          if ((mode === 'straight' || close) && !splitsExactly(edge, store)) continue;
          if (!liesAlong(vertex, p, q, whole.way)) continue;
          out.push(edge);
        }
      }
    }
    return out;
  };

  const owners = new Set<FeatureId>();
  const divided = new Map<AnchorSnapshot, DividedEdge[]>();
  /** まっすぐ分けて引く年だけからたどって加えた辺。これが元で境が壊れる錨では、これだけを外す。 */
  const reachedFromStraight = new Set<DividedEdge>();
  /**
   * 地物 `from` の全部の年の分かれた辺を調べ、同じ両端で引く隣へ広げる。`writes` を満たす
   * 辺だけを `divided` に入れる。入れない辺からも隣へ広げる（その隣が、別の年に、
   * 同じ両端のまっすぐな辺を持つことがある）。
   */
  const spread = (from: ReadonlySet<FeatureId>, writes: (edge: DividedEdge, store: VertexStore) => boolean): void => {
    const visited = new Set<FeatureId>();
    const pairs = new Set<string>();
    let found = new Set(from);
    while (found.size > 0) {
      for (const id of found) {
        visited.add(id);
        owners.add(id);
      }
      const fresh: DividedEdge[] = [];
      const seen = new Set<AnchorSnapshot>();
      for (const { snap, start } of entries) {
        if (seen.has(snap)) continue;
        seen.add(snap);
        for (const f of snap.features) {
          if (!found.has(f.id) || !takes(f)) continue;
          for (const edge of dividedIn(f, snap, start, 'holder')) {
            const cuts = divided.get(snap) ?? [];
            if (writes(edge, snap.vertices) && !cuts.some((cut) => cutKey(cut) === cutKey(edge))) divided.set(snap, [...cuts, edge]);
            const key = pairKey(edge.p, edge.q);
            if (!pairs.has(key)) fresh.push(edge);
            pairs.add(key);
          }
        }
      }
      found = new Set();
      for (const { p, q } of fresh) {
        const edge: CollinearEdge = { a: new Set([p]), b: new Set([q]) };
        for (const { snap } of entries) {
          if (!snap.vertices.byId.has(p) || !snap.vertices.byId.has(q)) continue;
          for (const f of snap.features) if (!visited.has(f.id) && takes(f) && hasUncutEdge(f, edge, NO_VERTICES)) found.add(f.id);
        }
      }
    }
  };
  // a–b をそのまま引く年のある面からたどる。斜めの境に目盛りへ丸めて置いた頂点は、辺をちょうど
  // 分けなくても入れる。入れないと、後でその年の形を分割したときに、より新しい年の境が
  // 共有頂点でつながらない。
  spread(holders, (edge, store) => !exactOnly || splitsExactly(edge, store));

  // ある年は a–b の全体、別の年は一部だけを持つ面がある。先に区間を集め、各年の輪で同じ区間を探す。
  const starts = new Set(holders);
  for (const { snap, start } of entries) {
    const edge = edgeFrom(start);
    if (!storeHoldsAny(snap.vertices, edge.a) || !storeHoldsAny(snap.vertices, edge.b)) continue;
    for (const f of snap.features) {
      if (f.kind !== FEATURE_KIND.Leaf || !takes(f)) continue;
      for (const cut of dividedIn(f, snap, start, 'straight')) {
        straightCuts.add(cutKey(cut));
        starts.add(f.id);
      }
    }
  }

  // まっすぐ分けて引く年しか無い面からたどれる辺には、形を変えずに入る頂点だけを入れる。
  // 別の年の斜めの辺は動かさない。
  if (straightCuts.size > 0) {
    const reachedFirst = new Set([...divided.values()].flat());
    spread(starts, splitsExactly);
    for (const edge of [...divided.values()].flat()) if (!reachedFirst.has(edge)) reachedFromStraight.add(edge);
  }
  if (divided.size === 0) return histories;

  const perVertex = vertices.map((v) => {
    const carries = (snap: AnchorSnapshot): boolean => divided.get(snap)?.some(({ vertex }) => vertex === v) === true;
    return closeOverTime(
      histories,
      (snap) => carries(snap) || heldBodyDiffers(snap.vertices, v),
      (snap) => carries(snap) && !heldBodyDiffers(snap.vertices, v),
      calendar,
    );
  });
  const rewrite = (into: (entry: AnchorEntry) => boolean, reduced: (entry: AnchorEntry) => boolean): Rewritten => {
    const bent = new Set<AnchorEntry>();
    const region = new BoxBuilder();
    let changed = false;
    const next = histories.map((history, h) => {
      let touched = false;
      const rewritten = history.series.entries.map((entry, e) => {
        const snap = entry.anchor.snapshot;
        const edges = divided.get(snap)?.filter((edge) =>
          perVertex[vertices.indexOf(edge.vertex)]![h]![e] === true && !(reduced(entry) && reachedFromStraight.has(edge))) ?? [];
        if (edges.length === 0 || !into(entry)) return entry;
        let out = snap;
        const done = new Set<string>();
        for (const { p, q } of edges) {
          const key = stringTupleKey([String(p), String(q)].sort());
          if (done.has(key)) continue;
          done.add(key);
          const seams = vertices
            .filter((v) => edges.some((x) => x.vertex === v && ((x.p === p && x.q === q) || (x.p === q && x.q === p))))
            .map((vertex) => ({ vertex, coordinate: vertex.coordinate }));
          out = insertSeamsIntoSnapshot(
            out, { a: new Set([p]), b: new Set([q]) }, NO_VERTICES, seams, (f) => owners.has(f.id) && takes(f),
          );
        }
        if (out === snap) return entry;
        touched = true;
        const written = withEntrySnapshot(entry, out);
        for (const { p, q, vertex } of edges) {
          if (!exactlyOnLine(snap, [p, q, [], undefined], vertex)) bent.add(written);
          for (const c of [getVertex(snap.vertices, p), getVertex(snap.vertices, q), vertex]) region.add(c?.coordinate);
        }
        return written;
      });
      if (!touched) return history;
      changed = true;
      return { featureId: history.featureId, series: { entries: rewritten } };
    });
    return { next, bent, region: region.box(), leftover: LEFTOVER.None, changed };
  };
  const canReduce = ({ anchor }: AnchorEntry): boolean =>
    divided.get(anchor.snapshot)?.some((edge) => reachedFromStraight.has(edge)) === true;
  return rewriteWithoutBreaks(histories, rewrite, () => true, calendar, canReduce).next ?? histories;
}

const NO_VERTICES: ReadonlySet<VertexId> = new Set();

/** 目盛り 3 つ以内に並ぶ頂点。間へ入れると、目盛りほどの長さの辺ができる。 */
export const almostSameSpot = ({ coordinate: p }: Vertex, { coordinate: q }: Vertex): boolean =>
  Math.max(Math.abs(wrapLonDeg(p.lon - q.lon)), Math.abs(p.lat - q.lat)) < 3.5 / QUANTIZE_SCALE;

/** 緯度で辺を先にふるうときのゆとり（度）。{@link liesMidEdge} の許容より十分に広い。 */
const EDGE_LAT_SLACK = 1e-6;

/**
 * 辺の途中に乗る頂点 `vertex` から、隣の頂点 `neighbours` のどれかへの辺が、その辺に沿うか。
 * 1 点で触れるだけなら偽。
 */
export function runsAlongEdge(
  vertex: Vertex,
  neighbours: readonly Pick<Vertex, 'coordinate'>[],
  { start, end, way }: { readonly start: Vertex; readonly end: Vertex; readonly way: EdgeWay | undefined },
): boolean {
  return neighbours.some(({ coordinate }) =>
    [start, end].some((v) => samePointAcrossSeam(v.coordinate, coordinate) || liesMidWay(v.coordinate, vertex.coordinate, coordinate, undefined)) ||
    liesMidWay(coordinate, start.coordinate, end.coordinate, way));
}

/**
 * T より前の年の錨へ入れた頂点が、その年に新しい重なりか T 字を作るか。作るならその理由を返し、
 * 呼び出し側は、操作した年に錨を立てて書く。
 *
 * 1. 新しい重なり（`EarlierOverlap`）。斜めの辺では、目盛りに丸めた頂点が辺の線からわずかに外へ
 *    出る。境を同じ頂点で共有していない隣が居ると、そこに重なりができる。確定の前の検査は、
 *    T より前の年を見ない。辺の線にちょうど乗った錨は調べない（`bent` に無い）。
 * 2. 新しい T 字（`EarlierTJunction`）。同じ境を別の番号の頂点で持つ隣が居ると、入れた頂点が隣の
 *    辺の途中に乗る。
 *
 * 判定は、開くときの検査と同じ。入れる前からある重なりの組と、同じ年の同じ位置にある T
 * 字は数えない。調べるのは、入れた辺の近くだけ（`rewrite-breaks.ts`）。
 */
function earlierYearsBreak(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  bent: ReadonlySet<AnchorEntry>,
  region: Box | undefined,
  at: TimePoint,
  calendar: Calendar,
): NotApplied {
  const broken = breaksWithin(before, after, bent, region, calendar, (entry) =>
    compare(entry.start, at, calendar) < 0 ? { start: entry.start, until: at } : undefined,
  );
  if (broken === REWRITE_BREAK.Overlap) return NOT_APPLIED.EarlierOverlap;
  return broken === REWRITE_BREAK.TJunction ? NOT_APPLIED.EarlierTJunction : NOT_APPLIED.None;
}

/**
 * 入れた錨が有効な年に、新しい重なりか T 字ができるか。`spanOf` が区間を返す錨だけを、その期間の
 * 終わりまで（`until` が先ならそこまで）調べる。`spanOf` の `old` は、入れる前の錨。
 */
function breaksWithin(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  bent: ReadonlySet<AnchorEntry>,
  region: Box | undefined,
  calendar: Calendar,
  spanOf: (entry: AnchorEntry, old: AnchorEntry) => { readonly start: TimePoint; readonly until?: TimePoint } | undefined,
): RewriteBreak {
  const spans: RewrittenSpan[] = [];
  const changed = new Set<FeatureId>();
  after.forEach((history, h) => {
    if (history === before[h]) return;
    const entries = history.series.entries;
    entries.forEach((entry, e) => {
      const old = before[h]!.series.entries[e]!;
      const span = entry === old ? undefined : spanOf(entry, old);
      if (span === undefined) return;
      const end = effectiveEnd(entries, e, calendar);
      const { start, until } = span;
      const cut = until !== undefined && (end === null || compare(until, end, calendar) < 0) ? until : end;
      spans.push({ start, end: cut, bent: bent.has(entry) });
      const was = new Set(old.anchor.snapshot.features);
      for (const f of entry.anchor.snapshot.features) if (!was.has(f)) changed.add(f.id);
    });
  });
  return newBreakWithin(before, after, { spans, changed, region }, calendar);
}

/** T の年に効く歴史の錨から、辺の両端の座標を取得する。両端がそろう歴史の錨が無ければ undefined。 */
export function edgeEndsAt(
  histories: readonly FeatureHistory[],
  edge: CollinearEdge,
  at: TimePoint,
  calendar: Calendar,
): { readonly a: WorldCoordinate; readonly b: WorldCoordinate } | undefined {
  for (const history of histories) {
    const r = resolveAt(history.series, at, calendar);
    if (r.kind !== 'present') continue;
    const store = r.entry.anchor.snapshot.vertices;
    const va = firstBody(store, edge.a);
    const vb = firstBody(store, edge.b);
    if (va !== undefined && vb !== undefined) return { a: va.coordinate, b: vb.coordinate };
  }
  return undefined;
}

function firstBody(store: VertexStore, ids: ReadonlySet<VertexId>): Vertex | undefined {
  for (const id of ids) {
    const body = getVertex(store, id);
    if (body !== undefined) return body;
  }
  return undefined;
}

/**
 * 頂点の表 `store` が `ids` のどれかを持つか。要素の少ないほうを走査する。関係のない錨を、
 * 地物を見ずに飛ばすために使う。
 */
export function storeHoldsAny(store: VertexStore, ids: ReadonlySet<VertexId>): boolean {
  if (ids.size <= store.byId.size) {
    for (const id of ids) if (store.byId.has(id)) return true;
    return false;
  }
  for (const id of store.byId.keys()) if (ids.has(id)) return true;
  return false;
}

/** 表が、`v` の番号を、記録として違う座標で持つか（教訓 §5.107。経度 180 と -180 は違う記録）。 */
function heldBodyDiffers(store: VertexStore, v: Vertex): boolean {
  const body = getVertex(store, v.id);
  return body !== undefined && !quantizedEqual(body.coordinate, v.coordinate);
}

/**
 * 頂点 v が、辺 (p, q) の線にちょうど乗るか（外積が 0。経度は p の側へ寄せて測る）。乗るなら、
 * 入れても形は全く変わらない。
 */
function exactlyOnLine(snap: AnchorSnapshot, [p, q, , way]: HeldEdge, v: Vertex): boolean {
  const vp = getVertex(snap.vertices, p);
  const vq = getVertex(snap.vertices, q);
  if (vp === undefined || vq === undefined) return false;
  if (way?.long === true) {
    const { end, point } = placedAlongLongWay(v.coordinate, vp.coordinate, vq.coordinate, way);
    return (end.lon - vp.coordinate.lon) * (point.lat - vp.coordinate.lat) ===
      (end.lat - vp.coordinate.lat) * (point.lon - vp.coordinate.lon);
  }
  // 度の値で少しでもずれる点と、目盛りの整数で測ってずれる点は、どちらも重なりの検査へ回す。
  const qLon = vp.coordinate.lon + wrapLonDeg(vq.coordinate.lon - vp.coordinate.lon);
  const vLon = vp.coordinate.lon + wrapLonDeg(v.coordinate.lon - vp.coordinate.lon);
  const cross =
    (qLon - vp.coordinate.lon) * (v.coordinate.lat - vp.coordinate.lat) -
    (vq.coordinate.lat - vp.coordinate.lat) * (vLon - vp.coordinate.lon);
  return cross === 0 && isStrictEdgeSubdivision(vp.coordinate, vq.coordinate, [v.coordinate]);
}

/** 系列の e 番目の錨が `at` に効いているか（記録の断面）。 */
function effectiveAt(entries: readonly AnchorEntry[], e: number, at: TimePoint, calendar: Calendar): boolean {
  const entry = entries[e];
  if (entry === undefined || compare(entry.start, at, calendar) > 0) return false;
  const end = effectiveEnd(entries, e, calendar);
  return end === null || compare(at, end, calendar) < 0;
}

/** 付け替える前に頂点を参照していた歴史の錨 1 つの、効く期間（開始〜`effectiveEnd`）と、付け替えたか。 */
export interface RenamedSpan {
  readonly start: TimePoint;
  readonly end: TimePoint | null;
  readonly renamed: boolean;
}

/** 付け替え 1 組: 頂点 `from` を、T の時点で同じ点にある頂点 `to` へ。 */
export interface VertexRename {
  readonly from: VertexId;
  readonly to: Vertex;
}

export interface RenameResult {
  readonly histories: readonly FeatureHistory[];
  /**
   * 全部の年へ当てた組（`from` → 付け替える前に `from` を参照していた歴史の錨の期間。開始の順）。
   * 吸着の記録を、同じ年の範囲で書き換えるのに使う（`renameInSnapMarks`）。ここに無い組は、何も
   * 書いていない。呼び出し側は、操作した年に歴史の錨を立てて記録する。
   */
  readonly spans: ReadonlyMap<VertexId, readonly RenamedSpan[]>;
}

/**
 * 頂点 `from` を、同じ座標にある頂点 `to` へ、その座標で `from` を引く全部の錨で付け替える。
 * 錨は増やさず、期間も変えない。対象は `takes` が選ぶ地物だけ。頂点の多い面では組が
 * 何千もあるので、まとめて受け取る。決めるのは組ごと。
 *
 * - T だけを付け替えても錨が増えない組は書かない（T より前から続く錨が `from` を引いていない。
 *   `own` の履歴は数えない）。より古い年の記録に触らずに済む。`always` なら書く（存続期間を
 *   延ばしたときの角は、書かないと別々の頂点のまま残る）。
 * - 錨ごとに、`from` が `to` と同じ点（{@link samePointAcrossSeam}）にあるときだけ付け替える。
 *   違う点にある錨は飛ばし、先の錨も見る。
 * - T より前へは、`from` が別の点に居た年の手前までしかさかのぼらない。それより前も替えると、
 *   番号が「`to` → `from` → `to`」と行き来し、間に吸着した面が追う先を決められない。
 * - `to` を別の点で持つ錨（T より前）と、同じ輪・線が両方を引く錨は付け替えられない。
 *   それと年が重なる `from` の錨も付け替えない（{@link closeOverTime} と同じ）。
 * - T に効く `from` の錨が 1 つでも付け替えられなければ、その組は何も書かない。
 * - `to` が T より後に動く分は見ない。追わせるのは呼び出し側（`followVertexTracksAcross`）。
 * - 座標は `to` のものを使う。違いは目盛り 1 つ未満なので、新しい重なりはできない。
 * - 複数の頂点が 1 つの `to` へ寄る組は、1 組ずつ順に当てる。
 *
 * 変わらない履歴は同じ値を返す。
 */
export function renameVertexAtSamePoint(
  histories: readonly FeatureHistory[],
  renames: readonly VertexRename[],
  at: TimePoint,
  calendar: Calendar,
  takes: (feature: Feature) => boolean = () => true,
  own?: FeatureId,
  always = false,
): RenameResult {
  let result = histories;
  const spans = new Map<VertexId, readonly RenamedSpan[]>();
  let rest = renames.filter(({ from, to }) => from !== to.id);
  while (rest.length > 0) {
    // 付け替え先の重ならない組だけを 1 回で当てる。
    const targets = new Set<VertexId>();
    const now: VertexRename[] = [];
    const later: VertexRename[] = [];
    for (const rename of rest) {
      if (targets.has(rename.to.id)) later.push(rename);
      else {
        targets.add(rename.to.id);
        now.push(rename);
      }
    }
    result = renameDistinctTargets(result, now, at, calendar, takes, own, always, spans);
    rest = later;
  }
  return { histories: result, spans };
}

/**
 * {@link renameVertexAtSamePoint} の 1 回分（`renames` の付け替え先はどれも違う）。
 * 当てた組の期間を `spans` に足す。
 */
function renameDistinctTargets(
  histories: readonly FeatureHistory[],
  renames: readonly VertexRename[],
  at: TimePoint,
  calendar: Calendar,
  takes: (feature: Feature) => boolean,
  own: FeatureId | undefined,
  always: boolean,
  spans: Map<VertexId, readonly RenamedSpan[]>,
): readonly FeatureHistory[] {
  interface Citing extends AnchorRef {
    readonly samePoint: boolean;
    readonly ok: boolean;
  }
  // 付け替え先が同じ点の別の表記で記録されていれば、先にそろえる。付け替える錨が無ければ、
  // 元の記録に戻す。
  const aligned = alignVertexNotation(histories, renames.map((r) => r.to));
  const byFrom = new Map(renames.map((r) => [r.from, r]));
  const byTo = new Map(renames.map((r) => [r.to.id, r]));
  const citing = new Map<VertexId, Citing[]>(renames.map((r) => [r.from, []]));
  const blocked = new Map<VertexId, AnchorRef[]>(renames.map((r) => [r.from, []]));

  // 1. 組ごとに、`from` を引く錨と、`to` を別の座標で持つ T より前の錨を集める。
  aligned.forEach((history, h) => {
    const entries = history.series.entries;
    entries.forEach((entry, e) => {
      const { features, vertices } = entry.anchor.snapshot;
      const here: VertexRename[] = [];
      const targets: VertexRename[] = [];
      forEachHeldVertex(vertices, byFrom, (r) => here.push(r));
      forEachHeldVertex(vertices, byTo, (r) => targets.push(r));
      if (here.length === 0 && targets.length === 0) return;
      const ref: AnchorRef = { h, e, start: entry.start, end: effectiveEnd(entries, e, calendar) };
      const beforeT = compare(entry.start, at, calendar) < 0;
      const differs = targets.filter((r) => heldBodyDiffers(vertices, r.to));
      if (beforeT) for (const r of differs) blocked.get(r.from)!.push(ref);
      if (here.length === 0) return;
      // `from` を引くか・同じ輪が `to` も引くか（輪ごとに頂点を 1 度だけ歩く）。
      const cited = new Set<VertexId>();
      const collapses = new Set<VertexId>();
      for (const f of features) {
        if (!takes(f)) continue;
        for (const id of referencedVertexIds(f)) if (byFrom.has(id)) cited.add(id);
        for (const { ids } of vertexIdLists(f)) {
          const ring = new Set(ids);
          for (const id of ring) {
            const r = byFrom.get(id);
            if (r !== undefined && ring.has(r.to.id)) collapses.add(id);
          }
        }
      }
      for (const r of here) {
        if (!cited.has(r.from)) continue;
        const samePoint = samePointAcrossSeam(getVertex(vertices, r.from)!.coordinate, r.to.coordinate);
        citing.get(r.from)!.push({ ...ref, samePoint, ok: samePoint && !differs.includes(r) && !collapses.has(r.from) });
      }
    });
  });

  // 2. 組ごとに、付け替える錨を決める。
  const remapOf = new Map<AnchorEntry, Map<VertexId, VertexId>>();
  const entryOf = (ref: AnchorRef): AnchorEntry => aligned[ref.h]!.series.entries[ref.e]!;
  for (const { from, to } of renames) {
    const refs = citing.get(from)!;
    const atT = refs.filter((r) => effectiveAt(aligned[r.h]!.series.entries, r.e, at, calendar));
    const splits = atT.some((r) => compare(r.start, at, calendar) < 0 && aligned[r.h]!.featureId !== own);
    if (!splits && !always) continue;
    let floor: TimePoint | undefined;
    for (const r of refs) {
      if (r.samePoint || compare(r.start, at, calendar) >= 0) continue;
      if (floor === undefined || compare(r.start, floor, calendar) > 0) floor = r.start;
    }
    const isCandidate = (r: Citing): boolean => r.ok && (floor === undefined || compare(r.start, floor, calendar) >= 0);
    const renamed = new Set(
      withoutOverlapping(
        refs.filter(isCandidate),
        [...refs.filter((r) => r.samePoint && !isCandidate(r)), ...blocked.get(from)!],
        calendar,
      ),
    );
    if (atT.some((r) => !renamed.has(r))) continue;
    for (const ref of renamed) {
      const entry = entryOf(ref);
      const remap = remapOf.get(entry) ?? new Map<VertexId, VertexId>();
      remapOf.set(entry, remap.set(from, to.id));
    }
    spans.set(
      from,
      refs
        .map((r) => ({ start: r.start, end: r.end, renamed: renamed.has(r) }))
        .sort((p, q) => compare(p.start, q.start, calendar)),
    );
  }
  if (remapOf.size === 0) return histories;

  // 3. 錨ごとに 1 度だけ書き換える。
  return aligned.map((history) => {
    if (!history.series.entries.some((entry) => remapOf.has(entry))) return history;
    const entries = history.series.entries.map((entry) => {
      const remap = remapOf.get(entry);
      if (remap === undefined) return entry;
      const snap = entry.anchor.snapshot;
      const features = snap.features.map((f) => (takes(f) ? repointThroughRemap(f, remap) : f));
      // `takes` でない地物が引き続ける古い頂点の体は残す。
      const kept = new Set<VertexId>(features.flatMap((f) => (takes(f) ? [] : referencedVertexIds(f))));
      const bodies = [...snap.vertices.byId.values()].filter((v) => !remap.has(v.id) || kept.has(v.id));
      for (const from of remap.keys()) {
        const { to } = byFrom.get(from)!;
        if (getVertex(snap.vertices, to.id) === undefined) bodies.push(to);
      }
      return withEntrySnapshot(entry, createAnchorSnapshot(features, createVertexStore(bodies)));
    });
    return { featureId: history.featureId, series: { entries } };
  });
}

/** 輪の中での頂点の役割。参照されていない・出現するすべての箇所で両隣と一直線・どこかで角。 */
export type RingRole = 'absent' | 'mid' | 'corner';

/** 輪 `ring` での頂点 `v` の役。座標が分からなければ、角とみなして消さない。 */
export function roleInRing(ring: Ring, v: VertexId, store: VertexStore): RingRole {
  let role: RingRole = 'absent';
  const ids = ring.vertexIds;
  const n = ids.length;
  for (let i = 0; i < n; i += 1) {
    if (ids[i] !== v) continue;
    // 最小の点数（普通の輪は 3 点、一周の輪は 1 点）の輪から消すと輪にならない。
    if (n <= minRingVertexCount(ring)) return 'corner';
    const p = getVertex(store, v)?.coordinate;
    const a = getVertex(store, ids[(i + n - 1) % n]!)?.coordinate;
    const b = getVertex(store, ids[(i + 1) % n]!)?.coordinate;
    if (p === undefined || a === undefined || b === undefined) return 'corner';
    // 外した後に 2 点以下になる一周の輪では、両隣を結ぶ辺が半周以上になりうるので、現在の 2 本の
    // 辺の向きで決める。
    const steps = ring.circlingSide !== undefined && n <= 3 ? ringEdgeSteps(ids, true, store) : undefined;
    const way = steps === undefined ? undefined : wayOfStep(steps[(i + n - 1) % n]! + steps[i]!);
    if (!liesMidWay(p, a, b, way)) return 'corner';
    role = 'mid';
  }
  return role;
}


/**
 * 一直線上の頂点を、外せる歴史の錨からまとめて外す。`takes` が選ばない地物も、その頂点を
 * 参照するなら、外さない理由に含める。点・線、角、より新しい年に別の点へ動いた歴史の錨と、それらに
 * 年が重なる歴史の錨は残す。
 */
export function dropCollinearVertex(
  histories: readonly FeatureHistory[],
  id: VertexId,
  at: TimePoint,
  calendar: Calendar,
  takes: (feature: Feature) => boolean = () => true,
): readonly FeatureHistory[] {
  const current = histories.flatMap(({ series }) => {
    const resolved = resolveAt(series, at, calendar);
    return resolved.kind === 'present' ? [resolved.entry.anchor.snapshot.vertices] : [];
  }).map((store) => getVertex(store, id)).find((body) => body !== undefined);
  if (current === undefined) return histories;
  // 同じ点の別の表記は、今の表記へそろえてから判定する。外す歴史の錨が無ければ、元の記録に戻す。
  const aligned = alignVertexNotation(histories, [current]);

  const holders = new WeakMap<AnchorSnapshot, readonly Feature[]>();
  const following = new WeakSet<AnchorSnapshot>();
  for (const { series: { entries } } of aligned) {
    entries.forEach((entry, i) => {
      const snap = entry.anchor.snapshot;
      if (!snap.vertices.byId.has(id)) return;
      if (!holders.has(snap)) holders.set(snap, snap.features.filter((f) => referencedVertexIds(f).includes(id)));
      const end = effectiveEnd(entries, i, calendar);
      if (end === null || compare(at, end, calendar) < 0) following.add(snap);
    });
  }

  const rewrites = new WeakMap<AnchorSnapshot, AnchorSnapshot>();
  const accepted = closeOverTime(
    aligned,
    (snap) => (holders.get(snap)?.length ?? 0) > 0,
    (snap) => {
      const body = getVertex(snap.vertices, id)!;
      if (following.has(snap) && !quantizedEqual(body.coordinate, current.coordinate)) return false;
      const features = snap.features.map((f) => {
        if (!holders.get(snap)!.includes(f)) return f;
        if (f.kind !== FEATURE_KIND.Leaf || !takes(f)) return undefined;
        const rings = f.shape.rings.map((r) => ringWithoutCollinearVertex(r, id, snap.vertices));
        if (!rings.every((r) => r !== undefined)) return undefined;
        return withLeafShape(f, createShape(rings));
      });
      if (!features.every((f) => f !== undefined)) return false;
      rewrites.set(snap, createAnchorSnapshot(features, pruneVertexStore(snap.vertices, features)));
      return true;
    },
    calendar,
  );

  if (!accepted.some((entries) => entries.some(Boolean))) return histories;
  const next = aligned.map((history, h) => {
    if (!accepted[h]!.some(Boolean)) return history;
    const entries = history.series.entries.map((entry, e) => accepted[h]![e]
      ? withEntrySnapshot(entry, rewrites.get(entry.anchor.snapshot)!)
      : entry);
    return { ...history, series: { entries } };
  });
  return breaksCollinearRewrite(aligned, next, calendar) ? histories : next;
}

/**
 * 輪から、一直線上の頂点 `id` を外す。含まれていなければ同じ輪、外せなければ undefined。同じ頂点を
 * 2 度参照する輪は、ここでは外さない（利用者による削除 `shared-vertex-delete.ts` では、すべての
 * 箇所で途中にあるなら外す）。
 */
function ringWithoutCollinearVertex(ring: Ring, id: VertexId, store: VertexStore): Ring | undefined {
  const ids = ring.vertexIds;
  const i = ids.indexOf(id);
  if (i < 0) return ring;
  if (ids.lastIndexOf(id) !== i || roleInRing(ring, id, store) !== 'mid') return undefined;
  return withRingVertexIds(ring, ids.filter((v) => v !== id));
}

/**
 * 錨の期間を変えない書き換えが、領土の輪の検査に新しく違反するか、新しい重なり・T 字を作るか。
 *
 * 調べるのは、足した・外した頂点とその両隣の近くだけ。直轄領の頂点の表は上位領域の全体に
 * 広がるので、表の全体を範囲にすると、中の全部の下位領域を調べることになる。
 */
export function breaksCollinearRewrite(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  calendar: Calendar,
): boolean {
  if (before === after) return false;
  if (breaksRingHierarchy(before, after, calendar)) return true;
  return newBreakWithin(before, after, rewriteScopeOf(before, after, calendar), calendar) !== REWRITE_BREAK.None;
}

/**
 * 検査する範囲。記録が変わった錨の期間、形の変わった地物、足した・外した頂点とその両隣を囲む
 * 矩形。`before` と `after` は、履歴と錨の並びが同じこと。
 */
export function rewriteScopeOf(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  calendar: Calendar,
): RewriteScope {
  const spans: RewrittenSpan[] = [];
  const region = new BoxBuilder();
  const changed = new Set<FeatureId>();
  after.forEach((history, h) => {
    if (history === before[h]) return;
    const entries = history.series.entries;
    entries.forEach((entry, e) => {
      const was = before[h]!.series.entries[e]!.anchor.snapshot;
      const now = entry.anchor.snapshot;
      if (was === now) return;
      let bent = false;
      for (const f of now.features) {
        const old = was.features.find((x) => x.id === f.id);
        if (old === f) continue;
        changed.add(f.id);
        if (!addChangedEdges(region, old, was, f)) bent = true;
        if (!addChangedEdges(region, f, now, old)) bent = true;
      }
      spans.push({ start: entry.start, end: effectiveEnd(entries, e, calendar), bent });
    });
  });
  return { spans, changed, region: region.box() };
}

/**
 * `feature` の頂点のうち `other` が参照しないものと、その両隣の座標を `region` に追加する。全部が
 * 両隣を結ぶ線にちょうど乗る（形が全く変わらない）なら真。
 */
function addChangedEdges(
  region: BoxBuilder,
  feature: Feature | undefined,
  snap: AnchorSnapshot,
  other: Feature | undefined,
): boolean {
  if (feature === undefined) return false;
  const kept = new Set(other === undefined ? [] : referencedVertexIds(other));
  let exact = true;
  for (const { ids } of vertexIdLists(feature)) {
    ids.forEach((id, i) => {
      if (kept.has(id)) return;
      const prev = ids[(i - 1 + ids.length) % ids.length]!;
      const next = ids[(i + 1) % ids.length]!;
      const body = getVertex(snap.vertices, id);
      for (const v of [prev, id, next]) region.add(getVertex(snap.vertices, v)?.coordinate);
      if (body === undefined || !exactlyOnLine(snap, [prev, next, ids, undefined], body)) exact = false;
    });
  }
  return exact;
}
