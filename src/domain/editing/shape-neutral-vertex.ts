// 形を変えない頂点の書き換え（B368。所有者の答え 2026-12-11「境を 1 本に保つために隣の面情報の境へ頂点を入れるとき、
// 歴史の錨を増やさない」）。決まりは `docs/技術方針.md` §6.24。
//
// 辺の途中に一直線に並ぶ頂点は形を作らないので、「最初からその頂点があった」記録と「後から足した」記録は同じ地図に
// なる（原則 3）。そこで、そういう頂点の出入りは、年を分けて持たない。同じ辺を同じ座標で持つ全部の面情報の全部の
// 歴史の錨に、錨を挿さずに入れる。隣の前の錨にだけ入れると、元の地物の辺の途中に隣の頂点が乗る逆向きの T 字になる
// （計画 §2.1）。
//
// - `insertCollinearVertex`: 入れる。辺 a–b の途中に、一直線の頂点を足す。
// - `renameVertexAtSamePoint`: 付け替える。頂点の id を、同じ座標にある別の頂点の id に替える。
// - `closeOverTime`: 中核。関係する錨を全部の履歴から集め、局所の条件で候補にし、年の重なりで閉じる。区間は記録の
//   断面（錨の開始〜次の錨の開始か書かれた終わり。`effectiveEnd`）で数える（教訓 §5.114）。
//
// 輪への並べ方（`edgeIndexFor`・`spliceSeamsAfter`・`vertexIdLists`・`squaredDistance`）と、それを地物 1 つ・錨の写し 1 つへ
// 当てる差し込み（`hasUncutEdge`・`insertSeamsIntoFeature`・`insertSeamsIntoSnapshot`）もここに置き、確定の手順
// （`apply-carve-proposal.ts` の分割の切り口・`shared-edge-insert.ts` の辺に足した頂点）はここから読む。並べ方と差し込みの写しを作らない（教訓 §5.44）。
//
// 純粋。入力を書き換えず、変化が無ければ同じ値を返す。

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

// --- 輪への並べ方（分割の切り口・辺に足した頂点・この部品が共有する） ---------------------------------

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

/** 地物の、辺を持つ入れ物の全部（面情報は輪ごと、線情報は線 1 本。ほかは無い）。 */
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

/** 同じ輪・線が付け替え元と先を両方引く（付け替えると同じ頂点が 2 度並ぶ。FR-32）。 */
export function collapsesOnRepoint(feature: Feature, from: VertexId, to: VertexId): boolean {
  return vertexIdLists(feature).some(({ ids }) => ids.includes(from) && ids.includes(to));
}

/** たくさんの組を順に付け替えるときの {@link collapsesOnRepoint}。{@link CollapseTest.join} で付け替えた後の輪・線として答える。 */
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
 * 両端が (start,end) の id の組に向きを問わず一致し、まだ切り口の入っていない辺の番号 i を返す（辺は i → i+1。輪は
 * 最後→最初も辺）。開いた線には最後→最初の辺がないため、`closed = false` なら n-1 本だけを調べる（存在しない辺に
 * 頂点を入れない）。1 点の輪は世界を一周する円で、自分へ戻る辺を 1 本持つ。2 点の輪は 2 本の辺が同じ組に
 * 一致するため、先の辺（短いほう）を返す。向きで選ぶのは {@link uncutEdgeIndexIn}。見つからなければ -1。純粋関数。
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
 * 配列 `ids` の `index`（辺の始点）のすぐ後に、切り口の id をすべて挿入する。順は、辺の始点の頂点（`store` から
 * 取得する）からの距離が近い順。既に含まれている切り口はスキップする（再適用しても同じ結果になる）。1 回で
 * 挿入するので、同じ辺の途中に頂点が 2 つ以上あっても、すべて正しい順で入る。半周以上の辺は短いほうの距離では
 * 正しく並ばないため、`way`（始点からの進み方）の向きに進んだ経度で並べる。純関数。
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
 * 2 つの座標の平面上の距離の 2 乗（順を決めるだけなので、単調なら足りる）。
 *
 * 経度の差は最短の向きで測る（B113）。頂点の体は [-180, 180) に畳んであるので、継ぎ目をまたぐ辺の
 * 向こう側の切り口を素の差で測ると、遠いほうが近いと読まれ、隣の輪へ逆の順に差し込まれる。
 */
export function squaredDistance(a: WorldCoordinate, b: WorldCoordinate): number {
  const dLon = wrapLonDeg(a.lon - b.lon);
  const dLat = a.lat - b.lat;
  return dLon * dLon + dLat * dLat;
}

/** 辺 a–b を持つ輪・線の選び方（{@link hasUncutEdge} と {@link insertSeamsIntoFeature} で同じものを渡す）。 */
export interface EdgeHolderOptions {
  /**
   * 真なら面情報だけを対象にする。分割・穴あけの切り口で使う（分ける対象は面情報で、面情報は面情報とだけ頂点を
   * 共有するため。FR-30）。省略すると線情報と面情報を対象にする。
   */
  readonly areasOnly?: boolean;
  /**
   * 真なら、印 `marks` のどれかを既に引く輪・線は、辺 a–b を持っていても相手にしない。印が **入れる頂点 1 つの別名** の
   * とき（辺に足した頂点: 足した頂点の id と、吸着で共有に変わった先の id）に使う。どちらの id で引いていても、その輪・線
   * には既に入っている。
   *
   * 印が別々の頂点のとき（分割の切り口の組・部品へ渡した頂点の組）は使わない。入れるかは頂点ごとに決まり、輪・線が既に
   * 引く頂点だけを飛ばす（同じ辺の切り口のうち、後の年の辺に乗るものだけが入る。B145）。
   */
  readonly skipListsCitingMarks?: boolean;
}

