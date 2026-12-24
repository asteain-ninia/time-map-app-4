import type { FeatureId } from '../../domain/ids';
import { EDIT_MODE, type EditMode, type ToolId } from '../state/session';

/**
 * 選択を外すだけなら、その道具の打ちかけは手放さない。道具が掴んでいる地物（`held`）を
 * 選び直すのも同じで、選択が動いたとは読まない（B424。選択を外すと基準が空へ進むので、
 * 掴んでいる地物と比べないと選び直しが「別の地物を選んだ」に見える）。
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

/**
 * 影響の確認を待つ間に、描きかけが別のものに替わったか。もとから無かった描きかけが現れた形も
 * 替わった側に数える。承認していない描きかけを失わせないために断る。
 */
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
