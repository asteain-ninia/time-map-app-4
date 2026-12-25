// 候補の選び方とは独立に、リングの辺へ頂点を向きに沿って並べる。
import type { WorldCoordinate } from '../coordinate';
import type { GeoRing } from './types';

interface EdgeInsertion {
  readonly coordinate: WorldCoordinate;
  readonly parameter: number;
}

/** 端点や他の辺の候補を動かさない。候補が無ければ元のリングを返す。 */
export function insertBoundaryVertices(
  ring: GeoRing,
  candidates: (a: WorldCoordinate, b: WorldCoordinate, index: number) => readonly EdgeInsertion[],
): GeoRing {
  // コピーは、最初に頂点を挿入する辺に当たったときに初めて作る。
  // 挿入する点が無いリングでは何も確保しない。
  let restored: WorldCoordinate[] | undefined;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i]!;
    const hits = candidates(a, ring[(i + 1) % ring.length]!, i);
    if (hits.length === 0) {
      restored?.push(a);
      continue;
    }
    restored ??= ring.slice(0, i);
    restored.push(a);
    if (hits.length === 1) {
      restored.push(hits[0]!.coordinate);
      continue;
    }
    for (const hit of [...hits].sort((p, q) => p.parameter - q.parameter)) restored.push(hit.coordinate);
  }
  return restored ?? ring;
}
