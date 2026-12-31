// 背景地図の差し替えで、設定の画面のボタンと `FileOpsController` をつなぐ hook。

import { useCallback, useRef } from 'react';
import { BasemapStaging } from './basemap-staging';
import type { BasemapReplaceHook } from './index';

export function useBasemapReplace(): {
  readonly basemapStaging: BasemapStaging;
  readonly registerBasemapReplace: BasemapReplaceHook;
  readonly handleRequestBasemapReplace: () => void;
} {
  // 差し替えの処理は `FileOpsController` が登録する。登録で描き直さないよう、ref に置く。
  //
  // `basemapStagingRef` は、選んだ画像を設定の［保存］まで置いておく場所。`FileOpsController` と
  // 設定の確定が共有する。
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
  // 設定の画面へ渡す。処理が登録されていなければ、何もしない。
  const handleRequestBasemapReplace = useCallback((): void => {
    void basemapReplaceRef.current?.();
  }, []);

  return { basemapStaging, registerBasemapReplace, handleRequestBasemapReplace };
}
