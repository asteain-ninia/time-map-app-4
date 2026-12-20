import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { SessionStore } from '../state/store';

type IntentState<S> = Pick<SessionStore<S>, 'currentTime' | 'selection' | 'mode' | 'projectLoadNonce'
  | 'undoRedoNonce' | 'activeTool' | 'domain' | 'refuseEditDuringLoad'>;

/** 待っている操作を、確認を開いたときとは別の状況で確定させない。 */
export function deferredIntentStillCurrent<S>(
  before: IntentState<S>,
  live: IntentState<S>,
  calendar: Calendar,
  onChanged: () => void,
  /** 錨の作成は別の記録の編集を許し、対象の可否を確定の直前に調べ直す。 */
  recheckAnchorTarget = false,
): boolean {
  if (live.refuseEditDuringLoad()) return false;
  const a = before.selection;
  const b = live.selection;
  if (
    before.projectLoadNonce === live.projectLoadNonce &&
    before.mode === live.mode &&
    before.activeTool === live.activeTool &&
    compare(before.currentTime, live.currentTime, calendar) === 0 &&
    a.activeFeature === b.activeFeature &&
    (recheckAnchorTarget || (before.domain === live.domain && before.undoRedoNonce === live.undoRedoNonce &&
      a.vertexOwner === b.vertexOwner && a.transient === b.transient &&
      a.vertexIds.size === b.vertexIds.size && [...a.vertexIds].every((id) => b.vertexIds.has(id))))
  ) return true;
  onChanged();
  return false;
}
