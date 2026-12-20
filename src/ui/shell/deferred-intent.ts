import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { SessionStore } from '../state/store';

type IntentState<S> = Pick<SessionStore<S>, 'currentTime' | 'selection' | 'mode' | 'projectLoadNonce'
  | 'undoRedoNonce' | 'activeTool' | 'domain' | 'refuseEditDuringLoad'>;

type IntentPolicy =
  | { readonly kind: 'lock' }
  | { readonly kind: 'edit' | 'anchor'; readonly calendar: Calendar; readonly onChanged: () => void };

/** 待っている操作を、確認を開いたときとは別の状況で確定させない。 */
export function deferredIntentStillCurrent<S>(
  before: IntentState<S>,
  live: IntentState<S>,
  policy: IntentPolicy,
): boolean {
  const sameDocument = before.projectLoadNonce === live.projectLoadNonce;
  const sameTool = before.mode === live.mode && before.activeTool === live.activeTool;
  // 鍵は図面の編集ではない。読み込みの断りも、時点・選択・記録の照合も加えない（B414）。
  if (policy.kind === 'lock') return sameDocument && sameTool;
  if (live.refuseEditDuringLoad()) return false;
  const a = before.selection;
  const b = live.selection;
  // 錨は道具の持ち替えや別の記録の編集を許し、対象の可否は確定の直前に調べ直す。
  if (
    sameDocument &&
    compare(before.currentTime, live.currentTime, policy.calendar) === 0 &&
    a.activeFeature === b.activeFeature &&
    (policy.kind === 'anchor' || (sameTool &&
      before.domain === live.domain && before.undoRedoNonce === live.undoRedoNonce &&
      a.vertexOwner === b.vertexOwner && a.transient === b.transient &&
      a.vertexIds.size === b.vertexIds.size && [...a.vertexIds].every((id) => b.vertexIds.has(id))))
  ) return true;
  policy.onChanged();
  return false;
}
