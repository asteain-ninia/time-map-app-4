// B295: 全部の年から削除の命令の構築が投げても、状態行に何も出ないまま止まらず、形を無くす確定と同じ内部の断りになる。
//
// 投げる記録は今は見つかっていない（でたらめに壊した記録も投げない）。受け止めは内部の不具合への
// 守りなので、記録の組み立て（`deleteFeatureFromHistories`）を投げさせて固定する。

import { afterEach, describe, expect, it, vi } from 'vitest';

import { MSG_INTERNAL_ERROR } from '../domain/consistency/messages';
import { deleteFeatureFromHistories } from '../domain/deletion/index';
import { randomHistories } from '../domain/deletion/fixtures';
import { asFeatureId } from '../domain/ids';
import { checkConsistency } from '../domain/persistence/consistency';
import {
  createDeleteFeatureCommandForRoot,
  tryCreateDeleteFeatureCommandForRoot,
} from './delete-feature-command';
import { calendar, project } from './fixtures-vanish-shape';

vi.mock('../domain/deletion/index', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../domain/deletion/index')>();
  return { ...actual, deleteFeatureFromHistories: vi.fn(actual.deleteFeatureFromHistories) };
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('全部の年の削除の命令構築が投げたら断りに変える（B295）', () => {
  it('記録の組み立てが投げても、投げずに内部の断りを返す', () => {
    const root = project(randomHistories(1));
    const broken = (): never => {
      throw new Error('組み立ての中の不具合');
    };
    // 前提: 受け止めの無い入口は、そのまま投げる。
    vi.mocked(deleteFeatureFromHistories).mockImplementationOnce(broken);
    expect(() => createDeleteFeatureCommandForRoot(root, asFeatureId('f0'))).toThrow('組み立ての中の不具合');
    vi.mocked(deleteFeatureFromHistories).mockImplementationOnce(broken);
    expect(tryCreateDeleteFeatureCommandForRoot(root, asFeatureId('f0'))).toEqual({
      kind: 'refused',
      message: MSG_INTERNAL_ERROR,
    });
  });

  it('データ整合性チェックが指摘する壊れた記録でも、削除の命令を構築できる', () => {
    let broken = 0;
    for (let seed = 1; seed <= 60; seed += 1) {
      const root = project(randomHistories(seed));
      if (checkConsistency(root, calendar).inconsistencies.length === 0) continue;
      broken += 1;
      for (const { featureId } of root.histories) {
        expect(tryCreateDeleteFeatureCommandForRoot(root, featureId).kind, `種 ${String(seed)} の ${featureId}`).toBe('ready');
      }
    }
    expect(broken).toBeGreaterThan(20);
  });

  it('対象が居ない形は断りと混ぜない', () => {
    const root = project(randomHistories(1));
    expect(tryCreateDeleteFeatureCommandForRoot(root, asFeatureId('居ない地物'))).toEqual({
      kind: 'absent',
    });
  });
});
