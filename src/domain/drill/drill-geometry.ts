// U27 — 穴あけによる新地物生成: geometry validation + hole-formation (FR-45).
//
// Pure domain functions, framework-free (技術方針 2.13 / spec §配置層). The face
// boolean演算 (差/積/和) is delegated to U06 — the single window to
// polygon-clipping (spec §依存 U06); this unit NEVER imports polygon-clipping and
// NEVER re-implements union/difference/intersection. The R2 defense (quantize前後
// + 不変条件再検証) lives inside that U06 wrapper, so every op here inherits it.
//
// CORE CONCEPT (対概念分離; 教訓2.10 / 5.25 / 5.30):
//   穴あけによる新地物生成 (this unit, FR-45) ALWAYS produces a NEW terminal feature
//   and increases the feature count by exactly 1. It is structurally distinct from
//   穴/飛び地追加 = 単一面情報の形状編集 (U25, FR-22/FR-23) which carves a hole WITHOUT
//   creating a feature. The two share the same INPUT (target leaf + designated
//   region) but their CONFIRM paths diverge at the type level (spec §やらないこと):
//   this module's `drillRegion` yields BOTH a holed original AND the carved region,
//   never a shape-edit-only outcome.
//
// What `drillRegion` computes from (target leaf, designated region, vertex store):
//   1. 元末端地物への穴形成: difference(target, region) — the original's shape with
//      the region subtracted, expressed as a holed multi-polygon. 教訓5.1: the
//      difference may return MULTIPLE pieces (飛び地) — every piece is kept (片落とし
//      禁止).
//   2. 新独立末端地物の領土領域: intersection(target, region) — the region clipped to
//      the target's interior, i.e. exactly the area carved out. Using the
//      intersection (not the raw region ring) guarantees 新地物の領土 == 元末端の穴
//      within the U06 quantize tolerance (受け入れ基準5: 新地物と穴の対応).
//
// 向き規約 (注意点): U06 normalizes ring orientation; we trust that single source and
// never re-orient (the proposal layer re-parents rings by containment, U06 predicate).

import { type WorldCoordinate } from '../coordinate';
import { alignMultiPolygon, referenceLonForMultiPolygon, unwrapRing, unwrapRingAnchored } from '../geo/index';
import { closingEdgeCirclesWorld, countLongEdgesInMultiPolygon, hasLongEdge, restoreDroppedPoints, restoreDroppedPointsAcross } from '../geo/long-edge';
import { ringRevisitsCoordinate } from '../vertex-weld';
import {
  BOOLEAN_OP_STATUS,
  difference,
  intersection,
  isMultiPolygonEmpty,
  isOk,
  locatePointInMultiPolygon,
  quantizeCoordinate,
  quantizeMultiPolygon,
  POINT_LOCATION,
  ringIsCollinear,
  ringSelfIntersects,
  type BooleanOpResult,
  type GeoMultiPolygon,
  type PointLocation,
} from '../geometry/index';
import { FEATURE_KIND, type Feature, type LeafFeature } from '../feature';
import { isOnQuantizeGrid, QUANTIZE_SCALE, quantizeRing } from '../geometry/quantize';
import { ringOverlapsOwnWorldTurn } from '../geometry/ring-flaws';
import { resolveLeafShape } from '../hierarchy/resolve-shape';
import {
  alignFaceToDrawing,
  computeCirclingEdgeCuts,
  computeEdgeCuts,
  everyOuterRingHasMinVertices,
  type EdgeCutPoint,
} from '../knife/split-geometry';
import { divideByLoop, WORLD_SPLIT_FAILURE } from '../knife/split-world';
import { shapeCirclesWorld } from '../ring';
import { type VertexStore } from '../vertex';
import { resolveWorldArea } from '../world-ring/recorded-shape';
import { isCalculable, worldLandWithinRoundingOf } from '../world-ring/world-land';
import { locateInWorldArea, ordinaryRing, type WorldArea } from '../world-ring/world-ring';

// ---------------------------------------------------------------------------
// Discriminated 穴あけ可能検証結果 (spec §成果物「判別共用体」)
// ---------------------------------------------------------------------------

