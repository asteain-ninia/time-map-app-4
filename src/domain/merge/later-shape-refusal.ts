// 合体（結合）の確定が、**合体した年より新しい年に、主体を合わせた形を作れない**ときに投げる断り（`result-series.ts`）。
//
// 合体した年の形が作れないときは提案の段で断る（`proposal.ts`）が、新しい年の形は確定の口で初めて作る。確定の口は値を返す
// 約束で断りを返せないので、この型を投げ、`ui/rejection-of-throw.ts` の `rejectionOfThrow` が年と主体の名前を入れた文に変える
// （`parent-cycle-refusal.ts` と同じ作法）。

import type { TimePoint } from '../time/time-point';

export class MergeLaterShapeError extends Error {
  /** 合わせた形を作れない最初の時点。 */
  readonly at: TimePoint;
  /** その時点に続いている主体の、合体した年の表示名。 */
  readonly names: readonly string[];

  constructor(at: TimePoint, names: readonly string[]) {
    super(`U44: could not unite the merge targets at ${JSON.stringify(at)}: ${names.join(', ')}`);
    this.name = 'MergeLaterShapeError';
    this.at = at;
    this.names = names;
  }
}
