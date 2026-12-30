// 設定の差し替えボタンから画像を選び、補正を聞いて一時保持する口を登録する。
import { useEffect } from 'react';
import type { StoreApi } from 'zustand/vanilla';
import type { DomainProject } from '../../domain/persistence/index';
import type { TimeMapApi } from '../../shell/ipc/contract';
import type { SessionStore } from '../state/store';
import type { StatusMessageStore } from '../shell/status-message';
import type { BasemapReplaceHook } from './FileOpsController';
import type { BasemapStaging } from './basemap-staging';
import { type BasemapAspectPromptStore, padImageToTarget } from './basemap-aspect';
import { BASEMAP_ASPECT_STRINGS } from './strings';
import { basemapReplaceResultText, runBasemapReplace } from './basemap-replace';
import type { RunExclusive } from './useFileOperationLatch';

export function useBasemapReplaceRegistration(
  api: TimeMapApi | null,
  store: StoreApi<SessionStore<DomainProject>>,
  registerBasemapReplace: BasemapReplaceHook | undefined,
  runExclusive: RunExclusive,
  aspectPrompt: BasemapAspectPromptStore,
  staging: BasemapStaging,
  statusMessagesRef: Readonly<{ current: StatusMessageStore | undefined }>,
): void {
  // --- FR-04 base-map差し替え runner registration ---------------------------
  //
  // Register the replace RUNNER with the host (the settings dialog's差し替えボタン
  // triggers it). The controller is the natural owner: it holds BOTH the retained
  // SAVE bytes (loadedAssetsRef, re-shipped by buildSaveRequest → assets/basemap.img)
  // and the DISPLAY push (onBaseMapImageChangeRef → App.handleBaseMapImageChange →
  // 即時再描画), plus the store domain + the U15 IPC api — the exact set a replacement
  // must update in lock-step (単一真実源 — no divergent bytes copy). The pure decision
  // (pick → guard → decode-probe → keep meta / mark source) lives in {@link runBasemapReplace};
  // here we only wire the live effect ports. No-op when the IPC bridge is absent (jsdom).
  //
  // F1 (concurrency): the WHOLE replace runs through `runExclusive` (the SAME file-ops
  // mutex as 開く/新規/D&D/終了ガード), so it is serialized against load/save/new and can
  // NEVER interleave with an in-flight destructive flow. Without this, a replace firing
  // while a load's 修復/未保存 dialog is suspended would overwrite the load's captured
  // asset bytes (loadedAssetsRef) + display push, so the final reflect left domain(B) but
  // save/display bytes(R) — 資産とドメインの取り違え, next save writing R into B. A replace
  // that lands while the latch is held is dropped (no-op; the button re-dispatches).
  useEffect(() => {
    if (api === null || registerBasemapReplace === undefined) return undefined;
    const run = (): Promise<void> =>
      runExclusive(() => {
        // 選択開始の印。処理が終わる前に設定が閉じられたら（discard）、終わっても登録されない。排他
        // ロックを取ってから付ける（続けて 2 回押したとき、破棄される 2 回目が 1 回目の印を無効にしない。
        // B611）。
        const ticket = staging.begin();
        return runBasemapReplace({
          // main opens the image dialog + reads the file; renderer gets the bytes or the reason.
          pickImage: () => api.openImage(),
          getBaseMap: () => store.getState().domain.baseMap,
          applyReplacement: ({ source, meta, bytes }) =>
            // バグ狩り 2026-11-08-4 の 1-4: 選んだ画像は **ここでは何も書き換えず、一時保持するだけ**
            // にする。設定画面の［保存］で、設定の変更と同じ 1 つの命令に入れて確定する（取り消しで
            // 戻る）。［キャンセル］は一時保持したものを破棄する。確定後の保存用・表示用の
            // バイトデータは、FileOpsController の購読処理がルートの背景地図の参照から取得して合わせる（取り
            // 消し・やり直しでも同じ）。
            staging.stage({ source, meta, bytes }, ticket),
          // FR-115: a rejected image surfaces its日本語 reason on the existing alert sink.
          notify: (message: string) => {
            if (typeof globalThis.alert === 'function') globalThis.alert(message);
          },
          // 増分 8E（G-10）: 2:1 でない画像は板で聞く。補正は余白を足して 2:1 にする。
          confirmAspect: aspectPrompt.ask,
          correctImage: padImageToTarget,
          correctFailedNotice: BASEMAP_ASPECT_STRINGS.correctFailed,
        });
      }).then((outcome) => {
        // 増分 8E: 差し替えの結末を状態行へ（何が起きたか。補正したか・そのまま使ったか）。
        const result = outcome === undefined ? null : basemapReplaceResultText(outcome);
        if (result === null) return;
        if (result.tone === 'success') statusMessagesRef.current?.success(result.text);
        else statusMessagesRef.current?.notice(result.text);
      });
    const cleanup = registerBasemapReplace(run);
    return typeof cleanup === 'function' ? cleanup : undefined;
  }, [api, store, registerBasemapReplace, runExclusive, aspectPrompt]);

}
