// 頂点の吸着の候補を、画面の上の距離で決める。
//
// - 候補の頂点は、呼び出し側が空間索引で絞って渡す。
// - 画面の距離で比べるので、同じ 50px でも、倍率によって地図の上の距離が変わる。縮小した地図で
//   遠くへ飛ばないよう、半径は {@link snapRadiusPx} で上限を付けてから渡す。
// - 世界から画面への変換は、描画と同じものを渡す。
//
// ここで決めるのは候補だけ。共有するかは、離したときに候補が残っているかで決まる
// （`edit-flow.ts`）。

import type { WorldCoordinate } from '../coordinate';
import type { VertexId } from '../ids';

/** 画面の点（CSS px）。 */
export interface ScreenXY {
  readonly x: number;
  readonly y: number;
}

/** 世界から画面への変換。描画と同じものを渡すので、見えているとおりに吸着する。 */
export type WorldToScreen = (world: WorldCoordinate) => ScreenXY;

/** 近くの頂点。 */
export interface SnapCandidate {
  readonly vertexId: VertexId;
  readonly position: WorldCoordinate;
}

/** 吸着の候補の頂点と、画面での距離。 */
export interface SnapDecision {
  readonly vertexId: VertexId;
  readonly screenDistance: number;
}

export interface SnapInput {
  /** 動かしている頂点の、いまの位置。 */
  readonly draggedPosition: WorldCoordinate;
  /** 近くの頂点。空なら吸着しない。 */
  readonly candidates: readonly SnapCandidate[];
  /** 吸着の半径（CSS px）。設定の値を {@link snapRadiusPx} に通したもの。 */
  readonly snapDistancePx: number;
  readonly toScreen: WorldToScreen;
  /** 吸着させない頂点。動かしている頂点自身と、同じ輪・線の頂点など。 */
  readonly exclude?: ReadonlySet<VertexId>;
}

/**
 * 吸着の半径の上限（地図上の度）。
 *
 * 動作保証の上限のウィンドウ（3840×2160、表示倍率 100%。要件定義書 FR-114）で全体を表示した倍率
 * 6.778 px/度では、既定の 50px が 7.38 度になる。そこで 50px のまま効くように切り上げた。
 * 地図の幅は右サイドバーの幅で変わるので、その幅を広げるときは計算し直す
 * （`shell-layout.test.ts` が検査する）。
 */
export const SNAP_MAX_WORLD_DEGREES = 7.4;

/**
 * いまの倍率で使う吸着の半径（CSS px）。設定の値と、上限の度数を px に直した値の、小さいほう。
 *
 * 経度と緯度の倍率が同じ図法なので、画面の円は地図の上でも円になる。吸着の処理は全部これを通る
 * （頂点の移動と辺への追加は `mount/hit-test.ts`、作図は `add/snap-ports.ts`）。設定が 0
 * 以下か、倍率が分からなければ 0（吸着しない）。
 */
export function snapRadiusPx(distancePx: number, pxPerDegree: number): number {
  if (!(distancePx > 0) || !(pxPerDegree > 0) || !Number.isFinite(pxPerDegree)) return 0;
  return Math.min(distancePx, SNAP_MAX_WORLD_DEGREES * pxPerDegree);
}

function screenDistance(a: ScreenXY, b: ScreenXY): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** 画面の距離が `snapDistancePx` 以下の、一番近い候補。無ければ null。 */
export function decideSnap(input: SnapInput): SnapDecision | null {
  if (input.candidates.length === 0) return null;
  if (!(input.snapDistancePx > 0)) return null; // 距離が 0 以下なら吸着しない。
  const exclude = input.exclude ?? new Set<VertexId>();
  const draggedScreen = input.toScreen(input.draggedPosition);

  let best: SnapDecision | null = null;
  for (const cand of input.candidates) {
    if (exclude.has(cand.vertexId)) continue;
    const d = screenDistance(draggedScreen, input.toScreen(cand.position));
    if (d > input.snapDistancePx) continue;
    if (best === null || d < best.screenDistance) {
      best = { vertexId: cand.vertexId, screenDistance: d };
    }
  }
  return best;
}