export const DRILL_REJECT = {
  /** Target is not a terminal (leaf) feature — 集約地物は穴あけ対象外 (FR-35 / 受け入れ7). */
  NotTerminal: 'not-terminal',
  /** The designated region has fewer than 3 vertices (受け入れ6). */
  DegenerateRegion: 'degenerate-region',
  /**
   * 指定領域の点が全部一直線に並び、面積がない (B409)。自己交差や「内部に収まっていない」と案内しないよう、
   * 面の追加と同じく先に見分ける。一直線の読み方は {@link flatRegionReject}。
   */
  NoArea: 'no-area',
  /**
   * 指定領域の辺が、描いた線の上を折り返して重なっている (B384)。画面で斜めの線の上を戻ると、点は倍精度の丸めだけ
   * 線から外れ、目盛りへ丸めると幅が 1 目盛りほどの折り返しになる。集合演算は、くり抜いた形ではそれを取り除き、
   * 穴の形では残すので、2 つの形の頂点が食い違う。通ったときは、目に見えない細い飛び地ができる。
   */
  EdgeFoldsBack: 'edge-folds-back',
  /** The designated region self-intersects (受け入れ6). */
  SelfIntersecting: 'self-intersecting',
  /** The region is not fully contained inside the target (crosses外周/はみ出す, 受け入れ6). */
  NotContained: 'not-contained',
  /** The boolean op produced an invalid / empty shape on either side (受け入れ6). */
  InvalidShape: 'invalid-shape',
  /**
   * 面・指定領域に幅が目盛り数個しかない部分があり、丸めで形が壊れるか、穴の縁を 2 つの地物が同じ頂点で引けない
   * (B384)。目盛りの幅の切れ込みに範囲がかかる形など。別々の頂点のまま通さない（`proposal.ts` の `holeEdgeIsShared`）。
   */
  TooThin: 'too-thin',
  /** 対象の面の輪郭がもともと自分と交わっている（ファイルにある壊れた輪。B323）。`TooThin` の原因がこれのとき。 */
  TargetSelfIntersecting: 'target-self-intersecting',
  /** The target's shape could not be resolved (a vertex id is missing). */
  Unresolvable: 'unresolvable',
  /** 世界を一周する輪を持つ面から、この範囲をくり抜く計算ができない（技術方針 §6.27）。 */
  WorldCircling: 'world-circling',
  /** 世界を一周する輪を持つ面で、打った範囲が一方向へ世界を一周する（閉じる辺が 180 度を超える）。 */
  RegionCirclesWorld: 'region-circles-world',
  /** An unexpected internal inconsistency (dependency returned an impossible value). */
  Internal: 'internal-error',
  /**
   * 穴あけ後の形 (穴のあいた元地物 / 新しい地物) に「1 辺で経度 180 度以上を渡る辺」が
   * ある (N-51 / 技術方針 §6.8)。
   *
   * 保存形式は「隣り合う頂点は最短方向で繋がっている」と仮定して経度を連続量へ戻すので、
   * 1 辺で 180 度以上を渡る形は保存して読み直すと必ず別の形になる。保存形式の恒久的な
   * 表現限界なので、**書く側で止める以外に手が無い**。
   *
   * 横に長い面に穴をあけると、集合演算が一直線上に並ぶ途中の頂点を落とすため、穴と関係の
   * ない外周が「1 本の長い辺」に化けることがある。追加の道具では同じ形を断っているので、
   * ここで素通りさせると「追加では作れない形が穴あけでは作れる」という食い違いになる
   * (増分 3 の手直し A5 / 教訓 5.29 単一真実源)。
   */
  LongEdge: 'long-edge',
  /**
   * 打った範囲に、保存できない長さの辺がある。点は打つたびに短いほうへ置かれる (`placedShortWay`) ので、
   * 当たるのはちょうど 180 度の辺と、世界を一周する範囲の閉じる辺である。
   */
  DrawnLongEdge: 'drawn-long-edge',
  /**
   * 穴あけ後の形（穴のあいた元の地物・新しい地物）の輪が、経度を畳むと同じ座標を 2 回持つ（B665）。そのまま頂点を組み立てると、1 つの輪が同じ頂点を
   * 2 回参照する（FR-32 に反する）。東の端と西の端が同じ位置で重なる面（追加ツールで両端を経度 -180 度と +180 度に
   * 配置した面など）で、結果の輪が両端を持ったままのときに当たる。結合と同じ 1 本で確かめる
   * （`vertex-weld.ts` の `ringRevisitsCoordinate`。技術方針 §6.8）。
   */
  RingRevisitsCoordinate: 'ring-revisits-coordinate',
} as const;