/** {@link insertSeamsIntoFeature} の選び方。 */
export interface SeamInsertOptions extends EdgeHolderOptions {
  /**
   * 見つけた辺の両端（その輪・線が参照する id）から、その辺へ入れる頂点を選び直す。省略すると `seams` の全部を使う。
   * 空を返した輪・線には入れない。より新しい年の錨では端が動いていることがあるため、分割の切り口を反映する際は、その
   * 錨の辺の上に乗るものだけを選ぶ（B145）。
   */
  readonly pick?: (edgeStart: VertexId, edgeEnd: VertexId) => readonly SeamInsertion[];
}

/**
 * 輪・線 `list` の、頂点を入れる辺の番号（{@link edgeIndexFor}）。相手にしない輪・線と辺の無い輪・線は -1。
 *
 * 辺の進み方（`edge.way`）が分かっていれば、同じ向きの辺だけを返す。2 点の一周の輪は同じ両端の辺を 2 本持つので、
 * 向きで選ぶ。半周以上の辺は、同じ両端を短いほうでつなぐ辺とは別の辺なので、そちらには入れない。
 *
 * 2 本の辺がどちらもちょうど半周の輪は、先に片方の辺へ頂点を入れると 3 点以上になり、残った半周の辺の進み方を座標から
 * 読めない。その輪で同じ両端を結ぶ辺は残った 1 本だけなので、それを返す。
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
 * 地物の輪・線に、頂点を挿入できる辺 a–b（向きは問わない。まだ印 `marks` の頂点が入っていない辺）があるか。
 * `options` で対象を絞る。`store` は、辺の進み方（`edge.way`）で選ぶときの座標参照に使う。純関数。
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
 * **辺の途中へ頂点を入れる 1 本**（分割・穴あけの切り口、辺に足した頂点、形を変えない頂点の部品が共有する）。地物の輪・線の
 * うち辺 a–b を持つもの（{@link hasUncutEdge} と同じ選び方）へ、`seams` を辺の始まりからの距離の順に入れる
 * （{@link spliceSeamsAfter}。輪・線が既に引く頂点は飛ばす）。
 *
 * - `marks` は「この辺は既に切ってある」と読む印で、入れる頂点とは別に渡す（入れる頂点より多いことがある）。
 * - `store` は辺の端の座標を引くためだけに使う。入れた頂点の体を頂点表へ足すのは呼び手（頂点表の扱いは、押した年の
 *   錨・後ろの錨・部品で違う）。
 * - 頂点が 1 つも入らなければ、同じ値を返す。
 *
 * 純関数。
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
 * 1 つの歴史の錨の写しに含まれる、`takes` の地物に {@link insertSeamsIntoFeature} を適用する。追加する頂点の実体は、
 * 写しの頂点表に同じ id の実体がないときだけ足す（既にあれば、その錨の記録をそのまま使う）。頂点が 1 つも
 * 追加されなければ同じ値を返す（実体も足さない）。純粋関数。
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

// --- 年の重なりで閉じる（3 種類の書き換えに共通の中核） -----------------------------------------------

/** 錨ごとの答え。`accepted[履歴の番号][錨の番号]` が真なら、その錨を書き換えてよい。 */
export type AcceptedAnchors = readonly (readonly boolean[])[];

/**
 * 関係する錨を全部の履歴から集め、局所の条件で候補にし、年の重なりで閉じる（計画 §2.2 の繰り返し）。
 *
 * 1. `related` が真の錨を全部集める（関係しない錨は答えに関わらない）。
 * 2. そのうち `localOk` が真の錨を候補にする。
 * 3. 候補ではない関係する錨（入れられない・落とせない・付け替えられない錨）と、効く年が重なる候補を外す。
 * 4. 外した錨も「候補ではない」に数え、外すものが無くなるまで 3 を繰り返す。
 *
 * 同じ年に効いている錨は、同じ id の頂点を同じ座標で持つ（データ整合性チェックの不変条件）ので、同じ辺を引く錨どうしは
 * 局所の条件で同じ答えを出す。違う答えになるのは、ある錨の効く年に、その頂点を別の座標で持つ錨が重なるとき
 * （計画 §2.2 の例外の形）で、そのときは重なる候補を連ねて外す。外さないと、その年に片方の面情報にだけ頂点が入る。
 * この理屈は、端を別々の id の組で渡すと成り立たない（付け替える前の id と後の id は、同じ年に別の座標を持ちうる）。
 * そのため呼び手は、頂点が辺の途中に乗らない錨（その年は頂点の乗る辺を引いていない錨）を `related` に数えない
 * （{@link insertCollinearVertex}）。
 *
 * 錨の効く区間は記録の断面で数える（開始〜`effectiveEnd`。存在の断面ではない。教訓 §5.114）。純関数。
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

/**
 * 候補から、却下された錨と有効な年が重なるものを除外する。除外した錨と重なるものも、除外対象がなくなるまで繰り返し
 * 除外する。純関数。
 */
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

