// 2 つのスタックによる「元に戻す / やり直す」履歴（FR-73 / FR-74 / FR-94）。
// 不変の値と純粋な操作として実装する。各操作は現在の履歴の値を受け取り、新しい履歴の値を返す。
// 元の値は変更しないため、テストで操作前後の状態を直接比較できる（受け入れ基準 1 / 2 / 3、
// 技術方針 2.6）。
//
// メモリ使用量: 履歴はコマンドと現在のルート状態だけを保持する。
// コマンドは構造を共有した状態や可逆操作のデータを保持する。
// エントリごとに状態全体を深くコピーすることはない（技術方針 リスク R4 / NFR 5.2）。
// 各コマンドの実装で Immer の構造共有を使うため、5,000 オブジェクト規模でもスタックの負荷を低く
// 抑えられる。

import type { Command, CommandOutcome } from './command';
import type { CommandResult } from './result';
import { EMPTY_COMMAND_RESULT } from './result';

/** `undoStack` の深さの上限の既定値（FR-74）。{@link createHistory} で変更できる。 */
export const DEFAULT_HISTORY_LIMIT = 100;

/**
 * 不変の 2 スタック履歴の値。`state` は現在のドメイン状態のルートである。
 * `undoStack` は適用済みのコマンドを古い順から新しい順で保持する。
 * `redoStack` は取り消されて再適用を待つコマンドを保持する。
 * `limit` は `undoStack` の深さの上限である。
 */
export interface History<S> {
  readonly state: S;
  readonly undoStack: ReadonlyArray<Command<S>>;
  readonly redoStack: ReadonlyArray<Command<S>>;
  readonly limit: number;
}

/** 履歴の遷移結果。新しい履歴と、その操作の結果を持つ。 */
export interface HistoryStep<S> {
  readonly history: History<S>;
  /** 遷移時のコマンド結果。何も起きなかった場合は空の結果になる。 */
  readonly result: CommandResult;
}

/**
 * `initialState` をルートとする新しい履歴を作成する。`limit` のデフォルト値は
 * {@link DEFAULT_HISTORY_LIMIT} であり、設定を変更できる（FR-74「設定変更可」）。
 * `limit` が 1 未満の場合は 1 に補正する。
 */
export function createHistory<S>(
  initialState: S,
  limit: number = DEFAULT_HISTORY_LIMIT,
): History<S> {
  return {
    state: initialState,
    undoStack: [],
    redoStack: [],
    limit: Math.max(1, Math.floor(limit)),
  };
}

/**
 * 元に戻すコマンドが 1 件以上ある場合に真を返す。FR-74 のメニューやショートカットの有効化判定に
 * 使う。
 */
export function canUndo<S>(history: History<S>): boolean {
  return history.undoStack.length > 0;
}

/**
 * やり直すコマンドが 1 件以上ある場合に真を返す。FR-74 のメニューやショートカットの有効化判定に
 * 使う。
 */
export function canRedo<S>(history: History<S>): boolean {
  return history.redoStack.length > 0;
}

/**
 * `undoStack` が `limit` を超えないように、最も古い側から要素を取り除く（FR-74「上限到達時は最古の
 * 操作から破棄する」）。追加処理で使う純粋な補助関数である。
 */
function trimUndoStack<S>(
  stack: ReadonlyArray<Command<S>>,
  limit: number,
): ReadonlyArray<Command<S>> {
  if (stack.length <= limit) return stack;
  // 先頭の古い要素を取り除く。
  return stack.slice(stack.length - limit);
}

/**
 * 新しいコマンドを実行し、1 つの取り消し単位として追加する。
 * 現在の状態にコマンドを適用して `undoStack` に積み、上限を超えた場合は最も古い要素から破棄する。
 * あわせて `redoStack` をすべて空にする（FR-74「新しい編集操作実行時はリドゥスタックを全破棄」）。
 * 合成コマンドは 1 件のエントリとして積まれるため、分割できない 1 つの取り消し単位になる（FR-73 /
 * FR-94）。
 */
