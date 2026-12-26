// 右サイドバーに未確定の変更がある地物が、これから当てる記録では見ている年に存在しなくなるとき、記録を変える前に
// 捨ててよいかを聞く口（B555・B655）。元に戻す・やり直す・結合・所属変更が、当てる直前に呼ぶ。後で聞くと、戻る先の
// 地物がもう居ないので、入力を捨てるしかなくなる。

import type { FeatureId } from '../../domain/ids';
import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';
import type { DomainRoot } from '../consistency-context';
import { featureByIdAt } from '../live-lookup';
import { deferredIntentStillCurrent } from '../shell/deferred-intent';
import type { StatusMessageStore } from '../shell/status-message';
import type { createSessionStore } from '../state/store';

import type { PropertyDraftStatusStore } from './draft-status';
import { PROPERTY_STRINGS } from './messages';

/** `root` では `at` に居る地物 `owner` が、`after` では居なくなるか。 */
export function vanishesAt(root: DomainRoot, after: DomainRoot, owner: FeatureId, at: TimePoint): boolean {
  return featureByIdAt(root, at, owner) !== undefined && featureByIdAt(after, at, owner) === undefined;
}

/**
 * `after` を当てると入力している地物が居なくなるなら、確認を出して真を返す。`commit` は、入力を捨てると答えたときに
 * 1 回だけ走り、記録したかを返す（偽なら入力を残す）。居なくならないなら何もせず偽を返すので、呼び手がそのまま続ける。
 * `onKept` は、入力を残して `commit` を走らせないと決まったときに呼ぶ。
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
    if (owner === null || !vanishesAt(before.domain, after, owner, before.currentTime)) return false;
    return propertyDraftStatus.askBeforeChange(owner, commit, {
      keepDraftIfRefused: true,
      onKept,
      validateBeforeDiscard: () => {
        let changed = false;
        const current = deferredIntentStillCurrent(before, store.getState(), () => { changed = true; }, calendar);
        if (!current) onKept?.();
        if (changed) statusMessageStore.failure(PROPERTY_STRINGS.draftDiscardChangedContext);
        return current;
      },
    });
  };
}
