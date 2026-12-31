// 右サイドバーのプロパティと詳細パネルの、外から使うもの。

export { PropertyPanel } from './PropertyPanel';
export { PropertyDraftStatusStore } from './draft-status';
export { DetailPanels } from './DetailPanels';

export type {
  FeatureLookup,
  AnchorSeriesLookup,
  EditDispatch,
  PropertyEditValues,
  AnchorIntervalEditDispatch,
  IntervalCommitHandlers,
  AnchorDeleteDescription,
  AnchorIntervalEditIntent,
  ImmediateIntervalIntent,
  IntervalBoundaryIntent,
  IntervalRejectReason,
  PropertySaveStep,
  GoverningAnchorSeries,
} from './contracts';
export { ANCHOR_INTERVAL_OP, RESTORE_PARENT_CHOICE } from './contracts';

export {
  valuesFromFeature,
  isNoOpEdit,
  buildEditIntent,
  propertyValuesEqual,
  featureWithEditValues,
  rebasePropertyValues,
} from './edit-intent';
export { sameTimePoint } from './interval-draft';

export {
  EDIT_PLAN_STRINGS,
  decideEditPlan,
  editTimeOf,
} from './edit-plan';

export {
  buildChangeStartIntent,
  buildSetEndIntent,
  buildEndHereIntent,
  END_HERE_DISABLE_REASON,
  buildDeleteAnchorIntent,
  endHereTargetOf,
  anchorDeleteRefusalMessage,
  intervalRejectionMessage,
  refusesSavingTogether,
} from './interval-edit';

export { PROPERTY_STRINGS } from './messages';

export {
  type DeleteImpactView,
  buildDeleteImpactView,
  summarizeNames,
} from './delete-impact';
// 集約地物を終わらせる前の影響の文。
export {
  type EndHereImpactView,
  buildEndHereImpactView,
  cascadedDoneStatus,
  cascadedImpactsOf,
  cascadedImpactLines,
  cascadedImpactsFrom,
  intervalDoneStatus,
} from './end-here-impact';
// 歴史の錨を消す前の確認の中身と、開始年の欄を開く要求。
export { anchorDeleteImpactView } from './AnchorList';
export { AnchorStartEditStore } from './anchor-start-edit';
