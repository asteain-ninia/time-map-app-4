// クリックした位置から、頂点を置く座標を決める。優先順位は次のとおりで、ここだけで決める。
//
// 1. 近くにある既存の頂点
// 2. グリッド吸着が入っていれば、いちばん近い経緯線の交点
// 3. クリックした位置

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import type { GridSpacingDeg } from '../basemap/grid';
import { quantizeCoordinate } from '../geometry/quantize';
import type { FeatureId } from '../ids';

/**
 * 画面の上で近くにある既存の頂点。座標と、その頂点を持つ地物の id。近いかどうかは、呼び出し側が
 * 決める。
 */
export interface ProximityCandidate {
  readonly coordinate: WorldCoordinate;
  readonly featureId: FeatureId;
}

/** 値を `spacing` の倍数に丸める。 */
function snapScalar(value: number, spacing: number): number {
  return Math.round(value / spacing) * spacing;
}

/**
 * いちばん近い経緯線の交点。経度は、±180 度を超えてもそのまま数える。間隔は 90 を割り切るので、
 * 緯度は範囲を出ない。
 */
export function snapToGrid(
  coordinate: WorldCoordinate,
  spacing: GridSpacingDeg,
): WorldCoordinate {
  return createCoordinate(
    snapScalar(coordinate.lon, spacing),
    snapScalar(coordinate.lat, spacing),
  );
}

/**
 * 頂点を置く座標。`sharedCandidateId` は、吸着した既存の頂点を持つ地物で、吸着していなければ
 * null。`source` は、どの決まりで決めたか。
 */
export const SNAP_SOURCE = {
  /** 既存の頂点に吸着した。 */
  Shared: 'shared',
  /** 経緯線の交点に吸着した。 */
  Grid: 'grid',
  /** 吸着していない。 */
  None: 'none',
} as const;

export type SnapSource = (typeof SNAP_SOURCE)[keyof typeof SNAP_SOURCE];

export interface ResolvedSnap {
  readonly coordinate: WorldCoordinate;
  readonly sharedCandidateId: FeatureId | null;
  readonly source: SnapSource;
}

export interface SnapInput {
  /** クリックした位置。 */
  readonly raw: WorldCoordinate;
  /** グリッド吸着が入っているか。 */
  readonly gridSnap: boolean;
  /** 経緯線の間隔。 */
  readonly gridSpacing: GridSpacingDeg;
  /** 近くにある既存の頂点。無ければ null。 */
  readonly proximity: ProximityCandidate | null;
}

/** 頂点を置く座標を決める。 */
export function resolveSnap(input: SnapInput): ResolvedSnap {
  if (input.proximity !== null) {
    return {
      coordinate: input.proximity.coordinate,
      sharedCandidateId: input.proximity.featureId,
      source: SNAP_SOURCE.Shared,
    };
  }
  // 経緯線の交点もクリックした位置も、保存する座標の目盛りにそろえて返す。確定の前の検査が、
  // 記録と同じ座標を見られるようにするため。0.1 度の間隔では、0.30000000000000004 のような
  // 値ができる。既存の頂点の座標は、そのまま使う。
  if (input.gridSnap) {
    return {
      coordinate: quantizeCoordinate(snapToGrid(input.raw, input.gridSpacing)),
      sharedCandidateId: null,
      source: SNAP_SOURCE.Grid,
    };
  }
  return { coordinate: quantizeCoordinate(input.raw), sharedCandidateId: null, source: SNAP_SOURCE.None };
}