export type DrillRejectKind = (typeof DRILL_REJECT)[keyof typeof DRILL_REJECT];

/** The minimum vertex count for a valid ring / polygon outer ring (FR-45 / FR-44). */
export const MIN_REGION_VERTICES = 3;

export const DRILL_CHECK_STATUS = {
  Drillable: 'drillable',
  /** 世界を一周する輪を持つ面に穴をあけられる（{@link CirclingDrillGeometry}）。 */
  DrillableCircling: 'drillable-circling',
  NotDrillable: 'not-drillable',
} as const;

/**
 * The geometric result of a successful穴あけ (spec §成果物). Carries:
 *   - `holedOriginal`: the元末端地物 with the region subtracted (穴を含む多重ポリゴン;
 *     片落とし禁止 — 教訓5.1, every piece + every hole ring kept),
 *   - `newRegion`: the新独立末端地物 territory area (== the carved hole, 受け入れ5).
 * Both are full GeoMultiPolygons so the proposal layer materialises every piece.
 *   - `edgeCuts`: 範囲が元の地物の外周・穴に内側から接して、元の辺の途中にできた頂点（分割の切り口と同じ
 *     {@link computeEdgeCuts}）。その辺を共有する隣の面情報の辺にも、同じ頂点を入れる材料。範囲が元の地物の
 *     中に収まっていれば空。
 */
export interface DrillGeometry {
  readonly holedOriginal: GeoMultiPolygon;
  readonly newRegion: GeoMultiPolygon;
  readonly edgeCuts: readonly EdgeCutPoint[];
}

/** {@link DrillGeometry} の、世界を一周する輪を持つ面の版。平らな多角形では書けないので、土地は `world` に持つ。 */
export interface CirclingDrillGeometry {
  readonly world: { readonly holedOriginal: WorldArea; readonly newRegion: WorldArea };
  readonly edgeCuts: readonly EdgeCutPoint[];
}

export type DrillCheckResult =
  | ({ readonly status: typeof DRILL_CHECK_STATUS.Drillable } & DrillGeometry)
  | ({ readonly status: typeof DRILL_CHECK_STATUS.DrillableCircling } & CirclingDrillGeometry)
  | {
      readonly status: typeof DRILL_CHECK_STATUS.NotDrillable;
      readonly reason: DrillRejectKind;
    };

function rejection(reason: DrillRejectKind): DrillCheckResult {
  return { status: DRILL_CHECK_STATUS.NotDrillable, reason };
}

// ---------------------------------------------------------------------------
// Region containment (穴として成立する条件; U06 述語へ委譲, 教訓5.30)
// ---------------------------------------------------------------------------

/**
 * Is every vertex of `region` inside (or on the boundary of) the target's filled
 * area, AND does the region's representative interior point sit strictly inside?
 * 穴として成立する条件 (spec §やること): the region must be COMPLETELY contained in
 * the target's interior and not cross the外周境界 / はみ出す.
 *
 * We判定 by U06 `pointInPolygon` over every target piece (教訓5.1: all pieces). A
 * region vertex that lands OUTSIDE every piece means the region escapes the target
 * → not contained. A region vertex ON a boundary is allowed (touching, not crossing).
 * The authoritative non-crossing gate is the (region \ target) emptiness check in
 * {@link checkDrillable}: a vertex test alone cannot see an EDGE that leaves a
 * concave target (bughunt#4) — this cheap vertex test only short-circuits the
 * obviously-escaping case with the correct 包含されない message.
 */
