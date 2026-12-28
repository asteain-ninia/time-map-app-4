// 緯度・経度の経緯線グリッドモデル（U18 / FR-13）。ドメイン層の純粋なモジュールであり、
// フレームワークに依存しない。
//
// 範囲（仕様書 §緯線・経線グリッド FR-13）:
// - 選択可能な間隔（5 / 10 / 15 / 30°、既定値は 10°）の定義。
// - 赤道（緯度 0°）、本初子午線（経度 0°）、日付変更線（±180°）の単一の強調判定。
//   線の描画とラベルの描画の両方がこの判定を共有し、両者の食い違いを防ぐ（教訓 5.29 / §4 単一の真実
//   源、受け入れ基準 8）。
// - 表示領域の範囲を覆うグリッドの緯度・経度の列挙。描画層がこれを線とラベルの描画要素に変換する。
// - U05 の経度正規化を使ったラベル文字列の整形。日付変更線をまたいでも経線ラベルに正しい値が
//   表示されるようにする（R3、受け入れ基準 13）。
//
// このモジュールが扱わないこと（仕様書 §やらないこと）:
// - 描画（Canvas 操作）。描画層がここで返す純粋な値を利用する。
// - 世界座標と画面座標の変換、複製の周回数の計算、画面上で一定のフォントサイズの維持。
//   これらは U17 / FR-17 の責務であり、描画層が適用する。
//   このモジュールは世界座標と文字列だけを返す。
// - ±360° の折り返し計算の再実装。経度ラベルは U05 の `wrapLonDeg` を通す（単一の真実源、R3）。

import { wrapLonDeg } from '../geo/longitude';

/**
 * 選択可能なグリッド間隔を度数で定義する定数（仕様書 FR-13、改訂 HB3-23: 0.1 / 0.5 / 1 / 5 / 10 /
 * 15 / 30°、既定値は 10°）。HB3-23 で細部作業向けの細かい間隔（1° / 0.5° / 0.1°）が追加された。
 * 0.1° 間隔では 1° 未満の小数付きラベルを描画する（`formatLongitudeLabel` / `formatLatitudeLabel`
 * が小数に対応する）。また、1 フレームあたりの本数は {@link MAX_GRATICULE_MERIDIANS} で
 * 制限されるため、広く縮小した状態で 0.1° を選んでも大量の経線は描画せず非表示にする。
 * UI の `<select>` で細かい値から粗い値へ並ぶよう昇順にしている。
 * 選択肢の集合をリテラルで散らさず定数にまとめ、UI の `<select>` と検証処理で同じ配列を共有するため
 * 凍結している（教訓 5.19）。
 */
export const GRID_SPACINGS_DEG = [0.1, 0.5, 1, 5, 10, 15, 30] as const;

export type GridSpacingDeg = (typeof GRID_SPACINGS_DEG)[number];

/** グリッド間隔の既定値（仕様書 FR-13、既定 10°）。 */
export const DEFAULT_GRID_SPACING_DEG: GridSpacingDeg = 10;

/** `spacing` が許可されたグリッド間隔のいずれかであれば真を返す。 */
export function isGridSpacing(spacing: number): spacing is GridSpacingDeg {
  return (GRID_SPACINGS_DEG as readonly number[]).includes(spacing);
}

/**
 * 任意の `spacing` を許可された間隔にする。許可された値ならそのまま返し、それ以外は既定の 10° を
 * 返す（近い値への丸めはしない）。有効な間隔の規則をこの関数に集約し、一覧外の設定値から一覧外の間隔が
 * 生じないようにする（教訓 5.18: 不正な値はそのまま保持せず、名前付きの既定値にする）。
 */
export function coerceGridSpacing(spacing: number): GridSpacingDeg {
  return isGridSpacing(spacing) ? spacing : DEFAULT_GRID_SPACING_DEG;
}

// --- 強調判定（単一の真実源、線とラベルで共有） -----------------------------

/**
 * 強調表示する経緯線（仕様書 FR-13 強調表示）。赤道（緯度 0°）、本初子午線（経度 0°）、
 * 日付変更線（±180°）を表す。呼び出し側がマジックナンバーではなく値で分岐できるよう、
 * 判別子として定義する。
 */
export const GRID_EMPHASIS = {
  None: 'none',
  Equator: 'equator',
  PrimeMeridian: 'primeMeridian',
  Antimeridian: 'antimeridian',
} as const;

export type GridEmphasis = (typeof GRID_EMPHASIS)[keyof typeof GRID_EMPHASIS];

