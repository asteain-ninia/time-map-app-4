// Public barrel for the U04 geodesy module (domain layer, pure, no external
// geodesy library). Distance / length / area measured on the planet — the
// ellipsoid of revolution given by the injected equator length + flattening (a
// sphere when the flattening is 0) — never on the flat map (FR-05 / FR-14 /
// FR-19 / FR-20 / FR-109, B325). World-seam (±360°) handling is shared from
// ./longitude.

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

// U05: periodic-seam ring continuation, inverse normalization and ±360°
// world-wrap replication — the single source of truth for treating rings across
// the longitude seam (tech policy R3, FR-07 / FR-12).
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
