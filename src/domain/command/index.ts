// U12: 純粋なコマンド基盤と 2 スタックによる「元に戻す / やり直す」機能。
//
// コマンドの契約（コマンドと結果）、1 つの取り消し単位として扱う合成コマンドのファクトリ、
// 不変の 2 スタック履歴とその純粋な操作をまとめて公開する。
// すべてフレームワーク非依存で、`domain` 層内に閉じる（技術方針 2.13）。

export {
  type CommandResult,
  EMPTY_COMMAND_RESULT,
  createCommandResult,
  mergeCommandResults,
} from './result';

export {
  type Command,
  type CommandOutcome,
  type CommandKind,
  defineCommandKind,
  COMPOSITE_COMMAND_KIND,
  createCompositeCommand,
  createStateSwapCommand,
  isCompositeCommand,
} from './command';

export {
  type History,
  type HistoryStep,
  DEFAULT_HISTORY_LIMIT,
  createHistory,
  canUndo,
  canRedo,
  execute,
  undo,
  redo,
  clearRedo,
  withLimit,
  executeIfChanged,
} from './history';
