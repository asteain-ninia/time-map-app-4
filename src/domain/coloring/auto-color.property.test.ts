// 自動配色の計画（computeColorPlan。アプリの塗り直しが通る 1 本）の性質テスト（受け入れ基準 2・6）。
//
// どんな隣接グラフ・どんな対象の選び方でも成り立つこと:
//   1. 対象の面は必ず色をもらい、対象でない面はもらわない。
//   2. 隣り合う対象どうしは同じ塗り色にならない（隣接同色ゼロ）。
//   3. 対象は、隣り合う手塗りの面（対象でない面）の塗り色とも同じにならない。
//   4. 同じ入力なら同じ計画になり、入力のグラフを変えない。

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import type { FeatureId } from '../ids';
import { adjacencySignature, neighborsOf } from './adjacency';
import { computeColorPlan, type ColorPlan } from './auto-color';
import { adjacencyGraphArb, colorableSubsetArb, type GraphSpec } from './coloring.arbitraries';
import { DEFAULT_PALETTE, colorAtIndex } from './palette';

/** グラフと、自動配色の対象の集合。 */
const graphWithTargetsArb = adjacencyGraphArb().chain((spec) =>
  colorableSubsetArb(spec).map((targets) => ({ spec, targets })),
);

/** 対象でない面に、パレットの色を手塗りの色として配る（対象が最初に選びたがる色と重なるようにする）。 */
function pinnedFillsArb(
  spec: GraphSpec,
  targets: ReadonlySet<FeatureId>,
): fc.Arbitrary<ReadonlyMap<FeatureId, string>> {
  const manual = spec.nodeIds.filter((id) => !targets.has(id));
  return fc
    .array(fc.integer({ min: 0, max: 7 }), { minLength: manual.length, maxLength: manual.length })
    .map((indices) => new Map(manual.map((id, i) => [id, colorAtIndex(DEFAULT_PALETTE, indices[i] ?? 0)] as const)));
}

/** 隣り合う対象どうしで塗り色が同じ組（1 組を 1 回だけ数える）。 */
function sameFillNeighbours(spec: GraphSpec, plan: ColorPlan): Array<readonly [FeatureId, FeatureId]> {
  const pairs: Array<readonly [FeatureId, FeatureId]> = [];
  for (const id of spec.graph.nodes) {
    const mine = plan.get(id);
    if (mine === undefined) continue;
    for (const neighbor of neighborsOf(spec.graph, id)) {
      if (!(id < neighbor)) continue;
      if (plan.get(neighbor)?.fillColor === mine.fillColor) pairs.push([id, neighbor]);
    }
  }
  return pairs;
}

describe('computeColorPlan（性質）', () => {
  it('対象だけが色をもらい、隣り合う対象どうしは同じ塗り色にならない', () => {
    fc.assert(
      fc.property(graphWithTargetsArb, ({ spec, targets }) => {
        const plan = computeColorPlan(spec.graph, DEFAULT_PALETTE, targets);
        expect([...plan.keys()].sort()).toEqual([...targets].sort());
        expect(sameFillNeighbours(spec, plan)).toEqual([]);
      }),
    );
  });

  it('隣り合う手塗りの面の色も避ける（対象どうしの色分けも保つ）', () => {
    fc.assert(
      fc.property(
        graphWithTargetsArb.chain(({ spec, targets }) =>
          pinnedFillsArb(spec, targets).map((pinned) => ({ spec, targets, pinned })),
        ),
        ({ spec, targets, pinned }) => {
          const plan = computeColorPlan(spec.graph, DEFAULT_PALETTE, targets, pinned);
          expect([...plan.keys()].sort()).toEqual([...targets].sort());
          expect(sameFillNeighbours(spec, plan)).toEqual([]);
          for (const [id, mine] of plan) {
            for (const neighbor of neighborsOf(spec.graph, id)) {
              expect(pinned.get(neighbor)).not.toBe(mine.fillColor);
            }
          }
        },
      ),
    );
  });

  it('同じ入力なら同じ計画になり、入力のグラフを変えない', () => {
    fc.assert(
      fc.property(graphWithTargetsArb, ({ spec, targets }) => {
        const before = adjacencySignature(spec.graph);
        const a = computeColorPlan(spec.graph, DEFAULT_PALETTE, targets);
        const b = computeColorPlan(spec.graph, DEFAULT_PALETTE, targets);
        expect([...a.entries()]).toEqual([...b.entries()]);
        expect(adjacencySignature(spec.graph)).toBe(before);
      }),
    );
  });
});
