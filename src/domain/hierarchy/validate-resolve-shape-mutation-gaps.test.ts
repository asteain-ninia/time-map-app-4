// 変異検査（条件の反転・境の等号外し）で既存の検査が落ちなかった所を固定する。
// 対象は validate.ts と resolve-shape.ts。画面の文言には触れない。

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createAggregateFeature, createLeafFeature, type Feature } from '../feature';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing, type Ring } from '../ring';
import { createVertex, createVertexStore, type Vertex, type VertexStore } from '../vertex';

import { buildForest, type Forest } from './forest';
import {
  checkAggregateShapes,
  checkTopLevelEquivalence,
  createAggregateShapeMemo,
  HIERARCHY_VIOLATION,
} from './validate';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');
const box = (x: number, y: number): [number, number][] => [
  [x, y],
  [x + 10, y],
  [x + 10, y + 10],
  [x, y + 10],
];

interface LeafOptions {
  readonly parent?: string;
  readonly hole?: readonly [number, number][];
  /** 真なら頂点を 1 つ表に入れない（面が解決できない）。 */
  readonly dropVertex?: boolean;
}

function leaf(
  id: string,
  pts: readonly [number, number][],
  options: LeafOptions = {},
): { feature: Feature; vertices: Vertex[] } {
  const vertices: Vertex[] = [];
  const mint = (tag: string, ps: readonly [number, number][], drop: boolean) =>
    ps.map(([x, y], i) => {
      const v = createVertex(asVertexId(`${id}-${tag}${String(i)}`), createCoordinate(x, y));
      if (!(drop && i === 0)) vertices.push(v);
      return v.id;
    });
  const outerId = asRingId(`${id}-o`);
  const rings: Ring[] = [createTerritoryRing(outerId, mint('o', pts, options.dropVertex === true))];
  if (options.hole !== undefined) {
    rings.push(createHoleRing(asRingId(`${id}-h`), mint('h', options.hole, false), outerId));
  }
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 0),
    COLOR,
    createShape(rings),
    options.parent === undefined ? {} : { parentId: asFeatureId(options.parent) },
  );
  return { feature, vertices };
}

function agg(id: string, childIds: readonly string[], parent?: string): Feature {
  return createAggregateFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 0),
    COLOR,
    childIds.map(asFeatureId),
    parent === undefined ? {} : { parentId: asFeatureId(parent) },
  );
}

describe('validate-mutation-gaps: 居ない上位領域を指す記録の最上位の印', () => {
  it('上位領域が居なければ、最上位でないという印とは食い違う', () => {
    // 居ない上位領域を指す記録は、その年は最上位と読む。印が「最上位でない」なら食い違い。
    const child = leaf('b', box(0, 0), { parent: 'ghost' });
    const forest = buildForest([child.feature]);
    const notTop = new Map<FeatureId, boolean>([[asFeatureId('b'), false]]);
    expect(checkTopLevelEquivalence(forest, notTop)).toEqual([
      { kind: HIERARCHY_VIOLATION.TopLevelMismatch, featureIds: [asFeatureId('b')] },
    ]);
    const top = new Map<FeatureId, boolean>([[asFeatureId('b'), true]]);
    expect(checkTopLevelEquivalence(forest, top)).toEqual([]);
  });
});

describe('validate-mutation-gaps: 下位領域の和が弾かれる形', () => {
  it('頂点の無い穴を持つ下位領域が居れば、和は作れないと言う', () => {
    // 穴の輪に頂点が 1 つも無い面は、集合演算が弾く。和の相手が 2 つ居ても、
    // 先頭の下位領域だけを見て済ませない。
    const a = leaf('a', box(0, 0), { parent: 'p' });
    const b = leaf('b', box(20, 0), { parent: 'p', hole: [] });
    const store: VertexStore = createVertexStore([...a.vertices, ...b.vertices]);
    const forest = buildForest([a.feature, b.feature, agg('p', ['a', 'b'])]);
    expect(checkAggregateShapes(forest, store)).toEqual([
      { kind: HIERARCHY_VIOLATION.ShapeUnresolved, featureIds: [asFeatureId('p')] },
    ]);
  });
});

describe('validate-mutation-gaps: 追加の控えの上限ちょうど', () => {
  const scene = () => {
    const a = leaf('a', box(0, 0), { parent: 'p' });
    const b = leaf('b', box(20, 0), { parent: 'p' });
    return {
      forest: buildForest([a.feature, b.feature, agg('p', ['a', 'b'])]),
      store: createVertexStore([...a.vertices, ...b.vertices]),
    };
  };

  it('値の数が上限ちょうどの控えは、追加の控えとして残す', () => {
    const { forest, store } = scene();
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
    const { forest, store } = scene();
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
    const a = leaf('a', box(0, 0), { parent: 'nested' });
    const features = [a.feature, agg('nested', ['a'], 'root'), agg('root', ['nested'])];
    const source = buildForest(features);
    const childrenOf = new Map(source.childrenOf);
    childrenOf.set(asFeatureId('nested'), [asFeatureId('a'), asFeatureId('a')]);
    const forest: Forest = { ...source, childrenOf };
    const memo = createAggregateShapeMemo();
    const store = createVertexStore(a.vertices);
    expect(checkAggregateShapes(forest, store, memo)).toEqual([]);
    // 親子が一対多に揃っていない森は従来の平らな控えを使う。木の控えは残らない。
    expect(memo.nodes.size).toBe(0);
  });

  it('平らな控えでも、先頭の下の地物の面の変化を見落とさない', () => {
    // 居ない地物を親とする行を混ぜて、平らな控えの経路を通す。
    const make = (dropVertex: boolean) => {
      const g1 = leaf('g1', box(0, 0), { parent: 'c', dropVertex });
      const g2 = leaf('g2', box(20, 0), { parent: 'c' });
      const features = [g1.feature, g2.feature, agg('c', ['g1', 'g2'], 'p'), agg('p', ['c'])];
      const source = buildForest(features);
      const childrenOf = new Map(source.childrenOf);
      childrenOf.set(asFeatureId('ghost'), []);
      const forest: Forest = { ...source, childrenOf };
      return { forest, store: createVertexStore([...g1.vertices, ...g2.vertices]) };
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
