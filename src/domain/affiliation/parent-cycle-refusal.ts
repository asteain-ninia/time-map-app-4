// 所属変更の確定が、**移す地物の、確定の年の記録が効いている間に、行き先が移す地物の下へ入る**ときに投げる断り。
//
// 例: 国 A（州 X）の歴史の錨は 0 年の 1 本で、2000 年に E が X の下へ入る記録がある（孫の出入りでは A の歴史の錨は
// 割れない）。1000 年に A を E の下へ移すと、2000 年から A → E → X → A と、互いを上位領域にする記録になる。A の次の
// 歴史の錨より後なら引き継ぎをそこで止められる（`parent-carry.ts`）が、確定の年の記録の途中には止める所が無い。止める年に
// 歴史の錨を足す形は、利用者が書いていない記録を増やすので採らない。
//
// 確定の年に輪になる行き先は、提案（`proposal.ts`）が `isLegalNewParent` で断る。確定の口（`applyProposal`）は値を返す
// 約束で断りを返せないので、この型を投げ、画面の側の守り（`ui/consistency-binding.ts` の `rejectionOfThrow`）が年と名前を
// 入れた文の断りに変える（`direct-domain-refusal.ts`・合体の `merge/parent-cycle-refusal.ts` と同じ作法）。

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
