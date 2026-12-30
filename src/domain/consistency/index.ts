// 確定の手続きの公開窓口。

export {
  CONFLICT_KIND,
  type ConflictTime,
  type Conflict,
  type EditProposal,
  createEditProposal,
  type Resolution,
  type ResolutionRow,
  PROCESS_STATUS,
  REJECTION_KIND,
  type CommittedResult,
  type ConflictsPendingResult,
  type RejectedResult,
  UNTRIMMABLE_CONFLICT_KIND,
  untrimmableConflictOf,
  type ProcessResult,
  type TimeCheckResult,
  type SpatialCheckResult,
  type ProcessProgress,
  type ProcessSteps,
  type ConsistencyPorts,
} from './types';

export {
  DEFAULT_MAX_CONVERGENCE_ROUNDS,
  startProcess,
  startProcessSteps,
  applyResolutionSteps,
  orderByPriority,
} from './orchestrator';
export { finishProcessSteps } from '../finish-steps';

export {
  conflictIdFor,
  conflictFromOverlapPair,
} from './conflict-adapter';

export {
  MSG_TIME_VALIDATION_FAILED,
  MSG_CONSTRAINT_VIOLATION,
  MSG_CONVERGENCE_FAILED,
  MSG_INTERNAL_ERROR,
} from './messages';
