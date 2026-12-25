// プロジェクト設定から注入する測地パラメータ（FR-109、技術方針 §2.9）。
//
// すべての公開 geo 関数はこのオブジェクトからスケールを受け取り、モジュール内に惑星の大きさや形状の
// 隠し定数を持たない（AC-5）。暦設定オブジェクトと同様に 2 つの値を 1 つのパラメータ
// オブジェクトにまとめることで、呼び出し側での引数順の取り違えを防ぐ（仕様 §2.1、教訓 5.33/5.34）。

export interface GeoParams {
  /** 緯度 0 の赤道を地図上で 1 周した長さ（km）。 */
  readonly equatorKm: number;
  /** 扁平率 f（無次元）。惑星は極半径が赤道半径の (1 − f) 倍の回転楕円体とする。f = 0 は球。 */
  readonly flattening: number;
}

export function createGeoParams(equatorKm: number, flattening: number): GeoParams {
  return { equatorKm, flattening };
}

// --- 導出された回転楕円体（全計測で共有する単一ヘルパー） -------------------
//
// 教訓 5.30 に基づき、距離・長さ・面積の計算結果がずれないよう、天体の半径はここだけで算出する。
// 利用側で独自に再計算しないこと。

const TWO_PI = 2 * Math.PI;

/** 各計測が対象とする回転楕円体。f = 0 のときは球になる。 */
export interface GeoBody {
  /** 赤道半径 a = equatorKm / (2π)（km）。 */
  readonly equatorialRadiusKm: number;
  /** 極半径 b = a · (1 − f)（km）。 */
  readonly polarRadiusKm: number;
  /** 第一離心率の 2 乗 e² = f · (2 − f)。球の場合は 0。 */
  readonly eccentricitySquared: number;
  /**
   * 赤道半径に対する極半径の比 δ = b / a = 1 − f。δ ≲ 1e-8 になると e² = 1 − δ² が丸められて厳密に
   * 1 になり、e² から極半径を逆算するすべての式で極半径の情報が失われるため、別に保持する（B337）。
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