/** 座標が強調表示の対象の線上にあるとみなす許容誤差（度）。 */
const EMPHASIS_EPSILON = 1e-9;

/**
 * 緯線に対する単一の強調判定関数（仕様書 受け入れ基準 8: 単一の判定関数）。
 * 緯度 0°（許容誤差内）であれば `Equator`、それ以外は `None` を返す。
 * 線の描画とラベルの描画の両方がこの関数を呼び出し、`lat === 0` を別々に判定しない（教訓 5.29: 派生
 * 形状は単一の判定で全経路を動かす）。
 */
export function latitudeEmphasis(lat: number): GridEmphasis {
  return Math.abs(lat) <= EMPHASIS_EPSILON ? GRID_EMPHASIS.Equator : GRID_EMPHASIS.None;
}

/**
 * 経線に対する単一の強調判定関数。入力は連続した経度でもよい。
 * 先に U05 の `wrapLonDeg` で範囲 [-180, 180) に収めるため、+360° の複製位置に描かれた
 * 経線であっても日付変更線をまたいで本初子午線・日付変更線として認識される（R3、受け入れ基準 13）。
 * `wrapLonDeg` は +180° を −180° に写像するため、日付変更線は単一の代表値 −180° で判定する。
 */
export function longitudeEmphasis(lon: number): GridEmphasis {
  const rep = wrapLonDeg(lon);
  if (Math.abs(rep) <= EMPHASIS_EPSILON) return GRID_EMPHASIS.PrimeMeridian;
  // `wrapLonDeg` は +180° を −180° に収めるため、日付変更線は −180° で判定する。
  if (Math.abs(rep + 180) <= EMPHASIS_EPSILON) return GRID_EMPHASIS.Antimeridian;
  return GRID_EMPHASIS.None;
}

// --- 経緯線の列挙 -----------------------------------------------------------

/** 経緯線の列挙に使う緯度の範囲（±90° に制限、両端を含む）。 */
export const LAT_MIN_DEG = -90;
export const LAT_MAX_DEG = 90;

/**
 * {@link graticuleLongitudes} が 1 フレームで列挙する経線数の上限（H1 安全性 / 病的入力）。
 *
 * 単純な `lon += spacing` のループには、次の 2 つの問題がある。
 * - 有限だが極端に広い表示領域（大きく縮小した状態で広く横移動した場合など）では、
 *   `(east - west) / spacing` が有限でも巨大な値になり、毎フレーム上限のない配列を確保してしまう。
 * - 有限だが極端に大きい経度（`|lon|` が約 2^53 以上、たとえばカメラが制限しない
 *   `centerLon = 1e15`）では、最小単位の増分（ULP）が `spacing` を超えて `lon += spacing` が
 *   何もしない操作になり、ループが終了せずフレームが停止する。
 *
 * `vtransform.wrapTurnsForLonSpan/ForViewport` では、周回数のループを `Number.isSafeInteger` と
 * `MAX_WRAP_REPLICAS` で保護している。この定数は、保護が無かった経線ループに対する同様の
 * 上限である。上限を超えるフレームでは、途中で切らずに経線を 1 本も列挙しない。
 * 上限に収まる経度の幅は間隔で変わり、5° なら約 14 周分、最も細かい 0.1° なら約 100° 分である。
 */
export const MAX_GRATICULE_MERIDIANS = 1000;

/**
 * `spacing` 間隔で緯線を描く緯度（度）を返す。世界全体の [-90, +90] の範囲（両端を含む）にある
 * `spacing` の倍数をすべて列挙する。許可された間隔はすべて 90 を割り切るため、
 * 常に 0°（赤道）を含む。純粋関数で、昇順の配列を返す。結果は有限かつ上限あり（180 / spacing + 1 本
 * 以下）で、表示帯に絞り込む描画層の視野外クリッピングを満たす。
 */
export function graticuleLatitudes(spacing: GridSpacingDeg): number[] {
  const out: number[] = [];
  // `LAT_MIN_DEG` 以上で最初の `spacing` の倍数から始め、`LAT_MAX_DEG` 以下で最後の倍数まで
  // 列挙する。
  const first = Math.ceil(LAT_MIN_DEG / spacing) * spacing;
  for (let lat = first; lat <= LAT_MAX_DEG + EMPHASIS_EPSILON; lat += spacing) {
    out.push(lat);
  }
  return out;
}

