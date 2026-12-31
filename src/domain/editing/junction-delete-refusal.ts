// 頂点を削除すると、ほかの面の角が境の途中に残るので、確定できないときの例外。画面の削除の計画を
// 通らずに確定へ届く命令も、同じ基準で拒否する。
import { idToString, type VertexId } from '../ids';
import type { TimePoint } from '../time/time-point';

export class JunctionVertexDeleteError extends Error {
  constructor(readonly vertexId: VertexId, readonly at: TimePoint) {
    super(`U44: deleting ${idToString(vertexId)} would leave another area's corner on a boundary at ${JSON.stringify(at)}`);
    this.name = 'JunctionVertexDeleteError';
  }
}
