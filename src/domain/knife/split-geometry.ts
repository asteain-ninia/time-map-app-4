// 分割できるかの検査と、分割の計算。穴や飛び地も含めて、できた片は 1 つも落とさない。
//
// - 閉じた線: 線の内側と外側に分ける。
// - 開いた線: 線が面の中を通る区間（切片）ごとに外周をたどって分ける。切片が k 本なら
//   k+1 片になる。外周が自分に接する土地と、線の端が穴の中にある土地は、線の両端を面の外の枠まで
//   延ばした多角形で 2 つに分ける。
// - 世界を一周する面と線は `split-world.ts` で計算する。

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
import { buildWorldPieceShape, createVertexPool, cutsAlongEdge } from '../piece-vertices';
import { EMPTY_VERTEX_SEED } from '../vertex-reuse';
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
  settledCut,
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
import type { GeoParams } from '../geo/geo-params';
import { FEATURE_KIND, type Feature, type LeafFeature } from '../feature';
import { asRingId, asVertexId, type RingId, type VertexId } from '../ids';
import { ringEdgeSteps } from '../editing/edge-way';
import { resolveLeafShape } from '../hierarchy/resolve-shape';
import { shapeCirclesWorld } from '../ring';
import { samePointKey } from '../geo/seam';
import { ringOverlapsOwnWorldTurn } from '../geometry/ring-flaws';
import { continuousCorners, isPole, POLE_LAT } from '../world-ring/pole-corner';
import { cutPath } from './drawn-cut';
import { resolveWorldArea } from '../world-ring/recorded-shape';
import { CIRCLING_PROBLEM, circlingProblem } from '../world-ring/circling-draft';
import { hasOneCellWidth, isCalculable, joinedWorldArea, worldAreaOfPlanar } from '../world-ring/world-land';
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
import { interiorPoint } from './piece-summary';
import { untouchedIslands } from './untouched-islands';
import { divideByCirclingLine, divideCirclingFace, flatOneTurn, WORLD_SPLIT_FAILURE } from './split-world';

export const SPLIT_REJECT = {
  /** 末端地物でない。 */
  NotTerminal: 'not-terminal',
  /** 線が面を貫いていない。 */
  DoesNotPierce: 'does-not-pierce',
  /** 分けた片の頂点が 3 つに足りない。 */
  TooFewVertices: 'too-few-vertices',
  /** 閉じた線（世界を一周する線も含む）で分けた一方に、幅が 1 目盛り以上ある独立片がない。 */
  TooThin: 'too-thin',
  /** 集合演算の結果が、正しい形でない。 */
  InvalidShape: 'invalid-shape',
  /** 頂点が見つからず、面の形が決まらない。 */
  Unresolvable: 'unresolvable',
  /** 世界を一周する面を、この線で分ける計算ができない（`split-world.ts`）。 */
  WorldCircling: 'world-circling',
  /** 分断線の点が足りない。 */
  DegenerateLine: 'degenerate-line',
  /** 分断線が、面の中で自分と交わる。 */
  SelfIntersectingCut: 'self-intersecting-cut',
  /** 切片の内側の点が、どの片の内側にも入らない。 */
  ChordOutsidePieces: 'chord-outside-pieces',
  /** 切片で分けた片の、片側が空になった。 */
  ChordEmptiesSide: 'chord-empties-side',
  /**
   * 分けてできた形に、1 本で経度 180 度以上にまたがる辺がある（技術方針 §6.8）。保存形式では、隣り
   * 合う頂点を短いほうでつなぐので、このまま保存すると、開いたときに別の形になる。横に長い面では、
   * 集合演算が一直線上の頂点を消して、切り口と関係の無い外周が長い辺になることがある。
   */
  LongEdge: 'long-edge',
  /**
   * 引いた分断線に、保存できない長さの辺がある。点は短いほうでつながる周に置かれるので、
   * 当てはまるのは、ちょうど 180 度の辺と、世界を一周する閉じた線の、終点と始点を結ぶ辺である。
   */
  DrawnLongEdge: 'drawn-long-edge',
  /** 引いた分断線で北極の点と南極の点が隣り合い、どの経線に沿うかが決まらない。 */
  PolesAdjacent: 'poles-adjacent',
} as const;

export type SplitRejectKind = (typeof SPLIT_REJECT)[keyof typeof SPLIT_REJECT];

/** 断りの文。 */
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
};

/** 外周の頂点の数の下限。 */
export const MIN_POLYGON_VERTICES = 3;

/** 分けた片 1 つ。離れた土地も全部含む。面積は {@link pieceAreasKm2} で測る。 */
export interface SplitSide {
  readonly area: GeoMultiPolygon;
  /**
   * 世界を一周する面を分けた片の土地。あれば、記録の形と面積はこちらから作る。このとき `area` は、
   * 同じ土地を 1 周分の平らな多角形にしたもので、下見と、片の方角・番号の位置にだけ使う。範囲の端と
   * 極の線に沿う辺が入っているので、画面に出すときは {@link confirmedArea} を通す。
   */
  readonly world?: WorldArea;
}

/** 面の辺の途中にできた、切り口の点。同じ辺を共有する隣の地物にも、確定のときに同じ頂点を入れる。 */
export interface EdgeCutPoint {
  /** 切った辺がある輪。 */
  readonly ringId: RingId;
  /** 辺の始点の、輪の中での番号。 */
  readonly edgeStartIndex: number;
  /** 辺の両端の頂点。隣の辺を探すのに使う。 */
  readonly edgeStartVertexId: VertexId;
  readonly edgeEndVertexId: VertexId;
  /** 切り口の座標。目盛りに丸めてある。 */
  readonly coordinate: WorldCoordinate;
}

export const SPLIT_CHECK_STATUS = {
  Splittable: 'splittable',
  NotSplittable: 'not-splittable',
} as const;

export type SplitCheckResult =
  | {
      readonly status: typeof SPLIT_CHECK_STATUS.Splittable;
      /** 分けた片の全部。2 つ以上ある。 */
      readonly pieces: readonly SplitSide[];
      /** 真なら、線を延ばした所でも面が切れている。画面で、確定の前に知らせる。省略は偽。 */
      readonly cutsBeyondLine?: boolean;
      /** 外周が 2 つ以上ある面を開いた線で分けたときの、外周ごとの土地。`pieces` はここから組む。 */
      readonly outlines?: SplitOutlines;
    }
  | {
      readonly status: typeof SPLIT_CHECK_STATUS.NotSplittable;
      readonly reason: SplitRejectKind;
      /** 利用者に見せる文。 */
      readonly message: string;
    };

function rejection(reason: SplitRejectKind): SplitCheckResult {
  return {
    status: SPLIT_CHECK_STATUS.NotSplittable,
    reason,
    message: SPLIT_REJECT_MESSAGE[reason],
  };
}


