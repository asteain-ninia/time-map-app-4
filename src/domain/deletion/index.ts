// 地物の削除の、外から使うもの。

export {
  DELETE_REJECT,
  DELETE_VERDICT,
} from './eligibility';

export {
  type DeletionImpact,
  describeDeletionImpact,
} from './impact';

export {
  REMAINING_SIDE,
  type RemainingSide,
  type DeletionCascade,
  deletionCascadeBetween,
} from './cascade';

export { deleteFeatureFromHistories } from './bundle';

export {
  MSG_DELETE_CONFIRM_TITLE,
  MSG_DELETE_CONFIRM_BODY,
  deleteCautionMessage,
} from './messages';

export {
  DELETE_TARGET_KIND,
  type DeleteTarget,
} from './target';