// --- 入れる --------------------------------------------------------------------------------------

/** 錨の中の、頂点を挿入する辺: 両端の id、その輪・線の頂点列、2 点以下の一周の輪なら始点から終点への進み方。 */
type HeldEdge = readonly [VertexId, VertexId, readonly VertexId[], EdgeWay | undefined];

/** 半周以上の辺 a → b の終わりと、その辺の経度の範囲へ移した点 p（連続の経度）。 */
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

/** 点 p が、`way` の向きに進む辺 a → b の途中に乗るか。半周未満の辺と、向きの分からない辺は {@link liesMidEdge} で見る。 */
export function liesMidWay(p: WorldCoordinate, a: WorldCoordinate, b: WorldCoordinate, way: EdgeWay | undefined): boolean {
  if (way?.long !== true) return liesMidEdge(p, a, b);
  const { end, point } = placedAlongLongWay(p, a, b, way);
  return liesMidSegment(point, a, end);
}

/** 辺 a–b の両端の id。後の年の錨に付け替えの前の id が残る形のために、どちらの端も id の組で渡す。 */
export interface CollinearEdge {
  readonly a: ReadonlySet<VertexId>;
  readonly b: ReadonlySet<VertexId>;
  /** a から b への進み方。省けば、両端を短いほうでつなぐ辺。 */
  readonly way?: EdgeWay | undefined;
}

/** 辺 `edge` の、端 `start` からの進み方。 */
export const wayFrom = ({ a, way }: CollinearEdge, start: VertexId): EdgeWay | undefined =>
  way === undefined || a.has(start) ? way : { ...way, eastward: !way.eastward };

/** 辺 a–b の両端の id を、錨の始まる年ごとに答える（{@link edgeOverTime}）。同じ組なら同じ値を返す。 */
export type EdgeOverTime = (start: TimePoint) => CollinearEdge;

/**
 * `at` の年の辺 `edge` の両端を、印 `marks` に基づいてほかの年の名前に読み替える（`snap-mark.ts` の
 * {@link vertexNamesOver}）。錨ごとに、その錨の開始年の名前で辺を探すために使う。純関数。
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
   * より古い年へ挿入すると、その年に新しい重なりができる（開くときのデータ整合性チェックと同じ判定）。**呼び手は、
   * 押した年（T）に錨を立てる今までの書き方にする**（進め役の仮決定 2026-12-11。原則 13・原則 10 を原則 1 より
   * 先にする）。
   */
  EarlierOverlap: 'earlierOverlap',
  /**
   * より古い年へ挿入すると、その年に前の版にない T 字ができる（より古い年に同じ境を別の id の頂点で持つ隣が
   * 存在する）。呼び手は、`EarlierOverlap` と同じく押した年（T）に錨を立てる従来の方式にする（進め役の決まり
   * 2026-12-11。S2 の審査）。
   */
  EarlierTJunction: 'earlierTJunction',
} as const;
export type NotApplied = (typeof NOT_APPLIED)[keyof typeof NOT_APPLIED];

export interface ShapeNeutralResult {
  readonly histories: readonly FeatureHistory[];
  /**
   * 偽なら、この部品は何も書いていない（理由は `notApplied`）。呼び手は自分の書き方を選ぶ。
   */
  readonly applied: boolean;
  /** `applied` が偽の理由。真なら `none`。 */
  readonly notApplied: NotApplied;
  /**
   * `tJunction` の場合、時点 T で有効な、辺 a–b を参照する錨のどれかに入れられなかった頂点がある（計画 §2.2 の
   * 例外の形。データ整合性チェックの継ぎ目の検出で T 字として検出される。計画 §6 の問い 2）。
   */
  readonly leftover: Leftover;
}

