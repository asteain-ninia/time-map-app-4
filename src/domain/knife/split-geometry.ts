// U26 — split geometry: 分割可能検証 + 2 分割実行 (FR-44 / FR-90 / FR-91).
//
// Pure domain functions, framework-free. The face boolean演算 is delegated to U06
// (the single window to polygon-clipping; spec §依存 / 技術方針 2.8) — this unit
// NEVER imports polygon-clipping directly and never re-implements union/diff. The
// R2 defense (quantize前後 + 不変条件再検証) lives inside that U06 wrapper, so every
// op here inherits it (技術方針 R2).
//
// Strategy (spec §実装方針 4):
//   - CLOSED knife line: the drawn closed polygon is the clip. One half =
//     intersection(target, clip), the other = difference(target, clip). Either
//     side may come back as多片・多リング (穴・飛び地) — 片落とし禁止: we keep ALL
//     pieces of each side (教訓5.1).
//   - OPEN knife line: the open polyline must pierce the target境界 from outside
//     to outside (FR-90「外から外へ抜けて初めて 2 分割しうる」). We close the polyline
//     into a half-region clip polygon by walking the polyline then returning along
//     a far offset on one side; intersection/difference against the target then
//     yield the two halves. A polyline that does not cut the面 into two pieces is
//     rejected by验证 (貫通せず).
//
// 共有頂点継続 (FR-95) と リング再編記録 (FR-91) are produced as DATA here (旧→新
// 頂点対応写像の素材, 切断点) and consumed by U11 via the proposal layer; this unit
// generates the material, U11 owns the continuation rules (spec §依存 U11).

import { coordinatesEqual, createCoordinate, type WorldCoordinate } from '../coordinate';
import {
  alignMultiPolygon,
  anchorLonToRef,
  referenceLonForMultiPolygon,
  ringLonExtentCenter,
  unwrapRing,
  wholeTurnsOver,
} from '../geo/index';
import { countLongEdgesInMultiPolygon, hasLongEdge, restoreDroppedPoints, restoreDroppedPointsAcross } from '../geo/long-edge';
import { buildWorldPieceShape, createVertexPool } from '../piece-vertices';
import { EMPTY_VERTEX_SEED } from '../vertex-reuse';
import { ringRevisitsCoordinate } from '../vertex-weld';
import {
  checkMultiPolygonInvariants,
  cutWithBoundary,
  intersection,
  difference,
  EMPTY_MULTI_POLYGON,
  isOk,
  multiPolygonFromRing,
  quantizeMultiPolygon,
  quantizeRing,
  ringSelfIntersects,
  settledDifference,
  settledIntersection,
  union,
  locatePointInMultiPolygon,
  POINT_LOCATION,
  QUANTIZE_SCALE,
  quantizeCoordinate,
  segmentsIntersect,
  SEGMENT_RELATION,
  type GeoMultiPolygon,
  type GeoPolygon,
  type GeoRing,
} from '../geometry/index';
import { createGeoParams } from '../geo/geo-params';
import { multiPolygonAreaKm2 } from '../geo/geodesy';
import { planarRingSignedAreaX2 } from '../geo/planar-area';
import { toCell } from '../geometry/quantize';
import { cellRingStrictlyContains, toCellRing } from '../geometry/ring-relation';
import { insertBoundaryVertices } from '../geometry/insert-boundary-vertices';
import type { GeoParams } from '../geo/geo-params';
import { FEATURE_KIND, type Feature, type LeafFeature } from '../feature';
import { asRingId, asVertexId, type RingId, type VertexId } from '../ids';
import { ringEdgeSteps } from '../editing/edge-way';
import { leafShapePieces, resolveLeafShape } from '../hierarchy/resolve-shape';
import { createShape, shapeCirclesWorld } from '../ring';
import { samePointKey } from '../geo/seam';
import { ringOverlapsOwnWorldTurn } from '../geometry/ring-flaws';
import { continuousCorners, isPole, POLE_LAT } from '../world-ring/pole-corner';
import { cutPath } from './drawn-cut';
import { resolveWorldArea } from '../world-ring/recorded-shape';
import { CIRCLING_PROBLEM, circlingProblem } from '../world-ring/circling-draft';
import { hasOneCellWidth, isCalculable, worldAreaOfPlanar } from '../world-ring/world-land';
import { edgeLonSteps, oneTurnRings, WORLD_RING_KIND, worldAreaKm2, type CirclingRing, type WorldArea } from '../world-ring/world-ring';
import { getVertex, type VertexStore } from '../vertex';
import { multiPolygonBBox, type BBox } from '../spatial/bbox';
import {
  KNIFE_LINE_KIND,
  isKnifeLineEmpty,
  type KnifeLine,
  type KnifeLineKind,
} from './knife-line';
import { circlingCut } from './circling-cut';
import { arrangedPieces, cutSides, INITIAL_PLACES, largestFirst, splitResultOf, type IslandPlaces, type SplitOutline, type SplitOutlines } from './islands';
import { SPLIT_REJECT_TEXT } from './messages';
import { ringHasOneCellWidth } from './closed-split-width';
import { newBoundaryPoints, sharedCutPointsByOutline, sharedPointsOnEdge, type BoundaryEdge, type OnEdge } from './shared-cut-points';
import { interiorPoint } from './piece-summary';
import { divideByCirclingLine, divideCirclingFace, flatOneTurn, WORLD_SPLIT_FAILURE } from './split-world';

// ---------------------------------------------------------------------------
// Discriminated 分割可能検証結果 (spec §成果物「判別共用体」)
// ---------------------------------------------------------------------------

export const SPLIT_REJECT = {
  /** Target is not a terminal (leaf) feature — 集約地物は分割不可 (FR-44). */
  NotTerminal: 'not-terminal',
  /** The cut line does not pierce the面 into two pieces (貫通せず). */
  DoesNotPierce: 'does-not-pierce',
  /** A resulting side has fewer than 3 vertices on its outer ring (FR-44). */
  TooFewVertices: 'too-few-vertices',
  /** 閉じた線（世界を一周する線も含む）で分けた一方に、幅が 1 目盛り以上ある独立片がない（B724）。 */
  TooThin: 'too-thin',
  /** The boolean op produced an invalid shape (自己交差・不正形状). */
  InvalidShape: 'invalid-shape',
  /** The target's shape could not be resolved (a vertex id is missing). */
  Unresolvable: 'unresolvable',
  /** 世界を一周する輪を持つ面を、この分断線で分ける計算ができない（`split-world.ts`。技術方針 §6.27）。 */
  WorldCircling: 'world-circling',
  /** The cut line itself is degenerate (empty / fewer than 2 points). */
  DegenerateLine: 'degenerate-line',
  /**
   * The open cut self-intersects (figure-eight / chords crossing each other), so the
   * iterative per-chord n-way split cannot honestly resolve it into k+1 simple pieces
   * (HB3-5/19 G3). We reject rather than silently mis-process it.
   */
  SelfIntersectingCut: 'self-intersecting-cut',
  /**
   * n 分割の途中で、ある切片 (境界→内部→境界の一続き) の内側の代表点が、それまでに
   * 切ってできたどの片の内部にも入らなかった (V10 / N-08 の場面 (a))。以前は
   * {@link SPLIT_REJECT.SelfIntersectingCut} と同じ理由コードを使い回していたので、どちらで
   * 断られたかを判別できなかった。
   */
  ChordOutsidePieces: 'chord-outside-pieces',
  /**
   * n 分割の途中で、ある切片で片を切った結果の片側 (交差か差) が空になった
   * (V10 / N-08 の場面 (b))。以前は {@link SPLIT_REJECT.SelfIntersectingCut} と共用だった。
   */
  ChordEmptiesSide: 'chord-empties-side',
  /**
   * 分割してできた形に「1 辺で経度 180 度以上を渡る辺」がある (N-51 / 技術方針 §6.8)。
   *
   * 保存形式は「隣り合う頂点は最短方向で繋がっている」と仮定して経度を連続量へ戻すので、
   * 1 辺で 180 度以上を渡る形は保存して読み直すと必ず別の形になる。これは不具合ではなく
   * 保存形式の恒久的な表現限界なので、**書く側で止める以外に手が無い**。
   *
   * 横に長い面を切ると、集合演算が一直線上に並ぶ途中の頂点を落とすため、切り口と関係の
   * ない外周が「1 本の長い辺」に化けることがある。追加の道具では同じ形を断っているので、
   * ここで素通りさせると「追加では作れない形がナイフでは作れる」という食い違いになる
   * (増分 3 の手直し A5 / 教訓 5.29 単一真実源)。
   */
  LongEdge: 'long-edge',
  /**
   * 引いた分断線に、保存できない長さの辺がある。点は打つたびに短いほうへ置かれる (`placedShortWay`) ので、
   * 該当するのはちょうど 180 度の辺と、世界を一周する閉じた線の閉じる辺である。
   */
  DrawnLongEdge: 'drawn-long-edge',
  /** 引いた分断線で北極の点と南極の点が隣り合い、どの経線に沿うかが決まらない。 */
  PolesAdjacent: 'poles-adjacent',
  /**
   * 分割してできた片の輪が、経度を畳むと同じ座標を 2 回持つ（B665）。そのまま頂点を組み立てると、1 つの輪が同じ頂点を
   * 2 回参照する（FR-32 に反する）。東の端と西の端が同じ位置で重なる面（追加ツールで両端を経度 -180 度と +180 度に
   * 配置した面など）で、結果の輪が両端を持ったままのときに該当する。結合と同じ関数で確かめる（`vertex-weld.ts` の
   * `ringRevisitsCoordinate`。技術方針 §6.8）。
   */
  RingRevisitsCoordinate: 'ring-revisits-coordinate',
} as const;

export type SplitRejectKind = (typeof SPLIT_REJECT)[keyof typeof SPLIT_REJECT];

/** Japanese rejection messages (FR-115). Single source for UI + tests (教訓5.26). */
export const SPLIT_REJECT_MESSAGE: Readonly<Record<SplitRejectKind, string>> = {
  [SPLIT_REJECT.NotTerminal]: SPLIT_REJECT_TEXT.notTerminal,
  [SPLIT_REJECT.DoesNotPierce]: SPLIT_REJECT_TEXT.doesNotPierce,
  [SPLIT_REJECT.TooFewVertices]: SPLIT_REJECT_TEXT.tooFewVertices,
  [SPLIT_REJECT.TooThin]: SPLIT_REJECT_TEXT.tooThin,
  [SPLIT_REJECT.InvalidShape]: SPLIT_REJECT_TEXT.invalidShape,
  [SPLIT_REJECT.Unresolvable]: SPLIT_REJECT_TEXT.unresolvable,
  [SPLIT_REJECT.WorldCircling]: SPLIT_REJECT_TEXT.worldCircling,
  [SPLIT_REJECT.PolesAdjacent]: SPLIT_REJECT_TEXT.polesAdjacent,
  [SPLIT_REJECT.DegenerateLine]: SPLIT_REJECT_TEXT.degenerateLine,
  [SPLIT_REJECT.SelfIntersectingCut]: SPLIT_REJECT_TEXT.selfIntersectingCut,
  [SPLIT_REJECT.ChordOutsidePieces]:
    SPLIT_REJECT_TEXT.chordOutsidePieces,
  [SPLIT_REJECT.ChordEmptiesSide]:
    SPLIT_REJECT_TEXT.chordEmptiesSide,
  [SPLIT_REJECT.LongEdge]: SPLIT_REJECT_TEXT.longEdge,
  [SPLIT_REJECT.DrawnLongEdge]: SPLIT_REJECT_TEXT.drawnLongEdge,
  [SPLIT_REJECT.RingRevisitsCoordinate]: SPLIT_REJECT_TEXT.ringRevisitsCoordinate,
};

/** The minimum vertex count for a valid terminal polygon outer ring (FR-44). */
export const MIN_POLYGON_VERTICES = 3;

/**
 * The two resulting sides of a successful split, each as a GeoMultiPolygon
 * holding ALL of its pieces (教訓5.1). The pieces carry no area: the size order
 * (FR-93 小さい方・既定の継承先) is measured on the project's planet by
 * {@link pieceAreasKm2}, the same numbers the dialog shows (B325, 教訓 5.44).
 */
export interface SplitSide {
  readonly area: GeoMultiPolygon;
  /**
   * 世界を一周する輪郭を持つ面を分けた片の土地。あれば、形と面積はこちらから作る。`area` は、同じ土地を 1 周の範囲の
   * 平らな多角形で書いたもので、下見と片の方角・番号の位置にだけ使う（範囲の端と極の線に沿う辺が入る）。画面に出すときは
   * {@link confirmedArea} を通す。
   */
  readonly world?: WorldArea;
}

/**
 * A point where the OPEN cut line crosses an EXISTING edge of the target leaf
 * partway along it (FR-95 共有辺途中切断点情報). The edge is identified by the ring
 * it belongs to and the edge's start vertex index within that ring, so the
 * split confirm can insert the same vertex on the共有相手 地物's corresponding
 * edge (FR-95). The coordinate is quantize-aligned (技術方針 R2 /
 * 教訓5.38: judged by線分交差) so the same node lands on both features.
 */
export interface EdgeCutPoint {
  /** The target ring whose edge the cut crosses. */
  readonly ringId: RingId;
  /** The index of the edge's start vertex within that ring's vertexId list. */
  readonly edgeStartIndex: number;
  /** The start/end vertex ids of the crossed edge (for partner-edge matching). */
  readonly edgeStartVertexId: VertexId;
  readonly edgeEndVertexId: VertexId;
  /** The quantize-aligned cut-point coordinate (same node for both features). */
  readonly coordinate: WorldCoordinate;
}

export const SPLIT_CHECK_STATUS = {
  Splittable: 'splittable',
  NotSplittable: 'not-splittable',
} as const;

export type SplitCheckResult =
  | {
      readonly status: typeof SPLIT_CHECK_STATUS.Splittable;
      /**
       * All resulting pieces (HB3-5/19 n-way: an open cut crossing the boundary 2k
       * times yields k+1 pieces). `pieces.length >= 2`. The inheritance layer keeps one
       * piece (`smallestPieceIndex` seeds FR-93) and mints the rest as new features.
       */
      readonly pieces: readonly SplitSide[];
      /**
       * 真のとき、開いた分断線を **延ばした先** でも面情報が切れている（B69 の残り。外周が自身に
       * 接する土地と、線の端が穴の中にある土地は、その土地の中だけ線の延長で切る 2 分割の経路を
       * 通る）。画面では確定前にこの内容を表示する。省略時は偽。
       */
      readonly cutsBeyondLine?: boolean;
      /** 外周が 2 つ以上ある面を分けたときの、外周ごとの土地。`pieces` はここから組む。 */
      readonly outlines?: SplitOutlines;
    }
  | {
      readonly status: typeof SPLIT_CHECK_STATUS.NotSplittable;
      readonly reason: SplitRejectKind;
      /** Japanese user-facing message (FR-115). */
      readonly message: string;
    };

function rejection(reason: SplitRejectKind): SplitCheckResult {
  return {
    status: SPLIT_CHECK_STATUS.NotSplittable,
    reason,
    message: SPLIT_REJECT_MESSAGE[reason],
  };
}

// ---------------------------------------------------------------------------
// Clip-polygon construction
// ---------------------------------------------------------------------------


/**
 * Snap every cut-line vertex onto U06's integer quantization grid, dropping the
 * zero-length edges the snap can create (two distinct screen points collapsing
 * onto one grid node). This is the seam-sliver root fix (技術方針 R2 / 単一真実源):
 * the cut line — the ONLY non-grid input to the split — is brought onto the grid
 * BEFORE the clip is built, so the seam crossing both halves derive is computed
 * from grid-aligned segments and the two halves coincide to the quantum. We reuse
 * `quantizeCoordinate` (the single tolerance source) rather than re-deriving a
 * grid here. The array is never mutated; consecutive duplicates that snapping
 * produces are removed so the clip never carries a zero-length seam edge.
 *
 * `closed` mirrors `quantizeRing`'s convention: a CLOSED line's closing edge is
 * implicit, so a trailing vertex that snapped onto the FIRST one is a zero-length
 * closing edge and must be removed too — otherwise a degenerate closed cut like
 * `[A, B, A']` (A' collapsing onto A) would survive the post-snap minimum check
 * (the count would read 3 while only 2 distinct nodes remain — review P2).
 */
function snapCutLine(
  line: readonly WorldCoordinate[],
  closed: boolean,
): WorldCoordinate[] {
  const out: WorldCoordinate[] = [];
  for (const p of line) {
    if (p === undefined) continue;
    const q = quantizeCoordinate(p);
    const prev = out[out.length - 1];
    if (prev !== undefined && prev.lon === q.lon && prev.lat === q.lat) continue;
    out.push(q);
  }
  // For a CLOSED line the closing edge (last → first) is implicit; drop a trailing
  // vertex equal to the first so first === last cannot masquerade as an extra node.
  if (closed) {
    while (out.length >= 2) {
      const first = out[0];
      const last = out[out.length - 1];
      if (first !== undefined && last !== undefined && first.lon === last.lon && first.lat === last.lat) {
        out.pop();
      } else {
        break;
      }
    }
  }
  return out;
}