/**
 * 表示領域の経度範囲 [lonWest, lonEast]（両端を含む）内で、全世界の `spacing` の倍数に沿って経線を
 * 描く連続した経度（度）を返す。範囲は連続した経度の空間にあるため（FR-07 無限横スクロール）、
 * 独自の ±360° 計算は行わずに ±180° を超えて倍数を列挙し、各ラベルは後で
 * {@link formatLongitudeLabel} によって正規化する。純粋関数で、昇順の配列を返す。
 * 不正な範囲（west > east または非有限値）では `[]` を返す。
 *
 * 安全性（H1）: 列挙数は {@link MAX_GRATICULE_MERIDIANS} で制限する。
 * 有限だが極端に広い範囲（大きく縮小した広い横移動）や、有限だが極端に大きい経度（`|lon|` が約 2^53
 * 以上で `lon += spacing` が進まなくなりループが停止する状態）をそのまま処理すると、
 * フレームが破綻するためである。本数は閉じた数式で計算するため、この検査自体が極端な範囲を
 * 走査することはない。上限を超える場合は停止やメモリ不足を避けるため `[]`（このフレームでは経線を
 * 描かない）を返す。これは非有限値の場合と同じ「不正なフレームでは余分な描画をしない」という
 * 方針である（教訓 5.18）。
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
  // ループの前に経線数の上限を検査する。これにより、上限のない配列確保（極端に広い有限範囲）と、
  // 終了しないループ（`lon += spacing` が浮動小数点上は何もしない操作になる巨大な `|lon|`）の両方を
  // 防ぐ。`count` は閉じた数式で求めるため、この検査自体は極端な範囲を走査しない。
  const count = Math.floor((lonEast + EMPHASIS_EPSILON - first) / spacing) + 1;
  if (!Number.isFinite(count) || count <= 0) return [];
  if (count > MAX_GRATICULE_MERIDIANS) return [];
  const out: number[] = [];
  for (let i = 0; i < count; i += 1) {
    out.push(first + i * spacing);
  }
  return out;
}

// --- ラベル文字列（U05 で正規化、受け入れ基準 13） --------------------------

/**
 * ループ内の浮動小数点誤差（`lat += spacing` による `0.30000000000000004` など）がラベルに
 * 出ないよう、最も細かいグリッド解像度（0.1°、HB3-23）に丸める。整数度の間隔は値が変わらない。
 */
function roundToGridDeg(deg: number): number {
  return Math.round(deg * 10) / 10;
}

/**
 * 絶対値の度数を整形する。末尾の `.0` は除き、整数度は "10"、小数は小数点以下 1 桁の "0.1" や "10.5
 * " のように表示する（HB3-23）。
 */
function formatDegMagnitude(absDeg: number): string {
  const s = absDeg.toFixed(1);
  return s.endsWith('.0') ? s.slice(0, -2) : s;
}

/**
 * 緯線のラベルを整形する（例: "10°N"、"30°S"、"0°"、0.1° 間隔では "0.1°N"）。
 * 緯度には周期性がないため折り返さない（FR-05）。赤道は "0°" とし、それ以外は N/S を付ける。
 * HB3-23 により、1° 未満の間隔では小数点以下 1 桁を残す。
 */
export function formatLatitudeLabel(lat: number): string {
  const r = roundToGridDeg(lat);
  if (r === 0) return '0°';
  const hemi = r > 0 ? 'N' : 'S';
  return `${formatDegMagnitude(Math.abs(r))}°${hemi}`;
}

/**
 * 連続した経度から経線のラベルを整形する。先に U05 の `wrapLonDeg` で範囲 [-180, 180) に収める
 * （単一の真実源、R3）。そのため +1 周分の複製位置に描かれた経線（例: 連続した経度で 190°）も、
 * 190° ではなく正しい値（170°W）で表示される（受け入れ基準 13）。表記は次のとおり。
 * - 0° は "0°"
 * - +180° / −180° は "180°"（日付変更線は東西を付けず 1 通りの表記にする）
 * - 東経は "…°E"、西経は "…°W"
 */
export function formatLongitudeLabel(lon: number): string {
  const rep = roundToGridDeg(wrapLonDeg(lon));
  if (rep === 0) return '0°';
  // `wrapLonDeg` は日付変更線を −180° として返すため、東西を付けず "180°" と表示する。
  if (rep === -180 || rep === 180) return '180°';
  const hemi = rep > 0 ? 'E' : 'W';
  return `${formatDegMagnitude(Math.abs(rep))}°${hemi}`;
}
