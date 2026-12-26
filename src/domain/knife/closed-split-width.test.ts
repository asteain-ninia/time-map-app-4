import { describe, expect, it } from 'vitest';
import { createCoordinate } from '../coordinate';
import { QUANTIZE_SCALE } from '../geometry/quantize';
import { ringHasOneCellWidth } from './closed-split-width';

type Point = readonly [number, number];
const ring = (points: readonly Point[]) =>
  points.map(([x, y]) => createCoordinate(x / QUANTIZE_SCALE, y / QUANTIZE_SCALE));

/** 独立の検算。凸包を作らず、全ての点の組の方向について全点の射影幅を調べる。
 * 最小幅を実現する凸包の辺の方向も、この候補に必ず含まれる。
 */
function reference(points: readonly Point[]): boolean {
  if (points.length < 3) return false;
  let nonzero = false;
  for (const [ax, ay] of points) for (const [bx, by] of points) {
    const dx = BigInt(bx) - BigInt(ax), dy = BigInt(by) - BigInt(ay);
    const length2 = dx * dx + dy * dy;
    if (length2 === 0n) continue;
    nonzero = true;
    let min = 0n, max = 0n;
    for (const [px, py] of points) {
      const value = dx * (BigInt(py) - BigInt(ay)) - dy * (BigInt(px) - BigInt(ax));
      if (value < min) min = value;
      if (value > max) max = value;
    }
    const span = max - min;
    if (span * span < length2) return false;
  }
  return nonzero;
}

describe('閉じた分断線の片の、格子1目盛りの幅', () => {
  it.each([
    ['点がない', [], false],
    ['重複した点', [[1, 1], [1, 1], [1, 1]], false],
    ['一直線', [[0, 0], [5, 5], [10, 10], [0, 0]], false],
    ['1目盛りの正方形', [[0, 0], [1, 0], [1, 1], [0, 1]], true],
    ['斜め0.6目盛り', [[0, 0], [3000, 4000], [3000, 4001], [0, 1]], false],
    ['斜め1目盛りちょうど', [[0, 0], [3000, 4000], [3001, 4003], [1, 3]], true],
    ['斜め1目盛り以上', [[0, 0], [3000, 4000], [3002, 4006], [2, 6]], true],
    ['最大幅は1目盛り以上でもすべての向きに幅はない', [[0, 0], [20, 20], [20, 21]], false],
    ['凸包に幅があり途中の頂点・凹みだけが細い', [[0, 0], [20, 20], [20, 21], [5, 8], [0, 10], [0, 0]], true],
    ['長い斜めの海岸の1目盛り未満の三角形', [[-1205164710, 363663374], [-743339942, 424521952], [-743339941, 424521952]], false],
  ] as const)('%s', (_name, points, wide) => {
    expect(ringHasOneCellWidth(ring(points))).toBe(wide);
    expect(ringHasOneCellWidth(ring([...points].reverse()))).toBe(wide);
    expect(reference(points)).toBe(wide);
  });

  it('小さな凸包・凹み、長い斜めの格子列を固定種で全組の検算と比べる', () => {
    let seed = 119724;
    const random = (max: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % max;
    };
    let narrow = 0, wide = 0;
    for (let k = 0; k < 4000; k += 1) {
      const count = 3 + random(9);
      const x0 = (random(3) - 1) * 1800000000, y0 = (random(3) - 1) * 700000000;
      const points: Point[] = [];
      const dx = 1 + random(9), dy = random(19) - 9;
      const scale = k % 2 === 0 ? 1 : 100000;
      for (let n = 0; n < count; n += 1) {
        const along = random(101) - 50;
        points.push(k % 3 === 0
          ? [x0 + random(9), y0 + random(9)]
          : [x0 + along * dx * scale + random(4), y0 + along * dy * scale + random(4)]);
      }
      const expected = reference(points);
      if (expected) wide += 1; else narrow += 1;
      expect(ringHasOneCellWidth(ring(points)), JSON.stringify(points)).toBe(expected);
      expect(ringHasOneCellWidth(ring([...points].reverse())), JSON.stringify(points)).toBe(expected);
    }
    expect(narrow).toBeGreaterThan(50);
    expect(wide).toBeGreaterThan(50);
  });
});