function regionContainedInTarget(
  region: readonly WorldCoordinate[],
  targetMp: GeoMultiPolygon,
): boolean {
  const locate = (p: WorldCoordinate): PointLocation => locatePointInMultiPolygon(p, targetMp);
  return region.every((p) => locate(p) !== POINT_LOCATION.Outside) && reachesInterior(region, locate);
}

/**
 * A region whose every vertex sits exactly on the boundary (no interior contact)
 * does not form a hole inside the face — require at least one strictly-inside
 * vertex OR an interior midpoint sample.
 */
function reachesInterior(
  region: readonly WorldCoordinate[],
  locate: (p: WorldCoordinate) => PointLocation,
): boolean {
  return region.some((a, i) => {
    const b = region[(i + 1) % region.length]!;
    const mid = { lon: (a.lon + b.lon) / 2, lat: (a.lat + b.lat) / 2 };
    return locate(a) === POINT_LOCATION.Inside || locate(mid) === POINT_LOCATION.Inside;
  });
}

/** 目盛りの外の点が線の上にあると読む、線からの距離の上限（目盛り）。丸めで動く幅より小さい差は、形として残せない。 */
const ON_LINE_CELLS = 0.5;

/** `p` から直線 `a`→`b` までの距離（目盛り）。`a` と `b` が同じ点なら、その点までの距離。 */
function cellsFromLine(p: WorldCoordinate, a: WorldCoordinate, b: WorldCoordinate): number {
  const [dx, dy, px, py] = [b.lon - a.lon, b.lat - a.lat, p.lon - a.lon, p.lat - a.lat];
  const length = Math.hypot(dx, dy);
  return QUANTIZE_SCALE * (length === 0 ? Math.hypot(px, py) : Math.abs(dx * py - dy * px) / length);
}

/**
 * 指定領域そのものの、面積の無い形の断り。`continuous` は `region` を連続の経度に直した点。
 *
 * 地図で押した点は目盛りの上に無く、斜めの線の上に並べても倍精度の丸めだけ外れる。範囲の点は目盛りへ丸めて保存する
 * ので、保存の頂点とは違い、丸めた幅で一直線を見る（B409）。全部の点が目盛りの上にある範囲は、1 目盛りの幅も保存できる
 * 本物の幅なので、目盛りの上でちょうど一直線のときだけ断る。
 */
function flatRegionReject(
  region: readonly WorldCoordinate[],
  continuous: readonly WorldCoordinate[],
): DrillRejectKind | undefined {
  const rounded = quantizeRing(continuous);
  if (ringIsCollinear(rounded)) return DRILL_REJECT.NoArea;
  const onGrid = region.every(isOnQuantizeGrid);
  const points = onGrid ? rounded : continuous;
  const onLine = (p: WorldCoordinate, a: WorldCoordinate, b: WorldCoordinate): boolean =>
    onGrid ? ringIsCollinear([p, a, b]) : cellsFromLine(p, a, b) <= ON_LINE_CELLS;
  const distance = (a: WorldCoordinate, b: WorldCoordinate): number => Math.hypot(b.lon - a.lon, b.lat - a.lat);
  const first = points[0]!;
  const farthest = points.reduce((far, p) => (distance(first, p) > distance(first, far) ? p : far), first);
  if (points.every((p) => onLine(p, first, farthest))) return DRILL_REJECT.NoArea;
  const foldsBack = points.some((tip, i) => {
    const a = points.at(i - 1)!;
    const b = points[(i + 1) % points.length]!;
    const sameWay = (a.lon - tip.lon) * (b.lon - tip.lon) + (a.lat - tip.lat) * (b.lat - tip.lat) > 0;
    const [near, far] = distance(tip, a) < distance(tip, b) ? [a, b] : [b, a];
    return sameWay && onLine(near, tip, far);
  });
  return foldsBack ? DRILL_REJECT.EdgeFoldsBack : undefined;
}

