import { useCallback, useEffect, useRef, type MutableRefObject, type RefObject } from 'react';
import { useStore } from 'zustand';
import { setConsistencyProcessGate } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { isEditingCommand } from '../shell';
import type { CommandRegistry } from '../shell/commands';
import type { StatusMessageStore } from '../shell/status-message';
import { APP_STRINGS } from '../shell/strings';
import type { createSessionStore } from '../state/store';

export function useDocumentLoadGuard(
  store: ReturnType<typeof createSessionStore<DomainRoot>>,
  registry: CommandRegistry,
  statusMessageStore: StatusMessageStore,
  loadStartedRef: RefObject<() => void>,
): {
  readonly onLoadActivity: (active: boolean) => void;
  readonly dragCancelledByLoadRef: MutableRefObject<boolean>;
} {
  // 読み込みでステータスバーが消えるため、反映後に中止を知らせる。
  const dragCancelledByLoadRef = useRef(false);
  const loadStartNonceRef = useRef(0);
  const onLoadActivity = useCallback(
    (active: boolean): void => {
      const nonce = store.getState().projectLoadNonce;
      if (active) {
        loadStartNonceRef.current = nonce;
        loadStartedRef.current?.();
        return;
      }
      // 中止か失敗なら反映は無いので、反映の後に出す文は要らない。
      if (nonce !== loadStartNonceRef.current) return;
      dragCancelledByLoadRef.current = false;
      // もう断っていないので、断りの文を残さない。
      if (statusMessageStore.get()?.text === APP_STRINGS.editRefusedDuringLoad) statusMessageStore.clear();
    },
    [store, statusMessageStore],
  );
  // 読み込み中に断った操作を状態行に出す。確定の経路には、記録の後で成功の文を出すものがあるので、
  // 同じ処理が終わってから上書きする。
  useEffect(
    () =>
      store.getState().addLoadRefusalListener(() => {
        queueMicrotask(() => {
          if (store.getState().documentLoadActive) {
            statusMessageStore.notice(APP_STRINGS.editRefusedDuringLoad);
          }
        });
      }),
    [store, statusMessageStore],
  );
  useEffect(
    () =>
      registry.setDispatchGate((id) => isEditingCommand(id) && store.getState().refuseEditDuringLoad()),
    [registry, store],
  );
  useEffect(
    () =>
      setConsistencyProcessGate(() =>
        store.getState().refuseEditDuringLoad() ? APP_STRINGS.editRefusedDuringLoad : null,
      ),
    [store],
  );
  const dragLoadNonce = useStore(store, (s) => s.projectLoadNonce);
  useEffect(() => {
    if (!dragCancelledByLoadRef.current) return;
    dragCancelledByLoadRef.current = false;
    // 読み込みは状態行を消してから結果を出すので、いま出ている文は同じ読み込みのもの。
    // 上書きせず後ろへ続ける。
    statusMessageStore.noticeAfter(APP_STRINGS.dragCancelledByProject);
  }, [dragLoadNonce, statusMessageStore]);
  return { onLoadActivity, dragCancelledByLoadRef };
}
