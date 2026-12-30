// 測量モードの緯度・経度の書き方。十進と度分秒の 2 つ。経度は [-180, 180) に収めてから書く。
// 有限でない値には、例外を投げずに代わりの文字列を返す。

import type { WorldCoordinate } from '../coordinate';
import { wrapLonDeg } from '../geo/longitude';
import { SURVEY_COMPASS_WORDS } from './messages';

/** 十進形式で使う小数点以下の桁数。6 桁は赤道付近で約 0.1 m に相当する。 */
export const DECIMAL_PLACES = 6;

/** 有限でない（不正な）座標値の代わりに表示する文字列。 */
export const INVALID_VALUE_TEXT = '—';

/** 4 半球を表す日本語の方位語。 */
export const COMPASS = {
  north: SURVEY_COMPASS_WORDS.north,
  south: SURVEY_COMPASS_WORDS.south,
  east: SURVEY_COMPASS_WORDS.east,
  west: SURVEY_COMPASS_WORDS.west,
} as const;

/**
 * 日付変更線の経度。東経でも西経でもないので、方位の語を付けずに数値だけを書く。経度
 * 0 度も同じだが、東経とする。
 */
export const DATE_LINE_DEG = 180;

/**
 * 日付変更線かどうかは、表示する桁数へ丸めた後の値で見る。179.9999999 度は「180.000000」と
 * 表示されるので、丸める前の値で見ると「東経」が付いてしまう。
 */
const DATE_LINE_DECIMAL_TEXT = DATE_LINE_DEG.toFixed(DECIMAL_PLACES);

/** 経度を [-180, 180) に収める。+180 は −180 になる。 */
export function representativeLon(lon: number): number {
  return wrapLonDeg(lon);
}

/** 十進の緯度（例: `北緯 35.689400°`）。0 度は北緯とする。 */
export function formatLatDecimal(lat: number): string {
  if (!Number.isFinite(lat)) {
    return INVALID_VALUE_TEXT;
  }
  const word = lat < 0 ? COMPASS.south : COMPASS.north;
  return `${word} ${Math.abs(lat).toFixed(DECIMAL_PLACES)}°`;
}

/** 十進の経度（例: `東経 139.750000°`）。0 度は東経とし、日付変更線には方位の語を付けない。 */
export function formatLonDecimal(lon: number): string {
  if (!Number.isFinite(lon)) {
    return INVALID_VALUE_TEXT;
  }
  const norm = representativeLon(lon);
  const magnitude = Math.abs(norm).toFixed(DECIMAL_PLACES);
  if (magnitude === DATE_LINE_DECIMAL_TEXT) {
    return `${magnitude}°`;
  }
  const word = norm < 0 ? COMPASS.west : COMPASS.east;
  return `${word} ${magnitude}°`;
}

/** 非負の角度を度、分、秒に分解した値。 */
export interface DmsParts {
  readonly degrees: number;
  readonly minutes: number;
  /** {@link DMS_SECOND_PLACES} 桁に丸めた秒。0 以上 60 未満。 */
  readonly seconds: number;
}

/** 度分秒形式の秒に保持する小数点以下の桁数。 */
export const DMS_SECOND_PLACES = 2;

/**
 * 0 以上の角度を度・分・秒に分ける。丸めた秒が 60 になれば分へ、分が 60 になれば度へ繰り上げる。
 * 繰り上げないと `59′60.00″` と表示される。
 */
export function toDmsParts(magnitudeDeg: number): DmsParts {
  const totalSeconds = magnitudeDeg * 3600;
  const factor = 10 ** DMS_SECOND_PLACES;
  // 繰り上げは表示する値で決めるので、先に丸める。
  let roundedSeconds = Math.round(totalSeconds * factor) / factor;
  let degrees = Math.floor(roundedSeconds / 3600);
  roundedSeconds -= degrees * 3600;
  let minutes = Math.floor(roundedSeconds / 60);
  let seconds = roundedSeconds - minutes * 60;
  // 浮動小数点の丸め誤差で値がちょうど 60 になった場合に備えた繰り上げ処理。
  if (seconds >= 60) {
    seconds -= 60;
    minutes += 1;
  }
  if (minutes >= 60) {
    minutes -= 60;
    degrees += 1;
  }
  return { degrees, minutes, seconds };
}

function formatDmsBody(parts: DmsParts): string {
  const sec = parts.seconds.toFixed(DMS_SECOND_PLACES);
  return `${parts.degrees}°${parts.minutes}′${sec}″`;
}

/** 度分秒の緯度（例: `北緯 35°41′21.84″`）。 */
export function formatLatDms(lat: number): string {
  if (!Number.isFinite(lat)) {
    return INVALID_VALUE_TEXT;
  }
  const word = lat < 0 ? COMPASS.south : COMPASS.north;
  return `${word} ${formatDmsBody(toDmsParts(Math.abs(lat)))}`;
}

/** 度分秒の経度（例: `東経 139°45′00.00″`）。日付変更線には方位の語を付けない。 */
export function formatLonDms(lon: number): string {
  if (!Number.isFinite(lon)) {
    return INVALID_VALUE_TEXT;
  }
  const norm = representativeLon(lon);
  const parts = toDmsParts(Math.abs(norm));
  const body = formatDmsBody(parts);
  // 収めた値は 180 を超えないので、度が 180 になるのは、表示がちょうど
  // 180°0′0.00″ のときだけである。
  if (parts.degrees === DATE_LINE_DEG) {
    return body;
  }
  const word = norm < 0 ? COMPASS.west : COMPASS.east;
  return `${word} ${body}`;
}

/** 1 つの座標に対する 2 つの表示形式。FR-16 では度分秒と十進の両方を表示する。 */
export interface CoordinateDisplay {
  /** 度分秒形式の緯度（例: `北緯 35°41′21.84″`）。 */
  readonly latDms: string;
  /** 度分秒形式の経度（例: `東経 139°45′00.00″`）。 */
  readonly lonDms: string;
  /** 十進形式の緯度（例: `北緯 35.689400°`）。 */
  readonly latDecimal: string;
  /** 十進形式の経度（例: `東経 139.750000°`）。 */
  readonly lonDecimal: string;
}

/** 押した点の緯度・経度を、度分秒と十進の両方で書く。 */
export function formatCoordinate(coord: WorldCoordinate): CoordinateDisplay {
  return {
    latDms: formatLatDms(coord.lat),
    lonDms: formatLonDms(coord.lon),
    latDecimal: formatLatDecimal(coord.lat),
    lonDecimal: formatLonDecimal(coord.lon),
  };
}