/**
 * 集合演算が断ったときの理由。不変条件の違反は、細い所の頂点が目盛りの上で重なるか交わったために出る。
 * 違反の無い断りは計算ライブラリの例外で、原因は分からない。
 */
function rejectedOperation(...results: readonly BooleanOpResult[]): DrillCheckResult {
  const thin = results.every((r) => r.status === BOOLEAN_OP_STATUS.Ok || r.violations.length > 0);
  return rejection(thin ? DRILL_REJECT.TooThin : DRILL_REJECT.InvalidShape);
}

// ---------------------------------------------------------------------------
// Public: 穴あけ可能検証 (spec §成果物 主関数: 妥当性検証 → 差演算 → 領域算出)
// ---------------------------------------------------------------------------

/**
 * Validate that `target` (a terminal leaf) can be drilled by `region` and compute
 * the holed-original + carved-region geometry (FR-45 / spec §成果物 主関数).
 *
 * Fixed order with early return (spec §公開する主関数): 集約拒否 → 退化/面積がない/折り返し/自己交差の拒否
 * → 形状解決 → 内部包含検証 → U06 差演算(穴形成) → U06 積演算(新領域) → 有効性検証.
 * Returns a discriminated result carrying the geometry on success or a
 * machine-readable reason on failure (教訓5.26; the Japanese message is mapped in
 * `messages.ts`, so UI notification + tests share one source).
 *
 * 集約地物は受け取らない (FR-35 / 教訓5.25): a non-leaf target is rejected before any
 * geometry runs, so the幾何・編集案 path never sees an aggregate.
 */
