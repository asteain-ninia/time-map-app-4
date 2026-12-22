// B295: データ整合性チェックが指摘する壊れた記録で全部の年から削除すると、命令の構築が
// 投げて状態行に何も出ないまま止まっていた。形を無くす確定と同じ内部の断りに変える。

import { describe, expect, it } from 'vitest';

import { MSG_INTERNAL_ERROR } from '../domain/consistency/messages';
import { randomHistories } from '../domain/deletion/fixtures';
import { asFeatureId } from '../domain/ids';
import {
  createDeleteFeatureCommandForRoot,
  tryCreateDeleteFeatureCommandForRoot,
} from './delete-feature-command';
import { project } from './fixtures-vanish-shape';

describe('全部の年の削除の命令構築が投げたら断りに変える（B295）', () => {
  it('壊れた記録（種2181）では投げずに内部の断りを返す', () => {
    const root = project(randomHistories(2181));
    // 材料が本当に投げる形であることを先に固定する（受け止めを外すとここが落ちるのではなく、
    // 下の期待が素の throw で落ちる）。
    expect(() => createDeleteFeatureCommandForRoot(root, asFeatureId('f0'))).toThrow(
      /auto-removed a feature that still has children/,
    );
    expect(tryCreateDeleteFeatureCommandForRoot(root, asFeatureId('f0'))).toEqual({
      kind: 'refused',
      message: MSG_INTERNAL_ERROR,
    });
  });

  it('対象が居ない形は断りと混ぜない', () => {
    const root = project(randomHistories(2181));
    expect(tryCreateDeleteFeatureCommandForRoot(root, asFeatureId('居ない地物'))).toEqual({
      kind: 'absent',
    });
  });
});
