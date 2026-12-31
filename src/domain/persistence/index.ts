// 保存・読み込み・検査・修復の公開窓口。

export {
  SCHEMA_VERSION,
  manifestSchema,
  type Manifest,
} from './schema';

export {
  PARSE_OUTCOME,
  type ParseResult,
  parseManifest,
  isParsed,
} from './boundary';

// `deserialize` は、わざと公開しない。検査していない値を渡せてしまうためである。外から来た値の
// 入口は `parseManifest` だけにする。
export {
  type ProjectSettings,
  type UiSettings,
  type BaseMapReference,
  type FeatureHistory,
  type DomainProject,
  serialize,
  manifestToProject,
  projectsEqual,
} from './serialize';

export {
  INCONSISTENCY,
  NEVER_EXISTS_DETAIL,
  HIERARCHY_DETAIL_POINT_LINE_PARENT,
  FORBIDDEN_SHARED_VERTEX_DETAIL,
  UNSHARED_SEAM_DETAIL,
  type Inconsistency,
  type ConsistencyReport,
  checkConsistency,
  checkRepairConsistency,
  detectRecordsOutsideOwnSeries,
  detectUnsharedSeamInconsistencies,
  detectUnsharedSeamInconsistencySteps,
  detectBrokenTerritoryRings,
  detectLineZeroLengthEdges,
  detectTerritoryRingNotices,
  detectWorldCirclingRings,
} from './consistency';

export {
  REPAIR_OPTION,
  type RepairOptionId,
  type RepairOption,
  repairOptionsFor,
  overlapDropTarget,
  repairOptionsInContext,
  isLeafWithChildren,
  LEAF_DEFAULT,
  type LeafDefault,
  KEEP_REPAIR_OPTIONS,
  KEEP_LEAF_WITH_CHILDREN_NOTE,
  leafWithChildrenCannotSettle,
  applyRepair,
  applyRepairWithReport,
  autoRepairOnLoad,
} from './repair';