export function checkDrillable(
  target: Feature,
  store: VertexStore,
  region: readonly WorldCoordinate[],
): DrillCheckResult {
  if (target.kind !== FEATURE_KIND.Leaf) {
    return rejection(DRILL_REJECT.NotTerminal);
  }
  if (region.length < MIN_REGION_VERTICES) {
    return rejection(DRILL_REJECT.DegenerateRegion);
  }

  const leaf: LeafFeature = target;
  if (shapeCirclesWorld(leaf.shape)) return checkCirclingDrill(leaf, store, region);
  const rawTargetMp = resolveLeafShape(leaf.shape, store);
  if (rawTargetMp === undefined) {
    return rejection(DRILL_REJECT.Unresolvable);
  }

  // R3 seam alignment (audit root cause A): the target is resolved from RAW stored
  // representatives (resolveLeafShape does zero seam handling), while the region is
  // unwrapped on its own first vertex. A seam-crossing target (e.g. an outer ring
  // stored +179 next to −179) and a region drawn on the other replica would sit
  // ~360° apart, so the boolean ops below would see no overlap and either
  // mis-classify containment or build a broken hole. We anchor BOTH onto ONE common
  // branch (the target's outer-ring reference) through the single alignment source
  // of truth, then run every predicate / op in that continuous frame. For
  // single-branch (non-seam) inputs the alignment is the identity.
  const refLon = referenceLonForMultiPolygon(rawTargetMp);
  // Seam-unwrap the region into a single continuous run anchored to the SAME branch
  // as the target before geometry (R3); we pass continuous scalars through and never
  // re-wrap ourselves (spec §無限横スクロール).
  const regionPts = unwrapRingAnchored([...region], refLon);
  if (hasLongEdge(regionPts, true)) {
    return rejection(DRILL_REJECT.DrawnLongEdge);
  }
  const targetMp = alignFaceToDrawing(rawTargetMp, alignMultiPolygon(rawTargetMp, refLon), regionPts, true);
  // **一直線と折り返しを先に見分ける** (B409・B384)。どちらも、自己交差や「内部に収まっていない」と言うと
  // 何を直せばよいか分からない。
  const flat = flatRegionReject(region, regionPts);
  if (flat !== undefined) return rejection(flat);
  if (ringSelfIntersects(regionPts, region)) {
    return rejection(DRILL_REJECT.SelfIntersecting);
  }

  // B367: 斜めの辺に格子上でちょうど重なる区間でも、倍精度の外積が 0 にならず、集合演算が
  // 接した穴を返すことがある。両方の輪の辺に同じ点を先に挿し、重なる区間の端点を一致させる。
  // 格子上の正確な細分だけを行う（許容幅で範囲を動かさない）。
  // 内部完全包含 / 非交差の cheap pre-gate。格子外の旧座標へ扱いを広げない。
  // 周を揃える前の座標で格子上かを確かめる。
  const contained = regionContainedInTarget(regionPts, targetMp);
  const targetPoints = targetMp.flat(2);
  if (!contained && !(rawTargetMp.flat(2).every(isOnQuantizeGrid) && region.every(isOnQuantizeGrid))) {
    return rejection(DRILL_REJECT.NotContained);
  }
  const alignedTarget = restoreDroppedPoints(targetMp, regionPts);
  // 格子上の入力なら、同じ細分で斜辺の上の点を境界と確定できる場合だけ通す。
  // 範囲のはみ出しは下の差演算でも必ず調べる。
  if (!contained && !regionContainedInTarget(regionPts.map(quantizeCoordinate), quantizeMultiPolygon(alignedTarget))) {
    return rejection(DRILL_REJECT.NotContained);
  }
  const clip = restoreDroppedPoints([[regionPts]], targetPoints);

  // 内部完全包含の決定的検証 (bughunt#4): the vertex pre-gate above cannot see an
  // EDGE that leaves the target — on a concave target every region vertex can sit
  // inside while an edge crosses a notch (or the region swallows an existing hole).
  // Such a region is not 完全包含 (受け入れ6), and drilling it would cut a notch into
  // the outer boundary and split the new feature instead of forming a hole. The region
  // is contained iff (region \ target) is empty under U06's quantization tolerance —
  // a region that merely touches the boundary from inside leaves nothing behind.
  const escaped = difference(clip, alignedTarget);
  if (!isOk(escaped)) return rejectedOperation(escaped);
  if (!isMultiPolygonEmpty(escaped.result)) {
    return rejection(DRILL_REJECT.NotContained);
  }

  // 1. 穴形成: 元末端 \ 指定領域 (片落とし禁止 — every piece kept, 教訓5.1).
  const holed = difference(alignedTarget, clip);
  // 2. 新領域: 元末端 ∩ 指定領域 (== the carved hole; guarantees 新地物==穴, 受け入れ5).
  const carved = intersection(alignedTarget, clip);
  if (!isOk(holed) || !isOk(carved)) return rejectedOperation(holed, carved);

  // 集合演算が消した一直線上の途中の頂点を、元の面と範囲の点から両方の面へ挿し直す（合体（結合）・分割と
  // 同じ 1 本）。長い辺の有無によらず戻す。外周に触れない穴あけでも、外周の一直線上の共有頂点が消えると
  // 隣との共有が切れる（B280）。南極点の行で世界を一周する面では、消えると長い辺になる（B273）。両方へ
  // 戻すのは、穴の縁を共有するため。範囲の点は格子の上へ丸めて渡す（結果は格子の上にある）。
  const [holedOriginal, newRegion] = restoreDroppedPointsAcross(
    [holed.result, carved.result],
    [...targetMp.flat(2), ...regionPts.map(quantizeCoordinate)],
  ) as [GeoMultiPolygon, GeoMultiPolygon];

  // Both sides must be non-empty: an empty carved region means the region did not
  // overlap the interior; an empty holed-original means the region consumed the
  // whole face (a drill must leave the original with a hole, not erase it).
  if (newRegion.length === 0 || holedOriginal.length === 0) {
    return rejection(DRILL_REJECT.NotContained);
  }

  // 穴形成後の双方が最低 3 頂点で有効なポリゴンを成すこと (spec §やること).
  if (!everyOuterRingHasMinVertices(holedOriginal) || !everyOuterRingHasMinVertices(newRegion)) {
    return rejection(DRILL_REJECT.InvalidShape);
  }

  // N-51 / 技術方針 §6.8: 1 辺で経度 180 度以上を渡る形は保存して読み直すと必ず別の形に
  // なるので、確定させずにここで断る。ここに届くのは、挿し直しても残る長い辺。
  // 見ているのは `targetMp` / `regionPts` と同じ **連続
  // 経度** の系 (R3 で 1 本の枝へ寄せた後) の値である。代表値 ([-180,180) へ畳んだ値) に
  // 掛けると、正常な日付変更線またぎ (179° → −179°) が 358° と出て誤爆する。述語は
  // `domain/geo/long-edge.ts` の 1 本だけを呼ぶ (教訓 5.29 単一真実源)。両側を見るのは
  // 片方だけ保存できない形になる場合があるため (対概念を漏らさない — 教訓 2.10)。
  if (
    countLongEdgesInMultiPolygon(holedOriginal) > 0 ||
    countLongEdgesInMultiPolygon(newRegion) > 0
  ) {
    return rejection(DRILL_REJECT.LongEdge);
  }

  // 東の端と西の端が同じ位置で重なる面に穴をあけると、穴のあいた元の地物の外周が両端を持ったままになり、同じ頂点を
  // 2 回参照する（B665）。
  if (ringRevisitsCoordinate(holedOriginal) || ringRevisitsCoordinate(newRegion)) {
    return rejection(DRILL_REJECT.RingRevisitsCoordinate);
  }

  // 範囲が元の外周・穴に接してできた、元の辺の途中の頂点。2 枚の面に実際にできた頂点から採る（教訓 §5.94。
  // 座標は `targetMp` と同じ、1 本の枝へ寄せた系）。
  const edgeCuts = computeEdgeCuts(leaf, store, [holedOriginal, newRegion], refLon);

  return { status: DRILL_CHECK_STATUS.Drillable, holedOriginal, newRegion, edgeCuts };
}

