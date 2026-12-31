// 測量した 2 点の距離。計算は測地の関数に任せる。

import type { WorldCoordinate } from '../coordinate';
import {
  equirectangularDistanceKm,
  greatCircleDistanceKm,
} from '../geo/geodesy';
import type { GeoParams } from '../geo/geo-params';

/** 2 点の距離。地図の上の直線（正距円筒）と、大圏の最短経路。km 単位。 */
export interface SurveyMeasurement {
  /** 地図上の直線（実線の測量線）に沿った惑星上の長さ（km）。 */
  readonly equirectangularKm: number;
  /** 大圏（最短経路、破線の測量線）に沿った距離（km）。 */
  readonly greatCircleKm: number;
}

/**
 * 2 点の 2 つの距離を測る。経度の差は短いほうを取るので、日付変更線をまたいでも遠回りの
 * 距離にはならない。
 */
export function measureSurveyPair(
  start: WorldCoordinate,
  end: WorldCoordinate,
  geoParams: GeoParams,
): SurveyMeasurement {
  return {
    equirectangularKm: equirectangularDistanceKm(start, end, geoParams),
    greatCircleKm: greatCircleDistanceKm(start, end, geoParams),
  };
}
