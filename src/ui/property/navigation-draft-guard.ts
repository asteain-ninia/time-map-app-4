import type { Calendar } from '../../domain/time/calendar';
import type { StoreApi } from 'zustand/vanilla';
import type { DomainRoot } from '../consistency-context';
import { featureByIdAt } from '../live-lookup';
import { deferredIntentStillCurrent } from '../shell/deferred-intent';
import { readPausedChange } from '../shell/project-drawing';
import type { NavigationDraftGate, ReplaceNavigationTime, SessionStore } from '../state/store';
import { resolveGoverningSeries } from '../time/governing-series';
import type { PropertyDraftStatusStore } from './draft-status';
import { selectedPropertyTarget } from './live-selection-target';

/** 道具を捨てる承認の後、年や選択を実際に動かす直前の右欄確認。 */
export function navigationDraftGuard(
  store: StoreApi<SessionStore<DomainRoot>>,
  draftStatus: PropertyDraftStatusStore,
  calendar: Calendar,
  onChanged: () => void,
): NavigationDraftGate {
  // 別の移動が確認中に来ても、承認されていない次の操作を通さない。
  let waiting: object | null = null;
  let replaceWaitingTime: ReplaceNavigationTime | undefined;
  const isWaiting = (): boolean => {
    if (waiting === null) return false;
    if (draftStatus.readDiscardConfirm() !== null || draftStatus.readReplacementDraft() === waiting) return true;
    waiting = null;
    replaceWaitingTime = undefined;
    return false;
  };
  const ask: NavigationDraftGate['ask'] = ({ time, selection, anchorRow }, commit, onKept, replaceTime) => {
    // 重なりの解決中は板が操作を覆う。先に頼まれた移動が後から届いた場合は、止めずに
    // 計算の古い結果を破棄する既存の監視（B490）へ届かせる。
    if (readPausedChange(store) !== null) return false;
    const probe = draftStatus.readSettingsDraftProbe();
    if (probe === null) return false;
    const before = store.getState();
    const target = selectedPropertyTarget({ ...before, currentTime: time, selection });
    if (target === probe.featureId) {
      const feature = featureByIdAt(before.domain, time, target) ?? null;
      const series = resolveGoverningSeries(before.domain, target, time, calendar)?.series ??
        before.domain.histories.find((h) => h.featureId === target)?.series ?? null;
      if (!probe.wouldLose(feature, series, time, anchorRow)) return false;
    }
    const current = (): boolean => {
      const live = store.getState();
      if (!deferredIntentStillCurrent(before, live, onChanged, calendar)) return false;
      if (live.selection !== before.selection || live.ledger !== before.ledger ||
          live.activeTool !== before.activeTool || live.mode !== before.mode ||
          draftStatus.readReplacementDraft() !== probe.revision) {
        onChanged();
        return false;
      }
      return true;
    };
    const release = (): void => {
      if (waiting !== probe.revision) return;
      waiting = null;
      replaceWaitingTime = undefined;
    };
    waiting = probe.revision;
    replaceWaitingTime = replaceTime;
    const asked = draftStatus.askBeforeChange(probe.featureId, () => {
      release();
      if (!current()) return false;
      commit();
      return true;
    }, { keepInPlace: true, keepDraftIfRefused: true, onKept: () => { release(); onKept?.(); } });
    if (!asked) release();
    return asked;
  };
  return {
    waiting: isWaiting,
    ask,
    replaceTime: (...args) => { if (isWaiting()) replaceWaitingTime?.(...args); },
  };
}