/**
 * {@link checkDrillable} の、世界を一周する輪を持つ面の版。範囲の断り方と順は普通の面と同じである。範囲の点を丸めて
 * できる細い片は、はみ出しと数えない。土地の計算は、閉じた分断線での分割と同じ {@link divideByLoop} に任せる。
 */
function checkCirclingDrill(
  leaf: LeafFeature,
  store: VertexStore,
  region: readonly WorldCoordinate[],
): DrillCheckResult {
  const area = resolveWorldArea(leaf.shape, store);
  if (area === undefined) return rejection(DRILL_REJECT.Unresolvable);
  const continuous = unwrapRing([...region]);
  const points = continuous.map(quantizeCoordinate);
  // 途中にちょうど 180 度の辺がある範囲は、どちら回りか決まらない。頂点を足せば直るので、一周とは言わない。
  if (!hasLongEdge(points, false) && closingEdgeCirclesWorld(points)) return rejection(DRILL_REJECT.RegionCirclesWorld);
  if (hasLongEdge(points, true)) return rejection(DRILL_REJECT.DrawnLongEdge);
  const flat = flatRegionReject(region, continuous);
  if (flat !== undefined) return rejection(flat);
  if (ringSelfIntersects(points) || ringOverlapsOwnWorldTurn(points)) return rejection(DRILL_REJECT.SelfIntersecting);
  const drawn: WorldArea = [{ outer: ordinaryRing(points), holes: [] }];
  if (!isCalculable(area) || !isCalculable(drawn)) return rejection(DRILL_REJECT.WorldCircling);
  if (!worldLandWithinRoundingOf(drawn, area) || !reachesInterior(points, (p) => locateInWorldArea(p, area))) {
    return rejection(DRILL_REJECT.NotContained);
  }
  const divided = divideByLoop(area, points);
  if (!divided.ok) {
    return rejection(
      divided.reason === WORLD_SPLIT_FAILURE.NotDivided ? DRILL_REJECT.NotContained : DRILL_REJECT.WorldCircling,
    );
  }
  const [newRegion, holedOriginal] = divided.pieces as readonly [WorldArea, WorldArea];
  return {
    status: DRILL_CHECK_STATUS.DrillableCircling,
    world: { holedOriginal, newRegion },
    edgeCuts: computeCirclingEdgeCuts(leaf, store, [holedOriginal, newRegion]),
  };
}
