// 所属変更で、移す地物の確定の年の記録が効いているうちに、新しい上位領域が移す地物の下へ入るときに
// 投げる断り。
//
// 例: 国 A（州 X）の歴史の錨は 0 年の 1 つだけで、2000 年に E が X の下へ入る。1000 年に A を
// E の下へ移すと、2000 年から A → E → X → A と循環する。A の次の歴史の錨より後なら引き継ぎを
// 止められるが、記録の途中には止める所が無い。そこに歴史の錨を足すと、利用者が書いていない記録が
// 増えるので、足さずに断る。
//
// 確定の関数は断りを返せないので、例外にする。`rejectionOfThrow` が、年と名前を入れた文に直す。
// 確定の年に循環する上位領域は、案の段（`isLegalNewParent`）が断る。

import type { FeatureId } from '../ids';
import { idToString } from '../ids';
import type { TimePoint } from '../time/time-point';

export class AffiliationParentCycleError extends Error {
  /** 移す地物の、確定の年の表示名。 */
  readonly targetName: string;
  /** 行き先（新しく作る上位領域なら、その置き場）の、確定の年の表示名。 */
  readonly destinationName: string;
  /** 行き先が移す地物の下に入る最初の年。 */
  readonly at: TimePoint;

  constructor(
    target: { readonly id: FeatureId; readonly name: string },
    destination: { readonly id: FeatureId; readonly name: string },
    at: TimePoint,
  ) {
    super(
      `U44: affiliation would put ${idToString(target.id)} under ${idToString(destination.id)}, which is under it at ${JSON.stringify(at)} (cycle)`,
    );
    this.name = 'AffiliationParentCycleError';
    this.targetName = target.name;
    this.destinationName = destination.name;
    this.at = at;
  }
}
