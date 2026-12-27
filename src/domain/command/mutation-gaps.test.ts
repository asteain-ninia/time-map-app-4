// 変異検査で見つけたテストの抜け漏れ: 上限ちょうどの長さの取り消し履歴は、上限を同じ値で設定し
// 直しても作り直さない。

import { describe, expect, it } from 'vitest';

import { createCommandResult } from './result';
import { defineCommandKind, type Command } from './command';
import { createHistory, execute, withLimit } from './history';

const KIND = defineCommandKind('test/noop');

function noopCommand(label: string): Command<number> {
  const outcome = (state: number) => ({ state, result: createCommandResult({}) });
  return { kind: KIND, label, execute: outcome, undo: outcome, redo: outcome };
}

describe('withLimit', () => {
  it('列の長さが上限ちょうどなら、列そのものは作り直さない', () => {
    let h = createHistory(0, 2);
    h = execute(h, noopCommand('a')).history;
    h = execute(h, noopCommand('b')).history;
    expect(h.undoStack).toHaveLength(2);
    expect(withLimit(h, 2).undoStack).toBe(h.undoStack);
  });
});
