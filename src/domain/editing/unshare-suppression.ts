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
    /** 解除直後の組だけ。拘束後の頂点が相手の吸着半径を越えたら普通に吸着する。 */
    target(
      epoch: Epoch, dragged: VertexId, position: WorldCoordinate, radius: number,
      toScreen: WorldToScreen, positionOf: (id: VertexId) => WorldCoordinate | undefined,
    ): VertexId | undefined {
      if (previous === undefined) return undefined;
      alignEpoch(epoch);
      const former = pairs.get(dragged);
      if (former === undefined) return undefined;
      const body = positionOf(former);
      if (body === undefined) return former;
      const a = toScreen(position);
      const b = toScreen({ ...body, lon: anchorLonToRef(body.lon, position.lon) });
      if (!shouldLiftSuppression(Math.hypot(a.x - b.x, a.y - b.y), radius)) return former;
      pairs.delete(dragged);
      return undefined;
    },
  };
}
