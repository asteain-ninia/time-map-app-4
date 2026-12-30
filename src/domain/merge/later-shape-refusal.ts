// 合体（結合）した年より新しい年に、主体を合わせた形を作れないときに投げる断り。その年の形は確定で
// 初めて作り、確定の関数は断りを返せないので、例外にする。`rejectionOfThrow` が、年と主体の名前を
// 入れた文に直す。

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
