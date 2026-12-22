// U31: 自分の系列の錨（地物1件）から raw な参照を読むとき、森の索引を作らずに済む。
// 複数の記録では従来の森の順序と同じ id の後勝ちを維持する。
import { describe, expect, it, vi } from 'vitest';

import { FEATURE_KIND, type Feature } from '../feature';
import { buildForest } from '../hierarchy/forest';
import type { FeatureId } from '../ids';

import { referencesInAnchor } from './eligibility';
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
  const ordered = forest.orderedIds.map((id) => forest.byId.get(id)!);
  return {
    parentRefs: ordered.filter((f) => f.kind === FEATURE_KIND.Aggregate && f.childIds.includes(targetId)).map((f) => f.id),
    childRefs: ordered.filter((f) => f.parentId === targetId).map((f) => f.id),
  };
}

describe('自分の系列の錨の参照を読む', () => {
  const child = leafTile('c', 0, 0, 2, 2, 'p').feature;
  const parent = aggregate('p', ['c']);
  const self = aggregate('s', ['s'], 's');
  const both = aggregate('b', ['p', 'p'], 'p');

  it('空・地物1件だけの錨を森を組まずに読み、同じ錨に居ない親子と自己参照も数える', () => {
    const snapshots = [[], [child], [parent], [self], [both]];
    for (const features of snapshots) {
      for (const targetId of ['c', 'p', 's', 'none'].map(fid)) {
        const expected = forestReferences(features, targetId);
        work.forests = 0;
        expect(referencesInAnchor(features, targetId)).toEqual(expected);
        expect(work.forests).toBe(0);
      }
    }
    expect(referencesInAnchor([child], fid('p'))).toEqual({ parentRefs: [], childRefs: [fid('c')] });
    expect(referencesInAnchor([parent], fid('c'))).toEqual({ parentRefs: [fid('p')], childRefs: [] });
    expect(referencesInAnchor([both], fid('p'))).toEqual({ parentRefs: [fid('b')], childRefs: [fid('b')] });
  });

  it('複数地物の錨では重複 id の後勝ちと最初の位置を保つ', () => {
    const changed = leafTile('c', 0, 0, 2, 2, 'other').feature;
    const parentChanged = aggregate('p', ['other']);
    for (const features of [
      [child, parent, changed, parentChanged, both],
      [changed, parentChanged, both, child, parent],
      [child, parent, both],
    ]) {
      for (const targetId of ['c', 'p', 'other', 'none'].map(fid)) {
        const expected = forestReferences(features, targetId);
        work.forests = 0;
        expect(referencesInAnchor(features, targetId)).toEqual(expected);
        expect(work.forests).toBe(1);
      }
    }
  });
});
