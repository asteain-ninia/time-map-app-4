// 右サイドバーのボタンから始める編集（ほかの錨から項目を写す・輪郭の変換と反転）の、確定の手順と、
// 入力を捨てる確認の順。

import type { Dispatch, SetStateAction } from 'react';

import { PROCESS_STATUS, type EditProposal, type ProcessResult } from '../../domain/consistency/index';
import type { FeatureId } from '../../domain/ids';
import type { Calendar } from '../../domain/time/calendar';
import type { RecordCommit } from '../commit-ports';
import type { LiveConsistencyBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import type { StartEditProcess } from '../EditProcessHost';
import { rejectionOfThrow } from '../rejection-of-throw';
import { deferredIntentStillCurrent } from '../shell/deferred-intent';
import { readProjectDrawing } from '../shell/project-drawing';
import type { StatusMessageStore } from '../shell/status-message';
import { DEFERRED_INTENT_CHANGED } from '../shell/strings';
import type { createSessionStore } from '../state/store';
import { captureCurrentFor, editConflictPending, type ConflictPending } from '../useConflictHandlers';
import { discardFollowUp, type PropertyDraftStatusStore } from './draft-status';

type Store = ReturnType<typeof createSessionStore<DomainRoot>>;

export interface SidebarEditDeps {
  readonly store: Store;
  readonly calendar: Calendar;
  readonly statusMessageStore: StatusMessageStore;
  readonly propertyDraftStatus: PropertyDraftStatusStore;
  readonly recordCommit: RecordCommit;
  readonly startEditProcess: StartEditProcess;
  readonly setConflictState: Dispatch<SetStateAction<ConflictPending | null>>;
}

export interface SidebarEdit<Snapshot> {
  readonly binding: LiveConsistencyBinding<Snapshot>;
  readonly proposal: EditProposal<Snapshot>;
  /** 確定の結果の文。 */
  readonly done: string;
  /** 重なりの解決を通って確定したとき、解決の文の前に置く文。 */
  readonly doneSentence: string;
  /** 入力を破棄してよいと答えたときに渡される。記録した後に呼ぶ（右サイドバーの入力を捨てる）。 */
  readonly discard?: (() => void) | undefined;
}

/** 1 つの提案を確定まで進める。戻り値は、この呼び出しの中で記録まで済んだか。 */
export function confirmSidebarEdit<Snapshot>(deps: SidebarEditDeps, edit: SidebarEdit<Snapshot>): boolean {
  const { store, statusMessageStore, recordCommit, startEditProcess, setConflictState } = deps;
  const { binding, proposal, discard } = edit;
  const { featureId, anchorTime } = proposal;
  const root = store.getState().domain;
  const settle = (result: ProcessResult<DomainRoot>): boolean => {
    if (result.status === PROCESS_STATUS.Rejected) {
      statusMessageStore.failure(result.message);
      return false;
    }
    if (result.status === PROCESS_STATUS.ConflictsPending) {
      setConflictState({
        ...editConflictPending({
          pending: result,
          applyResolutionsWithProgress: binding.applyResolutionsWithProgressFor(proposal),
          captureCurrent: captureCurrentFor(store),
          anchorTime,
          featureId,
          resolvedNote: () => edit.doneSentence,
        }),
        ...discardFollowUp(discard),
      });
      return false;
    }
    const gone = recordCommit(result, { featureId }, anchorTime);
    if (store.getState().domain === root) return false;
    statusMessageStore.success(edit.done);
    if (gone !== '') statusMessageStore.noticeAfter(gone);
    discard?.();
    return true;
  };
  let recorded = false;
  try {
    startEditProcess(binding, proposal, (result) => {
      if (result !== undefined) recorded = settle(result);
    });
  } catch (err) {
    statusMessageStore.failure(rejectionOfThrow(err).message);
  }
  return recorded;
}

/**
 * 描いている途中の形と、右サイドバーの未確定の変更を捨ててよいかを順に確認してから、`run` を
 * 1 回呼ぶ。`before` は操作を始めたときの状態。確認の間に記録や時点が変わっていれば、
 * 理由を出してやめる。
 */
export function runAfterDrafts(
  deps: SidebarEditDeps,
  before: ReturnType<Store['getState']>,
  featureId: FeatureId,
  run: (discard?: () => void) => boolean,
): void {
  const { store, calendar, statusMessageStore, propertyDraftStatus } = deps;
  const validate = (): boolean =>
    deferredIntentStillCurrent(before, store.getState(), () => statusMessageStore.failure(DEFERRED_INTENT_CHANGED), calendar);
  const askProperty = (): void => {
    if (!validate()) return;
    const asked = propertyDraftStatus.askBeforeChange(
      propertyDraftStatus.get() ?? featureId, run, { keepDraftIfRefused: true, validateBeforeDiscard: validate },
    );
    if (!asked) run();
  };
  if (readProjectDrawing(store) === null) askProperty();
  else before.runAfterDraftSettled(askProperty, true, 'action');
}
