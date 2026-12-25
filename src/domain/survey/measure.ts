// 測量モードの 2 点間計測アダプター（U37、FR-14）。純粋なドメインロジックである。
//
// クリックした 2 点間について、FR-14 が要求する 2 種類の距離を惑星上の km 単位で取得するための
// 境界である（B325）。1 つは地図上の直線（実線の測量線）に沿った正距円筒距離、
// もう 1 つは最短経路（破線の測量線）に沿った大圏距離である。
// 実際の距離計算式と、±360° で最短側を選ぶ正規化処理は U04 が担う。
// ここでは 2 点とプロジェクトの `geoParams` を U04 に渡し、2 つの結果をまとめるだけにする。
// 単一の真実源を保ち、haversine、地図上の線積分、範囲 [-180, 180) に収める処理は再実装しない
// （仕様 §2.2）。
//
// 不正な入力の扱い（仕様 §4.6）に従い、同一の 2 点が渡された場合はどちらの距離も 0 を返す（U04 が 0
// を返す）。例外は投げない。

import type { WorldCoordinate } from '../coordinate';
import {
  equirectangularDistanceKm,
  greatCircleDistanceKm,
} from '../geo/geodesy';
import type { GeoParams } from '../geo/geo-params';

/** 測量した 2 点について FR-14 で表示する 2 種類の距離。いずれも km 単位である。 */
export interface SurveyMeasurement {
  /** 地図上の直線（実線の測量線）に沿った惑星上の長さ（km）。 */
  readonly equirectangularKm: number;
  /** 大圏（最短経路、破線の測量線）に沿った距離（km）。 */
  readonly greatCircleKm: number;
}

/**
 * クリックした 2 点間の両方の距離を計測する（FR-14）。数値計算はすべて U04 に委譲する。
 * 経度差は U04 内部で日付変更線側の最短方向として計算されるため、東端と西端の組み合わせでも 359° の
 * 遠回りにはならず短いほうの距離が返る（仕様 §2.1 / 受け入れ基準 2）。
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
