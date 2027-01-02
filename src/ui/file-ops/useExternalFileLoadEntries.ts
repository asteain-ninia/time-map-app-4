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
  // ドラッグ＆ドロップのイベントハンドラー。App がマウス操作を受け取る要素へ付ける。`dragover` で
  // `preventDefault` を呼ばないと、ドロップ先として認識されない。
  const onDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
  }, []);
  const onDrop = useCallback(
    (e: React.DragEvent, blockingDialogOpen = false) => {
      e.preventDefault();
      if (ports === null) return;
      const multiple = e.dataTransfer.files.length > 1;
      const file = e.dataTransfer.files[0];
      if (api === null || file === undefined) return;
      const droppedPath = api.pathForDroppedFile(file);
      if (droppedPath === '') return;
      // 保存前の確認も、ほかのダイアログも、閉じた後に開く操作として予約しない。
      // 保存先を選ぶ画面を出している間も同じで、保存の後に遅れて開かない（B1555）。
      if (blockingDialogOpen || preSaveWaitingRef.current || ports.saveDialogPending?.() === true) {
        statusMessagesRef.current?.failure(FILE_DROP_STRINGS.blockedByDialog);
        return;
      }
      // ほかのファイル操作の途中で落とされたら、何もしない。
      void runExclusive(async () => {
        const before = store.getState().projectLoadNonce;
        await dropLoadCommand(ports, droppedPath);
        // 開く操作を中止・拒否したときは通知しない。反映した後に、既存の読み込み通知へつなげる。
        if (multiple && store.getState().projectLoadNonce !== before) {
          statusMessagesRef.current?.noticeAfter(FILE_DROP_STRINGS.multipleFirstOnly);
        }
      });
    },
    [api, ports, runExclusive, store],
  );

  // 受け口を App に渡す。App の一番外側の要素で受け取るため、地図の上にドロップしても反応する。
  useEffect(() => {
    if (registerDropTarget === undefined) return undefined;
    const cleanup = registerDropTarget({ onDragOver, onDrop });
    return typeof cleanup === 'function' ? cleanup : undefined;
  }, [registerDropTarget, onDragOver, onDrop]);

  // E2E だけの入口 `window.__E2E__.loadProject(path)`。ファイルを選ぶ画面を出さずに開く。
  // `E2E_TEST=1` で起動したときだけできる（`src/shell/ipc/e2e-harness.ts`・
  // `src/ui/e2e/harness.ts`）。
  //
  // 流れはドラッグ＆ドロップと同じで、未保存の確認も修復も通る。返り値は、
  // `'loaded'`（開いた）・`'not-loaded'`（断った・中止した・失敗した）・`'busy'`（ほかの
  // ファイル操作の途中）。
  useEffect(() => {
    if (ports === null) return undefined;
    return registerE2eHarnessAction(globalThis, 'loadProject', async (projectPath) => {
      // 保存先を選ぶ画面を出している間は、保存の後に遅れて開かない（B1555）。
      if (preSaveWaitingRef.current || ports.saveDialogPending?.() === true) return 'busy';
      const before = store.getState().domain;
      const ran = await runExclusive(async () => {
        await dropLoadCommand(ports, projectPath);
        return true;
      });
      if (ran === undefined) return 'busy';
      return store.getState().domain !== before ? 'loaded' : 'not-loaded';
    });
  }, [ports, preSaveWaitingRef, runExclusive, store]);

  return { onDragOver, onDrop };
}
