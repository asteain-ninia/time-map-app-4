// FR-32 / B483: 頂点を吸着先と 1 つの共有頂点にすると、両方の頂点を使っている地物の同じ輪・線に同じ頂点が 2 度並び、
// 長さ 0 の辺ができるため確定できない。画面の吸着の候補（`ui/map/slide-snap-neighbours.ts`）は、この組を先に外す。
// 候補を通らずに確定の口へ届いた組だけがここへ来る。画面の側の守り（`ui/rejection-of-throw.ts`）が、
// 両方の頂点を持つ地物の名前を入れた文の断りに変える。
import { idToString, type VertexId } from '../ids';
import type { Feature } from '../feature';

export class ShareCollapseError extends Error {
  constructor(
    dragged: VertexId,
    target: VertexId,
    /** 掴んだ頂点と吸着先の両方を、同じ輪・線に持つ地物。 */
    readonly holder: Feature,
  ) {
    super(`share pair collapses a ring: ${idToString(dragged)} -> ${idToString(target)} in ${idToString(holder.id)}`);
    this.name = 'ShareCollapseError';
  }
}
