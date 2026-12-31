import { snapRadiusPx } from '../../domain/editing/snap';

import type { ScreenToWorld } from '../shell/tool-ports';
import type { SnapSettings } from '../state/session';

/**
 * 画面の (x, y) での、吸着の許容範囲（px）を度に直したもの。世界を一周した輪が、
 * 最初の点へ戻ったかを決めるのに使う。
 */
export function snapReachDeg(screenToWorld: ScreenToWorld, tolerancePx: number, x: number, y: number): number {
  const reach = Math.abs(screenToWorld(x + tolerancePx, y).lon - screenToWorld(x, y).lon);
  // 経度の逆変換は等倍の一次式なので、許容範囲から現在の CSS px/度を求められる。
  const pxPerDegree = tolerancePx / reach;
  const radius = snapRadiusPx(tolerancePx, pxPerDegree);
  return radius > 0 ? radius / pxPerDegree : 0;
}

/**
 * 押した位置を極とみなす、地図の端からの距離（度）。吸着しないときは 0（地図の外だけを
 * 極とみなす）。
 */
export function poleReachDeg(
  screenToWorld: ScreenToWorld,
  { enabled, tolerancePx }: SnapSettings,
  { clientX, clientY, ctrlKey }: { readonly clientX: number; readonly clientY: number; readonly ctrlKey?: boolean },
): number {
  return enabled && ctrlKey !== true ? snapReachDeg(screenToWorld, tolerancePx, clientX, clientY) : 0;
}
