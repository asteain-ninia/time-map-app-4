// 所属変更で移す地物を決める。移すのは選んだ地物そのもので、集約地物を選んでも下位領域へは
// 広げない。国の所属だけが変わり、州と直轄領は国の下に残る。
//
// 次のものは移さず、理由を付けて返す。
//
// - その年に存在しないもの。
// - 点情報・線情報（上位領域を持たない）。
// - 下位領域を 1 つも持たない集約地物。
// - 一緒に選んだ地物の下にあるもの。上の地物と一緒に移る。州まで直接移すと、頼んでいないのに国を
//   抜けてしまう。
// - もう新しい上位領域のすぐ下にあるもの。中身の同じ歴史の錨が増えるだけになる。
//
// 「最上位へ」では、利用者が最上位を選んだ印（`isTopLevelByUser`）のある地物だけを「もう
// 最上位」とみなす。印の無いものには、確定で印を付ける。

import { FEATURE_KIND, isAreaFeature, isTopLevelByUser, type Feature } from '../feature';
import { effectiveParentId } from '../hierarchy/effective-parent';
import { buildForest, hasChildren, type Forest } from '../hierarchy/forest';
import type { FeatureId } from '../ids';

import { PARENT_DECISION, type ParentDecision } from './decision';

/** 選んだ地物を移さない理由（機械可読。文言は使う側が付ける）。 */
export const MOVED_TARGET_DROP = {
  /** その年に存在しない。 */
  Missing: 'missing',
  /** 点情報か線情報。 */
  NotArea: 'not-area',
  /** 下位領域を 1 つも持たない集約地物。 */
  EmptyAggregate: 'empty-aggregate',
  /** 一緒に選んだ地物の下にあるので、それと一緒に移る。 */
  UnderSelected: 'under-selected',
  /** すでに新しい上位領域のすぐ下にある。最上位なら、利用者がすでに最上位にしている。 */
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
 * 最上位へ移すと、所属の外れるものがあるか。確認の画面で「所属しなくなる」と表示するかを決める。
 * その年に上位領域が存在せず最上位と読む地物も、記録に所属があれば数える。確定で、その所属も
 * 外れる。
 */
export function detachesAny(features: readonly Feature[], movedIds: readonly FeatureId[]): boolean {
  const moved = new Set(movedIds);
  return features.some((feature) => moved.has(feature.id) && feature.parentId !== undefined);
}

/** `feature` が、すでに `decision` の上位領域のすぐ下にあるか。最上位なら、利用者が選んだものか。 */
function alreadyThere(feature: Feature, decision: ParentDecision | null, forest: Forest): boolean {
  if (decision === null) return false;
  switch (decision.kind) {
    case PARENT_DECISION.Existing:
      return effectiveParentId(feature, forest.byId) === decision.parentId;
    case PARENT_DECISION.None:
      // 存在しない上位領域を参照したまま最上位とみなされる地物は、ここでは除かない。確定時に参照を
      // 外し、印を付ける。
      return feature.parentId === undefined && isTopLevelByUser(feature);
    case PARENT_DECISION.Create:
      return false;
  }
}

/**
 * 選んだ地物 `targetIds` から、`decision` の上位領域へ移すものを決める。`features` はその年の
 * 地物。上位領域が決まっていなければ `decision` に null を渡す（もうそこにあるかは調べない）。
 *
 * もうすぐ下にあるかは、その年に効く所属で決める。記録が指していても、上位領域がその年に
 * 存在しなければ最上位と読む。
 *
 * 案・画面・ダイアログの予告が、どれもこれを使う。
 */
export function planMovedTargets(
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
  decision: ParentDecision | null,
): MovedTargetPlan {
  const forest = buildForest(features);
  const selected = new Set<FeatureId>(targetIds);
  /** `feature` から上へたどって見つかる、最も上にある選択済みの地物。所属が循環していても止まる。 */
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
