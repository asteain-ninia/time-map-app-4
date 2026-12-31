// 極を1点で記録した輪では、描画用の平らな形で穴が外周から出ることがある。
// 塗りは同じパスに全ての輪を入れた偶奇規則なので、その片が当たる所の判定も偶奇で数える。
// 離れた普通の片の判断や記録された土地は変えない。
import { samePointKey } from '../domain/geo/seam';
import type { WorldCoordinate } from '../domain/coordinate';
import { locatePointInMultiPolygon, pointInPolygon, POINT_LOCATION, type PointLocation } from '../domain/geometry/predicates';
import type { GeoMultiPolygon, GeoPolygon } from '../domain/geometry/types';
import { lodLevelForZoom, lodToleranceDeg, simplifyRing } from '../render/feature-layer';

interface Pieces {
  readonly polar: GeoMultiPolygon;
  readonly ordinary: GeoMultiPolygon;
}
const splitCache = new WeakMap<GeoMultiPolygon, Pieces>();

function piecesOf(shape: GeoMultiPolygon): Pieces {
  const known = splitCache.get(shape);
  if (known !== undefined) return known;
  const polar: GeoPolygon[] = [];
  const ordinary: GeoPolygon[] = [];
  for (const piece of shape) {
    const single = piece.some((ring) => {
      const north = new Set<string>(), south = new Set<string>();
      for (const p of ring) {
        if (p.lat === 90) north.add(samePointKey(p));
        else if (p.lat === -90) south.add(samePointKey(p));
      }
      return north.size === 1 || south.size === 1;
    });
    (single ? polar : ordinary).push(piece);
  }
  const split = { polar, ordinary };
  splitCache.set(shape, split);
  return split;
}

// 現在の倍率で使う輪の控え。表示と同じ間引きを使い、元の配列は変えない。
const drawnPieces = new WeakMap<GeoPolygon, Map<number, GeoPolygon>>();
function pieceAtZoom(piece: GeoPolygon, zoom: number | undefined): GeoPolygon {
  if (zoom === undefined) return piece;
  const tolerance = lodToleranceDeg(lodLevelForZoom(zoom));
  if (tolerance === 0) return piece;
  let byTolerance = drawnPieces.get(piece);
  if (byTolerance === undefined) {
    byTolerance = new Map();
    drawnPieces.set(piece, byTolerance);
  }
  let drawn = byTolerance.get(tolerance);
  if (drawn === undefined) {
    drawn = piece.map((ring) => simplifyRing(ring, tolerance));
    byTolerance.set(tolerance, drawn);
  }
  return drawn;
}

function evenOddLocation(point: WorldCoordinate, pieces: GeoMultiPolygon, zoom?: number): PointLocation {
  let inside = false;
  for (const piece of pieces) for (const ring of pieceAtZoom(piece, zoom)) {
    if (ring.length < 3) continue;
    const at = pointInPolygon(point, [ring]);
    if (at === POINT_LOCATION.Boundary) return at;
    if (at === POINT_LOCATION.Inside) inside = !inside;
  }
  return inside ? POINT_LOCATION.Inside : POINT_LOCATION.Outside;
}

/** 1周分の描画用の平らな形について、点が塗りの内側・外側・境のどれかを調べる。
 * 倍率がない末端の検索は、間引かない形のまま調べる。
 */
export function locateInPlanarDisplay(point: WorldCoordinate, shape: GeoMultiPolygon, zoom?: number): PointLocation {
  const { polar, ordinary } = piecesOf(shape);
  if (polar.length === 0) return locatePointInMultiPolygon(point, shape);
  // 別の片に孤立した極があっても、普通の片だけに当たる所は従来の判断を保つ。
  // 極の片と別の片が重なって描かれる所は、全輪を一緒に塗る偶奇規則で決める。
  if (polar.some((piece) => evenOddLocation(point, [piece]) !== POINT_LOCATION.Outside ||
      evenOddLocation(point, [piece], zoom) !== POINT_LOCATION.Outside)) {
    return evenOddLocation(point, shape, zoom);
  }
  return locatePointInMultiPolygon(point, ordinary);
}
