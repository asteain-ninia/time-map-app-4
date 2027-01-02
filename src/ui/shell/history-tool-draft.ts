// 履歴を適用する前だけ、ツールの名前などの入力と、失われる対象を照合する。
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { StoreApi } from 'zustand/vanilla';
import type { Calendar } from '../../domain/time/calendar';
import type { FeatureId } from '../../domain/ids';
import type { DomainRoot } from '../consistency-context';
import { featureByIdAt } from '../live-lookup';
import type { SessionStore } from '../state/store';
import type { ToolId } from '../state/session';
import type { StatusMessageStore } from './status-message';
import { PROPERTY_STRINGS } from '../property/messages';
import { deferredIntentStillCurrent } from './deferred-intent';

export interface HistoryToolInput {
  readonly tool: ToolId;
  readonly targets: readonly FeatureId[];
  readonly held: string;
  /** 確認を待つ間に、同じ入力を保持しているかを照合する。 */
  readonly revision: string | object;
}

const readers = new WeakMap<object, Set<() => HistoryToolInput | null>>();

/** 道具のダイアログが開いている間だけ、変更した入力を報告する。 */
export function useHistoryToolInput(store: object | undefined, read: () => HistoryToolInput | null): void {
  const latest = useRef(read);
  latest.current = read;
  useLayoutEffect(() => {
    if (store === undefined) return;
    const members = readers.get(store) ?? new Set<() => HistoryToolInput | null>();
    readers.set(store, members);
    const current = () => latest.current();
    members.add(current);
    return () => { members.delete(current); };
  }, [store]);
}

export function readHistoryToolInput(store: object, tool: ToolId | null): HistoryToolInput | null {
  for (const read of readers.get(store) ?? []) {
    const draft = read();
    if (draft !== null && draft.tool === tool) return draft;
  }
  return null;
}

type Store = StoreApi<SessionStore<DomainRoot>>;
export type AskBeforeHistoryToolInputVanishes = (after: DomainRoot, proceed: () => void) => boolean;
interface PendingHistoryToolInput {
  readonly held: string;
  readonly proceed: () => void;
}
function sameInput(a: HistoryToolInput, b: HistoryToolInput | null): boolean {
  return b !== null && a.tool === b.tool && a.revision === b.revision &&
    a.targets.length === b.targets.length && a.targets.every((id, index) => id === b.targets[index]);
}

/** 「続ける」のときに履歴を適用せず、右サイドバーの確認が必要な場合もツールの入力を確定まで残す。 */
export function useHistoryToolDraftGuard(
  store: Store, calendar: Calendar, status: StatusMessageStore,
  read: () => HistoryToolInput | null,
) {
  const [pending, setPending] = useState<PendingHistoryToolInput | null>(null);
  const pendingRef = useRef<PendingHistoryToolInput | null>(null);
  const reset = useCallback(() => {
    pendingRef.current = null;
    setPending(null);
  }, []);
  const ask: AskBeforeHistoryToolInputVanishes = useCallback((after, proceed) => {
    if (pendingRef.current !== null) return true;
    const before = store.getState();
    const draft = read();
    if (draft === null || draft.tool !== before.activeTool || !draft.targets.some((id) =>
      featureByIdAt(before.domain, before.currentTime, id) !== undefined &&
      featureByIdAt(after, before.currentTime, id) === undefined)) return false;
    const request: PendingHistoryToolInput = {
      held: draft.held,
      proceed: () => {
        const changed = () => status.failure(PROPERTY_STRINGS.draftDiscardChangedContext);
        const live = store.getState();
        if (!deferredIntentStillCurrent(before, live, changed, calendar)) return;
        if (live.activeTool !== draft.tool || !sameInput(draft, read())) {
          changed();
          return;
        }
        // 実際の履歴を適用したあと、元のツールの対象消失処理で欄を閉じる。
        proceed();
      },
    };
    pendingRef.current = request;
    setPending(request);
    return true;
  }, [store, calendar, status, read]);
  const discard = useCallback(() => {
    const request = pendingRef.current;
    reset();
    request?.proceed();
  }, [reset]);
  // 読み込みで新しい文書が反映されたら古い承認を閉じる。
  useLayoutEffect(() => store.subscribe((s, prev) => {
    if (s.projectLoadNonce !== prev.projectLoadNonce && pendingRef.current !== null) reset();
  }), [store, reset]);
  return { ask, pending, keep: reset, discard };
}