/**
 * 分断線の点を、座標の目盛りにそろえる。そろえて同じ点になった隣どうしは、1 つにまとめる。
 *
 * 面の座標は目盛りにそろっているが、画面でクリックした線の点はそろっていない。
 * そのまま計算すると、片どうしの境が目盛りより細かい所で食い違い、細い重なりができる。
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
  // 閉じた線では、最後の点が最初の点と同じになったら取り除く。残すと、点の数が足りるように
  // 見えてしまう。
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
 * 開いた線の両端を、面と線を囲む枠まで延ばし、枠に沿って閉じた多角形を作る。面とこの多角形の
 * 共通部分と差が、分けた 2 つの側になる。
 *
 * 端の線分の向きのまま延ばす。線を横にずらした写しとつなぐと、つなぎの辺が面を横切って、
 * 描いていない所が切れる。
 */
// へこんだ面では、延ばした先でもう一度面に入り、描いていない所を切ることがある。呼び出し側がそれを
// 調べられるよう、延ばした線分も返す。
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

  // 枠は、面と線の両方より十分に大きくする。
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

  // 両端を延ばす向き。端の線分の向きを使う。長さが無ければ、線の両端を結ぶ向き、それも無ければ
  // 外接矩形の対角線の向きにする。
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

  // 多角形 = 描いた線 + 終点から枠まで + 枠に沿って回る + 枠から始点まで。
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

/** 線分 a→b が、面の輪の辺に触れるか交わるか。 */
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
 * 面を、描いた線や範囲と同じ周の経度にそろえる。`drawn` は、描いた点を面の中央の経度の周に
 * 置いたもの。`usual` は、同じ基準にそろえた面。
 *
 * ふだんは `usual` を使う。離れた片のある面では、基準から 180 度ほど離れた片が、`drawn` と
 * 1 周ずれて置かれることがある。`drawn` の範囲の中央にそろえ直すと触れる片が増え、いま触れている
 * 片を 1 つも失わないときだけ、そちらを使う。
 *
 * 1 つの片が 2 つの周で `drawn` にかかる形は、面をどう置いてもそろわない。分割では
 * {@link drawingOnEveryTurn} を使う。穴あけの範囲は面の中に収まるので、これで足りる。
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
 * 描いた点の並びを、面の経度の範囲にかかる全部の周に写す。どの周で描いても、
 * 面のどの端にかかっても、地図の見た目どおりに比べるため。元の周に近い順に返す。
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

/** 線の全体の向き。両端を結ぶ向きか、外接矩形の対角線の向き。 */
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

/** 線分の向き。長さが無ければ `fallback`。 */
function segmentDirection(
  dx: number,
  dy: number,
  fallback: { dx: number; dy: number },
): { dx: number; dy: number } {
  if (Math.hypot(dx, dy) > CHORD_DEGENERATE_EPS) return { dx, dy };
  return fallback;
}

/** 枠の内側の `origin` から `dir` の向きに進んで、枠に当たる点。向きの長さが 0 なら undefined。 */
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

/** 枠の点 `from` から `to` まで反時計回りに進む間にある、枠の角。`from` と `to` は含まない。 */
function walkFrameBorder(
  from: WorldCoordinate,
  to: WorldCoordinate,
  frame: BBox,
): WorldCoordinate[] {
  // 角の位置（{@link framePerimeterParam}）: 右下が 1、右上が 2、左上が 3、左下が 0。
  const corners: { param: number; point: WorldCoordinate }[] = [
    { param: 1, point: { lon: frame.maxX, lat: frame.minY } },
    { param: 2, point: { lon: frame.maxX, lat: frame.maxY } },
    { param: 3, point: { lon: frame.minX, lat: frame.maxY } },
    { param: 0, point: { lon: frame.minX, lat: frame.minY } },
  ];
  const start = framePerimeterParam(from, frame);
  const arcTo = forwardArc(start, framePerimeterParam(to, frame));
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
 * 枠の上の点を、反時計回りに増える 0 以上 4 未満の数で表す。下の辺が 0〜1、右が 1〜2、上が
 * 2〜3、左が 3〜4。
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

/** `a` から `b` まで反時計回りに進む長さ（0 以上 4 未満）。 */
function forwardArc(a: number, b: number): number {
  const d = b - a;
  return d >= 0 ? d : d + 4;
}

/** {@link framePerimeterParam} で、枠の辺の上とみなす誤差（枠の大きさに対する割合）。 */
const PERIM_EPS = 1e-9;

/** 線の長さがこれ以下なら、向きを決められない。座標の目盛り 1 つ分。 */
const CHORD_DEGENERATE_EPS = 1 / QUANTIZE_SCALE;

/** `p` が線分 a→b のどこにあるか（a が 0、b が 1）。 */
function paramAlong(a: WorldCoordinate, b: WorldCoordinate, p: WorldCoordinate): number {
  const dx = b.lon - a.lon;
  const dy = b.lat - a.lat;
  const len2 = dx * dx + dy * dy;
  if (len2 <= 0) return 0;
  return ((p.lon - a.lon) * dx + (p.lat - a.lat) * dy) / len2;
}

/** 線分 a→b が面の輪と交わる点。目盛りに丸め、a に近い順に並べる。 */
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
 * 開いた線から、面の中を通る区間（切片）を取り出す。どの切片も、両端は面の輪の上にある。
 * 面の中で終わる線の余りは捨てる。
 */
export function splitIntoChords(
  linePts: readonly WorldCoordinate[],
  mp: GeoMultiPolygon,
): WorldCoordinate[][] {
  // 線の点の間に、輪と交わる点を入れる。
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

  // 面の中を通る区間のうち、両端が輪の上にあるものを切片にする。線が内側から輪に触れて、
  // また中へ戻る所でも切る。切らないと、輪に触れた点が切片の途中に入り、片の形が壊れる。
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

/** 2 点の中点。 */
function midpoint(a: WorldCoordinate, b: WorldCoordinate): WorldCoordinate {
  return createCoordinate((a.lon + b.lon) / 2, (a.lat + b.lat) / 2);
}

/** 切片の、必ず面の内側になる点。最初の線分の中点を使う。途中の頂点は、輪の上にあることがある。 */
function chordInteriorSample(chord: readonly WorldCoordinate[]): WorldCoordinate {
  return midpoint(chord[0]!, chord[1] ?? chord[chord.length - 1]!);
}

/** 片の計算の結果。 */
type PiecesResult =
  | { readonly ok: true; readonly pieces: readonly GeoMultiPolygon[] }
  | { readonly ok: false; readonly reason: SplitRejectKind };

/**
 * 切片が面の中で交わるか触れるか。切片どうしが端の点を共有するのは許す（線が輪に 1 点で触れて、
 * 中へ戻った所）。同じ切片の、隣り合わない線分どうしも調べる。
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

/** `p` から線分 a→b までの距離の 2 乗と、いちばん近い点の位置。 */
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
 * 切片の端の、輪の上での位置。`t` が 0 なら頂点 `edge` の上、0 と 1 の間なら辺
 * `edge → edge+1` の途中。
 */
interface RingSpot {
  readonly edge: number;
  readonly t: number;
}

/**
 * 切片の端が辺から離れていてよい距離。端は目盛りに丸めてあるので、辺から最大で半目盛りほど
 * 離れる。2 目盛りなら、別の辺に届くことはない。
 */
const RING_SPOT_TOLERANCE = 2 / QUANTIZE_SCALE;

/**
 * 点 `p` が、辺 a→b の途中（両端を除く）にあるか。許す誤差は {@link RING_SPOT_TOLERANCE}。
 * 経度は `p` の周にそろえて比べるので、日付変更線をまたぐ辺でもよい。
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

/** 切片の端の、`ring` の上での位置。同じ座標の頂点があればそれを、無ければいちばん近い辺を使う。 */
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
  // 同じ座標の頂点は先に調べたので、ここでは辺の途中とみなす。
  return { edge: best.edge, t: Math.min(Math.max(best.t, Number.EPSILON), 1 - Number.EPSILON) };
}

/**
 * 輪 `ring` を、両端が輪の上にあって中を通る切片で 2 つに分ける。端が辺の途中にあれば、
 * そこに頂点を足す。端が見つからないか、両端が同じ点なら undefined。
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

  // 輪を 1 周たどり、切片の端を入れる。同じ辺に両端があれば、辺に沿った順に入れる。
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

/** 分けた輪の座標を目盛りにそろえ、形を検査する。1 つの輪でなくなったら undefined。 */
function normalizeHalf(ring: GeoRing): GeoMultiPolygon | undefined {
  const res = union(multiPolygonFromRing(ring), EMPTY_MULTI_POLYGON);
  if (!isOk(res)) return undefined;
  if (res.result.length !== 1 || res.result[0]!.length !== 1) return undefined;
  return res.result;
}

/**
 * 開いた線で、外周が 1 つで穴の無い面 `mp` を分けた片。`chords` は、面にかかる全部の周の線から
 * 取り出した切片。`mp` は、先に目盛りにそろえておく。
 */
export function collectOpenPieces(
  chords: readonly (readonly WorldCoordinate[])[],
  mp: GeoMultiPolygon,
): PiecesResult {
  if (chords.length === 0) return { ok: false, reason: SPLIT_REJECT.DoesNotPierce };
  if (chordsSelfIntersect(chords)) return { ok: false, reason: SPLIT_REJECT.SelfIntersectingCut };

  // 切片 1 本ごとに、それが通る片を 1 つ選んで 2 つに分ける。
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
 * 外周が 1 つの土地を、切片 `chords` で k+1 片に分ける。外周だけを分けてから、各片の穴を引く。
 * 切片が横切る穴は一緒に切れ、触れない穴は、まわりの片にそのまま残る。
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
    // どの片にも外周の一部が残るので、穴を引いても空にはならない。空なら計算の失敗とみなす。
    if (!isOk(res) || res.result.length === 0) return { ok: false, reason: SPLIT_REJECT.InvalidShape };
    pieces.push(res.result);
  }
  return { ok: true, pieces };
}

