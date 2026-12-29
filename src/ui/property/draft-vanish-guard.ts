// 右サイドバーに未確定の変更がある地物が、これから適用する記録では表示中の年に存在しなくなるとき、記録を変更する
// 前に破棄してよいかを確認する関数（B555・B655）。元に戻す・やり直す・結合・所属変更の処理が、適用する直前に呼ぶ。
// B1118: 時間軸の範囲が変更される場合も、設定の保存と同じ判定で入力先を確認する。
// 後で確認すると、戻る先の地物がもう存在しないため、入力を破棄するしかなくなる。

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

/** `root` では `at` に居る地物 `owner` が、`after` では居なくなるか。 */
export function vanishesAt(root: DomainRoot, after: DomainRoot, owner: FeatureId, at: TimePoint): boolean {
  return featureByIdAt(root, at, owner) !== undefined && featureByIdAt(after, at, owner) === undefined;
}

/** 設定の適用で補正される年と、その年の記録を用いて、入力中の対象が変わるかを読む。
 * 設定の［保存］と、その設定を元に戻す・やり直す手で同じ判定を使う。 */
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
 * `after` を適用すると入力中の地物が存在しなくなるか、時間軸の範囲補正で対象が変わるなら、確認を表示して真を返す。`commit` は、入力を
 * 破棄すると選択されたときに 1 回だけ実行され、記録したかどうかを返す（偽なら入力を残す）。
 * 入力が失われないなら何もせず偽を返すので、呼び出し元がそのまま処理を続ける。`onKept` は、入力を残して
 * `commit` を実行しないと決まったときに呼ぶ。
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
