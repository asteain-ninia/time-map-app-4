import type { FeatureId } from '../../domain/ids';
import { EDIT_MODE, type EditMode, type ToolId } from '../state/session';

/**
 * 選択を外しただけか、ツールが保持している地物（`held`）を選び直しただけなら、作業中の状態は
 * 破棄しない。
 */
export function selectionDisplacesDrawing(
  previous: FeatureId | null,
  next: FeatureId | null,
  held?: FeatureId | null,
): boolean {
  return next !== null && next !== previous && next !== held;
}

/** 確認なしで道具を降りて点が消えたとき、状態行に知らせるか。 */
export function shouldAnnounceUnconfirmedDrawingExit(
  previous: ToolId | null,
  next: {
    readonly activeTool: ToolId | null;
    readonly mode: EditMode;
    readonly survey: { readonly active: boolean };
    readonly toolbarOffTool: ToolId | null;
  },
  count: number,
): boolean {
  return previous !== null && count > 0 &&
    (next.mode === EDIT_MODE.View || next.survey.active || next.toolbarOffTool === previous ||
      (next.activeTool !== null && next.activeTool !== previous));
}

/** 確認を待つ間に、作図中の内容が別のものに替わったか。無かったものが現れた場合も数える。 */
export function drawingReplacedWhileWaiting(
  before: object | null,
  now: object | null,
): boolean {
  return now !== before && now !== null;
}

export interface HeldDrawingTarget {
  readonly tool: ToolId;
  readonly id: FeatureId;
}

/** 現在のツールが保持している対象だけを読む。描きかけが失われるかは操作ごとに判定する。 */
export function activeHeldDrawingTarget(
  held: HeldDrawingTarget | null,
  activeTool: ToolId | null,
): HeldDrawingTarget | null {
  return held?.tool === activeTool ? held : null;
}

/** 全年削除で確認するのは、削除する地物そのものを保持しているツールの描きかけだけ。 */
export function deleteTargetsHeldDrawing(
  featureId: FeatureId,
  held: HeldDrawingTarget | null,
  activeTool: ToolId | null,
  drawing: object | null,
): boolean {
  return drawing !== null && activeHeldDrawingTarget(held, activeTool)?.id === featureId;
}
