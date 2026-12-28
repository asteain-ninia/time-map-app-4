// 修復ダイアログを再表示したときの選択肢の並び順を固定する。前回選んで解消しなかった方法は先頭から
// 外し、記録を除く方法は試していても末尾のままにする。条件を反転する変更を 1 つずつ試す検査
// （変異検査）で、既存の検査が検出できなかった箇所だけを追加したもの。本体の挙動は変えていない。

import { describe, expect, it } from 'vitest';

import { fid } from '../deletion/fixtures';
import { asFeatureId } from '../ids';
import { INCONSISTENCY, SHAPE_DETAIL_LEAF_WITH_CHILDREN, type Inconsistency } from './consistency';
import { PERSISTENCE_MESSAGES } from './messages';
import { LEAF_DEFAULT, REPAIR_OPTION, repairOptionsInContext } from './repair';

/** 下位領域を持つ末端地物（直轄領を作れる形）: [直轄領を作る, そのまま残す, 除外する]。 */
const leafWithChildren: Inconsistency = {
  kind: INCONSISTENCY.ShapePreservation,
  detail: SHAPE_DETAIL_LEAF_WITH_CHILDREN,
  featureIds: [fid('land')],
  featureNames: ['land'],
};

/** 重なり: [そのまま残す, 一方を除外する]。 */
const overlap: Inconsistency = {
  kind: INCONSISTENCY.AnchorSpatialOverlap,
  featureIds: [asFeatureId('leaf-a'), asFeatureId('leaf-b')],
  featureNames: ['A国', 'B国'],
};

describe('前回試した方法の並べ替え', () => {
  it('試した方法が無ければ、並びも理由の1行も付けない', () => {
    const result = repairOptionsInContext(leafWithChildren, LEAF_DEFAULT.Materialize);
    expect(result.options.map((o) => o.id)).toEqual([
      REPAIR_OPTION.MaterializeDirectDomain,
      REPAIR_OPTION.KeepLeafWithChildren,
      REPAIR_OPTION.DropShapeRoleFeature,
    ]);
    expect(result.note).toBeUndefined();
  });

  it('この行に無い方法を試したことにしても、並びは変えない', () => {
    const result = repairOptionsInContext(leafWithChildren, LEAF_DEFAULT.Materialize, [REPAIR_OPTION.KeepOverlap]);
    expect(result.options.map((o) => o.id)).toEqual([
      REPAIR_OPTION.MaterializeDirectDomain,
      REPAIR_OPTION.KeepLeafWithChildren,
      REPAIR_OPTION.DropShapeRoleFeature,
    ]);
    expect(result.note).toBeUndefined();
  });

  it('試した方法は未試行の後ろへ回し、除外は最後のままにする', () => {
    const result = repairOptionsInContext(leafWithChildren, LEAF_DEFAULT.Materialize, [
      REPAIR_OPTION.MaterializeDirectDomain,
    ]);
    expect(result.options.map((o) => o.id)).toEqual([
      REPAIR_OPTION.KeepLeafWithChildren,
      REPAIR_OPTION.MaterializeDirectDomain,
      REPAIR_OPTION.DropShapeRoleFeature,
    ]);
    expect(result.note).toBe(PERSISTENCE_MESSAGES.repairTriedMovedNote);
  });

  it('除外の方法を試していても、既定には繰り上げない', () => {
    const result = repairOptionsInContext(leafWithChildren, LEAF_DEFAULT.Materialize, [
      REPAIR_OPTION.DropShapeRoleFeature,
    ]);
    expect(result.options.map((o) => o.id)).toEqual([
      REPAIR_OPTION.MaterializeDirectDomain,
      REPAIR_OPTION.KeepLeafWithChildren,
      REPAIR_OPTION.DropShapeRoleFeature,
    ]);
    expect(result.note).toBe(PERSISTENCE_MESSAGES.repairTriedMovedNote);
  });

  it('残りが除外だけになったら、その旨の理由を付ける', () => {
    const result = repairOptionsInContext(overlap, LEAF_DEFAULT.Materialize, [REPAIR_OPTION.KeepOverlap]);
    expect(result.options.map((o) => o.id)).toEqual([
      REPAIR_OPTION.KeepOverlap,
      REPAIR_OPTION.DropOverlappingFeature,
    ]);
    expect(result.note).toBe(PERSISTENCE_MESSAGES.repairTriedOnlyDropNote);
  });
});
