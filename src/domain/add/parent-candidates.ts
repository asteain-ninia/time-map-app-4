// 新しい面の上位領域に選べる面の一覧。その年に表示されている面情報だけを候補にする。新しい面はまだ
// 無いので、循環する候補を除く必要は無い。所属変更の候補（`affiliation/candidates.ts`）は循環を
// 除くので、処理を共有しない。

import { FEATURE_KIND, featureDisplayName, isAreaFeature, isDirectDomainLeaf, type Feature } from '../feature';
import type { FeatureId } from '../ids';

export interface ParentCandidate {
  readonly featureId: FeatureId;
  readonly displayName: string;
  /** 記録はあるが下位領域がないため、その年に存在しない集約地物。選ぶと下位領域を持つようになり、存在する。 */
  readonly absent?: boolean;
}

/** その年に表示されている地物か。 */
export type ExistsAtTime = (featureId: FeatureId) => boolean;

/**
 * 新しい面の上位領域に選べる面を、`displayedFeatures` の順に返す。空なら、
 * 選べるのは最上位だけになる。
 */
export function parentCandidates(
  displayedFeatures: readonly Feature[],
  existsAt: ExistsAtTime,
  absentFeatures: readonly Feature[] = [],
): ParentCandidate[] {
  const out: ParentCandidate[] = [];
  for (const feature of displayedFeatures) {
    if (!isAreaFeature(feature)) continue;
    // 直轄領は候補にしない。残すと、面の中に 2 つ目の面を描いたとき、いちばん内側の直轄領が
    // 既定になり、直轄領の下に直轄領ができる。直轄領の中に描いた面は、その上位領域の下に並べ、
    // 直轄領のほうを削る（`editing/settle-after-add.ts`）。
    if (isDirectDomainLeaf(feature)) continue;
    if (!existsAt(feature.id)) continue;
    out.push({ featureId: feature.id, displayName: featureDisplayName(feature) });
  }
  // その年に存在しない集約地物も、所属変更や結合と同じように、存在する候補の後ろに並べる。画面では
  // 印を付ける。
  const present = new Set(out.map((c) => c.featureId));
  for (const feature of absentFeatures) {
    if (feature.kind !== FEATURE_KIND.Aggregate || present.has(feature.id)) continue;
    out.push({ featureId: feature.id, displayName: featureDisplayName(feature), absent: true });
  }
  return out;
}

