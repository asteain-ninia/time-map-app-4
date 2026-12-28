// id ヘルパーの検査。stringTupleKey は、区切り文字を含む id の組でも境目が 1 通りに決まること
// （B308: 区切り文字でつなぐだけだと別の組が同じキーになった）。

import { describe, expect, it } from 'vitest';

import { stringTupleKey } from './ids';

describe('stringTupleKey', () => {
  it('区切りの文字の位置が違う組は別の鍵になる', () => {
    expect(stringTupleKey(['a', 'b|c'])).not.toBe(stringTupleKey(['a|b', 'c']));
    expect(stringTupleKey(['x', 'y\u0000z'])).not.toBe(stringTupleKey(['x\u0000y', 'z']));
    expect(stringTupleKey(['a->b', 'c'])).not.toBe(stringTupleKey(['a', 'b->c']));
  });

  it('同じ組は同じ鍵、要素の数や null の位置が違えば別の鍵になる', () => {
    expect(stringTupleKey(['a', 'b'])).toBe(stringTupleKey(['a', 'b']));
    expect(stringTupleKey(['a'])).not.toBe(stringTupleKey(['a', '']));
    expect(stringTupleKey([null, 'a'])).not.toBe(stringTupleKey(['', 'a']));
  });
});
