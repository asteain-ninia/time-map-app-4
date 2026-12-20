import type { FeatureId } from '../../domain/ids';
import { EDIT_MODE, type EditMode, type ToolId } from '../state/session';

/** 選択を外すだけなら、その道具の打ちかけは手放さない。 */
export function selectionDisplacesDrawing(previous: FeatureId | null, next: FeatureId | null): boolean {
  return next !== null && next !== previous;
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

export interface HeldDrawingTarget {
  readonly tool: ToolId;
  readonly id: FeatureId;
}

/** 今の道具が掴んでいる対象だけを読む。描きかけが失われるかは操作ごとに判定する。 */
export function activeHeldDrawingTarget(
  held: HeldDrawingTarget | null,
  activeTool: ToolId | null,
): HeldDrawingTarget | null {
  return held?.tool === activeTool ? held : null;
}

/** 全年削除で聞くのは、消す地物そのものを掴んでいる道具の描きかけだけ。 */
export function deleteTargetsHeldDrawing(
  featureId: FeatureId,
  held: HeldDrawingTarget | null,
  activeTool: ToolId | null,
  drawing: object | null,
): boolean {
  return drawing !== null && activeHeldDrawingTarget(held, activeTool)?.id === featureId;
}
