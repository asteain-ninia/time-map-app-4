// 頂点・辺・輪の編集の、結果の形を計算する。確定（`./edit-flow`）はしない。
//
// - 線は、頂点が 2 つ未満になったら地物ごと削除する。
// - 面の輪は、頂点が最小の数（3。世界を一周する輪は 1）より少なくなったら、輪ごと削除する。
//   入れ子の組み直しは `deleteRingAndReorganize` が行う。領土の輪が無くなったら、地物ごと削除する。

import { deleteRingAndReorganize } from '../ring-hierarchy';
import {
  FEATURE_KIND,
  withLeafShape,
  withLineVertexIds,
  type Feature,
  type LeafFeature,
  type LineFeature,
  type PointFeature,
} from '../feature';
import { minRingVertexCount, RING_KIND, withRingVertexIds, type Ring, type Shape } from '../ring';
import { createCommandResult, type CommandResult } from '../command/result';
import type { DomainId, FeatureId, RingId, VertexId } from '../ids';

/**
 * 編集で消えた・増えた頂点と輪。画面の選択は、一律に空にせず、これを見て決め直す。残った頂点は
 * 選べるままにし、足した頂点は選択に入れられる。
 */
export interface SelectionDelta {
  /** 編集で無くなった頂点。 */
  readonly removedVertexIds: readonly VertexId[];
  /** 編集で増えた頂点。 */
  readonly addedVertexIds: readonly VertexId[];
  /**
   * 編集で無くなった輪。穴を消すと中の飛び地も一緒に消えることがあるので、前後の差の全部を
   * 入れる。
   */
  readonly removedRingIds: readonly RingId[];
  /** 地物ごと削除されたときの番号。 */
  readonly deletedFeatureId?: FeatureId;
}

/**
 * 編集の結果。残った地物の新しい形か、地物ごと削除する印。どちらも {@link SelectionDelta} を
 * 持つ。
 */
export type FeatureEditResult =
  | { readonly kind: 'feature'; readonly feature: Feature; readonly selection: SelectionDelta }
  | { readonly kind: 'delete-feature'; readonly featureId: FeatureId; readonly selection: SelectionDelta };

function survives(feature: Feature, selection: SelectionDelta): FeatureEditResult {
  return { kind: 'feature', feature, selection };
}
function deleteFeature(featureId: FeatureId, selection: SelectionDelta): FeatureEditResult {
  return { kind: 'delete-feature', featureId, selection };
}

/**
 * {@link FeatureEditResult} を、選択を決め直すための {@link CommandResult} に直す。
 * 消えた頂点・輪・地物は `deleted`、足した頂点は `created`、残った地物は `survived`。同じ番号が
 * 2 つに入ることは無い。
 */
export function commandResultFromEditResult(result: FeatureEditResult): CommandResult {
  const { selection } = result;
  const deleted: DomainId[] = [...selection.removedVertexIds, ...selection.removedRingIds];
  if (selection.deletedFeatureId !== undefined) deleted.push(selection.deletedFeatureId);

  const created: DomainId[] = [...selection.addedVertexIds];

  const survived: DomainId[] = [];
  if (result.kind === 'feature') survived.push(result.feature.id);

  return createCommandResult({ survived, created, deleted });
}

/** `startVertexId` と `endVertexId` の間に `newVertexId` を入れる。 */
function insertBetween(
  ids: readonly VertexId[],
  startVertexId: VertexId,
  endVertexId: VertexId,
  newVertexId: VertexId,
  closed: boolean,
): readonly VertexId[] | undefined {
  const n = ids.length;
  for (let i = 0; i < n; i += 1) {
    const a = ids[i];
    const next = closed ? ids[(i + 1) % n] : ids[i + 1];
    if (a === startVertexId && next === endVertexId) {
      const out = ids.slice();
      out.splice(i + 1, 0, newVertexId);
      return out;
    }
  }
  return undefined; // 辺が無い（古い対象）。
}

export function addVertexToLine(
  feature: LineFeature,
  startVertexId: VertexId,
  endVertexId: VertexId,
  newVertexId: VertexId,
): FeatureEditResult | undefined {
  const next = insertBetween(feature.vertexIds, startVertexId, endVertexId, newVertexId, false);
  if (next === undefined) return undefined;
  return survives(withLineVertexIds(feature, next), {
    removedVertexIds: [],
    addedVertexIds: [newVertexId],
    removedRingIds: [],
  });
}