/**
 * Build the CLOSED clip polygon for an open knife line by CONTINUING the polyline's
 * two END SEGMENTS outward to a far frame that strictly contains the target, then
 * closing the loop by walking that frame's border on ONE side. The resulting clip's
 * ONLY boundary that appears inside the target is the drawn polyline itself — the two
 * end-segment continuations run outward (away from the face, since `linePiercesFace`
 * guarantees both endpoints are already strictly outside), and the frame walk is far
 * outside the target entirely. So intersection / difference of the target against this
 * clip yield the two halves cut by EXACTLY the drawn line, whatever its shape.
 *
 * WHY the frame walk replaces the old parallel-offset reverse path (第8波 flagship):
 * the previous construction returned along a copy of the whole polyline translated by
 * a SINGLE fixed normal, joined to the forward path by two straight CONNECTOR edges in
 * that normal direction. For an AXIS-NON-PARALLEL or BENT (L/V) cut those connectors —
 * running sideways from an endpoint to the far offset copy — sliced THROUGH the target,
 * so the clip's in-face boundary was NOT the drawn line: a legitimate straight tilted
 * cut got rejected as invalid-shape (the offset copy landed on the wrong side and the
 * boolean op degenerated), and an L/V cut manufactured false diagonal chamfers / phantom
 * triangle pieces at the corners the connectors crossed (area was still conserved, so an
 * area-only test passed). Extending the END SEGMENTS along their OWN direction — the way
 * the user's stroke was already heading out of the face — and closing on a far frame keeps
 * every non-drawn boundary edge outside the target, so no phantom edge/vertex can appear.
 * For an axis-parallel straight cut this reduces to the same two vertical/horizontal
 * halves the old path produced (the extensions are collinear with the cut, the frame walk
 * is outside), so the common case is unchanged.
 *
 * Degenerate-extent guard (bug-hunt2 lineage): when an end segment has no usable
 * direction (a looping cut whose endpoints coincide, or a single collapsed node) the
 * continuation direction is derived from the polyline's overall bbox diagonal instead;
 * the caller additionally rejects a clip whose ring area is still ~0 with DegenerateLine,
 * so a polyline with no extent at all can never form a clip.
 */
//
// 増分 8B の手直し（B69）: the "runs outward, away from the face" above holds only for a
// CONVEX face. On a concave one a continuation re-enters the face and cuts where the user
// drew nothing. The function therefore also returns the two CONTINUATIONS (line end →
// frame) so the caller can tell whether that happened and say so (`cutsBeyondLine`).
// Only the outline the line runs through comes here (B69), and only when the chords of its
// outer ring cannot divide it (a line end inside a hole, or an outer ring touching itself).
function openLineToClip(
  line: readonly WorldCoordinate[],
  targetBox: BBox,
): {
  readonly ring: GeoRing;
  readonly continuations: readonly (readonly [WorldCoordinate, WorldCoordinate])[];
} {
  const first = line[0];
  const last = line[line.length - 1];
  if (first === undefined || last === undefined) return { ring: [], continuations: [] };

  // The frame must strictly contain the target AND the whole drawn polyline, with a
  // generous margin so the two end-segment continuations reach it well outside the face
  // and the frame walk never grazes the target. The margin scales with the combined
  // extent (min 720° so a tiny target near the seam still gets a far frame).
  let minLon = targetBox.minX;
  let maxLon = targetBox.maxX;
  let minLat = targetBox.minY;
  let maxLat = targetBox.maxY;
  for (const p of line) {
    if (p === undefined) continue;
    if (p.lon < minLon) minLon = p.lon;
    if (p.lon > maxLon) maxLon = p.lon;
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
  }
  const margin = Math.max((maxLon - minLon + maxLat - minLat) * 10, 720);
  const frame: BBox = {
    minX: minLon - margin,
    maxX: maxLon + margin,
    minY: minLat - margin,
    maxY: maxLat + margin,
  };

  // The outward continuation direction of each end. `last` continues along the last
  // segment (prev → last); `first` continues along the first segment REVERSED (next →
  // first), i.e. the direction the stroke was already leaving the face by. A degenerate
  // end segment (repeated node) falls back to the endpoint chord, then to the overall
  // bbox diagonal — never a zero vector (which would give no exit ray).
  const chord = endDirection(last.lon - first.lon, last.lat - first.lat, line);
  const lastPrev = line[line.length - 2];
  const firstNext = line[1];
  const lastDir = segmentDirection(
    lastPrev !== undefined ? last.lon - lastPrev.lon : chord.dx,
    lastPrev !== undefined ? last.lat - lastPrev.lat : chord.dy,
    chord,
  );
  const firstDir = segmentDirection(
    firstNext !== undefined ? first.lon - firstNext.lon : -chord.dx,
    firstNext !== undefined ? first.lat - firstNext.lat : -chord.dy,
    { dx: -chord.dx, dy: -chord.dy },
  );

  const exitLast = rayToFrame(last, lastDir, frame);
  const exitFirst = rayToFrame(first, firstDir, frame);
  if (exitLast === undefined || exitFirst === undefined) return { ring: [], continuations: [] };

  // Clip = drawn line + continuation out to the frame at `last`, walk the frame border
  // to the `first` exit, then the continuation back in to `first`. Walking the frame
  // corners keeps the closing path strictly on the (outside-the-target) frame boundary.
  const forward: WorldCoordinate[] = line.map((p) => ({ lon: p.lon, lat: p.lat }));
  const frameWalk = walkFrameBorder(exitLast, exitFirst, frame);
  return {
    ring: [...forward, exitLast, ...frameWalk, exitFirst],
    continuations: [
      [first, exitFirst],
      [last, exitLast],
    ],
  };
}

/** Whether segment a→b touches or crosses any ring edge of the face. Pure. */
function segmentMeetsFace(a: WorldCoordinate, b: WorldCoordinate, mp: GeoMultiPolygon): boolean {
  for (const poly of mp) {
    for (const ring of poly) {
      const n = ring.length;
      for (let j = 0; j < n; j += 1) {
        const c = ring[j];
        const d = ring[(j + 1) % n];
        if (c === undefined || d === undefined) continue;
        if (segmentsIntersect(a, b, c, d).relation !== SEGMENT_RELATION.Disjoint) return true;
      }
    }
  }
  return false;
}

/** 辺が縁に触れるか、1 本も触れずに丸ごと面の中にあるか。 */
function edgeMeetsFace(from: WorldCoordinate, to: WorldCoordinate, mp: GeoMultiPolygon): boolean {
  return segmentMeetsFace(from, to, mp) || locatePointInMultiPolygon(from, mp) === POINT_LOCATION.Inside;
}

/** 閉じた線の中に、片の外周の頂点が入るか。 */
function loopHoldsPieceVertex(loop: readonly WorldCoordinate[], mp: GeoMultiPolygon): boolean {
  return mp.some(([outer]) => outer?.some((p) => locatePointInMultiPolygon(p, [[[...loop]]]) === POINT_LOCATION.Inside));
}

/**
 * 面を、描いた線や範囲と同じ周へ揃える (B551)。`drawn` は描いた列を面の基準の経度（先頭の片の中央）の周へ置いた
 * 連続の列、`usual` は `mp` を同じ基準へ揃えた面。
 *
 * ふだんは `usual` を使う。離れた片を持つ面では、基準から 180 度前後離れた片が、`drawn` と 1 周ずれた所に置かれる
 * ことがある。`drawn` の経度の範囲の中央へ揃え直すと、`drawn` に触れる片が増え、いま触れている片を 1 つも失わない
 * ときだけ、そちらを使う。
 * 1 つの片が 2 つの周で `drawn` にかかる形は、面をどこへ置いても揃わない。分割は {@link drawingOnEveryTurn} で見る。
 * 穴あけの範囲は面の中に収まるものだけなので、面を揃えるだけで足りる。
 */
export function alignFaceToDrawing(
  mp: GeoMultiPolygon,
  usual: GeoMultiPolygon,
  drawn: readonly WorldCoordinate[],
  closed: boolean,
): GeoMultiPolygon {
  if (mp.length < 2) return usual;
  const near = alignMultiPolygon(mp, ringLonExtentCenter(drawn));
  const meets = (piece: GeoPolygon): boolean => drawingMeetsPiece(drawn, closed, piece);
  let gains = false;
  for (const [i, piece] of usual.entries()) {
    const other = near[i]!;
    const from = piece[0]?.[0], to = other[0]?.[0];
    // 壊れた記録の、外周に頂点の無い片は、どちらの周でも触れない。
    if (from === undefined || to === undefined) continue;
    if (Math.abs(from.lon - to.lon) < 180 || meets(piece) === meets(other)) continue;
    if (meets(piece)) return usual;
    gains = true;
  }
  return gains ? near : usual;
}

/**
 * 描いた点の列を、面の経度の範囲にかかる全部の周へ写す。どの周の座標で打っても、面のどの端にかかっても、地図の
 * 上で見えているとおりに面と比べるため（B551・B552）。面は動かさず、線の側を写す。元の周（ずらさない列）に近い
 * 順に返す。
 */
function drawingOnEveryTurn(drawn: readonly WorldCoordinate[], mp: GeoMultiPolygon): (readonly WorldCoordinate[])[] {
  const box = multiPolygonBBox(mp);
  if (box === undefined) return [];
  const lons = drawn.map((p) => p.lon);
  return wholeTurnsOver(Math.min(...lons), Math.max(...lons), box.minX, box.maxX).map((dx) =>
    dx === 0 ? drawn : drawn.map((p) => quantizeCoordinate(createCoordinate(p.lon + dx, p.lat))),
  );
}

/** 線や範囲が片に触れるか: 辺が縁に触れる・片の中にある・（閉じた形なら）片を囲む。 */
function drawingMeetsPiece(drawn: readonly WorldCoordinate[], closed: boolean, piece: GeoPolygon): boolean {
  const lons = drawn.map((p) => p.lon);
  const box = multiPolygonBBox([piece]);
  if (box === undefined || Math.max(...lons) < box.minX || Math.min(...lons) > box.maxX) return false;
  const ends = closed ? [...drawn.slice(1), drawn[0]!] : drawn.slice(1);
  return ends.some((to, i) => edgeMeetsFace(drawn[i]!, to, [piece])) || (closed && loopHoldsPieceVertex(drawn, [piece]));
}

/** A non-zero direction for the polyline as a whole (chord, else bbox diagonal). */
function endDirection(
  dx: number,
  dy: number,
  line: readonly WorldCoordinate[],
): { dx: number; dy: number } {
  if (Math.hypot(dx, dy) > CHORD_DEGENERATE_EPS) return { dx, dy };
  let minLon = Number.POSITIVE_INFINITY;
  let maxLon = Number.NEGATIVE_INFINITY;
  let minLat = Number.POSITIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;
  for (const p of line) {
    if (p === undefined) continue;
    if (p.lon < minLon) minLon = p.lon;
    if (p.lon > maxLon) maxLon = p.lon;
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
  }
  return {
    dx: Number.isFinite(minLon) ? maxLon - minLon : 0,
    dy: Number.isFinite(minLat) ? maxLat - minLat : 0,
  };
}

/** A usable segment direction, falling back to `fallback` when the segment is degenerate. */
function segmentDirection(
  dx: number,
  dy: number,
  fallback: { dx: number; dy: number },
): { dx: number; dy: number } {
  if (Math.hypot(dx, dy) > CHORD_DEGENERATE_EPS) return { dx, dy };
  return fallback;
}

/**
 * Where the ray from `origin` (strictly inside `frame`) along direction `dir` first
 * crosses the frame border — the largest slab parameter that keeps the point inside.
 * Returns undefined only for a zero direction (guarded upstream). Pure.
 */
function rayToFrame(
  origin: WorldCoordinate,
  dir: { dx: number; dy: number },
  frame: BBox,
): WorldCoordinate | undefined {
  let t = Number.POSITIVE_INFINITY;
  if (dir.dx > 0) t = Math.min(t, (frame.maxX - origin.lon) / dir.dx);
  else if (dir.dx < 0) t = Math.min(t, (frame.minX - origin.lon) / dir.dx);
  if (dir.dy > 0) t = Math.min(t, (frame.maxY - origin.lat) / dir.dy);
  else if (dir.dy < 0) t = Math.min(t, (frame.minY - origin.lat) / dir.dy);
  if (!Number.isFinite(t) || t <= 0) return undefined;
  return { lon: origin.lon + dir.dx * t, lat: origin.lat + dir.dy * t };
}

/**
 * The frame-corner vertices strictly BETWEEN the border points `from` and `to`, walking
 * counter-clockwise around the frame. `from`/`to` themselves are NOT included (the caller
 * emits them). This closes the clip along the outside-the-target frame border. Pure.
 */
function walkFrameBorder(
  from: WorldCoordinate,
  to: WorldCoordinate,
  frame: BBox,
): WorldCoordinate[] {
  // The four corners at their CCW perimeter params (see framePerimeterParam): the
  // bottom→right corner sits at param 1, right→top at 2, top→left at 3, left→bottom at 0.
  const corners: { param: number; point: WorldCoordinate }[] = [
    { param: 1, point: { lon: frame.maxX, lat: frame.minY } },
    { param: 2, point: { lon: frame.maxX, lat: frame.maxY } },
    { param: 3, point: { lon: frame.minX, lat: frame.maxY } },
    { param: 0, point: { lon: frame.minX, lat: frame.minY } },
  ];
  const start = framePerimeterParam(from, frame);
  const arcTo = forwardArc(start, framePerimeterParam(to, frame));
  // Each corner strictly between `from` and `to` along the CCW walk, in walk order.
  const out = corners
    .filter((c) => {
      const arc = forwardArc(start, c.param);
      return arc > PERIM_EPS && arc < arcTo;
    })
    .sort((a, b) => forwardArc(start, a.param) - forwardArc(start, b.param))
    .map((c) => c.point);
  return out;
}

/**
 * Map a point ON the frame border to a scalar in [0,4) that increases counter-clockwise
 * from the bottom edge: [0,1) bottom (left→right), [1,2) right (bottom→top), [2,3) top
 * (right→left), [3,4) left (top→bottom). A point exactly on a corner maps to that
 * corner's integer. Pure.
 */
function framePerimeterParam(p: WorldCoordinate, frame: BBox): number {
  const w = frame.maxX - frame.minX || 1;
  const h = frame.maxY - frame.minY || 1;
  const onBottom = p.lat <= frame.minY + (frame.maxY - frame.minY) * PERIM_EPS;
  const onTop = p.lat >= frame.maxY - (frame.maxY - frame.minY) * PERIM_EPS;
  const onRight = p.lon >= frame.maxX - (frame.maxX - frame.minX) * PERIM_EPS;
  const onLeft = p.lon <= frame.minX + (frame.maxX - frame.minX) * PERIM_EPS;
  if (onBottom && !onRight) return (p.lon - frame.minX) / w; // [0,1)
  if (onRight) return 1 + (p.lat - frame.minY) / h; // [1,2)
  if (onTop) return 2 + (frame.maxX - p.lon) / w; // [2,3)
  if (onLeft) return 3 + (frame.maxY - p.lat) / h; // [3,4)
  return 0;
}

/** CCW arc length from `a` to `b` on the [0,4) perimeter, always in [0,4). */
function forwardArc(a: number, b: number): number {
  const d = b - a;
  return d >= 0 ? d : d + 4;
}

/**
 * Border-classification tolerance for {@link framePerimeterParam}: a point produced by
 * {@link rayToFrame} lands on a frame edge up to float rounding, so "on this edge" is
 * judged within a tiny fraction of the frame extent rather than by exact equality.
 */
const PERIM_EPS = 1e-9;

/**
 * Below this chord/extent length (in continuous-lon degrees) the polyline has no
 * usable direction for the offset normal — i.e. effectively a single point. It is
 * one quantum of the U06 grid (1 / QUANTIZE_SCALE), the smallest distance two
 * distinct grid nodes can differ by, so a chord at or below it is treated as having
 * collapsed onto one node.
 */
const CHORD_DEGENERATE_EPS = 1 / QUANTIZE_SCALE;

// ---------------------------------------------------------------------------
// n-way OPEN split (HB3-5/19): a cut crossing the boundary 2k times → k+1 pieces.
//
// Strategy (確定プラン iterative-per-chord, G1〜G8): decompose the open line into
// INTERIOR CHORDS (boundary-node → 面内部 → boundary-node), then split whichever
// current piece the chord runs through ALONG THAT CHORD ONLY (ring walk, see
// splitRingByChord). k chords → k+1 pieces. The dangling head/tail (line ends that
// stop inside / start outside) are naturally dropped because a chord needs a boundary
// crossing at BOTH ends (G2). A self-intersecting cut (chords crossing / touching each
// other inside the face) is rejected (G3) rather than mis-processed.
//
// V10 / N-08 (増分 8B): this path used to cut each chord with openLineToClip — the chord
// CONTINUED along its end segments out to a far frame. For a concave face that
// continuation re-enters the face: for a straight line every later chord is collinear
// with chord 1's continuation, so chord 1 already cut along chords 2..k, their interior
// samples then sat exactly ON a piece boundary, no piece "contained" them, and every
// straight line crossing a concave country 4+ times was refused (実データのアルラーク国で
// 南北 110/199・東西 99/199 本). Splitting the ring by the chord itself cuts nothing else.
// ---------------------------------------------------------------------------

