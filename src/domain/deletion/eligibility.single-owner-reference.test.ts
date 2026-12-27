// U31: 自身の系列の歴史の錨（地物 1 件）から raw な参照を読むとき、階層全体の索引を作らずに済む。
// 複数の記録がある場合は、従来の階層走査の順序と、同じ id は後を優先する挙動を維持する。
import { describe, expect, it, vi } from 'vitest';

import type { Feature } from '../feature';
import { buildForest } from '../hierarchy/forest';
import type { FeatureId } from '../ids';

import { childRefsInAnchor } from './eligibility';
import { aggregate, fid, leafTile } from './fixtures';

const work = vi.hoisted(() => ({ forests: 0 }));
vi.mock('../hierarchy/forest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hierarchy/forest')>();
  return {
    ...actual,
    buildForest: (features: readonly Feature[]) => {
      work.forests += 1;
      return actual.buildForest(features);
    },
  };
});

function forestReferences(features: readonly Feature[], targetId: FeatureId) {
  const forest = buildForest(features);
  return forest.orderedIds.filter((id) => forest.byId.get(id)!.parentId === targetId);
}

describe('自分の系列の錨の参照を読む', () => {
  const child = leafTile('c', 0, 0, 2, 2, 'p').feature;
  const parent = aggregate('p');
  const self = aggregate('s', 's');
  const both = aggregate('b', 'p');

  it('空・地物1件だけの錨を森を組まずに読み、同じ錨に居ない親子と自己参照も数える', () => {
    const snapshots = [[], [child], [parent], [self], [both]];
    for (const features of snapshots) {
      for (const targetId of ['c', 'p', 's', 'none'].map(fid)) {
        const expected = forestReferences(features, targetId);
        work.forests = 0;
        expect(childRefsInAnchor(features, targetId)).toEqual(expected);
        expect(work.forests).toBe(0);
      }
    }
    expect(childRefsInAnchor([child], fid('p'))).toEqual([fid('c')]);
    expect(childRefsInAnchor([parent], fid('c'))).toEqual([]);
    expect(childRefsInAnchor([both], fid('p'))).toEqual([fid('b')]);
  });

  it('複数地物の錨では重複 id の後勝ちと最初の位置を保つ', () => {
    const changed = leafTile('c', 0, 0, 2, 2, 'other').feature;
    const parentChanged = aggregate('p');
    for (const features of [
      [child, parent, changed, parentChanged, both],
      [changed, parentChanged, both, child, parent],
      [child, parent, both],
    ]) {
      for (const targetId of ['c', 'p', 'other', 'none'].map(fid)) {
        const expected = forestReferences(features, targetId);
        work.forests = 0;
        expect(childRefsInAnchor(features, targetId)).toEqual(expected);
        expect(work.forests).toBe(1);
      }
    }
  });
});
