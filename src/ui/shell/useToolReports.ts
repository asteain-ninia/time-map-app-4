// 道具が組み立て側へ状態を報せる口（7道具共通）。
//
// 形はどれも「値が変わったら報せ、降りるときに空を報せる」で同じ。道具ごとに残るのは、報せる値の作り方だけである。
//
// 報せるのは描画の確定と同時。遅らせると、画面が変わってから届くまでの間の入力が、前の持ち主に渡る。板が閉じた
// 直後の打鍵を閉じる前の持ち主が受け（B394）、点を打った直後の Ctrl+Z が地図全体へ漏れ（B391）、板が開いた直後の
// 操作が板の裏に効く（B1047）。
//
// 値そのものが変わったときだけ報せる。同じ値を、空を挟んで報せ直さない。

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

/**
 * 下書きを持っているかどうかを通知する。ホスト側はこれでグローバルなキー割り当てを無効にする。
 * 「道具を選んでいる」ではなく「下書きを持っている」であること（増分 5c）: 道具を選んだだけで
 * Ctrl+Z・Delete が効かなくならないよう、対象を保持しているあいだだけ通知する。対象は、その情報を
 * ホスト側が知る必要がある道具だけが渡す。
 */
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
 * 本物のモーダル（背面を覆うダイアログ）が開いているかを、下書きとは分けて通知する（増分 5 の手直し
 * A4）。下書きがあるだけなら Ctrl+S は通してよいが、確認の背後で保存が走ると何に答えたのか
 * 分からなくなる。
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
 * Ctrl+Z の取り消し対象をツールが持っているかを通知する（B64）。持っていない間は全体の取り消し
 * 処理へ回す。点を打った直後のキー入力も同じ状態のツールが受け取れるよう、描画の確定と同時に通知する
 * （B391）。アンマウント時は「ある」側へ戻す。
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

/**
 * 編集メニューの「元に戻す」の実行先を登録する（B405）。道具の頂点を戻せるあいだだけ Ctrl+Z と同じ
 * 処理を渡し、それ以外は null を渡して地図全体の操作を取り消すようにする。描画の確定と同時に通知する。
 */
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
