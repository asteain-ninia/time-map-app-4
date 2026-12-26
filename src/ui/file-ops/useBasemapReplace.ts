// 背景地図の差し替え（FR-04）で、設定の画面のボタンと FileOpsController をつなぐ hook。

import { useCallback, useRef } from 'react';
import { BasemapStaging } from './basemap-staging';
import type { BasemapReplaceHook } from './index';

export function useBasemapReplace(): {
  readonly basemapStaging: BasemapStaging;
  readonly registerBasemapReplace: BasemapReplaceHook;
  readonly handleRequestBasemapReplace: () => void;
} {
  // FR-04 ベースマップ差し替え結線 — the FileOpsController registers its replace RUNNER
  // here (it owns the retained save bytes + the display push + the IPC api); the
  // settings dialog's差し替えボタン invokes it through `onRequestBasemapReplace`. Held
  // behind a ref so a registration does not re-render (the registerWindowClose
  // pattern, 技術方針 2.3). Null until the controller registers / after unmount
  // (教訓 5.2 全経路で破棄).
  // 選んで設定の［保存］を待っている背景地図の画像と、背景地図の参照ごとのバイトの対応表
  // （バグ狩り 2026-11-08-4 の 1-4）。FileOpsController と設定の確定が共有する 1 つ。
  const basemapStagingRef = useRef<BasemapStaging | null>(null);
  basemapStagingRef.current ??= new BasemapStaging();
  const basemapStaging = basemapStagingRef.current;
  const basemapReplaceRef = useRef<(() => Promise<void>) | null>(null);
  const registerBasemapReplace: BasemapReplaceHook = useCallback((run) => {
    basemapReplaceRef.current = run;
    return () => {
      basemapReplaceRef.current = null;
    };
  }, []);
  // The stable request handler threaded to the settings dialog (via HelpToolsController).
  // Always defined so the button is ENABLED in the live app — the runner registers on
  // controller mount, before the user can open 設定 (FR-109 起動点). A silent no-op when
  // no runner is registered (no U15 IPC bridge — honest degrade, never a crash).
  const handleRequestBasemapReplace = useCallback((): void => {
    void basemapReplaceRef.current?.();
  }, []);

  return { basemapStaging, registerBasemapReplace, handleRequestBasemapReplace };
}
