// U33 adjacency derivation from features (FR-101): build the neighbour graph the
// four-color assignment consumes by SHARED-VERTEX co-citation, scoped to a single
// hierarchy layer (同一階層).
//
// SINGLE SOURCE OF "WHO SHARES A VERTEX" (教訓 5.29): the co-citation is derived
// through the shared-vertex reverse index (`buildReverseIndex`, shared-vertex §4.1
// "THE single derivation"), the SAME derivation the sharing / linked-move /
// unshare / continuity paths use — not a second bespoke ring walk that could drift
// from it. Two leaves are neighbours iff some VertexId is cited by BOTH of their
// rings. SpatialIndex / HitIndex are deliberately NOT used here: those are bbox
// broad-phase for point / overlap hit-testing, not topological adjacency.
//
// SAME-LAYER RULE (FR-101 / FR-37 直轄領): `featuresAt` unions a top-level leaf
// with an aggregate's CHILD leaves — and FR-37 (a 形状持ち末端 gaining children)
// now creates exactly such shape-bearing children. A child leaf that shares a
// coincident boundary vertex with a top-level leaf must NOT constrain it: they are
// different layers. Edges are therefore raised ONLY between leaves with the SAME
// EFFECTIVE parent at this time (`effectiveParentId`; undefined == the top-level
// layer). A leaf whose recorded parent is absent from `features` (その年に存在しない
// 上位領域。B191) is read as top-level, so `features` must be the WHOLE slice
// (aggregates included), not only the leaves. Every leaf is still a node, so each
// layer is an independent component the greedy colorer colours on its own (a
// disconnected graph is coloured per-component).
//
// PURITY (受け入れ基準6): pure, deterministic; normalization (sorted nodes /
// neighbours / signature) is delegated to `buildAdjacencyGraph`.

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
  type AdjacencyEdge,
  type AdjacencyGraph,
} from './adjacency';

function isLeaf(feature: Feature): feature is LeafFeature {
  return feature.kind === FEATURE_KIND.Leaf;
}

/**
 * Build the same-layer shared-vertex adjacency graph for the leaf features
 * effective at a time. Nodes = every leaf id; edges = pairs of SAME-layer leaves
 * that co-cite a VertexId (a shared boundary). The reverse index reads only the
 * containers (ring vertexId lists), never coordinates (B177: 頂点表は読まれて
 * いなかったので引数から外した。存在しない頂点 id の引用でも辺が立つ現行仕様は
 * そのまま)。
 */
export function buildAdjacencyFromLeaves(
  features: readonly Feature[],
): AdjacencyGraph {
  const leaves = features.filter(isLeaf);
  const nodes: FeatureId[] = leaves.map((leaf) => leaf.id);
  // その年に居る地物の全部（集約地物を含む）。上位領域は普通は集約地物なので、面だけから作ってはいけない。
  const present = new Set<FeatureId>(features.map((f) => f.id));

  // The effective parent per leaf (undefined => the top-level layer) — the same-layer edge gate.
  const layerOf = new Map<FeatureId, FeatureId | undefined>();
  for (const leaf of leaves) layerOf.set(leaf.id, effectiveParentId(leaf, present));
  const reverseIndex = leafReverseIndex(leaves);
  const sameLayer = (a: FeatureId, b: FeatureId): boolean => layerOf.get(a) === layerOf.get(b);

  const edges: AdjacencyEdge[] = [];
  for (const refs of reverseIndex.values()) {
    // The DISTINCT leaf ids citing this vertex (a leaf may cite it from several
    // rings — dedupe so its own re-citation never becomes a self-edge / phantom).
    const owners: FeatureId[] = [];
    const seen = new Set<FeatureId>();
    for (const ref of refs) {
      const owner = ref.container.featureId;
      if (seen.has(owner)) continue;
      seen.add(owner);
      owners.push(owner);
    }
    if (owners.length < 2) continue;
    // Every SAME-layer pair among the co-citing leaves gets an undirected edge;
    // buildAdjacencyGraph normalizes (sorts, dedupes, drops any self-edge).
    for (let i = 0; i < owners.length; i += 1) {
      for (let j = i + 1; j < owners.length; j += 1) {
        const a = owners[i];
        const b = owners[j];
        if (a === undefined || b === undefined) continue; // noUncheckedIndexedAccess
        if (sameLayer(a, b)) edges.push({ a, b });
      }
    }
  }

  return buildAdjacencyGraph(nodes, edges);
}

/** 和や差分の判定とも、同じリングの引用表を使う。集める頂点を限定しても引用の採り方は変えない。 */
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

/** 重複した地物・リング、連結した鍵が衝突しうる id は、元の構築に任せる。 */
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

/** 名前・色・座標だけの変更で同じ順の同じ形を読む場合、引用表を見ずに等しい。 */
function sameOrderedInputs(a: readonly Feature[], b: readonly Feature[]): boolean {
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
 * B177: 後グラフを使い、前グラフを組まずに前後の隣り合いが等しいかを判定する。
 * 節点集合が違えば null。同じ節点では引用または実効上位領域の変わった末端に接する辺以外は変わらない。
 * それらの前の引用だけを逆引きし、後グラフの隣と照合する。辺を並べ替えたり署名を作ったりしない。
 * 等しければ後グラフを返し、異なれば null を返す。不整合な id の例では従来の前グラフを返す。
 * 前提: current は buildAdjacencyFromLeaves(after) で作られたグラフであること（ここでは検証しない）。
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