/** Scalar projection parameter of `p` onto segment a→b (0 at a, 1 at b). Pure. */
function paramAlong(a: WorldCoordinate, b: WorldCoordinate, p: WorldCoordinate): number {
  const dx = b.lon - a.lon;
  const dy = b.lat - a.lat;
  const len2 = dx * dx + dy * dy;
  if (len2 <= 0) return 0;
  return ((p.lon - a.lon) * dx + (p.lat - a.lat) * dy) / len2;
}

/** The boundary crossings of ONE line segment a→b, quantized + sorted by position along a→b. */
function segmentBoundaryCrossings(
  a: WorldCoordinate,
  b: WorldCoordinate,
  mp: GeoMultiPolygon,
): WorldCoordinate[] {
  const hits: { t: number; point: WorldCoordinate }[] = [];
  for (const poly of mp) {
    for (const ring of poly) {
      const n = ring.length;
      for (let j = 0; j < n; j += 1) {
        const c = ring[j];
        const d = ring[(j + 1) % n];
        if (c === undefined || d === undefined) continue;
        const hit = segmentsIntersect(a, b, c, d);
        if (hit.point === undefined) continue;
        if (hit.relation !== SEGMENT_RELATION.Proper && hit.relation !== SEGMENT_RELATION.Endpoint) {
          continue;
        }
        const t = paramAlong(a, b, hit.point);
        if (t < -1e-9 || t > 1 + 1e-9) continue;
        hits.push({ t, point: quantizeCoordinate(hit.point) });
      }
    }
  }
  hits.sort((x, y) => x.t - y.t);
  const out: WorldCoordinate[] = [];
  for (const h of hits) {
    const prev = out[out.length - 1];
    if (prev !== undefined && coordinatesEqual(prev, h.point)) continue; // a face-vertex hit by both edges
    out.push(h.point);
  }
  return out;
}

/**
 * Decompose the open cut line into INTERIOR CHORDS. Each chord is a polyline that
 * ENTERS the face at a boundary crossing, runs through its interior, and EXITS at a
 * boundary crossing (G2: both ends must be crossings; a dangling head/tail at a line
 * endpoint that is inside the face is dropped). A non-self-intersecting cut crossing
 * the boundary 2k times yields k chords. Pure.
 */
export function splitIntoChords(
  linePts: readonly WorldCoordinate[],
  mp: GeoMultiPolygon,
): WorldCoordinate[][] {
  // 1. Build the augmented vertex list: every original vertex PLUS each segment's
  //    boundary crossings, in order, flagged whether each is a boundary crossing.
  const aug: { point: WorldCoordinate; crossing: boolean }[] = [];
  const first = linePts[0];
  if (first === undefined) return [];
  aug.push({ point: first, crossing: false });
  for (let i = 0; i + 1 < linePts.length; i += 1) {
    const a = linePts[i]!;
    const b = linePts[i + 1]!;
    for (const cr of segmentBoundaryCrossings(a, b, mp)) aug.push({ point: cr, crossing: true });
    aug.push({ point: b, crossing: false });
  }

  // 2. Classify each gap (in/out via its midpoint) and collect the INSIDE runs bounded by
  //    boundary crossings at BOTH ends — those are the chords.
  //
  //    増分 8B の手直し（反証 2-3）: a run is ALSO ended at every boundary node it meets
  //    on the way, even when the gaps on both sides of that node are inside. That is the
  //    line touching the ring from inside (the tip of a notch) and going back in. Before,
  //    the run went on through the touch point, which then became an INTERIOR node of one
  //    chord lying ON the ring: the ring walk produced a pinched half (不正形状) and the
  //    chord's sample point sat on the boundary (chord-outside-pieces). Two chords that
  //    share that node are fine (chordsSelfIntersect allows a shared end), and the result
  //    is the same as a line drawn a hair away from the tip.
  // 区間の中点が面の内側（どれかの多角形の内側。穴は U06 の偶奇で抜ける）にあるか。
  const insideAt = (k: number): boolean =>
    locatePointInMultiPolygon(midpoint(aug[k]!.point, aug[k + 1]!.point), mp) === POINT_LOCATION.Inside;
  const chords: WorldCoordinate[][] = [];
  let i = 0;
  while (i + 1 < aug.length) {
    if (!insideAt(i)) {
      i += 1;
      continue;
    }
    let j = i + 1;
    while (!aug[j]!.crossing && j + 1 < aug.length && insideAt(j)) {
      j += 1;
    }
    if (aug[i]!.crossing && aug[j]!.crossing) {
      chords.push(aug.slice(i, j + 1).map((p) => p.point));
    }
    i = j;
  }
  return chords;
}

/** Midpoint of two world coordinates (planar; inputs are already seam-anchored). */
function midpoint(a: WorldCoordinate, b: WorldCoordinate): WorldCoordinate {
  return createCoordinate((a.lon + b.lon) / 2, (a.lat + b.lat) / 2);
}

/**
 * A point strictly inside the face along a chord: the midpoint of the chord's FIRST
 * segment. {@link splitIntoChords} classified exactly that gap as inside by exactly
 * that midpoint, so it is never on the ring (増分 8B の手直し / 反証 2-3: the old pick,
 * an interior vertex of the chord, could be a point where the line touched the ring).
 * Chords never cross or touch each other inside the face (G3), so no earlier chord runs
 * through it either.
 */
function chordInteriorSample(chord: readonly WorldCoordinate[]): WorldCoordinate {
  return midpoint(chord[0]!, chord[1] ?? chord[chord.length - 1]!);
}

/** The discriminated result of the n-way piece collector. */
type PiecesResult =
  | { readonly ok: true; readonly pieces: readonly GeoMultiPolygon[] }
  | { readonly ok: false; readonly reason: SplitRejectKind };

/**
 * Whether two chords cross or touch each other INSIDE the face (G3: a genuinely
 * self-intersecting cut). Two chords may legitimately share an END node (the line
 * touched the boundary at one point and went back in), so a contact that is an end of
 * both chords is allowed; every other contact — a proper crossing, a touch at an
 * interior point, a collinear overlap — is a self-intersection. A chord is also checked
 * against itself (non-adjacent segments). Pure.
 */
function chordsSelfIntersect(chords: readonly (readonly WorldCoordinate[])[]): boolean {
  const isEndOf = (chord: readonly WorldCoordinate[], p: WorldCoordinate): boolean =>
    coordinatesEqual(chord[0]!, p) || coordinatesEqual(chord[chord.length - 1]!, p);
  for (let ci = 0; ci < chords.length; ci += 1) {
    const a = chords[ci]!;
    for (let cj = ci; cj < chords.length; cj += 1) {
      const b = chords[cj]!;
      for (let i = 0; i + 1 < a.length; i += 1) {
        const startJ = ci === cj ? i + 2 : 0; // same chord: skip itself and its neighbour
        for (let j = startJ; j + 1 < b.length; j += 1) {
          const hit = segmentsIntersect(a[i]!, a[i + 1]!, b[j]!, b[j + 1]!);
          if (hit.relation === SEGMENT_RELATION.Disjoint) continue;
          if (hit.relation === SEGMENT_RELATION.Endpoint && hit.point !== undefined) {
            const p = quantizeCoordinate(hit.point);
            if (ci !== cj && isEndOf(a, p) && isEndOf(b, p)) continue;
          }
          return true;
        }
      }
    }
  }
  return false;
}

/** Squared planar distance from `p` to segment a→b, plus the clamped parameter along it. */
function pointSegmentDistance2(
  p: WorldCoordinate,
  a: WorldCoordinate,
  b: WorldCoordinate,
): { readonly d2: number; readonly t: number } {
  const t = Math.min(1, Math.max(0, paramAlong(a, b, p)));
  const x = a.lon + (b.lon - a.lon) * t - p.lon;
  const y = a.lat + (b.lat - a.lat) * t - p.lat;
  return { d2: x * x + y * y, t };
}

/**
 * A chord end located on a ring: on an existing vertex (`t === 0` at `edge`) or partway
 * along the edge `edge → edge+1` (`0 < t < 1`).
 */
interface RingSpot {
  readonly edge: number;
  readonly t: number;
}

/**
 * How far (in grid quanta) a chord end may sit from the ring edge it was computed on.
 * The crossing is quantized onto the U06 grid, so it lies within half a quantum of the
 * true edge per axis; 2 quanta leaves slack without ever reaching a different edge of a
 * real map (the closest distinct vertices on the derle data are many quanta apart).
 */
const RING_SPOT_TOLERANCE = 2 / QUANTIZE_SCALE;

/**
 * 点 `p` が辺 a→b の **途中**（両端を除く）に、切り口を記録するとき（{@link computeEdgeCuts} の
 * 判定）と同じ許容幅 {@link RING_SPOT_TOLERANCE} で乗っているかどうか。経度は `p` の周囲に寄せて
 * 比較する（辺が経度 ±180 をまたいでも同じ結果になる）。分割の切り口をより新しい年の歴史の錨の隣の
 * 辺へ入れてよいかの判定に使う（B145。端がその錨で動いて切り口が辺から外れた場合は入れない）。
 * 純粋関数。
 */
export function liesMidEdge(p: WorldCoordinate, a: WorldCoordinate, b: WorldCoordinate): boolean {
  const a2 = createCoordinate(anchorLonToRef(a.lon, p.lon), a.lat);
  const b2 = createCoordinate(anchorLonToRef(b.lon, a2.lon), b.lat);
  return liesMidSegment(p, a2, b2);
}

/** {@link liesMidEdge} の、3 点とも連続の経度で渡すもの。 */
export function liesMidSegment(p: WorldCoordinate, a: WorldCoordinate, b: WorldCoordinate): boolean {
  const { d2, t } = pointSegmentDistance2(p, a, b);
  return t > 0 && t < 1 && d2 <= RING_SPOT_TOLERANCE * RING_SPOT_TOLERANCE;
}

/** Locate a chord end on `ring` (vertex equality first, else the nearest edge). */
function locateOnRing(ring: GeoRing, p: WorldCoordinate): RingSpot | undefined {
  const n = ring.length;
  for (let i = 0; i < n; i += 1) {
    if (coordinatesEqual(ring[i]!, p)) return { edge: i, t: 0 };
  }
  let best: RingSpot | undefined;
  let bestD2 = Number.POSITIVE_INFINITY;
  for (let i = 0; i < n; i += 1) {
    const { d2, t } = pointSegmentDistance2(p, ring[i]!, ring[(i + 1) % n]!);
    if (d2 < bestD2) {
      bestD2 = d2;
      best = { edge: i, t };
    }
  }
  if (best === undefined || bestD2 > RING_SPOT_TOLERANCE * RING_SPOT_TOLERANCE) return undefined;
  // A spot that clamps onto an edge END is that vertex — but then the vertex-equality
  // pass above would have matched unless the point is off-grid by a hair. Keep it strictly
  // mid-edge so the walk below inserts it as its own node.
  return { edge: best.edge, t: Math.min(Math.max(best.t, Number.EPSILON), 1 - Number.EPSILON) };
}

/**
 * Split ONE simple ring along a chord whose two ends lie on the ring and whose interior
 * runs strictly inside it (V10 / N-08 root fix). The ring is walked from the chord's
 * start P to its end Q and closed back along the chord (one half), and from Q to P and
 * closed along the chord forwards (the other half). NOTHING but the chord is cut — unlike
 * the old far-frame clip, whose continuation re-entered a concave face.
 *
 * P and Q are inserted as their own nodes when they fall mid-edge. Their coordinates are
 * the quantized crossings `splitIntoChords` computed against the QUANTIZED ring, i.e. the
 * same node `computeEdgeCuts` hands to the shared-edge neighbour (FR-95), so the seam node
 * and the neighbour's inserted node coincide. Returns undefined when either end cannot be
 * located on the ring, or both ends are the same spot (no area on one side). Pure.
 */
function splitRingByChord(
  ring: GeoRing,
  chord: readonly WorldCoordinate[],
): readonly [GeoRing, GeoRing] | undefined {
  const p = chord[0];
  const q = chord[chord.length - 1];
  if (p === undefined || q === undefined || chord.length < 2) return undefined;
  const sp = locateOnRing(ring, p);
  const sq = locateOnRing(ring, q);
  if (sp === undefined || sq === undefined) return undefined;
  if (sp.edge === sq.edge && sp.t === sq.t) return undefined;

  // Walk the ring once, inserting P / Q (mid-edge) right after their edge's start vertex,
  // ordered by their position along that edge; remember where each landed.
  const aug: WorldCoordinate[] = [];
  let ip = -1;
  let iq = -1;
  const n = ring.length;
  for (let i = 0; i < n; i += 1) {
    if (sp.edge === i && sp.t === 0) ip = aug.length;
    if (sq.edge === i && sq.t === 0) iq = aug.length;
    aug.push(ring[i]!);
    const mids: { t: number; which: 'p' | 'q' }[] = [];
    if (sp.edge === i && sp.t > 0) mids.push({ t: sp.t, which: 'p' });
    if (sq.edge === i && sq.t > 0) mids.push({ t: sq.t, which: 'q' });
    mids.sort((x, y) => x.t - y.t);
    for (const m of mids) {
      if (m.which === 'p') {
        ip = aug.length;
        aug.push(p);
      } else {
        iq = aug.length;
        aug.push(q);
      }
    }
  }
  if (ip < 0 || iq < 0 || ip === iq) return undefined;

  const walk = (from: number, to: number): WorldCoordinate[] => {
    const out: WorldCoordinate[] = [];
    const m = aug.length;
    for (let k = from; ; k = (k + 1) % m) {
      out.push(aug[k]!);
      if (k === to) break;
    }
    return out;
  };
  const inner = chord.slice(1, chord.length - 1);
  const half1 = [...walk(ip, iq), ...[...inner].reverse()];
  const half2 = [...walk(iq, ip), ...inner];
  return [half1, half2];
}

/**
 * Normalize a ring-walk half through U06 (quantize + kernel normalize + invariant check),
 * the same defense every boolean result gets (技術方針 R2). A chord strictly inside a
 * simple ring yields a simple half, so anything other than ONE polygon with ONE ring is a
 * degeneracy and is refused rather than silently reshaped.
 */
function normalizeHalf(ring: GeoRing): GeoMultiPolygon | undefined {
  const res = union(multiPolygonFromRing(ring), EMPTY_MULTI_POLYGON);
  if (!isOk(res)) return undefined;
  if (res.result.length !== 1 || res.result[0]!.length !== 1) return undefined;
  return res.result;
}

/**
 * Collect the k+1 pieces of an OPEN cut on a SIMPLE face (one polygon, one ring) by
 * splitting, chord by chord, the piece each chord runs through along that chord only
 * (G1/G6). `chords` are the {@link splitIntoChords} of the line on every turn it meets the face. `mp` must already be quantized onto the U06 grid (checkSplittable does it) so
 * the chord ends are the same nodes {@link computeEdgeCuts} produces (FR-95).
 *
 * Rejections (each its own reason, V10 / §M-6):
 *   - no chord at all → 貫通せず;
 *   - chords crossing / touching each other inside the face → 自己交差 (G3, a real one);
 *   - a chord whose interior lies in no current piece → chord-outside-pieces (should not
 *     happen once self-intersection is excluded; kept as an honest defensive code);
 *   - a chord whose ends cannot be placed on that piece's ring, or that leaves one side
 *     without area → chord-empties-side;
 *   - a half that U06 cannot normalize into one simple polygon → 不正形状.
 * Pure.
 */
export function collectOpenPieces(
  chords: readonly (readonly WorldCoordinate[])[],
  mp: GeoMultiPolygon,
): PiecesResult {
  if (chords.length === 0) return { ok: false, reason: SPLIT_REJECT.DoesNotPierce };
  if (chordsSelfIntersect(chords)) return { ok: false, reason: SPLIT_REJECT.SelfIntersectingCut };

  // Each chord cuts exactly ONE current piece (the one its interior sample lands in); that
  // piece is replaced by its two halves, so k chords ⇒ k+1 pieces.
  const pieces: GeoMultiPolygon[] = [mp];
  for (const chord of chords) {
    const sample = chordInteriorSample(chord);
    const idx = pieces.findIndex((piece) => locatePointInMultiPolygon(sample, piece) === POINT_LOCATION.Inside);
    if (idx < 0) return { ok: false, reason: SPLIT_REJECT.ChordOutsidePieces };
    const piece = pieces[idx]!;
    const outer = piece.length === 1 && piece[0]!.length === 1 ? piece[0]![0] : undefined;
    if (outer === undefined) return { ok: false, reason: SPLIT_REJECT.InvalidShape };
    const halves = splitRingByChord(outer, chord);
    if (halves === undefined) return { ok: false, reason: SPLIT_REJECT.ChordEmptiesSide };
    const a = normalizeHalf(halves[0]);
    const b = normalizeHalf(halves[1]);
    if (a === undefined || b === undefined) return { ok: false, reason: SPLIT_REJECT.InvalidShape };
    pieces.splice(idx, 1, a, b);
  }

  if (pieces.length < 2) return { ok: false, reason: SPLIT_REJECT.DoesNotPierce };
  for (const p of pieces) {
    if (!everyOuterRingHasMinVertices(p)) return { ok: false, reason: SPLIT_REJECT.TooFewVertices };
  }
  return { ok: true, pieces };
}

