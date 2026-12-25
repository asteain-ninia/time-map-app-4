// 測量モードにおける緯度・経度の表示整形である（U37、FR-16）。
//
// 副作用、グローバル変数、時計に依存しない純粋なドメインロジックである。
// 連続した経度を含む世界座標を、FR-16 が要求する 2 つの表示形式（十進と度分秒）に変換し、
// 日本語の方位語（北緯、南緯、東経、西経）を付ける（FR-115）。
//
// 日付変更線をまたぐ経度を範囲 [-180, 180) に収める処理は単一の真実源とする（教訓 §4 / §5.30）。
// 経度は連続した値であり、無限スクロール時のクリックによって +360k の周回を含むことがある（U03 /
// 技術方針 R3）。整形前に U04 の `wrapLonDeg` で範囲 [-180, 180) に収める。
// ここでは ±360° の折り返し計算を再実装しない。緯度には周期性がなく（FR-05）、値をそのまま通す。
// 経度の周期性を緯度に持ち込まないためである（過剰共有の戒め）。
//
// 不正な入力の扱い（仕様 §4.6）に従い、有限でない座標が渡された場合は例外を投げず、
// 代わりの文字列を返す。これにより、UI に壊れた数値表示が出ないようにする（FR-117）。

import type { WorldCoordinate } from '../coordinate';
import { wrapLonDeg } from '../geo/longitude';
import { SURVEY_COMPASS_WORDS } from './messages';

/** 十進形式で使う小数点以下の桁数。6 桁は赤道付近で約 0.1 m に相当する。 */
export const DECIMAL_PLACES = 6;

/** 有限でない（不正な）座標値の代わりに表示する文字列（FR-117）。 */
export const INVALID_VALUE_TEXT = '—';

// --- 方位語（FR-115 日本語 UI） ---------------------------------------------

/** 4 半球を表す日本語の方位語。 */
export const COMPASS = {
  north: SURVEY_COMPASS_WORDS.north,
  south: SURVEY_COMPASS_WORDS.south,
  east: SURVEY_COMPASS_WORDS.east,
  west: SURVEY_COMPASS_WORDS.west,
} as const;

/**
 * 日付変更線の経度（絶対値）。ここは東経でも西経でもない。
 *
 * 経度 180 度は東半球と西半球の境界そのものであり、東西のどちらの語を付けても誤りになる。
 * 以前は実機の状態行に「西経 180.000000°」と表示されていた。
 * `representativeLon` が +180 を -180 に収めるため、符号だけを見て「西」と判定していたからである。
 * 値がちょうど 180 度のときは方位語を付けず、数値だけを表示する。
 *
 * 0 度（本初子午線）は従来どおり `東経 0.000000°` のままにする。
 * 0 も厳密にはどちらでもないが、「正の側の語を当てる」という既存の取り決め（下の各整形関数の説明を
 * 参照）があり、その変更は今回の範囲外である。ここで修正するのは、表示されている数値が 180 なのに
 * 東西の方位語が付く問題だけである。
 */
export const DATE_LINE_DEG = 180;

/**
 * 日付変更線かどうかは、画面に表示する桁数へ丸めた後の値で判定する。
 * 179.9999999° のように、丸めると 180.000000 と表示されるのに方位が東と判定される食い違いを
 * 防ぐためである。
 */
const DATE_LINE_DECIMAL_TEXT = DATE_LINE_DEG.toFixed(DECIMAL_PLACES);

// --- 代表値への正規化（単一の真実源: U04 wrapLonDeg） -----------------------

/**
 * クリック位置の連続した経度を表示用に範囲 [-180, 180) に収める。処理は U04 に委譲する。
 * 境界の規約（+180 -> -180）を単一の真実源に保つためである。緯度は変更しない。
 */
export function representativeLon(lon: number): number {
  return wrapLonDeg(lon);
}

// --- 十進形式 ---------------------------------------------------------------

/**
 * 十進形式の緯度文字列（例: `北緯 35.689400°`）を返す。桁数は {@link DECIMAL_PLACES} に固定し、
 * 方位語は符号で決める。ちょうど 0 は北（正の側）として扱う。
 * 実行ごとに赤道の表示が切り替わらないようにするための安定した規約である。
 */
