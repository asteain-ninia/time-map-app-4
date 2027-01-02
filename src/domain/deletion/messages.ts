// 地物の削除の文。

import { DELETE_REJECT, type DeleteRejectKind } from './eligibility';

/** 削除の確認の見出し。 */
export const MSG_DELETE_CONFIRM_TITLE = '地物の削除';

/** 削除の確認の本文。 */
export const MSG_DELETE_CONFIRM_BODY =
  'この地物をすべての年から削除します。下位領域がなくなる集約地物も同時に削除されます。よろしいですか？';

/**
 * 削除の判定を、警告として伝える文。階層に無理が出ても削除は止めないので、「削除できません」とは
 * 言わない。
 */
const CAUTION_MESSAGES: Readonly<Record<DeleteRejectKind, string>> = {
  [DELETE_REJECT.NotFound]: '削除対象の地物が見つかりません。',
  [DELETE_REJECT.ReorganizationImpossible]:
    '削除できますが、階層の整合性が崩れます。削除後の上位領域の形が、下位領域を合わせた形と一致しなくなります。',
};

export function deleteCautionMessage(reason: DeleteRejectKind): string {
  return CAUTION_MESSAGES[reason];
}
