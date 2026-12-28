import type { FeatureId } from '../../domain/ids';
import { EDIT_MODE, type EditMode, type ToolId } from '../state/session';

/**
 * 選択を外すだけなら、その道具の作業中の状態は解除しない。道具が保持している地物（`held`）を選び
 * 直す場合も同じで、選択が変わったとはみなさない（B424。選択を外すと基準が空になるため、
 * 保持している地物と比べないと選び直しが「別の地物を選んだ」と誤判定される）。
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
 * 影響の確認を待つ間に、描きかけが別のものに替わったか。もとから無かった描きかけが新しく現れた
 * 場合も替わったとみなす。承認していない描きかけを失わせないために処理を断る。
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
