// 素性の保存が拒否されたときや、保存の途中で想定外の例外が発生したときに画面へ表示する文言
// （B632）。右サイドバーの保存と地物一覧のその場編集で、同じ定義を共通して使う（教訓 5.44）。

import { rejectionOfThrow } from '../rejection-of-throw';

import { PROPERTY_STRINGS } from './messages';

/** `EditDispatch.dispatchEdit` が保存を断るときに投げる。`message` は画面にそのまま出す文。 */
export class EditRefusedError extends Error {}

/** 保存の口が投げたものを、画面に出す文にする。断りでない例外は、内部の誤りの文にする。 */
export function saveFailureText(error: unknown): string {
  const reason = error instanceof EditRefusedError ? error.message : rejectionOfThrow(error).message;
  return `${PROPERTY_STRINGS.saveFailedPrefix}${reason}`;
}
