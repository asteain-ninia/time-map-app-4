// 面情報どうしの隣接を、共有頂点から求める。2 つの末端地物が同じ頂点を使い、その年の上位領域が
// 同じなら、隣接とみなす。階層の違う面どうしは、頂点を共有していても隣接にしない。
// その年に存在しない上位領域を指すものは、最上位とみなす。

import { FEATURE_KIND, type Feature, type LeafFeature } from '../feature';
import { effectiveParentId } from '../hierarchy/effective-parent';
import type { FeatureId, VertexId } from '../ids';
import {
  buildReverseIndex,
  createSharedVertexState,
  type ContainerEntry,
} from '../shared-vertex';
import { createVertexStore } from '../vertex';
import {
  buildAdjacencyGraph,
  patchAdjacencyGraph,
  type AdjacencyEdge,
  type AdjacencyGraph,
} from './adjacency';

function isLeaf(feature: Feature): feature is LeafFeature {
  return feature.kind === FEATURE_KIND.Leaf;
}

/**
 * 同じ階層の末端地物の隣接グラフを作る。`features` には、集約地物を含むその年の全部の地物を
 * 渡す。
 */
export function buildAdjacencyFromLeaves(
  features: readonly Feature[],
): AdjacencyGraph {
  const leaves = features.filter(isLeaf);
  const nodes: FeatureId[] = leaves.map((leaf) => leaf.id);
  // 集約地物も含める。末端地物だけでは、上位領域が存在するかを判定できない。
  const present = new Set<FeatureId>(features.map((f) => f.id));

  // 末端地物の、その年の上位領域。最上位なら undefined。
  const layerOf = new Map<FeatureId, FeatureId | undefined>();
  for (const leaf of leaves) layerOf.set(leaf.id, effectiveParentId(leaf, present));
  const reverseIndex = leafReverseIndex(leaves);
  const sameLayer = (a: FeatureId, b: FeatureId): boolean => layerOf.get(a) === layerOf.get(b);

  const edges: AdjacencyEdge[] = [];
  for (const refs of reverseIndex.values()) {
    // この頂点を使う末端地物。1 つの地物の複数の輪が使うことがあるので、重複を除く。
    const owners: FeatureId[] = [];
    const seen = new Set<FeatureId>();
    for (const ref of refs) {
      const owner = ref.container.featureId;
      if (seen.has(owner)) continue;
      seen.add(owner);
      owners.push(owner);
    }
    if (owners.length < 2) continue;
    for (let i = 0; i < owners.length; i += 1) {
      for (let j = i + 1; j < owners.length; j += 1) {
        const a = owners[i];
        const b = owners[j];
        if (a === undefined || b === undefined) continue;
        if (sameLayer(a, b)) edges.push({ a, b });
      }
    }
  }

  return buildAdjacencyGraph(nodes, edges);
}

/** 末端地物の頂点の逆引き。`onlyVertices` を渡すと、その頂点だけを調べる。 */
function leafReverseIndex(leaves: readonly LeafFeature[], onlyVertices?: ReadonlySet<VertexId>) {
  const containers: ContainerEntry[] = [];
  for (const leaf of leaves) for (const ring of leaf.shape.rings) {
    containers.push({ container: { kind: 'ring', featureId: leaf.id, ringId: ring.id }, vertexIds: ring.vertexIds });
  }
  return buildReverseIndex(createSharedVertexState(createVertexStore(), containers), onlyVertices);
}

