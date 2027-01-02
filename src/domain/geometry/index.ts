// 幾何の計算の公開口。`polygon-clipping` は直に使わず、ここの関数を使う。

export {
  type GeoRing,
  type GeoPolygon,
  type GeoMultiPolygon,
  EMPTY_MULTI_POLYGON,
  isMultiPolygonEmpty,
} from './types';

export {
  QUANTIZE_SCALE,
  quantizeScalar,
  quantizeCoordinate,
  quantizedEqual,
  quantizeRing,
  quantizeMultiPolygon,
} from './quantize';

export {
  POINT_LOCATION,
  type PointLocation,
  pointInPolygon,
  locatePointInMultiPolygon,
  SEGMENT_RELATION,
  segmentsIntersect,
  ringSelfIntersects,
  ringIsCollinear,
  ringHasNoArea,
  ringHasZeroLengthEdge,
} from './predicates';

export {
  type CellRing,
  cellBoxesTouch,
  landsOverlap,
  RING_CONTAINMENT,
  ringContainment,
  ringStrictlyContains,
  shiftCellBox,
  shiftCellRing,
  toCellRing,
} from './ring-relation';

export {
  INVARIANT_VIOLATION,
  checkMultiPolygonInvariants,
  isMultiPolygonValid,
} from './invariants';

export {
  BOOLEAN_OP_STATUS,
  type BooleanOpResult,
  isOk,
  union,
  cutWithBoundary,
  difference,
  differenceAndIntersection,
  differenceWithClipBoundary,
  differenceWithCollapsedTrimTriangle,
  intersection,
  settledCut,
  settledDifference,
  settledIntersection,
  settledUnion,
  multiPolygonFromRing,
} from './boolean-ops';

export { isSliverPolygon } from './sliver';
