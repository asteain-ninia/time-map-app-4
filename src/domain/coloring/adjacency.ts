// 隣接グラフ。面情報どうしの隣接を、いつも同じ並びで持つ。隣接そのものは
// `adjacency-from-features.ts` が求める。

import type { FeatureId } from '../ids';
import { idToString } from '../ids';

/** 2 つの異なる地物 ID の間の無向辺。共有境界を表す。 */
export interface AdjacencyEdge {
  readonly a: FeatureId;
  readonly b: FeatureId;
}

/** 隣接グラフ。地物も隣も id の順に並び、辺は両方の側に 1 回ずつ入る。 */
export interface AdjacencyGraph {
  /** ID 順に並べた全節点。処理順を安定させるための並びである。 */
  readonly nodes: readonly FeatureId[];
  /** 節点 ID から、ID 順に並べた隣接節点一覧への写像。 */
  readonly neighbors: ReadonlyMap<FeatureId, readonly FeatureId[]>;
  /** 地物と辺の全部を表す文字列。隣接が変わったかの比較に使う。作るときに 1 回だけ求める。 */
  readonly signature: string;
}

/** id の文字列どうしを比べる。呼び出し側は、id を 1 回だけ文字列に直して使い回す。 */
function compareStr(sa: string, sb: string): number {
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/** 地物と辺から隣接グラフを作る。自分への辺、重複した辺、`nodes` に無い地物への辺は無視する。 */
export function buildAdjacencyGraph(
  nodes: Iterable<FeatureId>,
  edges: Iterable<AdjacencyEdge>,
): AdjacencyGraph {
  const nodeSet = new Set<FeatureId>(nodes);
  const adj = new Map<FeatureId, Set<FeatureId>>();
  for (const id of nodeSet) {
    adj.set(id, new Set<FeatureId>());
  }
  for (const edge of edges) {
    if (edge.a === edge.b) continue;
    if (!nodeSet.has(edge.a) || !nodeSet.has(edge.b)) continue;
    adj.get(edge.a)?.add(edge.b);
    adj.get(edge.b)?.add(edge.a);
  }
  const idStr = new Map<FeatureId, string>();
  for (const id of nodeSet) {
    idStr.set(id, idToString(id));
  }
  const strOf = (id: FeatureId): string => idStr.get(id) ?? idToString(id);
  const sortedNodes = [...nodeSet].sort((a, b) => compareStr(strOf(a), strOf(b)));
  const neighbors = new Map<FeatureId, readonly FeatureId[]>();
  for (const id of sortedNodes) {
    const set = adj.get(id) ?? new Set<FeatureId>();
    neighbors.set(id, [...set].sort((a, b) => compareStr(strOf(a), strOf(b))));
  }
  const signature = computeAdjacencySignature(sortedNodes, neighbors, strOf);
  return { nodes: sortedNodes, neighbors, signature };
}

/**
 * 隣接グラフの一部だけを差し替える。`replacements` には、増えた・消えた・辺が変わった
 * 地物をすべて入れる（消えた地物は空の集合）。残る地物には、変更後の隣を全部入れる。結果は全体を
 * 作り直した場合と同じになる。
 */
export function patchAdjacencyGraph(
  previous: AdjacencyGraph, nodes: Iterable<FeatureId>,
  replacements: ReadonlyMap<FeatureId, ReadonlySet<FeatureId>>,
): AdjacencyGraph {
  const nodeSet = new Set(nodes);
  const compare = (a: FeatureId, b: FeatureId) => compareStr(idToString(a), idToString(b));
  const sortedNodes = nodeSet.size === previous.nodes.length && previous.nodes.every(id => nodeSet.has(id))
    ? previous.nodes : [...nodeSet].sort(compare);
  // 変更節点以外で古い辺を取り除く／新しい辺を足す必要のある節点。
  const affected = new Map<FeatureId, Set<FeatureId>>();
  const neighborsOfAffected = (id: FeatureId): Set<FeatureId> | undefined => {
    if (replacements.has(id) || !nodeSet.has(id)) return undefined;
    let set = affected.get(id);
    if (set === undefined) {
      set = new Set((previous.neighbors.get(id) ?? []).filter(n => !replacements.has(n) && nodeSet.has(n)));
      affected.set(id, set);
    }
    return set;
  };
  for (const [id, next] of replacements) {
    for (const old of previous.neighbors.get(id) ?? []) neighborsOfAffected(old);
    if (nodeSet.has(id)) for (const neighbor of next) neighborsOfAffected(neighbor)?.add(id);
  }
  const neighbors = new Map<FeatureId, readonly FeatureId[]>();
  for (const id of sortedNodes) {
    const replacement = replacements.get(id) ?? affected.get(id);
    neighbors.set(id, replacement === undefined ? previous.neighbors.get(id) ?? [] :
      [...replacement].filter(n => n !== id && nodeSet.has(n)).sort(compare));
  }
  return { nodes: sortedNodes, neighbors, signature: computeAdjacencySignature(sortedNodes, neighbors) };
}

/** 指定した節点の隣接節点一覧を返す。節点が存在しない場合は空配列を返す。 */
export function neighborsOf(graph: AdjacencyGraph, id: FeatureId): readonly FeatureId[] {
  return graph.neighbors.get(id) ?? [];
}

/** 地物と辺の全部を表す文字列を作る。 */
function computeAdjacencySignature(
  nodes: readonly FeatureId[],
  neighbors: ReadonlyMap<FeatureId, readonly FeatureId[]>,
  strOf: (id: FeatureId) => string = idToString,
): string {
  const edges: Array<readonly [string, string]> = [];
  for (const id of nodes) {
    const sid = strOf(id);
    for (const n of neighbors.get(id) ?? []) {
      const sn = strOf(n);
      // 各無向辺を (小, 大) の順で 1 回だけ追加する。
      if (sid < sn) edges.push([sid, sn]);
    }
  }
  // 地物も隣も id の順なので、並べ替えは要らない。隣の無い地物も入れる。区切り文字でつなぐと、
  // 区切り文字を含む id が別のグラフと同じ文字列になるので、JSON にする。
  return JSON.stringify([nodes.map(strOf), edges]);
}

/** 隣接グラフの {@link AdjacencyGraph.signature} を返す。 */
export function adjacencySignature(graph: AdjacencyGraph): string {
  return graph.signature;
}
