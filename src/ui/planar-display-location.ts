// 極を1点で記録した輪では、描画用の平らな形で穴が外周から出ることがある。
// 塗りは同じパスに全ての輪を入れた偶奇規則なので、この場合の当たり判定も偶奇で数える。
// 記録された土地や普通の輪の内外判定は変えない。
import type { WorldCoordinate } from '../domain/coordinate';
import { locatePointInMultiPolygon, pointInPolygon, POINT_LOCATION, type PointLocation } from '../domain/geometry/predicates';
import type { GeoMultiPolygon } from '../domain/geometry/types';
import { lodLevelForZoom, lodToleranceDeg, simplifyRing } from '../render/feature-layer';

const singlePole = new WeakMap<GeoMultiPolygon, boolean>();

function hasSinglePole(shape: GeoMultiPolygon): boolean {
  const known = singlePole.get(shape);
  if (known !== undefined) return known;
  const found = shape.some((piece) => piece.some((ring) => {
    let north = 0, south = 0;
    for (const { lat } of ring) {
      if (lat === 90) north += 1;
      else if (lat === -90) south += 1;
    }
    return north === 1 || south === 1;
  }));
  singlePole.set(shape, found);
  return found;
}

// 現在の倍率で使う輪の控え。表示と同じ間引きを使い、普通の面の処理や元の配列は変えない。
const drawnShapes = new WeakMap<GeoMultiPolygon, Map<number, GeoMultiPolygon>>();
function shapeAtZoom(shape: GeoMultiPolygon, zoom: number | undefined): GeoMultiPolygon {
  if (zoom === undefined) return shape;
  const tolerance = lodToleranceDeg(lodLevelForZoom(zoom));
  if (tolerance === 0) return shape;
  let byTolerance = drawnShapes.get(shape);
  if (byTolerance === undefined) {
    byTolerance = new Map();
    drawnShapes.set(shape, byTolerance);
  }
  let drawn = byTolerance.get(tolerance);
  if (drawn === undefined) {
    drawn = shape.map((piece) => piece.map((ring) => simplifyRing(ring, tolerance)));
    byTolerance.set(tolerance, drawn);
  }
  return drawn;
}

/** 1周分の描画用の平らな形について、点が塗りの内側・外側・境のどれかを調べる。
 * 倍率がない末端の検索は、間引かない形のまま調べる。
 */
export function locateInPlanarDisplay(point: WorldCoordinate, shape: GeoMultiPolygon, zoom?: number): PointLocation {
  if (!hasSinglePole(shape)) return locatePointInMultiPolygon(point, shape);
  let inside = false;
  for (const piece of shapeAtZoom(shape, zoom)) for (const ring of piece) {
    if (ring.length < 3) continue;
    const at = pointInPolygon(point, [ring]);
    if (at === POINT_LOCATION.Boundary) return at;
    if (at === POINT_LOCATION.Inside) inside = !inside;
  }
  return inside ? POINT_LOCATION.Inside : POINT_LOCATION.Outside;
}