export function addVertexToLeafRing(
  feature: LeafFeature,
  ringId: RingId,
  startVertexId: VertexId,
  endVertexId: VertexId,
  newVertexId: VertexId,
): FeatureEditResult | undefined {
  const rings: Ring[] = [];
  let found = false;
  for (const ring of feature.shape.rings) {
    if (ring.id !== ringId) {
      rings.push(ring);
      continue;
    }
    const next = insertBetween(ring.vertexIds, startVertexId, endVertexId, newVertexId, true);
    if (next === undefined) return undefined;
    found = true;
    rings.push(withRingVertexIds(ring, next));
  }
  if (!found) return undefined;
  return survives(withLeafShape(feature, { rings }), {
    removedVertexIds: [],
    addedVertexIds: [newVertexId],
    removedRingIds: [],
  });
}

/**
 * 点の頂点を削除すると、点の地物ごと削除する。`vertexId` が点の頂点と違えば、古い対象なので
 * undefined。
 */
export function deletePointVertex(
  feature: PointFeature,
  vertexId?: VertexId,
): FeatureEditResult | undefined {
  if (vertexId !== undefined && vertexId !== feature.vertexId) return undefined;
  return deleteFeature(feature.id, {
    removedVertexIds: [feature.vertexId],
    addedVertexIds: [],
    removedRingIds: [],
    deletedFeatureId: feature.id,
  });
}

/**
 * 線から頂点を削除する。残りが 2 つ未満なら、線ごと削除する。線が引いていない頂点なら
 * undefined。中身の同じ線を返すと、何も変わらない履歴が残る。
 */
export function deleteLineVertex(
  feature: LineFeature,
  vertexId: VertexId,
): FeatureEditResult | undefined {
  if (!feature.vertexIds.includes(vertexId)) return undefined;
  const remaining = feature.vertexIds.filter((id) => id !== vertexId);
  if (remaining.length < 2) {
    // 線ごと削除するので、残りの頂点も全部消える。
    return deleteFeature(feature.id, {
      removedVertexIds: feature.vertexIds.slice(),
      addedVertexIds: [],
      removedRingIds: [],
      deletedFeatureId: feature.id,
    });
  }
  return survives(withLineVertexIds(feature, remaining), {
    removedVertexIds: [vertexId],
    addedVertexIds: [],
    removedRingIds: [],
  });
}

/**
 * 面の輪から頂点を削除する。輪が最小の数（{@link minRingVertexCount}）より少なくなったら、
 * 輪ごと削除して入れ子を組み直す。領土の輪が無くなったら、地物ごと削除する。
 */
export function deleteLeafVertex(
  feature: LeafFeature,
  ringId: RingId,
  vertexId: VertexId,
): FeatureEditResult | undefined {
  // 輪が無いか、輪がその頂点を引いていなければ、古い対象。そのまま進むと、何も変わらない履歴が
  // 残る。
  const targetRing = feature.shape.rings.find((r) => r.id === ringId);
  if (targetRing === undefined || !targetRing.vertexIds.includes(vertexId)) return undefined;
  const rings: Ring[] = [];
  let belowMinimum = false;
  for (const ring of feature.shape.rings) {
    if (ring.id !== ringId) {
      rings.push(ring);
      continue;
    }
    const remaining = ring.vertexIds.filter((id) => id !== vertexId);
    if (remaining.length < minRingVertexCount(ring)) {
      belowMinimum = true;
      rings.push(ring); // いったん残し、下の組み直しで消す。
    } else {
      rings.push(withRingVertexIds(ring, remaining));
    }
  }

  return leafReshaped(feature, belowMinimum ? deleteRingAndReorganize({ rings }, ringId) : { rings });
}

/**
 * 面から輪 `ringId` を丸ごと削除する。穴なら中の飛び地も消える。領土の輪が無くなれば、
 * 地物ごと削除する。面でないか、輪が無ければ undefined。
 */
export function deleteWholeRing(feature: Feature, ringId: RingId): FeatureEditResult | undefined {
  if (feature.kind !== FEATURE_KIND.Leaf || !feature.shape.rings.some((r) => r.id === ringId)) return undefined;
  return leafReshaped(feature, deleteRingAndReorganize(feature.shape, ringId));
}

/** 頂点か輪を削除した後の `shape` から、結果を作る。領土の輪が無ければ、地物ごと削除する。 */
function leafReshaped(feature: LeafFeature, shape: Shape): FeatureEditResult {
  // 編集の前後の頂点と輪を比べて、消えたものを集める。
  const afterVertexIds = collectShapeVertexIds(shape);
  const removedVertexIds: VertexId[] = [];
  for (const vid of collectShapeVertexIds(feature.shape)) {
    if (!afterVertexIds.has(vid)) removedVertexIds.push(vid);
  }
  const removedRingIds = ringsDroppedFrom(feature.shape, shape);

  // 領土の輪が無ければ面にならないので、地物ごと削除する。
  const hasTerritory = shape.rings.some((r) => r.kind === RING_KIND.Territory);
  if (!hasTerritory) {
    return deleteFeature(feature.id, {
      removedVertexIds,
      addedVertexIds: [],
      removedRingIds,
      deletedFeatureId: feature.id,
    });
  }
  return survives(withLeafShape(feature, shape), {
    removedVertexIds,
    addedVertexIds: [],
    removedRingIds,
  });
}

