// 修復の板を出し直したときの選択肢の並びを固定する: 前回選んで解消しなかった
// 方法は先頭から外し、記録を除く方法は試していても最後のままにする。
// 条件を反転する変更を1つずつ試す検査（変異検査）で、既存の検査が
// 落とせなかった所だけを足したもの。本体の動きは変えていない。

import { describe, expect, it } from 'vitest';

import { HIERARCHY_VIOLATION } from '../hierarchy/validate';
import { asFeatureId } from '../ids';
import { INCONSISTENCY, type Inconsistency } from './consistency';
import { CAL, richValidProject } from './fixtures';
import { PERSISTENCE_MESSAGES } from './messages';
import { REPAIR_OPTION, repairOptionsInContext } from './repair';

const project = richValidProject();

/** 子の一覧と親の食い違い: [子の一覧を揃える, 最上位にする, 除外する]。 */
const topology: Inconsistency = {
  kind: INCONSISTENCY.TreeTopology,
  detail: HIERARCHY_VIOLATION.ChildParentMismatch,
  featureIds: [asFeatureId('agg-1')],
  featureNames: ['連邦'],
};

/** 重なり: [そのまま残す, 一方を除外する]。 */
const overlap: Inconsistency = {
  kind: INCONSISTENCY.AnchorSpatialOverlap,
  featureIds: [asFeatureId('leaf-a'), asFeatureId('leaf-b')],
  featureNames: ['A国', 'B国'],
};

describe('前回試した方法の並べ替え', () => {
  it('試した方法が無ければ、並びも理由の1行も付けない', () => {
    const result = repairOptionsInContext(topology, project, CAL);
    expect(result.options.map((o) => o.id)).toEqual([
      REPAIR_OPTION.ReconcileChildIds,
      REPAIR_OPTION.DetachToTopLevel,
      REPAIR_OPTION.DropTopologyFeature,
    ]);
    expect(result.note).toBeUndefined();
  });

  it('この行に無い方法を試したことにしても、並びは変えない', () => {
    const result = repairOptionsInContext(topology, project, CAL, [REPAIR_OPTION.KeepOverlap]);
    expect(result.options.map((o) => o.id)).toEqual([
      REPAIR_OPTION.ReconcileChildIds,
      REPAIR_OPTION.DetachToTopLevel,
      REPAIR_OPTION.DropTopologyFeature,
    ]);
    expect(result.note).toBeUndefined();
  });

  it('試した方法は未試行の後ろへ回し、除外は最後のままにする', () => {
    const result = repairOptionsInContext(topology, project, CAL, [
      REPAIR_OPTION.ReconcileChildIds,
    ]);
    expect(result.options.map((o) => o.id)).toEqual([
      REPAIR_OPTION.DetachToTopLevel,
      REPAIR_OPTION.ReconcileChildIds,
      REPAIR_OPTION.DropTopologyFeature,
    ]);
    expect(result.note).toBe(PERSISTENCE_MESSAGES.repairTriedMovedNote);
  });

  it('除外の方法を試していても、既定には繰り上げない', () => {
    const result = repairOptionsInContext(topology, project, CAL, [
      REPAIR_OPTION.DropTopologyFeature,
    ]);
    expect(result.options.map((o) => o.id)).toEqual([
      REPAIR_OPTION.ReconcileChildIds,
      REPAIR_OPTION.DetachToTopLevel,
      REPAIR_OPTION.DropTopologyFeature,
    ]);
    expect(result.note).toBe(PERSISTENCE_MESSAGES.repairTriedMovedNote);
  });

  it('残りが除外だけになったら、その旨の理由を付ける', () => {
    const result = repairOptionsInContext(overlap, project, CAL, [REPAIR_OPTION.KeepOverlap]);
    expect(result.options.map((o) => o.id)).toEqual([
      REPAIR_OPTION.KeepOverlap,
      REPAIR_OPTION.DropOverlappingFeature,
    ]);
    expect(result.note).toBe(PERSISTENCE_MESSAGES.repairTriedOnlyDropNote);
  });
});
