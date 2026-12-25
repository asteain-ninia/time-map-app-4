// 外接の箱の接触判定（bbox.ts）と、1件だけ末端の形を取り出す口
// （terminals.ts の extractTerminalShape）の境目を直接固定する。
// 変異検査（M20）で、既存の検査では判定の境目が守られていなかった所だけを足した。
//
//   npx vitest run src/domain/spatial/spatial-mutation-gaps.test.ts

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createAggregateFeature, createLeafFeature } from '../feature';
import { buildForest } from '../hierarchy/forest';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { createShape, createTerritoryRing } from '../ring';
import { createVertex, createVertexStore } from '../vertex';

import { bboxesIntersect } from './bbox';
import { extractTerminalShape } from './terminals';

describe('bboxesIntersect は4辺とも接触を交わりとみなす', () => {
  const a = { minX: 0, minY: 0, maxX: 10, maxY: 10 };

  it('左辺で接する箱は交わる', () => {
    expect(bboxesIntersect(a, { minX: -10, minY: 0, maxX: 0, maxY: 10 })).toBe(true);
    expect(bboxesIntersect(a, { minX: -11, minY: 0, maxX: -1, maxY: 10 })).toBe(false);
  });

  it('下辺で接する箱は交わる', () => {
    expect(bboxesIntersect(a, { minX: 0, minY: -10, maxX: 10, maxY: 0 })).toBe(true);
    expect(bboxesIntersect(a, { minX: 0, minY: -11, maxX: 10, maxY: -1 })).toBe(false);
  });

  it('上辺で接する箱は交わる', () => {
    expect(bboxesIntersect(a, { minX: 0, minY: 10, maxX: 10, maxY: 20 })).toBe(true);
    expect(bboxesIntersect(a, { minX: 0, minY: 11, maxX: 10, maxY: 21 })).toBe(false);
  });
});

const attrs = createBasicAttributes('n', 0, 100);
const color = createColorInfo(true, '#fff', '#0ff', '#000');

function leafSquare(name: string, parentId?: ReturnType<typeof asFeatureId>) {
  const corners = [
    createCoordinate(0, 0),
    createCoordinate(10, 0),
    createCoordinate(10, 10),
    createCoordinate(0, 10),
  ];
  const vertices = corners.map((c, i) => createVertex(asVertexId(`${name}-v${i}`), c));
  const ring = createTerritoryRing(
    asRingId(`${name}-r`),
    vertices.map((v) => v.id),
  );
  const optional = parentId === undefined ? {} : { parentId };
  const feature = createLeafFeature(asFeatureId(name), attrs, color, createShape([ring]), optional);
  return { feature, vertices };
}

describe('extractTerminalShape は1件だけ末端の形を取り出す', () => {
  it('形のある末端は id と形を返す', () => {
    const leaf = leafSquare('LEAF');
    const forest = buildForest([leaf.feature]);
    const store = createVertexStore(leaf.vertices);
    const terminal = extractTerminalShape(forest, store, asFeatureId('LEAF'));
    expect(terminal?.id).toBe(asFeatureId('LEAF'));
    expect(terminal?.shape).toHaveLength(1);
    expect(terminal?.shape[0]?.[0]).toContainEqual(createCoordinate(10, 10));
  });

  it('知らない id は undefined', () => {
    const leaf = leafSquare('LEAF');
    const forest = buildForest([leaf.feature]);
    const store = createVertexStore(leaf.vertices);
    expect(extractTerminalShape(forest, store, asFeatureId('GHOST'))).toBeUndefined();
  });

  it('子を持つ集約は、子の形から面積が導けても undefined', () => {
    const child = leafSquare('CHILD', asFeatureId('PARENT'));
    const parent = createAggregateFeature(asFeatureId('PARENT'), attrs, color, [
      asFeatureId('CHILD'),
    ]);
    const forest = buildForest([parent, child.feature]);
    const store = createVertexStore(child.vertices);
    expect(extractTerminalShape(forest, store, asFeatureId('PARENT'))).toBeUndefined();
    expect(extractTerminalShape(forest, store, asFeatureId('CHILD'))?.id).toBe(
      asFeatureId('CHILD'),
    );
  });

  it('形の無い末端は undefined', () => {
    const empty = createLeafFeature(asFeatureId('EMPTY'), attrs, color, createShape([]));
    const forest = buildForest([empty]);
    const store = createVertexStore([]);
    expect(extractTerminalShape(forest, store, asFeatureId('EMPTY'))).toBeUndefined();
  });
});
