// 候補の選び方とは独立に、輪の辺へ頂点を向きに沿って並べる。
import type { WorldCoordinate } from '../coordinate';
import type { GeoRing } from './types';

interface EdgeInsertion {
  readonly coordinate: WorldCoordinate;
  readonly parameter: number;
}

/** 端点や他の辺の候補を動かさない。候補が無ければ元の輪を返す。 */
export function insertBoundaryVertices(
  ring: GeoRing,
  candidates: (a: WorldCoordinate, b: WorldCoordinate, index: number) => readonly EdgeInsertion[],
): GeoRing {
  let changed = false;
  const restored = ring.flatMap((a, i) => {
    const hits = candidates(a, ring[(i + 1) % ring.length]!, i);
    if (hits.length === 0) return [a];
    changed = true;
    return [a, ...[...hits].sort((p, q) => p.parameter - q.parameter).map((hit) => hit.coordinate)];
  });
  return changed ? restored : ring;
}
