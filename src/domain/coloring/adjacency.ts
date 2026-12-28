// U33 の隣接グラフ。四色塗分けの入力であり、再配色を行うかどうかの判定基準にもなる。
// 選択された作中時間における面情報の集合について、同一階層で境界を共有する組（隣接関係）を表す
// （FR-101）。
//
// このモジュールは隣接関係そのものは算出しない。共有境界の算出は依存する U10 / U11 の責務である
// （仕様 §やらないこと）。受け取ったグラフを安定した決定的な形（並べ替えた節点一覧と正規化した無向
// 辺）に整え、彩色結果が入力だけで決まるようにする（教訓 5.19 決定性）。
//
// グラフの構築と差分比較は純粋で決定的であり、入力を変更しない。

import type { FeatureId } from '../ids';
import { idToString } from '../ids';

/** 2 つの異なる地物 ID の間の無向辺。共有境界を表す。 */
export interface AdjacencyEdge {
  readonly a: FeatureId;
  readonly b: FeatureId;
}

/**
 * 正規化された決定的な隣接グラフ。並べ替えた節点一覧と、各節点から並べ替えた隣接節点一覧への写像を
 * 持つ。自己辺は除かれ、各無向辺は双方向に 1 回ずつ現れる。
 * 正規化を単一の真実源に保つため、このモジュールの全構築または差分の入口で構築する。
 */
export interface AdjacencyGraph {
  /** ID 順に並べた全節点。処理順を安定させるための並びである（教訓 5.19）。 */
  readonly nodes: readonly FeatureId[];
  /** 節点 ID から、ID 順に並べた隣接節点一覧への写像。 */
  readonly neighbors: ReadonlyMap<FeatureId, readonly FeatureId[]>;
  /**
   * このグラフの節点集合と無向辺集合を表す、比較可能な正規化済み署名。
   * 構築時に 1 回だけ算出する（{@link computeAdjacencySignature} を参照）。
   * 再配色の判定では、比較のたびに辺集合を並べ替えて結合せず、この算出済みの文字列同士を比較する。
   */
  readonly signature: string;
}

/**
 * 文字列に変換済みの 2 つの ID を比較する。{@link buildAdjacencyGraph} 内の比較関数は、
 * 各 ID の文字列を最初に 1 回だけ `idStr` に求めてキャッシュし、すべての比較と署名作成で再
 * 利用する。比較ごとに {@link idToString} を 2 回呼び出したり（O(V·d·log d) 回の無駄な呼び出し）、
 * {@link computeAdjacencySignature} で節点や辺ごとに呼び出し直したりするのを避けるためである。
 * 比較自体は従来と同じ辞書順なので、決定性は変わらない。
 */
function compareStr(sa: string, sb: string): number {
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/**
 * 節点集合と辺一覧から正規化済みの隣接グラフを構築する。節点と各隣接節点一覧は ID 順に並ぶ。
 * 自己辺（a===b）と重複辺は無視する。`nodes` に含まれない節点を参照する辺も無視する（指定された節点
 * 集合に対して閉じたグラフになる）。純粋関数であり、入力を変更しない。
 */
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
  // 各 ID の文字列表現を 1 回だけ求め、すべての並べ替え比較と署名作成で再利用する。
  // 比較ごとに idToString を 2 回呼んだり、computeAdjacencySignature で節点や辺ごとに再
  // 計算したりしないためである。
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
 * 既に正規化したグラフの一部の隣接一覧を差し替える（B177）。replacements は新規・消失・辺に影響した
 * 節点をすべて含み（消失した節点は空集合）、存続する節点については変更後の完全な隣接先を持つ。
 * 変更された節点とそれに接する節点だけ、一覧を組み直す。元のグラフは変更しない。節点集合・隣接の
 * 並び・署名は、全体の構築と同じ正規化を使う。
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

/**
 * 正規化済みのグラフデータから、一意に比較できる署名を算出する。全構築と差分構築から 1 回だけ
 * 呼ばれ、結果はグラフの {@link AdjacencyGraph.signature} にキャッシュされる。同じ節点集合と同じ
 * 共有境界を持つ 2 つのグラフは、挿入順にかかわらず同じ文字列になる。再配色の判定はこの結果の状態を
 * 表すキーで行う（教訓 5.6）。
 */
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
  // 並べ替えは不要である。節点も隣接一覧も ID 順に並んでおり、`sid < sn` の辺だけをその順に
  // 集めるため、辺の並びは最初から `(sid, sn)` 順になっている（B177）。
  //
  // 孤立した節点も含めることで、辺のない節点が追加された場合も署名が異なるようにする。
  // JSON で符号化することで、区切り文字（','、';'、'|'）を含む ID の衝突を防ぐ。
  // 単一の節点 "a,b" が 2 つの節点 "a" と "b" と同じ署名になると、再配色の判定が実際の隣接変化を
  // 見逃してしまうためである。
  return JSON.stringify([nodes.map(strOf), edges]);
}

/**
 * グラフの節点集合と無向辺集合を表す、比較可能な正規化済み署名を返す。
 * 構築時に 1 回だけ算出されグラフ上にキャッシュされる（教訓 5.6: 呼び出し経路ではなく結果状態で
 * 変化を検出する）。この関数はキャッシュされた値を O(1) で返すため、繰り返しの再配色判定で辺集合を
 * 並べ替え直すことがない。
 */
export function adjacencySignature(graph: AdjacencyGraph): string {
  return graph.signature;
}