/**
 * {@link divideAlongChords} の片が、それぞれ線の左側か。切片を 1 本横切るたびに左右を入れ替え、1
 * 本目の切片のすぐ左を左側とする。線が回り込んでいても、切片の両側は必ず違う側になる。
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

/**
 * 分断線の経度を連続した値にして、最初の点を `ref` の周に置く。線は閉じていないので、輪のための
 * `unwrapRingAnchored` は使わない。面とは、全部の周の写しで比べる（{@link drawingOnEveryTurn}）。
 */
function unwrapAnchoredRing(ring: readonly WorldCoordinate[], ref: number): WorldCoordinate[] {
  const continuous = unwrapRing([...ring]);
  const first = continuous[0];
  if (first === undefined) return continuous;
  const shift = anchorLonToRef(first.lon, ref) - first.lon;
  if (shift === 0) return continuous;
  return continuous.map((cc) => createCoordinate(cc.lon + shift, cc.lat));
}

/**
 * 開いた線が、面を外から外へ貫いているか。次の両方を満たすときに真。
 *
 * 1. 線の両端が面の外にある。端が中にある線は、面を分けない。
 * 2. 線が輪を 2 か所以上で通る。頂点を通る所も数える。
 */
function linePiercesFace(
  line: readonly WorldCoordinate[],
  turns: readonly (readonly WorldCoordinate[])[],
  mp: GeoMultiPolygon,
): boolean {
  if (!endsOutsideFace(turns, mp)) return false;
  return countBoundaryTransits(line, mp) >= 2;
}

/**
 * 線の両端が面の外にあるか。全部の周で調べる。線が切る周だけで見ると、地図では国の中にある端が、
 * 外と判定されることがある。
 */
function endsOutsideFace(turns: readonly (readonly WorldCoordinate[])[], mp: GeoMultiPolygon): boolean {
  const outside = (p: WorldCoordinate | undefined): boolean =>
    p !== undefined && locatePointInMultiPolygon(p, mp) === POINT_LOCATION.Outside;
  return turns.every((turn) => outside(turn[0]) && outside(turn[turn.length - 1]));
}

/** 線が輪を通る所の数。辺と交わる所も、頂点を通る所も数える。同じ点は 1 回だけ数える。 */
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
    // 交点の丸めで、戻した点が自己交差を作ることがある。片方だけを替えず、2 つの片とも計算し直す。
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
 * 開いた線の両端を枠まで延ばし、外周が 1 つの面を 2 つの側に分ける。
 *
 * 延ばした線は枠まで続くので、別の周の写しと 1 つの多角形にまとめられない。線が面を貫く周だけで
 * 切る。2 つ以上の周で貫く面（幅の広い面の両端）は順に切り、線を 1 本渡るたびに側が
 * 入れ替わるように組む。
 */
