// 合体（結合）のダイアログに出す、結果地物の上位領域の候補と、プロパティを引き継ぐ地物の候補。
//
// 上位領域の候補は、所属変更と同じ {@link isLegalNewParent} を、合体する地物のそれぞれに当てて
// 決める。合体する地物とその下位領域、点情報・線情報、直轄領は候補にしない。末端地物は候補にし、
// 選ぶと確定で直轄領を持つ集約地物に作り替える。
//
// その年に存在するかは、`features` に入っているかで決める。記録に付いている表示専用の開始年と
// 終了年（`attributes.startYear / endYear`）は見ない。

import {
  destinationCandidateFeatures,
  isLegalNewParent,
  type LegalityVerdict,
} from '../affiliation/candidates';
import { featureDisplayName, type Feature } from '../feature';
import { buildForest, descendantIds, type Forest } from '../hierarchy/forest';
import type { FeatureId } from '../ids';

/** 候補 1 件: 候補 ID とその表示名 (UI ピッカー用)。 */
export interface MergeCandidate {
  readonly featureId: FeatureId;
  /** UI 表示名 (面情報の名称属性)。 */
  readonly displayName: string;
}

/**
 * `candidateId` が結果地物の上位領域になれるか。合体する地物のそれぞれに
 * {@link isLegalNewParent} を当て、最初にできないとなった理由を返す。候補の一覧と、
 * 確定の前の検査（`proposal.ts`）が使う。`descendantsOf` は地物ごとの下位領域で、省略するとその
 * 場で求める。
 */
export function mergeParentVerdict(
  forest: Forest,
  targetIds: readonly FeatureId[],
  candidateId: FeatureId,
  descendantsOf?: ReadonlyMap<FeatureId, ReadonlySet<FeatureId>>,
): LegalityVerdict {
  for (const targetId of targetIds) {
    const verdict = isLegalNewParent(forest, targetId, candidateId, descendantsOf?.get(targetId));
    if (!verdict.ok) return verdict;
  }
  return { ok: true };
}

/** 親候補 1 件: 候補と、その年に存在するか。 */
export interface MergeParentCandidate extends MergeCandidate {
  /**
   * その年に存在しない集約地物か（記録はあるが、下位領域が無い）。選んで確定すると、
   * 合体した年から存在する。
   */
  readonly absent: boolean;
}

/**
 * 結果地物の上位領域の候補。`features` はその年に存在する地物、`absent` はその年に存在しない
 * 集約地物で、候補の後ろに並べる。
 */
export function allowedMergeParentCandidates(
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
  absent: readonly Feature[] = [],
): MergeParentCandidate[] {
  const forest = buildForest(destinationCandidateFeatures(features, absent));
  const absentIds = new Set<FeatureId>(absent.map((f) => f.id));
  // 候補ごとに求め直すと遅いので、合体する地物の下位領域は先に 1 度だけ求める。
  const descendantsOf = new Map<FeatureId, ReadonlySet<FeatureId>>(
    targetIds.map((id) => [id, new Set(descendantIds(forest, id))] as const),
  );

  const out: MergeParentCandidate[] = [];
  for (const id of forest.orderedIds) {
    if (!mergeParentVerdict(forest, targetIds, id, descendantsOf).ok) continue;
    const f = forest.byId.get(id);
    if (f === undefined) continue;
    out.push({ featureId: id, displayName: featureDisplayName(f), absent: absentIds.has(id) });
  }
  return out;
}

/** プロパティを引き継ぐ地物の候補。`features` にある合体する地物の全部。 */
export function propertyInheritCandidates(
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
): MergeCandidate[] {
  const byId = new Map<FeatureId, Feature>(features.map((f) => [f.id, f] as const));
  const out: MergeCandidate[] = [];
  for (const id of targetIds) {
    const f = byId.get(id);
    if (f === undefined) continue;
    out.push({ featureId: id, displayName: featureDisplayName(f) });
  }
  return out;
}
