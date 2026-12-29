// 選択ダイアログを経ないファイル経路（D&D・実機検査）を、既存の開く手順につなぐ。
import { useCallback, useEffect } from 'react';
import type { StoreApi } from 'zustand/vanilla';
import type { DomainProject } from '../../domain/persistence/index';
import type { TimeMapApi } from '../../shell/ipc/contract';
import type { SessionStore } from '../state/store';
import type { StatusMessageStore } from '../shell/status-message';
import { registerE2eHarnessAction } from '../e2e/harness';
import type { DropTargetHook, FileDropHandlers } from './FileOpsController';
import { dropLoadCommand, type FileCommandPorts } from './file-commands';
import { FILE_DROP_STRINGS } from './strings';
import type { RunExclusive } from './useFileOperationLatch';

export function useExternalFileLoadEntries(
  api: TimeMapApi | null,
  ports: FileCommandPorts | null,
  store: StoreApi<SessionStore<DomainProject>>,
  registerDropTarget: DropTargetHook | undefined,
  runExclusive: RunExclusive,
  preSaveWaitingRef: Readonly<{ current: boolean }>,
  statusMessagesRef: Readonly<{ current: StatusMessageStore | undefined }>,
): FileDropHandlers {
  // --- D&D load entry: SAME flow as the menu load (教訓 5.6) -----------------
  // dragover MUST preventDefault so the bound element is a valid drop target; drop
  // extracts the dropped absolute path (preload の pathForDroppedFile) and joins the
  // common load flow. These are the handlers the host binds onto a pointer-active
  // layer (FR-105) — the overlay container is pointer-events:none and can never be
  // the real drop target in a browser hit-test (教訓 5.14).
  const onDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
  }, []);
  const onDrop = useCallback(
    (e: React.DragEvent, blockingDialogOpen = false) => {
      e.preventDefault();
      if (ports === null) return;
      const file = e.dataTransfer.files[0];
      if (api === null || file === undefined) return;
      const droppedPath = api.pathForDroppedFile(file);
      if (droppedPath === '') return;
      // 保存前の確認も、ほかのダイアログも、閉じた後に開く操作として予約しない（B210 / B416）。
      if (blockingDialogOpen || preSaveWaitingRef.current) {
        statusMessagesRef.current?.failure(FILE_DROP_STRINGS.blockedByDialog);
        return;
      }
      // Same mutex as the menu load (5th bughunt #1): a drop during an in-flight op is
      // dropped, never interleaved with a repair / unsaved dialog already in progress.
      void runExclusive(() => dropLoadCommand(ports, droppedPath));
    },
    [api, ports, runExclusive],
  );

  // --- register the D&D handlers with the host (FR-105) ---------------------
  // The host binds them onto the app root over the map area, which DOES receive
  // pointer / drop events (unlike the overlay container). Drop events bubble up
  // from the map input layer to that root, so a real-browser drop reaches the same
  // load flow as the ファイル menu (教訓 5.6 同一フロー). Re-registers whenever the
  // handlers change (i.e. when `ports` becomes live).
  useEffect(() => {
    if (registerDropTarget === undefined) return undefined;
    const cleanup = registerDropTarget({ onDragOver, onDrop });
    return typeof cleanup === 'function' ? cleanup : undefined;
  }, [registerDropTarget, onDragOver, onDrop]);

  // --- E2E 専用の投入口 window.__E2E__.loadProject(path) -------------
  // Playwright がネイティブダイアログ無しで実データ（.gimoza）を読み込むための口
  // preload が E2E ブリッジを公開している
  // （= main が E2E_TEST=1 で旗を積んだ）ときだけ登録され、本番ビルドでは何も生えない
  // （src/shell/ipc/e2e-harness.ts / src/ui/e2e/harness.ts）。
  // 経路は D&D と同一: `dropLoadCommand` を同じ相互排他ラッチの中で走らせるので、未保存
  // ガード（FR-107）→ 読込 → 修復判定（FR-106）→ reflect → 保存先の昇格（commitLoadedPath）
  // まで、メニューの「開く」と同じ流れを通る（教訓 5.6 同一フロー）。ここは path の出どころが
  // ドロップしたファイルではなく引数だという違いしかない。
  // 戻り値はテストが完了を待つための印: 'loaded'（ドメインが差し替わった）/ 'not-loaded'
  // （拒否・修復中止・失敗で現状維持）/ 'busy'（別の file 操作が進行中で落とされた）。
  useEffect(() => {
    if (ports === null) return undefined;
    return registerE2eHarnessAction(globalThis, 'loadProject', async (projectPath) => {
      const before = store.getState().domain;
      const ran = await runExclusive(async () => {
        await dropLoadCommand(ports, projectPath);
        return true;
      });
      if (ran === undefined) return 'busy';
      return store.getState().domain !== before ? 'loaded' : 'not-loaded';
    });
  }, [ports, runExclusive, store]);

  return { onDragOver, onDrop };
}
