// 測量（座標の読み取り）で使う利用者向けの文言（FR-115）。文言の表である（開発ガイド §5.99）。
// 他のモジュールを読み込まない。

/** 緯度・経度の方位語。`coords-format.ts` の `COMPASS` が参照する。 */
export const SURVEY_COMPASS_WORDS = {
  north: '北緯',
  south: '南緯',
  east: '東経',
  west: '西経',
} as const;
