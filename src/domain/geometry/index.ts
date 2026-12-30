// U06 の公開バレル。幾何述語、座標の量子化、および `polygon-clipping` への唯一の窓口となる集合演算
// ラッパーを公開する（仕様 §目的）。上位のコードはここからインポートする。この境界は U06 が管理するため、`polygon-clipping` を直接インポートしてはならない。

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
  differenceWithClipBoundary,
  differenceWithCollapsedTrimTriangle,
  intersection,
  settledDifference,
  settledIntersection,
  settledUnion,
  multiPolygonFromRing,
} from './boolean-ops';

export { isSliverPolygon } from './sliver';
