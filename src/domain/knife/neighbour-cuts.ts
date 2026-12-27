// 分割の切り口を隣の地物の辺へ入れると、隣の輪郭が壊れるかを、線を引いた所で見る。
//
// 切り口は、隣と共有する辺の上の点を目盛りへ丸めたものである。角から 1〜2 目盛りの所を切ると、丸めた点が辺の線から
// 外れ、隣の角のもう一方の辺をわずかに越えるので、隣の輪郭が自分自身と交わる。確定の検査はこれを断る。
// ここで見るのは押した年の、同じ頂点で辺を共有する隣だけで、断るかを決めるのは確定の検査である。

import type { WorldCoordinate } from '../coordinate';
import { FEATURE_KIND, type Feature } from '../feature';
import { anchorLonToRef } from '../geo/seam';
import { grownFlaw, ringCoordinates, ringFlaws } from '../geometry/ring-flaws';
import type { FeatureId } from '../ids';
import type { VertexStore } from '../vertex';
import type { EdgeCutPoint } from './split-geometry';

/** `features` のうち `targetId` でない面情報の輪郭に、切り口 `cuts` を入れると新しい傷ができるものがあるか。純粋。 */
export function cutsBreakNeighbour(
  features: readonly Feature[],
  store: VertexStore,
  targetId: FeatureId,
  cuts: readonly EdgeCutPoint[],
): boolean {
  const byEdge = new Map<string, WorldCoordinate[]>();
  for (const { edgeStartVertexId: a, edgeEndVertexId: b, coordinate } of cuts) {
    for (const key of [JSON.stringify([a, b]), JSON.stringify([b, a])]) byEdge.set(key, [...(byEdge.get(key) ?? []), coordinate]);
  }
  if (byEdge.size === 0) return false;
  return features.some((feature) => feature.id !== targetId && feature.kind === FEATURE_KIND.Leaf &&
    feature.shape.rings.some(({ vertexIds, circlingSide }) => {
      const seams = vertexIds.map((id, i) => byEdge.get(JSON.stringify([id, vertexIds[(i + 1) % vertexIds.length]])));
      if (circlingSide !== undefined || seams.every((points) => points === undefined)) return false;
      const corners = ringCoordinates(vertexIds, store);
      if (corners === undefined) return false;
      const cut = corners.flatMap((corner, i) => {
        const distance = (p: WorldCoordinate): number => Math.hypot(anchorLonToRef(p.lon, corner.lon) - corner.lon, p.lat - corner.lat);
        return [corner, ...[...(seams[i] ?? [])].sort((p, q) => distance(p) - distance(q))];
      });
      return grownFlaw(ringFlaws(cut), ringFlaws(corners)) !== undefined;
    }));
}
