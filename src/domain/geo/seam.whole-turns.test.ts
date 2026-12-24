import { describe, expect, it } from 'vitest';

import { wholeTurnsOver } from './seam';

describe('wholeTurnsOver — 形を何度ずらせば範囲にかかるか', () => {
  it.each<[string, readonly [number, number, number, number], readonly number[]]>([
    ['ずらさずにかかる', [0, 10, 5, 6], [0]],
    ['日付変更線の向こう', [-180, -170, 179, 181], [360]],
    ['何周も離れた範囲', [-180, -170, 899, 901], [1080]],
    ['西へ離れた範囲', [170, 180, -901, -899], [-1080]],
    ['端で接するだけ', [0, 10, 370, 380], [360]],
    ['どの周でもかからない', [0, 10, 20, 30], []],
    ['広い形は 2 つ以上の周でかかる（ずらさない周に近い順）', [-179, 179, -200, 200], [0, -360, 360]],
    ['範囲が有限でない', [Infinity, -Infinity, 0, 1], []],
  ])('%s', (_name, args, expected) => {
    expect(wholeTurnsOver(...args).map((dx) => dx + 0)).toEqual(expected);
  });
});
