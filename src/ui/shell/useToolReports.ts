// ツールが自分の状態をホストへ伝える口。
//
// 描画の確定と同時に伝える。遅らせると、画面が変わってから届くまでの間のキーを、前の持ち主が
// 受けてしまう。

import { useLayoutEffect } from 'react';

import type { FeatureId } from '../../domain/ids';
import type { DraftingTool, ToolPointUndoChange } from './tool-keys';

function useReport(
  report: (() => void) | undefined,
  clear: (() => void) | undefined,
  deps: readonly unknown[],
): void {
  useLayoutEffect(() => {
    if (report === undefined) return undefined;
    report();
    return clear;
    // deps は呼び手が渡した値の並びそのもの。
  }, deps);
}

/** 下書きを持っているか。ツールを選んだだけで伝えると、Ctrl+Z や Delete が効かなくなる。 */
export function useReportDrawing(
  onDrawingChange:
    | ((drawing: boolean, target?: FeatureId) => void)
    | undefined,
  active: boolean,
  targetId?: FeatureId | null,
): void {
  const target = active ? (targetId ?? undefined) : undefined;
  useReport(
    onDrawingChange === undefined
      ? undefined
      : () =>
          target === undefined
            ? onDrawingChange(active)
            : onDrawingChange(active, target),
    onDrawingChange === undefined ? undefined : () => onDrawingChange(false),
    [onDrawingChange, active, target],
  );
}

/**
 * ダイアログが開いているか。下書きとは分ける。下書きの間は保存を通すが、ダイアログの背後では
 * 通さない。
 */
export function useReportModal(
  onModalChange: ((open: boolean) => void) | undefined,
  open: boolean,
): void {
  useReport(
    onModalChange === undefined ? undefined : () => onModalChange(open),
    onModalChange === undefined ? undefined : () => onModalChange(false),
    [onModalChange, open],
  );
}

/**
 * Ctrl+Z で戻すものを持っているか。持っていなければ、アプリ全体の取り消しへ回す。コンポーネントが
 * 消えるときは「ある」に戻す。
 */
export function useReportUndoPoint(
  onUndoPointChange: ((hasPoint: boolean) => void) | undefined,
  hasPoint: boolean,
): void {
  useReport(
    onUndoPointChange === undefined
      ? undefined
      : () => onUndoPointChange(hasPoint),
    onUndoPointChange === undefined
      ? undefined
      : () => onUndoPointChange(true),
    [onUndoPointChange, hasPoint],
  );
}

/** 編集メニューの「元に戻す」の処理を登録する。点を戻せないときは null。 */
export function useReportToolPointUndo(
  onToolPointUndoChange: ToolPointUndoChange | undefined,
  tool: DraftingTool,
  undo: (() => void) | null,
): void {
  useReport(
    onToolPointUndoChange === undefined
      ? undefined
      : () => onToolPointUndoChange(tool, undo),
    onToolPointUndoChange === undefined
      ? undefined
      : () => onToolPointUndoChange(tool, null),
    [onToolPointUndoChange, tool, undo],
  );
}
