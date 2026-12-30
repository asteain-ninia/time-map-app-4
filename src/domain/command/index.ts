// コマンドと履歴の公開窓口。

export {
  EMPTY_COMMAND_RESULT,
  createCommandResult,
} from './result';

export {
  type Command,
  type CommandOutcome,
  defineCommandKind,
  COMPOSITE_COMMAND_KIND,
  createCompositeCommand,
  createStateSwapCommand,
  isCompositeCommand,
} from './command';

export {
  type History,
  createHistory,
  canUndo,
  canRedo,
  execute,
  undo,
  redo,
} from './history';
