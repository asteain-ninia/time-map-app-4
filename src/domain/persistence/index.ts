// U14 — persistence public barrel: schema (Zod) + derived types, the parse
// boundary (R8), serialize/deserialize round-trip, load-time consistency checks
// (FR-106), and the auto-repair framework. Domain layer: pure, framework-free.
//
// read (deserialize) / write (serialize) / validation (schema + consistency) and
// the round-trip are exported together so they move as ONE change unit (教訓5.31).

// --- schema + derived types (FR-103 / FR-104 / FR-116) ----------------------
export {
  SCHEMA_VERSION,
  // FR-98 詳細文書: the ONE size bound shared by the schema (READ) and the
  // document editor's save guard (WRITE⊆READ — see schema.ts doc comment).
  MAX_DETAIL_DOCUMENT_LENGTH,
  coordinateSchema,
  vertexSchema,
  basicAttributesSchema,
  colorInfoSchema,
  territoryRingSchema,
  holeRingSchema,
  ringSchema,
  shapeSchema,
  pointFeatureSchema,
  lineFeatureSchema,
  leafFeatureSchema,
  aggregateFeatureSchema,
  featureSchema,
  timePointSchema,
  anchorSnapshotSchema,
  anchorSchema,
  anchorEntrySchema,
  featureHistorySchema,
  projectSettingsSchema,
  appSettingsSchema,
  settingsSchema,
  equirectangularMetaSchema,
  baseMapReferenceSchema,
  manifestV1Schema,
  manifestSchema,
  type PersistedCoordinate,
  type PersistedVertex,
  type PersistedBasicAttributes,
  type PersistedColorInfo,
  type PersistedRing,
  type PersistedShape,
  type PersistedFeature,
  type PersistedTimePoint,
  type PersistedAnchorSnapshot,
  type PersistedAnchor,
  type PersistedAnchorEntry,
  type PersistedFeatureHistory,
  type PersistedProjectSettings,
  type PersistedAppSettings,
  type PersistedSettings,
  uiProjectSettingsSchema,
  uiSettingsSchema,
  type PersistedUiProjectSettings,
  type PersistedUiSettings,
  type PersistedBundle,
  savedBundleSchema,
  type PersistedEquirectangularMeta,
  type PersistedBaseMapReference,
  type ManifestV1,
  type Manifest,
} from './schema';

// --- parse boundary (R8 / FR-104) -------------------------------------------
export {
  PARSE_OUTCOME,
  type ParseOutcomeKind,
  type ParseIssue,
  type ParseResult,
  MSG_VERSION_MISSING,
  MSG_VERSION_INCOMPATIBLE,
  MSG_INVALID,
  parseManifest,
  isParsed,
} from './boundary';

// --- serialize / round-trip (教訓5.20 / 5.31) -------------------------------
//
// `deserialize` is DELIBERATELY NOT re-exported here (受け入れ基準8 / R8). The
// deserializer trusts its argument is an already-validated `Manifest`; exposing
// it through the barrel would let an outside consumer write
// `import { deserialize } from '@/domain/persistence'` and smuggle unvalidated
// `unknown` into the domain WITHOUT passing the Zod parse boundary — a hole the
// `no-restricted-imports` rule could not see when the path is the barrel. The
// ONLY public entry for external input is `parseManifest` (the Zod boundary);
// `deserialize` stays persistence-internal (its round-trip test imports it from
// `./serialize` directly, which is exempt as a persistence-module file).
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

// --- consistency checks (FR-106) --------------------------------------------
export {
  INCONSISTENCY,
  NEVER_EXISTS_DETAIL,
  HIERARCHY_DETAIL_POINT_LINE_PARENT,
  FORBIDDEN_SHARED_VERTEX_DETAIL,
  UNSHARED_SEAM_DETAIL,
  type InconsistencyKind,
  type Inconsistency,
  type ConsistencyReport,
  checkConsistency,
  checkRepairConsistency,
  detectRecordsOutsideOwnSeries,
  detectUnsharedSeamInconsistencies,
  detectUnsharedSeamInconsistencySteps,
  detectBrokenTerritoryRings,
  detectTerritoryRingNotices,
  detectWorldCirclingRings,
} from './consistency';

// --- auto-repair framework (FR-106) -----------------------------------------
export {
  REPAIR_OPTION,
  type RepairOptionId,
  type RepairOption,
  repairOptionsFor,
  overlapDropTarget,
  repairOptionsInContext,
  type RepairOptionsInContext,
  KEEP_REPAIR_OPTIONS,
  KEEP_LEAF_WITH_CHILDREN_NOTE,
  leafWithChildrenCannotSettle,
  applyRepair,
  applyRepairWithReport,
  AUTO_APPLY_REPAIR_OPTIONS,
  autoRepairOnLoad,
  type AutoRepairOnLoad,
} from './repair';
