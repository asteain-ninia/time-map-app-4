// 開く・新規・終了の前の、未保存の確認。どの操作も、ここを通る。
//
// 判断（{@link decideUnsavedGuard}・{@link decideAfterSave}）と、画面を出して保存する流れ
// （{@link runUnsavedGuard}）を分けてある。

/** 未保存の確認の答え。 */
export const UNSAVED_CHOICE = {
  /** 保存し、できたときだけ続ける。 */
  Save: 'save',
  /** 保存せずに続ける。 */
  Discard: 'discard',
  /** 操作をやめる。 */
  Cancel: 'cancel',
} as const;

export type UnsavedChoice = (typeof UNSAVED_CHOICE)[keyof typeof UNSAVED_CHOICE];

/**
 * 確認の目的。文書の差し替え（開く・新規・ドラッグ＆ドロップ）と終了。判断は同じで、
 * 文だけが違う。
 */
export const GUARD_PURPOSE = {
  Replacement: 'replacement',
  Quit: 'quit',
} as const;

export type GuardPurpose = (typeof GUARD_PURPOSE)[keyof typeof GUARD_PURPOSE];

/** 次にすること。 */
export const GUARD_ACTION = {
  /** 操作を続ける。 */
  Proceed: 'proceed',
  /** 操作をやめ、今の状態を保つ。 */
  Abort: 'abort',
  /** 先に保存し、その結果で決める。 */
  SaveThenDecide: 'save-then-decide',
} as const;

export type GuardAction = (typeof GUARD_ACTION)[keyof typeof GUARD_ACTION];

/**
 * 次にすることを決める。未保存の変更が無ければ、聞かずに続ける。変更があって答えがまだ無ければ、
 * `Abort` を返す（先に画面を出すこと）。
 */
export function decideUnsavedGuard(
  dirty: boolean,
  choice?: UnsavedChoice,
): GuardAction {
  if (!dirty) return GUARD_ACTION.Proceed;
  switch (choice) {
    case UNSAVED_CHOICE.Discard:
      return GUARD_ACTION.Proceed;
    case UNSAVED_CHOICE.Save:
      return GUARD_ACTION.SaveThenDecide;
    case UNSAVED_CHOICE.Cancel:
    case undefined:
      return GUARD_ACTION.Abort;
  }
}

/** 保存した後に決める。できたときだけ続ける。 */
export function decideAfterSave(saveSucceeded: boolean): GuardAction {
  return saveSucceeded ? GUARD_ACTION.Proceed : GUARD_ACTION.Abort;
}

/** 確認の画面で知らせる、失うもの。 */
export interface ReplacementPrompt {
  readonly dirty: boolean;
  readonly drawing: boolean;
  readonly property: boolean;
  /** 一覧でその場編集している、未確定の入力。 */
  readonly ledger: boolean;
  /** 設定の画面で変えて、［保存］していない値。終了のときだけ数える。 */
  readonly settings?: boolean;
  /** 重なりの画面で止まっている、描いた形の無い変更。 */
  readonly pausedChange?: boolean;
  /** 確定の計算が終わっていない移動・頂点の削除。 */
  readonly calculatingEdit?: boolean;
  readonly purpose: GuardPurpose;
}

/** 確認で数える、確定していない入力の種類。 */
type DraftKinds = Pick<ReplacementPrompt, 'drawing' | 'property' | 'ledger' | 'settings' | 'pausedChange' | 'calculatingEdit'>;

/** 確定していない入力が 1 つでもあるか（判定・画面・照合が同じ 1 本を見る）。 */
export function hasAnyDraft(drafts: DraftKinds): boolean {
  return drafts.drawing || drafts.property || drafts.ledger || drafts.settings === true || drafts.pausedChange === true || drafts.calculatingEdit === true;
}

interface ReplacementGuard extends DraftKinds {
  readonly purpose: GuardPurpose;
  /** 読んだ同じ文書・下書きか。変わったら呼び出し側が理由を出し、中止する。 */
  readonly isCurrent: () => boolean;
}

export interface UnsavedGuardPorts {
  /** 未保存の変更があるか。 */
  readonly isDirty: () => boolean;
  /** 確認の画面を出し、答えを返す。 */
  readonly promptUnsaved: (replacement?: ReplacementPrompt) => Promise<UnsavedChoice>;
  /** 保存する。できたら true。 */
  readonly save: () => Promise<boolean>;
  /**
   * 書いている保存と、待っている保存が全部終わるまで待つ。書いている間は、未保存の印がファイルの
   * 中身と合わないことがある。印は、待った後で見る。
   */
  readonly settleSaves: () => Promise<void>;
}

/**
 * 未保存の確認をし、操作を続けてよいかを返す。
 *
 * 1. 書いている保存が終わるまで待つ。
 * 2. 未保存の変更が無ければ、聞かずに真。
 * 3. 画面を出す。キャンセルなら偽、保存せずに続行なら真。
 * 4. 保存して続行なら、保存する。できなければ偽。書いている間に入った編集で、まだ未保存なら、
 *    もう一度聞く。
 */
export async function runUnsavedGuard(ports: UnsavedGuardPorts, replacement?: ReplacementGuard): Promise<boolean> {
  const hasDraft = replacement !== undefined && hasAnyDraft(replacement);
  for (;;) {
    await ports.settleSaves();
    if (replacement !== undefined && !replacement.isCurrent()) return false;
    const dirty = ports.isDirty();
    if (!dirty && !hasDraft) return true;
    const choice = hasDraft || replacement?.purpose === GUARD_PURPOSE.Quit
      ? await ports.promptUnsaved({ dirty, drawing: replacement.drawing, property: replacement.property, ledger: replacement.ledger, settings: replacement.settings === true, pausedChange: replacement.pausedChange === true, calculatingEdit: replacement.calculatingEdit === true, purpose: replacement.purpose })
      : await ports.promptUnsaved();
    const action = decideUnsavedGuard(true, choice);
    if (action === GUARD_ACTION.Abort) return false;
    if (replacement !== undefined && !replacement.isCurrent()) return false;
    if (action === GUARD_ACTION.Proceed) return true;
    if (!dirty) return false;
    const saved = await ports.save();
    if (decideAfterSave(saved) !== GUARD_ACTION.Proceed) return false;
    // 描きかけなどは、差し替えが成功したときだけ破棄する。保存中に別の変更が入ったら、
    // もう一度は聞かず、元の文書を保つ。
    if (hasDraft) {
      await ports.settleSaves();
      return replacement.isCurrent() && !ports.isDirty();
    }
  }
}
