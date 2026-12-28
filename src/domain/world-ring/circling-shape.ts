// 記録された面の形を、世界を一周する輪郭（FR-07、技術方針 §6.27）として見分け、作り変える。右サイドバーが使う。
//
// 「地図の端まで下ろした形」は、一周の輪郭を書けないときの、極を含む土地の描き方。海岸線の両端から地図の左右の端に
// 沿って極まで下ろし、極の行（緯度ちょうど 90 度）でつなぐ。左右の端と極の行は土地の境ではないので、変換で外す。
//
// 純粋。

import type { WorldCoordinate } from '../coordinate';
import { placedShortWay } from '../geo/long-edge';
import { samePointAcrossSeam } from '../geo/seam';
import type { VertexId } from '../ids';
import {
  createHoleRing,
  createShape,
  createTerritoryRing,
  isTopLevelRing,
  isWholeWorldOutline,
  POLE_SIDE,
  RING_KIND,
  withRingVertexIds,
  type PoleSide,
  type Ring,
  type Shape,
} from '../ring';
import { createVertex, type Vertex } from '../vertex';
import { oppositeSide } from './circling-draft';
import { isPole, POLE_LAT } from './pole-corner';
import { recordedPoleSpan, type RecordedPoleSpan } from './pole-span';
import { circlingRing, isReadableRing } from './world-ring';

/**
 * 地図の端・極の行とみなす近さ（度）。ほかの形式から取り込んだ面では、右の端が 179.994 度だったり、角が丸められた
 * 点になっていたりする。
 */
const FRAME_REACH_DEG = 0.1;

/** 左右の端の 2 つの頂点を、同じ位置とみなす近さ（度）。東の端を 180 度のわずかに手前へ置く描き方がある。 */
const SEAM_REACH_DEG = 0.0001;

type CoordinateOf = (id: VertexId) => WorldCoordinate | undefined;

const withContour = (ring: Ring, vertexIds: readonly VertexId[], side: PoleSide): Ring =>
  ring.kind === RING_KIND.Hole
    ? createHoleRing(ring.id, vertexIds, ring.parentRingId, side)
    : createTerritoryRing(ring.id, vertexIds, ring.parentRingId, side);

/** 地図の端まで下ろした輪から、左右の端と極の行を外した一周の輪。当てはまらない輪なら null。 */
function ringWithoutMapFrame(ring: Ring, coordinateOf: CoordinateOf, prefers: (id: VertexId) => boolean): Ring | null {
  if (ring.circlingSide !== undefined) return null;
  const n = ring.vertexIds.length;
  const points: WorldCoordinate[] = [];
  for (const id of ring.vertexIds) {
    const at = coordinateOf(id);
    if (at === undefined) return null;
    points.push(at);
  }
  const corner = points.find(isPole);
  if (corner === undefined) return null;
  const side = corner.lat > 0 ? POLE_SIDE.North : POLE_SIDE.South;
  /** 触れている極からの、緯度の隔たり。 */
  const fromPole = points.map(({ lat }) => (side === POLE_SIDE.North ? POLE_LAT - lat : POLE_LAT + lat));
  if (fromPole.some((deg) => 2 * POLE_LAT - deg <= FRAME_REACH_DEG)) return null;

  // 極の行はひと続き。その次の頂点から輪を並べ直すと、右か左の端・海岸線・反対の端・極の行の
  // 順になる。
  const inRow = fromPole.map((deg) => deg <= FRAME_REACH_DEG);
  const rowEnds = inRow.flatMap((here, i) => (here && !inRow[(i + 1) % n]! ? [i] : []));
  if (rowEnds.length !== 1) return null;
  const rest = Array.from({ length: n - inRow.filter(Boolean).length }, (_, k) => (rowEnds[0]! + 1 + k) % n);

  /** 端に沿って極から離れていく頂点。海岸線に出る所で止まる。 */
  const alongEdge = (order: readonly number[]): readonly number[] => {
    const end = order.findIndex((i, k) =>
      Math.abs(Math.abs(points[i]!.lon) - 180) > FRAME_REACH_DEG || (k > 0 && fromPole[i]! <= fromPole[order[k - 1]!]!));
    return end < 0 ? order : order.slice(0, end);
  };
  const [first, last] = [alongEdge(rest), alongEdge([...rest].reverse())];
  if (first.length === 0 || last.length === 0) return null;
  // 海岸線の両端は、端に沿う頂点のうち極からいちばん遠いもの。両端の緯度が違えば、その間の端は境として残す。
  const coastFrom = Math.min(fromPole[first.at(-1)!]!, fromPole[last.at(-1)!]!);
  const frame = new Set([...first, ...last].filter((i) => fromPole[i]! < coastFrom));
  let kept = rest.filter((i) => !frame.has(i));
  if (kept.length > 1) {
    const [head, tail] = [kept[0]!, kept.at(-1)!];
    const [keepsHead, keepsTail] = [prefers(ring.vertexIds[head]!), prefers(ring.vertexIds[tail]!)];
    const from = points[tail]!;
    const to = placedShortWay(from, points[head]!);
    const close = Math.max(Math.abs(to.lon - from.lon), Math.abs(to.lat - from.lat)) <= SEAM_REACH_DEG;
    if (samePointAcrossSeam(from, to) || (close && !(keepsHead && keepsTail))) {
      kept = keepsTail && !keepsHead ? kept.slice(1) : kept.slice(0, -1);
    }
  }
  return isReadableRing(circlingRing(kept.map((i) => points[i]!), side))
    ? withContour(ring, kept.map((i) => ring.vertexIds[i]!), side)
    : null;
}