/**
 * 頂点 `vertices` の id の体が、全部の履歴の全部の錨で同じ点なのに表記だけ違う（経度 180 と -180、190 と -170）
 * ものを、渡された体の表記へ揃える。経度を 360 度の整数倍だけずらし、緯度はそのままにする。ずらしても記録の
 * 比べ（`quantizedEqual`）で同じにならない体は触らない（入れる側の例外の判定が今までどおり断る）。
 *
 * 入れる処理が体を持たない錨に今の表記の体を足すと、別の表記の体を持つ錨と年が重なる所で、同じ年に同じ id の
 * 体の表記が割れてデータ整合性チェックが食い違いと言う（B357）。表記を先に全部揃えれば割れない。形は変わらない
 * （同じ点）ので、錨は挿さず、開始年・終了年も変えない。揃える体が無ければ同じ値を返す。純関数。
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
 * 頂点 `vertices`（どれも T の時点の辺 a–b の途中に乗る）を、その頂点が辺の途中に乗る辺 a–b を持つ全部の履歴の全部の
 * 歴史の錨へ入れる。錨は挿さず、どの錨の開始年・終了年も変えない（計画 §2.2 の決まり（入れる））。
 *
 * - 対象は全部の履歴の全部の錨（T より前も後も、T に居ない地物の記録も）。`takes` が偽の地物には入れない
 *   （省けば全部。重なりの競合解決の削りは面情報だけに入れる）。
 * - 錨ごとの条件: その錨の `takes` の地物の輪（線）に、a と b が続けて並ぶ（向きは問わない）。頂点が、その錨の記録の
 *   座標でその辺の途中に乗る（`liesMidEdge`。端の座標は問わない。後ろの錨で端が辺の線に沿って動いても、頂点が辺の
 *   上に乗れば入れる）。その輪（線）がまだ頂点を引いていない。
 * - 例外の形: 頂点の id をその錨の効く年に別の座標で持つ錨があれば、その錨には入れない（同じ年に同じ id の体が
 *   2 つの座標を持つ）。同じ点で表記だけ違う体（経度 180 と -180）は、入れる前に表記を全部揃える
 *   （{@link alignVertexNotation}。B357）ので例外にならない。揃えた後も記録の比べ（`quantizedEqual`）で違う体は
 *   別の座標として断る。入れない錨と年が重なる、同じ辺を引く錨も入れない（{@link closeOverTime}）。決めるのは頂点ごと。
 * - 体は、その錨に同じ id の体が無いときだけ足す（あれば、例外の判定で同じ座標と分かっている）。
 * - 同じ辺に頂点が 2 つ以上乗るときは、辺の始まりからの距離の順に 1 回で並べる（{@link spliceSeamsAfter}）。
 *
 * - 頂点が辺の途中に乗らない錨（端が辺の線の外へ動いた・辺が縮んで頂点が外れた）は、その年は頂点の乗る辺を引いて
 *   いないので、入れる先にも、ほかの錨を外す種にもしない。端の id を組で渡したとき、付け替える前の id の端だけが
 *   後の年に動いていても、付け替えた後の id の辺を引く錨は外れない。同じ辺に頂点が 2 つ以上乗るときも頂点ごとに
 *   決めるので、辺が縮んだ錨には、縮んだ辺の途中に残る頂点だけが入る。
 * - 体は渡されたとおりに書き、畳まない（S0・S1 の審査の §2.4）。同じ id の体は、新しくできた地物の錨などに呼び手の
 *   体のまま入っているので、部品が畳んで書き換えると、同じ id の体の記録が錨ごとに割れる（データ整合性チェックの
 *   同じ頂点の座標の食い違い。教訓 §5.107）。畳むのは体を作る側（`geo/seam.ts` の `storedCoordinate`）の仕事で、
 *   読み込んだ記録の経度 180 ちょうどの体や範囲の外で記録された体は、そのまま持つ（`storedCoordinateOnBranchOf`）。
 *   記録に既にある id を同じ点の別の表記で渡したときは、既にある体の表記を渡された表記へ揃えてから入れる
 *   （{@link alignVertexNotation}）。入れる錨が 1 つも無ければ、表記も揃えない（何も書かない）。
 *
 * - T より後に始まる、辺の端が T の時点と違う点にある錨へは、入れてもその年に新しい重なり・T 字ができないときだけ入れる
 *   （その年にだけ、同じ境を別の id の頂点で持つ隣が居ると、片方にだけ頂点が入る）。
 *   利用者が足した頂点を引き継ぐときは `later` で後の錨だけを検査して書く。端が同じ錨を書き込み済みなら
 *   `laterMovedEdges` で、端を動かした後の錨に絞る。
 *
 * - 辺 a–b を途中の頂点で分けて引く錨には、`scope` が `all` か `exact`（辺を正確に分ける年のみ）のときに入れる（{@link insertIntoDividedEdges}）。
 *
 * - `finish` は、頂点を入れた後の写しの仕上げ（2 点の一周の輪に残った長い辺を割る。`shared-edge-insert.ts`）。
 *
 * どれかの頂点が T の時点の辺の途中に乗らない、または T の時点で辺 a–b の両端の体がどの錨にも無い（確かめられない）
 * なら、何も書かず `applied` は偽。純関数。変化の無い履歴は同じ値を返す。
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

  // 錨の中で辺 a–b を参照する辺（両端の id）。`takes` の地物のみが対象。頂点ごと・判定ごとに参照するので
  // キャッシュする。同じスナップショットを開始年の異なる錨が持つことがあるため、スナップショットと端点の組で
  // キャッシュする。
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
        // 3 点以上で進み方を読めない一周の輪は、片方の半周の辺に頂点を入れた途中の輪である（{@link uncutEdgeIndexIn}）。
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
  // **入れるかの判定（この 1 か所）**: 頂点 v が、その錨の記録の座標で、辺 a–b の途中に乗るか（`liesMidEdge`）。
  // 端の座標は問わない。後ろの錨で端が辺の線に沿って動いても、v がその年の辺の上に乗れば形は変わらないので入れる
  // （進め役の答え 2026-12-11。GPT の審査 1・再審査 1 の直し）。端が辺の線の外へ動いた・辺が縮んで v が外れた錨には
  // 入れない。同じ年に効く錨は同じ id の端を同じ座標で持つので、同じ辺を引く錨どうしは同じ答えを出す。
  const carriesAt = ([p, q, , way]: HeldEdge, snap: AnchorSnapshot, v: Vertex): boolean => {
    const vp = getVertex(snap.vertices, p);
    const vq = getVertex(snap.vertices, q);
    if (vp === undefined || vq === undefined) return false;
    if (scope === 'exact') return way === undefined && isStrictEdgeSubdivision(vp.coordinate, vq.coordinate, [v.coordinate]);
    return liesMidWay(v.coordinate, vp.coordinate, vq.coordinate, way);
  };
  // その錨が、v を途中に乗せる辺 a–b を参照するか。参照しない錨（v が辺の上に乗らない）は、その年に v の乗る辺を
  // 参照していないので対象に含めない。挿入先にも、ほかの錨を除外する要因にもしない（端の id を組で渡したとき、
  // 付け替える前の id の端だけが動いた錨が、付け替えた後の id の辺を参照する錨を外さないようにするため。S0・S1 の
  // 審査の §2.6）。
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
  // 操作した年より後に始まる、辺の端が T の時点と違う点にある錨（後の年に端を動かした記録）。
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

  // 同じ点を別の表記で記録している体は、追加する体の表記へすべて揃えてから判定する（B357）。追加する
  // 錨が無ければ、下の return で元の記録に戻す（表記だけ書き換えない）。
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
    // 頂点が辺の線からわずかに外れて挿入された錨（斜めの辺で目盛りに丸めた頂点）。より古い年の重なりを
    // 調べるのはこれだけ。
    const bent = new Set<AnchorEntry>();
    // 書き換えた錨の、頂点を入れた辺と頂点の外接矩形（前の年を調べる地物を、この近くに絞る）。
    const region = new BoxBuilder();
    const next = aligned.map((history, h) => {
      let touched = false;
      const entries = history.series.entries.map((entry, e) => {
        const snap = entry.anchor.snapshot;
        const accepted = vertices.filter((_, k) => perVertex[k]![h]![e] === true);
        // 挿入先から除外した錨（端が動いた後の錨・領土リングを壊す錨。B383）も、操作した年に
        // 有効であれば T 字が残るものとして数える。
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
        // 頂点が辺の線にちょうど乗る（外積が 0）なら、その錨の形はまったく変わらないので、より古い年の重なりを
        // 調べない。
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
  // **端の動いた後の年の錨へ入れると、その年に新しい重なり・T 字ができるなら、そういう錨には入れない**（その年にだけ、同じ境を
  // 別の id の頂点で持つ隣が居る形。S7 の Codex の審査）。入れなくても、その年の辺はどの面情報も頂点を持たないままで揃う。
  const broken = breaksWithin(aligned, everywhere.next, everywhere.bent, everywhere.region, calendar, (entry, old) =>
    endsMovedLater(old) ? { start: entry.start } : undefined,
  );
  const baseInto = broken === REWRITE_BREAK.None ? () => true : (entry: AnchorEntry) => !endsMovedLater(entry);
  let trial = broken === REWRITE_BREAK.None ? everywhere : rewriteAccepted(baseInto);
  // B383: 領土リングを新しく壊す錨には入れず、残りの年はつなぐ（壊れる年は T 字が残り、外周に接する
  // 穴の辺にだけ切り口が入る形になる）。頂点が辺の線にちょうど乗る錨だけなら形は変わらないので
  // 調べない。ただし、操作年で有効な錨は外さない。外すと境界が揃わず重なりそのものが生まれ、
  // 穴のはみ出しを拒否する検査（B85）より先に競合解決の画面が出てしまう。操作年の分は両側へ入れて
  // 境界を揃え、この検査で拒否する。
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

/** 頂点を入れた後の履歴と、入れた錨の覚え書き（{@link insertCollinearVertex}・{@link insertIntoDividedEdges}）。 */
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
 * `candidate` の錨のうち、頂点を挿入するとその錨が有効な年に新しい重なりや T 字ができるものと、領土リングを新しく
 * 壊すもの（B383）を除外して挿入する。どれにも挿入できなければ `next` は undefined。`rewrite` は選択した錨へ挿入した
 * 結果を返す。純関数。
 *
 * `canReduce` を渡すと、壊れる錨は、除外する前に、入れる頂点を減らして試す（`rewrite` の第 2 引数が真になる）。同じ年に
 * 減らせる錨と減らせない錨があれば、減らせるほうだけを先に減らす。減らした側まで一緒に除外しないためである。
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
    // 頂点が辺の線にちょうど乗る錨だけなら形は変わらないので、領土リングは調べない。
    const ringBreaking = bent.size === 0 ? new Set<AnchorEntry>() : ringHierarchyBreakingEntries(before, next, calendar);
    if (
      ringBreaking.size === 0 &&
      breaksWithin(before, next, bent, region, calendar, (entry) => ({ start: entry.start })) === REWRITE_BREAK.None
    ) {
      return { next, leftover };
    }
    // 新しい食い違いが生じる期間の錨を外し、残りの組み合わせでも境が揃うかを確かめる。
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
 * 頂点 `vertices` を、**辺 a–b を途中の頂点で分けて引く歴史の錨**へも入れる（B732）。境の一部をほかの面が削った年などは、
 * a と b が続けて並ばないので、両端の id では辺が見つからない。その年の輪の辺を座標で探し、頂点が途中に乗り、
 * 辺 a–b に沿うもの（{@link runsAlongEdge}。1 点で横切るだけの辺は除く）へ入れる。
 *
 * - 対象は、辺 a–b をどれかの錨で引く地物（`holders`）、a–b をまっすぐ分けて引く面と、そこで見つけた
 *   分かれた辺を同じ両端の id で引く隣。たまたま同じ線の上を通る、頂点を共有しない地物には入れない。
 * - 頂点の id を別の座標で持つ錨と、それに年が重なる錨には入れない（{@link closeOverTime}。後の年に動く頂点）。
 * - 入れるとその年に新しい重なり・T 字ができる錨と、領土リングを壊す錨には入れない（{@link rewriteWithoutBreaks}）。
 *   辺 a–b をそのまま引く錨への挿入は、ここで外した錨の影響を受けない。
 * - 両端の間がまっすぐなまま分かれていれば、どの年も分かれている面も含め、端に近くても正確に辺を分ける頂点を入れる。
 * - 辺が分かれている錨でも 1〜2 点で世界を一周する輪は見ない（入れた後に長い辺を割る仕上げが要る）。
 *
 * 純関数。入れる錨が無ければ同じ値を返す。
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
  // 半周以上の辺 a–b は、端までの短いほうの線が反対回りになるので、分かれた辺の両端が a–b の上にあるかで見る。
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
    // 辺 a–b をそのまま引く地物は、両端の id で探す挿入が決める（入れなかったなら理由がある）。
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
   * 地物 `from` の全部の年の分かれた辺を調べ、同じ両端で引く隣へ広げる。`writes` を満たす辺だけを `divided` に入れる。
   * 入れない辺からも隣へ広げる（その隣が、別の年に同じ両端のまっすぐな辺を持つことがある）。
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
  // a–b をそのまま引く年のある面からたどる。斜めの境に目盛りへ丸めて置いた頂点は、辺をちょうど分けなくても入れる。
  // a–b をちょうど分ける頂点が、別の年の辺をちょうど分けないなら、その年の境は a–b とは別の線なので入れない。
  const splitsBorder = new Set(vertices.filter((v) => isStrictEdgeSubdivision(ends[0], ends[1], [v.coordinate])));
  spread(holders, (edge, store) => (!exactOnly && !splitsBorder.has(edge.vertex)) || splitsExactly(edge, store));

  // ある年は a–b 全体、別の年は一部だけを持つ面がある。先に区間を集め、各年の輪で同じ区間を探す。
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

  // まっすぐ分けて引く年しか無い面からたどれる辺には、形を変えずに入る頂点だけを入れる。別の年の斜めの辺は動かさない。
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

