// 深度を切り替えて表示しない集約地物の記憶も、入力変更後に再照合する。
import { describe, expect, it, vi } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createAggregateFeature, createLeafFeature } from '../feature';
import { buildForest } from '../hierarchy/forest';
import * as forestModule from '../hierarchy/forest';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { createShape, createTerritoryRing } from '../ring';
import { createVertex, createVertexStore } from '../vertex';
import * as vertexModule from '../vertex';
import { buildDisplayDecisions } from './depth-focus';
import { createDisplayShapeCache, resolveDisplayShapes } from './resolve-display-shapes';

const fid = asFeatureId;
const color = createColorInfo(true, '#102030', '#405060', '#708090');

function material() {
  const root = fid('P');
  const children = ['A', 'B'];
  const features = [
    createAggregateFeature(root, createBasicAttributes('P', 0, 1), color, children.map(fid)),
    ...children.map((id) => createLeafFeature(
      fid(id), createBasicAttributes(id, 0, 1), color,
      createShape([createTerritoryRing(asRingId(id), [0, 1, 2, 3].map((i) => asVertexId(id + i)))]),
      { parentId: root },
    )),
  ];
  const vertices = children.flatMap((id, n) => [
    [0, 0], [1, 0], [1, 1], [0, 1],
  ].map(([x, y], i) => createVertex(asVertexId(id + i), createCoordinate(x! + n * 4, y! + n * 4))));
  const forest = buildForest(features);
  return {
    forest, features, vertices, root,
    collapsed: buildDisplayDecisions({ forest, globalThreshold: 0 }),
    expanded: buildDisplayDecisions({ forest, globalThreshold: 1 }),
  };
}

describe('表示しない間に入力が変わった形の記憶', () => {
  it.each(['move', 'restore', 'remove'] as const)('%s: 非表示→再表示で最新の形・失敗を得る', (change) => {
    const { forest, vertices, root, collapsed, expanded } = material();
    const target = asVertexId('A2');
    const complete = createVertexStore(vertices);
    const missing = createVertexStore(vertices.filter((v) => v.id !== target));
    const moved = createVertexStore(vertices.map((v) => v.id === target
      ? createVertex(target, createCoordinate(1.5, 1.5)) : v));
    const beforeStore = change === 'restore' ? missing : complete;
    const afterStore = change === 'restore' ? complete : change === 'remove' ? missing : moved;
    const cache = createDisplayShapeCache();

    const before = resolveDisplayShapes(forest, beforeStore, collapsed, cache);
    expect(before).toEqual(resolveDisplayShapes(forest, beforeStore, collapsed));
    const expected = resolveDisplayShapes(forest, afterStore, collapsed);
    expect(expected).not.toEqual(before);
    expect(before.failures).toHaveLength(change === 'restore' ? 1 : 0);
    expect(expected.failures).toHaveLength(change === 'remove' ? 1 : 0);

    const hidden = resolveDisplayShapes(forest, afterStore, expanded, cache);
    expect(hidden).toEqual(resolveDisplayShapes(forest, afterStore, expanded));
    expect(hidden.shapes.every((s) => s.geometrySourceId !== root)).toBe(true);
    expect(cache.entries.has(root)).toBe(true);

    // 同じ新しい森/storeで別の表示設定を何回通っても、未照合のPを有効にしない。
    const hiddenWalk = vi.spyOn(forestModule, 'descendantIds');
    try {
      expect(resolveDisplayShapes(forest, afterStore, expanded, cache)).toEqual(hidden);
      expect(hiddenWalk).not.toHaveBeenCalled();
    } finally {
      hiddenWalk.mockRestore();
    }
    const returned = resolveDisplayShapes(forest, afterStore, collapsed, cache);
    expect(returned).toEqual(expected);

    const walk = vi.spyOn(forestModule, 'descendantIds');
    const read = vi.spyOn(vertexModule, 'getVertex');
    try {
      // Every retained source has now been validated on the new pair.
      expect(resolveDisplayShapes(forest, afterStore, collapsed, cache)).toEqual(expected);
      expect(resolveDisplayShapes(forest, afterStore, expanded, cache)).toEqual(hidden);
      expect(walk).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
    } finally {
      walk.mockRestore();
      read.mockRestore();
    }
  });

  it('別のstoreで照合した結果が同じなら形を使い回し、その後は走査しない', () => {
    const { forest, vertices, collapsed, expanded } = material();
    const store = createVertexStore(vertices);
    const otherStore = createVertexStore([...vertices, createVertex(asVertexId('unused'), createCoordinate(20, 20))]);
    const cache = createDisplayShapeCache();
    const first = resolveDisplayShapes(forest, store, collapsed, cache);
    resolveDisplayShapes(forest, otherStore, expanded, cache);
    const walk = vi.spyOn(forestModule, 'descendantIds');
    const read = vi.spyOn(vertexModule, 'getVertex');
    try {
      const again = resolveDisplayShapes(forest, otherStore, collapsed, cache);
      expect(again).toEqual(first);
      expect(again.shapes[0]!.shape).toBe(first.shapes[0]!.shape);
      expect(walk).toHaveBeenCalledTimes(1);
      expect(read).toHaveBeenCalledTimes(8);
      walk.mockClear();
      read.mockClear();
      expect(resolveDisplayShapes(forest, otherStore, collapsed, cache)).toEqual(first);
      expect(walk).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
    } finally {
      walk.mockRestore();
      read.mockRestore();
    }
  });

  it('変更なしの深度往復も、照合済みの形をたどらず再利用する', () => {
    const { forest, vertices, collapsed, expanded } = material();
    const store = createVertexStore(vertices);
    const cache = createDisplayShapeCache();
    const first = resolveDisplayShapes(forest, store, collapsed, cache);
    const leaves = resolveDisplayShapes(forest, store, expanded, cache);
    const walk = vi.spyOn(forestModule, 'descendantIds');
    const read = vi.spyOn(vertexModule, 'getVertex');
    try {
      const again = resolveDisplayShapes(forest, store, collapsed, cache);
      expect(again).toEqual(first);
      expect(again.shapes[0]!.shape).toBe(first.shapes[0]!.shape);
      expect(resolveDisplayShapes(forest, store, expanded, cache)).toEqual(leaves);
      expect(walk).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
    } finally {
      walk.mockRestore();
      read.mockRestore();
    }
  });
});
