// UI layer (U39): the unsaved-changes guard for destructive operations (FR-107).
//
// One guard, three contexts (spec §B): new-file load, app quit, and new-project
// start ALL pass through {@link decideUnsavedGuard} / {@link runUnsavedGuard}.
// 教訓 5.6 適用: the guard fires on the RESULT STATE「dirty かつ破壊的に状態を置き
// 換える操作」, never per-entry-path. The three callers (and the load entry's
// menu / shortcut / D&D sub-paths) funnel through the SAME guard, so no path can
// silently skip the warning (受け入れ基準 2 / 注意点「経路ごとに別ゲートを書かない」).
//
// TESTABILITY (受け入れ基準 7 / 教訓 5.41): the branch logic is split into a PURE
// decision ({@link decideUnsavedGuard}: dirty × 3-choice → next action) and a thin
// async runner ({@link runUnsavedGuard}) that calls injected ports (show dialog /
// save). The decision is unit-testable with no Electron / OS dialog; the runner is
// testable with mock ports. The OS dialog itself is the only un-unit-testable part
// (covered by E2E, spec §依存 U20 modal).

// --- the user's 3-choice (spec §B 3 択) -------------------------------------

/**
 * The user's response to the unsaved-changes warning (保存 / 保存せず続行 /
 * キャンセル). A constant vocabulary so callers branch on values, not literals
 * (教訓 5.19).
 */
export const UNSAVED_CHOICE = {
  /** 保存: save first, then continue ONLY if the save succeeds (spec §B). */
  Save: 'save',
  /** 保存せず続行: discard unsaved changes and continue. */
  Discard: 'discard',
  /** キャンセル: abort the operation, keep current state. */
  Cancel: 'cancel',
} as const;

export type UnsavedChoice = (typeof UNSAVED_CHOICE)[keyof typeof UNSAVED_CHOICE];

/**
 * 確認の目的。文書の入れ替え（開く・新規・ドロップ）と終了で、
 * 数える下書きと判定は同じ 1 本を通し、文言だけを分ける。
 */
export const GUARD_PURPOSE = {
  Replacement: 'replacement',
  Quit: 'quit',
} as const;

export type GuardPurpose = (typeof GUARD_PURPOSE)[keyof typeof GUARD_PURPOSE];

// --- the guard's decision (what the caller must do next) ---------------------

/**
 * What the destructive operation must do next, decided purely from the dirty flag
 * and (when dirty) the user's choice + the save outcome. `proceed` ⇒ run the
 * destructive operation; `abort` ⇒ keep current state (protect unsaved data).
 */
export const GUARD_ACTION = {
  /** Continue with the destructive operation. */
  Proceed: 'proceed',
  /** Stop; keep the current (possibly unsaved) state. */
  Abort: 'abort',
  /** dirty + 保存 chosen: the caller must save, then re-decide on the outcome. */
  SaveThenDecide: 'save-then-decide',
} as const;

export type GuardAction = (typeof GUARD_ACTION)[keyof typeof GUARD_ACTION];

/**
 * The PURE first-stage decision (受け入れ基準 7): given dirty and (optionally) the
 * user's choice, decide the next action WITHOUT performing any I/O.
 *   - not dirty                 → Proceed directly (no dialog, 受け入れ基準 2 末項).
 *   - dirty, choice undefined   → caller must show the dialog (returns Abort as a
 *                                  safe placeholder until a choice is supplied).
 *   - dirty + キャンセル         → Abort (keep current state).
 *   - dirty + 保存せず続行       → Proceed (discard).
 *   - dirty + 保存              → SaveThenDecide (save, then re-decide on outcome).
 *
 * `dirty === false` short-circuits BEFORE the choice is consulted, so a clean
 * project never shows a dialog (教訓 5.18: dirty is the real gate, not a falsy
 * choice).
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

/**
 * The PURE post-save decision (spec §B 「保存成功時のみ続行」, 注意点「保存失敗時の
 * 保護」): after the 保存 branch ran a save, continue ONLY if it succeeded. A
 * failed / cancelled save aborts the destructive operation so unsaved data is
 * never silently discarded (受け入れ基準 2).
 */
export function decideAfterSave(saveSucceeded: boolean): GuardAction {
  return saveSucceeded ? GUARD_ACTION.Proceed : GUARD_ACTION.Abort;
}

// --- the thin async runner (mockable ports, 教訓 5.41) ----------------------

/** Ports the runner calls; injected so the runner is testable without Electron. */
export interface ReplacementPrompt {
  readonly dirty: boolean;
  readonly drawing: boolean;
  readonly property: boolean;
  /** 一覧のその場編集（F2）の打ちかけ（所有者の決まり 2026-12-20）。 */
  readonly ledger: boolean;
  /** 設定の画面で変えて［保存］していない値（B447。終了のときだけ数える）。 */
  readonly settings?: boolean;
  /** 重なりの画面で止まっている、描いた形の無い変更（B456）。 */
  readonly pausedChange?: boolean;
  /** 確定の計算が終わっていない移動・頂点の削除（B490）。 */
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
  /** Is the project currently dirty (unsaved)? Single basis (spec §B / 教訓 5.24). */
  readonly isDirty: () => boolean;
  /** Show the 3-choice warning dialog (U20 modal); resolves with the choice. */
  readonly promptUnsaved: (replacement?: ReplacementPrompt) => Promise<UnsavedChoice>;
  /** Perform a save (保存/必要なら名前を付けて保存). Resolves true iff it succeeded. */
  readonly save: () => Promise<boolean>;
  /**
   * 実行中の保存処理（待機列に並んでいるものも含む）がすべて終わるまで待つ（B202 (b)）。書き込み中は、
   * 未保存の印がディスクの内容を表していない。書き込み中に保存前の状態へ取り消すと印が消えるが、
   * ディスクには取り消した編集を含む内容が書き込まれるためである。書き込みが終われば、保存処理側が印を
   * 設定し直すので、印は保存処理が完了してから確認する。
   */
  readonly settleSaves: () => Promise<void>;
}

/**
 * Run the full guard for one destructive operation and resolve whether the caller
 * may proceed. EVERY destructive path (load / quit / new) awaits this single
 * function (教訓 5.6). It composes the pure decisions above with the injected
 * ports so the ONLY non-pure parts are the dialog + save calls.
 *
 *   (first) wait for in-flight saves to settle, so dirty describes the disk (B202 (b)).
 *   not dirty            → true (no dialog).
 *   dirty → prompt:
 *     キャンセル          → false (keep state).
 *     保存せず続行        → true (discard).
 *     保存 → save:
 *       failure/cancel   → false (protect unsaved data, 注意点「保存失敗時の保護」).
 *       success          → 印を見直す。書いている間に入った編集で未保存なら、もう一度聞く
 *                          （B202 (a)。見直さずに進むと、その編集は聞かれずに消える）。
 *                          未保存でなければ true (continue).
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
    // B35: まとめて確認した下書きには手を付けず、切り替えが成功したときだけ破棄する。保存中に別の
    // 変更が入ったら、確認ダイアログを再表示せずに元の文書を保つ。
    if (hasDraft) {
      await ports.settleSaves();
      return replacement.isCurrent() && !ports.isDirty();
    }
  }
}
