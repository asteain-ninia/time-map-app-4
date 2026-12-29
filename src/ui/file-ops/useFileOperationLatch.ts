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
  // 破壊的置換フローを相互排他するためのフラグ（5th bughunt #1/#2/#3 — 並行実行によるデータ損失・UX
  // 不具合の修正）。「開く」「新規」「D&D」「終了ガード」は、未保存警告（FR-107）や修復（FR-106）
  // モーダルを await する間、単一の pendingUnsaved / pendingRepair スロットとストアへの反映を
  // 占有する。直列化しないと、最初のフローがモーダルで中断中に 2 つ目のフローが実行され、次の 3 つの
  // 不具合が起きる。#1 [HIGH/data-loss] load A の修復ダイアログ表示中に load B（問題なし）がストアへ
  // 反映された後、A の修復完了処理がクロージャに保持していた古いプロジェクトで B を上書きし、読み
  // 込んだばかりの B が無言で失われる。#2 [data-loss] 2 つ目の load の promptUnsaved が単一の
  // pendingUnsaved スロットを上書きし、1 つ目の resolver が解決できなくなる（await が永久に終わらず
  // フローがリークする）。#3 [ux] 開く／新規の promptUnsaved 中断中に自動保存の定期処理が走り、
  // レンダラー内警告と同時にネイティブの Save-As ダイアログが開く。これらの破壊的置換フローを 1 つの
  // フラグで相互排他して防ぐ（教訓 5.6 同一フロー）。フラグが立っている間の破壊的処理はスキップし
  // （no-op。後続の再実行で再試行可能）、自動保存の定期処理はフラグを立てないが実行を見送る（FileOpsController の自動保存の
  // 購読を参照）。保存同士（保存 A→保存 B）は、このフラグではなく bridge の saveChain がキューで
  // 直列化する（編集内容の消失防止の担当）ため、ここでは制限しない（制限すると保存 B が破棄され、
  // 交互実行の挙動が壊れる。教訓 5.24 責務の単一化）。このフラグは ref（React state を経由しない）
  // のため、再描画なしで非同期処理を制御できる。finally で必ず解放するため、例外発生や中断でも
  // ファイル操作全体が動かなくなることはない（教訓 5.2）。
  const opInFlightRef = useRef(false);
  const onLoadActivityRef = useRef(onLoadActivity);
  onLoadActivityRef.current = onLoadActivity;
  const loadActiveRef = useRef(false);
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
        }
        // UC1: the TOTAL discard point for a staged asset capture. Every load entry
        // (開く / D&D) runs through here, so whatever path the flow took — reflected
        // (already promoted), 修復中止, 二度目も Unresolved, reject, cancel, or a throw —
        // no un-committed bytes survive the operation (教訓 5.2 全経路で破棄). A flow that
        // promoted has already cleared the stage, so this is then a no-op.
        discardPendingAssets();
      }
    },
    [discardPendingAssets, store],
  );

  return { opInFlightRef, noteLoadStarted, runExclusive };
}
