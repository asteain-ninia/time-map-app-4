// 集約地物の形の検査が集合演算へ渡す仕事の量を数える。
//
// 下位領域の和を 1 つずつ足して作ると、足すたびにそれまでの和の全体を集合演算に通すので、
// 下位領域の数の 2 乗の面を通すことになる（下位領域 100 個の集約地物 1 つで約 5,000 面。
// 消す前に見せる影響の一覧が、下位領域 5,000 件で 1 回 12〜13 秒かかった原因）。
// 時間ではなく、和へ渡した面の数で見る。

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aggregate, leafTile } from '../deletion/fixtures';
import type { Feature } from '../feature';
import { createVertexStore, type Vertex } from '../vertex';

import { buildForest } from './forest';
import { checkAggregateShapes } from './validate';

const work = vi.hoisted(() => ({ unionPieces: 0 }));

vi.mock('../geometry/boolean-ops', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../geometry/boolean-ops')>();
  return {
    ...actual,
    settledUnion: (a: Parameters<typeof actual.settledUnion>[0], b: Parameters<typeof actual.settledUnion>[1]) => {
      work.unionPieces += a.length + b.length;
      return actual.settledUnion(a, b);
    },
  };
});

/** 離れた正方形 `count` 個を下位領域に持つ集約地物 1 つ。 */
function scattered(count: number): { features: Feature[]; vertices: Vertex[] } {
  const tiles = Array.from({ length: count }, (_, i) =>
    leafTile(`leaf${String(i)}`, -170 + (i % 20) * 3, -60 + Math.floor(i / 20) * 3, 1, 1, 'agg'));
  return { features: [...tiles.map((t) => t.feature), aggregate('agg')], vertices: tiles.flatMap((t) => t.vertices) };
}

describe('集約地物の形の検査が和へ渡す面の数', () => {
  beforeEach(() => {
    work.unionPieces = 0;
  });

  it.each([64, 200])('下位領域 %i 個の和は、下位領域の数の 2 乗の面を通さない', (count) => {
    const { features, vertices } = scattered(count);
    expect(checkAggregateShapes(buildForest(features), createVertexStore(vertices))).toEqual([]);
    // 2 つずつ組み合わせて和集合を作れば、段ごとにすべての面が 1 度ずつ処理される（段数は log2）。1
    // つずつ結合すると count²/2 になる（64 個で約 2,000、200 個で約 20,000）。
    expect(work.unionPieces).toBeLessThanOrEqual(count * (Math.ceil(Math.log2(count)) + 1));
  });
});
