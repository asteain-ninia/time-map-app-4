// B295: 全部の年から削除の命令の構築が投げても、状態行に何も出ないまま止まらず、形を無くす確定と同じ内部の断りになる。
//
// 投げる記録は今は見つかっていない（かつて投げた種 2181 も、でたらめな記録も投げない）。受け止めは内部の不具合への
// 守りなので、記録の組み立て（`deleteFeatureFromHistories`）を投げさせて固定する。

import { afterEach, describe, expect, it, vi } from 'vitest';

import { MSG_INTERNAL_ERROR } from '../domain/consistency/messages';
import { deleteFeatureFromHistories } from '../domain/deletion/index';
import { randomHistories } from '../domain/deletion/fixtures';
import { asFeatureId } from '../domain/ids';
import {
  createDeleteFeatureCommandForRoot,
  tryCreateDeleteFeatureCommandForRoot,
} from './delete-feature-command';
import { project } from './fixtures-vanish-shape';

vi.mock('../domain/deletion/index', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../domain/deletion/index')>();
  return { ...actual, deleteFeatureFromHistories: vi.fn(actual.deleteFeatureFromHistories) };
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('全部の年の削除の命令構築が投げたら断りに変える（B295）', () => {
  it('記録の組み立てが投げても、投げずに内部の断りを返す', () => {
    const root = project(randomHistories(2181));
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

  it('データ整合性チェックが指摘する壊れた記録（種 2181）でも、削除の命令を構築できる', () => {
    const root = project(randomHistories(2181));
    expect(tryCreateDeleteFeatureCommandForRoot(root, asFeatureId('f0')).kind).toBe('ready');
  });

  it('対象が居ない形は断りと混ぜない', () => {
    const root = project(randomHistories(2181));
    expect(tryCreateDeleteFeatureCommandForRoot(root, asFeatureId('居ない地物'))).toEqual({
      kind: 'absent',
    });
  });
});
