// 隣接グラフ用の fast-check 生成器（受け入れ基準2 のプロパティテスト基盤）。
//
// 少数の地物 ID に対して、ノード一覧と全辺候補のランダムな部分集合からなる任意の無向グラフを
// 生成する。平面的なグラフだけでなく密なグラフ（つぶれた非平面グラフ）も生成し、
// 基準色不足時に決定的な派生色で衝突なく着色できる経路を検証する。

import fc from 'fast-check';

import { asFeatureId, type FeatureId } from '../ids';
import { type AdjacencyEdge, buildAdjacencyGraph, type AdjacencyGraph } from './adjacency';

export interface GraphSpec {
  readonly graph: AdjacencyGraph;
  readonly nodeIds: readonly FeatureId[];
}

/**
 * `nodeCount` 個のノードと、あり得る全無向辺のランダムな部分集合からなる任意の隣接グラフ。
 * 4 色の基準色を超える密なグラフがときどき出るように辺の確率を調整する。
 */
export function adjacencyGraphArb(maxNodes = 8): fc.Arbitrary<GraphSpec> {
  return fc.integer({ min: 1, max: maxNodes }).chain((nodeCount) => {
    const nodeIds: FeatureId[] = [];
    for (let i = 0; i < nodeCount; i += 1) {
      nodeIds.push(asFeatureId(`f${String(i).padStart(2, '0')}`));
    }
    const possibleEdges: Array<[number, number]> = [];
    for (let i = 0; i < nodeCount; i += 1) {
      for (let j = i + 1; j < nodeCount; j += 1) {
        possibleEdges.push([i, j]);
      }
    }
    return fc
      .array(fc.boolean(), { minLength: possibleEdges.length, maxLength: possibleEdges.length })
      .map((flags) => {
        const edges: AdjacencyEdge[] = [];
        possibleEdges.forEach(([i, j], k) => {
          if (flags[k] === true) {
            const a = nodeIds[i];
            const b = nodeIds[j];
            if (a !== undefined && b !== undefined) edges.push({ a, b });
          }
        });
        return { graph: buildAdjacencyGraph(nodeIds, edges), nodeIds };
      });
  });
}

/** グラフのノードから、自動配色を有効にする対象をランダムに選ぶ部分集合。 */
export function colorableSubsetArb(spec: GraphSpec): fc.Arbitrary<ReadonlySet<FeatureId>> {
  return fc
    .array(fc.boolean(), {
      minLength: spec.nodeIds.length,
      maxLength: spec.nodeIds.length,
    })
    .map((flags) => {
      const set = new Set<FeatureId>();
      spec.nodeIds.forEach((id, i) => {
        if (flags[i] === true) set.add(id);
      });
      return set;
    });
}
