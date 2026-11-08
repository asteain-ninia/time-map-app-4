// B39: 重なりの板を通った追加で上位領域を整えられなかったとき、解消の文と句点で区切ってつなぐ
// （審査 review-b39 の指摘 4。以前は「…（1000年）地物を追加しました」と句点なしでつながった）。
import { describe, expect, it } from 'vitest';

import { APP_STRINGS } from './strings';

describe('APP_STRINGS.resolvedThenAddParentNotSettled', () => {
  it('解消の文の後ろに句点を打ってから、整えられなかった 1 文をつなぐ', () => {
    const text = APP_STRINGS.resolvedThenAddParentNotSettled('AとBの重なりを解消しました（1000年）');
    expect(text.startsWith('AとBの重なりを解消しました（1000年）。地物を追加しました。')).toBe(true);
    expect(text.endsWith(APP_STRINGS.addParentNotSettled)).toBe(true);
  });
});
