// 結果地物の上位領域が、合体した年かより新しい年に、結果地物の下へ入るときに投げる断り。
// 互いを上位領域にする循環ができる。
//
// 例: 連合 A（国 X の下に州 Y）を 3200 年に合体して国 D の下に置く。D が 3400 年から
// Y の下位領域になる記録を持つと、3400 年に循環する。
//
// 合体した年に循環になる上位領域は、ダイアログの候補に出ない。より新しい年は確定で初めて調べ、
// 確定の関数は断りを返せないので、例外にする。`rejectionOfThrow` が、年と上位領域の名前を入れた文に
// 直す。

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
