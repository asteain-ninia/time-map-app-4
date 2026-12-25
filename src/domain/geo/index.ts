// U04 測地モジュールの公開バレル。外部の測地ライブラリを使わない domain 層の純粋関数で構成される。
// 距離・長さ・面積は平面地図上ではなく惑星上で計測する。
// 惑星は注入された赤道長と扁平率による回転楕円体であり、扁平率 0 のときは球になる（FR-05 / FR-14 /
// FR-19 / FR-20 / FR-109、B325）。日付変更線（±360°）の処理は ./longitude から共有する。

export {
  type GeoParams,
  type GeoBody,
  createGeoParams,
  deriveBody,
} from './geo-params';

export {
  wrapLonDeg,
  shortestLonDeltaDeg,
  unwrapLonSequence,
  unwrapClosedLonSequence,
} from './longitude';

export {
  DISTANCE_MEASURE,
  type DistanceMeasure,
  equirectangularDistanceKm,
  greatCircleDistanceKm,
  lineLengthKm,
  ringAreaKm2,
  polygonAreaKm2,
  shapeAreaKm2,
  multiPolygonAreaKm2,
} from './geodesy';

// U05: 日付変更線をまたぐリングの連続化、逆正規化、および ±360° の周回複製を提供する。
// 経度の日付変更線をまたぐリングの扱いをここだけで決める（技術方針 R3、FR-07 / FR-12）。
export {
  LONGITUDE_PERIOD,
  type WrapReplica,
  normalizeCoordinate,
  storedCoordinate,
  storedCoordinateOnBranchOf,
  samePointAcrossSeam,
  samePointKey,
  isRepresentativeRing,
  unwrapRing,
  unwrapRingClosed,
  rewrapRing,
  maxAdjacentLonGap,
  worldWrapReplicas,
  rewrapReplicas,
  ringsShareVertexAcrossSeam,
  anchorLonToRef,
  wholeTurnsOver,
  unwrapRingAnchored,
  ringLonExtentCenter,
  referenceLonForMultiPolygon,
  referenceLonForPair,
  alignMultiPolygon,
  replicateAcrossSeam,
  type LonFrame,
  commonLonFrame,
  placeInLonFrame,
} from './seam';
