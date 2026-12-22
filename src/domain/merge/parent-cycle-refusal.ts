// 結合の確定が、**結果地物を置く上位領域が後の年に結果地物の下へ入る**ときに投げる断り（B217）。
//
// 結果地物は確定の年から果てまで続く新しい系列なので、置き場の上位領域が後の年に結果地物の下位領域
// （またはその下）になる記録を持つと、その年に互いを上位領域にする輪ができる。例: 連合 A（国 X ＞ 州 Y）を
// 3200 年に結合して結果地物 R を国 D の下に置き、D が 3400 年から Y の下位領域になる記録を持つと、3400 年に
// D → Y → X → R → D になる。所有者の答え（案 A）は、輪になる置き場への確定を断ること。輪は実在の地図では
// 起きない食い違った入れ方からしか生まれない。所属変更フローは、同じ形の記録で引き継ぎを止める
// （`affiliation/parent-carry.ts`）。判定はそこと同じ `firstTimeUnder` の 1 本を使う（教訓 §5.44）。
//
// 確定の年に輪になる置き場は、結合のダイアログの候補にもともと出ない（`candidates.ts` が結合対象とその下位領域を
// 外す）。後の年の形は確定の口（`editing/apply-merge-proposal.ts` の `applyMergeProposal`）で初めて見る。確定の口は
// 値を返す約束で断りを返せないので、この型を投げ、画面の側の守り（`ui/consistency-binding.ts` の
// `ui/rejection-of-throw.ts` の `rejectionOfThrow`）が年と上位領域の名前を入れた文の断りに変える（所属変更の `direct-domain-refusal.ts` と同じ作法）。

import type { FeatureId } from '../ids';
import { idToString } from '../ids';
import type { TimePoint } from '../time/time-point';

export class MergeParentCycleError extends Error {
  /** 結果地物を置いた、既にある上位領域。 */
  readonly parentId: FeatureId;
  /** その上位領域の、確定の年の表示名。 */
  readonly parentName: string;
  /** 輪になる最初の年。 */
  readonly at: TimePoint;

  constructor(parentId: FeatureId, parentName: string, at: TimePoint) {
    super(`U44: merge would put ${idToString(parentId)} under the merge result at ${JSON.stringify(at)} (cycle)`);
    this.name = 'MergeParentCycleError';
    this.parentId = parentId;
    this.parentName = parentName;
    this.at = at;
  }
}
