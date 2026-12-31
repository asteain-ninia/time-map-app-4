// まとめて動かすときの移動量の決まり。頂点の移動（`moveDraggedVertexSet`）と、
// 滑りの制限（`constrainSetSlide`）が使う。
//
// 経度の差は短いほうで測る。179.9 度から −179.9 度へは、東へ 0.2 度になる。
//
// 1 周を超えたかは `===` で比べず、半周のゆとりで見る。`shortestLonDeltaDeg` は剰余を通るので、
// 範囲の中の差でも末尾の桁がずれ、またいだと読み違える。

import type { WorldCoordinate } from '../coordinate';
import { shortestLonDeltaDeg } from '../geo/longitude';
import { LONGITUDE_PERIOD } from '../geo/seam';

/** 移動量と、1 周を超えたか。 */
export interface RigidDelta {
  readonly dLon: number;
  readonly dLat: number;
  /**
   * 経度の差に 360 度の整数倍が入っていたか。点を絶対位置に置く側は、{@link dLon} の周へ置き直す。
   * そうしないと、1 つの地物の頂点が 360 度離れた 2 か所に分かれる。
   */
  readonly wholeTurns: boolean;
}

/**
 * `from` から `target` への移動量。差が 180 度以下なら、`dLon` は引き算の結果そのままにする。
 * `target` に置いた主の頂点と、`dLon` で動かした残りの頂点が、ずれずに動く。
 */
export function rigidMoveDelta(from: WorldCoordinate, target: WorldCoordinate): RigidDelta {
  const rawDLon = target.lon - from.lon;
  const wrappedDLon = shortestLonDeltaDeg(from.lon, target.lon);
  const wholeTurns = Math.abs(rawDLon - wrappedDLon) >= LONGITUDE_PERIOD / 2;
  return {
    dLon: wholeTurns ? wrappedDLon : rawDLon,
    dLat: target.lat - from.lat,
    wholeTurns,
  };
}