/**
 * 外周が 1 つの土地（目盛りへ揃えたもの）を、外周に対して求めた切片 `chords` で k+1 片に分ける。外周だけを切片で分けてから、
 * 各片の穴を差し引く。切片が渡る穴は一緒に切れ、触れない穴は、まわりの片にそのまま残る。
 */
function divideAlongChords(
  [outer, ...holes]: GeoPolygon,
  chords: readonly (readonly WorldCoordinate[])[],
): PiecesResult {
  const collected = collectOpenPieces(chords, [[outer!]]);
  if (!collected.ok || holes.length === 0) return collected;
  const pieces: GeoMultiPolygon[] = [];
  for (const piece of collected.pieces) {
    const res = difference(piece, holes.map((ring) => [ring]));
    // A piece always keeps the stretch of the outer ring it was cut from, so it can
    // never vanish into the holes; an empty result is a degeneracy → refuse honestly.
    if (!isOk(res) || res.result.length === 0) return { ok: false, reason: SPLIT_REJECT.InvalidShape };
    pieces.push(res.result);
  }
  return { ok: true, pieces };
}

/**
 * {@link divideAlongChords} の片が、それぞれ線の左側か。切片を 1 本渡るたびに側が入れ替わるように塗り分け、1 本目の切片の
 * すぐ左を左側とする。線が回り込んで、片が切片によって左にも右にもなるときも、切片の両側は必ず違う側になる。
 */
function leftOfChords(
  outer: GeoRing,
  chords: readonly (readonly WorldCoordinate[])[],
  pieces: readonly GeoMultiPolygon[],
): boolean[] {
  // 外周を切片 1 本だけで分けた左側。外周が反時計回りなら、切片を順にたどって閉じるほうである。
  const lefts = chords.map((chord): GeoMultiPolygon =>
    [[splitRingByChord(outer, chord)?.[planarRingSignedAreaX2(outer) > 0 ? 1 : 0] ?? []]]);
  const timesLeft = (p: WorldCoordinate, of: readonly GeoMultiPolygon[]): number =>
    of.filter((left) => locatePointInMultiPolygon(p, left) === POINT_LOCATION.Inside).length;
  const besideFirst = timesLeft(chordInteriorSample(chords[0]!), lefts.slice(1));
  return pieces.map((piece) => (timesLeft(interiorPoint(piece[0]!)!, lefts) + besideFirst) % 2 === 1);
}

// ---------------------------------------------------------------------------
// Seam alignment (R3: U05 owns ±360° unwrap; we anchor BOTH inputs to one branch)
// ---------------------------------------------------------------------------

/**
 * 分断線を連続の経度にして、先頭の頂点を `ref` の周へ置く（Codex M-antimeridian）。線は開いた
 * 列なので閉じた輪の展開（`unwrapRingAnchored`）を使わない。面の整列は `alignMultiPolygon` が
 * 片ごとに行う（輪を 1 本ずつ先頭の頂点で寄せると、幅の広い面の穴が別の周へ行って埋まる）。線は
 * 面から離れた所で始まることも、面の両端にかかることもあるので、面とは全部の周の写しで比べる
 * （{@link drawingOnEveryTurn}）。
 */
function unwrapAnchoredRing(ring: readonly WorldCoordinate[], ref: number): WorldCoordinate[] {
  const continuous = unwrapRing([...ring]);
  const first = continuous[0];
  if (first === undefined) return continuous;
  const shift = anchorLonToRef(first.lon, ref) - first.lon;
  if (shift === 0) return continuous;
  return continuous.map((cc) => createCoordinate(cc.lon + shift, cc.lat));
}

// ---------------------------------------------------------------------------
// Pierce detection (FR-90 / 教訓5.38: 線分交差で判定)
// ---------------------------------------------------------------------------

/**
 * Decide whether the OPEN cut polyline pierces the target face — i.e. whether it
 * (`line`, one of its `turns` from {@link drawingOnEveryTurn})
 * truly transits FROM outside the face, THROUGH its interior, BACK to outside,
 * which is the only way an open polyline can divide a single face into two pieces
 * (FR-90「外から外へ抜けて初めて 2 分割しうる」).
 *
 * The gate is a HARD outside→outside transit, not mere interior contact:
 *   (1) BOTH endpoints of the polyline must be STRICTLY OUTSIDE the filled face
 *       (not inside, not on the boundary). A cut wholly inside the face, or with
 *       one endpoint dangling inside (a "T" that does not exit), never bisects the
 *       面 — yet such a line has interior points, so an interior-contact test would
 *       wrongly accept it and the openLineToClip extrusion would then manufacture a
 *       split along edges the user never drew (Codex H1: OPEN cut over-acceptance).
 *   (2) The line must cross the outer boundary at ≥2 distinct boundary positions
 *       (`countBoundaryTransits`). 教訓5.38: judged by線分交差, and a transit through
 *       an EXISTING polygon vertex (FR-77 grid-snap: a corner-to-corner diagonal or
 *       a corner-entry/edge-exit cut) classifies as an Endpoint contact, never
 *       Proper — `countBoundaryTransits` counts BOTH so those真の貫通 are accepted.
 *
 * Both conditions are required: (1) alone would accept a line that merely touches
 * the boundary twice without spanning it from outside to outside; (2) alone would
 * accept a line that starts inside and only exits once. Together they pin the
 * outside→through→outside transit FR-90 mandates. The post-op pieces
 * non-empty check remains as defense-in-depth, but is no longer the sole gate.
 */
function linePiercesFace(
  line: readonly WorldCoordinate[],
  turns: readonly (readonly WorldCoordinate[])[],
  mp: GeoMultiPolygon,
): boolean {
  // (1) Both endpoints strictly OUTSIDE the face — a true outside→outside cut (FR-90 外から外へ): outside every
  //     piece's filled region AND not lying on any ring boundary. 教訓5.1: every piece is considered.
  if (!endsOutsideFace(turns, mp)) return false;
  // (2) ≥2 distinct boundary transits (Proper OR through-vertex): the line spans
  //     the boundary, entering and leaving the interior.
  return countBoundaryTransits(line, mp) >= 2;
}

/**
 * 線の両端が面の外にあるか。1 点の判定で、輪の包含ではない。端は、線が切る周だけでなく全部の周で見る。切る周だけで
 * 見ると、地図の上では国の中にある端が、国のどこを横切ったかによって外と判定される。
 */
function endsOutsideFace(turns: readonly (readonly WorldCoordinate[])[], mp: GeoMultiPolygon): boolean {
  const outside = (p: WorldCoordinate | undefined): boolean =>
    p !== undefined && locatePointInMultiPolygon(p, mp) === POINT_LOCATION.Outside;
  return turns.every((turn) => outside(turn[0]) && outside(turn[turn.length - 1]));
}

/**
 * Count boundary transits: a Proper crossing of a boundary edge counts as one;
 * an Endpoint contact (the line passes THROUGH a boundary vertex) also counts as
 * one transit, so a cut entering/exiting via an existing polygon vertex is not
 * mis-classified as a non-pierce. Each (line-segment, ring-edge) contact is
 * counted at most once; an Endpoint shared with the next edge of the same ring is
 * de-duplicated by keying on the quantized contact coordinate.
 */
function countBoundaryTransits(line: readonly WorldCoordinate[], mp: GeoMultiPolygon): number {
  const contacts = new Set<string>();
  let proper = 0;
  for (let i = 0; i + 1 < line.length; i += 1) {
    const a = line[i];
    const b = line[i + 1];
    if (a === undefined || b === undefined) continue;
    for (const poly of mp) {
      for (const ring of poly) {
        const n = ring.length;
        for (let j = 0; j < n; j += 1) {
          const c = ring[j];
          const d = ring[(j + 1) % n];
          if (c === undefined || d === undefined) continue;
          const hit = segmentsIntersect(a, b, c, d);
          if (hit.relation === SEGMENT_RELATION.Proper) {
            proper += 1;
          } else if (hit.relation === SEGMENT_RELATION.Endpoint && hit.point !== undefined) {
            contacts.add(continuousCoordKey(hit.point));
          }
        }
      }
    }
  }
  return proper + contacts.size;
}

// ---------------------------------------------------------------------------
// 遠い枠までの延長で切る 2 分割（外周が自分に接する土地・線の端が穴の中の線）と、外周ごとの分割
// ---------------------------------------------------------------------------

/** 刃で分けた 2 つの側。 */
interface TwoSides {
  readonly inside: GeoMultiPolygon;
  readonly outside: GeoMultiPolygon;
  /** 丸め前の境の頂点を戻さない形で作り直したか。 */
  readonly rebuilt: boolean;
}

/** 面を刃の内と外に分ける。形が壊れたら undefined。空の面は空のまま返す。 */
function cutByBlade(mp: GeoMultiPolygon, blade: GeoMultiPolygon, kind: KnifeLine['kind']): TwoSides | undefined {
  if (mp.length === 0) return { inside: [], outside: [], rebuilt: false };
  // 2 片を集合演算で作る経路は、刃が開いていても丸め前の同じ証拠から元の頂点を戻せる。
  let [inside, outside] = cutWithBoundary(mp, blade);
  let rebuilt = false;
  if (kind === KNIFE_LINE_KIND.Open && (!isOk(inside) || !isOk(outside))) {
    // 交点の丸めで戻した点が自己交差を作ることがある。片方だけを替えず、開いた分断線の従来の 2 片を
    // 作り直す。両方とも通常の U06 の検査を通る必要がある。
    [inside, outside] = [intersection(mp, blade), difference(mp, blade)];
    rebuilt = true;
  }
  if (!isOk(inside) || !isOk(outside)) return undefined;
  return { inside: inside.result, outside: outside.result, rebuilt };
}

/** {@link cutByFarFrame} の結果。 */
type FarFrameResult =
  | {
      readonly ok: true;
      readonly sides: TwoSides;
      /** `sides.inside` が、線の左側か。 */
      readonly leftIsInside: boolean;
      readonly cutsBeyondLine: boolean;
    }
  | { readonly ok: false; readonly reason: SplitRejectKind };

/**
 * 開いた線の両端を遠い枠まで延ばした刃で、外周が 1 つの面を 2 つの側に分ける。
 *
 * 延長は枠まで続くので、写しを 1 つの刃にまとめられない。線が面の中を通り抜ける周の刃だけで切る。2 つ以上の周で
 * 通り抜ける面（幅の広い面の両端）は順に切り、線を 1 本渡るたびに側が入れ替わるように組む。
 */
function cutByFarFrame(linePts: readonly WorldCoordinate[], mp: GeoMultiPolygon): FarFrameResult {
  // 切る枠の大きさは面の外周の外接矩形から決める（頂点の無い面は貫けない）。穴は外周の中にあるので、正しい
  // 形では穴を含めても同じ矩形になる。穴が外周の外へ出る壊れた記録では、矩形が変わると延長の線が辺と交わる
  // 点の丸めが 1 目盛り動くので、外周だけを見る現在の結果を保つ（どちらを正とするかは決めていない）。
  const box = multiPolygonBBox(mp.map((poly) => poly.slice(0, 1)));
  if (box === undefined) return { ok: false, reason: SPLIT_REJECT.DoesNotPierce };

  const turns = drawingOnEveryTurn(linePts, mp);
  const quantized = quantizeMultiPolygon(mp);
  const cutting = turns.filter((line) => splitIntoChords(line, quantized).length > 0);
  const lines = cutting.length > 0 ? cutting : [linePts];

  let cutsBeyondLine = false;
  let rebuilt = false;
  let leftIsInside = false;
  let sides: Pick<TwoSides, 'inside' | 'outside'> = { inside: mp, outside: [] };
  for (const [n, line] of lines.entries()) {
    // Pre-gate: cheaply reject a line that does not enter the face at all (貫通せず)
    // with the correct message. NOT a Proper-only parity check — a cut entering or
    // exiting through an existing polygon vertex (FR-77 grid-snap) must still pass
    // here; the authoritative 2-piece test is the caller's non-empty gate.
    if (!linePiercesFace(line, turns, mp)) return { ok: false, reason: SPLIT_REJECT.DoesNotPierce };
    const { ring, continuations } = openLineToClip(line, box);
    // Reject a degenerate clip (bug-hunt2): even with the chord guard, a polyline
    // with no spatial extent at all (every snapped vertex on one grid node) yields a
    // zero-area ring. A zero-area clip makes intersection/difference vanish and would
    // mis-report as 貫通せず/不正形状 — surface the honest 分断線の点が足りません instead.
    // The clip ring is built in the seam-anchored planar system, so the planar area
    // (twice, unsigned) is the right degeneracy probe — not a geodesic magnitude.
    const turning = planarRingSignedAreaX2(ring);
    if (Math.abs(turning) <= CHORD_DEGENERATE_EPS) return { ok: false, reason: SPLIT_REJECT.DegenerateLine };
    if (n === 0) leftIsInside = turning > 0;
    const blade: GeoMultiPolygon = [[ring]];
    // B69 の残り（外周が自分に接する面・線の端が穴の中の線）: the continuation
    // may cut where nothing was drawn. Tell the caller so the UI can say so before the
    // split is saved (所有者の原則「削除以外でデータが勝手に変わるのは良くない」).
    cutsBeyondLine ||= continuations.some(([from, to]) => segmentMeetsFace(from, to, mp));
    const a = cutByBlade(sides.inside, blade, KNIFE_LINE_KIND.Open);
    const b = cutByBlade(sides.outside, blade, KNIFE_LINE_KIND.Open);
    if (a === undefined || b === undefined) return { ok: false, reason: SPLIT_REJECT.InvalidShape };
    rebuilt ||= a.rebuilt || b.rebuilt;
    const same = [...a.inside, ...b.outside];
    const flipped = [...a.outside, ...b.inside];
    // 2 本目からは、1 本目の線のそばの側が、1 本目だけで切ったときと変わらない向きに組む。
    const keeps =
      n === 0 ||
      locatePointInMultiPolygon(chordInteriorSample(splitIntoChords(lines[0]!, quantized)[0]!), blade) === POINT_LOCATION.Inside;
    sides = keeps ? { inside: same, outside: flipped } : { inside: flipped, outside: same };
  }
  return { ok: true, sides: { ...sides, rebuilt }, leftIsInside, cutsBeyondLine };
}

/**
 * 切片の両端が、どれも両側の片の頂点になっているか。切片の端が元の頂点の 1 目盛り隣に来ると、集合演算が片側の端だけを動かし、
 * 片どうしが目盛りより細く重なることがある。
 */
function chordEndsMatch(chords: readonly (readonly WorldCoordinate[])[], pieces: readonly GeoMultiPolygon[]): boolean {
  const corners = pieces.map((piece) => new Set(piece.flat(2).map(continuousCoordKey)));
  return chords.every((chord) =>
    [chord[0]!, chord[chord.length - 1]!].every((end) => corners.filter((keys) => keys.has(continuousCoordKey(end))).length >= 2));
}

/** {@link cutEachOutline} の、外周 1 つ分。`halves` は線の左側と右側。線が通らなければ無い。 */
interface DividedOutline {
  readonly whole: GeoMultiPolygon;
  readonly halves?: readonly [GeoMultiPolygon, GeoMultiPolygon];
  readonly cutsBeyondLine?: boolean;
  readonly defaultSide?: 0 | 1;
  /** この外周を切った閉じた刃の実在する辺。 */
  readonly cuttingEdges?: readonly BoundaryEdge[];
}

/**
 * 外周が 2 つ以上ある面情報を、外周ごとに、線を描いた所だけで切る（B69）。線を延長するのは、線の端が穴の中にある
 * 土地、外周が自身に接する土地、切片で分けると片どうしの端が合わない土地の中だけである。線が通らない土地は、切らずに
 * 元の形のまま返す。線が通ったのに切れない土地が 1 つでもあれば、面全体の分割を拒否する。`InvalidShape` は組み直して
 * 求め直すため、ほかの理由で拒否する土地がないときだけ返す。土地は {@link largestFirst} の順で返す。
 */
