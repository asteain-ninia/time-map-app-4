// 読み込みの修復で上位領域を落とす・最上位にするとき、その直轄領は直轄領の印を外す（B349 と同じ決まり。直轄領の枝の審査の
// 低い指摘 10）。「下位領域と一致しない集約地物を除外し、下位を最上位化します」と「最上位にする」は、所属を外す別の写し
// （`repair.ts` の `detachChildrenOf`・`detachToTopLevel`）を通っていて、印を持ったまま上位領域の無い直轄領が残った。

import { describe, expect, it } from 'vitest';

import { resolveAt } from '../domain/anchor-series';
import { HIERARCHY_VIOLATION } from '../domain/hierarchy/validate';
import { INCONSISTENCY, type Inconsistency } from '../domain/persistence/consistency';
import { REPAIR_OPTION, applyRepair, type RepairOptionId } from '../domain/persistence/repair';
import type { DomainProject } from '../domain/persistence/serialize';
import { F, Y, aggOf, calendar, hist, leafOf, project, verts } from './fixtures-vanish-shape';

const V = verts([['c0', 0, 0], ['c1', 20, 0], ['c2', 20, 10], ['c3', 0, 10], ['m0', 10, 0], ['m1', 10, 10]]);
const ROOT = project([
  hist('C', [{ year: 2000, features: [aggOf('C', ['D', 'E'])], vertices: [] }]),
  hist('D', [{ year: 2000, features: [leafOf('D', ['m0', 'c1', 'c2', 'm1'], { parent: 'C' })], vertices: V }]),
  hist('E', [{ year: 2000, features: [leafOf('E', ['c0', 'm0', 'm1', 'c3'], { parent: 'C', directDomain: true })], vertices: V }]),
]);

function stateOfE(root: DomainProject): string {
  for (const h of root.histories) {
    const r = resolveAt(h.series, Y(2500), calendar);
    if (r.kind !== 'present') continue;
    const f = r.entry.anchor.snapshot.features.find((x) => x.id === F('E'));
    if (f !== undefined) return `${f.kind === 'leaf' && f.directDomain === true ? '印あり' : '印なし'}/${f.parentId === undefined ? '最上位' : String(f.parentId)}`;
  }
  return '居ない';
}

function row(kind: Inconsistency['kind'], ids: readonly string[], detail?: string): Inconsistency {
  const base: Inconsistency = { kind, featureIds: ids.map(F), featureNames: [], atTime: Y(2000) };
  return detail === undefined ? base : { ...base, detail };
}

describe('読み込みの修復で上位領域が無くなる直轄領は、印を外す', () => {
  for (const [label, inc, option] of [
    ['下位領域と一致しない集約地物を除外', row(INCONSISTENCY.AggregateSumMismatch, ['C']), REPAIR_OPTION.DropAggregateFeature],
    ['輪の階層の壊れた地物を除外', row(INCONSISTENCY.RingHierarchyInvalid, ['C']), REPAIR_OPTION.DropRingHierarchyFeature],
    [
      '直轄領を最上位にする',
      row(INCONSISTENCY.TreeTopology, ['E'], HIERARCHY_VIOLATION.ChildParentMismatch),
      REPAIR_OPTION.DetachToTopLevel,
    ],
  ] as const) {
    it(label, () => {
      expect(stateOfE(ROOT)).toBe('印あり/C');
      const chosen: RepairOptionId = option;
      const after = applyRepair(ROOT, inc, chosen, calendar);
      expect(stateOfE(after)).toBe('印なし/最上位');
    });
  }
});
