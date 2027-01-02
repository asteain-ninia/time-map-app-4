// 破壊的なファイル操作の排他と、読み込み開始・終了の通知を1か所で扱う。
import { useCallback, useRef } from 'react';
import type { StoreApi } from 'zustand/vanilla';
import type { DomainProject } from '../../domain/persistence/index';
import type { SessionStore } from '../state/store';

export type RunExclusive = <T>(op: () => Promise<T>) => Promise<T | undefined>;

export function useFileOperationLatch(
  store: StoreApi<SessionStore<DomainProject>>,
  onLoadActivity: ((active: boolean) => void) | undefined,
  discardPendingAssets: () => void,
) {
  // 開く・新規・ドラッグ＆ドロップ・終了の確認を、同時に 1 つだけにする印。これらは確認や修復の
  // 画面で答えを待つので、重なると次のことが起きる。
  //
  // - 修復の画面を出している間に別のファイルが開き、後から前のファイルで上書きされる。
  // - 2 つ目の確認が 1 つ目を置き換え、1 つ目の答えが永久に返らない。
  //
  // 印が付いている間に来た操作は、捨てる。自動保存は印を付けないが、付いている間は休む。
  // 保存どうしの順番は `bridge.ts` が守るので、ここでは止めない。止めると、2 つ目の保存が
  // 捨てられる。印は必ず `finally` で外す。
  const opInFlightRef = useRef(false);
  const onLoadActivityRef = useRef(onLoadActivity);
  onLoadActivityRef.current = onLoadActivity;
  const loadActiveRef = useRef(false);
  const loadWaitersRef = useRef<(() => void)[]>([]);
  // 読み込みが終わるまで待つ（B1552）。読み込み中に頼まれた保存は、文書が替わるかどうかが
  // 決まるまで始めない。替われば保存の側が中止し、替わらなければそのまま進む。
  const loadSettled = useCallback(async (): Promise<void> => {
    while (loadActiveRef.current) {
      await new Promise<void>((resolve) => { loadWaitersRef.current.push(resolve); });
    }
  }, []);
  const noteLoadStarted = useCallback((): void => {
    loadActiveRef.current = true;
    store.getState().setDocumentLoadActive(true);
    onLoadActivityRef.current?.(true);
  }, [store]);
  const runExclusive = useCallback(
    async <T,>(op: () => Promise<T>): Promise<T | undefined> => {
      if (opInFlightRef.current) return undefined;
      opInFlightRef.current = true;
      try {
        return await op();
      } finally {
        opInFlightRef.current = false;
        if (loadActiveRef.current) {
          loadActiveRef.current = false;
          store.getState().setDocumentLoadActive(false);
          onLoadActivityRef.current?.(false);
          const waiters = loadWaitersRef.current;
          loadWaitersRef.current = [];
          for (const resolve of waiters) resolve();
        }
        // 確定しなかった読み込みの画像などを、必ずここで破棄する。確定していれば、すでに
        // 空になっている。
        discardPendingAssets();
      }
    },
    [discardPendingAssets, store],
  );

  return { opInFlightRef, noteLoadStarted, loadSettled, runExclusive };
}