function cutEachOutline(
  linePts: readonly WorldCoordinate[],
  turns: readonly (readonly WorldCoordinate[])[],
  mp: GeoMultiPolygon,
):
  | { readonly ok: true; readonly outlines: readonly DividedOutline[]; readonly restoresNearby: boolean }
  | { readonly ok: false; readonly reason: SplitRejectKind } {
  if (!endsOutsideFace(turns, mp)) return { ok: false, reason: SPLIT_REJECT.DoesNotPierce };
  const outlines: DividedOutline[] = [];
  let restoresNearby = false;
  let invalidShape = false;
  for (const whole of largestFirst(mp.map((poly): GeoMultiPolygon => [poly]), sideOf)) {
    const quantized = quantizeMultiPolygon(whole);
    if (!turns.some((turn) => splitIntoChords(turn, quantized).length > 0)) {
      outlines.push({ whole });
      continue;
    }
    const outer = quantized[0]![0]!;
    const chords = splitsIntoManyPieces(whole) ? turns.flatMap((turn) => splitIntoChords(turn, [[outer]])) : [];
    let cutsBeyondLine = false;
    let halves: readonly [GeoMultiPolygon, GeoMultiPolygon];
    const divided = chords.length > 0 ? divideAlongChords(quantized[0]!, chords) : undefined;
    if (divided?.ok === false) {
      if (divided.reason !== SPLIT_REJECT.InvalidShape) return divided;
      invalidShape = true;
      continue;
    }
    if (divided !== undefined && chordEndsMatch(chords, divided.pieces)) {
      const left = leftOfChords(outer, chords, divided.pieces);
      halves = [divided.pieces.filter((_, i) => left[i]).flat(), divided.pieces.filter((_, i) => !left[i]).flat()];
      restoresNearby = true;
    } else {
      const cut = cutByFarFrame(linePts, whole);
      if (!cut.ok) {
        if (cut.reason !== SPLIT_REJECT.InvalidShape) return cut;
        invalidShape = true;
        continue;
      }
      halves = cut.leftIsInside ? [cut.sides.inside, cut.sides.outside] : [cut.sides.outside, cut.sides.inside];
      ({ cutsBeyondLine } = cut);
      restoresNearby ||= cut.sides.rebuilt;
    }
    if (halves.some((half) => half.length === 0)) return { ok: false, reason: SPLIT_REJECT.DoesNotPierce };
    outlines.push({ whole, halves, cutsBeyondLine });
  }
  if (invalidShape) return { ok: false, reason: SPLIT_REJECT.InvalidShape };
  if (outlines.every(({ halves }) => halves === undefined)) return { ok: false, reason: SPLIT_REJECT.DoesNotPierce };
  return { ok: true, outlines, restoresNearby };
}

/** 閉じた線では外周ごとに内側・外側を計算する。刃に触れない土地は差を求めず元の外周を保つ。 */
function cutEachClosedOutline(
  turns: readonly (readonly WorldCoordinate[])[],
  mp: GeoMultiPolygon,
  cut = (whole: GeoMultiPolygon, blade: GeoMultiPolygon) => cutByBlade(whole, blade, KNIFE_LINE_KIND.Closed),
): readonly DividedOutline[] | undefined {
  const blades = turns.map((loop) => ({ loop, box: multiPolygonBBox([[loop]]), cells: toCellRing(loop) }));
  // 自己交差した刃を「囲まれた」だけで通さない。従来と同じ集合演算の検査へ渡す。
  const simple = turns.length > 0 && turns.every((loop) => checkMultiPolygonInvariants([[loop]]).length === 0);
  const outlines: DividedOutline[] = [];
  for (const polygon of mp) {
    const whole = [polygon];
    const box = multiPolygonBBox(whole);
    const candidates = blades.filter(({ box: bladeBox }) => {
      return box !== undefined && bladeBox !== undefined && box.minX <= bladeBox.maxX && box.maxX >= bladeBox.minX &&
        box.minY <= bladeBox.maxY && box.maxY >= bladeBox.minY;
    });
    if (candidates.length === 0) {
      outlines.push({ whole, defaultSide: 1 });
      continue;
    }
    // 外周が刃の内側に面積を持って収まるとき、穴を含めて全部が内側。接触も整数で証明する。
    if (simple && polygon[0] !== undefined &&
      candidates.some(({ cells }) => cellRingStrictlyContains(cells, toCellRing(polygon[0]!))) &&
      checkMultiPolygonInvariants(whole).length === 0) {
      outlines.push({ whole, defaultSide: 0 });
      continue;
    }
    const divided = cut(whole, candidates.map(({ loop }) => [loop]));
    if (divided === undefined) return undefined;
    if (divided.inside.length === 0 || divided.outside.length === 0) {
      if (divided.inside.length + divided.outside.length === 0) return undefined;
      outlines.push({ whole, defaultSide: divided.inside.length === 0 ? 1 : 0 });
    } else {
      outlines.push({ whole, halves: [divided.inside, divided.outside], cuttingEdges: candidates.flatMap(({ loop }) =>
        loop.map((p, i): BoundaryEdge => [p, loop[(i + 1) % loop.length]!])) });
    }
  }
  return outlines;
}

/**
 * 辺を共有して接する土地へ、ほかの土地の切り口の点を挿す。行き先が分かれても、接する辺の頂点が両側でそろう。接していなければ、
 * どの形も変えない。
 */
function shareCutPoints(outlines: readonly DividedOutline[], geometric = false): readonly DividedOutline[] {
  const pointsOf = (areas: readonly GeoMultiPolygon[]): WorldCoordinate[] => areas.flat(3);
  if (geometric) {
    const edges = outlines.map(({ whole }) => whole.flatMap((polygon) => polygon.flatMap((ring) =>
      ring.map((p, i): BoundaryEdge => [p, ring[(i + 1) % ring.length]!]))));
    const boundaryAdded = outlines.map(({ whole, halves }) => newBoundaryPoints(
      (halves ?? []).flat().flatMap((polygon) => polygon.flatMap((ring) =>
        ring.map((p, i): BoundaryEdge => [p, ring[(i + 1) % ring.length]!]))),
      new Set(pointsOf([whole]).map(samePointKey))));
    const shared = sharedCutPointsByOutline(edges, boundaryAdded, outlines.map(({ cuttingEdges }) => cuttingEdges ?? []));
    const withPoints = (area: GeoMultiPolygon, points: readonly OnEdge[]): GeoMultiPolygon =>
      points.length === 0 ? area : area.map((polygon) => polygon.map((ring) => {
        const known = new Set(ring.map(continuousCoordKey));
        return insertBoundaryVertices(ring, (a, b) => sharedPointsOnEdge(a, b, points).filter(({ coordinate }) => !known.has(continuousCoordKey(coordinate))));
      }));
    return outlines.map((outline, i) => ({
      ...outline,
      whole: withPoints(outline.whole, shared[i]!),
      ...(outline.halves === undefined ? {} : {
        halves: [withPoints(outline.halves[0], shared[i]!), withPoints(outline.halves[1], shared[i]!)] as const,
      }),
    }));
  }
  const added = outlines.map(({ whole, halves }) => {
    const known = new Set(pointsOf([whole]).map(continuousCoordKey));
    return pointsOf(halves ?? []).filter((p) => !known.has(continuousCoordKey(p)));
  });
  const within = { toleranceCells: 2 };
  const touching = outlines.flatMap(({ whole }, i) => {
    const others = added.flatMap((points, j) => (j === i ? [] : points));
    const before = new Set(pointsOf([whole]));
    return pointsOf(restoreDroppedPointsAcross([whole], others, within)).filter((p) => !before.has(p));
  });
  if (touching.length === 0) return outlines;
  const share = (area: GeoMultiPolygon): GeoMultiPolygon => {
    const shared = restoreDroppedPointsAcross([area], touching, within)[0]!;
    return checkMultiPolygonInvariants(shared).length === 0 ? shared : area;
  };
  return outlines.map((outline) => ({
    ...outline,
    whole: share(outline.whole),
    ...(outline.halves === undefined ? {} : { halves: [share(outline.halves[0]), share(outline.halves[1])] as const }),
  }));
}

/** 極の線を越えた、地図の外の緯度（度）。面はここに無いので、値は結果に出ない。 */
const BEYOND_POLE_LAT = 95;
const beyondPole = (p: WorldCoordinate): WorldCoordinate =>
  isPole(p) ? createCoordinate(p.lon, Math.sign(p.lat) * BEYOND_POLE_LAT) : p;

/** 経度 180 度以上の辺があるか。開いた線が極を通る間は、極という 1 つの点にいるので数えない。 */
const cutHasLongEdge = (points: readonly WorldCoordinate[], kind: KnifeLineKind): boolean => {
  if (kind === KNIFE_LINE_KIND.Closed) return hasLongEdge(points, true);
  const inMap = ({ lat }: WorldCoordinate): boolean => Math.abs(lat) < POLE_LAT;
  return points.slice(1).some((to, i) => (inMap(points[i]!) || inMap(to)) && hasLongEdge([points[i]!, to], false));
};

// ---------------------------------------------------------------------------
// Public: 分割可能検証 (spec §成果物 主関数 1)
// ---------------------------------------------------------------------------

/**
 * Validate that `target` (a terminal leaf feature) can be split by `line` into
 * two valid polygons, each with ≥3 vertices (FR-44 / FR-90). Returns a
 * discriminated result carrying both halves on success or a machine-readable
 * reason + Japanese message on failure (教訓5.26: テスト可能な戻り値 + 通知用文言).
 *
 * 集約地物は受け取らない (FR-44 / 教訓5.25): a non-leaf target is rejected before any
 * geometry runs, so the幾何・編集案 path never sees an aggregate.
 *
 * 集合演算が断って片が作れないときは、線が面の角や辺にほぼ接している（B935）。断られた分割だけを、組み直して求める
 * {@link checkRebuiltSplit} に任せる。
 */
export function checkSplittable(
  target: Feature,
  store: VertexStore,
  drawn: KnifeLine,
): SplitCheckResult {
  const line = throughCorners(target, store, drawn);
  const direct = checkDirectSplit(target, store, line);
  if (direct.status === SPLIT_CHECK_STATUS.Splittable || direct.reason !== SPLIT_REJECT.InvalidShape) return direct;
  return checkRebuiltSplit(target, store, line) ?? direct;
}

/**
 * 分断線の点と点の間が、面の頂点から {@link RING_SPOT_TOLERANCE} 以内を横切るときは、その頂点を通す（B976）。交点は目盛りへ
 * 丸めるので、前の分割の線をなぞった線でも、前の切り口の 1 目盛り隣に切り口ができる。すると、隣の境に頂点の無い点が乗ったり、
 * 2 つの片がわずかに重なったりする。動かすのは線だけで、面と隣の頂点は動かず、片を合わせた土地も変わらない。
 *
 * 利用者が置いた点は動かさず、その点から目盛り 4 つ以内の頂点へも寄せない。面の辺に沿って走る線（辺の両端がどちらも近い）も、極細の片の扱い（B724）を変えないよう、
 * そのままにする。
 */
function throughCorners(target: Feature, store: VertexStore, line: KnifeLine): KnifeLine {
  if (target.kind !== FEATURE_KIND.Leaf || circlingCut(line) !== null) return line;
  const rings = target.shape.rings.map(({ vertexIds }) => vertexIds.map((id) => getVertex(store, id)?.coordinate));
  const within = (d2: number): boolean => d2 <= RING_SPOT_TOLERANCE * RING_SPOT_TOLERANCE;
  const cornersBetween = (a: WorldCoordinate, end: WorldCoordinate): WorldCoordinate[] => {
    if (isPole(a) || isPole(end)) return [];
    const b = createCoordinate(anchorLonToRef(end.lon, a.lon), end.lat);
    const [low, high] = [Math.min(a.lat, b.lat) - RING_SPOT_TOLERANCE, Math.max(a.lat, b.lat) + RING_SPOT_TOLERANCE];
    const beside = (corner: WorldCoordinate | undefined): { readonly at: WorldCoordinate; readonly t: number } | undefined => {
      if (corner === undefined || isPole(corner) || corner.lat < low || corner.lat > high) return undefined;
      const at = createCoordinate(anchorLonToRef(corner.lon, (a.lon + b.lon) / 2), corner.lat);
      const { d2, t } = pointSegmentDistance2(at, a, b);
      return within(d2) ? { at, t } : undefined;
    };
    // 置いた点が頂点のそばにあれば、頂点へ寄せない。寄せると、線が置いた点との間を往復して分けられないことがある。
    const atEnd = (at: WorldCoordinate): boolean => [a, b].some((p) => within(((p.lon - at.lon) ** 2 + (p.lat - at.lat) ** 2) / 4));
    return rings.flatMap((ring) => {
      const near = ring.map(beside);
      return near.flatMap((it, i) =>
        it === undefined || atEnd(it.at) || near.at(i - 1) !== undefined || near[(i + 1) % near.length] !== undefined ? [] : [it]);
    }).sort((p, q) => p.t - q.t).map(({ at }) => at);
  };
  const next = line.kind === KNIFE_LINE_KIND.Closed ? [...line.points.slice(1), ...line.points.slice(0, 1)] : line.points.slice(1);
  const points = line.points.flatMap((p, i) => (next[i] === undefined ? [p] : [p, ...cornersBetween(p, next[i])]));
  return points.length === line.points.length ? line : { ...line, points };
}

/**
 * 片が作れずに拒否された分割を、世界を一周する面情報と同じ計算（{@link checkCirclingSplit}）で求める。穴あけの
 * `carveByLoop` と同じく、拒否された演算を目盛りの整数で組み直す。面情報または閉じた線がもともと壊れているとき、
 * 分けられないとき、2 つの片が切り口の同じ点を参照しないとき、片を記録用の形式に変換できないときは undefined を返す。
 */
function checkRebuiltSplit(target: Feature, store: VertexStore, line: KnifeLine): SplitCheckResult | undefined {
  const face = target.kind === FEATURE_KIND.Leaf ? resolveLeafShape(target.shape, store) : undefined;
  if (face === undefined) return undefined;
  const loop = line.kind === KNIFE_LINE_KIND.Closed ? [[unwrapRing([...line.points])]] : [];
  if ([face, loop].some((mp) => checkMultiPolygonInvariants(quantizeMultiPolygon(mp)).length > 0)) return undefined;
  const rebuilt = checkCirclingSplit(target as LeafFeature, store, line);
  if (rebuilt.status === SPLIT_CHECK_STATUS.Splittable) {
    const pieces = rebuilt.pieces.flatMap(({ world }) => (world === undefined ? [] : [world]));
    if (piecesKeepOutline(target as LeafFeature, store, pieces) && pieces.every(isRecordable)) return rebuilt;
  }
  if (line.kind !== KNIFE_LINE_KIND.Closed) return undefined;
  if (face.length > 1) {
    // 組み直しでも外周単位を保つ。全体を集合演算に渡すと、接する島が再び一つになる。
    const points = quantizeRing(loop[0]![0]!);
    const aligned = quantizeMultiPolygon(alignMultiPolygon(face, ringLonExtentCenter(points)));
    const sourceRings = leafShapePieces((target as LeafFeature).shape);
    if (sourceRings === undefined || sourceRings.length !== aligned.length) return undefined;
    const outlines = cutEachClosedOutline(drawingOnEveryTurn(points, aligned), aligned, (whole, blade) => {
      const inside = settledIntersection(whole, blade);
      const outside = settledDifference(whole, blade);
      if (!isOk(inside) || !isOk(outside)) return undefined;
      const [a, b] = restoreDroppedPointsAcross([inside.result, outside.result], [whole, blade, inside.result, outside.result].flat(3));
      return { inside: a!, outside: b!, rebuilt: true };
    });
    if (outlines === undefined) return undefined;
    const sideOfWorld = (mp: GeoMultiPolygon): SplitSide => {
      const world = worldAreaOfPlanar(mp);
      return { area: oneTurnRings(world), world };
    };
    const shared = shareCutPoints(outlines, true);
    // 元の接辺も半片の境と同じく内部になるため、全体の境の集合とは比べられない。元の記録の
    // 外周・穴の組ごとに、同じ段階で同じ輪郭検算を行う。元の順は alignMultiPolygon から変えていない。
    for (const [index, { whole, halves }] of shared.entries()) {
      const source = { ...(target as LeafFeature), shape: createShape(sourceRings[index]!) };
      const parts = (halves ?? [whole]).map(worldAreaOfPlanar);
      if (!parts.every((part) => isCalculable(part) && isRecordable(part)) || !piecesKeepOutline(source, store, parts)) return undefined;
    }
    const all = shared.flatMap(({ whole, halves }) => (halves ?? [whole]).flat());
    if (checkMultiPolygonInvariants(all).length > 0) return undefined;
    const result = splittableOutlines(shared.map(({ whole, halves, defaultSide }) => ({
      whole: sideOfWorld(whole),
      ...(halves === undefined ? {} : { halves: [sideOfWorld(halves[0]), sideOfWorld(halves[1])] as const }),
      ...(defaultSide === undefined ? {} : { defaultSide }),
    })), true);
    if (result.status !== SPLIT_CHECK_STATUS.Splittable) return undefined;
    const pieces = result.pieces.flatMap(({ world }) => world === undefined ? [] : [world]);
    return pieces.every((side) => isCalculable(side) && isRecordable(side)) ? result : undefined;
  }
  const flat = divideOnOneTurn(target as LeafFeature, store, loop[0]![0]!);
  if (!flat?.every((side) => hasOneCellWidth(side) && isRecordable(side))) return undefined;
  const sideOfWorld = (world: WorldArea): SplitSide => ({ area: oneTurnRings(world), world });
  const sides: [SplitSide, SplitSide] = [sideOfWorld(flat[0]), sideOfWorld(flat[1])];
  return { status: SPLIT_CHECK_STATUS.Splittable, pieces: sides };
}

/** 片を記録の形に書いて読み直しても同じ土地か。書けない片は、確定の段階で例外にせず、線を引いた所で断る。 */
function isRecordable(piece: WorldArea): boolean {
  let n = 0;
  const next = (): string => String((n += 1));
  const ids = { nextVertexId: () => asVertexId(next()), nextRingId: () => asRingId(next()) };
  return buildWorldPieceShape(piece, ids, createVertexPool(), EMPTY_VERTEX_SEED) !== undefined;
}

