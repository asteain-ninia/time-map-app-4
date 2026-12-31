// ウィンドウを閉じる前の確認を、メインプロセスからの問い合わせにつなぐ hook。返り値は、
// `FileOpsController` が確認処理を登録するためのインターフェース。

import { useCallback, useEffect, useRef, type RefObject } from 'react';
import type { DomainRoot } from '../consistency-context';
import type { AppSettingsSync } from '../settings/app-settings-sync';
import type { createSessionStore } from '../state/store';
import { closeVerdictWithoutGuard, wireWindowCloseBridge, type WindowCloseHook } from './index';

export function useWindowCloseGuard(
  store: ReturnType<typeof createSessionStore<DomainRoot>>,
  appSettingsSyncRef: RefObject<AppSettingsSync | null>,
): WindowCloseHook {
  // `FileOpsController` が登録した確認の処理。
  const quitGuardRef = useRef<(() => Promise<boolean>) | null>(null);
  const registerWindowClose: WindowCloseHook = useCallback((runGuard) => {
    quitGuardRef.current = runGuard;
    return () => {
      quitGuardRef.current = null;
    };
  }, []);

  // メインプロセスの問い合わせに答える。メインプロセスは、真のときだけ閉じる（`close-guard.ts`）。
  //
  // 描画の例外で `FileOpsController` が外れると、確認の処理が無くなる。そのときは、未保存の変更が
  // 無ければ閉じ、あれば閉じない（{@link closeVerdictWithoutGuard}）。
  useEffect(
    () =>
      wireWindowCloseBridge(
        globalThis,
        () =>
          quitGuardRef.current ??
          ((): Promise<boolean> =>
            Promise.resolve(closeVerdictWithoutGuard(store.getState().projectDirty))),
        () => appSettingsSyncRef.current?.flushPendingWrites(),
      ),
    [store],
  );

  return registerWindowClose;
}
