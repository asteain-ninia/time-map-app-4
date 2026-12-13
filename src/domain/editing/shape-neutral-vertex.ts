// 形を変えない頂点の書き換え（B368。所有者の答え 2026-12-11「境を 1 本に保つために隣の面情報の境へ頂点を入れるとき、
// 歴史の錨を増やさない」）。計画は `docs/ui-redesign/案/実装計画-2026-12-11-B368.md` の §2.2・§3.1。
//
// 辺の途中に一直線に並ぶ頂点は形を作らないので、「最初からその頂点があった」記録と「後から足した」記録は同じ地図に
// なる（原則 3）。そこで、そういう頂点の出入りは、年を分けて持たない。同じ辺を同じ座標で持つ全部の面情報の全部の
// 歴史の錨に、錨を挿さずに入れる。隣の前の錨にだけ入れると、元の地物の辺の途中に隣の頂点が乗る逆向きの T 字になる
// （計画 §2.1）。
//
// - `insertCollinearVertex`: 入れる。辺 a–b の途中に、一直線の頂点を足す。
// - `closeOverTime`: 中核。関係する錨を全部の履歴から集め、局所の条件で候補にし、年の重なりで閉じる。区間は記録の
//   断面（錨の開始〜次の錨の開始か書かれた終わり。`entryEffectiveEnd`）で数える（教訓 §5.114）。
//
// 輪への並べ方（`edgeIndexFor`・`spliceSeamsAfter`・`vertexIdLists`・`squaredDistance`）もここに置き、確定の手順
// （`apply-proposal.ts`）はここから読む。並べ方の写しを作らない（教訓 §5.44）。
//
// 純粋。入力を書き換えず、変化が無ければ同じ値を返す。

import { createAnchorSnapshot, type AnchorSnapshot } from '../anchor';
import { resolveAt, withEntrySnapshot, type AnchorEntry } from '../anchor-series';
import type { WorldCoordinate } from '../coordinate';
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
import { quantizedEqual } from '../geometry/index';
import type { FeatureId, VertexId } from '../ids';
import { buildForest } from '../hierarchy/forest';
import { liesMidEdge } from '../knife/split-geometry';
import { existingSliceAt, sliceVertexStore } from '../hierarchy/existence';
import { distinctAnchorTimes } from '../persistence/consistency';
import { detectUnsharedSeams, UNSHARED_SEAM_DETAIL } from '../persistence/consistency-seams';
import type { FeatureHistory } from '../persistence/serialize';
import { entryEffectiveEnd } from '../promotion/materialize-over-time';
import {
  RING_KIND,
  createShape,
  withHoleRingVertexIds,
  withTerritoryRingVertexIds,
  type Ring,
} from '../ring';
import { detectTerminalOverlaps } from '../spatial/overlap';
import { createTerminalShapeCache, extractTerminalShapes } from '../spatial/terminals';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { createVertexStore, getVertex, type Vertex, type VertexStore } from '../vertex';
import { breaksRingHierarchy } from './edge-insert-guards';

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
      }));
    default:
      return [];
  }
}

/**
 * 両端が (start,end) の id の組に向きを問わず合い、まだ切り口の入っていない辺の番号 i（辺は i → i+1。輪は最後→最初
 * も辺）。開いた線には最後→最初の辺が無いので、`closed = false` なら n-1 本だけを見る（無い辺に頂点を入れない）。
 * 長さ 2 未満の並びには辺が無い。見つからなければ -1。純関数。
 */
