import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { SessionStore } from '../state/store';

type IntentState<S> = Pick<SessionStore<S>, 'currentTime' | 'projectLoadNonce' | 'undoRedoNonce' | 'domain'
  | 'refuseEditDuringLoad'>;

/**
 * 確認に答えるまでの間に、待っている操作の前提が変わっていないか。
 *
 * 確認の間は利用者が選択や入力を変えられないので、見るのは、先に始まっていた読み込みや確定が
 * 終わった場合と、年が変わった場合。
 *
 * 選択を外すだけの操作は年に依らないので `calendar` を渡さない。渡すと、年が動いただけで断られ、
 * 確認が開き直る。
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

/** 影響の確認を開いた後、元に戻す・やり直すが行われた場合だけ、古い承認を断る。 */
export function undoRedoIntentStillCurrent<S>(
  before: IntentState<S>, live: IntentState<S>, onChanged: () => void, calendar?: Calendar,
): boolean {
  return before.undoRedoNonce === live.undoRedoNonce || deferredIntentStillCurrent(before, live, onChanged, calendar);
}
