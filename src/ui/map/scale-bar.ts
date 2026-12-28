// UI 層（U16 / 地図）: 縮尺バーの目盛りを選ぶ純粋ロジック（設計書 §B.5 の台帳 #11）。
//
// 状態行の「1:12,000,000」は桁を読むための表示であり、地図上の縮尺バーは距離を目視で測るための
// 表示である。役割が異なるため、状態行は赤道の値のままとし、縮尺バーは表示の中央の緯度に合わせる
// （`docs/技術方針.md` §6.10）。ここでは何 km を何 px で描くかだけを決める。
//
// フレームワーク非依存の純粋な処理であるため、Node のテストで検証できる（教訓 5.41）。

/** 目盛りの梯子（1/2/5 × 10^n）。地図の縮尺バーの慣用。 */
const LADDER = [1, 2, 5];

/** 目盛りの長さの目安（px）。この範囲に収まるきりのよい距離を選ぶ。 */
export const SCALE_BAR_MIN_PX = 40;
export const SCALE_BAR_MAX_PX = 100;

/**
 * 横の線を表示する下限（赤道に対する東西の縮み。緯度およそ 84 度）。
 * これより極に近い場所では、横の線に合わせると縦の線がつぶれるため、縦の線だけを表示する。
 */
const MIN_HORIZONTAL_RATIO = 0.1;

/** 縮尺バーの仕様。横の線と縦の線は、同じ距離を表す。 */
export interface ScaleBar {
  /** 東西方向の線の長さ（px）。極の近くでは横の線を表示しないため `null`。 */
  readonly width: number | null;
  /** 南北方向の線の長さ（px）。 */
  readonly height: number;
  /** どちらの線も表す距離（m）。 */
  readonly metres: number;
  /** 画面に表示する文字列（「500 km」「200 m」）。 */
  readonly label: string;
}

/**
 * 表示の中央の緯度に合わせて縮尺バーを決める。`zoomPxPerDeg` は `render/camera.ts` の定義（CSS
 * ピクセル / 度）に従う。解釈できない入力では適当な数値を返さず `null` を返す（呼び出し側はバーを
 * 表示しない）。
 *
 * 正距円筒図法では、南北の長さはどの緯度でも同じで、東西は緯度が高いほど引き伸ばされる。
 * 長いほうの線が目安の範囲に収まる距離を選ぶ。
 */
export function chooseScaleBar(
  zoomPxPerDeg: number,
  equatorLengthKm: number,
  centerLat: number,
): ScaleBar | null {
  if (!Number.isFinite(zoomPxPerDeg) || zoomPxPerDeg <= 0) return null;
  if (!Number.isFinite(equatorLengthKm) || equatorLengthKm <= 0) return null;
  if (!Number.isFinite(centerLat)) return null;
  const metresPerDegree = (equatorLengthKm * 1000) / 360;
  const metresPerPixel = metresPerDegree / zoomPxPerDeg;
  if (!Number.isFinite(metresPerPixel) || metresPerPixel <= 0) return null;

  const ratio = Math.cos((centerLat * Math.PI) / 180);
  const horizontal = ratio >= MIN_HORIZONTAL_RATIO;
  const longerMetresPerPixel = horizontal ? metresPerPixel * ratio : metresPerPixel;

  // 目安の長さに収まるきりのよい距離を、上から順に探す。
  const roughMetres = longerMetresPerPixel * SCALE_BAR_MAX_PX;
  const magnitude = Math.pow(10, Math.floor(Math.log10(roughMetres)));
  for (let m = magnitude * 10; m >= 1e-6; m /= 10) {
    for (let i = LADDER.length - 1; i >= 0; i -= 1) {
      const metres = (LADDER[i] as number) * m;
      const pixels = metres / longerMetresPerPixel;
      if (pixels <= SCALE_BAR_MAX_PX && pixels >= SCALE_BAR_MIN_PX) {
        return {
          width: horizontal ? pixels : null,
          height: metres / metresPerPixel,
          metres,
          label: formatDistance(metres),
        };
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
  // 1 未満を小数第 2 位で丸めると、極端に小さい惑星で拡大したときに「0 m」になる。上位 2 桁を残す。
  const rounded = value < 1 ? Number(value.toPrecision(2)) : Math.round(value * 100) / 100;
  const [int, frac] = String(rounded).split('.');
  const grouped = (int ?? '0').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return frac === undefined ? grouped : `${grouped}.${frac}`;
}
