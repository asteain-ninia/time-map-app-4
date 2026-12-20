import { anchorLonToRef } from '../geo/seam';
import type { WorldCoordinate } from '../coordinate';
import type { VertexId } from '../ids';
import { shouldLiftSuppression } from '../shared-vertex';
import type { TimePoint } from '../time/time-point';
import type { WorldToScreen } from './snap';

interface Epoch {
  readonly currentTime: TimePoint;
  readonly projectLoadNonce: number;
  readonly undoRedoNonce: number;
}

/** 一つの編集セッションだけが持つメモ。文書に書かず、変更を描画へ通知しない。 */
export function createUnshareSuppression() {
  let previous: Epoch | undefined;
  const pairs = new Map<VertexId, VertexId>();
  const alignEpoch = (epoch: Epoch): void => {
    if (previous !== undefined && previous.currentTime === epoch.currentTime &&
        previous.projectLoadNonce === epoch.projectLoadNonce &&
        previous.undoRedoNonce === epoch.undoRedoNonce) return;
    const { currentTime, projectLoadNonce, undoRedoNonce } = epoch;
    previous = { currentTime, projectLoadNonce, undoRedoNonce };
    pairs.clear();
  };
  return {
    remember(epoch: Epoch, detachedPairs: readonly { readonly from: VertexId; readonly detached: VertexId }[]): void {
      alignEpoch(epoch);
      for (const { from, detached } of detachedPairs) pairs.set(detached, from);
    },
    /**
     * 解除直後の組だけ。引いている頂点が解除した側でも元の相手側でも、組の相手を
     * 吸着候補から外す（B421。元の相手側を引いて解除した頂点へ戻す形も止める）。
     * 同じ相手から複数回解除した組や、解除した側でありながら別の組の相手でもある
     * 頂点があるので、引いている頂点が関わる組は全部見る。拘束後の頂点が相手の
     * 吸着半径を越えた組は、その組だけ抑えを解いて普通に吸着する。
     */
    targets(
      epoch: Epoch, dragged: VertexId, position: WorldCoordinate, radius: number,
      toScreen: WorldToScreen, positionOf: (id: VertexId) => WorldCoordinate | undefined,
    ): readonly VertexId[] {
      if (previous === undefined) return [];
      alignEpoch(epoch);
      const suppressed = new Set<VertexId>();
      for (const [detached, former] of pairs) {
        if (detached !== dragged && former !== dragged) continue;
        const counterpart = detached === dragged ? former : detached;
        const body = positionOf(counterpart);
        if (body === undefined) {
          suppressed.add(counterpart);
          continue;
        }
        const a = toScreen(position);
        const b = toScreen({ ...body, lon: anchorLonToRef(body.lon, position.lon) });
        if (shouldLiftSuppression(Math.hypot(a.x - b.x, a.y - b.y), radius)) {
          pairs.delete(detached);
        } else {
          suppressed.add(counterpart);
        }
      }
      return [...suppressed];
    },
  };
}
