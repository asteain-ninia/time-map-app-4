// 未確定の変更がある地物が、これから当てる記録では見ている年に存在しなくなるとき、記録を変える前に
// 確認する。元に戻す・やり直す・結合・所属変更が、当てる直前に呼ぶ。後から聞くと、
// 戻る先の地物がもう無く、入力を捨てるしかなくなる。
//
// 時間軸の範囲が変わるときも、設定の保存と同じ判定で確認する。

import type { FeatureId } from '../../domain/ids';
import type { Calendar } from '../../domain/time/calendar';
import { timePointYear, type TimePoint } from '../../domain/time/time-point';
import type { DomainRoot } from '../consistency-context';
import { featureByIdAt } from '../live-lookup';
import { clampToRange } from '../timeline/time-display';
import { resolveGoverningSeries } from '../time/governing-series';
import { projectSettingsOfRoot } from '../file-ops/ui-settings-bridge';
import type { ProjectSettings } from '../state/settings';
import { deferredIntentStillCurrent } from '../shell/deferred-intent';
import type { StatusMessageStore } from '../shell/status-message';
import type { createSessionStore } from '../state/store';

import type { PropertyDraftStatusStore, SettingsDraftProbe } from './draft-status';
import { PROPERTY_STRINGS } from './messages';

/** `root` では `at` に存在する地物 `owner` が、`after` では存在しなくなるか。 */
export function vanishesAt(root: DomainRoot, after: DomainRoot, owner: FeatureId, at: TimePoint): boolean {
  return featureByIdAt(root, at, owner) !== undefined && featureByIdAt(after, at, owner) === undefined;
}

/**
 * 設定を適用した後の、範囲に収めた年とその年の記録で、入力の対象が変わるか。設定の［保存］と、その
 * 取り消し・やり直しで使う。
 */
export function settingsDraftWouldLose(
  draft: SettingsDraftProbe | null, after: DomainRoot, settings: ProjectSettings, at: TimePoint, calendar: Calendar,
): boolean {
  if (draft === null) return false;
  const time = clampToRange(at, timePointYear(settings.timelineMinYear), timePointYear(settings.timelineMaxYear), calendar);
  return draft.wouldLose(
    featureByIdAt(after, time, draft.featureId) ?? null,
    resolveGoverningSeries(after, draft.featureId, time, calendar)?.series ??
      after.histories.find((entry) => entry.featureId === draft.featureId)?.series ?? null,
    time,
  );
}

/**
 * `after` を当てると入力が失われるなら、確認を出して真を返す。失われないなら何もせず偽を返し、
 * 呼び手がそのまま続ける。
 *
 * `commit` は、捨てると答えたときに 1 回だけ動き、記録したかを返す。偽なら入力を残す。
 * `onKept` は、入力を残して `commit` を動かさないと決まったときに呼ぶ。
 */
export type AskBeforeDraftOwnerVanishes = (after: DomainRoot, commit: () => boolean, onKept?: () => void) => boolean;

export interface DraftVanishGuardDeps {
  readonly store: ReturnType<typeof createSessionStore<DomainRoot>>;
  readonly propertyDraftStatus: PropertyDraftStatusStore;
  readonly statusMessageStore: StatusMessageStore;
  readonly calendar: Calendar;
}

export function createDraftVanishGuard(deps: DraftVanishGuardDeps): AskBeforeDraftOwnerVanishes {
  const { store, propertyDraftStatus, statusMessageStore, calendar } = deps;
  return (after, commit, onKept) => {
    const before = store.getState();
    const owner = propertyDraftStatus.get();
    if (owner === null) return false;
    const settings = projectSettingsOfRoot(after);
    const rangeChanged = settings.timelineMinYear !== before.projectSettings.timelineMinYear ||
      settings.timelineMaxYear !== before.projectSettings.timelineMaxYear;
    const losesInNewRange = rangeChanged && settingsDraftWouldLose(
      propertyDraftStatus.readSettingsDraftProbe(), after, settings, before.currentTime, calendar,
    );
    if (!losesInNewRange && !vanishesAt(before.domain, after, owner, before.currentTime)) return false;
    const draftRevision = propertyDraftStatus.readReplacementDraft();
    return propertyDraftStatus.askBeforeChange(owner, commit, {
      keepDraftIfRefused: true,
      keepInPlace: losesInNewRange,
      onKept,
      validateBeforeDiscard: () => {
        let changed = false;
        const current = deferredIntentStillCurrent(before, store.getState(), () => { changed = true; }, calendar);
        if (losesInNewRange && propertyDraftStatus.readReplacementDraft() !== draftRevision) changed = true;
        if (!current || changed) onKept?.();
        if (changed) statusMessageStore.failure(PROPERTY_STRINGS.draftDiscardChangedContext);
        return current && !changed;
      },
    });
  };
}
