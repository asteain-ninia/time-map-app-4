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
