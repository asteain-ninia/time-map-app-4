// 記録された形（輪と頂点の番号）を、世界を一周する輪郭を含めて測る。面積・内外・輪の傷・土地の重なり。
//
// 普通の輪だけの形は `hierarchy/resolve-shape.ts` の `resolveLeafShape` が平らな多角形へ直す。一周の輪を持つ形は
// 平らな多角形では書けないので、そちらは断り、ここの関数が種類と極の側ごと読む（技術方針 §6.27）。

import type { WorldCoordinate } from '../coordinate';
import { ringAreaKm2 } from '../geo/geodesy';
import type { GeoParams } from '../geo/geo-params';
import { BOOLEAN_OP } from '../geometry/boolean-ops';
import { ringSelfCrossingCount, ringZeroLengthEdgeCount } from '../geometry/predicates';
import { QUANTIZE_SCALE, quantizeRing } from '../geometry/quantize';
import { ringCoordinates, type RingFlaws } from '../geometry/ring-flaws';
import { leafShapePieces } from '../hierarchy/resolve-shape';
import { RING_KIND, type Ring, type Shape } from '../ring';
import type { VertexStore } from '../vertex';
import { combineWorldAreas } from './world-area-ops';
import {
  circlingCoast,
  circlingRing,
  developedRing,
  isReadableRing,
  worldAreaDeg2,
  worldAreaKm2,
  worldRingOf,
  type CirclingRing,
  type WorldArea,
  type WorldPiece,
} from './world-ring';

type VertexLookup = (vertexId: Ring['vertexIds'][number]) => WorldCoordinate | undefined;

/** 輪 1 本の面積（km²）。引けない頂点は飛ばす。残った点が面を囲まなければ 0。 */
function recordedRingAreaKm2(ring: Ring, resolve: VertexLookup, geoParams: GeoParams): number {
  const points = ring.vertexIds.map(resolve).filter((c): c is WorldCoordinate => c !== undefined);
  if (ring.circlingSide === undefined) return ringAreaKm2(points, geoParams);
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

/** 記録された形を、輪の種類と極の側を保ったまま計算の面に直す。頂点か穴の親が引けなければ undefined。 */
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
  return out;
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

/**
 * 2 つの土地の重なりの広さ（地図の平面の上の度の 2 乗）。座標の丸めだけでできる細い重なりは 0 と読む。
 * 読めない輪があるか計算できなければ undefined。
 */
export function worldOverlapDeg2(a: WorldArea, b: WorldArea): number | undefined {
  const overlap = combineWorldAreas(BOOLEAN_OP.Intersection, a, b);
  if (!overlap.ok) return undefined;
  let perimeter = 0;
  for (const { outer, holes } of overlap.area) {
    for (const ring of [outer, ...holes].map((r) => developedRing(r))) {
      ring.forEach((p, i) => {
        const q = ring[(i + 1) % ring.length]!;
        perimeter += Math.hypot(q.lon - p.lon, q.lat - p.lat);
      });
    }
  }
  const area = worldAreaDeg2(overlap.area);
  return area <= perimeter / QUANTIZE_SCALE ? 0 : area;
}
