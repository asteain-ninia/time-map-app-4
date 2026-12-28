// B260: 和を取る前にすべての面を同じ経度の範囲に揃える。片（領土とその穴）はまとめて移動する。一周する
// 集まりでは複製を含む和を計算し、1周分の土地を検算する。切断した形は計算専用であり、記録には戻さない。
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { alignMultiPolygon, commonLonFrame, placeInLonFrame, replicateAcrossSeam } from '../geo/index';
import { countLongEdgesInMultiPolygon, restoreDroppedPoints, subdivideLongEdges } from '../geo/long-edge';
import { intersection, isOk, quantizeScalar, settledUnion, union, type BooleanOpResult, type GeoMultiPolygon, type GeoPolygon } from '../geometry/index';
import { areasMatchWithinRounding, netLonLatArea, sameLandAcrossSeam } from './subtract-across-seam';

export type PeriodicUnion =
  | {
      readonly kind: 'ok';
      readonly area: GeoMultiPolygon;
      /**
       * 失敗した和の演算を組み直したか（{@link rebuiltUnion}）。元の辺から 1 目盛りに満たない幅だけずれた頂点が
       * 増えることがある。
       */
      readonly rebuilt?: true;
    }
  | { readonly kind: 'rejected' | 'unrepresentable' };

/** U06の空の面との和は全片を1回で揃える。途中の交点を格子へ丸めていく逐次の和にしない。 */
function fullUnion(pieces: readonly GeoPolygon[]) {
  const ordered = pieces.map(poly => ({ poly, key: JSON.stringify(poly) })).sort((a,b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  return union([], ordered.map(p => p.poly));
}

/**
 * {@link fullUnion} が失敗した面を、2 つずつ座標の目盛りの整数で組み直して和を取る（B935）。針のような面が隣の面の
 * 角や辺にほぼ接するときに使う。面積と元の頂点の検算は `settledUnion` が 1 回ごとに行う。
 */
function rebuiltUnion(pieces: readonly GeoPolygon[]): BooleanOpResult {
  let out: BooleanOpResult = settledUnion([], pieces.slice(0, 1));
  for (const piece of pieces.slice(1)) {
    if (!isOk(out)) break;
    out = settledUnion(out.result, [piece]);
  }
  return out;
}

function lonExtent(poly: GeoPolygon): { west: number; east: number } {
  let west = Infinity, east = -Infinity;
  for (const c of poly[0] ?? []) { west = Math.min(west, c.lon); east = Math.max(east, c.lon); }
  return { west, east };
}

/** 演算結果から真ん中の1周だけを取り出す。緯度方向には元の土地を切らない。 */
function windowOf(area: GeoMultiPolygon): GeoMultiPolygon {
  let south = 90, north = -90;
  for (const poly of area) for (const c of poly[0] ?? []) { south = Math.min(south, c.lat); north = Math.max(north, c.lat); }
  if (north <= south) return [];
  return [[[createCoordinate(-180, south), createCoordinate(180, south), createCoordinate(180, north), createCoordinate(-180, north)]]];
}
function perimeter(area: GeoMultiPolygon): number {
  let total = 0;
  for (const poly of area) for (const ring of poly) for (let i=0; i<ring.length; i++) {
    const a=ring[i]!, b=ring[(i+1)%ring.length]!;
    total += Math.hypot(a.lon-b.lon,a.lat-b.lat);
  }
  return total;
}

/** 計算の和と、戻す形の土地が同じで、写しを余分に残していないこと。 */
function matchesWindow(area: GeoMultiPolygon, reference: GeoMultiPolygon, window: GeoMultiPolygon): boolean {
  const actualUnion = fullUnion(replicateAcrossSeam(area));
  if (!isOk(actualUnion)) return false;
  const actual = intersection(actualUnion.result, window);
  if (!isOk(actual)) return false;
  return areasMatchWithinRounding(netLonLatArea(area), netLonLatArea(reference), perimeter(area) + perimeter(reference)) &&
    sameLandAcrossSeam(subdivideLongEdges(actual.result), subdivideLongEdges(reference));
}

/**
 * 記録を作るための和では、元の頂点を戻した**切っていない輪**だけを返す。
 * 計算用の和（直轄領を作るために引く形）では、一周するときだけ真ん中の窓を使う。
 * 一周する帯など、どの片も1つの輪として取り出せないときは記録を作らない。
 */
export function periodicUnion(areas: readonly GeoMultiPolygon[], keepPoints: readonly WorldCoordinate[], purpose: 'record' | 'calculation'): PeriodicUnion {
  const frame = commonLonFrame(areas);
  const placed = placeInLonFrame(areas, frame);
  const direct = fullUnion(placed.flat());
  const joined = isOk(direct) || purpose === 'calculation' ? direct : rebuiltUnion(placed.flat());
  if (!isOk(joined)) return { kind: 'rejected' };
  const mark = joined === direct ? {} : { rebuilt: true as const };
  if (!frame.wraps) {
    const result = restoreDroppedPoints(joined.result, keepPoints);
    return { kind: 'ok', area: purpose === 'calculation' ? subdivideLongEdges(result) : result, ...mark };
  }
  const window = windowOf(joined.result);
  const cut = intersection(joined.result, window);
  if (!isOk(cut)) return { kind: 'rejected' };
  if (purpose === 'calculation') return { kind: 'ok', area: subdivideLongEdges(cut.result) };
  // 各片を途中で切らず、中央の1周に外周の範囲の中央がある写しだけを採用する。
  const central = joined.result.filter(poly => {
    const {west,east} = lonExtent(poly);
    const center = quantizeScalar((west+east)/2);
    return center >= -180 && center < 180;
  });
  const restored = restoreDroppedPoints(central, keepPoints);
  if (countLongEdgesInMultiPolygon(restored) > 0) return { kind: 'unrepresentable' };
  // 穴の中の飛び地も、外周と同じ周へ置く（単一の整列処理）。
  const result = alignMultiPolygon(restored, frame.ref);
  if (!matchesWindow(result, cut.result, window)) return { kind: 'unrepresentable' };
  return { kind: 'ok', area: result, ...mark };
}
