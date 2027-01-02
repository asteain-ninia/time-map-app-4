// テストの入力に使う、頂点と矩形の輪。どちらも座標の検証は本体の生成関数に任せる。継ぎ目の +180 や
// 一格子の前後を試す値を変えないよう、経度を折り返したり丸めたりしない。
import { createCoordinate } from '../domain/coordinate';
import type { GeoRing } from '../domain/geometry/index';
import { asVertexId } from '../domain/ids';
import { createVertex, type Vertex } from '../domain/vertex';

/** 指定された番号と座標の頂点を作る。 */
export const vertexAt = (id: string, lon: number, lat: number): Vertex =>
  createVertex(asVertexId(id), createCoordinate(lon, lat));

/** 西・南・東・北の端を渡した矩形の輪。南西から東回り。 */
export function rectangleRing(w: number, s: number, e: number, n: number): GeoRing {
  return [createCoordinate(w, s), createCoordinate(e, s), createCoordinate(e, n), createCoordinate(w, n)];
}
