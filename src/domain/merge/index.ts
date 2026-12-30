// 合体（結合）の、外から使うもの。

export { validateMergePreconditions } from './precondition';

export {
  PARENT_DECISION,
  type ParentDecision,
  parentExisting,
  parentNone,
  parentCreateWithTerminal,
  CREATE_TERMINAL,
  PROPERTY_DECISION,
  type PropertyDecision,
  propertyInherit,
  propertyNew,
} from './decision';

export {
  type MergeCandidate,
  type MergeParentCandidate,
  allowedMergeParentCandidates,
  propertyInheritCandidates,
} from './candidates';

export {
  MERGE_STATUS,
  type MergeProposal,
  type MergeRejected,
  buildMergeProposal,
  mergeGainingParentId,
  toMergeEditProposal,
} from './proposal';

export { mergeRejectMessage } from './messages';

export { createNeighbourBorders, type NeighbourBorders } from './neighbour-borders';