function collectShapeVertexIds(shape: Shape): Set<VertexId> {
  const out = new Set<VertexId>();
  for (const ring of shape.rings) for (const vid of ring.vertexIds) out.add(vid);
  return out;
}

/**
 * `before` にあって `after` に無い輪の全部。1 つの頂点の削除で、穴と中の飛び地が一緒に
 * 消えることがある。
 */
function ringsDroppedFrom(before: Shape, after: Shape): RingId[] {
  const afterIds = new Set<RingId>(after.rings.map((r) => r.id));
  return before.rings.filter((r) => !afterIds.has(r.id)).map((r) => r.id);
}

export interface VertexDeleteTarget {
  readonly feature: Feature;
  readonly vertexId: VertexId;
  /** 頂点を持つ輪（面だけ）。 */
  readonly ringId?: RingId;
}

/** 地物の種類に合わせて頂点を 1 つ削除する。自分の形を持たない集約地物は undefined。 */
export function deleteVertex(target: VertexDeleteTarget): FeatureEditResult | undefined {
  const { feature } = target;
  switch (feature.kind) {
    case FEATURE_KIND.Point:
      return deletePointVertex(feature, target.vertexId);
    case FEATURE_KIND.Line:
      return deleteLineVertex(feature, target.vertexId);
    case FEATURE_KIND.Leaf:
      if (target.ringId === undefined) return undefined;
      return deleteLeafVertex(feature, target.ringId, target.vertexId);
    case FEATURE_KIND.Aggregate:
      return undefined;
    default:
      return undefined;
  }
}

/**
 * `vertexId` を引く輪のうち、最初のもの（面だけ）。続けて削除すると輪の組が変わるので、
 * 記録ではなく、渡された地物の輪を見る。
 */
export function ringIdForVertexInFeature(
  feature: Feature,
  vertexId: VertexId,
): RingId | undefined {
  if (feature.kind !== FEATURE_KIND.Leaf) return undefined;
  for (const ring of feature.shape.rings) {
    if (ring.vertexIds.includes(vertexId)) return ring.id;
  }
  return undefined;
}

/** {@link deleteVertices} が実際に削除した頂点 1 つぶん。 */
export interface VertexDeleteStep {
  readonly vertexId: VertexId;
  /** 面で、その頂点を外した輪。点と線には無い。 */
  readonly ringId?: RingId;
  /** この削除で消えた輪（穴が消えると、中の飛び地も消える）。 */
  readonly removedRingIds: readonly RingId[];
}

/**
 * {@link deleteVertices} の結果。残った地物か、地物ごと削除する印。`steps` は実際に削除した
 * 頂点（削除した順）。
 */
export type VertexDeleteChainResult =
  | { readonly kind: 'feature'; readonly feature: Feature; readonly steps: readonly VertexDeleteStep[] }
  | { readonly kind: 'delete-feature'; readonly featureId: FeatureId; readonly steps: readonly VertexDeleteStep[] };

/**
 * 頂点 `vertexIds` を順に削除する。1 つ削除するたびに、その結果から次を削除する。
 * 地物が引いていない頂点は飛ばす。形が成り立たなくなったら、そこで止めて `delete-feature` を
 * 返す。
 *
 * 画面の削除の計画（`ui/vertex-delete.ts`）と、より新しい錨への引き継ぎ
 * （`vertex-delete-carry.ts`）の両方が使う。
 */
export function deleteVertices(feature: Feature, vertexIds: readonly VertexId[]): VertexDeleteChainResult {
  let current = feature;
  const steps: VertexDeleteStep[] = [];
  for (const vertexId of vertexIds) {
    const ringId = ringIdForVertexInFeature(current, vertexId);
    const result = deleteVertex(
      ringId === undefined ? { feature: current, vertexId } : { feature: current, vertexId, ringId },
    );
    if (result === undefined) continue;
    steps.push({
      vertexId,
      ...(ringId === undefined ? {} : { ringId }),
      removedRingIds: result.selection.removedRingIds,
    });
    if (result.kind === 'delete-feature') return { kind: 'delete-feature', featureId: result.featureId, steps };
    current = result.feature;
  }
  return { kind: 'feature', feature: current, steps };
}
