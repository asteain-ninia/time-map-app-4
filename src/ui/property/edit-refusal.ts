// 素性の保存を断ったとき・保存の途中で想定外の例外が出たときに、画面へ出す文（B632）。
// 右サイドバーの保存と、地物一覧のその場編集が、同じ 1 本を使う（教訓 5.44）。

import { rejectionOfThrow } from '../rejection-of-throw';

import { PROPERTY_STRINGS } from './messages';

/** `EditDispatch.dispatchEdit` が保存を断るときに投げる。`message` は画面にそのまま出す文。 */
export class EditRefusedError extends Error {}

/** 保存の口が投げたものを、画面に出す文にする。断りでない例外は、内部の誤りの文にする。 */
export function saveFailureText(error: unknown): string {
  const reason = error instanceof EditRefusedError ? error.message : rejectionOfThrow(error).message;
  return `${PROPERTY_STRINGS.saveFailedPrefix}${reason}`;
}
