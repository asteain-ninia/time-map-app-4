// Property-panel UI — public barrel.
//
// U31 owns the "地物を削除" button + confirmation dialog (FR-85). U32 owns the
// property panel itself (FR-83 / FR-97), the anchor list (FR-84 / FR-60),
// the draggable・複数同時 modal detail panels (FR-99), and the
// plain-text 作業メモ section (FR-98). Both share this
// directory; this barrel re-exports both units' public surface.

// --- U32: property panel + anchor views + detail panels + 作業メモ ----------

// Components
export { PropertyPanel } from './PropertyPanel';
export { PropertyDraftStatusStore } from './draft-status';
export { DetailPanels } from './DetailPanels';

// Contracts (the ports U32 consumes)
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

// Pure logic: edit-intent + no-op guard (FR-97 / FR-84, 教訓 5.24 / 5.15)
export {
  valuesFromFeature,
  isNoOpEdit,
  buildEditIntent,
  propertyValuesEqual,
  featureWithEditValues,
  rebasePropertyValues,
} from './edit-intent';
export { sameTimePoint } from './interval-draft';

// Pure logic: 保存の行き先 3 状態（設計書 §D.3 / 増分 2 の中身 2）
export {
  EDIT_PLAN_STRINGS,
  decideEditPlan,
  editTimeOf,
} from './edit-plan';

// Pure logic: 存続期間編集 intent assembly + rejection messaging (HB3-12, 教訓 5.26)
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

// Strings + 種別の日本語表示ラベル (表示層の単一写像, 要件定義書 §4)
export { PROPERTY_STRINGS } from './messages';

// 増分 7: 削除の影響を文にする純関数（設計書 §A.3 / 中身 6）。
export {
  type DeleteImpactView,
  buildDeleteImpactView,
  summarizeNames,
} from './delete-impact';
// 決定 (2): 集約地物を終わらせる前の影響の文。
export {
  type EndHereImpactView,
  buildEndHereImpactView,
  cascadedDoneStatus,
  cascadedImpactsOf,
  cascadedImpactLines,
  cascadedImpactsFrom,
  intervalDoneStatus,
} from './end-here-impact';
// 項目 6: 錨を消す前の板の中身（錨表と時刻レールの右クリックで共有）と、開始年の欄を開く口。
export { anchorDeleteImpactView } from './AnchorList';
export { AnchorStartEditStore } from './anchor-start-edit';
