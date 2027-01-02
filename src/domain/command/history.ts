// 元に戻す・やり直すの履歴。どの関数も、渡された履歴を変えずに新しい履歴を返す。

import type { Command, CommandOutcome } from './command';
import type { CommandResult } from './result';
import { EMPTY_COMMAND_RESULT } from './result';

/** 元に戻せる回数の既定値。 */
export const DEFAULT_HISTORY_LIMIT = 100;

/** 履歴。`undoStack` は古い順。 */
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

/** 新しい履歴を作る。`limit` が 1 未満なら 1 にする。 */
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

/** 元に戻せる操作があるか。 */
export function canUndo<S>(history: History<S>): boolean {
  return history.undoStack.length > 0;
}

/** やり直せる操作があるか。 */
export function canRedo<S>(history: History<S>): boolean {
  return history.redoStack.length > 0;
}

/** 上限を超えた分を、古いものから捨てる。 */
function trimUndoStack<S>(
  stack: ReadonlyArray<Command<S>>,
  limit: number,
): ReadonlyArray<Command<S>> {
  if (stack.length <= limit) return stack;
  // 先頭の古い要素を取り除く。
  return stack.slice(stack.length - limit);
}

/** コマンドを実行して履歴に積む。やり直しの分は捨てる。 */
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
      redoStack: [], // 新しい編集操作を実行すると `redoStack` をすべて破棄する。
      limit: history.limit,
    },
    result: outcome.result,
  };
}

/** 直前の操作を元に戻す。無ければ、同じ履歴を返す。 */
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

/** 直前に戻した操作をやり直す。無ければ、同じ履歴を返す。 */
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

/** 元に戻せる回数の上限を変える。超えた分は古いものから捨てる。`limit` が 1 未満なら 1 にする。 */
export function withLimit<S>(history: History<S>, limit: number): History<S> {
  const clamped = Math.max(1, Math.floor(limit));
  return {
    ...history,
    limit: clamped,
    undoStack: trimUndoStack(history.undoStack, clamped),
  };
}
