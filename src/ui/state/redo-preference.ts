// 確定時に選んだ次の対象を、コマンドごとに保持する。やり直しではコマンドだけが再生されるため、
// 保持しておかないと選択が戻らない。コマンド本体には含めない（ドメインに画面の都合を持ち
// 込まない）。WeakMap のため、履歴から外れたコマンドの分は一緒に消える。

import type { Command, History } from '../../domain/command/index';
import type { VertexId } from '../../domain/ids';
import type { NextTargetPreference } from '../../domain/selection/index';

/** 確定のときに選んだ次の対象。 */
export type CommitPreference = NextTargetPreference;

export interface RedoPreferenceRegistry<S> {
  remember(command: Command<S>, preference: CommitPreference | undefined): void;
  /** 次のやり直しで再生されるコマンドの分。無ければ `undefined`。 */
  preferenceForNextRedo(history: History<S>): CommitPreference | undefined;
  /**
   * 次の取り消しに渡す、頂点の番号の逆向きの対応（新しい番号→元の番号）。渡さないと、
   * 番号の替わった頂点の選択が外れる。番号が替わらない確定なら `undefined`。
   */
  preferenceForNextUndo(history: History<S>): CommitPreference | undefined;
}

export function createRedoPreferenceRegistry<S>(): RedoPreferenceRegistry<S> {
  const byCommand = new WeakMap<Command<S>, CommitPreference>();
  return {
    remember(command, preference): void {
      if (preference !== undefined) byCommand.set(command, preference);
    },
    preferenceForNextRedo(history): CommitPreference | undefined {
      const command = history.redoStack[history.redoStack.length - 1];
      return command === undefined ? undefined : byCommand.get(command);
    },
    preferenceForNextUndo(history): CommitPreference | undefined {
      const command = history.undoStack[history.undoStack.length - 1];
      const renames = command === undefined ? undefined : byCommand.get(command)?.vertexRenames;
      if (renames === undefined || renames.size === 0) return undefined;
      const inverse = new Map<VertexId, VertexId[]>();
      for (const [from, to] of renames) {
        const candidates = inverse.get(to);
        if (candidates === undefined) inverse.set(to, [from]);
        else candidates.push(from);
      }
      return { undoVertexRenameCandidates: inverse };
    },
  };
}
