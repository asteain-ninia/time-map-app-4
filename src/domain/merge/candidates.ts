// U30 — 結合後の上位領域・プロパティ決定のための候補集合算出 (FR-52, 4.5).
//
// UI ダイアログへ供給する構造化データ (選択肢の候補集合) を純粋関数で算出する。
// ダイアログの描画自体は UI 層の責務 (スコープ外)。本 module は:
//   1. 親候補列挙: 対象時間に存在し、結果地物の上位領域として整合する (循環を生まない)
//      既存面情報を列挙する。結合対象 (畳まれる側・継続する下位側) は上位候補に含めない
//      (結果地物の上位がその下位になると階層が壊れるため)。
//   2. プロパティ引き継ぎ元候補列挙: 結合対象のうちプロパティ引き継ぎ元として選べる
//      地物を列挙する。
//
// 「対象時間に存在する」は、渡された `features` が対象時間の切り口 (錨を引いてその時間に
// 存在する地物だけを集めたもの) であることで満たす。地物の飾りの開始年／終了年
// (`attributes.startYear / endYear`) は読まない ―― 表示専用の値で、追加や分割が「いま
// 見ている年」を書くだけなので、別の年では候補が丸ごと隠れた (`docs/現状.md` の B135。
// 結合の前提の判定 precondition.ts と同じ理由)。切り口に居る地物どうしは、その時間に
// 両方とも存在するので、存在期間の重なりの判定も要らない。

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
 * 親候補から除外すべき ID 集合: 結合対象すべてと、その全下位領域 (循環安全に列挙)。
 * 結果地物の下位になる集合を上位候補に含めると、結果地物→親→…→結合対象 という縦の
 * 巻き込み (循環/包含破壊) を生むため除外する。descendantIds は visited 集合で再入を
 * 遮断し壊れたデータでも有限終了する (教訓 5.28)。
 */
function excludedParentIds(forest: Forest, targetIds: readonly FeatureId[]): ReadonlySet<FeatureId> {
  const excluded = new Set<FeatureId>();
  for (const id of targetIds) {
    excluded.add(id);
    for (const d of descendantIds(forest, id)) excluded.add(d);
  }
  return excluded;
}

/**
 * 親候補列挙 (公開する主関数の一つ): `(対象時間の切り口, 結合対象) → 合法な既存上位
 * 領域候補の ID と表示名のリスト` (FR-52)。
 *
 * 候補は次をすべて満たす既存面情報:
 *   - 対象時間に存在する (= `features` に居る),
 *   - 結合対象でない・結合対象の下位領域でない (縦の巻き込み防止)。
 *
 * UI が候補を隠していても、確定前検証は別途事前条件 (precondition.ts) と確定後整合性
 * (U13 委譲) が走るため、不正候補が入っても拒否される (教訓 5.26)。
 */
export function allowedMergeParentCandidates(
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
): MergeCandidate[] {
  const forest = buildForest(features);
  const excluded = excludedParentIds(forest, targetIds);

  const out: MergeCandidate[] = [];
  for (const id of forest.orderedIds) {
    if (excluded.has(id)) continue;
    const f = forest.byId.get(id);
    if (f === undefined) continue;
    out.push({ featureId: id, displayName: featureDisplayName(f) });
  }
  return out;
}

/**
 * プロパティ引き継ぎ元候補列挙 (公開する主関数の一つ): 結合対象のうちプロパティ引き
 * 継ぎ元として選べる地物を列挙する (FR-52)。結合対象すべてが引き継ぎ元になりうる
 * (末端・集約・継続下位を問わない: プロパティは名称・色・種別ラベル・存在期間であり
 * 種別に依らない)。対象集合に存在しない ID は除外する。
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