/** 緯度で辺を先にふるうときの余裕（度）。辺の途中の判定（`liesMidEdge`）の許容より十分に広い。 */
const EDGE_LAT_SLACK = 1e-6;

/** 辺の途中に乗る頂点 `vertex` から、隣の頂点 `neighbours` のどれかへの辺が、その辺に沿うか（1 点で触れるだけなら偽）。 */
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
 * T より前の年の錨へ入れた頂点が、その年に前の版に無い形を作るか（進め役の仮決定 2026-12-11。S3・S2 の審査）。作るなら
 * その理由を返し、部品は何も書かない（呼び手は押した年に錨を立てる今までの書き方にする）。見るのは 2 つ。
 *
 * 1. **新しい重なり**（`EarlierOverlap`）。斜めの辺では、目盛り（1e-7 度）に丸めた頂点が辺の線からわずかに外へ出る
 *    （`liesMidEdge` は目盛り 2 つ分の幅で「辺の上」と読む）。前の年に、その辺を同じ頂点で共有していない隣（同じ座標の
 *    別の id・T 字で接する隣）が居ると、そこに正の面積の重なりができる。確定の前の重なりの検査は T より前の年を見ない。
 *    頂点が辺の線にちょうど乗った錨（外積が 0。軸に沿った辺など）は形が少しも変わらないので見ない（`bent` に無い）。
 * 2. **新しい T 字**（`EarlierTJunction`）。前の年に同じ境を別の id の頂点で持つ隣が居ると、入れた頂点がその隣の辺の
 *    途中に乗る（前の版に無い T 字）。辺の線にちょうど乗る頂点でも起きる。
 *
 * - **判定と断面は開くときの検査と同じ**（原則 10）。重なりは存在する地物の断面（`existingSliceAt`・
 *   `sliceVertexStore`）の末端の形（`extractTerminalShapes` → `detectTerminalOverlaps`）。T 字は継ぎ目の検出
 *   （`tJunctionKeys`）。見る年は開くときの検査の切り方（`distinctAnchorTimes`）のうち、書き換えた錨のうち T より
 *   前から効くものの区間（開始〜`effectiveEnd` と T の早いほう）の中の年。入れる前の記録の同じ年にもある重なりの
 *   組と、同じ年の同じ位置にもある T 字は数えない（同じ組の T 字が別の年や辺の別の所に前からあっても、増えた T 字は数える）。
 * - 調べる地物・頂点・辺は、入れた辺の近くだけに絞る（`rewrite-breaks.ts` の頭の注記）。答えは全部で調べたときと同じ。
 * - T とその後の年は、確定の前の検査が見る。純関数。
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
 * 入れた歴史の錨のうち `spanOf` が区間を返すものが有効な年に、新しい重なりや T 字ができるか。区間はその歴史の錨の
 * 有効期間の終わりまで（`until` が先ならそこまで）。`spanOf` の `old` は入れる前の歴史の錨。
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

