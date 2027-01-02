// B457 の残り: 読み込みの修復の差し引きで、削った後に座標の 1 目盛りより細い重なりだけが残る組。その重なりは
// 削っても丸めで残り、読み込みの検査も挙げないので、差し引きを断らない。細い重なりに土地が付いていれば、検査は挙げる。
//
//   npx vitest run src/ui/file-ops/repair-overlap-subtract.below-grid.test.ts

import { expect, it } from 'vitest';

import { asFeatureId } from '../../domain/ids';
import { checkConsistency, INCONSISTENCY } from '../../domain/persistence/consistency';
import { detectTerminalOverlaps } from '../../domain/spatial/overlap';

import { Y, calendar, hist, leafOf, project, verts } from '../fixtures-vanish-shape';
import { leafShapeAt } from '../live-lookup';
import { buildRepairRows } from './repair-flow';
import { subtractRepairPeriods } from './repair-overlap-subtract';

type Corner = readonly [string, number, number];
// 面 A の角の 1 つから 2 目盛りの位置に先端を置いた、幅 35 目盛りほどの針状の面 B が、A の中を
// 通っている。
const A: readonly Corner[] = [
  ['a0', 109.3322534, 10.5288226], ['a1', 108.2307491, 11.6387813], ['a2', 105.4349329, 9.0658407],
  ['a3', 106.973772, 7.8588699], ['a4', 108.374174, 9.0876807],
];
const B: readonly Corner[] = [
  ['b0', 106.9737718, 7.8588697], ['b1', 106.4791558, 12.7768312], ['b2', 106.4791566, 12.7768277],
];

it('針の形の面を残して削った後に、目盛りより細い重なりだけが残っても、差し引きを断らず、開き直しても重なりと言わない', () => {
  const root = project([
    hist('A', [{ year: 1000, features: [leafOf('A', A.map(([id]) => id))], vertices: verts(A) }]),
    hist('B', [{ year: 1000, features: [leafOf('B', B.map(([id]) => id))], vertices: verts(B) }]),
  ]);
  const rows = buildRepairRows(checkConsistency(root, calendar), { project: root, calendar });
  const overlaps = rows.map((row) => row.inconsistency).filter((i) => i.timeRange !== undefined);
  expect(overlaps).toHaveLength(1);

  const result = subtractRepairPeriods(root, [{ inconsistency: overlaps[0]!, choice: { adjust: asFeatureId('A') } }], calendar);
  if (result.kind !== 'ok') throw new Error(JSON.stringify(result));
  const left = detectTerminalOverlaps(
    ['A', 'B'].map(asFeatureId).map((id) => ({ id, shape: leafShapeAt(result.project, Y(1000), id)! })),
  );
  expect(left.map((pair) => pair.belowGrid)).toEqual([true]);
  expect(checkConsistency(result.project, calendar).inconsistencies).toEqual([]);
});

// 長さ約 21 度・太さ 1 目盛り未満の重なりの端に、一辺約 60 m の土地が付いた 2 つの面。
const LONG_A: readonly Corner[] = [
  ['a0', 0.0000000, 0.0000000], ['a1', 16.4212337, 13.8412123], ['a2', 3.5315431, 29.1335593],
  ['a3', -12.8896906, 15.2923470],
];
const LONG_B: readonly Corner[] = [
  ['b0', 12.8896906, -15.2923470], ['b1', 29.3109243, -1.4511347], ['b2', 16.4212337, 13.8412123],
  ['b3', 16.4211657, 13.8404149], ['b4', 16.4204363, 13.8412803], ['b5', 16.4200036, 13.8409156],
  ['b6', 16.4203683, 13.8404829], ['b7', 5.0051190, 4.2187400], ['b8', 0.0000000, 0.0000000],
];

it('長く細い重なりの端に小さな土地が付いていれば、読み込みの検査が重なりとして挙げる', () => {
  const root = project([
    hist('A', [{ year: 1000, features: [leafOf('A', LONG_A.map(([id]) => id))], vertices: verts(LONG_A) }]),
    hist('B', [{ year: 1000, features: [leafOf('B', LONG_B.map(([id]) => id))], vertices: verts(LONG_B) }]),
  ]);
  const overlaps = checkConsistency(root, calendar).inconsistencies.filter((i) => i.kind === INCONSISTENCY.TerminalExclusion);
  expect(overlaps.map((i) => i.featureIds.map(String))).toEqual([['A', 'B']]);
});
