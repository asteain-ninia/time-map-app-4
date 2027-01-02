// 経緯線の間隔・位置・強調・ラベル。描画は描画側が行う。

import { wrapLonDeg } from '../geo/longitude';

/** 選べる間隔（度）。画面の選択肢は、この並びのまま出す。 */
export const GRID_SPACINGS_DEG = [0.1, 0.5, 1, 5, 10, 15, 30] as const;

export type GridSpacingDeg = (typeof GRID_SPACINGS_DEG)[number];

/** グリッド間隔の既定値（仕様書 FR-13、既定 10°）。 */
export const DEFAULT_GRID_SPACING_DEG: GridSpacingDeg = 10;

/** `spacing` が許可されたグリッド間隔のいずれかであれば真を返す。 */
export function isGridSpacing(spacing: number): spacing is GridSpacingDeg {
  return (GRID_SPACINGS_DEG as readonly number[]).includes(spacing);
}

/** 選択可能な間隔ならそのまま、それ以外は既定の間隔を返す。近い値には丸めない。 */
export function coerceGridSpacing(spacing: number): GridSpacingDeg {
  return isGridSpacing(spacing) ? spacing : DEFAULT_GRID_SPACING_DEG;
}

/** 強調する経緯線。赤道・本初子午線・日付変更線。 */
export const GRID_EMPHASIS = {
  None: 'none',
  Equator: 'equator',
  PrimeMeridian: 'primeMeridian',
  Antimeridian: 'antimeridian',
} as const;

export type GridEmphasis = (typeof GRID_EMPHASIS)[keyof typeof GRID_EMPHASIS];

/** 座標が強調表示の対象の線上にあるとみなす許容誤差（度）。 */
const EMPHASIS_EPSILON = 1e-9;

/** 緯線を強調するか。線とラベルの両方がこれを使う。 */
export function latitudeEmphasis(lat: number): GridEmphasis {
  return Math.abs(lat) <= EMPHASIS_EPSILON ? GRID_EMPHASIS.Equator : GRID_EMPHASIS.None;
}

/** 経線を強調するか。`lon` は連続した経度でよい。線とラベルの両方がこれを使う。 */
export function longitudeEmphasis(lon: number): GridEmphasis {
  const rep = wrapLonDeg(lon);
  if (Math.abs(rep) <= EMPHASIS_EPSILON) return GRID_EMPHASIS.PrimeMeridian;
  // `wrapLonDeg` は +180 度を −180 度にする。
  if (Math.abs(rep + 180) <= EMPHASIS_EPSILON) return GRID_EMPHASIS.Antimeridian;
  return GRID_EMPHASIS.None;
}

/** 経緯線の列挙に使う緯度の範囲（±90° に制限、両端を含む）。 */
export const LAT_MIN_DEG = -90;
export const LAT_MAX_DEG = 90;

/**
 * {@link graticuleLongitudes} が 1 回に返す経線の数の上限。超えるときは、途中で切らずに
 * 1 本も返さない。
 *
 * 上限が無いと、地図を大きく縮小したときに巨大な配列ができる。経度が 2^53 ほどになると、
 * 間隔を足しても値が変わらず、ループが終わらない。
 */
export const MAX_GRATICULE_MERIDIANS = 1000;

/** 緯線を引く緯度（度）。−90 から +90 までの、`spacing` の倍数。 */
export function graticuleLatitudes(spacing: GridSpacingDeg): number[] {
  const out: number[] = [];
  const first = Math.ceil(LAT_MIN_DEG / spacing) * spacing;
  for (let lat = first; lat <= LAT_MAX_DEG + EMPHASIS_EPSILON; lat += spacing) {
    out.push(lat);
  }
  return out;
}

/**
 * 範囲 [lonWest, lonEast] の中で経線を引く、連続した経度（度）。±180 度を超えても、
 * そのまま数える。範囲が正しくないか、数が {@link MAX_GRATICULE_MERIDIANS} を超えるときは空を
 * 返す。
 */
export function graticuleLongitudes(
  lonWest: number,
  lonEast: number,
  spacing: GridSpacingDeg,
): number[] {
  if (
    !Number.isFinite(lonWest) ||
    !Number.isFinite(lonEast) ||
    lonEast < lonWest
  ) {
    return [];
  }
  const first = Math.ceil(lonWest / spacing) * spacing;
  // ループの前に式で数える。
  const count = Math.floor((lonEast + EMPHASIS_EPSILON - first) / spacing) + 1;
  if (!Number.isFinite(count) || count <= 0) return [];
  if (count > MAX_GRATICULE_MERIDIANS) return [];
  const out: number[] = [];
  for (let i = 0; i < count; i += 1) {
    out.push(first + i * spacing);
  }
  return out;
}

/**
 * 足し算の誤差（`0.30000000000000004` など）がラベルに出ないよう、いちばん細かい間隔（0.1 度）に
 * 丸める。
 */
function roundToGridDeg(deg: number): number {
  return Math.round(deg * 10) / 10;
}

/** 度の大きさを書く。末尾の `.0` は付けない。 */
function formatDegMagnitude(absDeg: number): string {
  const s = absDeg.toFixed(1);
  return s.endsWith('.0') ? s.slice(0, -2) : s;
}

/** 緯線のラベル（例: "10°N"、"30°S"、"0°"）。 */
export function formatLatitudeLabel(lat: number): string {
  const r = roundToGridDeg(lat);
  if (r === 0) return '0°';
  const hemi = r > 0 ? 'N' : 'S';
  return `${formatDegMagnitude(Math.abs(r))}°${hemi}`;
}

/**
 * 経線のラベル（例: "170°W"、"0°"）。`lon` は連続した経度でよい。日付変更線は東西を付けずに "180
 * °" と書く。
 */
export function formatLongitudeLabel(lon: number): string {
  const rep = roundToGridDeg(wrapLonDeg(lon));
  if (rep === 0) return '0°';
  if (rep === -180 || rep === 180) return '180°';
  const hemi = rep > 0 ? 'E' : 'W';
  return `${formatDegMagnitude(Math.abs(rep))}°${hemi}`;
}