/**
 * 面を、閉じた線 `points` の内側と外側（この順。土地が無い側は空）に、目盛りの整数だけで分ける。`divideByLoop` は、
 * 東西の周の写しで交点の丸めが違うと、縁を輪につなげずに断る。面と線を合わせて世界の 1 周に収まるときは写しが
 * 要らないので、写しを作らずに求める。1 周に収まらないか、2 つの片の境が元の輪郭と合わなければ undefined。穴あけでも
 * 使う。
 */
export function divideOnOneTurn(target: LeafFeature, store: VertexStore, points: readonly WorldCoordinate[]): readonly [WorldArea, WorldArea] | undefined {
  const resolved = resolveLeafShape(target.shape, store);
  if (resolved === undefined) return undefined;
  const line = quantizeRing(unwrapRing([...points]));
  const face = quantizeMultiPolygon(alignMultiPolygon(resolved, ringLonExtentCenter(line)));
  const loop = multiPolygonFromRing(line);
  const span = multiPolygonBBox([...face, ...loop]);
  if (span === undefined || span.maxX - span.minX >= 360) return undefined;
  const inside = settledIntersection(face, loop);
  const outside = settledDifference(face, loop);
  if (!isOk(inside) || !isOk(outside)) return undefined;
  const corners = [face, loop, inside.result, outside.result].flat(3);
  const pieces = [inside, outside].map(({ result }) => worldAreaOfPlanar(restoreDroppedPoints(result, corners))) as [WorldArea, WorldArea];
  return pieces.every(isCalculable) && piecesKeepOutline(target, store, pieces) ? pieces : undefined;
}

/** {@link checkSplittable} の、断られた計算を組み直さない版。穴あけは、組み直しを自分で受け持つので、これを使う。 */
export function checkDirectSplit(
  target: Feature,
  store: VertexStore,
  line: KnifeLine,
): SplitCheckResult {
  if (target.kind !== FEATURE_KIND.Leaf) {
    return rejection(SPLIT_REJECT.NotTerminal);
  }
  if (shapeCirclesWorld(target.shape)) {
    const ring = circlingCut(line);
    if (ring !== null) return checkSplitAroundWorld(target, store, ring);
  }
  const minPoints = line.kind === KNIFE_LINE_KIND.Closed ? 3 : 2;
  if (isKnifeLineEmpty(line) || line.points.length < minPoints) {
    return rejection(SPLIT_REJECT.DegenerateLine);
  }

  const leaf: LeafFeature = target;
  if (shapeCirclesWorld(leaf.shape)) return checkCirclingSplit(leaf, store, line);
  const resolvedMp = resolveLeafShape(leaf.shape, store);
  if (resolvedMp === undefined) {
    return rejection(SPLIT_REJECT.Unresolvable);
  }

  // R3 seam alignment: anchor BOTH the target rings AND the cut line onto ONE
  // common longitude branch (the target's outer-ring reference) before any
  // geometry. The resolved target keeps its stored ±360° branch; if the cut was
  // drawn on a different replica (target near −180°, cut near +180°) the two would
  // be ~360° apart and the boolean ops would see no overlap. Anchoring removes that
  // mismatch; for single-branch (non-seam) inputs it is the identity.
  const refLon = referenceLonForMultiPolygon(resolvedMp);
  const usualMp = alignMultiPolygon(resolvedMp, refLon);

  // Seam-unwrap the cut line into a single continuous run before geometry (R3),
  // then SNAP every cut vertex onto the same integer grid U06 quantizes to
  // (技術方針 R2 / 単一真実源). WHY this is the seam-sliver root fix: a cut drawn from
  // SCREEN pixels (screen→world) carries sub-grid float residue. If the clip is
  // built from those raw floats, U06 quantizes the clip and the target
  // INDEPENDENTLY inside intersection() and difference(), and the seam crossing
  // the kernel computes can land a sub-grid distance apart between the two halves
  // — U10 then sees a thin positive-area SEAM SLIVER and U06's difference cannot
  // converge within the round cap (ConvergenceFailure). Snapping the cut line to
  // the grid HERE makes the clip's seam edge grid-aligned, so both halves derive
  // their shared seam vertices from the identical grid-aligned segments and the
  // two halves coincide to the quantum (proven for screen-derived non-integer
  // cuts in split-geometry.seam.test.ts). The snap is the SAME grid the proposal
  // layer mints vertices on (quantizeCoordinate), so no second tolerance is born.
  const placedPts = snapCutLine(
    unwrapAnchoredRing([...line.points], refLon),
    line.kind === KNIFE_LINE_KIND.Closed,
  );
  const path = cutPath({ kind: line.kind, points: placedPts });
  if (path === undefined) return rejection(SPLIT_REJECT.PolesAdjacent);
  // 極に届く普通の面は、極の線が輪郭の辺になる。開いた線は、その辺を越えて面の外へ出す。
  const linePts = line.kind === KNIFE_LINE_KIND.Open ? path.map(beyondPole) : [...path];

  // Re-check the minimum AFTER the snap: distinct screen points can collapse onto
  // one grid node (an open line whose two clicks landed within one grid cell, or a
  // closed line whose first/last fold together), leaving too few unique vertices to
  // form a cut. Without this the degenerate input would mis-report as 貫通せず /
  // 不正形状 instead of the honest 分断線の点が足りません (FR-115 / 教訓5.26).
  if (linePts.length < minPoints) {
    return rejection(SPLIT_REJECT.DegenerateLine);
  }
  if (cutHasLongEdge(linePts, line.kind)) {
    return rejection(SPLIT_REJECT.DrawnLongEdge);
  }

  const targetMp = alignFaceToDrawing(
    resolvedMp,
    usualMp,
    linePts,
    line.kind === KNIFE_LINE_KIND.Closed,
  );

  // HB3-5/19 n-way split scope: the chord path is taken for an OPEN cut on a face of ONE
  // polygon whose outer ring is simple (holes allowed — see below); a cut crossing the
  // outer boundary 2k times yields k+1 pieces. A CLOSED cut or a pinched-outer
  // face goes through a two-sided clip. A multi-region face is cut outline by outline:
  // `cutEachOutline` for open lines, `cutEachClosedOutline` for closed lines. targetMp +
  // linePts are already seam-anchored to ONE branch above (R3) so the chord planar geometry
  // is correct across the antimeridian.
  //
  // V10 / N-08 (増分 8B): the chord path now cuts along the chords ONLY (ring walk), so it
  // also takes the ONE-chord case. The far-frame clip of the 2-way path continues the
  // line's end segments outward, and on a CONCAVE face that continuation re-enters the
  // face and silently cuts parts the user never crossed (a short line over one arm of a U
  // also slices the other arm). The 2-way path stays for CLOSED cuts (no continuation) and
  // for pinched faces (現状分析 §11-14: those still fall to 2 pieces — the UI says
  // so before confirming, and `cutsBeyondLine` says when the continuation cut something).
  // The chord path works on the QUANTIZED face so its chord ends are exactly the nodes
  // computeEdgeCuts inserts on a shared-edge neighbour (FR-95).
  //
  // 増分 8B の手直し（B69 / GPT 重 3・反証 2-1）: a face with HOLES (one polygon, simple
  // outer ring) takes the chord path too. Only the OUTER ring is split along the chords
  // (the chords are found against the outer ring alone, so a chord runs straight over a
  // hole), and each piece then has the holes subtracted (`difference`). A hole a chord
  // crosses is thereby cut along the chord as well; a hole it does not touch stays whole in
  // the piece around it. Before, such faces took the far-frame path, and a short line over
  // one arm of a concave sea also cut its other arms (実データ 34 地物・面積で 18%).
  let pieces: GeoMultiPolygon[];
  let cutsBeyondLine = false;
  const manyPiecesFace = splitsIntoManyPieces(targetMp);
  const quantizedTarget = manyPiecesFace ? quantizeMultiPolygon(targetMp) : targetMp;
  const quantizedOuter: GeoMultiPolygon = manyPiecesFace ? [[quantizedTarget[0]![0]!]] : [];
  // 線は、面にかかる全部の周で見る。幅の広い面の両端を 1 本の線が横切れば、両方が切片になる。
  const turns = drawingOnEveryTurn(linePts, targetMp);
  const chordsByTurn =
    line.kind === KNIFE_LINE_KIND.Open && manyPiecesFace
      ? turns.map((turn) => ({ turn, chords: splitIntoChords(turn, quantizedOuter) })).filter(({ chords }) => chords.length > 0)
      : [];
  const chords = chordsByTurn.flatMap((it) => it.chords);
  let useLegacyRestoration = chords.length >= 1;
  let outlines: readonly DividedOutline[] | undefined;
  let cutArea = targetMp;
  if (chords.length >= 1) {
    // One chord keeps the 2-way gate's meaning: the line must run outside → through →
    // outside (FR-90). A line that dangles inside stays 貫通せず, as before. The gate looks
    // at the WHOLE face: a line end inside a hole is outside the face.
    if (chords.length === 1 && !linePiercesFace(chordsByTurn[0]!.turn, turns, targetMp)) {
      return rejection(SPLIT_REJECT.DoesNotPierce);
    }
    const divided = divideAlongChords(quantizedTarget[0]!, chords);
    if (!divided.ok) return rejection(divided.reason);
    pieces = [...divided.pieces];
  } else if (line.kind === KNIFE_LINE_KIND.Open && targetMp.length > 1) {
    const cut = cutEachOutline(linePts, turns, targetMp);
    if (!cut.ok) return rejection(cut.reason);
    ({ outlines, restoresNearby: useLegacyRestoration } = cut);
    pieces = outlines.flatMap(({ halves }) => halves ?? []);
    cutArea = outlines.flatMap(({ whole, halves }) => (halves === undefined ? [] : whole));
  } else if (line.kind === KNIFE_LINE_KIND.Closed && targetMp.length > 1) {
    outlines = cutEachClosedOutline(turns, targetMp);
    if (outlines === undefined) return rejection(SPLIT_REJECT.InvalidShape);
    pieces = outlines.flatMap(({ halves }) => halves ?? []);
  } else {
    let sides: TwoSides | undefined;
    if (line.kind === KNIFE_LINE_KIND.Closed) {
      // 面に触れる全部の周の線をまとめて 1 つの分断線にする。触れない写しは、演算の入力を変えないよう
      // 入れない。
      const loops = turns.filter((loop) => targetMp.some((piece) => drawingMeetsPiece(loop, true, piece)));
      if (loops.length === 0) return rejection(SPLIT_REJECT.DoesNotPierce);
      sides = cutByBlade(targetMp, loops.map((loop) => [loop]), line.kind);
      if (sides === undefined) return rejection(SPLIT_REJECT.InvalidShape);
    } else {
      const cut = cutByFarFrame(linePts, targetMp);
      if (!cut.ok) return rejection(cut.reason);
      ({ sides, cutsBeyondLine } = cut);
      useLegacyRestoration = sides.rebuilt;
    }
    // Both sides must be non-empty (a 2-piece split) — otherwise the line did not
    // actually divide the face (貫通せず / fully-inside line that vanished).
    if (sides.inside.length === 0 || sides.outside.length === 0) {
      return rejection(SPLIT_REJECT.DoesNotPierce);
    }
    pieces = [sides.inside, sides.outside];
    // B724: 丸めでできた幅 1 目盛り未満の片だけでは、閉じた線で分割できたことにしない。
    // ほかに幅のある片がある側はそのまま許す（極細の片も勝手に落とさない）。
    if (line.kind === KNIFE_LINE_KIND.Closed &&
        pieces.some((side) => !side.some((poly) => ringHasOneCellWidth(poly[0] ?? [])))) {
      return rejection(SPLIT_REJECT.TooThin);
    }
  }

  // Each piece's every outer ring must have ≥3 vertices (FR-44 最低 3 頂点). collectOpenPieces
  // already enforces this; the 2-way path is checked here.
  for (const p of pieces) {
    if (!everyOuterRingHasMinVertices(p)) {
      return rejection(SPLIT_REJECT.TooFewVertices);
    }
  }

  // 集合演算で消えた一直線上の途中の頂点を、元の面と線の点からすべての片へ挿入し直す（合体（結合）・
  // 穴あけと同じ処理）。長い辺の有無にかかわらず戻すので、下見の片も確定時の片と同じ頂点を持つ。切り口の
  // 点が、隣と共有する一直線上の頂点の 1〜2 目盛り横にずれても、その頂点を戻す（戻さないと隣との共有が
  // 切れる）。南極点の行で世界を一周する面では、消えると長い辺になる（B272）。
  pieces = restoreDroppedPointsAcross(pieces, [...cutArea.flat(2), ...linePts]);

  // 弦を歩く片と、上で従来の 2 片に戻した場合は、開いた刃の従来の補正も共通の検査の前に行う。切り
  // 口の点が格子の外の交点を丸めた点で終わるため、元の頂点が片の辺にちょうどは乗らないことがある。
  // 辺から 2 目盛り以内で、両端からはその幅より離れた、どの片にもない元の頂点を戻す（B277。判定の
  // 本体は `restoreDroppedPoints` の許容値の形で、合体・穴あけと同じ処理）。
  if (useLegacyRestoration) {
    const restored = restoreDroppedPointsAcross(pieces, cutArea.flat(2), {
      toleranceCells: 2,
      onlyCandidatesMissingFromAllResults: true,
    });
    const areaChanged = (area: GeoMultiPolygon, i: number): boolean =>
      area.some((poly, j) => poly.some((ring, k) => ring !== pieces[i]![j]![k]));
    if (
      restored.some(
        (area, i) => areaChanged(area, i) && checkMultiPolygonInvariants(area).length > 0,
      )
    ) {
      return rejection(SPLIT_REJECT.InvalidShape);
    }
    pieces = restored;
  }

  // N-51 / 技術方針 §6.8: 1 辺で経度 180 度以上を渡る形は保存して読み直すと必ず別の形になるので、
  // 確定させずにここで断る。ここに到達するのは、挿し直しても残る長い辺である。ここで調べるのは
  // `targetMp` / `linePts` と同じ **連続経度** の系 (R3 で 1 本の枝へ寄せた後) の値である。代表値
  // ([-180,180) へ畳んだ値) に掛けると、正常な日付変更線またぎ (179° → −179°) が 358° と出て
  // 誤検出される。述語は `domain/geo/long-edge.ts` の関数だけを呼ぶ (教訓 5.29 単一真実源)。
  if (outlines !== undefined) {
    let next = 0;
    outlines = shareCutPoints(outlines.map((outline) =>
      outline.halves === undefined ? outline : { ...outline, halves: [pieces[next++]!, pieces[next++]!] }), line.kind === KNIFE_LINE_KIND.Closed);
    pieces = outlines.flatMap(({ whole, halves }) => halves ?? [whole]);
  }
  if (pieces.some((p) => countLongEdgesInMultiPolygon(p) > 0)) return rejection(SPLIT_REJECT.LongEdge);
  // 東の端と西の端が同じ位置で重なる面を、片が両端を持ったままになる線で切ると、片の輪が同じ頂点を 2 回参照する
  // （B665）。両端が別々の片に入る分割（開いた分断線で東西に分ける形）は該当しない。
  if (pieces.some(ringRevisitsCoordinate)) return rejection(SPLIT_REJECT.RingRevisitsCoordinate);

  if (outlines !== undefined) {
    return splittableOutlines(outlines.map(({ whole, halves, defaultSide, cutsBeyondLine: beyond }): SplitOutline => ({
      whole: sideOf(whole),
      ...(halves === undefined ? {} : { halves: [sideOf(halves[0]), sideOf(halves[1])] as const }),
      ...(defaultSide === undefined ? {} : { defaultSide }),
      ...(beyond === true ? { cutsBeyondLine: true } : {}),
    })), line.kind === KNIFE_LINE_KIND.Closed);
  }
  const sides = pieces.map(sideOf);
  return {
    status: SPLIT_CHECK_STATUS.Splittable,
    pieces: sides,
    ...(cutsBeyondLine ? { cutsBeyondLine: true } : {}),
  };
}

/**
 * 割らずに記録できる土地か。できない土地は、線で切った形のほかに行き先を選べない。世界を一周する土地は、`area` が下見用に 1 周で
 * 切った形で、極の線などに長い辺を持つので、そこでは調べない。一周の輪のまま記録できる。
 */
const canStayWhole = ({ area, world }: SplitSide): boolean =>
  world?.some(({ outer }) => outer.kind === WORLD_RING_KIND.Circling) === true ||
  (countLongEdgesInMultiPolygon(area) === 0 && !ringRevisitsCoordinate(area));

/**
 * 外周ごとに切った土地を、行き先を変えられる島と、いつも切る土地に分けて、最初の行き先で 2 つの片に組む。`outlines` は
 * {@link largestFirst} の順で渡す。
 */
