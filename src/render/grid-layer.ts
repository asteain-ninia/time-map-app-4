// 背景地図と、経緯線とそのラベルの描画要素を作る。背景地図はいちばん奥に描き、当たり判定の
// 対象にしない。
//
// 背景地図の ±360° の写しは、描画器が描く。経緯線とラベルは、画面に入る経度の全部をここで
// 並べるので、描画器には写させない（`wrap: false`）。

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
 * 経緯線の見た目。赤道・0 度・180 度は通常線より太く、色と不透明度も別に指定できる。
 */
export interface GridStyle {
  readonly spacing: GridSpacingDeg;
  /** 通常の経緯線およびラベルの基本 CSS 色（gridColor）。 */
  readonly color: string;
  /** 通常の経緯線の不透明度（gridOpacity）。範囲は [0, 1]。 */
  readonly opacity: number;
  /** 通常の経緯線の線幅（CSS px、画面上で固定）。 */
  readonly lineWidthPx: number;
  /** 強調線の線幅（CSS px、通常の線より太い）。 */
  readonly emphasisLineWidthPx: number;
  /** 強調線および強調ラベルの色（視覚的に区別できる色）。 */
  readonly emphasisColor: string;
  /** 強調線の不透明度（0〜1）。 */
  readonly emphasisOpacity: number;
  /**
   * 赤道・0 度・180 度を強調して描くか。省略すると強調する。偽でも、この 3 本のラベルは
   * 間引かずに残す。
   */
  readonly emphasizeSpecialLines?: boolean;
  /** ラベルの字の大きさ（px）。拡大しても変わらない。 */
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
  emphasisOpacity: 1,
  labelFontPx: 11,
};

/** `#rrggbb` の色に不透明度を付けて `rgba()` にする。ほかの書き方の色は、そのまま返す。 */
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

// ラベルの間引きと置き方。
//
// 全体表示では 10° ごとの経線の間隔が約 22 px しか無く、全部にラベルを付けると続けて並んで
// 読めない。
//
// - 間引くのはラベルだけで、線は間引かない。
// - 間引く基準は、画面の端でなく、経度・緯度そのもの（`value/spacing`）にする。地図を動かしても、
//   残るラベルが変わらない。
// - 0°・180°・赤道のラベルは必ず残す。経線の間引き方は、この 3 本と重ならないようにそろえる
//   （{@link alignStepToEmphasisPeriod}）。
// - 文字は線の横か下に置き、画面からはみ出さないように寄せる。寄せる量は、隣のラベルに重ならない
//   範囲にする。
// - 文字と同じ不透明度の縁取りを付ける。

/** 残すラベルの間隔の下限（CSS px）。いちばん長い "170°W" が約 35 px なので、余白を足した値。 */
export const MIN_LABEL_PITCH_PX = 48;

/**
 * ラベルの不透明度。設定の「グリッド不透明度」の 2 倍（上限 1）にする。線と同じ値では、
 * 細い文字が読めない。設定が 0 なら、線と同じく消える。
 */
export function gridLabelOpacity(gridOpacity: number): number {
  return Math.min(1, Math.max(0, gridOpacity * 2));
}

/** ラベルが不透明なときの、縁取りの不透明度。茶色や緑の背景地図の上でも読めるようにする。 */
const GRID_LABEL_HALO_ALPHA = 0.85;

/** 縁取りの色。文字と同じ割合で薄くする。固定すると、不透明度を 0 にしても白い輪郭だけが残る。 */
export function gridLabelHalo(opacity: number): string {
  return withOpacity('#ffffff', GRID_LABEL_HALO_ALPHA * Math.min(1, Math.max(0, opacity)));
}

/** 不透明なラベル（0°・±180°・赤道）の縁取りの色。 */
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
 * ラベルの 1 字の幅の、字の大きさに対する割合。ここでは文字の幅を測れないので、
 * 大きめに見積もる。
 */
const LABEL_CHAR_WIDTH_RATIO = 0.62;

/** ラベルの幅の見積もり（CSS px）。 */
export function estimateGridLabelWidthPx(text: string, fontPx: number): number {
  return text.length * fontPx * LABEL_CHAR_WIDTH_RATIO;
}

/**
 * 何本おきにラベルを残すか。間隔が {@link MIN_LABEL_PITCH_PX} 以上になる、いちばん小さい数。
 * 線の間隔が正しくなければ（画面をまだ測れていないときなど）1。
 */
export function labelStepForPitch(pitchPx: number): number {
  if (!Number.isFinite(pitchPx) || pitchPx <= 0) return 1;
  return Math.max(1, Math.ceil(MIN_LABEL_PITCH_PX / pitchPx));
}

/**
 * 強調する経線（0° と ±180°）が何本おきに来るか。使える間隔は全部 180 を割り切る。
 * `round` は小数の誤差を取るだけ。
 */
export function emphasisIndexPeriod(spacing: number): number {
  if (!Number.isFinite(spacing) || spacing <= 0) return 1;
  return Math.max(1, Math.round(180 / spacing));
}

/**
 * ラベルを残す間隔を、強調する経線の周期の約数に切り上げる。
 *
 * 0° と ±180° のラベルは必ず残すので、約数でないと、残したラベルのすぐ隣に来て重なる（10° ごとの
 * 周期 18 に対して、5 本おきや 4 本おきなど）。約数なら、地図を 1 周動かしても、残るラベルが
 * 変わらない。
 *
 * 元の間隔が周期を超えるときは、周期にする。正しくない値なら 1。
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
 * 間引いた後に残るラベルか。画面の端から数えると、動かすたびに残るラベルが変わるので、
 * 経度・緯度そのものから数える。
 */
