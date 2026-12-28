// 描画層の経緯線とベースマップの描画バッチ組み立て（U18 / FR-03 / FR-06 / FR-07 / FR-13 / FR-17）。
// U18 のドメイン層の経緯線モデルとカメラ・表示領域から、`MapRenderer` 用の宣言的な `DrawPrimitive`
// を生成する純粋関数群である（技術方針 2.4）。Canvas API は使わず、純粋な座標変換（vtransform）と
// U18 のドメインモデルのみを参照する（依存方向は render→domain）。
//
// 範囲:
// - ベースマップの描画要素の生成。背景として最初に描画するため最背面になる。
//   FR-06 に従い描画要素のみとし、当たり判定の対象にはしない。
//   レンダラーの hitTest は screenToWorld を経由して描画要素を参照しないため、
//   ベースマップが入力を奪うことはない（受け入れ基準 6）。
// - 経緯線の描画要素の生成。緯線は全幅に引き、経線は日付変更線をまたいで途切れないよう表示領域の
//   連続した範囲を覆う（FR-07）。赤道・本初子午線・日付変更線は U18 の単一の判定で強調する（線と
//   ラベルで共通、受け入れ基準 8）。
// - 画面上で一定のフォントサイズを保つラベルの生成（FR-13 / FR-17）。
//   フォントサイズ（px）は描画要素に画面座標の定数として持たせ、レンダラー側では拡大縮小しない。
//   これにより FR-17 と同じ仕組みを共有し、独自に計算し直さない。
//
// 日付変更線をまたぐ ±360° の周回複製はレンダラーの描画ループが行う（canvas2d-renderer が
// wrapTurnsForLonSpan を使用）。このモジュールは世界座標で 1 回分の経緯線とベースマップだけを
// 出力し、繰り返し配置はレンダラーに任せる（周回配置の定義を 1 か所に集約、教訓 §4）。
// ただし、日付変更線付近を大きく拡大したときに 1 周内でも見える経線をすべて描けるよう、
// 経線は表示領域の連続した全範囲にわたって列挙する。

import {
  type GridEmphasis,
  GRID_EMPHASIS,
  type GridSpacingDeg,
  type EquirectangularMeta,
  graticuleLatitudes,
  graticuleLongitudes,
  latitudeEmphasis,
  longitudeEmphasis,
  formatLatitudeLabel,
  formatLongitudeLabel,
  LAT_MIN_DEG,
  LAT_MAX_DEG,
} from '../domain/basemap/index';

import type { Camera, Viewport } from './camera';
import type {
  BaseMapPrimitive,
  DrawPrimitive,
  GridLinePrimitive,
  LabelPrimitive,
} from './map-renderer';
import { screenToWorld, worldToScreen } from './vtransform';

/**
 * 経緯線の見た目の設定（仕様 FR-13 の ON/OFF・間隔・色・不透明度と強調表示）。
 * `color` と `opacity` はプロジェクト設定の値（FR-109）で、間隔も同じ設定から取得する。
 * 強調線は通常の線より太く、不透明度 100% で描いて視覚的に区別する（受け入れ基準 8）。
 */
export interface GridStyle {
  readonly spacing: GridSpacingDeg;
  /** 通常の経緯線およびラベルの基本 CSS 色（FR-109 の gridColor）。 */
  readonly color: string;
  /** 通常の経緯線の不透明度（FR-109 の gridOpacity）。範囲は [0, 1]。 */
  readonly opacity: number;
  /** 通常の経緯線の線幅（CSS px、画面上で固定、FR-17）。 */
  readonly lineWidthPx: number;
  /** 強調線の線幅（CSS px、通常の線より太い、受け入れ基準 8）。 */
  readonly emphasisLineWidthPx: number;
  /** 強調線および強調ラベルの色（視覚的に区別できる色、受け入れ基準 8）。 */
  readonly emphasisColor: string;
  /**
   * 赤道・0 度・180 度の線を強調して描くかどうか（増分 8E / G-12。表示の設定から切り替える）。
   * 省略時は強調する（FR-13 の既定どおり）。偽の場合は、これら 3 本も通常の線およびラベルの色と
   * 太さで描く。どの線を強調対象とみなすかの判定（`latitudeEmphasis` / `longitudeEmphasis`）は
   * 変更しない。そのため、ラベルの間引きで 0°・180°・赤道のラベルを必ず残す規則もそのまま
   * 有効であり、見た目の強調だけを外す。
   */
  readonly emphasizeSpecialLines?: boolean;
  /** 画面上で一定のラベルフォントサイズ（px、FR-13 / FR-17、ズームに依存しない）。 */
  readonly labelFontPx: number;
}