export function formatLatDecimal(lat: number): string {
  if (!Number.isFinite(lat)) {
    return INVALID_VALUE_TEXT;
  }
  const word = lat < 0 ? COMPASS.south : COMPASS.north;
  return `${word} ${Math.abs(lat).toFixed(DECIMAL_PLACES)}°`;
}

/**
 * 十進形式の経度文字列（例: `東経 139.750000°`）を返す。
 * まず `representativeLon` で範囲 [-180, 180) に収める。
 * ちょうど 0 は同じ規約で東（正の側）として扱う。日付変更線（±180°、{@link DATE_LINE_DEG} を
 * 参照）には方位語を付けず、`180.000000°` のように表示する。
 */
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

// --- 度分秒形式 -------------------------------------------------------------

/** 非負の角度を度、分、秒に分解した値。 */
export interface DmsParts {
  readonly degrees: number;
  readonly minutes: number;
  /** {@link DMS_SECOND_PLACES} 桁に丸めた秒。常に [0, 60) の範囲に収まる。 */
  readonly seconds: number;
}

/** 度分秒形式の秒に保持する小数点以下の桁数。 */
export const DMS_SECOND_PLACES = 2;

/**
 * 非負の十進の角度を度、分、秒に分解する。丸めによる繰り上がりを正しく処理する。
 * 丸めた秒が 60 に達したら分に繰り上げ、分が 60 に達したら度に繰り上げる。
 * この処理が無いと、35.999999° のような境界で次の整数度にならず、`59′60.00″` と表示されてしまう
 * （仕様 §4.4 分秒の繰り上がり）。
 */
export function toDmsParts(magnitudeDeg: number): DmsParts {
  const totalSeconds = magnitudeDeg * 3600;
  const factor = 10 ** DMS_SECOND_PLACES;
  // 先に表示用の秒の桁数へ丸めてから繰り上げを行う。利用者に実際に表示される値に基づいて繰り上げを
  // 計算するためである。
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

/**
 * 度分秒形式の緯度文字列（例: `北緯 35°41′21.84″`）を返す。
 * 方位語は符号で決め、絶対値は丸めの繰り上がりを考慮して分解する。
 */
export function formatLatDms(lat: number): string {
  if (!Number.isFinite(lat)) {
    return INVALID_VALUE_TEXT;
  }
  const word = lat < 0 ? COMPASS.south : COMPASS.north;
  return `${word} ${formatDmsBody(toDmsParts(Math.abs(lat)))}`;
}

/**
 * 度分秒形式の経度文字列（例: `東経 139°45′00.00″`）を返す。
 * まず範囲 [-180, 180) に収め、収めた後の符号で方位語を決める。
 * 日付変更線（±180°）には方位語を付けない。十進形式と同じ規則にして、2 行の表示が食い
 * 違わないようにしている。
 */
export function formatLonDms(lon: number): string {
  if (!Number.isFinite(lon)) {
    return INVALID_VALUE_TEXT;
  }
  const norm = representativeLon(lon);
  const parts = toDmsParts(Math.abs(norm));
  const body = formatDmsBody(parts);
  // |norm| は 180 を超えないため、degrees が 180 になるのは「表示上ちょうど 180°0′0.00
  // ″」のときだけである。丸めの繰り上がりで到達した場合も含む。
  if (parts.degrees === DATE_LINE_DEG) {
    return body;
  }
  const word = norm < 0 ? COMPASS.west : COMPASS.east;
  return `${word} ${body}`;
}

// --- 座標表示の組み合わせ ---------------------------------------------------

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

/**
 * クリックされた座標について、度分秒と十進の両方の表示文字列を作成する（FR-16）。
 * 経度は各整形関数の内部で範囲 [-180, 180) に収め、緯度はそのまま通す。
 * 不正な（有限でない）入力では例外を投げず、代わりの文字列を返す（FR-117）。
 */
export function formatCoordinate(coord: WorldCoordinate): CoordinateDisplay {
  return {
    latDms: formatLatDms(coord.lat),
    lonDms: formatLonDms(coord.lon),
    latDecimal: formatLatDecimal(coord.lat),
    lonDecimal: formatLonDecimal(coord.lon),
  };
}
