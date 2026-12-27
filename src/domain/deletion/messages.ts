// U31 deletion — Japanese user-facing messages (FR-115 / NFR 5.7).
//
// The domain returns a machine-readable {@link DeleteRejectKind}; this module maps
// it to a日本語 notice string. Keeping the message here (constants module, 技術
// 方針 5.5「文言は定数モジュールへ集約」) keeps the verdict logic free of UI prose
// while still letting the判定 service surface BOTH a machine code AND a message
// (教訓 5.26).

import { DELETE_REJECT, type DeleteRejectKind } from './eligibility';

/** Confirmation-dialog title for the "地物を削除" action (FR-85). */
export const MSG_DELETE_CONFIRM_TITLE = '地物の削除';

/** Confirmation-dialog body (FR-85): the action records one undo unit. */
export const MSG_DELETE_CONFIRM_BODY =
  'この地物を削除します。下位領域を失う集約地物も同時に削除されます。よろしいですか？';

/**
 * 削除の判定を **警告として**読ませる文（司令塔の決定 (7)）。
 *
 * 所有者の裁定は「削除＝掃除して消す」（方針 (あ)）なので、`judgeDeletion` の
 * 「再編不能」は **実行を止める理由ではない**。それなのに影響の板が
 * 「この地物は削除できません」と出していたため、押せるボタンの隣に「できません」が
 * 並ぶという読みにくい画面になっていた（バグ狩り #10）。止めない判定は
 * 「消せますが、…」と言い切る。
 */
const CAUTION_MESSAGES: Readonly<Record<DeleteRejectKind, string>> = {
  [DELETE_REJECT.NotFound]: '削除対象の地物が見つかりません。',
  [DELETE_REJECT.ReorganizationImpossible]:
    '削除できますが、階層の整合性が崩れます。削除後の上位領域の形が、下位領域の和と一致しなくなります。',
};

export function deleteCautionMessage(reason: DeleteRejectKind): string {
  return CAUTION_MESSAGES[reason];
}
