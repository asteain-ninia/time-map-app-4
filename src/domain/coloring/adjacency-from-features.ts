// 地物から隣接グラフを導出する（U33 / FR-101）。同じ階層に限り、共有頂点の共引用に基づいて四色塗
// 分けで使う隣接グラフを構築する。
//
// 頂点を共有する地物の判定は、共有頂点の逆引きインデックス（`buildReverseIndex`、
// shared-vertex §4.1「単一の導出」）を単一の真実源として使う（教訓 5.29）。
// 共有・連動移動・共有解除・連続性の各経路と同じ導出を使うことで、独自のリング走査による食い違いを
// 防ぐ。2 つの末端地物は、いずれかの VertexId を双方のリングが引用している場合にのみ隣接する。
// SpatialIndex や HitIndex は点や重なりの当たり判定に使う外接矩形ベースの粗い絞り込みであり、
// 位相的な隣接判定には使わない。
//
// 同一階層の規則（FR-101 / FR-37 直轄領）: `featuresAt` は最上位の末端地物と集約地物の下位末端
// 地物を合わせて返す。FR-37 により形状を持つ末端地物が下位領域を持つと、こうした形状付きの下位末端
// 地物が作られる。下位末端地物が最上位の末端地物と同じ位置の境界頂点を共有していても、
// 両者は別の階層なので互いに制約してはならない。したがって辺は、その歴上点で同じ実効的な上位領域を
// 持つ末端地物の間にだけ張る（`effectiveParentId`。undefined は最上位の階層）。
// 記録された上位領域が `features` に存在しない末端地物（その年に存在しない上位領域、
// B191）は最上位として扱う。そのため、`features` には末端地物だけでなく、集約地物を含むその歴上
// 点のすべての地物を渡す必要がある。すべての末端地物は節点として残るため、各階層は独立した連結
// 成分になり、貪欲彩色が階層ごとに色を決める（非連結グラフは成分ごとに彩色される）。
//
// 純粋性と決定性（受け入れ基準 6）: 処理は純粋で決定的である。
// 節点や隣接一覧の並べ替えおよび署名の正規化は `buildAdjacencyGraph` に委ねる。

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
 * 指定した歴上点の末端地物から、同一階層の共有頂点による隣接グラフを構築する。
 * 節点は全末端地物の ID である。辺は、同じ VertexId を引用し合う同一階層の末端地物の組である。
 * 逆引きインデックスはコンテナ（リングの vertexId 一覧）だけを読み、座標は読まない。
 * B177 により頂点表は使われていなかったため引数から外した。
 * 存在しない頂点 ID を引用していても辺が張られる現行の仕様は維持している。
 */
export function buildAdjacencyFromLeaves(
  features: readonly Feature[],
): AdjacencyGraph {
  const leaves = features.filter(isLeaf);
  const nodes: FeatureId[] = leaves.map((leaf) => leaf.id);
  // その年に存在する全地物（集約地物を含む）。上位領域は通常は集約地物なので、
  // 末端地物だけから作ってはならない。
  const present = new Set<FeatureId>(features.map((f) => f.id));

  // 各末端地物の実効的な上位領域（undefined は最上位の階層）。
  // 同一階層かどうかを判定するための基準である。
  const layerOf = new Map<FeatureId, FeatureId | undefined>();
  for (const leaf of leaves) layerOf.set(leaf.id, effectiveParentId(leaf, present));
  const reverseIndex = leafReverseIndex(leaves);
  const sameLayer = (a: FeatureId, b: FeatureId): boolean => layerOf.get(a) === layerOf.get(b);

  const edges: AdjacencyEdge[] = [];
  for (const refs of reverseIndex.values()) {
    // この頂点を引用している重複のない末端地物 ID の一覧。
    // 1 つの末端地物が複数リングから引用する場合があるため、自己辺や余計な辺ができないよう重複を
    // 除く。
    const owners: FeatureId[] = [];
    const seen = new Set<FeatureId>();
    for (const ref of refs) {
      const owner = ref.container.featureId;
      if (seen.has(owner)) continue;
      seen.add(owner);
      owners.push(owner);
    }
    if (owners.length < 2) continue;
    // 同じ頂点を引用する末端地物のうち、同一階層のすべての組に無向辺を張る。
    // 並べ替え・重複排除・自己辺の除去は buildAdjacencyGraph が行う。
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

/**
 * 和や差分の判定でも同じリングの引用表を使う。対象の頂点を限定しても、引用の抽出方法は変えない。
 */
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

/**
 * 地物やリングが重複している場合や、連結したキーが衝突しうる ID を含む場合は、
 * 通常の構築処理に任せる。
 */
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

/**
 * 名前・色・座標だけが変わり、同じ順序で同じ形状を持つ場合は、引用表を作らずに等しいと判定する。
 */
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
 * B177: 変更後のグラフを使い、変更前のグラフを構築せずに前後の隣接関係が等しいかを判定する。
 * 節点集合が異なる場合は null を返す。節点集合が同じ場合、頂点の引用または実効的な上位領域が
 * 変わった末端地物に接する辺以外は変化しない。該当する変更前の引用だけを逆引きし、
 * 変更後のグラフの隣接先と照合する。辺の並べ替えや署名の作成は行わない。
 * 等しければ変更後のグラフを返し、異なれば null を返す。
 * ID に不整合がある場合は従来どおり変更前のグラフを構築して返す。
 * 前提として、current は buildAdjacencyFromLeaves(after) で作られたグラフであること（この関数内では
 * 検証しない）。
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

/** 変更前のグラフを実際に持っているときだけ、影響する節点の辺を組み直す。 */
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
  // 多数が変わるときは古い辺の列挙と新しい辺の走査を両方行わず、全体の再構築に切り替える。
  // 速度のための分岐で、どちらも同じグラフを返す。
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

  // 正規化済みのまま変わらない隣接一覧を使い、変更節点とその隣だけ正規化し直す。
  return patchAdjacencyGraph(previous, b.keys(), adjacent);
}

/**
 * 確定時の隣接関係の覚え（B177）。根や年の番号だけでなく、実際に隣接を読む断面の地物 ID、
 * 種別、所属、形状の参照を照合する。記録・形状は不変値。重なり解決で読み替えた断面も
 * 同じ入口に渡すため、別の年・取り消し・開き直し・試行の途中でも古いグラフを誤用しない。
 * 直前の1断面だけを保持する。初回や断面が異なる場合は従来の「後だけ全構築」を用いる。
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