function splittableOutlines(outlines: readonly SplitOutline[], geometric = false): SplitCheckResult {
  const main = outlines.find(({ halves }) => halves !== undefined);
  const isFixed = (it: SplitOutline): boolean => geometric ? it.halves !== undefined : it === main || (it.halves !== undefined && !canStayWhole(it.whole));
  const parts: SplitOutlines = { fixed: outlines.filter(isFixed), islands: geometric ? largestFirst(outlines.filter((it) => !isFixed(it)), ({ whole }) => whole) : outlines.filter((it) => !isFixed(it)), ...(geometric ? { geometric: true } : {}) };
  const { pieces, cutsBeyondLine } = arrangedPieces(parts, largerCutSide(parts), INITIAL_PLACES);
  if (geometric) {
    if (pieces.some(({ area, world }) => world === undefined && checkMultiPolygonInvariants(area).length > 0)) return rejection(SPLIT_REJECT.InvalidShape);
    if (pieces.some(({ area, world }) => (world ?? area).length === 0)) return rejection(SPLIT_REJECT.DoesNotPierce);
    if (pieces.some(({ area, world }) => world === undefined ? !area.some(([outer]) => ringHasOneCellWidth(outer ?? [])) : !hasOneCellWidth(world))) {
      return rejection(SPLIT_REJECT.TooThin);
    }
  }
  return {
    status: SPLIT_CHECK_STATUS.Splittable,
    pieces,
    ...(cutsBeyondLine ? { cutsBeyondLine: true } : {}),
    ...(!geometric || parts.islands.length > 0 ? { outlines: parts } : {}),
  };
}

const REASON_OF_WORLD_FAILURE = {
  [WORLD_SPLIT_FAILURE.NotDivided]: SPLIT_REJECT.DoesNotPierce,
  [WORLD_SPLIT_FAILURE.SelfCrossing]: SPLIT_REJECT.SelfIntersectingCut,
  [WORLD_SPLIT_FAILURE.Calculation]: SPLIT_REJECT.WorldCircling,
} as const;

/** {@link checkSplittable} の、世界を一周する分断線の版。片は北側・南側の順。 */
function checkSplitAroundWorld(leaf: LeafFeature, store: VertexStore, ring: CirclingRing): SplitCheckResult {
  const area = resolveWorldArea(leaf.shape, store);
  if (area === undefined) return rejection(SPLIT_REJECT.Unresolvable);
  if (!isCalculable(area)) return rejection(SPLIT_REJECT.WorldCircling);
  const problem = circlingProblem(ring);
  if (problem !== null) {
    return rejection(problem === CIRCLING_PROBLEM.SelfIntersecting ? SPLIT_REJECT.SelfIntersectingCut : SPLIT_REJECT.DegenerateLine);
  }
  const divided = divideByCirclingLine(area, ring);
  if (!divided.ok) return rejection(REASON_OF_WORLD_FAILURE[divided.reason]);
  // B724: 下見用に 1 周で切る前の輪を見る。
  if (!divided.pieces.every(hasOneCellWidth)) return rejection(SPLIT_REJECT.TooThin);
  const sideOfWorld = (world: WorldArea): SplitSide => ({ area: flatOneTurn(world, 0), world });
  if (divided.outlines !== undefined) return splittableOutlines(divided.outlines.map(({ whole, halves, defaultSide }) => ({
    whole: sideOfWorld([whole]),
    ...(halves === undefined ? {} : { halves: [sideOfWorld(halves[0]), sideOfWorld(halves[1])] as const }),
    ...(defaultSide === undefined ? {} : { defaultSide }),
  })), true);
  return { status: SPLIT_CHECK_STATUS.Splittable, pieces: divided.pieces.map(sideOfWorld) };
}

/** {@link checkSplittable} の、世界を一周する輪郭を持つ面の版。線の読み方と断りは普通の面と同じ。 */
function checkCirclingSplit(leaf: LeafFeature, store: VertexStore, line: KnifeLine): SplitCheckResult {
  const area = resolveWorldArea(leaf.shape, store);
  if (area === undefined) return rejection(SPLIT_REJECT.Unresolvable);
  if (!isCalculable(area)) return rejection(SPLIT_REJECT.WorldCircling);
  const closed = line.kind === KNIFE_LINE_KIND.Closed;
  const points = cutPath({ kind: line.kind, points: snapCutLine(unwrapRing([...line.points]), closed) });
  if (points === undefined) return rejection(SPLIT_REJECT.PolesAdjacent);
  if (points.length < (closed ? 3 : 2)) return rejection(SPLIT_REJECT.DegenerateLine);
  if (cutHasLongEdge(points, line.kind)) return rejection(SPLIT_REJECT.DrawnLongEdge);
  if (closed && ringOverlapsOwnWorldTurn(points)) return rejection(SPLIT_REJECT.SelfIntersectingCut);
  const center = ringLonExtentCenter(points);
  const divided = divideCirclingFace(area, { points, closed });
  if (!divided.ok) return rejection(REASON_OF_WORLD_FAILURE[divided.reason]);
  // divideByLoop は穴あけも使うので、その共通処理には分割の幅の条件を入れない。
  if (closed && !divided.pieces.every(hasOneCellWidth)) return rejection(SPLIT_REJECT.TooThin);
  const sideOfWorld = (world: WorldArea): SplitSide => ({ area: flatOneTurn(world, center), world });
  if (divided.outlines !== undefined) {
    const outlines = divided.outlines.map(({ whole, halves, defaultSide }): SplitOutline => ({
      whole: sideOfWorld([whole]),
      ...(halves === undefined ? {} : { halves: [sideOfWorld(halves[0]), sideOfWorld(halves[1])] as const }),
      ...(defaultSide === undefined ? {} : { defaultSide }),
    }));
    // 線が通ったのに切れない領域（中で同じ経路を折り返すなど）があれば、通常の面と同様に全体を
    // 拒否する。
    if (!closed && outlines.some(({ whole, halves }) => halves === undefined && splitIntoChords(points, whole.area).length > 0)) {
      return rejection(SPLIT_REJECT.DoesNotPierce);
    }
    return splittableOutlines(largestFirst(outlines, ({ whole }) => whole), closed);
  }
  return { status: SPLIT_CHECK_STATUS.Splittable, pieces: divided.pieces.map(sideOfWorld) };
}

/**
 * Whether an OPEN cut can split this face into k+1 pieces (現状分析 §11-14): exactly one
 * polygon whose outer ring does not touch or cross itself (some real islands are stored as
 * one ring pinched into a lagoon — that is a hole in disguise, and walking such a ring along
 * a chord does not give two simple halves). HOLES ARE ALLOWED (増分 8B の手直し / B69): the
 * outer ring is split along the chords and the holes are subtracted from each piece. A face
 * with exclaves, or with a pinched outer ring, is split into 2 pieces. Exported so the UI
 * can say so BEFORE confirming (V10 ④).
 *
 * The outer ring is first made longitude-continuous (`unwrapRing`) and then judged on the
 * U06 grid — the same values the split itself works on (反証 2-4: the UI passes the STORED
 * ring, and a face spanning the antimeridian read as self-crossing there while the split,
 * which unwraps first, cut it into 3 pieces). For an already continuous ring the unwrap is
 * the identity. Pure.
 */
export function splitsIntoManyPieces(mp: GeoMultiPolygon): boolean {
  if (mp.length !== 1 || (mp[0]?.length ?? 0) < 1) return false;
  return !ringSelfIntersects(quantizeRing(unwrapRing([...mp[0]![0]!])));
}

/** Wrap a resolved multi-polygon piece as a {@link SplitSide}. */
function sideOf(mp: GeoMultiPolygon): SplitSide {
  return { area: mp };
}

