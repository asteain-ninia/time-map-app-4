// 距離・長さ・面積の計算の公開口。

export {
  wrapLonDeg,
  shortestLonDeltaDeg,
} from './longitude';

// 日付変更線をまたぐ輪の扱い。
export {
  LONGITUDE_PERIOD,
  storedCoordinate,
  unwrapRing,
  unwrapRingClosed,
  anchorLonToRef,
  wholeTurnsOver,
  unwrapRingAnchored,
  ringLonExtentCenter,
  referenceLonForMultiPolygon,
  referenceLonForPair,
  alignMultiPolygon,
  replicateAcrossSeam,
  commonLonFrame,
  placeInLonFrame,
} from './seam';
