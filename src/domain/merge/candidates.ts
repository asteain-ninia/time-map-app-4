// U30 — 結合後の上位領域・プロパティ決定のための候補集合算出 (FR-52, 4.5).
//
// UI ダイアログへ供給する構造化データ (選択肢の候補集合) を純粋関数で算出する。
// ダイアログの描画自体は UI 層の責務 (スコープ外)。本 module は:
//   1. 親候補列挙: 対象時間に存在し、結果地物の上位領域になれる既存の地物を列挙する。判定は所属変更の候補と
//      同じ述語 (`affiliation/candidates.ts` の `isLegalNewParent`) を結合対象のそれぞれに当てる (B249。所有者の
//      答え 2026-12-10「所属変更フローと同じにする」)。結合対象とその下位領域 (結果地物の上位がその下位になると
//      階層が壊れる)、点情報・線情報 (面積を持たない)、直轄領 (さらに子を入れると直轄領の鎖が伸びる) は出さない。
//      末端地物は出す (選ぶと、確定が集約地物と直轄領に作り替える。所属変更と同じ)。
//   2. プロパティ引き継ぎ元候補列挙: 結合対象のうちプロパティ引き継ぎ元として選べる
//      地物を列挙する。
//
// 「対象時間に存在する」は、渡された `features` が対象時間の切り口 (錨を引いてその時間に
// 存在する地物だけを集めたもの) であることで満たす。地物の飾りの開始年／終了年
// (`attributes.startYear / endYear`) は読まない ―― 表示専用の値で、追加や分割が「いま
// 見ている年」を書くだけなので、別の年では候補が丸ごと隠れた (`docs/実装済み.md` の B135。
// 結合の前提の判定 precondition.ts と同じ理由)。切り口に居る地物どうしは、その時間に
// 両方とも存在するので、存在期間の重なりの判定も要らない。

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
 * `candidateId` が結合の結果地物の上位領域になれるかを判定する (FR-52)。結合対象のそれぞれに、所属変更の候補と
 * 同じ述語 {@link isLegalNewParent} を適用し、最初に不可となった理由を返す (結果地物は結合対象のすべてを引き
 * 継ぐため、どの対象にとっても有効な上位領域でなければならない)。`forest` は対象時間の時点から組み立てたもの。
 * `descendantsOf` は結合対象ごとの下位領域の集合 (一覧の算出時に一度だけ求めて渡す。省略時は内部で求める)。
 * 候補一覧 ({@link allowedMergeParentCandidates}) と提案作成時の確定前検証 (`proposal.ts`) が同じ関数を使う (教訓
 * 5.26)。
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
   * その年に存在しない集約地物かどうか（記録はあるが下位領域が存在しない。地図・一覧には表示されない）。選んで
   * 確定すると結果地物を下位領域に持つため、合体した年から存在する。
   */
  readonly absent: boolean;
}

/**
 * 親候補列挙 (公開する主関数の一つ): `(対象時間の切り口, 結合対象, その年に存在しない集約地物) → 合法な既存上位
 * 領域候補の ID と表示名のリスト` (FR-52)。判定は {@link mergeParentVerdict}。`features` はその年に存在する地物、
 * `absent` はその年に存在しない集約地物（`hierarchy/existence.ts` の `absentAggregates`）で、候補の後ろに並ぶ
 * （所属変更の候補と同じ母集団。`affiliation/candidates.ts` の `destinationCandidateFeatures`）。
 *
 * UI が候補を隠していても、提案の組み立て (`buildMergeProposal`) が同じ述語で確定前に
 * 断る (教訓 5.26)。
 */
export function allowedMergeParentCandidates(
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
  absent: readonly Feature[] = [],
): MergeParentCandidate[] {
  const forest = buildForest(destinationCandidateFeatures(features, absent));
  const absentIds = new Set<FeatureId>(absent.map((f) => f.id));
  // 結合対象ごとの下位領域は候補に依らないので一度だけ数える (候補ごとに数え直すと O(n²) になる)。
  // descendantIds は visited 集合で再入を遮断し壊れたデータでも有限終了する (教訓 5.28)。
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

/**
 * プロパティ引き継ぎ元の候補列挙（公開する主関数の 1 つ）: 結合対象のうちプロパティ引き継ぎ元として
 * 選べる地物を列挙する (FR-52)。結合対象はすべて引き継ぎ元になりうる（末端・集約・継続下位を
 * 問わない。プロパティは名称・色・種別ラベル・存在期間であり、種別に依らない）。対象集合に
 * 存在しない ID は除外する。
 */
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
