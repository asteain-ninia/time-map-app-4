// 純粋コマンドの契約である（技術方針 2.6: 純粋なコマンドが新しいドメイン状態を返し、
// Immer で不変更新し、2 つのスタックで元に戻す／やり直すを実現する）。
// U12 はこの契約と実行・履歴の基盤だけを定義し、個別の編集コマンドはこの契約に沿って別の部分で
// 実装する（仕様書のスコープ「やらないこと」）。
//
// コマンドは、不透明なドメイン状態のルート型 `S` についてジェネリックである。
// 具体的な状態構造は U03 が所有するため、U12 はそこに踏み込まない（仕様書の依存「U03 の具体的な内部
// 表現に踏み込まず、ルート状態を不変に受け渡す純粋関数として閉じる」）。
// そのためコマンドは、状態全体のディープコピーはせず、実装側で Immer の構造共有を使いながら
// （技術方針 2.6、リスク R4）、`S` を不変値として受け取って返す。

import type { CommandResult } from './result';
import { createCommandResult, mergeCommandResults } from './result';

/**
 * コマンドの適用または取り消しの結果である。新しいドメイン状態と、どの要素に影響があったかを示す
 * 結果情報を持つ（教訓 5.11 / 5.23）。
 */
export interface CommandOutcome<S> {
  readonly state: S;
  readonly result: CommandResult;
}

/**
 * コマンドは、純粋かつ可逆な状態遷移である。
 *
 * `execute`・`undo`・`redo` はすべて純粋であり、同じ入力状態に対して同じ出力状態と結果を返す（決定
 * 性、受け入れ基準 1）。入力状態を変更しない。`redo` は `execute` が最初に生成した要素 ID と同じ ID
 * を復元する必要があり、ID を再生成してはならない（教訓 5.20）。
 * `undo` と `redo` を決定的な再生にするため、必要な復元用データ（初回生成の ID を含む）は構築
 * 時または実行時に保持しておく。
 *
 * `kind` は定数やファクトリ経由の型付き判別子であり、表示用の素の文字列ではない（教訓 5.19）。
 */
export interface Command<S> {
  readonly kind: CommandKind;
  /** 内部識別子（英語）である。画面に表示する日本語は UI 側の写像表で付ける。分岐には使わない。 */
  readonly label: string;
  execute(state: S): CommandOutcome<S>;
  undo(state: S): CommandOutcome<S>;
  redo(state: S): CommandOutcome<S>;
}

/**
 * コマンド種別の判別子である。各部分は {@link defineCommandKind} を使って、
 * このブランド付き文字列型のメンバーとして種別を登録する。
 * 分岐では素の文字列リテラルを使わない（教訓 5.19）。
 */
declare const CommandKindBrand: unique symbol;
export type CommandKind = string & { readonly [CommandKindBrand]: 'CommandKind' };

/**
 * コマンド種別の定数を定義する。種別文字列を生成する唯一の場所であり、作成・実行・元に
 * 戻す・やり直す・検索のすべてで同じ値を参照する（教訓 5.19 検出: "use the same value on every path
 * "）。
 */
export function defineCommandKind(raw: string): CommandKind {
  return raw as CommandKind;
}

/** 合成コマンド（単一の元に戻す単位）用の予約済み種別である。 */
export const COMPOSITE_COMMAND_KIND = defineCommandKind('composite');

/**
 * 順序付きのサブコマンドから合成コマンドを作成する。合成コマンドは分割できない単一の元に戻す
 * 単位である（FR-73 / FR-94）。1 回の実行ですべてのサブコマンドを順に適用し、
 * 1 回の取り消しで逆順に戻し、1 回のやり直しで順に再適用する。
 * 公開操作が合成コマンド全体に対するものだけなので、一部だけを元に
 * 戻したりやり直したりすることはできない（受け入れ基準 3「不可分」）。
 *
 * 合成コマンドの結果は {@link mergeCommandResults} でサブコマンドの結果を集約する
 * （受け入れ基準 4）。そのため、合成内で作成されてから削除された一時的な ID は、
 * 作成にも存続にも数えられない。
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
        if (cmd === undefined) continue; // `noUncheckedIndexedAccess` 対策であり到達しない。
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
 * 状態を丸ごと入れ替える 1 手分のコマンドである。確定前の状態 `baseline` と確定後の状態
 * `finalState` を保持する。execute と redo は確定後の状態と正方向の結果を、
 * undo は確定前の状態と逆方向の結果を返し、渡された状態は読まない。
 * 状態が不変なため、保持した値を返すだけで決定的な再生になる（教訓 5.20）。
 * 合成コマンドで包むことで、分割できない 1 つの元に戻す単位にする（FR-73 / FR-94）。
 *
 * 逆方向の結果は正方向の結果から作成する。作成された地物は削除され、削除された地物は戻るため、
 * `created` と `deleted` を入れ替える。存続地物と通知対象の集合（`touched`）は正方向と同じであり、
 * 確定・元に戻す・やり直しが同じ要素を通知する（教訓 5.23）。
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
