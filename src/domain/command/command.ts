// 元に戻せる操作（コマンド）の型。コマンドは状態 `S` の中身を知らず、受け取った状態を変えずに新しい
// 状態を返す。

import type { CommandResult } from './result';
import { createCommandResult, mergeCommandResults } from './result';

/** コマンドを適用した結果。新しい状態と、影響のあった要素。 */
export interface CommandOutcome<S> {
  readonly state: S;
  readonly result: CommandResult;
}

/**
 * 元に戻せる操作。`execute`・`undo`・`redo` は、同じ状態を渡せばいつも同じ結果を返し、
 * 渡された状態を変えない。`redo` は、`execute` が最初に付けた id を使い、付け直さない。
 */
export interface Command<S> {
  readonly kind: CommandKind;
  /** 内部の名前。画面に出す日本語は UI 側の表が決める。 */
  readonly label: string;
  execute(state: S): CommandOutcome<S>;
  undo(state: S): CommandOutcome<S>;
  redo(state: S): CommandOutcome<S>;
}

/** コマンドの種類。{@link defineCommandKind} で作る。 */
declare const CommandKindBrand: unique symbol;
export type CommandKind = string & { readonly [CommandKindBrand]: 'CommandKind' };

/** コマンドの種類を定義する。 */
export function defineCommandKind(raw: string): CommandKind {
  return raw as CommandKind;
}

/** 合成コマンド（単一の元に戻す単位）用の予約済み種別である。 */
export const COMPOSITE_COMMAND_KIND = defineCommandKind('composite');

/**
 * 複数のコマンドを、1 回で元に戻せる 1 つのコマンドにまとめる。元に戻すときは逆の順に戻す。結果は
 * {@link mergeCommandResults} でまとめる。
 */
export function createCompositeCommand<S>(
  label: string,
  subCommands: ReadonlyArray<Command<S>>,
): Command<S> {
  return {
    kind: COMPOSITE_COMMAND_KIND,
    label,
    execute(state: S): CommandOutcome<S> {
      let current = state;
      const results: CommandResult[] = [];
      for (const cmd of subCommands) {
        const outcome = cmd.execute(current);
        current = outcome.state;
        results.push(outcome.result);
      }
      return { state: current, result: mergeCommandResults(results) };
    },
    undo(state: S): CommandOutcome<S> {
      let current = state;
      const results: CommandResult[] = [];
      // 最後に適用したサブコマンドから順に取り消すため、逆順に処理する。
      for (let i = subCommands.length - 1; i >= 0; i -= 1) {
        const cmd = subCommands[i];
        if (cmd === undefined) continue;
        const outcome = cmd.undo(current);
        current = outcome.state;
        results.push(outcome.result);
      }
      return { state: current, result: mergeCommandResults(results) };
    },
    redo(state: S): CommandOutcome<S> {
      let current = state;
      const results: CommandResult[] = [];
      for (const cmd of subCommands) {
        const outcome = cmd.redo(current);
        current = outcome.state;
        results.push(outcome.result);
      }
      return { state: current, result: mergeCommandResults(results) };
    },
  };
}

/**
 * 状態を丸ごと入れ替えるコマンド。確定の前の `baseline` と、後の `finalState` を持つ。
 * 渡された状態は読まない。
 *
 * 元に戻すときの結果は、作成と削除を入れ替えたものになる。`touched` は、
 * 実行・元に戻す・やり直すで同じである。
 */
export function createStateSwapCommand<S>(
  kind: CommandKind,
  label: string,
  baseline: S,
  finalState: S,
  forward: CommandResult,
): Command<S> {
  const backward = createCommandResult({
    created: forward.deleted,
    survived: forward.survived,
    deleted: forward.created,
    touched: forward.touched,
  });
  const swap: Command<S> = {
    kind,
    label,
    execute: () => ({ state: finalState, result: forward }),
    undo: () => ({ state: baseline, result: backward }),
    redo: () => ({ state: finalState, result: forward }),
  };
  return createCompositeCommand(label, [swap]);
}

/** コマンドが合成コマンド（分割できない単一の元に戻す単位）であれば true を返す。 */
export function isCompositeCommand<S>(command: Command<S>): boolean {
  return command.kind === COMPOSITE_COMMAND_KIND;
}
