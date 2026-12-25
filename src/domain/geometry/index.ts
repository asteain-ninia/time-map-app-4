// U06 public barrel — geometric predicates, coordinate quantization, and the
// boolean-op wrappers that are the single sanctioned window to `polygon-clipping`
// (spec §目的). Upper units import from here (or the domain barrel); they MUST
// NOT import `polygon-clipping` directly — this unit owns that boundary.

export {
  type GeoRing,
  type GeoPolygon,
  type GeoMultiPolygon,
  EMPTY_MULTI_POLYGON,
  isMultiPolygonEmpty,
  countRings,
} from './types';

export {
  QUANTIZE_SCALE,
  quantizeScalar,
  quantizeCoordinate,
  quantizedEqual,
  quantizeRing,
  quantizePolygon,
  quantizeMultiPolygon,
} from './quantize';

export {
  POINT_LOCATION,
  type PointLocation,
  pointInPolygon,
  locatePointInMultiPolygon,
  isPointStrictlyInside,
  SEGMENT_RELATION,
  type SegmentRelation,
  type SegmentIntersection,
  segmentsIntersect,
  ringSelfIntersects,
  ringIsCollinear,
  ringHasNoArea,
  ringSelfCrossingCount,
  ringHasZeroLengthEdge,
  ringZeroLengthEdgeCount,
} from './predicates';

export {
  type CellBox,
  type CellPolygon,
  type CellRing,
  cellBoxesTouch,
  landsOverlap,
  RING_CONTAINMENT,
  ringContainment,
  ringLiesWithinRing,
  ringStrictlyContains,
  shiftCellBox,
  shiftCellRing,
  toCellRing,
} from './ring-relation';

export {
  INVARIANT_VIOLATION,
  type InvariantViolationKind,
  type InvariantViolation,
  checkMultiPolygonInvariants,
  isMultiPolygonValid,
} from './invariants';

export {
  BOOLEAN_OP,
  type BooleanOp,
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
  multiPolygonFromRing,
  multiPolygonFromPolygon,
} from './boolean-ops';

export { isSliverPolygon } from './sliver';

export { insertBoundaryVertices } from './insert-boundary-vertices';
