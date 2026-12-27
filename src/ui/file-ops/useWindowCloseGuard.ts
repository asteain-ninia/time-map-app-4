// ウィンドウを閉じる前の確認（FR-107）を、メインプロセスからの問い合わせへつなぐ hook。返り値は、
// FileOpsController が確認処理を登録するためのインターフェース。

import { useCallback, useEffect, useRef, type RefObject } from 'react';
import type { DomainRoot } from '../consistency-context';
import type { AppSettingsSync } from '../settings/app-settings-sync';
import type { createSessionStore } from '../state/store';
import { closeVerdictWithoutGuard, wireWindowCloseBridge, type WindowCloseHook } from './index';

export function useWindowCloseGuard(
  store: ReturnType<typeof createSessionStore<DomainRoot>>,
  appSettingsSyncRef: RefObject<AppSettingsSync | null>,
): WindowCloseHook {
  // Window-close interception (FR-107 終了確認ガード): the controller registers the
  // quit guard; the host stores it so the shell-side close event can await it.
  const quitGuardRef = useRef<(() => Promise<boolean>) | null>(null);
  const registerWindowClose: WindowCloseHook = useCallback((runGuard) => {
    quitGuardRef.current = runGuard;
    return () => {
      quitGuardRef.current = null;
    };
  }, []);

  // FR-107 ROOT FIX (教訓 5.7 合成ルートの結線漏れ) — the runner registered above used
  // to sit in this ref with NO caller: main had no `window.on('close')` bridge, so
  // × / Alt+F4 / タスクバー / OS シャットダウン closed the window with the unsaved
  // warning fully bypassed (残 HIGH). Subscribe to main's close enquiry (U15
  // `timeMapApi.onCloseRequest`) and answer with THIS guard's verdict; main
  // preventDefaults the close and re-closes only on `true` (close-guard.ts).
  // The bridge reads the ref LIVE on every request (no stale capture) and is
  // fail-closed (未登録 / 例外 / 非 boolean → 閉じない). It is a no-op without the
  // preload bridge (vitest / jsdom), so component tests are unaffected.
  //
  // FALLBACK (ブリック回避, fail-closed は保ったまま): the controller lives INSIDE the
  // ErrorBoundary, so a caught render error unmounts it and leaves NO runner — with a
  // bare fail-closed answer the window would then be permanently unclosable. When no
  // runner is registered we answer from the SAME single dirty basis the guard itself
  // reads (store.projectDirty): clean ⇒ allow (there is nothing to protect, so this is
  // never a data-losing decision), dirty ⇒ refuse (unchanged fail-closed contract).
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