/**
 * 地図の端まで下ろした輪をすべて一周の輪郭に変換した形。1 本も無ければ null。海岸線の頂点・輪の id・穴の親は
 * 変えない。左右の端の同じ位置にある 2 つの頂点は 1 つにする。`prefers` が真の頂点（ほかの地物からも参照される頂点）
 * を残す。
 */
export function convertedToCircling(
  shape: Shape,
  coordinateOf: CoordinateOf,
  prefers: (id: VertexId) => boolean = () => false,
): Shape | null {
  let converted = false;
  const rings = shape.rings.map((ring) => {
    const next = ringWithoutMapFrame(ring, coordinateOf, prefers);
    if (next !== null) converted = true;
    return next ?? ring;
  });
  return converted ? createShape(rings) : null;
}

/**
 * 土地になる側を反対にした形。輪が一周の領土 1 本だけの形でなければ null（ほかの輪が外周に収まらなくなる）。
 * 世界全体の反対は土地が無いため、これも null。
 */
export function flippedCircling(shape: Shape): Shape | null {
  const [ring, ...others] = shape.rings;
  if (ring?.circlingSide === undefined || others.length > 0 || isWholeWorldOutline(ring)) return null;
  return createShape([withContour(ring, ring.vertexIds, oppositeSide(ring.circlingSide))]);
}

/**
 * 普通の領土 1 本だけの形が、北極から南極まで届くなら、その土地の側。ほかの輪があれば、反対側にすると収まらないので
 * null。
 */
function poleSpanOf(shape: Shape, coordinateOf: CoordinateOf): RecordedPoleSpan | null {
  const [ring, ...others] = shape.rings;
  if (ring === undefined || others.length > 0 || ring.circlingSide !== undefined) return null;
  const points = ring.vertexIds.flatMap((id) => coordinateOf(id) ?? []);
  return points.length === ring.vertexIds.length ? recordedPoleSpan(points) : null;
}

/** 作り変えた形と、そこで新しく置いた頂点。 */
export interface ReshapedOutline {
  readonly shape: Shape;
  readonly vertices: readonly Vertex[];
}

/** 北極から南極まで届く面の、土地の側を反対にした形。2 本の線の頂点は変えず、極の頂点だけを置き直す。 */
export function flippedPoleSpan(shape: Shape, coordinateOf: CoordinateOf, nextVertexId: () => VertexId): ReshapedOutline | null {
  const span = poleSpanOf(shape, coordinateOf);
  const [ring] = shape.rings;
  if (span === null || ring === undefined) return null;
  const vertices: Vertex[] = [];
  const ids = span.flipped.map((point) => {
    if (typeof point === 'number') return ring.vertexIds[point]!;
    const vertex = createVertex(nextVertexId(), point);
    vertices.push(vertex);
    return vertex.id;
  });
  return { shape: createShape([withRingVertexIds(ring, ids)]), vertices };
}

export const OUTLINE_KIND = {
  Circling: 'circling',
  MapFrame: 'map-frame',
  WholeWorld: 'whole-world',
  PoleSpan: 'pole-span',
} as const;

/** 面の輪郭の種類。`null` は、輪郭の種類も土地の側も選べない普通の面。 */
export type OutlineState =
  | { readonly kind: typeof OUTLINE_KIND.MapFrame }
  /** 外側の輪郭が無い面（世界の全部）。`holes` は穴の数。 */
  | { readonly kind: typeof OUTLINE_KIND.WholeWorld; readonly holes: number }
  /** 北極から南極まで届く面。`narrow` は、狭いほうが土地か（両側が同じ広さなら null）。 */
  | { readonly kind: typeof OUTLINE_KIND.PoleSpan; readonly narrow: boolean | null }
  | {
      readonly kind: typeof OUTLINE_KIND.Circling;
      /** 土地になる極の側。北極側と南極側に 1 つずつ領土を持つ面は 2 つ。 */
      readonly sides: readonly PoleSide[];
      /** 一周の穴があるときの、穴の数。無ければ 0。 */
      readonly holes: number;
      readonly canFlip: boolean;
    };

export function outlineStateOf(shape: Shape, coordinateOf: CoordinateOf): OutlineState | null {
  if (convertedToCircling(shape, coordinateOf) !== null) return { kind: OUTLINE_KIND.MapFrame };
  const circling = shape.rings.filter((ring) => ring.circlingSide !== undefined);
  if (circling.length === 0) {
    const span = poleSpanOf(shape, coordinateOf);
    return span && { kind: OUTLINE_KIND.PoleSpan, narrow: span.narrow };
  }
  const holes = shape.rings.filter((ring) => ring.kind === RING_KIND.Hole);
  if (circling.some(isWholeWorldOutline)) return { kind: OUTLINE_KIND.WholeWorld, holes: holes.length };
  return {
    kind: OUTLINE_KIND.Circling,
    sides: [...new Set(circling.filter(isTopLevelRing).map((ring) => ring.circlingSide!))],
    holes: holes.some((ring) => ring.circlingSide !== undefined) ? holes.length : 0,
    canFlip: flippedCircling(shape) !== null,
  };
}
