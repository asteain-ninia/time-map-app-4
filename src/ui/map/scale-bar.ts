// UI 層（U16 / 地図）: 縮尺バーの目盛りを選ぶ純粋ロジック（設計書 §B.5 の台帳 #11）。
//
// 状態行の「1:12,000,000」は桁を読むための表示であり、地図上の縮尺バーは距離を目視で測るための
// 表示である。同じ値から求めるが役割が異なるため、分母の定義は `shell/status-format.ts` の 1 か所を
// 共有し、ここでは何 km を何 px で描くかだけを決める。
//
// フレームワーク非依存の純粋な処理であるため、Node のテストで検証できる（教訓 5.41）。

/** 目盛りの梯子（1/2/5 × 10^n）。地図の縮尺バーの慣用。 */
const LADDER = [1, 2, 5];

/** バーの長さの目安（px）。この幅に収まるきりのよい距離を選ぶ。 */
export const SCALE_BAR_MIN_PX = 60;
export const SCALE_BAR_MAX_PX = 160;

/** 縮尺バー 1 本分の仕様。 */
export interface ScaleBar {
  /** バーの長さ（px）。 */
  readonly pixels: number;
  /** そのバーが表す距離（m）。 */
  readonly metres: number;
  /** 画面に表示する文字列（「500 km」「200 m」）。 */
  readonly label: string;
}

/**
 * 赤道上の 1 度あたりの m から縮尺バーを決める。`zoomPxPerDeg` は `render/camera.ts` の定義（CSS
 * ピクセル / 度）に従う。解釈できない入力では適当な数値を返さず `null` を返す（呼び出し側はバーを
 * 表示しない）。
 */
export function chooseScaleBar(
  zoomPxPerDeg: number,
  equatorLengthKm: number,
): ScaleBar | null {
  if (!Number.isFinite(zoomPxPerDeg) || zoomPxPerDeg <= 0) return null;
  if (!Number.isFinite(equatorLengthKm) || equatorLengthKm <= 0) return null;
  const metresPerDegree = (equatorLengthKm * 1000) / 360;
  const metresPerPixel = metresPerDegree / zoomPxPerDeg;
  if (!Number.isFinite(metresPerPixel) || metresPerPixel <= 0) return null;

  // 目安の幅に収まるきりのよい距離を、下から順に探す。
  const roughMetres = metresPerPixel * SCALE_BAR_MAX_PX;
  const magnitude = Math.pow(10, Math.floor(Math.log10(roughMetres)));
  for (let m = magnitude * 10; m >= 1e-6; m /= 10) {
    for (let i = LADDER.length - 1; i >= 0; i -= 1) {
      const metres = (LADDER[i] as number) * m;
      const pixels = metres / metresPerPixel;
      if (pixels <= SCALE_BAR_MAX_PX && pixels >= SCALE_BAR_MIN_PX) {
        return { pixels, metres, label: formatDistance(metres) };
      }
    }
  }
  return null;
}

/** 距離の文字列（1 km 以上は km、未満は m）。3 桁区切りはロケールに依存させない。 */
export function formatDistance(metres: number): string {
  if (metres >= 1000) {
    const km = metres / 1000;
    return `${groupDigits(km)} km`;
  }
  return `${groupDigits(metres)} m`;
}

function groupDigits(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  const [int, frac] = String(rounded).split('.');
  const grouped = (int ?? '0').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return frac === undefined ? grouped : `${grouped}.${frac}`;
}
