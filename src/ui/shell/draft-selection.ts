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
 * 確認を待つ間に描きかけがどうなったか（B423）。自分で捨てて無くなっただけなら、
 * 待っていた操作は進めてよい。別の描きかけに替わっていたら、承認していない描きかけを
 * 失わせないため断る。もとから無かった描きかけが現れた形も、替わった側に数える。
 */
export function drawingDiscardedWhileWaiting(
  before: object | null,
  now: object | null,
): boolean {
  return before !== null && now === null;
}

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

/**
 * 削除（全部の年から消す）と終了（この年に終わったことにする）で共通の、描きかけの
 * 承認の判定 1 本（B430・B433）。確定後の根・選択の作り方は両側に残し、道具に聞くか・
 * 承認後も描きかけを残すか・右の欄の確認への見直しの届け方・答えの時点の見直しだけを
 * ここで決める。操作で描きかけを失うか（`wouldLoseAtStart` / `wouldLoseNow`）は、
 * 根の作り方が違うので呼び手が渡す。
 */
export interface DrawingApprovalPlan {
  /** 道具の確認を右の欄の確認より先に出すか。 */
  readonly askToolFirst: boolean;
  /** 道具に［捨てる］と答えた後も、描きかけを確定まで残すか。 */
  readonly keepDrawingAfterApproval: boolean;
  /**
   * 右の欄の確認への見直しの届け方。`in-hand` は先に開いている確認へ相乗りせず、
   * 入力を捨てる前に手の中で見直す。`before-discard` は答えの最初の照合で見直し、
   * 相乗りできる（落ちると先の操作も走らない）。
   */
  readonly placement: 'in-hand' | 'before-discard';
  /** 道具の確認が済んだ時点で呼ぶ。承認した描きかけの同一性を控える。 */
  readonly noteApproved: () => void;
  /**
   * 答え・確定の時点の見直し。承認のない描きかけをこの操作で失うなら知らせて偽を返す
   * （同一性照合を渡した形では、その照合に落ちても偽を返す）。
   */
  readonly validate: () => boolean;
}

export function planDrawingApproval(input: {
  /** 頼んだ時点で道具が対象そのものを掴んでいたか。 */
  readonly targetHeldAtStart: boolean;
  /** 頼んだ時点の描きかけ。 */
  readonly drawingAtStart: object | null;
  /** 頼んだ時点で、この操作で描きかけを失うか。 */
  readonly wouldLoseAtStart: boolean;
  readonly readDrawing: () => object | null;
  /** 答えの時点で、この操作で描きかけを失うか。 */
  readonly wouldLoseNow: () => boolean;
  /** 断るときの知らせ。 */
  readonly onChanged: () => void;
  /**
   * 頼んだ時点との同一性照合（削除だけが渡す。描きかけ・掴んでいる対象・右の欄の
   * 入力・状況）。道具に聞いた形でのみ先に通し、知らせはこの中が出すので、
   * 落ちたときに重ねて知らせない。
   */
  readonly strictValidate?: () => boolean;
}): DrawingApprovalPlan {
  const askToolFirst = input.wouldLoseAtStart && input.drawingAtStart !== null;
  // 対象そのものを掴んでいない描きかけを残すと、確定で選択が移って同じ描きかけを
  // もう一度聞くので、そちらは答えた時点で捨てる。削除では聞くとき常に対象を掴んでいる。
  const keepDrawingAfterApproval = askToolFirst && input.targetHeldAtStart;
  // 承認していない描きかけは null と比べる。承認したのは頼んだ時点の描きかけで、
  // 対象を掴んでいない形では答えた時点で捨てられるので null を控え、描き直せば
  // null と違う描きかけになって見直しで断る。確認を待つ間に描きかけが替わっても、
  // 替わった先を承認したことにはしない。
  let approvedDrawing: object | null = null;
  return {
    askToolFirst,
    keepDrawingAfterApproval,
    placement: input.targetHeldAtStart ? 'in-hand' : 'before-discard',
    noteApproved: () => {
      approvedDrawing = keepDrawingAfterApproval ? input.drawingAtStart : null;
    },
    validate: () => {
      if (askToolFirst && input.strictValidate !== undefined && !input.strictValidate()) {
        return false;
      }
      const drawing = input.readDrawing();
      if (drawing === null || drawing === approvedDrawing || !input.wouldLoseNow()) {
        return true;
      }
      input.onChanged();
      return false;
    },
  };
}
