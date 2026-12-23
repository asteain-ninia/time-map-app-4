import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { SessionStore } from '../state/store';

type IntentState<S> = Pick<SessionStore<S>, 'currentTime' | 'projectLoadNonce' | 'undoRedoNonce' | 'domain'
  | 'refuseEditDuringLoad'>;

/**
 * 確認に答えるまでの間に、待っている操作の前提が変わっていないか。
 *
 * 確認はどれも画面全体を覆い、鍵盤も持つので、待つ間に利用者が選択・道具・入力を変えることは無い。
 * 変わりうるのは利用者の操作を経ないものだけで、それをここで見る。
 * - 確認の前に始まっていた読み込みが終わって、書類が替わる（読み込みの最中も断る）。
 * - 確認の前に始まっていた確定処理が終わって、記録が替わる。
 * - 年が替わる。時間軸のつまみを押したまま打鍵で確認を開いて動かす形が考えられる（実機では
 *   確かめていない）。年に依る操作は、どの道で年が動いても古い年のまま確定しない。
 *
 * 選択を外すだけの操作は年に依らない（`calendar` を渡さない）。年が動いたことで断ると、答えが
 * 合わないまま確認が開き直り、2 回目で入力だけが捨てられて選択が残る（B431）。
 */
export function deferredIntentStillCurrent<S>(
  before: IntentState<S>,
  live: IntentState<S>,
  onChanged: () => void,
  calendar?: Calendar,
): boolean {
  if (live.refuseEditDuringLoad()) return false;
  if (before.projectLoadNonce === live.projectLoadNonce &&
      before.domain === live.domain && before.undoRedoNonce === live.undoRedoNonce &&
      (calendar === undefined || compare(before.currentTime, live.currentTime, calendar) === 0)) return true;
  onChanged();
  return false;
}