/**
 * 時点 T で有効な錨から、辺の両端（a の組・b の組のいずれか）の座標を取得する。どの写しでも同じ id の体は
 * 同じ座標になる。どの錨にも両端がそろわなければ undefined を返す（代わりの座標の取得方法は呼び出し元が
 * 決める）。
 */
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
 * 頂点表 `store` が `ids` のどれかを持つか。要素数が少ないほうを走査する（後続の歴史の錨をすべて確認するため、
 * 無関係な歴史の錨を地物の走査なしで飛ばす事前の絞り込み。審査の指摘 4）。確定の手順（`apply-carve-proposal.ts`・
 * `apply-merge-proposal.ts`）も同じ関数を使う。
 */
export function storeHoldsAny(store: VertexStore, ids: ReadonlySet<VertexId>): boolean {
  if (ids.size <= store.byId.size) {
    for (const id of ids) if (store.byId.has(id)) return true;
    return false;
  }
  for (const id of store.byId.keys()) if (ids.has(id)) return true;
  return false;
}

/** 頂点表が `v` の id を、記録として違う座標で持つか（教訓 §5.107。経度 180 と -180 は違う記録）。 */
function heldBodyDiffers(store: VertexStore, v: Vertex): boolean {
  const body = getVertex(store, v.id);
  return body !== undefined && !quantizedEqual(body.coordinate, v.coordinate);
}

