// 地図の中心の経度の移動と表示。中心の経度は連続した値で扱い、[-180, 180) に収めるのは
// 表示のときだけにする。

import { wrapLonDeg } from '../geo/longitude';

/** スライダー 1 目盛りで動く、画面上の幅（ピクセル）。 */
export const SHIFT_PX_PER_UNIT = 100;

/**
 * スライダーの操作量を、経度の移動量（度）に直す。拡大していても、画面の上で動く幅は同じになる。
 * `zoom` は 1 度あたりのピクセル数。倍率を掛けるのはここだけなので、呼び出し側では掛けない。
 * 倍率が 0 以下か、値が有限でなければ 0 を返す。
 */
export function shiftToLonDelta(shift: number, zoom: number): number {
  if (!Number.isFinite(zoom) || zoom <= 0 || !Number.isFinite(shift)) {
    return 0;
  }
  return (shift * SHIFT_PX_PER_UNIT) / zoom;
}

/** 中心の経度にスライダーの操作量を足し、連続した経度を返す。 */
export function applyLongitudeShift(
  centerLon: number,
  shift: number,
  zoom: number,
): number {
  return centerLon + shiftToLonDelta(shift, zoom);
}

/** 中心の経度の選択肢。 */
export const CENTER_LON_PRESET = {
  /** 本初子午線を中心とする表示（中心経度 0°）。 */
  PrimeMeridian: 'primeMeridian',
  /** 太平洋を中心とする表示（中心経度 180°）。 */
  Pacific: 'pacific',
} as const;

export type CenterLonPreset =
  (typeof CENTER_LON_PRESET)[keyof typeof CENTER_LON_PRESET];

/** 各プリセットに対応する中心経度（度）。 */
export const CENTER_LON_PRESET_VALUE: Readonly<Record<CenterLonPreset, number>> = {
  [CENTER_LON_PRESET.PrimeMeridian]: 0,
  [CENTER_LON_PRESET.Pacific]: 180,
};

/** 選択肢の中心の経度。 */
export function centerLonForPreset(preset: CenterLonPreset): number {
  return CENTER_LON_PRESET_VALUE[preset];
}

/**
 * 入力された中心の経度を読む。[-180, 180) に収めて返す（"190" は西経 170 度）。空か、
 * 数でなければ `null`。
 */
export function parseAbsoluteCenterLon(raw: string): number | null {
  const trimmed = raw.trim();
  // `Number('')` が 0 を返すため、数値変換の前に空文字列を検査する。
  if (trimmed === '') return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value)) return null;
  return wrapLonDeg(value);
}

/** 表示に使う、[-180, 180) に収めた中心の経度。 */
export function representativeCenterLon(centerLon: number): number {
  return wrapLonDeg(centerLon);
}

/** 中心の経度を書く（例: "0°"、"170°E"、"180°"）。小数点以下 1 桁まで。 */
export function formatCenterLonDisplay(centerLon: number): string {
  const rep = representativeCenterLon(centerLon);
  const rounded = Math.round(rep * 10) / 10;
  if (rounded === 0) return '0°';
  if (rounded === -180 || rounded === 180) return '180°';
  const hemi = rounded > 0 ? 'E' : 'W';
  return `${Math.abs(rounded)}°${hemi}`;
}
