// 集約地物の形の検査が集合演算へ渡す仕事の量を数える。
//
// 下位領域の和を 1 つずつ足して作ると、足すたびにそれまでの和の全体を集合演算に通すので、
// 下位領域の数の 2 乗の面を通すことになる（下位領域 100 個の集約地物 1 つで約 5,000 面。
// 消す前に見せる影響の一覧が、下位領域 5,000 件で 1 回 12〜13 秒かかった原因）。
// 時間ではなく、和へ渡した面の数で見る。

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createAggregateFeature, createLeafFeature, type Feature } from '../feature';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { createShape, createTerritoryRing } from '../ring';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

import { buildForest } from './forest';
import { checkAggregateShapes } from './validate';

const work = vi.hoisted(() => ({ unionPieces: 0 }));

vi.mock('../geometry/boolean-ops', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../geometry/boolean-ops')>();
  return {
    ...actual,
    union: (a: Parameters<typeof actual.union>[0], b: Parameters<typeof actual.union>[1]) => {
      work.unionPieces += a.length + b.length;
      return actual.union(a, b);
    },
  };
});

const COLOR = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');

/** 離れた正方形 `count` 個を下位領域に持つ集約地物 1 つ。 */
function scattered(count: number): { features: Feature[]; vertices: Vertex[] } {
  const features: Feature[] = [];
  const vertices: Vertex[] = [];
  const childIds = [];
  for (let i = 0; i < count; i += 1) {
    const lon = -170 + (i % 20) * 3;
    const lat = -60 + Math.floor(i / 20) * 3;
    const corners = [
      createCoordinate(lon, lat),
      createCoordinate(lon + 1, lat),
      createCoordinate(lon + 1, lat + 1),
      createCoordinate(lon, lat + 1),
    ];
    const own = corners.map((q, j) => createVertex(asVertexId(`v${String(i)}-${String(j)}`), q));
    vertices.push(...own);
    const id = asFeatureId(`leaf${String(i)}`);
    childIds.push(id);
    features.push(
      createLeafFeature(
        id,
        createBasicAttributes(`leaf${String(i)}`, 0, 0),
        COLOR,
        createShape([createTerritoryRing(asRingId(`r${String(i)}`), own.map((v) => v.id))]),
        { parentId: asFeatureId('agg') },
      ),
    );
  }
  features.push(createAggregateFeature(asFeatureId('agg'), createBasicAttributes('agg', 0, 0), COLOR, childIds));
  return { features, vertices };
}

describe('集約地物の形の検査が和へ渡す面の数', () => {
  beforeEach(() => {
    work.unionPieces = 0;
  });

  it.each([64, 200])('下位領域 %i 個の和は、下位領域の数の 2 乗の面を通さない', (count) => {
    const { features, vertices } = scattered(count);
    expect(checkAggregateShapes(buildForest(features), createVertexStore(vertices))).toEqual([]);
    // 2 つずつ組にして和を作れば、段ごとに全部の面が 1 度ずつ通る（段は log2 の数）。
    // 1 つずつ足すと count²/2 になる（64 個で約 2,000、200 個で約 20,000）。
    expect(work.unionPieces).toBeLessThanOrEqual(count * (Math.ceil(Math.log2(count)) + 1));
  });
});