/** 既定の経緯線スタイル。UI やストアが色・不透明度・間隔を上書きして使う。 */
export const DEFAULT_GRID_STYLE: GridStyle = {
  spacing: 10,
  color: '#888888',
  opacity: 0.5,
  lineWidthPx: 1,
  emphasisLineWidthPx: 2,
  emphasisColor: '#cc3333',
  labelFontPx: 11,
};

/**
 * CSS の 16 進カラーと不透明度を `rgba()` 文字列に変換する。
 * レンダラーの stroke と fill は単一の CSS 色文字列を受け取るため、FR-109 の不透明度をここで色に
 * 組み込む。変換を 1 か所にまとめ、経緯線とそのラベルが同じアルファ値を共有するようにする
 * （教訓 §4）。`#rrggbb` 以外の入力はそのまま返す。色の形式検証は境界側の役割であり、
 * これは検証関数ではなく表示用の補助関数である。
 */
export function withOpacity(color: string, opacity: number): string {
  const m = /^#([0-9a-fA-F]{6})$/.exec(color);
  if (m === null) return color;
  const hex = m[1]!;
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  const a = Math.min(1, Math.max(0, opacity));
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

// --- V1 判読性: ラベルの間引きと配置 ----------------------------------------
//
// 経緯線の線自体は細く密度が高くても読めるが、ラベルは高さ約 11px・幅約 35 CSS px の文字列である
// （例: "170°W"）。FR-11 の全体表示ズームでは 10° ごとの経線間隔が約 22 px しかないため、
// 全経線にラベルを付けると "180°0°170°W60°W…" のように連続して読めなくなる。
// これは偶然の重なりではなく、間隔が文字幅より狭いことによる構造的な問題である。
// ドメイン層は列挙と文字列生成だけを担当し描画密度には関与しないため、次の規則で描画層側で
// 解決する。
//
// - ラベルだけを画面上の最小間隔以上に間引き、線は間引かない。
// - 間引きの基準を表示領域の端ではなく全体の整数格子 `value/spacing` に固定する。
//   これにより、パンしてもラベルが点滅したり位置がずれたりしない。
// - 強調線（0°・180°・赤道）のラベルは必ず残す。判定には U18 の単一の強調判定を使い、
//   別の `lon === 0` 判定を増やさない（受け入れ基準 8）。
//   また、経線の間引き間隔を強調線の周期の約数に揃える。
//   これにより、必ず残すラベルが間引き後の格子上に載り、2 つの通常ラベルの間に入り込まない。
//   約数にしないと、強調ラベルだけが最小間隔を下回り、±360° のパンで残るラベルが意図せず変わる。
//   詳細は alignStepToEmphasisPeriod を参照。
// - 文字を対応する線の横や下に配置し、キャンバス内に収まるようクランプする。
//   これにより文字が線で分断されたり、表示領域の端で切れたりしない。
//   ずらす量は、間引きで隣のために確保済みの間隔を消費しない範囲に制限する。
// - 赤道ラベルと全経線ラベルの 2 つを 1 つの制約としてまとめて配置する。
//   キャンバス端でのクランプによって両者が再び押しつぶされるのを防ぐ。
// - すべての経緯線ラベルに、文字と同じ不透明度（gridLabelOpacity）で縁取り（ハロー）を付ける。
//   暗い背景や情報量の多いベースマップ上でも判読でき、gridOpacity が 0 のときは完全に消える。

/**
 * 残す経緯線ラベル同士の画面上の最小間隔（CSS px）。通常の経緯線ラベルで最も幅が広い "170°W"（11 px
 * サンセリフで約 35 px）に余白を加え、隣り合うラベルが別の語として読める幅にしている。
 */
export const MIN_LABEL_PITCH_PX = 48;

/**
 * 経緯線ラベルの文字と縁取りの不透明度。設定の「グリッド不透明度」の 2 倍（上限 1）にする。線と同じ値では、線は
 * 見えても細い文字が読めない。設定が 0 なら線と同じく消える。
 */
export function gridLabelOpacity(gridOpacity: number): number {
  return Math.min(1, Math.max(0, gridOpacity * 2));
}

/**
 * 完全に不透明な経緯線ラベルの下に描く縁取りの不透明度（HB3-26 のハロー表現、V1 1-e）。
 * 経緯線の文字は、FR-109 の gridOpacity が小さいと半透明になるため、茶色や緑のベースマップ
 * 上では見えにくくなる。ほぼ不透明な白を使うことで、通常のグレーと強調の赤のどちらでも
 * 読みやすくする。
 */
const GRID_LABEL_HALO_ALPHA = 0.85;

/**
 * 文字の不透明度（{@link gridLabelOpacity}）が `opacity` のときの、経緯線ラベルの縁取り色。
 *
 * 縁取りは文字と同じ不透明度に従う。ラベルは 1 つの視覚要素なので、経緯線を薄くしたら縁取りも同じく
 * 薄くする必要がある。縁取りを固定のほぼ不透明な白にすると、`gridOpacity = 0` で経緯線を完全に
 * 消しても、塗りが `rgba(…, 0)` になる一方で `strokeText` が描画を続け、白い文字の輪郭だけが地図
 * 上に残ってしまう。
 */
export function gridLabelHalo(opacity: number): string {
  return withOpacity('#ffffff', GRID_LABEL_HALO_ALPHA * Math.min(1, Math.max(0, opacity)));
}

/**
 * 完全に不透明な経緯線ラベル用の縁取り色。0°・±180°・赤道の強調ラベルに使う。
 * 強調線と同じく不透明度に依存しない（受け入れ基準 8。どの gridOpacity でも強調表示が視覚的に
 * 区別できる必要がある）。
 */
export const GRID_LABEL_HALO = gridLabelHalo(1);

/** 緯線ラベル: 文字が左端で切れないよう、キャンバスの左端から右へずらす量（1-b）。 */
const LAT_LABEL_INSET_PX = 6;
/** 緯線ラベル: 線が文字に重ならないように、線の上側へずらす量。 */
const LAT_LABEL_LIFT_PX = -4;
/** 経線ラベル: 線で数字が分断されないよう、赤道より下に下げる量。 */
const LON_LABEL_DROP_PX = 14;
/** クランプしたラベルとキャンバス端の間に確保する余白。 */
const LABEL_EDGE_MARGIN_PX = 2;

/**
 * フォントサイズに対する、経緯線ラベル文字の平均送り幅の比率。描画層は純粋関数で構成され、
 * `measureText` に必要な Canvas コンテキストを持たない（Canvas を操作できるのは `canvas2d-renderer`
 * のみ）。そのため以下の端クランプ処理には推定幅を使う。経緯線ラベルの文字は数字・`°`・`N/S/E/W`・
 * `.` に限られ、サンセリフ体の送り幅はおよそ 0.5〜0.6 em である。キャンバス内に収める用途では
 * 大きめに見積もる方が安全なため、0.62 とする。
 */
const LABEL_CHAR_WIDTH_RATIO = 0.62;

/** 経緯線ラベルの画面上の推定幅（CSS px）。{@link LABEL_CHAR_WIDTH_RATIO} を参照。 */
export function estimateGridLabelWidthPx(text: string, fontPx: number): number {
  return text.length * fontPx * LABEL_CHAR_WIDTH_RATIO;
}

/**
 * 画面上の線間隔に応じたラベルの間引き間隔（`step`）。残すラベルの間隔が {@link MIN_LABEL_PITCH_PX}
 * 以上になるよう、`step` 本ごとに 1 つ残す。元の間隔がすでに最小値以上であれば 1 を返し、
 * すべてのラベルを残す。間隔が不正（0・負・NaN。未計測の表示領域や不正なカメラなど）な場合は、
 * 無限大の間隔ですべてのラベルを消すのではなく、既定値 1 を返す（教訓 5.18）。
 */
export function labelStepForPitch(pitchPx: number, minPitchPx = MIN_LABEL_PITCH_PX): number {
  if (!Number.isFinite(pitchPx) || pitchPx <= 0) return 1;
  return Math.max(1, Math.ceil(minPitchPx / pitchPx));
}

/**
 * 強調される経線が繰り返す周期を、格子のインデックス（`round(lon / spacing)`）単位で返す。
 * 0° と ±180° は 180° 間隔なので、全体のラベル格子上で `180 / spacing` インデックスごとに現れる。
 * 許可される間隔（0.1 / 0.5 / 1 / 5 / 10 / 15 / 30）はすべて 180 を割り切るため理論上は整数になる。
 * `round` は浮動小数点誤差（180 / 0.1 が厳密に 1800 にならない）を吸収するためだけに使う。
 */
export function emphasisIndexPeriod(spacing: number): number {
  if (!Number.isFinite(spacing) || spacing <= 0) return 1;
  return Math.max(1, Math.round(180 / spacing));
}

/**
 * 元のラベル間隔を、強調経線のインデックス周期の約数のうち、元の間隔以上で最小のものへ切り上げる。
 * 「強調線を必ずラベル表示する」と「残すラベルの間隔を MIN_LABEL_PITCH_PX 以上に保つ」という 2 つの
 * 条件を両立させるための不変条件である。
 *
 * 理由: 通常の判定は `index % step === 0` のラベルを残すが、強調経線（0°・±180°）は無条件で残す。
 * そのインデックスは {@link emphasisIndexPeriod} の倍数であるため、`step` が周期を割り切らないと
 * 強調ラベルが 2 つの格子位置の間に落ち、隣のラベルとの距離が `step` マスではなく 1〜2 マスになって
 * 最小間隔を大きく下回る。既定の 10° 間隔（周期 18）では、ズーム 1.0 で元の間隔が 5、
 * ズーム 1.3 で 4 となり、いずれも 18 を割り切らない。そのため通常のホイール操作での縮小時に `180°`
 * が隣のラベルと約 5〜20 px 重なり、間引きで防ぐはずの文字の連続が再発していた。
 *
 * 同じ約数条件は ±360° パン時の周期性も保証する。1 周の移動ですべてのインデックスが `2 × period`
 * だけずれるため、`step` が周期を割り切れば、残るラベルの集合と画面上の配置パターンは整数周回の
 * パンに対して不変になる（連続した経度 `centerLon` は範囲 [-180, 180) に収めないため、
 * この性質が構造上成り立つ必要がある）。
 *
 * 丸めは必ず上方向に行い、元の間隔を下回らないようにする。これにより最小間隔の保証が後退しない。
 * 上限は周期そのものである。元の間隔が不正な場合は、すべてのラベルを消さずに既定値 1 を返す
 * （教訓 5.18）。
 *
 * 元の間隔が周期を超える場合（ズーム約 0.27 未満でのみ発生し、FR-10 の最小ズーム 1 より低い）は周期で
 * 飽和させる。この場合、残るラベルは強調線だけになり最小間隔を下回るが、強調ラベルまで間引くと
 * 受け入れ基準 8 に違反するため、これが強調ラベルを保ったまま到達できる最善の値である。
 */
export function alignStepToEmphasisPeriod(rawStep: number, period: number): number {
  if (!Number.isFinite(rawStep) || rawStep <= 1) return 1;
  if (!Number.isFinite(period) || period <= 1) return 1;
  const wanted = Math.ceil(rawStep);
  if (wanted >= period) return period;
  for (let s = wanted; s < period; s += 1) {
    if (period % s === 0) return s;
  }
  return period;
}

/** 隣り合う経緯線同士の画面上の距離（CSS px）。不正な値の場合は 0。 */
function linePitchPx(extentPx: number, spanDeg: number, spacing: number): number {
  if (!Number.isFinite(extentPx) || !Number.isFinite(spanDeg) || spanDeg <= 0) return 0;
  return (extentPx * spacing) / spanDeg;
}

/**
 * `value` の位置にある経緯線がラベル間引き後に残るかどうかを返す。
 * 判定の格子は全体の整数インデックス `round(value / spacing)` に固定する。
 * 表示領域基準のインデックスにすると、パンで経緯線をまたぐたびに 1 つずつずれてしまい、
 * 残るラベルが点滅して横滑りする（V1 「パン時に踊らない」）。
 */
function onLabelStep(value: number, spacing: number, step: number): boolean {
  if (step <= 1) return true;
  return Math.round(value / spacing) % step === 0;
}

/**
 * 文字全体がキャンバス内に収まるよう、ラベルの縦オフセットを調整する（1-c: 以前は `90°N` のラベルが
 * 上端で半分切れていた）。対象は線の基準位置が画面内にある場合のみとする。
 * 画面外の緯線まで表示領域へ引き込むと、非表示のラベルが端に沿って重なり合ってしまう。
 * `fontPx` はアルファベットベースラインに対するアセント分の余白で、下端にはディセンダ分の余裕を
 * 残す。
 */
function clampLabelOffsetY(
  anchorY: number,
  offsetY: number,
  heightCss: number,
  fontPx: number,
): number {
  if (!Number.isFinite(anchorY) || anchorY < 0 || anchorY > heightCss) return offsetY;
  const minY = fontPx + LABEL_EDGE_MARGIN_PX;
  const maxY = heightCss - LABEL_EDGE_MARGIN_PX;
  if (!(maxY > minY)) return offsetY;
  const clamped = Math.min(maxY, Math.max(minY, anchorY + offsetY));
  return clamped - anchorY;
}

/**
 * 文字の領域がキャンバス内に収まるよう、中央揃えラベルの横オフセットを調整する。これが無いと、
 * キャンバス端にある ±180° の経線（全体表示はちょうど 1 周分の幅なので x = 0 や x = widthCss に
 * 来る）で文字の半分が切れ、"180°" が "0°" と誤読される。これは 1-b 系の不具合で最も深刻な
 * 症状である。{@link clampLabelOffsetY} と同じガードを入れ、基準位置が画面内にある線だけを動かす。
 * 非表示の経線が端に積み重なることはない。
 */
function clampCenteredOffsetX(
  anchorX: number,
  offsetX: number,
  widthCss: number,
  halfWidthPx: number,
  maxNudgePx: number,
): number {
  if (!Number.isFinite(anchorX) || anchorX < 0 || anchorX > widthCss) return offsetX;
  const minX = halfWidthPx + LABEL_EDGE_MARGIN_PX;
  const maxX = widthCss - halfWidthPx - LABEL_EDGE_MARGIN_PX;
  if (!(maxX > minX)) return offsetX;
  const clamped = Math.min(maxX, Math.max(minX, anchorX + offsetX));
  const wanted = clamped - anchorX;
  // ずらし量の上限付き調整。以前は、間引きと画面端での位置調整という
  // 2 つの規則の相互作用を見落としていた。
  // 間引きが保証しているのは基準位置同士の `keptPitch` 分の間隔だけなので、端のラベルを半幅ぶん全部
  // 内側へ寄せると、その間隔を削って隣のラベルと衝突するおそれがある。
  // `maxNudgePx` は、2 つの文字幅でまだ消費されていない余白分だけを表す。
  // これを超えてずらすと、端のラベル切れを直す代わりに 2 つのラベルが重なるというさらに悪い
  // 結果になる。
  if (!Number.isFinite(maxNudgePx) || maxNudgePx <= 0) return offsetX;
  return Math.sign(wanted) * Math.min(Math.abs(wanted), maxNudgePx);
}

/**
 * 指定した間隔で生じる最も幅の広い経線ラベル（日付変更線の 1 ステップ手前の経線。10° なら "170°
 * W"、0.1° なら "179.9°W"）の推定幅の半分。描画層は描画要素を 1 つずつ作るため、各ラベルの
 * 作成時には自身の文字列しか参照できない。そのため上記のずらし量の上限計算では、隣のラベルがこの
 * 最大幅であると仮定する。
 */
function widestMeridianLabelHalfPx(spacing: number, fontPx: number): number {
  return estimateGridLabelWidthPx(formatLongitudeLabel(spacing - 180), fontPx) / 2;
}

/**
 * 赤道行の 2 つの縦オフセットをまとめて決める。1 つ目は全経線ラベルが共有する行（赤道線の下に
 * 下げる）、2 つ目は赤道自身の緯線ラベル（赤道線の上に持ち上げる）。
 *
 * 理由（V1 1-d 再発）: 以前は両者を別々にキャンバス内へクランプしていた。
 * そのため縦パンで赤道が上端または下端から {@link LON_LABEL_DROP_PX} 以内に入ると、
 * 片方だけが端に押し付けられてもう片方が元のオフセットを保った。
 * その結果、間隔が 18 px から約 1 px に潰れ、角の位置で経線ラベルの数字が赤道の `0°` に再び
 * 重なった。両者を 1 つの制約（`meridianY − equatorLabelY ≥ fontPx`）でまとめて解くことで、
 * 間隔の維持を既定カメラの偶然ではなくレイアウトの不変条件にする。
 * 先に赤道ラベルを上へ逃がし、赤道ラベルが上端の余白に張り付いている場合だけ経線ラベル行を下へ
 * 押し下げる。
 */
function resolveEquatorRowOffsets(
  anchorY: number,
  heightCss: number,
  fontPx: number,
): { meridianOffsetY: number; equatorLabelOffsetY: number } {
  const meridianOffsetY = clampLabelOffsetY(anchorY, LON_LABEL_DROP_PX, heightCss, fontPx);
  const equatorOffsetY = clampLabelOffsetY(anchorY, LAT_LABEL_LIFT_PX, heightCss, fontPx);
  const minY = fontPx + LABEL_EDGE_MARGIN_PX;
  const maxY = heightCss - LABEL_EDGE_MARGIN_PX;
  let meridianY = anchorY + meridianOffsetY;
  let equatorY = anchorY + equatorOffsetY;
  if (Number.isFinite(anchorY) && maxY > minY && meridianY - equatorY < fontPx) {
    equatorY = Math.max(minY, meridianY - fontPx);
    if (meridianY - equatorY < fontPx) meridianY = Math.min(maxY, equatorY + fontPx);
  }
  return {
    meridianOffsetY: meridianY - anchorY,
    equatorLabelOffsetY: equatorY - anchorY,
  };
}

/** 強調種別に応じた線の色と太さを返す。判定を 1 か所にまとめている（教訓 5.29）。 */
function lineStyleFor(
  emphasis: GridEmphasis,
  style: GridStyle,
): { stroke: string; widthPx: number } {
  if (!drawsEmphasis(emphasis, style)) {
    return { stroke: withOpacity(style.color, style.opacity), widthPx: style.lineWidthPx };
  }
  // 強調線は不透明度 100% で、区別しやすい専用の強調色と太さを使う。
  return { stroke: style.emphasisColor, widthPx: style.emphasisLineWidthPx };
}

/** 強調種別に応じたラベルの色を返す。線と同じ判定を使う（受け入れ基準 8）。 */
function labelColorFor(emphasis: GridEmphasis, style: GridStyle): string {
  return !drawsEmphasis(emphasis, style)
    ? withOpacity(style.color, gridLabelOpacity(style.opacity))
    : style.emphasisColor;
}

/**
 * 強調種別に応じたラベルの縁取り色を返す。{@link labelColorFor} と同じ判定と同じアルファ値から
 * 決めるため、文字と縁取りで表示・非表示が食い違うことはない（FR-109 で gridOpacity が 0 のときは
 * 両方とも消える）。
 */
function labelHaloFor(emphasis: GridEmphasis, style: GridStyle): string {
  return !drawsEmphasis(emphasis, style) ? gridLabelHalo(gridLabelOpacity(style.opacity)) : GRID_LABEL_HALO;
}

/**
 * その線を強調した見た目で描くかを判定する（増分 8E / G-12）。
 * 強調対象の線（赤道・0 度・180 度）で、かつ強調をオフにしていないときだけ真を返す。
 * 線・ラベル・縁取りの 3 つとも、この関数で判定する（教訓 5.29: 見た目の判定を 3 か所に
 * 複製しない）。
 */
function drawsEmphasis(emphasis: GridEmphasis, style: GridStyle): boolean {
  return emphasis !== GRID_EMPHASIS.None && style.emphasizeSpecialLines !== false;
}

/**
 * ベースマップの描画要素を作る純粋関数（背景として最初に描画する）。指定された正距円筒図法の
 * 世界座標メタ情報に基づいて画像を配置する。レンダラーがこの描画要素を日付変更線をまたいで並べて
 * 描画し（FR-07）、当たり判定の対象には含めない（FR-06）。画像ソースは描画アダプターから渡される
 * （同梱のプリセット画像、またはプロジェクトにコピーしたユーザー指定の地図）。
 */
export function buildBaseMapPrimitive(
  image: CanvasImageSource,
  meta: EquirectangularMeta,
): BaseMapPrimitive {
  return {
    kind: 'basemap',
    image,
    lonWest: meta.lonWest,
    lonEast: meta.lonEast,
    latNorth: meta.latNorth,
    latSouth: meta.latSouth,
  };
}

/**
 * 現在の表示領域が覆う連続した経度の範囲 [west, east] を、共通の座標変換で求める。
 * 経線の列挙範囲を画面上の表示と一致させるためである（FR-07）。
 * 表示領域やカメラがつぶれているか不正な値の場合は、世界全体 [-180, 180] を返す。
 * これにより、まだサイズが計測されていないフレームでも世界全体の経緯線が描画される。
 */
export function viewportLonSpan(
  camera: Camera,
  viewport: Viewport,
): { west: number; east: number } {
  if (
    !Number.isFinite(viewport.widthCss) ||
    viewport.widthCss <= 0 ||
    !Number.isFinite(camera.zoom) ||
    camera.zoom <= 0
  ) {
    return { west: -180, east: 180 };
  }
  const west = screenToWorld({ x: 0, y: 0 }, camera, viewport).lon;
  const east = screenToWorld({ x: viewport.widthCss, y: 0 }, camera, viewport).lon;
  return { west, east };
}

/**
 * 現在の表示領域が覆う緯度の範囲 [south, north] を、{@link viewportLonSpan} と同じ共通の座標変換で
 * 求める。緯線ラベルの間引きで、利用者が実際に見ている間隔を測るためである。
 * 表示領域やカメラがつぶれているか不正な値の場合は、全範囲 [-90, 90] を返す。
 * これにより、まだサイズが計測されていないフレームでも世界全体として扱われる。
 */
export function viewportLatSpan(
  camera: Camera,
  viewport: Viewport,
): { south: number; north: number } {
  if (
    !Number.isFinite(viewport.heightCss) ||
    viewport.heightCss <= 0 ||
    !Number.isFinite(camera.zoom) ||
    camera.zoom <= 0
  ) {
    return { south: LAT_MIN_DEG, north: LAT_MAX_DEG };
  }
  const north = screenToWorld({ x: 0, y: 0 }, camera, viewport).lat;
  const south = screenToWorld({ x: 0, y: viewport.heightCss }, camera, viewport).lat;
  return { south, north };
}

/**
 * 現在のカメラと表示領域に対応する経緯線の描画要素（緯線・経線・ラベル）を生成する（FR-13）。
 * グリッドが無効（`enabled === false`、受け入れ基準 9: ON/OFF切替）の場合は空配列を返す。
 * 描画を飛ばすのではなく、明示的に空のフレームとして返す（教訓 5.18）。
 *
 * 緯線は世界全体の範囲 [-90, 90] に配置し、画面外はレンダラーが切り抜く。
 * 経線は表示領域の連続した範囲を覆うように生成し、日付変更線をまたいで並ぶようにする。
 * ラベルは画面上で一定のフォントサイズとし（FR-17）、表示範囲内で緯線ラベルは本初子午線に、
 * 経線ラベルは赤道に配置する。
 */
export function buildGridPrimitives(
  enabled: boolean,
  style: GridStyle,
  camera: Camera,
  viewport: Viewport,
): DrawPrimitive[] {
  if (!enabled) return [];
  const out: DrawPrimitive[] = [];
  const { west, east } = viewportLonSpan(camera, viewport);
  const { south, north } = viewportLatSpan(camera, viewport);

  // V1 判読性: 表示するラベルどうしが重ならないように、ラベルを何本おきに間引くかを求める。
  // 線そのものの画面上の間隔から算出するため、十分に拡大すればすべての線にラベルを付ける設定に
  // 戻る。
  const lonLinePitchPx = linePitchPx(viewport.widthCss, east - west, style.spacing);
  // 経線の間引き間隔は、強調対象の経線のインデックス周期を割り切る値でなければならない。
  // 強調対象のラベルは無条件に残すため、割り切れない間隔だと 0° や ±180° が隣接する 2 つの格子
  // 位置の間に入り込み、周囲のラベルと重なる（fix-forward HIGH）。
  // 同じ条件により、±360° パンしても残るラベルの集合が変わらなくなる。
  const lonLabelStep = alignStepToEmphasisPeriod(
    labelStepForPitch(lonLinePitchPx),
    emphasisIndexPeriod(style.spacing),
  );
  // 表示される隣接する経線ラベルの基準点どうしの距離。画面端でラベル位置をずらす際に、
  // 隣のラベルと重ならない範囲で使える移動量の上限になる。
  const keptLonLabelPitchPx = lonLabelStep * lonLinePitchPx;
  const widestLabelHalfPx = widestMeridianLabelHalfPx(style.spacing, style.labelFontPx);
  // 緯線ではこのような調整は不要である。強調対象の緯線は赤道だけであり、そのインデックスは 0
  // である。0 はどの間隔の倍数でもあるため、ラベルの間引き位置から外れることはない。
  const latLabelStep = labelStepForPitch(
    linePitchPx(viewport.heightCss, north - south, style.spacing),
  );
  // 画面上の赤道の行には、赤道自身の緯線ラベルとすべての経線ラベルが並ぶ。
  // 縦方向のパンでこの行が画面端に張り付いても両者が重ならないように、オフセットをまとめて計算する
  // （1-d 再発）。
  const equatorAnchorY = worldToScreen({ lon: 0, lat: 0 }, camera, viewport).y;
  const equatorRow = resolveEquatorRowOffsets(
    equatorAnchorY,
    viewport.heightCss,
    style.labelFontPx,
  );

  // --- 緯線（表示されている経度範囲に引く等緯度線） ---
  for (const lat of graticuleLatitudes(style.spacing)) {
    const emphasis = latitudeEmphasis(lat);
    const { stroke, widthPx } = lineStyleFor(emphasis, style);
    const line: GridLinePrimitive = {
      kind: 'gridline',
      points: [
        { lon: west, lat },
        { lon: east, lat },
      ],
      widthPx,
      stroke,
      // すでに表示領域の連続した全範囲を覆っている。半透明の色が重なって濃くなるのを防ぐため、
      // レンダラーで周回ごとの複製をしない（Codex high #2）。
      wrap: false,
    };
    out.push(line);
    // 線は常に描画し、間引くのはラベルだけにする。強調対象の緯線（赤道）はどの間引き間隔でも
    // ラベルを残す。ここでも `lat === 0` を改めて判定せず、上で求めた U18 の強調判定を 1 か所で使い
    // 回す（受け入れ基準 8）。
    if (emphasis === GRID_EMPHASIS.None && !onLabelStep(lat, style.spacing, latLabelStep)) {
      continue;
    }
    // 緯線ラベルは、文字が切れないように左端から内側へ寄せ（1-b）、線が文字に重ならないように線の
    // 上側へずらす。±90° のラベルは画面内に収まるように位置を制限する（1-c）。
    const anchor = { lon: west, lat };
    const label: LabelPrimitive = {
      kind: 'label',
      at: anchor,
      text: formatLatitudeLabel(lat),
      fontPx: style.labelFontPx,
      fill: labelColorFor(emphasis, style),
      halo: labelHaloFor(emphasis, style),
      offsetPx: {
        x: LAT_LABEL_INSET_PX,
        y:
          // 赤道はすべての経線ラベルと行を共有するため、単独で位置を制限せず、
          // 上でまとめて計算した赤道の行のオフセットを使う。
          // 分岐には `lat === 0` の再判定ではなく、U18 の強調判定を使い回す。
          emphasis === GRID_EMPHASIS.Equator
            ? equatorRow.equatorLabelOffsetY
            : clampLabelOffsetY(
                worldToScreen(anchor, camera, viewport).y,
                LAT_LABEL_LIFT_PX,
                viewport.heightCss,
                style.labelFontPx,
              ),
      },
      align: 'left',
      baseline: 'alphabetic',
      wrap: false,
    };
    out.push(label);
  }

  // --- 経線（全緯度範囲に引く等経度線） ---------------------------------------
  // すべての経線ラベルは、上で 1 回だけ計算した赤道の画面行を共有する。
  const meridianLabelOffsetY = equatorRow.meridianOffsetY;
  for (const lon of graticuleLongitudes(west, east, style.spacing)) {
    const emphasis = longitudeEmphasis(lon);
    const { stroke, widthPx } = lineStyleFor(emphasis, style);
    const line: GridLinePrimitive = {
      kind: 'gridline',
      points: [
        { lon, lat: LAT_MAX_DEG },
        { lon, lat: LAT_MIN_DEG },
      ],
      widthPx,
      stroke,
      // 経線は連続した全範囲にわたって列挙しており、日付変更線をまたぐ配置も済んでいる。
      // レンダラーの周回ループによる複製は無効にする（Codex high #2）。
      wrap: false,
    };
    out.push(line);
    // 緯線と同じ規則で、ラベルだけを間引き、強調対象の経線（0° / ±180°）は間引かない。
    // 線の見た目と同じ判定を使う。
    if (emphasis === GRID_EMPHASIS.None && !onLabelStep(lon, style.spacing, lonLabelStep)) {
      continue;
    }
    // 経線ラベルは赤道上の自身の経線の中央に配置し、赤道線の下側へずらす。
    // これにより、左隅にある赤道自身のラベルとも分離する（1-d 三重衝突）。
    // 文字列は日付変更線をまたいでも正しい経度を示すように U05 の規則で正規化する
    // （受け入れ基準 13）。経線が画面端にあるときは、文字が切れないように横方向へずらす。
    const text = formatLongitudeLabel(lon);
    const anchor = { lon, lat: 0 };
    const label: LabelPrimitive = {
      kind: 'label',
      at: anchor,
      text,
      fontPx: style.labelFontPx,
      fill: labelColorFor(emphasis, style),
      halo: labelHaloFor(emphasis, style),
      offsetPx: {
        x: clampCenteredOffsetX(
          worldToScreen(anchor, camera, viewport).x,
          0,
          viewport.widthCss,
          estimateGridLabelWidthPx(text, style.labelFontPx) / 2,
          keptLonLabelPitchPx -
            estimateGridLabelWidthPx(text, style.labelFontPx) / 2 -
            widestLabelHalfPx,
        ),
        y: meridianLabelOffsetY,
      },
      align: 'center',
      baseline: 'alphabetic',
      wrap: false,
    };
    out.push(label);
  }

  return out;
}