export function execute<S>(
  history: History<S>,
  command: Command<S>,
): HistoryStep<S> {
  const outcome: CommandOutcome<S> = command.execute(history.state);
  const undoStack = trimUndoStack(
    [...history.undoStack, command],
    history.limit,
  );
  return {
    history: {
      state: outcome.state,
      undoStack,
      redoStack: [], // 新しい編集操作を実行すると `redoStack` をすべて破棄する（FR-74）。
      limit: history.limit,
    },
    result: outcome.result,
  };
}

/**
 * 直前のコマンドを取り消す。コマンドを `undoStack` から取り出して状態を戻し、`redoStack` に積む。
 * `undoStack` が空の場合は何もしない。同じ履歴の値と空の結果を返すため、呼び出し側は
 * {@link canUndo} で実行可否を判定できる（FR-74）。
 */
export function undo<S>(history: History<S>): HistoryStep<S> {
  const command = history.undoStack[history.undoStack.length - 1];
  if (command === undefined) {
    return { history, result: EMPTY_COMMAND_RESULT };
  }
  const outcome = command.undo(history.state);
  return {
    history: {
      state: outcome.state,
      undoStack: history.undoStack.slice(0, -1),
      redoStack: [...history.redoStack, command],
      limit: history.limit,
    },
    result: outcome.result,
  };
}

/**
 * 直前に取り消したコマンドをやり直す。コマンドを `redoStack` から取り出して状態を再適用し、
 * `undoStack` に積み直す。`redo` はコマンドが保持している、最初の実行で採番した ID を復元する
 * （教訓 5.20）。`redoStack` が空の場合は何もしない（FR-74）。
 */
export function redo<S>(history: History<S>): HistoryStep<S> {
  const command = history.redoStack[history.redoStack.length - 1];
  if (command === undefined) {
    return { history, result: EMPTY_COMMAND_RESULT };
  }
  const outcome = command.redo(history.state);
  return {
    history: {
      state: outcome.state,
      undoStack: trimUndoStack(
        [...history.undoStack, command],
        history.limit,
      ),
      redoStack: history.redoStack.slice(0, -1),
      limit: history.limit,
    },
    result: outcome.result,
  };
}

/** `undoStack` と状態は変更せず、`redoStack` だけを空にする純粋関数である。 */
export function clearRedo<S>(history: History<S>): History<S> {
  if (history.redoStack.length === 0) return history;
  return { ...history, redoStack: [] };
}

/**
 * `undoStack` の深さの上限を新しい値にした履歴を返す（FR-74「設定で変更可能」）。
 * 新しい上限が現在の `undoStack` の件数より小さい場合は、最も古い要素を即座に破棄する。
 * `limit` が 1 未満の場合は 1 に補正する。
 */
export function withLimit<S>(history: History<S>, limit: number): History<S> {
  const clamped = Math.max(1, Math.floor(limit));
  return {
    ...history,
    limit: clamped,
    undoStack: trimUndoStack(history.undoStack, clamped),
  };
}

/**
 * 現在の基準値に対して実質的な変更がある場合にだけコマンドを実行する。
 * 教訓 5.24 のとおり、blur や Enter などの確定ハンドラーで変更のない空のエントリを履歴に
 * 積まないための関数である。
 *
 * `isNoOp` は呼び出し側が渡し、フォーム同期と同じ元データから導出する（教訓 5.24「baseline は
 * フォーム同期と同一ソースから導出する」）。`isNoOp` が真を返した場合は履歴を変更せず、
 * 空の結果を返す。コマンドは実行されず、履歴にも追加されない。
 */
export function executeIfChanged<S>(
  history: History<S>,
  command: Command<S>,
  isNoOp: (currentState: S) => boolean,
): HistoryStep<S> {
  if (isNoOp(history.state)) {
    return { history, result: EMPTY_COMMAND_RESULT };
  }
  return execute(history, command);
}
