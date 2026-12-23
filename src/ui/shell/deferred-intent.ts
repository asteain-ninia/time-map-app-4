import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';
import { compare } from '../../domain/time/normalized';
import type { SessionStore } from '../state/store';

type IntentState<S> = Pick<SessionStore<S>, 'currentTime' | 'selection' | 'mode' | 'projectLoadNonce'
  | 'undoRedoNonce' | 'activeTool' | 'domain' | 'refuseEditDuringLoad'>;

type IntentPolicy =
  | { readonly kind: 'lock' }
  | { readonly kind: 'deselect'; readonly onChanged: () => void }
  | { readonly kind: 'edit' | 'anchor' | 'property-command'; readonly calendar: Calendar; readonly onChanged: () => void };

/** 確認を開いた時点と同じ時点にいるか。 */
export function sameDeferredIntentTime(requestedAt: TimePoint, live: TimePoint, calendar: Calendar): boolean {
  return compare(requestedAt, live, calendar) === 0;
}

/** 待っている操作を、確認を開いたときとは別の状況で確定させない。 */
export function deferredIntentStillCurrent<S>(
  before: IntentState<S>,
  live: IntentState<S>,
  policy: IntentPolicy,
): boolean {
  const sameDocument = before.projectLoadNonce === live.projectLoadNonce;
  const sameMode = before.mode === live.mode;
  const sameTool = sameMode && before.activeTool === live.activeTool;
  // 鍵は図面の編集ではない。読み込みの断りも、時点・選択・記録の照合も加えない（B414）。
  if (policy.kind === 'lock') return sameDocument && sameTool;
  if (live.refuseEditDuringLoad()) return false;
  const a = before.selection;
  const b = live.selection;
  const sameHistory = before.domain === live.domain && before.undoRedoNonce === live.undoRedoNonce;
  const sameTarget = (): boolean =>
    a.activeFeature === b.activeFeature && a.vertexOwner === b.vertexOwner && a.transient === b.transient &&
    a.vertexIds.size === b.vertexIds.size && [...a.vertexIds].every((id) => b.vertexIds.has(id));
  // 選択解除は時点に依らない。確認を開いている間に年を動かしても、書類・道具・記録・選択が
  // 同じなら、捨てるという答えをそのまま受ける（B431。時点の移動で断ると、答えが合わない
  // まま確認が開き直り、2 回目で入力だけが捨てられて選択が残っていた）。
  if (policy.kind === 'deselect') {
    if (sameDocument && sameTool && sameHistory && sameTarget()) return true;
    policy.onChanged();
    return false;
  }
  const sameTime = sameDeferredIntentTime(before.currentTime, live.currentTime, policy.calendar);
  // 素性の入力を捨ててから走る用意済みの命令は、道具の持ち替えだけを許す（B400）。
  // 選択は中身で比べる。同じ地物の押し直しで新しい値が作られても、変わっていないと読む（B425）。
  // 錨は道具の持ち替えや別の記録の編集を許し、対象の可否は確定の直前に調べ直す。
  if (sameDocument && sameTime && (
    policy.kind === 'property-command' ? sameMode && sameHistory && sameTarget() :
      policy.kind === 'anchor' ? a.activeFeature === b.activeFeature :
        sameTool && sameHistory && sameTarget()
  )) return true;
  policy.onChanged();
  return false;
}
