import { expect, it } from 'vitest';

import { createCoordinate as c } from '../coordinate';
import { restoreCutBoundary } from './restore-cut-boundary';

it('元の境とほぼ平行な別の刃の辺に、元の頂点を移さない', () => {
  const raw = [[[c(0, 1e-7), c(2, 1e-7), c(2, 1), c(0, 1)]]];
  const source = [[[c(0, 0), c(1, 0), c(2, 0), c(2, 1), c(0, 1)]]];
  const blade = [[[c(0, 1e-7), c(2, 1e-7), c(2, 1.1), c(0, 1.1)]]];
  expect(restoreCutBoundary(raw, source, blade)).toEqual(raw);
});

it('別の元の輪でも説明できる辺には候補を挿さない', () => {
  const raw = [[[c(0, 0), c(2, 0), c(2, 1), c(0, 1)]]];
  const source = [
    [[c(0, 0), c(1, 0), c(2, 0), c(2, 1), c(0, 1)]],
    [[c(0, 0), c(1.2, 0), c(2, 0), c(2, -1), c(0, -1)]],
  ];
  expect(restoreCutBoundary(raw, source, [])).toEqual(raw);
});

it('ほぼ平行な交点の誤差は、同じ保存格子でだけ辺の途中の点を戻す', () => {
  const source = [[[c(-40, -1.25), c(-20, -0.625), c(0, 0), c(20, 0.625), c(40, 1.25), c(40, 6.25), c(-40, 3.75)]]];
  const blade = [[[c(10, 0.3124999), c(42, 1.312502), c(42, 8.3125), c(10, 7.3125)]]];
  const contour = (x: number) => [[[c(x, x / 32), c(40, 1.25), c(40, 6.25), c(10, 5.3125)]]];
  const approximate = 11.523809523918281;
  const matched = restoreCutBoundary(contour(approximate), source, blade);
  expect(matched[0]![0]).toContainEqual(c(20, 0.625));
  const otherCell = contour(approximate + 0.0000001);
  expect(restoreCutBoundary(otherCell, source, blade)).toEqual(otherCell);
});

it('丸め座標が同じでも元の辺を横切る別の点は、交点として扱わない', () => {
  const source = [[[c(0, 0), c(1, 0), c(2, 0), c(2, 1), c(0, 1)]]];
  const blade = [[[c(0.2, -1), c(2.5, -1), c(2.5, 2), c(0.2, 2)]]];
  const raw = [[[c(0.2, 0.00000001), c(2, 0), c(2, 1), c(0.2, 1)]]];
  expect(restoreCutBoundary(raw, source, blade)).toEqual(raw);
});
