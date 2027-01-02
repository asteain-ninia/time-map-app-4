// 変異検査（条件の反転・境界の等号削除）で既存の検査が失敗しなかった箇所を固定する。対象は
// validate.ts と resolve-shape.ts。画面の文言には触れない。

import { describe, expect, it } from 'vitest';

import { asFeatureId } from '../ids';

import { buildForest, type Forest } from './forest';
import {
  checkAggregateShapes,
  createAggregateShapeMemo,
  HIERARCHY_VIOLATION,
} from './validate';
import { box, scene } from './fixtures-scene';

describe('validate-mutation-gaps: 下位領域の和が弾かれる形', () => {
  it('頂点の無い穴を持つ下位領域が居れば、和は作れないと言う', () => {
    // 穴の輪郭に頂点が 1 つも無い面は、集合演算で弾かれる。和集合の対象が 2 つあっても、先頭の
    // 下位領域だけを確認して済ませない。
    const { features, store } = scene(
      [
        { id: 'a', parent: 'p', outer: box(0, 0, 10, 10) },
        { id: 'b', parent: 'p', outer: box(20, 0, 30, 10), hole: [] },
      ],
      [{ id: 'p' }],
    );
    const forest = buildForest(features);
    expect(checkAggregateShapes(forest, store)).toEqual([
      { kind: HIERARCHY_VIOLATION.ShapeUnresolved, featureIds: [asFeatureId('p')] },
    ]);
  });
});

describe('validate-mutation-gaps: 追加の控えの上限ちょうど', () => {
  const make = () => {
    const { features, store } = scene(
      [
        { id: 'a', parent: 'p', outer: box(0, 0, 10, 10) },
        { id: 'b', parent: 'p', outer: box(20, 0, 30, 10) },
      ],
      [{ id: 'p' }],
    );
    return { forest: buildForest(features), store };
  };

  it('値の数が上限ちょうどの控えは、追加の控えとして残す', () => {
    const { forest, store } = make();
    const memo = createAggregateShapeMemo();
    memo.entries.set(asFeatureId('p'), {
      signature: { kind: 'flat', values: Array.from({ length: 200_000 }, () => 999) },
      verdict: 'resolved',
    });
    expect(checkAggregateShapes(forest, store, memo)).toEqual([]);
    expect(memo.previousFlat.has(asFeatureId('p'))).toBe(true);
    expect(memo.previousFlatValues).toBe(200_000);
  });

  it('合計が上限ちょうどになる追加では、古い控えを捨てない', () => {
    const { forest, store } = make();
    const memo = createAggregateShapeMemo();
    memo.previousFlat.set(asFeatureId('other'), {
      signature: { kind: 'flat', values: Array.from({ length: 10 }, () => 999) },
      verdict: 'resolved',
    });
    memo.previousFlatValues = 199_990;
    memo.entries.set(asFeatureId('p'), {
      signature: { kind: 'flat', values: Array.from({ length: 10 }, () => 888) },
      verdict: 'resolved',
    });
    expect(checkAggregateShapes(forest, store, memo)).toEqual([]);
    expect(memo.previousFlat.has(asFeatureId('other'))).toBe(true);
    expect(memo.previousFlat.has(asFeatureId('p'))).toBe(true);
    expect(memo.previousFlatValues).toBe(200_000);
  });
});

describe('validate-mutation-gaps: 手組みの森の控えの作り方', () => {
  it('同じ子を重ねた親子表では、木の控えを作らない', () => {
    const { features, store } = scene(
      [{ id: 'a', parent: 'nested', outer: box(0, 0, 10, 10) }],
      [{ id: 'nested', parent: 'root' }, { id: 'root' }],
    );
    const source = buildForest(features);
    const childrenOf = new Map(source.childrenOf);
    childrenOf.set(asFeatureId('nested'), [asFeatureId('a'), asFeatureId('a')]);
    const forest: Forest = { ...source, childrenOf };
    const memo = createAggregateShapeMemo();
    expect(checkAggregateShapes(forest, store, memo)).toEqual([]);
    // 親子が一対多になっていない複数の木構造では、従来の平坦なキャッシュを使う。木構造の
    // キャッシュは残らない。
    expect(memo.nodes.size).toBe(0);
  });

  it('平らな控えでも、先頭の下の地物の面の変化を見落とさない', () => {
    // 居ない地物を親とする行を混ぜて、平らな控えの経路を通す。
    const make = (dropVertex: boolean) => {
      const { features, store } = scene(
        [
          { id: 'g1', parent: 'c', outer: box(0, 0, 10, 10), dropVertex },
          { id: 'g2', parent: 'c', outer: box(20, 0, 30, 10) },
        ],
        [{ id: 'c', parent: 'p' }, { id: 'p' }],
      );
      const source = buildForest(features);
      const childrenOf = new Map(source.childrenOf);
      childrenOf.set(asFeatureId('ghost'), []);
      const forest: Forest = { ...source, childrenOf };
      return { forest, store };
    };
    const memo = createAggregateShapeMemo();
    const first = make(false);
    expect(checkAggregateShapes(first.forest, first.store, memo)).toEqual([]);
    const second = make(true);
    const violations = checkAggregateShapes(second.forest, second.store, memo);
    expect(violations).toContainEqual({
      kind: HIERARCHY_VIOLATION.ShapeUnresolved,
      featureIds: [asFeatureId('p')],
    });
    expect(violations).toContainEqual({
      kind: HIERARCHY_VIOLATION.ShapeUnresolved,
      featureIds: [asFeatureId('c')],
    });
  });
});
