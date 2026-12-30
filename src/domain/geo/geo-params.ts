// 惑星の大きさと形。プロジェクト設定から渡す。計算の側では、大きさを決め打ちしない。

export interface GeoParams {
  /** 緯度 0 の赤道を地図上で 1 周した長さ（km）。 */
  readonly equatorKm: number;
  /** 扁平率 f。極半径は赤道半径の (1 − f) 倍。0 なら球。 */
  readonly flattening: number;
}

export function createGeoParams(equatorKm: number, flattening: number): GeoParams {
  return { equatorKm, flattening };
}

// 半径はここだけで計算する。別々に計算すると、距離と面積がずれる。

const TWO_PI = 2 * Math.PI;

/** 各計測が対象とする回転楕円体。f = 0 のときは球になる。 */
export interface GeoBody {
  /** 赤道半径（km）。 */
  readonly equatorialRadiusKm: number;
  /** 極半径（km）。 */
  readonly polarRadiusKm: number;
  /** 第一離心率の 2 乗 e² = f · (2 − f)。球の場合は 0。 */
  readonly eccentricitySquared: number;
  /**
   * 極半径と赤道半径の比 1 − f。扁平率が 1 に近いと、e² が丸めで 1 になり、e² からは極半径を
   * 戻せないので、別に持つ。
   */
  readonly polarRatio: number;
}

export function deriveBody(geoParams: GeoParams): GeoBody {
  const a = geoParams.equatorKm / TWO_PI;
  const f = geoParams.flattening;
  return {
    equatorialRadiusKm: a,
    polarRadiusKm: a * (1 - f),
    eccentricitySquared: f * (2 - f),
    polarRatio: 1 - f,
  };
}