function onLabelStep(value: number, spacing: number, step: number): boolean {
  if (step <= 1) return true;
  return Math.round(value / spacing) % step === 0;
}

/**
 * ラベルが画面の上下からはみ出さないよう、縦にずらす量を決める。線が画面の外なら動かさない。
 * 動かすと、見えない線のラベルが端に重なって並ぶ。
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
 * ラベルが画面の左右からはみ出さないよう、横にずらす量を決める。画面の端にある ±180° は、
 * 寄せないと "180°" が "0°" と読める。線が画面の外なら動かさない。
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
  // 隣のラベルに重ならない量までしか寄せない。
  if (!Number.isFinite(maxNudgePx) || maxNudgePx <= 0) return offsetX;
  return Math.sign(wanted) * Math.min(Math.abs(wanted), maxNudgePx);
}

/**
 * その間隔で、いちばん長い経線のラベルの幅の半分。作っている途中は隣の文字が分からないので、
 * いちばん長いものと考える。
 */
function widestMeridianLabelHalfPx(spacing: number, fontPx: number): number {
  return estimateGridLabelWidthPx(formatLongitudeLabel(spacing - 180), fontPx) / 2;
}

/**
 * 赤道の行に並ぶ、経線のラベル（赤道の下）と赤道のラベル（赤道の上）の、縦にずらす量をまとめて
 * 決める。
 *
 * 別々に画面の中へ寄せると、赤道が画面の端に来たときに重なる。まず赤道のラベルを上へ逃がし、
 * 上端に着いていれば、経線のラベルを下へ下げる。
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

/** 不透明な強調色は従来どおり色の値をそのまま使う。 */
function emphasisPaint(color: string, opacity: number): string {
  return opacity === 1 ? color : withOpacity(color, opacity);
}

/** 強調種別に応じた線の色と太さを返す。判定を 1 か所にまとめている。 */
function lineStyleFor(
  emphasis: GridEmphasis,
  style: GridStyle,
): { stroke: string; widthPx: number } {
  if (!drawsEmphasis(emphasis, style)) {
    return { stroke: withOpacity(style.color, style.opacity), widthPx: style.lineWidthPx };
  }
  return { stroke: emphasisPaint(style.emphasisColor, style.emphasisOpacity), widthPx: style.emphasisLineWidthPx };
}

/** 強調種別に応じたラベルの色を返す。線と同じ判定を使う。 */
function labelColorFor(emphasis: GridEmphasis, style: GridStyle): string {
  return !drawsEmphasis(emphasis, style)
    ? withOpacity(style.color, gridLabelOpacity(style.opacity))
    : emphasisPaint(style.emphasisColor, gridLabelOpacity(style.emphasisOpacity));
}

/** ラベルの縁取りの色。{@link labelColorFor} と同じ条件で決める。 */
function labelHaloFor(emphasis: GridEmphasis, style: GridStyle): string {
  return gridLabelHalo(gridLabelOpacity(drawsEmphasis(emphasis, style) ? style.emphasisOpacity : style.opacity));
}

/** その線を強調して描くか。線・ラベル・縁取りが使う。 */
function drawsEmphasis(emphasis: GridEmphasis, style: GridStyle): boolean {
  return emphasis !== GRID_EMPHASIS.None && style.emphasizeSpecialLines !== false;
}

/** 背景地図の描画要素。`meta` の範囲に画像を置く。 */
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

/** 画面に入っている経度の範囲。連続する値で返す。画面をまだ測れていないときは [-180, 180]。 */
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

/** 画面に入っている緯度の範囲。画面をまだ測れていないときは [-90, 90]。 */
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
 * 経緯線とラベルの描画要素を作る。表示しない設定なら空。緯線のラベルは画面の左端、経線のラベルは
 * 赤道の行に置く。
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

  // ラベルを何本おきに残すか。線の間隔から求めるので、拡大すれば全部に付く。
  const lonLinePitchPx = linePitchPx(viewport.widthCss, east - west, style.spacing);
  // 0° と ±180° のラベルに重ならないよう、間隔をそろえる。
  const lonLabelStep = alignStepToEmphasisPeriod(
    labelStepForPitch(lonLinePitchPx),
    emphasisIndexPeriod(style.spacing),
  );
  // 残した経線のラベルの間隔。端で寄せてよい量の上限になる。
  const keptLonLabelPitchPx = lonLabelStep * lonLinePitchPx;
  const widestLabelHalfPx = widestMeridianLabelHalfPx(style.spacing, style.labelFontPx);
  // 緯線で強調するのは赤道だけで、番号 0 はどの間隔でも残るので、そろえなくてよい。
  const latLabelStep = labelStepForPitch(
    linePitchPx(viewport.heightCss, north - south, style.spacing),
  );
  // 赤道の行の、2 種類のラベルの置き方をまとめて決める。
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
      // もう画面全体に並べてある。写すと、半透明の色が濃くなる。
      wrap: false,
    };
    out.push(line);
    // 赤道のラベルは間引かない。
    if (emphasis === GRID_EMPHASIS.None && !onLabelStep(lat, style.spacing, latLabelStep)) {
      continue;
    }
    // 緯線のラベルは、左端から少し内側の、線の上に置く。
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
          // 赤道のラベルは、上で決めた位置に置く。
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
      // もう画面全体に並べてある。
      wrap: false,
    };
    out.push(line);
    // 0° と ±180° のラベルは間引かない。
    if (emphasis === GRID_EMPHASIS.None && !onLabelStep(lon, style.spacing, lonLabelStep)) {
      continue;
    }
    // 経線のラベルは、赤道の下の、経線の中央に置く。画面の端では内側へ寄せる。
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
