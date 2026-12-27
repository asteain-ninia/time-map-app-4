// 道具が組み立て側へ状態を報せる口（7道具共通）。
//
// 形はどれも「値が変わったら報せ、降りるときに空を報せる」で同じだったので、
// ここへ寄せた。道具ごとに残るのは、報せる値の作り方と、報せる時点である。
//
// **報せる時点（描画の直後か、そのあとか）は道具ごとに違うので引数で残す。**
// 板が閉じた直後の打鍵を、閉じる前の持ち主で処理しないため（B394）、
// 点を打った直後の Ctrl+Z を大域へ漏らさないため（B391）、分ける・穴あけの
// 板と下書き、追加・輪郭・測るの下書きは描画の直後に報せる。結ぶ・所属変更の
// 下書きと、追加・輪郭・結ぶの板は通常の時点である。混ぜると打鍵の行き先が
// 1回分ずれる。
//
// 値そのものが変わったときだけ報せる。旧版は局面が変わるたびに後片付けで
// 空を報せてから同じ値を報せ直していたが、最後の状態は同じで、途中の
// 往復を組み立て側が見る理由は無い。

import { useEffect, useLayoutEffect } from 'react';

import type { FeatureId } from '../../domain/ids';
import type { DraftingTool, ToolPointUndoChange } from './tool-keys';

/** 報せる時点。描画の直後（layout）か、通常の時点（effect）か。 */
export type ReportTiming = 'layout' | 'effect';

function useReport(
  timing: ReportTiming,
  report: (() => void) | undefined,
  clear: (() => void) | undefined,
  deps: readonly unknown[],
): void {
  // 実行タイミングは呼び出し元ごとに固定なので、両方を登録して片方だけ動作させる。こうすると、
  // ほかの effect との前後関係が呼び出し位置のまま保たれる。
  useLayoutEffect(() => {
    if (timing !== 'layout' || report === undefined) return undefined;
    report();
    return clear;
    // deps は呼び手が渡した値の並びそのもの。
  }, deps);
  useEffect(() => {
    if (timing !== 'effect' || report === undefined) return undefined;
    report();
    return clear;
  }, deps);
}

/**
 * 下書きを持っているかを報せる。組み立て側はこれで大域の打鍵の割り振りを
 * 降ろす。「構えている」ではなく「下書きを持っている」であること（増分 5c）:
 * 道具を選んだだけで Ctrl+Z・Delete が効かなくならないように、対象を
 * 掴んでいるあいだだけ名乗る。対象は、掴んでいる対象を組み立て側が
 * 知る必要のある道具だけが渡す。
 */
export function useReportDrawing(
  timing: ReportTiming,
  onDrawingChange:
    | ((drawing: boolean, target?: FeatureId) => void)
    | undefined,
  active: boolean,
  targetId?: FeatureId | null,
): void {
  const target = active ? (targetId ?? undefined) : undefined;
  useReport(
    timing,
    onDrawingChange === undefined
      ? undefined
      : () =>
          target === undefined
            ? onDrawingChange(active)
            : onDrawingChange(active, target),
    onDrawingChange === undefined ? undefined : () => onDrawingChange(false),
    [timing, onDrawingChange, active, target],
  );
}

/**
 * 本物のモーダル（背面を覆うダイアログ）が開いているかを、下書きとは分けて通知する（増分 5 の手直し
 * A4）。下書きがあるだけなら Ctrl+S は通してよいが、確認の背後で保存が走ると何に答えたのか
 * 分からなくなる。
 */
export function useReportModal(
  timing: ReportTiming,
  onModalChange: ((open: boolean) => void) | undefined,
  open: boolean,
): void {
  useReport(
    timing,
    onModalChange === undefined ? undefined : () => onModalChange(open),
    onModalChange === undefined ? undefined : () => onModalChange(false),
    [timing, onModalChange, open],
  );
}

/**
 * Ctrl+Z の取り消し対象をツールが持っているかを通知する（B64）。持っていない間は全体の取り消し
 * 処理へ回す。点を打った直後のキー入力も同じ状態のツールが受け取れるよう、描画の直後に通知する
 * （B391）。アンマウント時は「ある」側へ戻す。
 */
export function useReportUndoPoint(
  onUndoPointChange: ((hasPoint: boolean) => void) | undefined,
  hasPoint: boolean,
): void {
  useReport(
    'layout',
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
 * 処理を渡し、それ以外は null を渡して地図全体の操作を取り消すようにする。描画の直後に通知する。
 */
export function useReportToolPointUndo(
  onToolPointUndoChange: ToolPointUndoChange | undefined,
  tool: DraftingTool,
  undo: (() => void) | null,
): void {
  useReport(
    'layout',
    onToolPointUndoChange === undefined
      ? undefined
      : () => onToolPointUndoChange(tool, undo),
    onToolPointUndoChange === undefined
      ? undefined
      : () => onToolPointUndoChange(tool, null),
    [onToolPointUndoChange, tool, undo],
  );
}
