// U28 — 所属変更フロー (割譲/連邦化/独立/帰属/直轄化/自治化/解体・単一フロー) の
// public barrel。純粋ドメインロジック (domain 層, 技術方針 2.13): 新上位領域の決定
// (判別共用体)、許可候補算出 + 確定前検証 (同一述語, 教訓 5.26)、編集案の組み立てと
// 確定後整合性再検証 (U08 委譲)、単一アンドゥ単位の
// コマンド (FR-94)。Electron/React/Canvas に非依存。

export {
  PARENT_DECISION,
  CREATE_TERMINAL,
  type ParentDecision,
  parentExisting,
  parentNone,
  parentCreateWithTerminal,
} from './decision';

export {
  isLegalNewParent,
  destinationCandidateFeatures,
  featuresWithDestination,
} from './candidates';

export {
  AFFILIATION_STATUS,
  type AffiliationProposal,
  type AffiliationRejected,
  buildAffiliationProposalForTargets,
} from './proposal';

export {
  aggregatesAbsentAfterMove,
  gainingParentId,
  type DirectDomainPreview,
  previewDirectDomain,
  reusedDirectDomainName,
} from './preview';

export {
  MOVED_TARGET_DROP,
  type MovedTargetPlan,
  detachesAny,
  planMovedTargets,
} from './moved-targets';

export {
  affiliationRejectMessage,
  msgAffiliationAlreadyTop,
  msgAffiliationAlreadyUnder,
} from './messages';
