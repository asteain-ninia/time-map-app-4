// B457 の残り: 読み込みの修復の差し引きで、削った後に座標の 1 目盛りより細い重なりだけが残る組。その重なりは
// 削っても丸めで残り、読み込みの検査も挙げないので、差し引きを断らない。
//
//   npx vitest run src/ui/file-ops/repair-overlap-subtract.below-grid.test.ts

import { expect, it } from 'vitest';

import { asFeatureId } from '../../domain/ids';
import { checkConsistency } from '../../domain/persistence/consistency';

import { calendar, hist, leafOf, project, verts } from '../fixtures-vanish-shape';
import { buildRepairRows } from './repair-flow';
import { subtractRepairPeriods } from './repair-overlap-subtract';

type Corner = readonly [string, number, number];
// 面 A の角の 1 つから 1 目盛りの所に先を置いた、幅 35 目盛りほどの針の形の面 B が、A の中を通っている。
const A: readonly Corner[] = [
  ['a0', 109.3322534, 10.5288226], ['a1', 108.2307491, 11.6387813], ['a2', 105.4349329, 9.0658407],
  ['a3', 106.973772, 7.8588699], ['a4', 108.374174, 9.0876807],
];
const B: readonly Corner[] = [
  ['b0', 106.973772, 7.8588698], ['b1', 106.4791558, 12.7768312], ['b2', 106.4791568, 12.7768277],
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
  expect(checkConsistency(result.project, calendar).inconsistencies).toEqual([]);
});
