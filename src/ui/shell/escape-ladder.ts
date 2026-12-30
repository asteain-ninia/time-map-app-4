// Escape で 1 段ずつ戻る順序。いちばん前にあるものから閉じる。
//
//   1. ダイアログ・メニューを閉じる
//   2. パネル・頂点の候補一覧を閉じる
//   3. 入力欄から抜ける
//   4. 作図中の点をまとめて捨てる（確定できる点数なら確認する）。1 点ずつ戻すのは Ctrl+Z
//   5. ツールの対象を外す
//   6. 頂点の選択を外す
//   7. 地物の選択を外す
//   8. 最初の案内を閉じる
//   9. 「選択」ツールへ戻る
//
// 5 までは、それぞれの部品が捕捉段で受けて止める。ここが決めるのは 6 から後。

/** Escape が次に起こすこと。 */
export const ESCAPE_STEP = {
  /** 頂点の選択だけを外す（地物の選択は残す）。 */
  ClearVertices: 'clear-vertices',
  /** 地物の選択を外す（U-5）。 */
  ClearFeature: 'clear-feature',
  /** 最初の案内を閉じる。 */
  CloseGuide: 'close-guide',
  /** 道具を「選択」へ戻す（＝ 何も構えていない状態）。 */
  ResetTool: 'reset-tool',
  /** 戻る所が無い。 */
  None: 'none',
} as const;

export type EscapeStep = (typeof ESCAPE_STEP)[keyof typeof ESCAPE_STEP];

export interface EscapeLadderInput {
  /** 頂点を 1 つ以上選んでいる。 */
  readonly hasVertexSelection: boolean;
  /** 地物を選んでいる。 */
  readonly hasActiveFeature: boolean;
  /** 最初の案内が見えている。 */
  readonly guideVisible: boolean;
  /** 「選択」以外の道具を構えている。 */
  readonly hasNonSelectTool: boolean;
}

/** 次の 1 段を返す。 */
export function nextEscapeStep(input: EscapeLadderInput): EscapeStep {
  if (input.hasVertexSelection) return ESCAPE_STEP.ClearVertices;
  if (input.hasActiveFeature) return ESCAPE_STEP.ClearFeature;
  if (input.guideVisible) return ESCAPE_STEP.CloseGuide;
  if (input.hasNonSelectTool) return ESCAPE_STEP.ResetTool;
  return ESCAPE_STEP.None;
}

/** Escape で何か起きるか。起きないときはメニューを押せなくする。 */
export function escapeHasWork(input: EscapeLadderInput): boolean {
  return nextEscapeStep(input) !== ESCAPE_STEP.None;
}
