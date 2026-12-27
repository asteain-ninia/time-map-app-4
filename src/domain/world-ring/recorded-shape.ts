// 記録された形（輪と頂点の番号）を、世界を一周する輪郭を含めて測る。面積・内外・輪の傷。
//
// 普通の輪だけの形は `hierarchy/resolve-shape.ts` の `resolveLeafShape` が平らな多角形へ直す。一周の輪を持つ形は
// 平らな多角形では書けないので、そちらは断り、ここの関数が種類と極の側ごと読む（技術方針 §6.27）。

import type { WorldCoordinate } from '../coordinate';
import { ringAreaKm2 } from '../geo/geodesy';
import type { GeoParams } from '../geo/geo-params';
import { ringSelfCrossingCount, ringZeroLengthEdgeCount } from '../geometry/predicates';
import { quantizeRing } from '../geometry/quantize';
import { ringCoordinates, type RingFlaws } from '../geometry/ring-flaws';
import { leafShapePieces } from '../hierarchy/resolve-shape';
import { RING_KIND, shapeCirclesWorld, type Ring, type Shape } from '../ring';
import type { VertexStore } from '../vertex';
import {
  circlingCoast,
  circlingRing,
  developedRing,
  isReadableRing,
  worldAreaKm2,
  WORLD_RING_KIND,
  worldRingOf,
  type CirclingRing,
  type WorldArea,
  type WorldPiece,
  type WorldRing,
} from './world-ring';

type VertexLookup = (vertexId: Ring['vertexIds'][number]) => WorldCoordinate | undefined;

/** 輪 1 本の面積（km²）。引けない頂点は飛ばす。残った点が面を囲まなければ 0。 */
function recordedRingAreaKm2(ring: Ring, resolve: VertexLookup, geoParams: GeoParams): number {
  const points = ring.vertexIds.map(resolve).filter((c): c is WorldCoordinate => c !== undefined);
  if (ring.circlingSide === undefined) return ringAreaKm2(points, geoParams);
  // 頂点が 1 つも引けない輪を、世界の全部（点が 0 個の輪）と読まない。
  if (points.length === 0 && ring.vertexIds.length > 0) return 0;
  const outer = circlingRing(points, ring.circlingSide);
  return isReadableRing(outer) ? worldAreaKm2([{ outer, holes: [] }], geoParams) : 0;
}

/**
 * 輪の並びの合計の面積（km²）。領土の輪を足し、穴の輪を引く（符号は頂点の回る向きでなく輪の種別で決める）。
 * 穴が領土を上回るときも、差をそのまま返す。
 */
export function polygonAreaKm2(rings: readonly Ring[], resolve: VertexLookup, geoParams: GeoParams): number {
  let territory = 0;
  let hole = 0;
  for (const ring of rings) {
    const area = recordedRingAreaKm2(ring, resolve, geoParams);
    if (ring.kind === RING_KIND.Hole) hole += area;
    else territory += area;
  }
  return territory - hole;
}

/** 形の合計の面積（km²）。{@link polygonAreaKm2} に任せる。 */
export function shapeAreaKm2(shape: Shape, resolve: VertexLookup, geoParams: GeoParams): number {
  return polygonAreaKm2(shape.rings, resolve, geoParams);
}

/** 記録された形を、輪の種類と極の側を保ったまま計算用の面に直す。頂点または穴の親が取得できなければ undefined。 */
export function resolveWorldArea(shape: Shape, store: VertexStore): WorldArea | undefined {
  const pieces = leafShapePieces(shape);
  if (pieces === undefined) return undefined;
  const out: WorldPiece[] = [];
  for (const piece of pieces) {
    const rings = [];
    for (const ring of piece) {
      const points = ringCoordinates(ring.vertexIds, store);
      if (points === undefined) return undefined;
      rings.push(worldRingOf(ring, points));
    }
    const [outer, ...holes] = rings;
    out.push({ outer: outer!, holes });
  }
  return shapeCirclesWorld(shape) ? sharedArea(out) : out;
}

/** {@link sharedArea} が覚える面の数。1 回の確定で行き来する面（削る前と後、相手、その写し）が入る数にする。 */
const SHARED_AREAS = 8;
/** 最近読んだ、一周の輪を持つ面。新しい順。 */
const recentAreas: WorldArea[] = [];

/**
 * 直近に読んだ面と輪の種類・並び・座標がすべて同じなら、その面を返す。重なりの検出・削り・確定前の検査は、同じ
 * 記録をそれぞれ読み直す。面ごとのキャッシュ（展開・共通部分）をそれらの間で使い回せるようにする（B820）。
 */
function sharedArea(area: WorldArea): WorldArea {
  const at = recentAreas.findIndex((known) => sameArea(known, area));
  const shared = at < 0 ? area : recentAreas.splice(at, 1)[0]!;
  recentAreas.unshift(shared);
  recentAreas.length = Math.min(recentAreas.length, SHARED_AREAS);
  return shared;
}

function sameArea(a: WorldArea, b: WorldArea): boolean {
  return a.length === b.length && a.every((piece, i) => {
    const other = b[i]!;
    return sameRing(piece.outer, other.outer) &&
      piece.holes.length === other.holes.length &&
      piece.holes.every((hole, j) => sameRing(hole, other.holes[j]!));
  });
}

function sameRing(a: WorldRing, b: WorldRing): boolean {
  if (a.kind !== b.kind || a.points.length !== b.points.length) return false;
  if (a.kind === WORLD_RING_KIND.Circling && b.kind === WORLD_RING_KIND.Circling && a.poleSide !== b.poleSide) return false;
  return a.points.every((p, i) => {
    const q = b.points[i]!;
    return p === q || (Object.is(p.lon, q.lon) && Object.is(p.lat, q.lat));
  });
}

/** 記録の輪 `ring` を、その頂点の座標 `points` で {@link circlingFlaws} に掛ける。一周の輪でなければ undefined。 */
export function circlingRingFlaws(ring: Ring, points: readonly WorldCoordinate[]): RingFlaws | undefined {
  return ring.circlingSide === undefined ? undefined : circlingFlaws(circlingRing(points, ring.circlingSide));
}

/**
 * 一周の輪の傷の数。一周しなければ undefined。
 *
 * 1 周分だけを見ると、入り江が端の外へ出て隣の周の海岸線と交わる形を見落とす。続けて並べる周を 1 つ増やしたときに
 * 増えた交差を数えると、自分の周の中の交差と、隣の周との交差が 1 度ずつ入る。
 */
export function circlingFlaws(circling: CirclingRing): RingFlaws | undefined {
  if (!isReadableRing(circling)) return undefined;
  const oneTurn = circlingCoast(circling, { first: 0, last: 0 });
  let west = Infinity;
  let east = -Infinity;
  for (const { lon } of oneTurn) {
    west = Math.min(west, lon);
    east = Math.max(east, lon);
  }
  const turns = Math.ceil((east - west) / 360) + 1;
  const crossingsIn = (count: number): number =>
    ringSelfCrossingCount(quantizeRing(developedRing(circling, { first: 0, last: count - 1 })));
  return {
    // 最後の点から最初の点へ閉じる辺は 1 周先へ渡るので、長さ 0 にはならない。
    zeroLength: ringZeroLengthEdgeCount(oneTurn),
    collinear: 0,
    crossings: crossingsIn(turns) - crossingsIn(turns - 1),
  };
}
