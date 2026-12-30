// 確定を断るときの文。

import { INTERNAL_ERROR_MESSAGE } from '../internal-error-messages';
import type { TimeRejectionReason } from './types';

export const MSG_TIME_VALIDATION_FAILED =
  '歴史の錨の時間整合性に問題があるため、確定できません。錨の順序・期間を確認してください。';

export const MSG_CONSTRAINT_VIOLATION =
  '編集制約に違反しているため、確定できません。形状や階層の整合性を確認してください。';

export const MSG_CONVERGENCE_FAILED =
  '空間的な重なりを規定回数内に解消できませんでした。残す地物を選び直してください。';

export const MSG_INTERNAL_ERROR = INTERNAL_ERROR_MESSAGE;

export function timeRejectionMessage(reason: TimeRejectionReason): string {
  void reason;
  return MSG_TIME_VALIDATION_FAILED;
}
