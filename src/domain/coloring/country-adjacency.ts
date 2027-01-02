// 共有頂点から、同じ上位領域の中で隣り合う地物（集約地物を含む）と、最上位どうしの隣接を求める。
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
  /** 色を比べるのは、同じ上位領域の中の地物どうし。undefined は最上位どうし。 */
  readonly layer: FeatureId | undefined;
}

/** 上位領域が存在する直轄領のうち、利用者による色の指定が無いものは、上位領域の色に従う。 */
export function siblingColorId(leaf: LeafFeature, parent: FeatureId | undefined): FeatureId {
  return parent !== undefined && isDirectDomainLeaf(leaf) && leaf.directDomainColorByUser !== true ? parent : leaf.id;
}

/**
 * ある年の各末端地物の頂点に、どの色が触れるかを返す。末端地物から最上位まで上位領域をたどり、
 * たどった各地物の色を、その地物の上位領域内の色として数える。直轄領を持つ集約地物の色は、
 * 下位領域の制約にもなる。たどる途中で循環していれば、末端地物自身の色だけを数える。
 */
function claimReader(features: readonly Feature[]): (leaf: LeafFeature) => readonly ColorClaim[] {
  const byId = new Map(features.map((f) => [f.id, f] as const));
  // 地物ごとの、そこから最上位までにたどる地物の色。循環していれば null。
  const chains = new Map<FeatureId, readonly ColorClaim[] | null>();
  function chainOf(feature: Feature): readonly ColorClaim[] | null {
    const known = chains.get(feature.id);
    if (known !== undefined) return known;
    // たどっている途中でここへ戻れば、循環している。
    chains.set(feature.id, null);
    const parent = effectiveParentId(feature, byId);
    const upper = parent === undefined ? [] : chainOf(byId.get(parent)!);
    const chain = upper === null ? null : [{ id: feature.id, layer: parent }, ...upper];
    chains.set(feature.id, chain);
    return chain;
  }
  return (leaf) => {
    const parent = effectiveParentId(leaf, byId);
    const own: ColorClaim = { id: siblingColorId(leaf, parent), layer: parent };
    const upper = parent === undefined ? null : chainOf(byId.get(parent)!);
    return upper === null ? [own] : [own, ...upper];
  };
}

/** 集約地物と、独立した色の末端地物の ID。色の読み書き先をグラフの節点と揃える。 */
export function countryColorNodes(features: readonly Feature[]): ReadonlySet<FeatureId> {
  const present = new Set(features.map((f) => f.id));
  const out = new Set<FeatureId>();
  for (const f of features) {
    if (f.kind === FEATURE_KIND.Aggregate) out.add(f.id);
    else if (f.kind === FEATURE_KIND.Leaf) out.add(siblingColorId(f, effectiveParentId(f, present)));
  }
  return out;
}

/** 頂点の逆引き 1 回で、どの深さの辺も導出する。 */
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