function citations(leaf: LeafFeature): ReadonlySet<VertexId> {
  const ids = new Set<VertexId>();
  for (const ring of leaf.shape.rings) for (const id of ring.vertexIds) ids.add(id);
  return ids;
}
function sameCitations(a: ReadonlySet<VertexId>, b: ReadonlySet<VertexId>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

/** 地物や輪が重複しているか、連結したキーが衝突しうる id があれば、差分の計算は使わない。 */
function safeUniqueLeaves(features: readonly Feature[]): { present: ReadonlySet<FeatureId>; leaves: Map<FeatureId, LeafFeature> } | undefined {
  const seen = new Set<FeatureId>();
  const leaves = new Map<FeatureId, LeafFeature>();
  for (const f of features) {
    if (seen.has(f.id)) return undefined;
    seen.add(f.id);
    if (!isLeaf(f)) continue;
    if (f.id.includes(':')) return undefined;
    const rings = f.shape.rings.length > 1 ? new Set<string>() : undefined;
    for (const ring of f.shape.rings) {
      if (ring.id.includes(':') || rings?.has(ring.id)) return undefined;
      rings?.add(ring.id);
    }
    leaves.set(f.id, f);
  }
  return { present: seen, leaves };
}

/** 形と並びが同じか。名前・色・座標だけの変更なら、逆引きを作らずに済む。 */
function sameOrderedInputs(a: readonly Feature[], b: readonly Feature[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!, y = b[i]!;
    if (x === y) continue;
    if (x.id !== y.id || x.kind !== y.kind) return false;
    if (isLeaf(x) && (!isLeaf(y) || x.parentId !== y.parentId || x.shape !== y.shape)) return false;
  }
  return true;
}

/**
 * 編集の前後で隣接関係が同じかを、編集前のグラフを作らずに調べる。同じなら変更後のグラフを、違えば
 * null を返す。形か上位領域が変わった末端地物に接する辺だけを比べる。`current` には
 * `buildAdjacencyFromLeaves(after)` の結果を渡す（ここでは確かめない）。
 */
export function adjacencyBeforeFromDelta(
  before: readonly Feature[], after: readonly Feature[], current: AdjacencyGraph,
): AdjacencyGraph | null {
  if (before === after || sameOrderedInputs(before, after)) return current;
  const first = safeUniqueLeaves(before), second = safeUniqueLeaves(after);
  if (first === undefined || second === undefined) return buildAdjacencyFromLeaves(before);
  const { leaves: a, present: presentA } = first, { leaves: b, present: presentB } = second;
  if (a.size !== b.size) return null;
  for (const id of a.keys()) if (!b.has(id)) return null;
  const layerA = new Map<FeatureId, FeatureId | undefined>();
  const changed = new Map<FeatureId, Set<FeatureId>>();
  const wanted = new Set<VertexId>();
  for (const [id, old] of a) {
    const next = b.get(id)!;
    const layer = effectiveParentId(old, presentA);
    layerA.set(id, layer);
    if (layer === effectiveParentId(next, presentB)) {
      if (old.shape === next.shape) continue;
      if (sameCitations(citations(old), citations(next))) continue;
    }
    changed.set(id, new Set());
    for (const vid of citations(old)) wanted.add(vid);
  }
  if (changed.size === 0) return current;
  const expected = new Map([...changed.keys()].map(id => [id, new Set(current.neighbors.get(id) ?? [])]));
  for (const refs of leafReverseIndex([...a.values()], wanted).values()) {
    const owners = new Set(refs.map(ref => ref.container.featureId));
    for (const id of owners) {
      const seen = changed.get(id);
      if (seen === undefined) continue;
      const layer = layerA.get(id);
      for (const neighbor of owners) {
        if (neighbor === id || layerA.get(neighbor) !== layer) continue;
        if (!expected.get(id)!.has(neighbor)) return null;
        seen.add(neighbor);
      }
    }
  }
  for (const [id, seen] of changed) if (seen.size !== expected.get(id)!.size) return null;
  return current;
}

/** 変更前のグラフを保持しているときだけ、影響する節点の辺を組み直す。 */
function adjacencyAfterFromKnown(
  before: readonly Feature[], after: readonly Feature[], previous: AdjacencyGraph,
): AdjacencyGraph | undefined {
  const first = safeUniqueLeaves(before), second = safeUniqueLeaves(after);
  // 重複 ID やコンテナキーの衝突しうる入力の読まれ方を変えない。
  if (first === undefined || second === undefined) return undefined;
  const { leaves: a, present: presentA } = first, { leaves: b, present: presentB } = second;
  const changed = new Set<FeatureId>();
  const layers = new Map<FeatureId, FeatureId | undefined>();
  const wanted = new Set<VertexId>();
  let sameNodes = a.size === b.size;
  // 変わったものが多いときは、差分を調べるより全体を作り直すほうが速い。結果は同じである。
  const limit = Math.max(16, Math.ceil(Math.max(a.size, b.size) / 4));
  for (const id of a.keys()) {
    if (!b.has(id)) {
      changed.add(id);
      if (changed.size > limit) return undefined;
      sameNodes = false;
    }
  }
  for (const [id, next] of b) {
    const old = a.get(id);
    const layer = effectiveParentId(next, presentB);
    layers.set(id, layer);
    if (old === undefined) sameNodes = false;
    else if (layer === effectiveParentId(old, presentA) &&
      (old.shape === next.shape || sameCitations(citations(old), citations(next)))) continue;
    changed.add(id);
    if (changed.size > limit) return undefined;
    for (const vid of citations(next)) wanted.add(vid);
  }
  if (changed.size === 0) return previous;

  // 変わった地物の頂点だけを単一の逆引きで調べる。変わらない地物どうしの辺には触れない。
  const adjacent = new Map<FeatureId, Set<FeatureId>>();
  for (const id of changed) adjacent.set(id, new Set());
  for (const refs of leafReverseIndex([...b.values()], wanted).values()) {
    const owners = new Set(refs.map(ref => ref.container.featureId));
    for (const id of owners) {
      const neighbors = adjacent.get(id);
      if (neighbors === undefined) continue;
      for (const neighbor of owners) {
        if (neighbor !== id && layers.get(id) === layers.get(neighbor)) neighbors.add(neighbor);
      }
    }
  }

  if (sameNodes && [...adjacent].every(([id, neighbors]) => {
    const old = previous.neighbors.get(id) ?? [];
    return old.length === neighbors.size && old.every(n => neighbors.has(n));
  })) return previous;

  // 正規化済みのまま変わらない隣接一覧を使い、変更された節点とその隣接節点だけ正規化し直す。
  return patchAdjacencyGraph(previous, b.keys(), adjacent);
}

/**
 * 直前の 1 回分のグラフをキャッシュする。地物の id・種類・所属・形が前回と同じときだけ使い回す。
 * 年の番号では比べないので、別の年や、重なりの解決の途中の状態を渡しても、古いグラフは返らない。
 */
export function createLeafAdjacencyMemo(): (
  before: readonly Feature[], after: readonly Feature[],
  build: (features: readonly Feature[]) => AdjacencyGraph,
) => { current: AdjacencyGraph; previous: AdjacencyGraph | (() => AdjacencyGraph | null) } {
  let last: { features: readonly Feature[]; graph: AdjacencyGraph } | undefined;
  return (before, after, build) => {
    const previous = last !== undefined && sameOrderedInputs(last.features, before) ? last.graph : undefined;
    const current = last !== undefined && sameOrderedInputs(last.features, after) ? last.graph :
      (previous === undefined ? undefined : adjacencyAfterFromKnown(before, after, previous)) ?? build(after);
    last = { features: after, graph: current };
    return {
      current,
      previous: previous ?? (() => adjacencyBeforeFromDelta(before, after, current)),
    };
  };
}