export function edgeIndexFor(
  ids: readonly VertexId[],
  startIds: ReadonlySet<VertexId>,
  endIds: ReadonlySet<VertexId>,
  seamIds: ReadonlySet<VertexId>,
  closed: boolean,
): number {
  const n = ids.length;
  if (n < 2) return -1;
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
 * 並び `ids` の `index`（辺の始まり）のすぐ後へ、切り口の id を全部入れる。順は、辺の始まりの頂点（`store` から
 * 引く）からの距離の近い順。既に並びにある切り口は飛ばす（当て直しても同じ）。1 回で入れるので、同じ辺の途中に
 * 頂点が 2 つ以上乗っても、全部が正しい順で入る。純関数。
 */
export function spliceSeamsAfter(
  ids: readonly VertexId[],
  index: number,
  seams: readonly SeamInsertion[],
  store: VertexStore,
): VertexId[] {
  const next = [...ids];
  const present = new Set(ids);
  const toInsert = seams.filter((s) => !present.has(s.vertex.id));
  if (toInsert.length === 0) return next;
  const startId = ids[index];
  const startV = startId === undefined ? undefined : getVertex(store, startId);
  const ordered =
    startV === undefined
      ? toInsert // 始まりの座標が無い → 渡された順。
      : [...toInsert].sort(
          (p, q) =>
            squaredDistance(startV.coordinate, p.coordinate) -
            squaredDistance(startV.coordinate, q.coordinate),
        );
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
 * 錨の効く区間は記録の断面で数える（開始〜`entryEffectiveEnd`。存在の断面ではない。教訓 §5.114）。純関数。
 */
export function closeOverTime(
  histories: readonly FeatureHistory[],
  related: (snapshot: AnchorSnapshot) => boolean,
  localOk: (snapshot: AnchorSnapshot) => boolean,
  calendar: Calendar,
): AcceptedAnchors {
  interface Ref {
    readonly h: number;
    readonly e: number;
    readonly start: TimePoint;
    readonly end: TimePoint | null;
  }
  const accepted: boolean[][] = histories.map((history) => history.series.entries.map(() => false));
  const candidates: Ref[] = [];
  const refused: Ref[] = [];
  histories.forEach((history, h) => {
    const entries = history.series.entries;
    entries.forEach((entry, e) => {
      const snap = entry.anchor.snapshot;
      if (!related(snap)) return;
      const ref = { h, e, start: entry.start, end: entryEffectiveEnd(entries, e, calendar) };
      if (localOk(snap)) candidates.push(ref);
      else refused.push(ref);
    });
  });
  const overlaps = (p: Ref, q: Ref): boolean =>
    (q.end === null || compare(p.start, q.end, calendar) < 0) &&
    (p.end === null || compare(q.start, p.end, calendar) < 0);
  let remaining = candidates;
  let blockers = refused;
  for (;;) {
    const dropped = remaining.filter((c) => blockers.some((b) => overlaps(c, b)));
    if (dropped.length === 0) break;
    remaining = remaining.filter((c) => !dropped.includes(c));
    blockers = dropped;
  }
  for (const c of remaining) accepted[c.h]![c.e] = true;
  return accepted;
}

// --- 入れる --------------------------------------------------------------------------------------

/** 辺 a–b の両端の id。後の年の錨に付け替えの前の id が残る形のために、どちらの端も id の組で渡す。 */
export interface CollinearEdge {
  readonly a: ReadonlySet<VertexId>;
  readonly b: ReadonlySet<VertexId>;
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
   * 前の年へ入れると、その年に新しい重なりができる（開くときのデータ整合性チェックと同じ判定）。**呼び手は、押した年
   * （T）に錨を立てる今までの書き方にする**（進め役の仮決定 2026-12-11。原則 13・原則 10 を原則 1 より先にする）。
   */
  EarlierOverlap: 'earlierOverlap',
  /**
   * 前の年へ入れると、その年に前の版に無い T 字ができる（前の年に同じ境を別の id の頂点で持つ隣が居る）。呼び手は、
   * `EarlierOverlap` と同じく押した年（T）に錨を立てる今までの書き方にする（進め役の決まり 2026-12-11。S2 の審査）。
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
   * `tJunction` なら、T に効いている、辺 a–b を引く錨のどれかに入れられなかった頂点がある（計画 §2.2 の例外の形。
   * データ整合性チェックの継ぎ目の検出が T 字と言う。計画 §6 の問い 2）。
   */
  readonly leftover: Leftover;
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
 *   2 つの座標を持つ）。比べは記録の比べ（`quantizedEqual`。教訓 §5.107 の 3 条件が揃う: 同じ id の体どうし・
 *   片方の体をそのまま別の錨へ足す・もう片方は書き換えずに同じ年に並ぶ）。入れない錨と年が重なる、同じ辺を引く
 *   錨も入れない（{@link closeOverTime}）。決めるのは頂点ごと。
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
 *   記録に既にある id を別の表記で渡したときは、例外の形（記録が割れる）として入れない。
 *
 * どれかの頂点が T の時点の辺の途中に乗らない、または T の時点で辺 a–b の両端の体がどの錨にも無い（確かめられない）
 * なら、何も書かず `applied` は偽。純関数。変化の無い履歴は同じ値を返す。
 */
export function insertCollinearVertex(
  histories: readonly FeatureHistory[],
  edge: CollinearEdge,
  vertices: readonly Vertex[],
  at: TimePoint,
  calendar: Calendar,
  takes: (feature: Feature) => boolean = () => true,
): ShapeNeutralResult {
  if (vertices.length === 0) return { histories, applied: true, notApplied: NOT_APPLIED.None, leftover: LEFTOVER.None };
  const notApplied = (why: NotApplied): ShapeNeutralResult => ({ histories, applied: false, notApplied: why, leftover: LEFTOVER.None });
  const ends = edgeEndsAt(histories, edge, at, calendar);
  if (ends === undefined) return notApplied(NOT_APPLIED.Unverifiable);
  if (!vertices.every((v) => liesMidEdge(v.coordinate, ends.a, ends.b))) return notApplied(NOT_APPLIED.OffEdge);
  const insertedIds: ReadonlySet<VertexId> = new Set(vertices.map((v) => v.id));

  // 錨の中の、辺 a–b を引く入れ物の辺（両端の id）。`takes` の地物だけ。頂点ごと・判定ごとに引くので覚えておく。
  type HeldEdge = readonly [VertexId, VertexId, readonly VertexId[]];
  const heldMemo = new WeakMap<AnchorSnapshot, readonly HeldEdge[]>();
  const heldEdges = (snap: AnchorSnapshot): readonly HeldEdge[] => {
    const memo = heldMemo.get(snap);
    if (memo !== undefined) return memo;
    const out: HeldEdge[] = [];
    heldMemo.set(snap, out);
    if (!storeHoldsAny(snap.vertices, edge.a) || !storeHoldsAny(snap.vertices, edge.b)) return out;
    for (const f of snap.features) {
      if (!takes(f)) continue;
      for (const { ids, closed } of vertexIdLists(f)) {
        const i = edgeIndexFor(ids, edge.a, edge.b, insertedIds, closed);
        if (i >= 0) out.push([ids[i]!, ids[(i + 1) % ids.length]!, ids]);
      }
    }
    return out;
  };
  // **入れるかの判定（この 1 か所）**: 頂点 v が、その錨の記録の座標で、辺 a–b の途中に乗るか（`liesMidEdge`）。
  // 端の座標は問わない。後ろの錨で端が辺の線に沿って動いても、v がその年の辺の上に乗れば形は変わらないので入れる
  // （進め役の答え 2026-12-11。GPT の審査 1・再審査 1 の直し）。端が辺の線の外へ動いた・辺が縮んで v が外れた錨には
  // 入れない。同じ年に効く錨は同じ id の端を同じ座標で持つので、同じ辺を引く錨どうしは同じ答えを出す。
  const carriesAt = ([p, q]: HeldEdge, snap: AnchorSnapshot, v: Vertex): boolean => {
    const vp = getVertex(snap.vertices, p);
    const vq = getVertex(snap.vertices, q);
    return vp !== undefined && vq !== undefined && liesMidEdge(v.coordinate, vp.coordinate, vq.coordinate);
  };
  // その錨が、v を途中に乗せる辺 a–b を引くか。引かない錨（v が辺の上に乗らない）は、その年は v の乗る辺を引いて
  // いないので関係に数えない。入れる先にも、ほかの錨を外す種にもしない（端の id を組で渡したとき、付け替える前の
  // id の端だけが動いた錨が、付け替えた後の id の辺を引く錨を外さない。S0・S1 の審査の §2.6）。
  const carries = (snap: AnchorSnapshot, v: Vertex): boolean => heldEdges(snap).some((held) => carriesAt(held, snap, v));
  // その錨で頂点 v を入れてよいか（局所の条件）。
  const takesHere = (snap: AnchorSnapshot, v: Vertex): boolean => {
    if (heldBodyDiffers(snap.vertices, v)) return false;
    return heldEdges(snap).every((held) => {
      if (held[2].includes(v.id)) return false; // 同じ輪に 2 度引かせない。
      return carriesAt(held, snap, v);
    });
  };

  const perVertex = vertices.map((v) =>
    closeOverTime(
      histories,
      (snap) => carries(snap, v) || heldBodyDiffers(snap.vertices, v),
      (snap) => carries(snap, v) && takesHere(snap, v),
      calendar,
    ),
  );

  let leftover: Leftover = LEFTOVER.None;
  let changed = false;
  // 頂点が辺の線からわずかに外れて入った錨（斜めの辺で目盛りに丸めた頂点）。前の年の重なりを調べるのはこれだけ。
  const bent = new Set<AnchorEntry>();
  // 書き換えた錨の、頂点を入れた辺と頂点の外接矩形（前の年を調べる地物を、この近くに絞る）。
  const region = new BoxBuilder();
  const next = histories.map((history, h) => {
    let touched = false;
    const entries = history.series.entries.map((entry, e) => {
      const snap = entry.anchor.snapshot;
      const accepted = vertices.filter((_, k) => perVertex[k]![h]![e] === true);
      const missed = vertices.some((v, k) => perVertex[k]![h]![e] !== true && carries(snap, v));
      if (missed && effectiveAt(history.series.entries, e, at, calendar)) leftover = LEFTOVER.TJunction;
      if (accepted.length === 0) return entry;
      const rewritten = insertInto(snap, edge, accepted, insertedIds, takes);
      if (rewritten === snap) return entry;
      touched = true;
      const out = withEntrySnapshot(entry, rewritten);
      // 頂点が辺の線にちょうど乗る（外積が 0）なら、その錨の形は少しも変わらないので、前の年の重なりを調べない。
      if (!accepted.every((v) => heldEdges(snap).every((held) => exactlyOnLine(snap, held, v)))) bent.add(out);
      for (const [p, q] of heldEdges(snap)) {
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
  if (!changed) return { histories, applied: true, notApplied: NOT_APPLIED.None, leftover };
  const earlier = earlierYearsBreak(histories, next, bent, region.box(), at, calendar);
  if (earlier !== NOT_APPLIED.None) return notApplied(earlier);
  return { histories: next, applied: true, notApplied: NOT_APPLIED.None, leftover };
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
 *   （`detectUnsharedSeams`）。見る年は開くときの検査の切り方（`distinctAnchorTimes`）のうち、書き換えた錨のうち T より
 *   前から効くものの区間（開始〜`entryEffectiveEnd` と T の早いほう）の中の年。入れる前の記録にもある組・行は数えない。
 * - **調べる地物は、入れた辺の近くだけ**（速さ。斜めの辺で T より前の切れ目が多い 5,000 件の記録で、全部を組むと分割 1 回が
 *   数分かかった）。どれかの錨の頂点表の外接矩形が、書き換えた錨の辺と頂点の外接矩形 `region` と重なる履歴と、集約地物を
 *   載せる履歴（直轄領が存在するかを決める）だけで断面を組む。新しい重なり・T 字は、入れた辺の近くの地物どうしにしか
 *   できないので、答えは全部で組んだときと同じ。見る年も、その履歴の錨の切れ目だけ。重なりは頂点を入れた地物を含む組
 *   だけを調べ（`onlyInvolving`）、末端の形は年と前後をまたいで使い回す（`createTerminalShapeCache`）。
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
  const spans: RewrittenSpan[] = [];
  const changed = new Set<FeatureId>();
  after.forEach((history, h) => {
    if (history === before[h]) return;
    const entries = history.series.entries;
    entries.forEach((entry, e) => {
      const old = before[h]!.series.entries[e]!;
      if (entry === old || compare(entry.start, at, calendar) >= 0) return;
      const end = entryEffectiveEnd(entries, e, calendar);
      spans.push({ start: entry.start, end: end === null || compare(at, end, calendar) < 0 ? at : end, bent: bent.has(entry) });
      const was = new Set(old.anchor.snapshot.features);
      for (const f of entry.anchor.snapshot.features) if (!was.has(f)) changed.add(f.id);
    });
  });
  // T 字は地物の組で比べる（前の版の同じ組の T 字が、前の年へ広がっただけなら数えない）。
  return newBreakWithin(before, after, { spans, changed, region, seams: 'pairs' }, calendar);
}

/** 書き換えが効く区間。`bent` は、頂点が辺の線から外れて形がわずかに変わりうるか（重なりはこの区間だけ調べる）。 */
interface RewrittenSpan {
  readonly start: TimePoint;
  readonly end: TimePoint | null;
  readonly bent: boolean;
}

interface RewriteScope {
  readonly spans: readonly RewrittenSpan[];
  /** 形の変わった地物。新しくできる重なりは、どれかがこの地物を含む組だけ。 */
  readonly changed: ReadonlySet<FeatureId>;
  /** 書き換えた辺と頂点の外接矩形。調べる地物をこの近くに絞る。 */
  readonly region: Box | undefined;
  /** 継ぎ目の比べ方。`pairs` は区間の全部の年を合わせた T 字の組、`years` は年ごとの全部の継ぎ目の行。 */
  readonly seams: 'pairs' | 'years';
}

/**
 * 書き換えの前後で、書き換えた錨の効く区間の中に、新しい重なり・新しい継ぎ目ができるか（{@link earlierYearsBreak} と
 * {@link breaksCollinearRewrite} に共通の 1 本。教訓 §5.44）。できなければ `none`。純関数。
 */
function newBreakWithin(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  { spans, changed, region, seams }: RewriteScope,
  calendar: Calendar,
): NotApplied {
  if (spans.length === 0) return NOT_APPLIED.None;
  const within = (t: TimePoint, onlyBent: boolean): boolean =>
    spans.some((sp) =>
      (!onlyBent || sp.bent) && compare(sp.start, t, calendar) <= 0 && (sp.end === null || compare(t, sp.end, calendar) < 0),
    );

  // 書き換えた辺の近くの履歴だけ（並びは保つ。同じ id の頂点は後勝ちなので、並びを変えると答えが変わる）。
  const near = before.flatMap((history, h) =>
    nearRegion(history, region) || nearRegion(after[h]!, region) ? [h] : [],
  );
  const nearBefore = near.map((h) => before[h]!);
  const nearAfter = near.map((h) => after[h]!);
  const times = distinctAnchorTimes(nearAfter, calendar).filter((t) => within(t, false));
  if (times.length === 0) return NOT_APPLIED.None;

  // 1. 新しい重なり。
  const cache = createTerminalShapeCache();
  const pairsAt = (hs: readonly FeatureHistory[], t: TimePoint): Set<string> => {
    const slice = existingSliceAt(hs, t, calendar);
    const terminals = extractTerminalShapes(buildForest(slice.features), sliceVertexStore(slice), cache);
    return new Set(
      detectTerminalOverlaps(terminals, { onlyInvolving: changed }).map((p) => [String(p.a), String(p.b)].sort().join('|')),
    );
  };
  for (const t of times) {
    if (!within(t, true)) continue;
    const old = pairsAt(nearBefore, t);
    for (const pair of pairsAt(nearAfter, t)) if (!old.has(pair)) return NOT_APPLIED.EarlierOverlap;
  }

  // 2. 新しい継ぎ目。
  const rows = (hs: readonly FeatureHistory[], at: readonly TimePoint[]): Set<string> =>
    new Set(
      detectUnsharedSeams(hs, at, calendar)
        .filter((f) => seams === 'years' || f.detail === UNSHARED_SEAM_DETAIL.TJunction)
        .map((f) => [f.detail, ...f.featureIds.map(String)].join('|')),
    );
  for (const at of seams === 'years' ? times.map((t) => [t]) : [times]) {
    const old = rows(nearBefore, at);
    for (const row of rows(nearAfter, at)) if (!old.has(row)) return NOT_APPLIED.EarlierTJunction;
  }
  return NOT_APPLIED.None;
}

/** 経度・緯度の外接矩形（経度は記録の値のまま）。 */
interface Box {
  readonly minLon: number;
  readonly maxLon: number;
  readonly minLat: number;
  readonly maxLat: number;
}

/** 座標を足していって外接矩形を作る。 */
class BoxBuilder {
  private minLon = Infinity;
  private maxLon = -Infinity;
  private minLat = Infinity;
  private maxLat = -Infinity;
  add(c: WorldCoordinate | undefined): void {
    if (c === undefined) return;
    this.minLon = Math.min(this.minLon, c.lon);
    this.maxLon = Math.max(this.maxLon, c.lon);
    this.minLat = Math.min(this.minLat, c.lat);
    this.maxLat = Math.max(this.maxLat, c.lat);
  }
  box(): Box | undefined {
    if (this.minLon > this.maxLon) return undefined;
    return { minLon: this.minLon, maxLon: this.maxLon, minLat: this.minLat, maxLat: this.maxLat };
  }
}

/** 近さの判定のゆとり（度）。丸めた頂点が辺から外れる幅（目盛り 1 つ未満）より十分大きい。 */
const NEAR_MARGIN = 1e-4;

/**
 * 履歴のどれかの錨の頂点表の外接矩形が `region` と重なるか、集約地物を載せるか。経度が半周を超えて広がる矩形
 * （継ぎ目をまたぐ辺・地物）と継ぎ目に触れる範囲は、経度では絞らない（緯度だけで見る）。`region` が無ければ全部を
 * 近いと読む。
 */
function nearRegion(history: FeatureHistory, region: Box | undefined): boolean {
  if (region === undefined) return true;
  // 継ぎ目に触れる範囲は、経度の表記だけが 360 度違う（180 と -180）地物が反対の端に居る。
  const regionWraps =
    region.maxLon - region.minLon > 180 || region.minLon <= -180 + NEAR_MARGIN || region.maxLon >= 180 - NEAR_MARGIN;
  return history.series.entries.some((entry) => {
    const snap = entry.anchor.snapshot;
    if (snap.features.some((f) => f.kind === FEATURE_KIND.Aggregate)) return true;
    const b = new BoxBuilder();
    for (const v of snap.vertices.byId.values()) b.add(v.coordinate);
    const box = b.box();
    if (box === undefined) return false;
    if (box.minLat > region.maxLat + NEAR_MARGIN || box.maxLat < region.minLat - NEAR_MARGIN) return false;
    if (regionWraps || box.maxLon - box.minLon > 180) return true;
    return box.minLon <= region.maxLon + NEAR_MARGIN && box.maxLon >= region.minLon - NEAR_MARGIN;
  });
}

/** 1 つの錨の写しへ、`accepted` の頂点を辺 a–b を引く `takes` の地物の入れ物へ入れる。何も入らなければ同じ値。 */
function insertInto(
  snap: AnchorSnapshot,
  edge: CollinearEdge,
  accepted: readonly Vertex[],
  insertedIds: ReadonlySet<VertexId>,
  takes: (feature: Feature) => boolean,
): AnchorSnapshot {
  const seams: readonly SeamInsertion[] = accepted.map((v) => ({ vertex: v, coordinate: v.coordinate }));
  const missing = accepted.filter((v) => getVertex(snap.vertices, v.id) === undefined);
  const store = missing.length === 0 ? snap.vertices : createVertexStore([...snap.vertices.byId.values(), ...missing]);
  const spliced = (ids: readonly VertexId[], closed: boolean): VertexId[] | null => {
    const i = edgeIndexFor(ids, edge.a, edge.b, insertedIds, closed);
    return i < 0 ? null : spliceSeamsAfter(ids, i, seams, store);
  };
  let changed = false;
  const features = snap.features.map((f) => {
    if (!takes(f)) return f;
    switch (f.kind) {
      case FEATURE_KIND.Line: {
        const ids = spliced(f.vertexIds, false);
        if (ids === null) return f;
        changed = true;
        return withLineVertexIds(f as LineFeature, ids) as Feature;
      }
      case FEATURE_KIND.Leaf: {
        let ringChanged = false;
        const rings: Ring[] = (f as LeafFeature).shape.rings.map((ring) => {
          const ids = spliced(ring.vertexIds, true);
          if (ids === null) return ring;
          ringChanged = true;
          return ring.kind === RING_KIND.Territory
            ? withTerritoryRingVertexIds(ring, ids)
            : withHoleRingVertexIds(ring, ids);
        });
        if (!ringChanged) return f;
        changed = true;
        return withLeafShape(f as LeafFeature, createShape(rings)) as Feature;
      }
      default:
        return f;
    }
  });
  return changed ? createAnchorSnapshot(features, store) : snap;
}

/** T に効いている錨から、辺の両端（a の組・b の組のどれか）の座標を引く。どの写しでも同じ id の体は同じ座標。 */
function edgeEndsAt(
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

/** 頂点表が `ids` のどれかを持つか（関係の無い錨を、地物を歩かずに飛ばす）。 */
function storeHoldsAny(store: VertexStore, ids: ReadonlySet<VertexId>): boolean {
  for (const id of ids) if (store.byId.has(id)) return true;
  return false;
}

/** 頂点表が `v` の id を、記録として違う座標で持つか（教訓 §5.107。経度 180 と -180 は違う記録）。 */
function heldBodyDiffers(store: VertexStore, v: Vertex): boolean {
  const body = getVertex(store, v.id);
  return body !== undefined && !quantizedEqual(body.coordinate, v.coordinate);
}

/**
 * 頂点 v が、錨の辺 (p, q) の線にちょうど乗るか（外積が 0。経度は p の側へ寄せてから測る）。乗れば、v を入れても
 * その錨の形は少しも変わらない。
 */
function exactlyOnLine(snap: AnchorSnapshot, [p, q]: readonly [VertexId, VertexId, readonly VertexId[]], v: Vertex): boolean {
  const vp = getVertex(snap.vertices, p);
  const vq = getVertex(snap.vertices, q);
  if (vp === undefined || vq === undefined) return false;
  const qLon = vp.coordinate.lon + wrapLonDeg(vq.coordinate.lon - vp.coordinate.lon);
  const vLon = vp.coordinate.lon + wrapLonDeg(v.coordinate.lon - vp.coordinate.lon);
  const cross =
    (qLon - vp.coordinate.lon) * (v.coordinate.lat - vp.coordinate.lat) -
    (vq.coordinate.lat - vp.coordinate.lat) * (vLon - vp.coordinate.lon);
  return cross === 0;
}

/** 系列の e 番目の錨が `at` に効いているか（記録の断面）。 */
function effectiveAt(entries: readonly AnchorEntry[], e: number, at: TimePoint, calendar: Calendar): boolean {
  const entry = entries[e];
  if (entry === undefined || compare(entry.start, at, calendar) > 0) return false;
  const end = entryEffectiveEnd(entries, e, calendar);
  return end === null || compare(at, end, calendar) < 0;
}

/**
 * 一直線の頂点を、落とせる錨からまとめて落とす（計画 §2.2）。`takes` の対象外の地物も、その頂点を引くなら
 * 錨を残す側に数える。点・線、角、後の年に動いた頂点を持つ錨と、効く年が重なる錨はそのまま残す。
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

  const holders = new WeakMap<AnchorSnapshot, readonly Feature[]>();
  const following = new WeakSet<AnchorSnapshot>();
  for (const { series: { entries } } of histories) {
    entries.forEach((entry, i) => {
      const snap = entry.anchor.snapshot;
      if (!snap.vertices.byId.has(id)) return;
      if (!holders.has(snap)) holders.set(snap, snap.features.filter((f) => referencedVertexIds(f).includes(id)));
      const end = entryEffectiveEnd(entries, i, calendar);
      if (end === null || compare(at, end, calendar) < 0) following.add(snap);
    });
  }

  const rewrites = new WeakMap<AnchorSnapshot, AnchorSnapshot>();
  const accepted = closeOverTime(
    histories,
    (snap) => (holders.get(snap)?.length ?? 0) > 0,
    (snap) => {
      const body = getVertex(snap.vertices, id)!;
      if (following.has(snap) && !quantizedEqual(body.coordinate, current.coordinate)) return false;
      const features = snap.features.map((f) => {
        if (!holders.get(snap)!.includes(f)) return f;
        if (f.kind !== FEATURE_KIND.Leaf || !takes(f)) return undefined;
        const rings = f.shape.rings.map((r) => ringWithoutCollinearVertex(r, body, snap.vertices));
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
  const next = histories.map((history, h) => {
    if (!accepted[h]!.some(Boolean)) return history;
    const entries = history.series.entries.map((entry, e) => accepted[h]![e]
      ? withEntrySnapshot(entry, rewrites.get(entry.anchor.snapshot)!)
      : entry);
    return { ...history, series: { entries } };
  });
  return breaksCollinearRewrite(histories, next, calendar) ? histories : next;
}

function ringWithoutCollinearVertex(ring: Ring, vertex: Vertex, store: VertexStore): Ring | undefined {
  const ids = ring.vertexIds;
  const i = ids.indexOf(vertex.id);
  if (i < 0) return ring;
  if (ids.length <= 3 || ids.lastIndexOf(vertex.id) !== i) return undefined;
  const prev = getVertex(store, ids[(i - 1 + ids.length) % ids.length]!);
  const next = getVertex(store, ids[(i + 1) % ids.length]!);
  if (prev === undefined || next === undefined || !liesMidEdge(vertex.coordinate, prev.coordinate, next.coordinate)) return undefined;
  const kept = ids.filter((id) => id !== vertex.id);
  return ring.kind === RING_KIND.Territory ? withTerritoryRingVertexIds(ring, kept) : withHoleRingVertexIds(ring, kept);
}

/**
 * 錨の始まりと終わりを保つ書き換えが、効く年に新しく輪・重なり・境の検査に違反するか。調べるのは、輪に出入りした頂点と
 * その両隣の近くだけ（直轄領の頂点表は上位領域の全体に広がるので、頂点表の全部を範囲にすると、上位領域の中の全部の
 * 下位領域を、全部の錨の切れ目で調べることになる。S4 の審査の §1.2）。
 */
export function breaksCollinearRewrite(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  calendar: Calendar,
): boolean {
  if (before === after) return false;
  if (breaksRingHierarchy(before, after, calendar)) return true;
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
      spans.push({ start: entry.start, end: entryEffectiveEnd(entries, e, calendar), bent });
    });
  });
  return newBreakWithin(before, after, { spans, changed, region: region.box(), seams: 'years' }, calendar) !== NOT_APPLIED.None;
}

/**
 * 写し `snap` の地物 `feature` の輪（線）の頂点のうち、`other` が引かないものと、その両隣の座標を `region` へ足す。
 * その全部が両隣を結ぶ線にちょうど乗る（出入りしても形が少しも変わらない）なら真。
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
      if (body === undefined || !exactlyOnLine(snap, [prev, next, ids], body)) exact = false;
    });
  }
  return exact;
}
