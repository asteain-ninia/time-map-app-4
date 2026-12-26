import type { ScreenToWorld } from '../shell/tool-ports';

/** 画面の (x, y) での、吸着の許容範囲（px）を度に直したもの。一周した輪の最初の点へ戻ったかを、これで決める。 */
export function snapReachDeg(screenToWorld: ScreenToWorld, tolerancePx: number, x: number, y: number): number {
  return Math.abs(screenToWorld(x + tolerancePx, y).lon - screenToWorld(x, y).lon);
}
