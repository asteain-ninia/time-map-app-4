import type { ScreenToWorld } from '../shell/tool-ports';
import type { SnapSettings } from '../state/session';

/** 画面の (x, y) での、吸着の許容範囲（px）を度に直したもの。一周した輪の最初の点へ戻ったかを、これで決める。 */
export function snapReachDeg(screenToWorld: ScreenToWorld, tolerancePx: number, x: number, y: number): number {
  return Math.abs(screenToWorld(x + tolerancePx, y).lon - screenToWorld(x, y).lon);
}

/**
 * 押した位置を極とみなす、地図の端からの距離（度）。吸着を切っているときと Ctrl を押している間は 0（地図の外だけを
 * 極とみなす）。
 */
export function poleReachDeg(
  screenToWorld: ScreenToWorld,
  { enabled, tolerancePx }: SnapSettings,
  { clientX, clientY, ctrlKey }: { readonly clientX: number; readonly clientY: number; readonly ctrlKey?: boolean },
): number {
  return enabled && ctrlKey !== true ? snapReachDeg(screenToWorld, tolerancePx, clientX, clientY) : 0;
}
