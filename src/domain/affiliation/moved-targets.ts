// 所属変更で **移す地物** の洗い直し（FR-48）。所属変更が移すのは、選んだ地物そのものである。集約地物（国）を選んでも
// 下位領域へは広げない: 国の所属だけを書き換え、州と直轄領は国の下に残す。
//
// 選んだ地物のうち、次のものは移さない（外した地物と理由を返す）。
//   - その年に居ないもの。
//   - 点情報・線情報（上位領域を持たない。FR-34）。
//   - 下位領域を 1 つも持たない集約地物（その年に存在しない）。
//   - 一緒に選んだ地物の下（下位領域、またはその下）に居るもの。上の地物と一緒に移る（国と、その国の州を両方選ぶのは
//     「国ごと」の意味で、州まで行き先の直下へ入れると、頼んでいないのに州が国を抜ける）。
//   - すでに行き先の直下に居るもの。書くと、中身の同じ歴史の錨が 1 本増える。
//
// 「最上位へ」では、利用者が最上位にした印（`isTopLevelByUser`）のある地物だけを「すでに最上位」とみなす。印の無い最上位の
// 地物（上位領域が無くなったので最上位になっているもの）には、確定で印が付く（`parent-carry.ts` の引き継ぎがその印で止まる）。
//
// 文言は持たない。純粋。

import { FEATURE_KIND, isAreaFeature, isTopLevelByUser, type Feature } from '../feature';
import { effectiveParentId } from '../hierarchy/effective-parent';
import { buildForest, hasChildren, type Forest } from '../hierarchy/forest';
import type { FeatureId } from '../ids';

import { PARENT_DECISION, type ParentDecision } from './decision';

/** 選んだ地物を移さない理由（機械可読。文言は使う側が付ける）。 */
export const MOVED_TARGET_DROP = {
  /** その年に居ない（消えた・まだ生まれていない・ID が解決できない）。 */
  Missing: 'missing',
  /** 点情報・線情報。 */
  NotArea: 'not-area',
  /** 下位領域を 1 つも持たない集約地物。 */
  EmptyAggregate: 'empty-aggregate',
  /** 一緒に選んだ地物の下に居るので、それと一緒に移る。 */
  UnderSelected: 'under-selected',
  /** すでに行き先の直下に居る（「最上位へ」なら、利用者がすでに最上位にした）。 */
  AlreadyThere: 'already-there',
} as const;

export type MovedTargetDropKind = (typeof MOVED_TARGET_DROP)[keyof typeof MOVED_TARGET_DROP];

/** 外した地物 1 件。 */
export interface MovedTargetDrop {
  readonly featureId: FeatureId;
  readonly reason: MovedTargetDropKind;
  /** `UnderSelected` のとき、一緒に移る上の地物（いちばん上の、選んだ地物）。 */
  readonly underId?: FeatureId;
}

/** 洗い直しの結果。 */
export interface MovedTargetPlan {
  /** 移す地物（選んだ順・重複なし）。 */
  readonly movedIds: readonly FeatureId[];
  readonly dropped: readonly MovedTargetDrop[];
}

/**
 * 移す地物を最上位へ移すと、所属の外れるものがあるか（確認で「所属しなくなる」と言う条件。B469）。
 *
 * その年に上位領域が存在せず最上位と読む地物も、記録に所属があれば数える: 上位領域が存在する年では所属しており、
 * 確定でその所属も外れる。もともと所属の無い地物だけなら false。
 */
export function detachesAny(features: readonly Feature[], movedIds: readonly FeatureId[]): boolean {
  const moved = new Set(movedIds);
  return features.some((feature) => moved.has(feature.id) && feature.parentId !== undefined);
}

/** `feature` は、`decision` の行き先の直下に（最上位なら利用者の選択として）すでに居るか。 */
function alreadyThere(feature: Feature, decision: ParentDecision | null, forest: Forest): boolean {
  if (decision === null) return false;
  switch (decision.kind) {
    case PARENT_DECISION.Existing:
      return effectiveParentId(feature, forest.byId) === decision.parentId;
    case PARENT_DECISION.None:
      // 存在しない上位領域を指したまま最上位とみなされる地物は、ここでは除外しない: 「最上位へ」の
      // 確定で記録の参照を外して印を付ける（引き継ぎがその印で止まる。先頭の注記）。
      return feature.parentId === undefined && isTopLevelByUser(feature);
    case PARENT_DECISION.Create:
      return false;
  }
}

/**
 * 選んだ地物 `targetIds` から、`decision` の行き先へ移す地物を決める。`features` はその年の地物（先頭の注記）。
 * 行き先がまだ決まっていなければ `decision` に null を渡す（すでに行き先に居るかは見ない）。
 * 「すでに行き先の直下」はその年の実効の所属で見る（B432）: 記録が行き先を指していても、行き先が
 * その年に居なければその年は最上位と読む（B191）ので、すでに下位領域とは言わない。
 *
 * 提案（`proposal.ts`）・画面の道具・3 択のダイアログの予告が、この 1 本で数える（教訓 5.26）。
 */
export function planMovedTargets(
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
  decision: ParentDecision | null,
): MovedTargetPlan {
  const forest = buildForest(features);
  const selected = new Set<FeatureId>(targetIds);
  /**
   * `feature` の上位領域をたどって見つかる、最も上位の選択された地物（所属が循環している壊れた記録でも停止する。
   * 教訓 5.28）。
   */
  const topSelectedAbove = (feature: Feature): FeatureId | undefined => {
    const seen = new Set<FeatureId>([feature.id]);
    let found: FeatureId | undefined;
    for (let id = feature.parentId; id !== undefined && !seen.has(id); id = forest.byId.get(id)?.parentId) {
      seen.add(id);
      if (selected.has(id) && forest.byId.has(id)) found = id;
    }
    return found;
  };

  const movedIds: FeatureId[] = [];
  const dropped: MovedTargetDrop[] = [];
  for (const featureId of selected) {
    const feature = forest.byId.get(featureId);
    if (feature === undefined) {
      dropped.push({ featureId, reason: MOVED_TARGET_DROP.Missing });
      continue;
    }
    if (!isAreaFeature(feature)) {
      dropped.push({ featureId, reason: MOVED_TARGET_DROP.NotArea });
      continue;
    }
    if (feature.kind === FEATURE_KIND.Aggregate && !hasChildren(forest, featureId)) {
      dropped.push({ featureId, reason: MOVED_TARGET_DROP.EmptyAggregate });
      continue;
    }
    const underId = topSelectedAbove(feature);
    if (underId !== undefined) {
      dropped.push({ featureId, reason: MOVED_TARGET_DROP.UnderSelected, underId });
      continue;
    }
    if (alreadyThere(feature, decision, forest)) {
      dropped.push({ featureId, reason: MOVED_TARGET_DROP.AlreadyThere });
      continue;
    }
    movedIds.push(featureId);
  }
  return { movedIds, dropped };
}
