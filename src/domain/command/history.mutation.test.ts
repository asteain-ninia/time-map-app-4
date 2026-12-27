// 変異検査（history.ts 全体38件、土台 master a1d9178f）で見つけた検査の穴。
// 直接関わる検査3ファイル35件と、広い範囲6ファイル85件でも残った4件を落とす。
// 本体の変更は無い。

import { describe, expect, it } from 'vitest';

import { createCommandResult } from './result';
import { defineCommandKind, type Command } from './command';
import {
  clearRedo,
  createHistory,
  execute,
  redo,
  undo,
  withLimit,
} from './history';

const KIND = defineCommandKind('test/history-mutation');

// 実行・取り消し・やり直しで結果がすべて異なるコマンド。やり直しは最初の実行で採番した ID を
// 復元する（教訓 5.20）ため、実際の処理では実行とやり直しの挙動が異なることがある。
function distinctCommand(): Command<number> {
  const step = (delta: number) => (state: number) => ({
    state: state + delta,
    result: createCommandResult({}),
  });
  return {
    kind: KIND,
    label: 'distinct',
    execute: step(10),
    undo: step(-10),
    redo: step(1),
  };
}

describe('history 変異検査の穴', () => {
  it('やり直しは execute ではなく redo を呼ぶ', () => {
    let h = createHistory(0);
    h = execute(h, distinctCommand()).history;
    expect(h.state).toBe(10);
    h = undo(h).history;
    expect(h.state).toBe(0);
    h = redo(h).history;
    expect(h.state).toBe(1);
  });

  it('上限に小数を渡すと切り捨てる（作るとき）', () => {
    expect(createHistory(0, 2.9).limit).toBe(2);
  });

  it('上限に小数を渡すと切り捨てる（置き直すとき）', () => {
    expect(withLimit(createHistory(0), 2.9).limit).toBe(2);
  });

  it('やり直しの列が空なら clearRedo は履歴そのものを作り直さない', () => {
    const h = createHistory(0);
    expect(clearRedo(h)).toBe(h);
  });
});
