// B368 / 仮決定 28: 頂点の削除が、他の面情報の角を境の途中に残すため確定できない。前の案内（画面の
// 削除計画）を通らず確定処理に届く命令も、同じ基準で拒否する。
import { idToString, type VertexId } from '../ids';
import type { TimePoint } from '../time/time-point';

export class JunctionVertexDeleteError extends Error {
  constructor(readonly vertexId: VertexId, readonly at: TimePoint) {
    super(`U44: deleting ${idToString(vertexId)} would leave another area's corner on a boundary at ${JSON.stringify(at)}`);
    this.name = 'JunctionVertexDeleteError';
  }
}
