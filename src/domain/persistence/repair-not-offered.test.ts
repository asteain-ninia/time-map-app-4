// 提示されていない修復方法を当てないことを固定する。
// 条件を反転する変更を1つずつ試す検査（変異検査）で、既存の検査が
// 落とせなかった所だけを足したもの。本体の動きは変えていない。

import { describe, expect, it } from 'vitest';

import { anchorOf, fid, leafTile } from '../deletion/fixtures';
import { HIERARCHY_VIOLATION } from '../hierarchy/validate';
import { timePointYear } from '../time/time-point';
import { INCONSISTENCY, type Inconsistency } from './consistency';
import { CAL, richValidProject } from './fixtures';
import { applyRepairWithReport, REPAIR_OPTION } from './repair';
import type { DomainProject } from './serialize';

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
      detail: HIERARCHY_VIOLATION.Cycle,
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
