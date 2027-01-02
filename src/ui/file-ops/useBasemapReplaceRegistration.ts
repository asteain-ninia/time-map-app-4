// 設定の差し替えボタンから画像を選び、補正の確認を行って一時保持する窓口を登録する。
import { useEffect, useRef } from 'react';
import type { StoreApi } from 'zustand/vanilla';
import type { DomainProject } from '../../domain/persistence/index';
import type { TimeMapApi } from '../../shell/ipc/contract';
import type { SessionStore } from '../state/store';
import type { StatusMessage, StatusMessageStore } from '../shell/status-message';
import type { BasemapReplaceHook } from './FileOpsController';
import type { BasemapStaging } from './basemap-staging';
import { type BasemapAspectPromptStore, padImageToTarget } from './basemap-aspect';
import { BASEMAP_ASPECT_STRINGS } from './strings';
import { BASEMAP_REPLACE_OUTCOME, basemapReplaceResultText, runBasemapReplace } from './basemap-replace';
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
  // 画像を選んで一時保持したことを通知する文。［保存］を待つ間だけ有効なため、破棄したときに差し
  // 替える。
  const stagedNoticeRef = useRef<StatusMessage | null>(null);
  // 一時保持した画像が無くなったとき、選択済みの通知がまだ表示されていれば中止の文に差し替える（設定の
  // ［キャンセル］）。［保存］で確定したときは結果の文が先に表示されているため、何もしない。
  useEffect(
    () =>
      staging.subscribe(() => {
        if (staging.peek() !== null) return;
        const said = stagedNoticeRef.current;
        stagedNoticeRef.current = null;
        const status = statusMessagesRef.current;
        if (said !== null && status?.get() === said) status.notice(BASEMAP_ASPECT_STRINGS.cancelled);
      }),
    [staging, statusMessagesRef],
  );
  // 背景地図の差し替えの処理を、App に登録する。流れは {@link runBasemapReplace}。
  //
  // 開く・新規・終了の確認と同時に動かないよう、同じ排他の中で動かす。取れなければ、何もしない。
  useEffect(() => {
    if (api === null || registerBasemapReplace === undefined) return undefined;
    const run = (): Promise<void> =>
      runExclusive(() => {
        // 選び始めたことの印。終わる前に設定が閉じたら、選んだ画像は置かれない。排他を取ってから
        // 付ける。先に付けると、続けて 2 回押したときに、2 回目が 1 回目の印を無効にする。
        const ticket = staging.begin();
        return runBasemapReplace({
          // 画像を選ぶ画面は、メインプロセスが出す。
          pickImage: () => api.openImage(),
          getBaseMap: () => store.getState().domain.baseMap,
          applyReplacement: ({ source, meta, bytes }) =>
            // 選んだ画像は、置くだけ。設定の［保存］で確定し、［キャンセル］で破棄する。確定後の
            // 保存用・表示用の画像は、`FileOpsController` の購読処理で合わせる。
            staging.stage({ source, meta, bytes }, ticket),
          // 断った理由を知らせる。
          notify: (message: string) => {
            if (typeof globalThis.alert === 'function') globalThis.alert(message);
          },
          // 2:1 でない画像は、画面で聞く。補正は、余白を足して 2:1 にする。
          confirmAspect: aspectPrompt.ask,
          correctImage: padImageToTarget,
          correctFailedNotice: BASEMAP_ASPECT_STRINGS.correctFailed,
        });
      }).then((outcome) => {
        // 差し替えの結果を状態行に表示する（何が起きたか、補正したか・そのまま使ったか）。
        const result = outcome === undefined ? null : basemapReplaceResultText(outcome);
        if (result === null) return;
        if (result.tone === 'success') statusMessagesRef.current?.success(result.text);
        else statusMessagesRef.current?.notice(result.text);
        stagedNoticeRef.current =
          outcome?.status === BASEMAP_REPLACE_OUTCOME.Applied ? (statusMessagesRef.current?.get() ?? null) : null;
      });
    const cleanup = registerBasemapReplace(run);
    return typeof cleanup === 'function' ? cleanup : undefined;
  }, [api, store, registerBasemapReplace, runExclusive, aspectPrompt]);

}