/**
 * 頂点 v が、歴史の錨の辺 (p, q) の線上にぴったり乗るか（外積が 0。経度は p の側へ寄せてから測る）。乗るなら、v
 * を入れてもその歴史の錨の形はまったく変わらない。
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
  // B368: 従来の重なり検査の候補を減らさない。元の計算で疑わしい点は検査へ回し、
  // その上で量子化した辺を折る点も、形が変わらないとは見なさない。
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

/** 付け替える前に頂点を引いていた歴史の錨 1 つの効く区間（記録の断面。開始〜`effectiveEnd`）と、付け替えたか。 */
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
   * すべての年の歴史の錨へ反映した組（`from` の id → 付け替える前に `from` を参照していたすべての歴史の錨の区間。
   * 開始年の昇順）。年によって頂点の id が変わるため、吸着の記録を同じ年の範囲で書き換えるのに使う（`snap-mark.ts` の
   * `renameInSnapMarks`）。**ここに無い組は、何も書いていない**。呼び出し側は、押した年（T）に歴史の錨を作成する
   * 従来の処理を使う。
   */
  readonly spans: ReadonlyMap<VertexId, readonly RenamedSpan[]>;
}

/**
 * 頂点 `from` を、同じ座標にある頂点 `to` へ、その座標で `from` を引く全部の履歴の全部の歴史の錨で付け替える。錨は
 * 挿さず、どの錨の開始年・終了年も変えない（計画 §2.2 の決まり（付け替える））。対象は `takes` が選ぶ地物だけ。組は
 * まとめて受け取る（頂点の多い面情報では組が何千もあるので、錨を組の数だけ歩かない）。決めるのは組ごと。
 *
 * - **T だけの付け替えで歴史の錨が増えない組は、書かない**（T より前から T まで続く錨が `from` を引いていない組。`own` の
 *   履歴は数えない。分割・穴あけで T の錨を必ず書く、編集した地物自身）。前の年の記録に触らずに済む。`always` なら、
 *   この組も書く（存続期間を延ばした期間の角。T に錨を立てる書き方が無いので、書かなければ角が別々の頂点のまま残る。
 *   `extended-span-corners.ts`）。
 * - **錨ごとの条件**: その錨での `from` の体が `to` と同じ点（`samePointAcrossSeam`。180 と -180 は同じ点）。違う点に
 *   ある錨（記録された歴史でその頂点が動いている）は飛ばして先の錨も見る。
 * - **T より前へは、`from` が別の点に居た年の手前までしかさかのぼらない**。それより前の年に同じ点に居ても付け替えない。
 *   付け替えると、頂点の呼び名が「`to` → `from` → `to`」と行き来し、間に吸着した面情報が追う先を決められない。
 * - **付け替えられない錨**: `to` を別の点で持つ（T より前。同じ点の別の表記は、先に表記を `to` へ揃える
 *   （{@link alignVertexNotation}。B357）ので付け替えられる）・
 *   同じ輪（線）が `from` と `to` を両方引く（付け替えると同じ頂点が 2 度並ぶ。FR-32）。付け替えられない錨と年が重なる
 *   `from` の錨も付け替えない（{@link closeOverTime} と同じ繰り返し。片方だけ替えると、その年に共有していた境が同じ座標の
 *   別の頂点に分かれる）。**T より後に `to` が動く分は見ない**。付け替えた記録を吸着先の後の年の動きに追わせるのは呼び手の
 *   仕事（`vertex-track-follow.ts` の `followVertexTracksAcross`）。
 * - **T に効いている `from` の錨が 1 つでも付け替えられなければ、その組は何も書かない**。
 * - 体は `to` のものを使う（その錨に `to` の体が既にあれば、それを使う）。`from` の体が目盛りの外にあると座標が変わるが、
 *   違いは目盛り 1 つ未満で、重なりの検出は目盛りに揃えてから見る（`geometry/boolean-ops.ts`）。だから、どの年にも新しい
 *   重なりはできない（入れるときの {@link earlierYearsBreak} に当たる確かめは要らない）。
 * - 同じ座標の別の頂点が 1 つの `to` へ寄る組は、1 組ずつ順に当てる（後の組は、前の組を当てた記録で決める）。
 *
 * 純関数。変化の無い履歴は同じ値を返す。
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

/** {@link renameVertexAtSamePoint} の 1 回分（`renames` の付け替え先はどれも違う）。当てた組の区間を `spans` に足す。 */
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
  // 付け替え先が同じ点の別の表記で記録されている歴史の錨は、表記を付け替え先に揃えてから判定する
  // （B357）。付け替える歴史の錨が無ければ元の記録に戻す（表記だけ書き換えない）。
  const aligned = alignVertexNotation(histories, renames.map((r) => r.to));
  const byFrom = new Map(renames.map((r) => [r.from, r]));
  const byTo = new Map(renames.map((r) => [r.to.id, r]));
  const citing = new Map<VertexId, Citing[]>(renames.map((r) => [r.from, []]));
  const blocked = new Map<VertexId, AnchorRef[]>(renames.map((r) => [r.from, []]));

  // 1. 全部の錨を 1 度ずつ歩き、組ごとに、`from` を引く錨と、`to` を別の座標で持つ T より前の錨を集める。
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