function cutByFarFrame(linePts: readonly WorldCoordinate[], mp: GeoMultiPolygon): FarFrameResult {
  // 枠の大きさは、外周だけから決める。穴が外周の外へ出ている壊れた記録で穴も含めると、延ばした線と
  // 辺の交点の丸めが 1 目盛り変わる。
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
    // 面を貫かない線は、先に断る。
    if (!linePiercesFace(line, turns, mp)) return { ok: false, reason: SPLIT_REJECT.DoesNotPierce };
    const { ring, continuations } = openLineToClip(line, box);
    // 点が全部同じ位置にある線では、多角形の面積が 0 になる。「貫いていない」ではなく「点が
    // 足りない」と断る。
    const turning = planarRingSignedAreaX2(ring);
    if (Math.abs(turning) <= CHORD_DEGENERATE_EPS) return { ok: false, reason: SPLIT_REJECT.DegenerateLine };
    if (n === 0) leftIsInside = turning > 0;
    const blade: GeoMultiPolygon = [[ring]];
    // 延ばした所でも面が切れたら、画面で知らせる。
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
 * 切片の両端が、両側の片の頂点になっているか。切片の端が元の頂点の 1 目盛り隣に来ると、
 * 集合演算が片側の端だけを動かし、片どうしが細く重なることがある。
 */
function chordEndsMatch(chords: readonly (readonly WorldCoordinate[])[], pieces: readonly GeoMultiPolygon[]): boolean {
  const corners = pieces.map((piece) => new Set(piece.flat(2).map(continuousCoordKey)));
  return chords.every((chord) =>
    [chord[0]!, chord[chord.length - 1]!].every((end) => corners.filter((keys) => keys.has(continuousCoordKey(end))).length >= 2));
}

/** {@link cutEachOutline} の、外周 1 つ分。`halves` は線の左側と右側で、線が通らなければ無い。 */
interface DividedOutline {
  readonly whole: GeoMultiPolygon;
  readonly halves?: readonly [GeoMultiPolygon, GeoMultiPolygon];
  readonly cutsBeyondLine?: boolean;
}

/**
 * 外周が 2 つ以上ある面を、外周ごとに、線を描いた所だけで切る。線を延ばすのは、線の端が穴の
 * 中にある土地、外周が自分に接する土地、切片で分けると片の端が合わない土地の中だけである。
 * 線が通らない土地は切らない。
 *
 * 線が通ったのに切れない土地が 1 つでもあれば、面全体の分割を断る。`InvalidShape` は別の
 * 計算でやり直せるので、ほかの理由で断る土地が無いときだけ返す。土地は {@link largestFirst} の
 * 順で返す。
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

/**
 * 辺を共有する土地に、ほかの土地の切り口の点を入れる。行き先が分かれても、接する辺の頂点が
 * 両側でそろう。
 */
function shareCutPoints(outlines: readonly DividedOutline[]): readonly DividedOutline[] {
  const pointsOf = (areas: readonly GeoMultiPolygon[]): WorldCoordinate[] => areas.flat(3);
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

/** 経度 180 度以上の辺があるか。極を通る間は 1 つの点にいるので、数えない。 */
const cutHasLongEdge = (points: readonly WorldCoordinate[], kind: KnifeLineKind): boolean => {
  if (kind === KNIFE_LINE_KIND.Closed) return hasLongEdge(points, true);
  const inMap = ({ lat }: WorldCoordinate): boolean => Math.abs(lat) < POLE_LAT;
  return points.slice(1).some((to, i) => (inMap(points[i]!) || inMap(to)) && hasLongEdge([points[i]!, to], false));
};

/**
 * 面 `target` を線 `line` で分けられるかを調べ、分けられるなら片を返す。分けられなければ、
 * 理由と文を返す。末端地物でなければ、計算の前に断る。
 *
 * 線は、面の頂点のすぐ横を横切る所で頂点へ寄せてから調べる（{@link throughCorners}）。
 */
export function checkSplittable(
  target: Feature,
  store: VertexStore,
  drawn: KnifeLine,
): SplitCheckResult {
  const line = throughCorners(target, store, drawn);
  const snapped = checkLine(target, store, line);
  if (snapped.status === SPLIT_CHECK_STATUS.Splittable || snapped.reason !== SPLIT_REJECT.InvalidShape) return snapped;
  // 頂点へ寄せたために閉じた線が自分と交わり、形を作れないことがある（面の辺に沿って角を通り過ぎた所に
  // 置いた点から折り返す線）。描いたままの線で分けられるなら、寄せない。
  if (!closedLineCrossesItself(line) || closedLineCrossesItself(drawn)) return snapped;
  const asDrawn = checkLine(target, store, drawn);
  return asDrawn.status === SPLIT_CHECK_STATUS.Splittable ? asDrawn : snapped;
}

const closedLineCrossesItself = (line: KnifeLine): boolean =>
  line.kind === KNIFE_LINE_KIND.Closed && ringSelfIntersects(quantizeRing(unwrapRing([...line.points])));

/**
 * 線 `line` をそのまま使って、分けられるかを調べる。線が面の角や辺のすぐそばを通ると、集合演算が
 * 失敗して片が作れないことがある。そのときは {@link checkRebuiltSplit} でやり直す。
 */
function checkLine(target: Feature, store: VertexStore, line: KnifeLine): SplitCheckResult {
  const direct = checkDirectSplit(target, store, line);
  if (direct.status === SPLIT_CHECK_STATUS.Splittable || direct.reason !== SPLIT_REJECT.InvalidShape) return direct;
  return checkRebuiltSplit(target, store, line) ?? direct;
}

/** {@link throughCorners} が線を通す頂点。 */
interface CornerBeside {
  /** 頂点の座標。経度は線の周にそろえてある。 */
  readonly at: WorldCoordinate;
  /** 点と点の間のどこか（始点が 0、終点が 1）。 */
  readonly t: number;
  /** この頂点から 4 目盛り以内に置いた点ごとの、頂点と点の組のキー。 */
  readonly placed: readonly string[];
  /** 切り口が、置いた点そのものになるか。 */
  readonly cutsAtPlaced: boolean;
}

/**
 * 分断線が、面の頂点から {@link RING_SPOT_TOLERANCE} 以内を横切るときは、
 * その頂点を通るようにする。交点は目盛りに丸めるので、前の切り口をなぞった線でも、前の頂点の
 * 1 目盛り隣に切り口ができる。すると、隣の境の辺の途中に点が乗ったり、2 つの片がわずかに
 * 重なったりする。面と隣の頂点は動かさない。
 *
 * 利用者が置いた点は動かさない。置いた点から 4 目盛り以内の頂点には、線がその頂点から出る辺を
 * 頂点から {@link RING_SPOT_TOLERANCE} 以内で横切るときだけ寄せる。そばを通るだけの線まで
 * 寄せると、置いた点の両側で同じ頂点を通り、線が往復して分けられない。置いた点の両側で同じ頂点の
 * そばを横切る線（角の先を 1〜2 目盛りだけ出入りする線）も、同じ理由でそのままにする。丸めた
 * 切り口が置いた点そのものになる線は、置いた点で切る。寄せると、置いた点が切り口の 1 目盛り隣の
 * 頂点として残る。面の辺に沿う線（辺の両端がどちらも近い）も、そのままにする。
 */
function throughCorners(target: Feature, store: VertexStore, line: KnifeLine): KnifeLine {
  if (target.kind !== FEATURE_KIND.Leaf || circlingCut(line) !== null) return line;
  const rings = target.shape.rings.map(({ vertexIds }) => vertexIds.map((id) => getVertex(store, id)?.coordinate));
  const within = (d2: number): boolean => d2 <= RING_SPOT_TOLERANCE * RING_SPOT_TOLERANCE;
  const apart2 = (p: WorldCoordinate, q: WorldCoordinate): number => (p.lon - q.lon) ** 2 + (p.lat - q.lat) ** 2;
  const cornersBetween = (from: number, a: WorldCoordinate, end: WorldCoordinate): CornerBeside[] => {
    if (isPole(a) || isPole(end)) return [];
    const b = createCoordinate(anchorLonToRef(end.lon, a.lon), end.lat);
    const [low, high] = [Math.min(a.lat, b.lat) - RING_SPOT_TOLERANCE, Math.max(a.lat, b.lat) + RING_SPOT_TOLERANCE];
    const beside = (corner: WorldCoordinate | undefined): { readonly at: WorldCoordinate; readonly t: number } | undefined => {
      if (corner === undefined || isPole(corner) || corner.lat < low || corner.lat > high) return undefined;
      const at = createCoordinate(anchorLonToRef(corner.lon, (a.lon + b.lon) / 2), corner.lat);
      const { d2, t } = pointSegmentDistance2(at, a, b);
      return within(d2) ? { at, t } : undefined;
    };
    // 切る計算は、線の点を目盛りに丸めてから行う（{@link snapCutLine}）。
    const [cutFrom, cutTo] = [quantizeCoordinate(a), quantizeCoordinate(b)];
    /** 頂点 `at` から出る辺を、頂点から {@link RING_SPOT_TOLERANCE} 以内で横切る所の、丸めた切り口。 */
    const cutsBeside = (at: WorldCoordinate, others: readonly (WorldCoordinate | undefined)[]): WorldCoordinate[] =>
      others.flatMap((other) => {
        if (other === undefined) return [];
        const hit = segmentsIntersect(cutFrom, cutTo, at, createCoordinate(anchorLonToRef(other.lon, at.lon), other.lat));
        return hit.relation === SEGMENT_RELATION.Proper && hit.point !== undefined && within(apart2(hit.point, at))
          ? [quantizeCoordinate(hit.point)] : [];
      });
    return rings.flatMap((ring, r) => {
      const near = ring.map(beside);
      return near.flatMap((it, i): CornerBeside[] => {
        const after = (i + 1) % near.length;
        if (it === undefined || near.at(i - 1) !== undefined || near[after] !== undefined) return [];
        const placed = [a, b].flatMap((p, k) => (within(apart2(p, it.at) / 4) ? [`${String(r)}/${String(i)}/${String((from + k) % line.points.length)}`] : []));
        if (placed.length === 0) return [{ ...it, placed, cutsAtPlaced: false }];
        const cuts = cutsBeside(it.at, [ring.at(i - 1), ring[after]]);
        const cutsAtPlaced = cuts.every((cut) => coordinatesEqual(cut, cutFrom) || coordinatesEqual(cut, cutTo));
        return cuts.length === 0 ? [] : [{ ...it, placed, cutsAtPlaced }];
      });
    }).sort((p, q) => p.t - q.t);
  };
  const next = line.kind === KNIFE_LINE_KIND.Closed ? [...line.points.slice(1), ...line.points.slice(0, 1)] : line.points.slice(1);
  const between = line.points.map((p, i) => (next[i] === undefined ? [] : cornersBetween(i, p, next[i])));
  // 置いた点の両側で同じ頂点へ寄せると、線がその頂点と置いた点の間を往復する。
  const uses = new Map<string, number>();
  for (const key of between.flat().flatMap(({ placed }) => placed)) uses.set(key, (uses.get(key) ?? 0) + 1);
  const points = line.points.flatMap((p, i) =>
    [p, ...between[i]!.filter(({ placed, cutsAtPlaced }) => !cutsAtPlaced && placed.every((key) => uses.get(key) === 1)).map(({ at }) => at)]);
  return points.length === line.points.length ? line : { ...line, points };
}

/**
 * 集合演算が失敗した分割を、世界を一周する面と同じ整数の計算（{@link checkCirclingSplit}）でやり
 * 直す。面か閉じた線がもともと壊れているとき、分けられないとき、2 つの片が切り口で同じ点を
 * 使わないとき、片を記録形式にできないときは undefined。
 */
function checkRebuiltSplit(target: Feature, store: VertexStore, line: KnifeLine): SplitCheckResult | undefined {
  const face = target.kind === FEATURE_KIND.Leaf ? resolveLeafShape(target.shape, store) : undefined;
  if (face === undefined) return undefined;
  const loop = line.kind === KNIFE_LINE_KIND.Closed ? [[unwrapRing([...line.points])]] : [];
  if ([face, loop].some((mp) => checkMultiPolygonInvariants(quantizeMultiPolygon(mp)).length > 0)) return undefined;
  const rebuilt = checkCirclingSplit(resolveWorldArea((target as LeafFeature).shape, store), line);
  if (rebuilt.status === SPLIT_CHECK_STATUS.Splittable) {
    const pieces = rebuilt.pieces.flatMap(({ world }) => (world === undefined ? [] : [world]));
    if (piecesKeepOutline(target as LeafFeature, store, pieces) && pieces.every(isRecordable)) return rebuilt;
  }
  if (line.kind !== KNIFE_LINE_KIND.Closed) return undefined;
  const flat = divideOnOneTurn(target as LeafFeature, store, loop[0]![0]!);
  if (!flat?.every((side) => hasOneCellWidth(side) && isRecordable(side))) return undefined;
  const sides = flat.map((world): SplitSide => ({ area: oneTurnRings(world), world }));
  return { status: SPLIT_CHECK_STATUS.Splittable, pieces: sides };
}

/**
 * 片を記録の形に書いて読み直しても、同じ土地になるか。書けない片は、確定のときの例外にせず、
 * 線を引いた所で断る。
 */
function isRecordable(piece: WorldArea): boolean {
  let n = 0;
  const next = (): string => String((n += 1));
  const ids = { nextVertexId: () => asVertexId(next()), nextRingId: () => asRingId(next()) };
  return buildWorldPieceShape(piece, ids, createVertexPool(), EMPTY_VERTEX_SEED) !== undefined;
}

/**
 * 面を、閉じた線 `points` の内側と外側（この順。土地が無い側は空）に、整数の計算だけで分ける。
 *
 * `divideByLoop` は、東西の周の写しで交点の丸めが違うと、縁を輪につなげず失敗する。
 * 面と線の全体が世界の 1 周に収まるときは写しが要らないので、写しを作らずに計算する。
 * 収まらないか、2 つの片の境が元の輪郭と合わなければ undefined。穴あけでも使う。
 */
export function divideOnOneTurn(target: LeafFeature, store: VertexStore, points: readonly WorldCoordinate[]): readonly [WorldArea, WorldArea] | undefined {
  const resolved = resolveLeafShape(target.shape, store);
  if (resolved === undefined) return undefined;
  const line = quantizeRing(unwrapRing([...points]));
  const face = quantizeMultiPolygon(alignMultiPolygon(resolved, ringLonExtentCenter(line)));
  const loop = multiPolygonFromRing(line);
  const span = multiPolygonBBox([...face, ...loop]);
  if (span === undefined || span.maxX - span.minX >= 360) return undefined;
  const [inside, outside] = settledCut(face, loop);
  if (!isOk(inside) || !isOk(outside)) return undefined;
  const corners = [face, loop, inside.result, outside.result].flat(3);
  const pieces = [inside, outside].map(({ result }) => worldAreaOfPlanar(restoreDroppedPoints(result, corners))) as [WorldArea, WorldArea];
  return pieces.every(isCalculable) && piecesKeepOutline(target, store, pieces) ? pieces : undefined;
}

/** {@link checkSplittable} の、失敗した計算をやり直さない版。やり直しを自分で行う穴あけが使う。 */
export function checkDirectSplit(
  target: Feature,
  store: VertexStore,
  line: KnifeLine,
): SplitCheckResult {
  if (target.kind !== FEATURE_KIND.Leaf) {
    return rejection(SPLIT_REJECT.NotTerminal);
  }
  const leaf: LeafFeature = target;
  const circles = shapeCirclesWorld(leaf.shape);
  const resolvedMp = circles ? undefined : resolveLeafShape(leaf.shape, store);
  const world = circles ? resolveWorldArea(leaf.shape, store) : resolvedMp && joinedWorldArea(resolvedMp);
  if (world !== undefined) {
    const ring = circlingCut(line);
    if (ring !== null) return checkSplitAroundWorld(world, ring);
  }
  const minPoints = line.kind === KNIFE_LINE_KIND.Closed ? 3 : 2;
  if (isKnifeLineEmpty(line) || line.points.length < minPoints) {
    return rejection(SPLIT_REJECT.DegenerateLine);
  }

  if (world !== undefined) {
    const cut = checkCirclingSplit(world, line);
    // 地図の端から極までの線のように、普通の輪としてなら切れる線もある。1 周を超えて自分と重なる
    // 線は、平らな計算では重なりが見えないので、ここで断る。
    if (circles || cut.status === SPLIT_CHECK_STATUS.Splittable || cut.reason === SPLIT_REJECT.SelfIntersectingCut) return cut;
  }
  if (resolvedMp === undefined) return rejection(SPLIT_REJECT.Unresolvable);

  // 面と線を、同じ周の経度にそろえる。そろえないと、日付変更線の向こう側で描いた線が、面と約 360
  // 度離れる。
  const refLon = referenceLonForMultiPolygon(resolvedMp);
  const usualMp = alignMultiPolygon(resolvedMp, refLon);

  // 線の経度を連続した値にしてから、目盛りにそろえる（{@link snapCutLine}）。
  const placedPts = snapCutLine(
    unwrapAnchoredRing([...line.points], refLon),
    line.kind === KNIFE_LINE_KIND.Closed,
  );
  const path = cutPath({ kind: line.kind, points: placedPts });
  if (path === undefined) return rejection(SPLIT_REJECT.PolesAdjacent);
  // 極に届く普通の面は、極の線が輪郭の辺になる。開いた線は、その辺を越えて面の外へ出す。
  const linePts = line.kind === KNIFE_LINE_KIND.Open ? path.map(beyondPole) : [...path];

  // そろえた後に、点が減っていることがある。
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

  // 切片で分けるのは、外周が 1 つで、自分に接しない面だけ。穴はあってよい。閉じた線と、外周が自分に
  // 接する面は、2 つの側に分ける。外周が 2 つ以上ある面は、外周ごとに切る
  // （{@link cutEachOutline}）。
  //
  // 切片が 1 本でも、枠まで延ばす計算は使わない。へこんだ面では、延ばした先で描いていない所が
  // 切れる。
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
    // 切片が 1 本なら、線の両端が面の外にあることも要る。穴の中は、面の外とみなす。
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
  } else {
    let sides: TwoSides | undefined;
    if (line.kind === KNIFE_LINE_KIND.Closed) {
      // 面に触れる周の線だけを、1 つの分断線にまとめる。触れない写しを入れると、計算の入力が
      // 変わる。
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
    // 片側が空なら、面は分かれていない。
    if (sides.inside.length === 0 || sides.outside.length === 0) {
      return rejection(SPLIT_REJECT.DoesNotPierce);
    }
    pieces = [sides.inside, sides.outside];
    // 丸めでできた、幅が 1 目盛りに足りない片だけの側は、分割できたとみなさない。幅のある片もある
    // 側なら、細い片も落とさずに残す。
    if (line.kind === KNIFE_LINE_KIND.Closed &&
        pieces.some((side) => !side.some((poly) => ringHasOneCellWidth(poly[0] ?? [])))) {
      return rejection(SPLIT_REJECT.TooThin);
    }
  }

  for (const p of pieces) {
    if (!everyOuterRingHasMinVertices(p)) {
      return rejection(SPLIT_REJECT.TooFewVertices);
    }
  }

  // 集合演算で消えた一直線上の頂点を、すべての片に戻す。戻さないと、隣との共有が切れる。南極点の
  // 行で世界を一周する面では、長い辺もできる。
  pieces = restoreDroppedPointsAcross(pieces, [...cutArea.flat(2), ...linePts]);

  // 切り口の点は丸めてあるので、元の頂点が片の辺にちょうど乗らないことがある。辺から
  // 2 目盛り以内にあり、両端からはそれより離れていて、どの片にも無い元の頂点を戻す。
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

  // 連続した経度のままで調べる。[-180, 180) に収めた値では、日付変更線をまたぐ普通の辺（179° →
  // −179°）が 358 度と読まれる。
  if (outlines !== undefined) {
    let next = 0;
    outlines = shareCutPoints(outlines.map((outline) =>
      outline.halves === undefined ? outline : { ...outline, halves: [pieces[next++]!, pieces[next++]!] }));
    pieces = outlines.flatMap(({ whole, halves }) => halves ?? [whole]);
  }
  if (pieces.some((p) => countLongEdgesInMultiPolygon(p) > 0)) return rejection(SPLIT_REJECT.LongEdge);

  if (outlines !== undefined) {
    return splittableOutlines(outlines.map(({ whole, halves, cutsBeyondLine: beyond }): SplitOutline => ({
      whole: sideOf(whole),
      ...(halves === undefined ? {} : { halves: [sideOf(halves[0]), sideOf(halves[1])] as const }),
      ...(beyond === true ? { cutsBeyondLine: true } : {}),
    })));
  }
  const sides = pieces.map(sideOf);
  return {
    status: SPLIT_CHECK_STATUS.Splittable,
    pieces: sides,
    ...(cutsBeyondLine ? { cutsBeyondLine: true } : {}),
  };
}

/**
 * 切らずに記録できる土地か。できない土地は、線で切った形のほかに行き先を選べない。世界を一周する
 * 土地は、`area` がプレビュー用で長い辺を持つので、ここでは調べない。
 */
const canStayWhole = ({ area, world }: SplitSide): boolean =>
  world?.some(({ outer }) => outer.kind === WORLD_RING_KIND.Circling) === true ||
  countLongEdgesInMultiPolygon(area) === 0;

/**
 * 外周ごとに切った土地を、行き先を変えられる島と、いつも切る土地に分け、最初の行き先で 2 つの
 * 片にまとめる。`outlines` は {@link largestFirst} の順で渡す。
 */
function splittableOutlines(outlines: readonly SplitOutline[]): SplitCheckResult {
  const main = outlines.find(({ halves }) => halves !== undefined);
  const isFixed = (it: SplitOutline): boolean => it === main || (it.halves !== undefined && !canStayWhole(it.whole));
  const parts: SplitOutlines = { fixed: outlines.filter(isFixed), islands: outlines.filter((it) => !isFixed(it)) };
  const { pieces, cutsBeyondLine } = arrangedPieces(parts, largerCutSide(parts), INITIAL_PLACES);
  return {
    status: SPLIT_CHECK_STATUS.Splittable,
    pieces,
    ...(cutsBeyondLine ? { cutsBeyondLine: true } : {}),
    outlines: parts,
  };
}

const REASON_OF_WORLD_FAILURE = {
  [WORLD_SPLIT_FAILURE.NotDivided]: SPLIT_REJECT.DoesNotPierce,
  [WORLD_SPLIT_FAILURE.SelfCrossing]: SPLIT_REJECT.SelfIntersectingCut,
  [WORLD_SPLIT_FAILURE.Calculation]: SPLIT_REJECT.WorldCircling,
} as const;

/** {@link checkSplittable} の、世界を一周する分断線の版。片は北側・南側の順。 */
function checkSplitAroundWorld(area: WorldArea, ring: CirclingRing): SplitCheckResult {
  if (!isCalculable(area)) return rejection(SPLIT_REJECT.WorldCircling);
  const problem = circlingProblem(ring);
  if (problem !== null) {
    return rejection(problem === CIRCLING_PROBLEM.SelfIntersecting ? SPLIT_REJECT.SelfIntersectingCut : SPLIT_REJECT.DegenerateLine);
  }
  const divided = divideByCirclingLine(area, ring);
  if (!divided.ok) return rejection(REASON_OF_WORLD_FAILURE[divided.reason]);
  // 下見用に 1 周で切る前の輪を見る。
  if (!divided.pieces.every(hasOneCellWidth)) return rejection(SPLIT_REJECT.TooThin);
  const [north, south] = divided.pieces.map((world): SplitSide => ({ area: flatOneTurn(world, 0), world }));
  return { status: SPLIT_CHECK_STATUS.Splittable, pieces: [north!, south!] };
}

/** {@link checkSplittable} の、世界を一周する面の版。 */
function checkCirclingSplit(area: WorldArea | undefined, line: KnifeLine): SplitCheckResult {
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
    const outlines = divided.outlines.map(({ whole, halves }): SplitOutline => ({
      whole: sideOfWorld([whole]),
      ...(halves === undefined ? {} : { halves: [sideOfWorld(halves[0]), sideOfWorld(halves[1])] as const }),
    }));
    // 線が通ったのに切れない土地があれば、普通の面と同じように全体を断る。
    if (outlines.some(({ whole, halves }) => halves === undefined && splitIntoChords(points, whole.area).length > 0)) {
      return rejection(SPLIT_REJECT.DoesNotPierce);
    }
    return splittableOutlines(largestFirst(outlines, ({ whole }) => whole));
  }
  const sides = divided.pieces.map(sideOfWorld);
  return { status: SPLIT_CHECK_STATUS.Splittable, pieces: sides };
}

/**
 * 開いた線で、3 つ以上の片に分けられる面か。外周が 1 つで、自分に接しない面なら真。
 * 穴はあってよい。それ以外の面は 2 つにしか分けられないので、画面で先に知らせる。
 *
 * 輪の経度を連続した値にし、目盛りにそろえてから調べる。保存された値のままでは、
 * 日付変更線をまたぐ面が自分と交わるように見える。
 */
export function splitsIntoManyPieces(mp: GeoMultiPolygon): boolean {
  if (mp.length !== 1 || (mp[0]?.length ?? 0) < 1) return false;
  return !ringSelfIntersects(quantizeRing(unwrapRing([...mp[0]![0]!])));
}

/** 平らな多角形から片を作る。 */
function sideOf(mp: GeoMultiPolygon): SplitSide {
  return { area: mp };
}

/** どの多角形の外周にも、頂点が 3 つ以上あるか。 */
export function everyOuterRingHasMinVertices(mp: GeoMultiPolygon): boolean {
  for (const poly of mp) {
    const outer = poly[0];
    if (outer === undefined || outer.length < MIN_POLYGON_VERTICES) return false;
  }
  return true;
}

/** 分割の結果。 */
export interface SplitResult {
  /** 分けた片の全部。2 つ以上ある。 */
  readonly pieces: readonly SplitSide[];
  /** 線を延ばした所でも面が切れているか。省略は偽。 */
  readonly cutsBeyondLine?: boolean;
  /**
   * {@link SplitCheckResult} の同じ欄に、切り口を付けたもの。島の行き先は `arrangeIslands` で
   * 変える。
   */
  readonly outlines?: SplitOutlines;
  /** 最初の行き先から変えた島。`outlines` があるときだけ持つ。 */
  readonly islandPlaces?: IslandPlaces;
  /** 面の辺の途中にできた切り口の全部。元の頂点だけを通ったなら空。 */
  readonly edgeCuts: readonly EdgeCutPoint[];
}

/**
 * 連続した経度のままの座標のキー。{@link computeEdgeCuts} のように、面の基準の経度にそろえた
 * 座標どうしを比べるときに使う。±180 度に収める `samePointKey` や `vertexCoordKey` では、
 * 一周する面の両端が同じキーになる。
 */
function continuousCoordKey(p: WorldCoordinate): string {
  return `${p.lon},${p.lat}`;
}

/**
 * 片の頂点のうち、元の外周か穴の上にあるもののキー。
 *
 * 片どうしは重ならないので、元の輪の上の辺は 1 つの片だけが使い、切り口の線の上の辺は両側の
 * 2 つの片が使う。1 つの片だけが使う辺の両端を集める。面の内側にある分断線の点は入らない。
 * 両側で頂点の並びが食い違う切り口の辺は、1 つずつに数えるので、その端は入る。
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
 * 面の辺の途中にできた切り口をすべて求める。片の頂点のうち、元の頂点ではなく、元の外周か穴の
 * 上にあって（{@link pieceBoundaryVertexKeys}）、元の辺から {@link RING_SPOT_TOLERANCE}
 * 以内にあるものを選ぶ。
 *
 * 描いた線と辺の交点を計算し直すことはしない。丸めのために、片の頂点と 1 目盛りずれた
 * 点になることがあり、隣に入れる頂点と片の頂点が合わなくなる。
 *
 * 面の内側にある分断線の点は、元の辺のすぐそばにあっても数えない。数えると、隣の辺だけがその点へ
 * 折れて、細い重なりができる。辺からの距離では本物の切り口と見分けられないので、片の辺の使われ
 * 方で見分ける。
 *
 * 1 つの頂点は、いちばん近い辺にだけ入れる。離れた片では、辺と 1 周ずれていることがあるので、
 * ほかの周でも調べる。穴あけも使う（`drill/drill-geometry.ts`）。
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
    // 元の頂点かどうかは、先に全部の周で見る。片どうしが接する所では、別の周にある元の頂点が、
    // 自分の周の辺にも乗る。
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
 * 辺のキー。同じ両端の辺が東回りと西回りの 2 本あるので、進みはキーの小さいほうの端から測る。
 * 1 周する辺は、向きを区別しない。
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

/**
 * 目盛りの点 `p` が、辺 a→b の上の点を丸めたものか（辺が、`p` を中心とする 1 目盛りの升を
 * 通るか）。
 */
function roundedFromLine(p: WorldCoordinate, a: WorldCoordinate, b: WorldCoordinate): boolean {
  const from = (q: WorldCoordinate): readonly [bigint, bigint] => [BigInt(toCell(q.lon) - toCell(a.lon)), BigInt(toCell(q.lat) - toCell(a.lat))];
  const size = (n: bigint): bigint => (n < 0n ? -n : n);
  const [[px, py], [dx, dy]] = [from(p), from(b)];
  return 2n * size(dx * py - dy * px) <= size(dx) + size(dy);
}

/**
 * 片 `pieces` の境が、元の輪郭に切り口の点（{@link computeCirclingEdgeCuts}）を入れたものと、辺
 * 1 本ごとに同じか。同じなら、片どうしの間にも、切り口を受け取る隣との間にも、隙間と重なりは
 * 無い。`target` は普通の輪だけの面。
 *
 * 辺の一部だけに接する隣は切り口を受け取らないので、境が丸めの幅だけずれる。普通の分割でも
 * 同じだけずれる。それより大きく外れた切り口は断る。辺にちょうど乗ることは求めない。
 * 斜めの辺ではほとんど起きないためである。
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
      const along = cutsAlongEdge(cuts, id, index, start, (start.lon + end.lon) / 2);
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
 * {@link computeEdgeCuts} の、世界を一周する面の版。1〜2 点で一周する輪は半周以上の辺を
 * 持つので、辺の進み方を調べて比べる。その辺を分ける点も片の頂点なので、切り口と同じように隣へ
 * 渡る。穴あけでも使う。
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
  // 1 つの片だけが使う辺の両端が、元の海岸線の上の点である。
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
 * 分割する。{@link checkSplittable} と同じ検査をもう一度行い、通れば片と切り口を返す。
 * 通らなければ undefined。
 */
export function executeSplit(
  target: Feature,
  store: VertexStore,
  line: KnifeLine,
): SplitResult | undefined {
  return prepareSplit(target, store, line).result;
}

/** 同じ同期処理の中で検査した幾何結果をそのまま使う。 */
export function prepareSplit(target: Feature, store: VertexStore, line: KnifeLine):
  | { readonly check: Extract<SplitCheckResult, { status: typeof SPLIT_CHECK_STATUS.NotSplittable }>; readonly result: undefined }
  | { readonly check: Extract<SplitCheckResult, { status: typeof SPLIT_CHECK_STATUS.Splittable }>; readonly result: SplitResult } {
  const check = checkSplittable(target, store, line);
  if (check.status !== SPLIT_CHECK_STATUS.Splittable) return { check, result: undefined };
  const result=splitFromCheck(target,store,check);
  if(target.kind!==FEATURE_KIND.Leaf||line.kind!==KNIFE_LINE_KIND.Closed||line.points.some(isPole)) return {check,result};
  const points=snapCutLine(unwrapRing([...line.points]),true);
  const outlines=untouchedIslands(target,store,line,result,points);
  const worldPreviewCenter=shapeCirclesWorld(target.shape)?(circlingCut(line)===null?ringLonExtentCenter(points):0):undefined;
  return {check,result:outlines===undefined?result:{...result,outlines:{...outlines,...(worldPreviewCenter===undefined?{}:{worldPreviewCenter})},islandPlaces:INITIAL_PLACES}};
}

function splitFromCheck(target: Feature,store: VertexStore,check: Extract<SplitCheckResult, { status: typeof SPLIT_CHECK_STATUS.Splittable }>): SplitResult {
  // 片の頂点と同じ、面の外周を基準にした経度で比べる。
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
  const outlines = { fixed: check.outlines.fixed.map(withCuts), islands: check.outlines.islands.map(withCuts) };
  return splitResultOf(outlines, largerCutSide(outlines), INITIAL_PLACES);
}

/**
 * 引き継ぎ先を選ぶ前に、島を付けておく側。大きいほうを選ぶ。プロジェクトの赤道長はまだ
 * 使えないので、地球の大きさで比べる。
 */
const largerCutSide = (outlines: SplitOutlines): number => {
  const [sideA, sideB] = cutSides(outlines);
  return largestPieceIndex({ pieces: [sideA, sideB], edgeCuts: [] }, createGeoParams(40075, 0));
};

/**
 * 片の、確定後の平らな多角形。普通の面の片は、極に触れる角を隣の頂点の経線にそろえる（確定の
 * `alignPoleCorners` と同じ。技術方針 §6.27）。引き継ぎ先を選ぶ画面の図・番号・面積と、地図の
 * プレビューに使う。記録は `area` から作る。
 */
export function confirmedArea({ area, world }: SplitSide): GeoMultiPolygon {
  return world === undefined ? area.map((poly) => poly.map((ring) => continuousCorners(ring))) : area;
}

/**
 * 片ごとの面積（km²）。プロジェクトの赤道長と扁平率で測る。引き継ぎ先を選ぶ画面の面積と、
 * {@link smallestPieceIndex}・{@link largestPieceIndex} の並べ順の決定で、同じ値を使う。
 */
export function pieceAreasKm2(result: SplitResult, geoParams: GeoParams): number[] {
  return (result.pieces).map((piece) => sideAreaKm2(piece, geoParams));
}

/** 片や島 1 つの面積（km²）。 */
export const sideAreaKm2 = (side: SplitSide, geoParams: GeoParams): number =>
  side.world === undefined ? multiPolygonAreaKm2(confirmedArea(side), geoParams) : worldAreaKm2(side.world, geoParams);

/**
 * 面積の差がこの割合以内なら、同じ面積とみなす。計算の順の違いで出る誤差は吸収し、座標の
 * 1 目盛り分の差は吸収しない。割合の基準は、片の面積の合計。
 */
const EQUAL_AREA_RELATIVE_TOLERANCE = 1e-12;

function equalAreaTolerance(areas: readonly number[]): number {
  return EQUAL_AREA_RELATIVE_TOLERANCE * areas.reduce((sum, area) => sum + Math.abs(area), 0);
}

/**
 * 片の大小を決めるための面積。赤道長が極端に大きいか小さいと、面積が無限大や
 * 0 になって比べられないので、そのときだけ地球の大きさで測り直す。扁平率が同じなら、
 * 大小は変わらない。
 */
function pieceAreasForOrdering(result: SplitResult, geoParams: GeoParams): number[] {
  const areas = pieceAreasKm2(result, geoParams);
  const usable = areas.some((area) => area !== 0) && areas.every(Number.isFinite);
  if (usable || !(geoParams.equatorKm > 0) || !Number.isFinite(geoParams.equatorKm)) {
    return areas;
  }
  return pieceAreasKm2(result, { equatorKm: 40075, flattening: geoParams.flattening });
}

/** いちばん小さい片の番号。同じ面積なら、番号の小さいほう。 */
export function smallestPieceIndex(result: SplitResult, geoParams: GeoParams): number {
  const areas = pieceAreasForOrdering(result, geoParams);
  const limit = Math.min(...areas) + equalAreaTolerance(areas);
  return areas.findIndex((area) => area <= limit);
}

/**
 * いちばん大きい片の番号。引き継ぎ先の既定にする。国から細い土地を切り出したとき、
 * 元の名前と記録が大きいほうに残るようにするため。島のある面では、線が切った所だけの大きさで
 * 決める。同じ面積なら、番号の小さいほう。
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

/** 選択していないときの既定の継承先は、閉じた線では元の演算結果と同じ。 */
export const defaultInheritorIndex = largestPieceIndex;