/** Every polygon piece's outer ring (index 0) must have ≥3 vertices (FR-44 / FR-45). */
export function everyOuterRingHasMinVertices(mp: GeoMultiPolygon): boolean {
  for (const poly of mp) {
    const outer = poly[0];
    if (outer === undefined || outer.length < MIN_POLYGON_VERTICES) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Public: 分割実行 (spec §成果物 主関数 2)
// ---------------------------------------------------------------------------

/**
 * The geometric result of a split (spec §成果物 SplitResult 相当). Carries both
 * sides' resolved geometry + area (片落とし禁止: each side is a full multi-polygon),
 * keyed so the inheritance layer can pick the小さい方 (FR-93), PLUS the共有辺途中
 * 切断点情報 (`edgeCuts`) the proposal layer turns into U11 `SharedEdgeCutSpec`s
 * (FR-95). The 旧→新頂点対応写像 needs minted ids and so is produced at the proposal
 * layer; the cut-point edge identities + coordinates are pure geometry and live
 * here (spec §成果物 SplitResult「共有辺途中切断点情報」).
 */
export interface SplitResult {
  /**
   * All resulting pieces (HB3-5/19 n-way: k+1 for 2k crossings). `pieces.length >= 2`.
   */
  readonly pieces: readonly SplitSide[];
  /** {@link SplitCheckResult} と同じ印（延ばした先でも切れている）。省略＝偽。 */
  readonly cutsBeyondLine?: boolean;
  /** {@link SplitCheckResult} の同じ欄に、切り口を付けたもの。島の行き先は `arrangeIslands` で変える。 */
  readonly outlines?: SplitOutlines;
  /** 最初の行き先から変えた島。`outlines` があるときだけ持つ。 */
  readonly islandPlaces?: IslandPlaces;
  /**
   * Every point where the split cut an existing target edge partway along it (FR-95):
   * the new piece vertices lying on an original edge (増分 8B の再手直し — read off the
   * pieces, so the neighbour's node and the piece's vertex are one source). Empty when
   * the cut only meets existing vertices. 片落とし禁止: every cut edge is recorded.
   */
  readonly edgeCuts: readonly EdgeCutPoint[];
}

/**
 * 座標のキー。経度を畳まず、目盛りへも揃えない。面の基準の経度へ寄せた連続の座標どうしを比べる所で
 * 使う（±180 へ畳む `samePointKey`・`vertexCoordKey` を使うと、一周する面の両端が同じキーになる）。
 */
function continuousCoordKey(p: WorldCoordinate): string {
  return `${p.lon},${p.lat}`;
}

/**
 * 片の頂点のうち、**元の外周・穴の上にあるもの**の座標の鍵（格子へ丸めた座標を {@link continuousCoordKey} に通した値）。
 *
 * 片の辺を、引いている片の輪の数で分ける。片どうしは重ならないので、元の外周・穴の上の辺は 1 枚の片だけが
 * 引き、切り口の線の上の辺は両側の 2 枚が同じ 2 点で引く。引く輪が 1 つだけの辺の両端を集める。切り口の
 * 線の上にあって面の内側にある頂点（分断線の点）は、どの辺も 2 枚が引くので入らない。両側の片で切り口の
 * 線の頂点の並びが食い違う辺は 1 枚ずつに数えるので、その端は入る（切り口を落とす側へは倒さない）。純関数。
 */
function pieceBoundaryVertexKeys(pieces: readonly GeoMultiPolygon[]): Set<string> {
  const ringKeys: string[][] = [];
  for (const piece of pieces) {
    for (const poly of piece) {
      for (const ring of poly) ringKeys.push(ring.map((raw) => continuousCoordKey(quantizeCoordinate(raw))));
    }
  }
  const edgeKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const uses = new Map<string, number>();
  const eachEdge = (visit: (a: string, b: string) => void): void => {
    for (const keys of ringKeys) {
      const n = keys.length;
      for (let i = 0; i < n; i += 1) {
        const a = keys[i]!;
        const b = keys[(i + 1) % n]!;
        if (a !== b) visit(a, b);
      }
    }
  };
  eachEdge((a, b) => {
    const k = edgeKey(a, b);
    uses.set(k, (uses.get(k) ?? 0) + 1);
  });
  const out = new Set<string>();
  eachEdge((a, b) => {
    if (uses.get(edgeKey(a, b)) !== 1) return;
    out.add(a);
    out.add(b);
  });
  return out;
}

/**
 * Compute every 共有辺途中切断点 (FR-95) **from the vertices the pieces actually have**
 * (増分 8B の再手直し / 再検証 3-1・2-1): every piece vertex that is NOT an original
 * target vertex and lies on an original target edge (strictly between its ends, within
 * {@link RING_SPOT_TOLERANCE}) is a point where the split cut that edge, and the
 * neighbour sharing the edge needs the same node there.
 *
 * WHY not intersect the drawn line with the edges any more: the cut seam the pieces carry
 * is computed by the split itself — by the ring walk on the QUANTIZED chord ends, by U06's
 * `difference` against the holes along that quantized chord, or by the far-frame clip's
 * continuations. Re-deriving the crossing from the drawn segment a→b put the neighbour's
 * node on a DIFFERENT grid point whenever the chord P→Q was a hair off a→b (a slanted
 * line over a hole: one grid step apart, in 265 of 1,278 real-data lines), the apply step
 * then found no piece vertex there and dropped the cut, and the island kept a T-junction
 * against the sea. The continuation of the far-frame path also cut shared edges the drawn
 * line never crossed, and those were never transferred at all. Taking the cut points from
 * the pieces makes the neighbour's node and the piece's vertex ONE source, whatever path
 * produced it; it also works for a closed cut that crosses the boundary.
 *
 * 候補にするのは **元の外周・穴の上にある片の頂点だけ**である。分断線の点は片の頂点になるが、面の
 * 内側にあれば元の辺を切っていない ―― それが元の辺から {@link RING_SPOT_TOLERANCE} 以内にあるとき
 * （共有する頂点や辺をねらって打った点が、目盛り 1〜2 つ内側に入ったとき）に切り口に数えると、片の外周は
 * 元の辺のまま、隣の辺だけがその点へ折れて、隣と片が細く重なる。格子へ丸めた本物の切り口も辺から
 * 目盛り半分ほど離れるので、辺からの距離では見分けられない。見分けるのは片の辺の引かれ方である:
 * 元の外周・穴の上の辺は 1 枚の片だけが引き、切り口の線の上の辺は両側の 2 枚が引く。引く片が 1 枚だけの
 * 辺の端になっている頂点が、元の外周・穴の上の頂点である（{@link pieceBoundaryVertexKeys}）。
 *
 * Every candidate is assigned to its NEAREST original edge only (a point near a corner is
 * not inserted into both edges). Coordinates are in the seam-anchored system the pieces
 * use (R3): each original vertex is anchored to `refLon`, the edge end to its start, then
 * both are quantized onto the U06 grid. A piece far from `refLon` may sit a whole turn away from
 * its edges, so a vertex that meets nothing on its own turn is tried on the others (B551).
 * For each recorded cut we store the ring id, the edge's start index, the two edge vertex ids
 * and the piece vertex's coordinate. Pure.
 *
 * 穴あけも同じ 1 本を使う（`drill/drill-geometry.ts`。片は、穴のあいた元の地物と、新しくできる地物の 2 枚）。穴の
 * 縁の辺は 2 枚が引くので候補にならず、範囲が元の外周に内側から接する点だけが切り口になる。
 */
export function computeEdgeCuts(
  target: LeafFeature,
  store: VertexStore,
  pieces: readonly GeoMultiPolygon[],
  refLon: number,
): EdgeCutPoint[] {
  interface Edge {
    readonly ringId: RingId;
    readonly index: number;
    readonly startId: VertexId;
    readonly endId: VertexId;
    readonly start: WorldCoordinate;
    readonly end: WorldCoordinate;
  }
  const edges: Edge[] = [];
  const original = new Set<string>();
  for (const ring of target.shape.rings) {
    const n = ring.vertexIds.length;
    for (let j = 0; j < n; j += 1) {
      const startId = ring.vertexIds[j];
      const endId = ring.vertexIds[(j + 1) % n];
      if (startId === undefined || endId === undefined) continue;
      const startV = getVertex(store, startId);
      const endV = getVertex(store, endId);
      if (startV === undefined || endV === undefined) continue;
      const startA = createCoordinate(anchorLonToRef(startV.coordinate.lon, refLon), startV.coordinate.lat);
      const endA = createCoordinate(anchorLonToRef(endV.coordinate.lon, startA.lon), endV.coordinate.lat);
      const start = quantizeCoordinate(startA);
      const end = quantizeCoordinate(endA);
      original.add(continuousCoordKey(start));
      original.add(continuousCoordKey(end));
      edges.push({ ringId: ring.id, index: j, startId, endId, start, end });
    }
  }

  const cuts: EdgeCutPoint[] = [];
  const seen = new Set<string>();
  const onBoundary = pieceBoundaryVertexKeys(pieces);
  const tol2 = RING_SPOT_TOLERANCE * RING_SPOT_TOLERANCE;
  /** `p`（元の頂点と違う点）が途中に乗る、いちばん近い元の辺。 */
  const nearestEdge = (p: WorldCoordinate): Edge | undefined => {
    let best: Edge | undefined;
    let bestD2 = Number.POSITIVE_INFINITY;
    for (const e of edges) {
      if (
        p.lon < Math.min(e.start.lon, e.end.lon) - RING_SPOT_TOLERANCE ||
        p.lon > Math.max(e.start.lon, e.end.lon) + RING_SPOT_TOLERANCE ||
        p.lat < Math.min(e.start.lat, e.end.lat) - RING_SPOT_TOLERANCE ||
        p.lat > Math.max(e.start.lat, e.end.lat) + RING_SPOT_TOLERANCE
      ) {
        continue;
      }
      const { d2, t } = pointSegmentDistance2(p, e.start, e.end);
      if (t <= 0 || t >= 1) continue; // at or beyond an end → not mid-edge
      if (d2 < bestD2) {
        bestD2 = d2;
        best = e;
      }
    }
    return bestD2 <= tol2 ? best : undefined;
  };
  let west = Number.POSITIVE_INFINITY;
  let east = Number.NEGATIVE_INFINITY;
  for (const { start, end } of edges) {
    west = Math.min(west, start.lon, end.lon);
    east = Math.max(east, start.lon, end.lon);
  }
  /** 切り口の点が切った元の辺。元の頂点そのもの・どの辺にも乗らない点は undefined。 */
  const cutEdge = (p: WorldCoordinate): Edge | undefined => {
    const turns = wholeTurnsOver(p.lon, p.lon, west - RING_SPOT_TOLERANCE, east + RING_SPOT_TOLERANCE).map((dx) =>
      dx === 0 ? p : quantizeCoordinate(createCoordinate(p.lon + dx, p.lat)),
    );
    // 元の頂点かは全部の周で先に見る。片どうしが接する所では、別の周にある元の頂点が、自分の周の辺にも乗る。
    if (turns.some((q) => original.has(continuousCoordKey(q)))) return undefined;
    for (const q of turns) {
      const edge = nearestEdge(q);
      if (edge !== undefined) return edge;
    }
    return undefined;
  };
  for (const piece of pieces) {
    for (const poly of piece) {
      for (const ring of poly) {
        for (const raw of ring) {
          const p = quantizeCoordinate(raw);
          const key = continuousCoordKey(p);
          if (seen.has(key) || !onBoundary.has(key)) continue;
          const best = cutEdge(p);
          if (best === undefined) continue;
          seen.add(key);
          cuts.push({
            ringId: best.ringId,
            edgeStartIndex: best.index,
            edgeStartVertexId: best.startId,
            edgeEndVertexId: best.endId,
            coordinate: p,
          });
        }
      }
    }
  }
  return cuts;
}

/**
 * 辺のキー。同じ両端の辺が東回りと西回りの 2 本あるので、進みはキーの小さいほうの端から測る。1 周する辺は向きを
 * 区別しない。
 */
function edgeKeyOf(a: WorldCoordinate, b: WorldCoordinate, step: number): string {
  const [from, to] = [samePointKey(a), samePointKey(b)];
  return from === to ? `${from} ${String(Math.abs(step))}` : from < to ? `${from} ${to} ${String(step)}` : `${to} ${from} ${String(-step)}`;
}

/** 片の辺ごとの、引いている輪の数と両端。 */
function edgeUses(pieces: readonly WorldArea[]): ReadonlyMap<string, { readonly count: number; readonly ends: readonly WorldCoordinate[] }> {
  const uses = new Map<string, { count: number; readonly ends: readonly WorldCoordinate[] }>();
  for (const { outer, holes } of pieces.flat()) {
    for (const { kind, points } of [outer, ...holes]) {
      const steps = edgeLonSteps(points, kind === WORLD_RING_KIND.Circling) ?? [];
      steps.forEach((step, i) => {
        const ends = [points[i]!, points[(i + 1) % points.length]!] as const;
        const key = edgeKeyOf(...ends, step);
        const known = uses.get(key);
        if (known === undefined) uses.set(key, { count: 1, ends });
        else known.count += 1;
      });
    }
  }
  return uses;
}

/** 目盛りの点 `p` が、辺 a→b の線の上の点を目盛りへ丸めたものか（線が、`p` を中心とする目盛り 1 つの升を通るか）。 */
function roundedFromLine(p: WorldCoordinate, a: WorldCoordinate, b: WorldCoordinate): boolean {
  const from = (q: WorldCoordinate): readonly [bigint, bigint] => [BigInt(toCell(q.lon) - toCell(a.lon)), BigInt(toCell(q.lat) - toCell(a.lat))];
  const size = (n: bigint): bigint => (n < 0n ? -n : n);
  const [[px, py], [dx, dy]] = [from(p), from(b)];
  return 2n * size(dx * py - dy * px) <= size(dx) + size(dy);
}

/**
 * 組み直した片 `pieces` の境が、元の面の輪郭に切り口の点（{@link computeCirclingEdgeCuts}）を入れたものと、辺 1 本ごとに同じか。
 * 同じなら、片どうしの間にも、切り口の点を受け取る隣の地物との間にも、隙間と重なりは無い。`target` は普通の輪だけの面。
 *
 * 辺の一部だけに接する隣は切り口の点を受け取らないので、境が丸めの幅だけずれる。普通の分割でも同じだけずれる。それより
 * 大きくずらさないよう、丸めの幅より外れた切り口は断る。切り口が辺にちょうど乗ることは求めない。斜めの辺ではほぼ起きず、
 * 組み直しの大半が断りになる。
 */
export function piecesKeepOutline(target: LeafFeature, store: VertexStore, pieces: readonly WorldArea[]): boolean {
  const cuts = computeCirclingEdgeCuts(target, store, pieces);
  const outline = new Set<string>();
  let strayed = false;
  for (const { id, vertexIds } of target.shape.rings) {
    const corners = unwrapRing(vertexIds.map((vertexId) => quantizeCoordinate(getVertex(store, vertexId)!.coordinate)));
    corners.forEach((start, index) => {
      const next = corners[(index + 1) % corners.length]!;
      const end = createCoordinate(anchorLonToRef(next.lon, start.lon), next.lat);
      const along = cuts
        .filter(({ ringId, edgeStartIndex }) => ringId === id && edgeStartIndex === index)
        .map(({ coordinate }) => createCoordinate(anchorLonToRef(coordinate.lon, (start.lon + end.lon) / 2), coordinate.lat))
        .sort((p, q) => Math.hypot(p.lon - start.lon, p.lat - start.lat) - Math.hypot(q.lon - start.lon, q.lat - start.lat));
      strayed ||= along.some((p) => !roundedFromLine(p, start, end));
      const chain = [start, ...along, end];
      chain.slice(1).forEach((to, i) => outline.add(edgeKeyOf(chain[i]!, to, toCell(to.lon) - toCell(chain[i]!.lon))));
    });
  }
  if (strayed) return false;
  const uses = [...edgeUses(pieces)];
  const outer = uses.filter(([, { count }]) => count === 1).map(([key]) => key);
  return uses.every(([, { count }]) => count <= 2) && outer.length === outline.size && outer.every((key) => outline.has(key));
}

/**
 * {@link computeEdgeCuts} の、世界を一周する輪郭を持つ面向けの版。1〜2 点で一周する輪は半周以上の辺を持つので、辺の
 * 進み方を調べて比較する。その辺を分割する点も片の頂点なので、切り口と同様に隣へ渡る。穴あけでも同じ関数を使う。
 */
export function computeCirclingEdgeCuts(
  target: LeafFeature,
  store: VertexStore,
  pieces: readonly WorldArea[],
): EdgeCutPoint[] {
  const original = new Set<string>();
  const edges = target.shape.rings.flatMap((ring) => {
    const ids = ring.vertexIds;
    const steps = ringEdgeSteps(ids, ring.circlingSide !== undefined, store) ?? [];
    return steps.map((step, index) => {
      const startId = ids[index]!;
      const endId = ids[(index + 1) % ids.length]!;
      const start = quantizeCoordinate(getVertex(store, startId)!.coordinate);
      const end = createCoordinate(start.lon + step / QUANTIZE_SCALE, quantizeCoordinate(getVertex(store, endId)!.coordinate).lat);
      original.add(samePointKey(start));
      return { ringId: ring.id, index, startId, endId, start, end };
    });
  });
  // 切り口の線の上の辺は両側の片が参照する。参照する片が 1 つだけの辺の端点が、元の海岸線上の
  // 点である。
  const onCoast = new Map<string, WorldCoordinate>();
  for (const { count, ends } of edgeUses(pieces).values()) if (count === 1) for (const p of ends) onCoast.set(samePointKey(p), p);
  const cuts: EdgeCutPoint[] = [];
  for (const [key, raw] of onCoast) {
    if (original.has(key)) continue;
    const p = quantizeCoordinate(raw);
    let best: { readonly edge: (typeof edges)[number]; readonly d2: number } | undefined;
    for (const edge of edges) {
      const [west, east] = [Math.min(edge.start.lon, edge.end.lon), Math.max(edge.start.lon, edge.end.lon)];
      for (const turn of wholeTurnsOver(p.lon, p.lon, west - RING_SPOT_TOLERANCE, east + RING_SPOT_TOLERANCE)) {
        const { d2, t } = pointSegmentDistance2(createCoordinate(p.lon + turn, p.lat), edge.start, edge.end);
        if (t > 0 && t < 1 && d2 <= RING_SPOT_TOLERANCE ** 2 && d2 < (best?.d2 ?? Infinity)) best = { edge, d2 };
      }
    }
    if (best === undefined) continue;
    const { ringId, index, startId, endId } = best.edge;
    cuts.push({ ringId, edgeStartIndex: index, edgeStartVertexId: startId, edgeEndVertexId: endId, coordinate: p });
  }
  return cuts;
}

/**
 * Execute the split, assuming `checkSplittable` already passed. Re-runs the same
 * validation (教訓5.26: コマンド確定前にも同じドメインサービスで再検証) and returns the
 * two sides + the共有辺途中切断点情報 (FR-95), or undefined when (re)validation fails
 * — the caller treats undefined as "do not commit" and surfaces the message from a
 * fresh `checkSplittable`.
 */
export function executeSplit(
  target: Feature,
  store: VertexStore,
  line: KnifeLine,
): SplitResult | undefined {
  return prepareSplit(target, store, line).result;
}

/** 確定の同じ同期処理では検査結果を使って切り口を読む。面・頂点・線を取り直す前の二重計算は行わない。 */
export function prepareSplit(target: Feature, store: VertexStore, line: KnifeLine):
  | { readonly check: Extract<SplitCheckResult, { status: typeof SPLIT_CHECK_STATUS.NotSplittable }>; readonly result: undefined }
  | { readonly check: Extract<SplitCheckResult, { status: typeof SPLIT_CHECK_STATUS.Splittable }>; readonly result: SplitResult } {
  const check = checkSplittable(target, store, line);
  return check.status === SPLIT_CHECK_STATUS.Splittable
    ? { check, result: splitFromCheck(target, store, check) }
    : { check, result: undefined };
}

function splitFromCheck(target: Feature, store: VertexStore,
  check: Extract<SplitCheckResult, { status: typeof SPLIT_CHECK_STATUS.Splittable }>): SplitResult {
  // Mid-edge cut points are read off the pieces themselves (増分 8B の再手直し): every
  // new piece vertex lying on an original edge. Same seam-anchored system as
  // checkSplittable (R3): the reference is the target's outer-ring branch.
  const pieces: readonly SplitSide[] = check.pieces;
  const resolvedMp = target.kind === FEATURE_KIND.Leaf ? resolveLeafShape(target.shape, store) : undefined;
  const refLon = resolvedMp === undefined ? 0 : referenceLonForMultiPolygon(resolvedMp);
  const edgeCutsOf = (sides: readonly SplitSide[]): readonly EdgeCutPoint[] => {
    if (target.kind !== FEATURE_KIND.Leaf) return [];
    const worlds = sides.flatMap(({ world }) => (world === undefined ? [] : [world]));
    return worlds.length > 0
      ? computeCirclingEdgeCuts(target, store, worlds)
      : computeEdgeCuts(target, store, sides.map(({ area }) => area), refLon);
  };
  if (check.outlines === undefined) {
    return {
      pieces,
      ...(check.cutsBeyondLine === true ? { cutsBeyondLine: true } : {}),
      edgeCuts: edgeCutsOf(pieces),
    };
  }
  const withCuts = (outline: SplitOutline): SplitOutline =>
    outline.halves === undefined ? outline : { ...outline, edgeCuts: edgeCutsOf(outline.halves) };
  const outlines = check.outlines.geometric === true
    ? { ...check.outlines, fixed: check.outlines.fixed.map((outline, i) => i === 0 ? { ...outline, edgeCuts: edgeCutsOf(pieces) } : outline) }
    : { fixed: check.outlines.fixed.map(withCuts), islands: check.outlines.islands.map(withCuts) };
  return splitResultOf(outlines, largerCutSide(outlines), INITIAL_PLACES);
}

/** 引き継ぎ先を選ぶ前の片を組むときに、島を付ける側。既定の引き継ぎ先と同じ決まりを、地球の大きさで使う。 */
const largerCutSide = (outlines: SplitOutlines): number => {
  const [sideA, sideB] = cutSides(outlines);
  return largestPieceIndex({ pieces: [sideA, sideB], edgeCuts: [] }, createGeoParams(40075, 0));
};

/**
 * 片の、確定する形の平らな多角形。普通の面の片は、極に触れる角を両隣の頂点の経線にそろえる（確定の `alignPoleCorners` と同じ
 * 決まり。技術方針 §6.27）。残す面を選ぶ画面の図・番号・面積と、地図の下見に使う。記録は切ったままの `area` から作る。
 */
export function confirmedArea({ area, world }: SplitSide): GeoMultiPolygon {
  return world === undefined ? area.map((poly) => poly.map((ring) => continuousCorners(ring))) : area;
}

/**
 * The area (km²) of every piece, in piece order, measured on the project's planet
 * (赤道長・扁平率, FR-109 / B325). The single place the split's piece sizes come from:
 * the inheritor dialog shows these numbers, and {@link smallestPieceIndex} /
 * {@link largestPieceIndex} order the pieces by them, so the preview box and the default
 * inheritor can never disagree with the areas on screen (教訓 5.44). Pure.
 */
export function pieceAreasKm2(result: SplitResult, geoParams: GeoParams): number[] {
  return (result.pieces).map((piece) => sideAreaKm2(piece, geoParams));
}

/** 片や島 1 つの面積（km²）。 */
export const sideAreaKm2 = (side: SplitSide, geoParams: GeoParams): number =>
  side.world === undefined ? multiPolygonAreaKm2(confirmedArea(side), geoParams) : worldAreaKm2(side.world, geoParams);

/**
 * 面積の差がこの相対幅以内なら同面積として扱う（B312）。面積計算が保証する精度（数値積分の
 * 許容誤差と同値）で、一直線上の頂点の戻り方で足し算の順が変わって生じる最後の桁の入れ替わりを
 * 吸収し、座標の目盛り 1 つ分の本物の差は吸収しない。幅の基準は片の面積の合計（穴の引き算の誤差は
 * 外周の大きさで決まるため）。
 */
const EQUAL_AREA_RELATIVE_TOLERANCE = 1e-12;

function equalAreaTolerance(areas: readonly number[]): number {
  return EQUAL_AREA_RELATIVE_TOLERANCE * areas.reduce((sum, area) => sum + Math.abs(area), 0);
}

/**
 * 片の大小を決めるための面積。ふつうは {@link pieceAreasKm2} そのもの（教訓 5.44）。赤道長が
 * 極端だと、面積が無限大に溢れたり 0 に潰れたりして大小が決まらなくなるため（先読み審査の範囲4・
 * 軽い指摘1）、そのときだけ赤道長を地球の大きさに置き換えて測り直す。面積は赤道長の 2 乗に比例し、
 * 扁平率はそのままなので、片どうしの比と大小は変わらない。
 */
function pieceAreasForOrdering(result: SplitResult, geoParams: GeoParams): number[] {
  const areas = pieceAreasKm2(result, geoParams);
  const usable = areas.some((area) => area !== 0) && areas.every(Number.isFinite);
  if (usable || !(geoParams.equatorKm > 0) || !Number.isFinite(geoParams.equatorKm)) {
    return areas;
  }
  return pieceAreasKm2(result, { equatorKm: 40075, flattening: geoParams.flattening });
}

/**
 * The index of the SMALLEST piece by area (FR-93 小さい方プレビュー, generalized to n-way).
 * Ties (within the area computation's own precision, B312) resolve to the LOWEST index
 * deterministically; the value is only a preview/seed hint. Pure.
 */
export function smallestPieceIndex(result: SplitResult, geoParams: GeoParams): number {
  const areas = pieceAreasForOrdering(result, geoParams);
  const limit = Math.min(...areas) + equalAreaTolerance(areas);
  return areas.findIndex((area) => area <= limit);
}

/**
 * The index of the LARGEST piece by area — the 既定の継承先 (増分 8B の手直し / 設計適合の
 * 重 1). The piece that keeps the original feature (its id, name, colour and timeline)
 * defaults to the biggest remainder: cutting a strip off a country should make the STRIP
 * new, not rename the bulk. With 3〜7 pieces the old default (the smallest) handed the
 * original identity to a sliver. FR-93 still boxes the SMALLEST piece in the preview
 * ({@link smallestPieceIndex}); only the seeded selection moved. 島のある面では、線が切った所だけの大きさで決める
 * （島は行き先を変えても、選んだ引き継ぎ先に付いて動く）。Ties (within the area
 * computation's own precision, B312) resolve to the LOWEST index deterministically. Pure.
 */
export function largestPieceIndex(result: SplitResult, geoParams: GeoParams): number {
  const [sideA, sideB] = result.outlines === undefined ? [] : cutSides(result.outlines);
  const areas = pieceAreasForOrdering(
    sideA === undefined || sideB === undefined ? result : { pieces: [sideA, sideB], edgeCuts: [] },
    geoParams,
  );
  const limit = Math.max(...areas) - equalAreaTolerance(areas);
  return areas.findIndex((area) => area >= limit);
}

/** 既定の継承先は、線で切った土地がいちばん大きい片。 */
export const defaultInheritorIndex = largestPieceIndex;
