// B587: 土地を持つ末端の共有頂点から、国どうしと同じ国の下位領域どうしの隣接を読む。
// 形の合併は不要。引用の逆引きと実効の上位領域という、従来の隣接判定の材料だけを使う。
import { FEATURE_KIND, isDirectDomainLeaf, type Feature, type LeafFeature } from '../feature';
import { effectiveParentId } from '../hierarchy/effective-parent';
import type { FeatureId } from '../ids';
import { buildReverseIndex, createSharedVertexState, type ContainerEntry } from '../shared-vertex';
import { createVertexStore } from '../vertex';
import { buildAdjacencyGraph, type AdjacencyEdge, type AdjacencyGraph } from './adjacency';

export function hasCountryRecords(features: readonly Feature[]): boolean {
  return features.some((f) => f.kind === FEATURE_KIND.Aggregate || isDirectDomainLeaf(f));
}

export interface ColorClaim {
  readonly id: FeatureId;
  /** undefined は最上位の国どうし。それ以外は同じ上位領域の末端どうし。 */
  readonly layer: FeatureId | undefined;
}

/** 上位領域が存在する直轄領のうち、利用者の色の印が無いものは、上位領域の色に従う。 */
export function siblingColorId(leaf: LeafFeature, parent: FeatureId | undefined): FeatureId {
  return parent !== undefined && isDirectDomainLeaf(leaf) && leaf.directDomainColorByUser !== true ? parent : leaf.id;
}

/**
 * ある断面の各土地が引用する頂点に、どの色が触れるか。最上位までたどる途中に輪があれば、国どうしの辺は作らない。
 * 下位の辺は従来どおり（同じ実効の上位領域）。直轄領を持つ途中の集約地物も、その色が下位の制約になる。
 */
function claimReader(features: readonly Feature[]): (leaf: LeafFeature) => readonly ColorClaim[] {
  const byId = new Map(features.map((f) => [f.id, f] as const));
  const roots = new Map<FeatureId, FeatureId | null>();
  function rootOf(leaf: Feature): FeatureId | null {
    const seen = new Set<FeatureId>();
    let current = leaf;
    let root: FeatureId | null;
    for (;;) {
      const cached = roots.get(current.id);
      if (cached !== undefined) { root = cached; break; }
      if (seen.has(current.id)) { root = null; break; }
      seen.add(current.id);
      const p = effectiveParentId(current, byId);
      if (p === undefined) { root = current.id; break; }
      current = byId.get(p)!;
    }
    for (const id of seen) roots.set(id, root);
    return root;
  }
  return (leaf) => {
    const parent = effectiveParentId(leaf, byId);
    const root = rootOf(leaf);
    const claims: ColorClaim[] = [];
    if (root !== null) claims.push({ id: root, layer: undefined });
    if (parent !== undefined) claims.push({ id: siblingColorId(leaf, parent), layer: parent });
    return claims;
  };
}

/** 国と、独立した色の下位領域の ID。色の読み書き先をグラフの節点と揃える。 */
export function countryColorNodes(features: readonly Feature[]): ReadonlySet<FeatureId> {
  const present = new Set(features.map((f) => f.id));
  const out = new Set<FeatureId>();
  for (const f of features) {
    const parent = effectiveParentId(f, present);
    if (f.kind === FEATURE_KIND.Aggregate) {
      if (parent === undefined) out.add(f.id);
    } else if (f.kind === FEATURE_KIND.Leaf) {
      out.add(siblingColorId(f, parent));
    }
  }
  return out;
}

/** 頂点の逆引き 1 回で、最上位の国と下位領域の辺を導出する。 */
export function buildCountryAdjacency(features: readonly Feature[]): AdjacencyGraph {
  const claimsOf = claimReader(features);
  const claims = new Map<FeatureId, readonly ColorClaim[]>();
  const nodes = new Set(countryColorNodes(features));
  const containers: ContainerEntry[] = [];
  for (const f of features) {
    if (f.kind !== FEATURE_KIND.Leaf) continue;
    const own = claimsOf(f);
    claims.set(f.id, own);
    for (const c of own) nodes.add(c.id);
    for (const ring of f.shape.rings) {
      containers.push({ container: { kind: 'ring', featureId: f.id, ringId: ring.id }, vertexIds: ring.vertexIds });
    }
  }
  const edges: AdjacencyEdge[] = [];
  const reverse = buildReverseIndex(createSharedVertexState(createVertexStore(), containers));
  for (const refs of reverse.values()) {
    const owners = new Set(refs.map((ref) => ref.container.featureId));
    if (owners.size < 2) continue;
    const layers = new Map<FeatureId | undefined, Set<FeatureId>>();
    for (const owner of owners) for (const { id, layer } of claims.get(owner) ?? []) {
      const ids = layers.get(layer) ?? new Set<FeatureId>();
      ids.add(id);
      layers.set(layer, ids);
    }
    for (const ids of layers.values()) {
      const ordered = [...ids];
      for (let i = 0; i < ordered.length; i += 1) for (let j = i + 1; j < ordered.length; j += 1) {
        edges.push({ a: ordered[i]!, b: ordered[j]! });
      }
    }
  }
  return buildAdjacencyGraph(nodes, edges);
}

function sameInputs(a: readonly Feature[], b: readonly Feature[]): boolean {
  return a === b || (a.length === b.length && a.every((f, i) => {
    const g = b[i]!;
    if (f === g) return true;
    if (f.id !== g.id || f.kind !== g.kind || f.parentId !== g.parentId) return false;
    return f.kind !== FEATURE_KIND.Leaf || (g.kind === FEATURE_KIND.Leaf && f.shape === g.shape &&
      f.directDomain === g.directDomain && f.directDomainColorByUser === g.directDomainColorByUser);
  }));
}

/** 名前・色・座標だけの変更では引用と親の鎖を組み直さない。 */
export function createCountryAdjacencyMemo() {
  let last: { features: readonly Feature[]; graph: AdjacencyGraph } | undefined;
  return (before: readonly Feature[], after: readonly Feature[]) => {
    const previous = last !== undefined && sameInputs(last.features, before) ? last.graph : undefined;
    const current = last !== undefined && sameInputs(last.features, after) ? last.graph :
      sameInputs(before, after) && previous !== undefined ? previous : buildCountryAdjacency(after);
    last = { features: after, graph: current };
    return { current, previous: previous ?? (() => sameInputs(before, after) ? current : buildCountryAdjacency(before)) };
  };
}
