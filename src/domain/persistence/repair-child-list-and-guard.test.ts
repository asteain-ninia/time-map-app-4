// 子の一覧を揃える修復が、自分の系列を持たない集約地物の一覧も揃えることと、
// 提示されていない修復方法を当てないことを固定する。
// 条件を反転する変更を1つずつ試す検査（変異検査）で、既存の検査が
// 落とせなかった所だけを足したもの。本体の動きは変えていない。

import { describe, expect, it } from 'vitest';

import { aggregate, anchorOf, fid, leafTile } from '../deletion/fixtures';
import { HIERARCHY_VIOLATION } from '../hierarchy/validate';
import { timePointYear } from '../time/time-point';
import { INCONSISTENCY, type Inconsistency } from './consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, richValidProject } from './fixtures';
import { applyRepair, applyRepairWithReport, REPAIR_OPTION } from './repair';
import type { DomainProject } from './serialize';

describe('子の一覧を揃える修復', () => {
  it('自分の系列を持たない集約地物も、同じ錨の中の親子の記録で子の一覧を揃える', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'agg');
    const b = leafTile('b', 10, 0, 10, 10, 'agg', [a]);
    // agg は自分の系列を持たず、x の錨の中にだけ居る。子の一覧は空で、a・b の
    // 親の記録と食い違っている。
    const project: DomainProject = {
      histories: [
        {
          featureId: fid('x'),
          series: {
            entries: [
              {
                anchor: anchorOf('x-1000', [aggregate('agg', []), a.feature, b.feature], [
                  ...a.vertices,
                  ...b.vertices,
                ]),
                start: timePointYear(1000),
                end: null,
              },
            ],
          },
        },
        {
          featureId: fid('a'),
          series: {
            entries: [
              { anchor: anchorOf('a-1000', [a.feature], a.vertices), start: timePointYear(1000), end: null },
            ],
          },
        },
        {
          featureId: fid('b'),
          series: {
            entries: [
              { anchor: anchorOf('b-1000', [b.feature], b.vertices), start: timePointYear(1000), end: null },
            ],
          },
        },
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
    };
    const inc: Inconsistency = {
      kind: INCONSISTENCY.TreeTopology,
      detail: HIERARCHY_VIOLATION.ChildParentMismatch,
      featureIds: [fid('agg')],
      featureNames: ['agg-agg'],
    };
    const repaired = applyRepair(project, inc, REPAIR_OPTION.ReconcileChildIds, CAL);
    const agg = repaired.histories[0]!.series.entries[0]!.anchor.snapshot.features.find(
      (f) => f.id === fid('agg'),
    )!;
    expect(agg.kind).toBe('aggregate');
    if (agg.kind === 'aggregate') expect(agg.childIds.map(String)).toEqual(['a', 'b']);
  });
});

describe('提示されていない修復方法', () => {
  it('孤立した歴史の行でないのに「各地物に自分の年表を作る」を当てても、何も変えない', () => {
    const base = richValidProject();
    const child = leafTile('orphan-child', 0, 0, 10, 10);
    const project: DomainProject = {
      ...base,
      histories: [
        ...base.histories,
        {
          featureId: fid('orphan-owner'),
          series: {
            entries: [
              {
                anchor: anchorOf('orphan-1000', [child.feature], child.vertices),
                start: timePointYear(1000),
                end: null,
              },
            ],
          },
        },
      ],
    };
    const inc: Inconsistency = {
      kind: INCONSISTENCY.TreeTopology,
      detail: HIERARCHY_VIOLATION.ChildParentMismatch,
      featureIds: [fid('orphan-owner')],
      featureNames: ['orphan-owner'],
    };
    const result = applyRepairWithReport(
      project,
      inc,
      REPAIR_OPTION.MaterializeOrphanHistory,
      CAL,
    );
    expect(result.project).toBe(project);
    expect(result.discardedRecords).toBe(0);
  });
});
