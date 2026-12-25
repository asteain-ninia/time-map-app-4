// U31 deletion — public barrel.
//
// 面情報の削除を、参照整合性を壊さない単一操作として組み立てる pure domain logic:
//   - 全部の年からの削除（対象の記録を落とす・全部の年の参照を外す・どの年にも存在しなくなった集約地物を
//     記録ごと落とす, FR-41 / bundle.ts),
//   - 削除可否の事前判定 (全錨横断・双方向参照列挙・再編許容, FR-41 / eligibility.ts),
//   - 消す前の影響の数え上げ (impact.ts・cascade.ts),
//   - 日本語拒否文言 (FR-115, messages.ts).
// All framework-free (技術方針 2.13); single-run under Vitest (NFR 5.8).

export {
  DELETE_REJECT,
  type DeleteRejectKind,
  DELETE_VERDICT,
  type DeleteVerdict,
  type AnchorReferences,
  referencesInAnchor,
  hasReferencesInAnchor,
  judgeDeletion,
  isDeletable,
} from './eligibility';

export {
  type DeletionImpact,
  describeDeletionImpact,
  directChildCountAt,
} from './impact';

export {
  REMAINING_SIDE,
  type RemainingSide,
  type PartlyRemovedAggregate,
  type DeletionCascade,
  deletionCascadeBetween,
} from './cascade';

export {
  type StartSlice,
  type HistoryDeletionOutcome,
  existingSlicesAtStarts,
  deleteFeatureFromHistories,
} from './bundle';

export {
  MSG_DELETE_CONFIRM_TITLE,
  MSG_DELETE_CONFIRM_BODY,
  deleteRejectMessage,
  deleteCautionMessage,
} from './messages';

export {
  DELETE_TARGET_KIND,
  type DeleteTarget,
} from './target';
