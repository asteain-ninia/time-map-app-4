// 保存が拒否されたときと、途中で予期しない例外が発生したときの文。右サイドバーの保存と、一覧での
// 編集で使う。

import { rejectionOfThrow } from '../rejection-of-throw';

import { PROPERTY_STRINGS } from './messages';

/** `EditDispatch.dispatchEdit` が保存を断るときに投げる。`message` は画面にそのまま出す。 */
export class EditRefusedError extends Error {}

/** 保存が投げたものを、画面に出す文にする。断りでない例外は、内部の誤りの文にする。 */
export function saveFailureText(error: unknown): string {
  const reason = error instanceof EditRefusedError ? error.message : rejectionOfThrow(error).message;
  return `${PROPERTY_STRINGS.saveFailedPrefix}${reason}`;
}
