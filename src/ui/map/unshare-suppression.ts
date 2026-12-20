import { anchorLonToRef } from '../../domain/geo/seam';
import type { WorldCoordinate } from '../../domain/coordinate';
import type { VertexId } from '../../domain/ids';
import { shouldLiftSuppression } from '../../domain/shared-vertex';
import type { TimePoint } from '../../domain/time/time-point';
import type { WorldToScreen } from '../../domain/editing/snap';

interface Epoch {
  readonly currentTime: TimePoint;
  readonly projectLoadNonce: number;
  readonly undoRedoNonce: number;
}

const envelopes = new WeakMap<object, { epoch: Epoch; pairs: Map<VertexId, VertexId> }>();

function pairsFor(store: object, epoch: Epoch): Map<VertexId, VertexId> {
  const saved = envelopes.get(store);
  if (saved !== undefined && saved.epoch.currentTime === epoch.currentTime &&
      saved.epoch.projectLoadNonce === epoch.projectLoadNonce &&
      saved.epoch.undoRedoNonce === epoch.undoRedoNonce) return saved.pairs;
  const pairs = new Map<VertexId, VertexId>();
  const { currentTime, projectLoadNonce, undoRedoNonce } = epoch;
  envelopes.set(store, { epoch: { currentTime, projectLoadNonce, undoRedoNonce }, pairs });
  return pairs;
}

export function rememberUnsharedVertices(
  store: object, epoch: Epoch, pairs: readonly { readonly from: VertexId; readonly detached: VertexId }[],
): void {
  const entries = pairsFor(store, epoch);
  for (const { from, detached } of pairs) entries.set(detached, from);
}

/** 解除直後の組だけ。拘束後の頂点が相手の吸着半径を越えたら、その後は普通に吸着する。 */
export function suppressedUnshareTarget(
  store: object, epoch: Epoch, dragged: VertexId, position: WorldCoordinate, radius: number,
  toScreen: WorldToScreen, positionOf: (id: VertexId) => WorldCoordinate | undefined,
): VertexId | undefined {
  if (!envelopes.has(store)) return undefined;
  const pairs = pairsFor(store, epoch);
  const former = pairs.get(dragged);
  if (former === undefined) return undefined;
  const body = positionOf(former);
  if (body === undefined) return former;
  const a = toScreen(position);
  const b = toScreen({ ...body, lon: anchorLonToRef(body.lon, position.lon) });
  if (!shouldLiftSuppression(Math.hypot(a.x - b.x, a.y - b.y), radius)) return former;
  pairs.delete(dragged);
  return undefined;
}