// --- 落とす --------------------------------------------------------------------------------------

/** 輪の中の頂点 `v` の出どころ: 引いていない・全部の出どころで両隣と一直線・どこかで角。 */
export type RingRole = 'absent' | 'mid' | 'corner';

/** 輪 `ring` での頂点 `v` の役（{@link RingRole}）。頂点の体が引けなければ角と読む（消さない）。 */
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
    // 削除後に 2 点以下になる世界を一周する輪では、両隣を結ぶ辺が半周以上になりうるため、現在の 2 本の辺の
    // 向きで判定する。
    const steps = ring.circlingSide !== undefined && n <= 3 ? ringEdgeSteps(ids, true, store) : undefined;
    const way = steps === undefined ? undefined : wayOfStep(steps[(i + n - 1) % n]! + steps[i]!);
    if (!liesMidWay(p, a, b, way)) return 'corner';
    role = 'mid';
  }
  return role;
}


/**
 * 一直線上の頂点を、削除できる錨からまとめて削除する（計画 §2.2）。`takes` の対象外の地物も、その頂点を
 * 参照するなら錨を残す条件に数える。点・線、角、より新しい年に別の点へ移動した頂点を持つ錨と、有効な年が
 * 重なる錨はそのまま残す。より新しい年の錨で同じ点を別の表記（経度 180 と -180）で記録している体は、表記を
 * 今の体へ揃えてから削除する（B357）。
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
  // より新しい年の錨で同じ点を別の表記で記録している体は、今の体の表記へ揃えてから判定する
  // （B357）。削除する錨が無ければ元の記録に戻す（表記だけ書き換えない）。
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
 * 輪から一直線上に並ぶ頂点 `id` を外した輪を返す（含まれていなければ同じ輪）。外せない場合（{@link roleInRing}
 * が途中と判定しない、または同じ頂点を 2 度参照する輪）は undefined。同じ頂点を 2 度参照する輪を除外するのは
 * アプリ側の整理だけで、利用者による削除（`shared-vertex-delete.ts`）ではすべての参照元が途中なら外す。
 */
function ringWithoutCollinearVertex(ring: Ring, id: VertexId, store: VertexStore): Ring | undefined {
  const ids = ring.vertexIds;
  const i = ids.indexOf(id);
  if (i < 0) return ring;
  if (ids.lastIndexOf(id) !== i || roleInRing(ring, id, store) !== 'mid') return undefined;
  return withRingVertexIds(ring, ids.filter((v) => v !== id));
}

/**
 * 錨の開始年と終了年を保つ書き換えが、有効な年に新しく領土リングの検査に違反するか、または新しい重なり・T 字を
 * 作るかを判定する。調べるのは、輪に追加・削除された頂点とその両隣の近くだけである（直轄領の頂点表は上位領域の全体に
 * 広がるため、頂点表の全体を範囲にすると、上位領域内のすべての下位領域を、すべての錨の区切りで調べることになる。S4 の
 * 審査の §1.2）。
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
 * 歴史の錨の開始年と終了年を保つ書き換えで、検査する範囲（{@link RewriteScope}）: スナップショットが変わった
 * 歴史の錨の有効区間、形の変わった地物、輪（線）に追加・削除された頂点とその両隣の外接矩形。`before` と `after` は、
 * 履歴と歴史の錨の並びが同じ（スナップショットだけが違う）であること。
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
 * スナップショット `snap` の地物 `feature` の輪（線）の頂点のうち、`other` が参照しないものと、その両隣の座標を
 * `region` に追加する。それらすべてが両隣を結ぶ線上にぴったり乗る（追加・削除しても形がまったく変わらない）なら真。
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
