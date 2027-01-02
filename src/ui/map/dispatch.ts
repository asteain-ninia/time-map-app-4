// 地図のポインター入力の行き先（パン・選択・追加・メニュー・無視）を、モード・ボタン・当たり
// 判定から決める（FR-09）。1 回の押下の行き先は 1 つだけで、後の処理では決め直さない（教訓 5.9）。

import { EDIT_MODE, type EditMode } from '../state/session';
import { HIT_KIND, type HitResult } from '../../domain/selection';

// --- ボタン ---
//
// DOM の `button` は状態が変わったボタン（押下・解放で使う）、`buttons` は押されているボタンの
// 集まり（移動で使う）。

export const POINTER_BUTTON = {
  Left: 'left',
  Middle: 'middle',
  /** 副ボタン（右ボタン）。コンテキストメニューの要求に使う。 */
  Right: 'right',
  /** その他のボタン（戻る・進む・消しゴムなど）。パンも選択も開始しない。 */
  Other: 'other',
} as const;

export type PointerButton = (typeof POINTER_BUTTON)[keyof typeof POINTER_BUTTON];

/**
 * DOM の `PointerEvent.button`（0 左・1 中・2 右）を {@link PointerButton} に直す。知らない値は
 * `Other`。
 */
export function pointerButtonFromCode(code: number): PointerButton {
  switch (code) {
    case 0:
      return POINTER_BUTTON.Left;
    case 1:
      return POINTER_BUTTON.Middle;
    case 2:
      return POINTER_BUTTON.Right;
    default:
      return POINTER_BUTTON.Other;
  }
}

// --- モードごとの、パンを始めるボタン ---
//
// - View: 左と中。編集できないので、左でも選択とぶつからない。
// - Add・Edit: 中だけ。左は点を置く・選ぶ・動かすのに使う。
//   Edit の「選択」「動かす」ツールの左ボタンは例外で、`decideDispatch` の `leftPan` で受け取る。
const PAN_BUTTONS: Readonly<Record<EditMode, ReadonlySet<PointerButton>>> = {
  [EDIT_MODE.View]: new Set([POINTER_BUTTON.Left, POINTER_BUTTON.Middle]),
  [EDIT_MODE.Add]: new Set([POINTER_BUTTON.Middle]),
  [EDIT_MODE.Edit]: new Set([POINTER_BUTTON.Middle]),
};

/** そのモードのそのボタンがパンを始めるか。 */
export function panStartsFor(mode: EditMode, button: PointerButton): boolean {
  return PAN_BUTTONS[mode].has(button);
}

// --- 行き先 ---

export const DISPATCH_TARGET = {
  Pan: 'pan',
  SelectEdit: 'selectEdit',
  /** 地物の追加操作へ委譲する（Add モードの左ボタン）。 */
  Add: 'add',
  ContextMenu: 'contextMenu',
  /** 何もしない（未対応のボタンなど）。 */
  Ignore: 'ignore',
} as const;

export type DispatchTarget =
  (typeof DISPATCH_TARGET)[keyof typeof DISPATCH_TARGET];

/**
 * 編集モードの左ボタンで地図を動かす条件。動かさずに離したときは選択になる
 * （`PointerDispatcher.pointerUp`）。
 *
 * - 「選択」: 両方とも真。
 * - 「動かす」: 何も無い所から押したときだけ真。地物の上なら、地物を動かす。
 * - 「頂点」: 両方とも偽。何も無い所からのドラッグは、頂点の範囲選択になる。
 */
export interface LeftPanRule {
  readonly fromEmpty: boolean;
  /** 何も無い所のほか、地物の上から押したときも動かすか。 */
  readonly fromFeature: boolean;
}

/** 判定の入力。`hit` は左ボタンの `leftPan` にだけ使い、どれを選ぶかは選択処理の側が決める。 */
export interface DispatchInput {
  readonly mode: EditMode;
  readonly button: PointerButton;
  readonly hit: HitResult;
  /** 省略すると、編集モードの左ボタンでは動かさない。 */
  readonly leftPan?: LeftPanRule;
}

/**
 * 行き先を 1 つに決める。
 *
 * - 右ボタン: メニュー。
 * - そのモードの `PAN_BUTTONS` にあるボタン: パン。
 * - 編集モードの左ボタンで、`leftPan` が真: パン。
 * - 残りの左ボタン: Add は追加、Edit は選択。
 * - それ以外: 無視。
 */
export function decideDispatch(input: DispatchInput): DispatchTarget {
  const { mode, button, hit } = input;

  // 右ボタンは常にコンテキストメニューの要求とし、パンにしない（受け入れ基準 3）。
  if (button === POINTER_BUTTON.Right) {
    return DISPATCH_TARGET.ContextMenu;
  }

  // View の左ボタンがパンになるよう、左ボタンの振り分けより先に見る。
  if (panStartsFor(mode, button)) {
    return DISPATCH_TARGET.Pan;
  }

  if (button === POINTER_BUTTON.Left) {
    if (mode === EDIT_MODE.Add) return DISPATCH_TARGET.Add;
    if (mode === EDIT_MODE.Edit) {
      const pans = hit.kind === HIT_KIND.Empty ? input.leftPan?.fromEmpty : input.leftPan?.fromFeature;
      return pans === true ? DISPATCH_TARGET.Pan : DISPATCH_TARGET.SelectEdit;
    }
  }

  return DISPATCH_TARGET.Ignore;
}

// --- クリックとドラッグの境 ---

/** 押下からの移動がこの距離（CSS px）以上ならドラッグ。パン・選択・範囲選択で共有する。 */
export const DRAG_THRESHOLD_PX = 4;

/** 2 点の距離の 2 乗。`pointermove` のたびに平方根を取らないため。 */
export function screenDistanceSq(
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy;
}

/** 移動がしきい値以上か。有限でない座標なら false。 */
export function exceedsDragThreshold(
  ox: number,
  oy: number,
  x: number,
  y: number,
  thresholdPx: number = DRAG_THRESHOLD_PX,
): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(ox) || !Number.isFinite(oy)) {
    return false;
  }
  return screenDistanceSq(ox, oy, x, y) >= thresholdPx * thresholdPx;
}
