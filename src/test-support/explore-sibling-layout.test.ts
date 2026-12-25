import { describe, expect, it } from 'vitest';
import { fitHalf, scaleSiblingSquares } from '../../e2e/__bughunt__/scene-layout';

describe('r4探索台本の左右の内側面', () => {
  it.each([
    [1240, 500, 130, 40, 72],
    [940, 416, 130, 40, 72],
    [940, 320, 120, 37, 66],
    [940, 306, 113, 35, 63],
    [940, 304, 112, 34, 62],
    [940, 300, 110, 34, 61],
    [940, 280, 100, 31, 55],
    [540, 500, 95, 29, 53],
    [400, 500, 60, 18, 33],
  ])('箱 %i×%i に収める', (width, height, expectedParent, expectedHalf, expectedOffset) => {
    const parentHalf = fitHalf({ x: 0, y: 0, width, height }, 130,
      { avoidTopChrome: true, pierceExtra: 30, min: 60, name: 'r4-exclave' });
    expect(parentHalf).toBe(expectedParent);
    const { half, offset } = scaleSiblingSquares(parentHalf, 130, 40, 72);
    expect({ half, offset }).toEqual({ half: expectedHalf, offset: expectedOffset });
    expect(parentHalf - offset - half).toBeGreaterThan(0);
    expect(offset - half).toBeGreaterThan(0);
    // B2 の y=-8 の水平切断が両方の内側面を通る。
    expect(half).toBeGreaterThan(8);
  });

  it('全ての許容親半径（整数）で丸めても内側に隙間が残る', () => {
    for (let parentHalf = 60; parentHalf <= 130; parentHalf += 1) {
      const { half, offset } = scaleSiblingSquares(parentHalf, 130, 40, 72);
      expect(parentHalf - offset - half).toBeGreaterThan(0);
      expect(offset - half).toBeGreaterThan(0);
    }
  });

  it('接触・重なりや小さすぎる面を黙って許さない', () => {
    expect(() => fitHalf({ x: 0, y: 0, width: 380, height: 500 }, 130,
      { avoidTopChrome: true, pierceExtra: 30, min: 60, name: 'r4-exclave' })).toThrow('最小');
    expect(() => scaleSiblingSquares(130, 130, 40, 90)).toThrow('do not fit');
    expect(() => scaleSiblingSquares(130, 130, 40, 40)).toThrow('do not fit');
    expect(() => scaleSiblingSquares(1, 130, 40, 72)).toThrow('do not fit');
  });
});
