// 所属変更の、外から使うもの。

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
