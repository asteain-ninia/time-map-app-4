// 地図上のラベルが、配置位置からどこまで広がるかを求める。
//
// 日付変更線の複製を選択する処理（`canvas2d-renderer.ts`）と、表示領域外の地物を除外する処理
// （`feature-layer.ts`）で使用する。配置位置が表示領域外であっても、ラベルの一部が表示領域内に入る
// 場合がある。1 行は従来の上限値で見積もり、2 行は折り返したときに測った幅を使う。

import { LONGITUDE_PERIOD } from '../domain/geo/seam';

import { LINE_PITCH, textWidth, wrapName } from './name-lines';

/** 1 行の幅の上限（CSS px）。折り返しても超える行は、描画時に横に縮める。 */
export const MAX_LABEL_WIDTH_PX = 240;

export interface WrappedLabel {
  readonly lines: readonly string[];
  /** 長いほうの行の幅。 */
  readonly widthPx: number;
  readonly lineWidthsPx: readonly number[];
  readonly heightPx: number;
  readonly pitchPx: number;
}

/** 一定の大きさで書く名前の寸法。`wrapped` は、2 行に分けるときだけある。 */
export interface MeasuredLabel {
  /** 描いた文字の幅（CSS px）。2 行なら長いほうの行。 */
  readonly widthPx: number;
  readonly wrapped?: WrappedLabel;
}

export type MeasureLabel = (text: string, fontPx: number) => MeasuredLabel;

/** 描画するフォントで測る。Canvas を使わずに組み立てるときは字幅から見積もる。 */
export function measureFixedLabel(
  text: string,
  fontPx: number,
  measure = (s: string): number => textWidth(s) * fontPx,
): MeasuredLabel {
  const oneLinePx = measure(text);
  const lines = oneLinePx <= MAX_LABEL_WIDTH_PX ? undefined : wrapName(text, 'fixed')[0];
  if (!lines) return { widthPx: Math.min(MAX_LABEL_WIDTH_PX, oneLinePx) };
  const lineWidthsPx = lines.map((line) => Math.min(MAX_LABEL_WIDTH_PX, measure(line)));
  const widthPx = Math.max(...lineWidthsPx);
  const pitchPx = LINE_PITCH * fontPx;
  return { widthPx, wrapped: { lines, widthPx, lineWidthsPx, heightPx: fontPx + pitchPx, pitchPx } };
}

/** 2 行になりうる名前の、高さの上限（CSS px）。測らずに答える。1 行に必ず収まる名前は 0。 */
export function wrappedHeightBoundPx(text: string, fontPx: number): number {
  return text.length * fontPx > MAX_LABEL_WIDTH_PX ? (1 + LINE_PITCH) * fontPx : 0;
}

/** 縁取りが文字の外側へはみ出す分の余白（CSS px）。 */
const HALO_ALLOWANCE_PX = 2;

/**
 * ラベル幅の見積もり上限（CSS px）。全角 1 文字はフォントサイズと同じ幅で、半角文字はそれより狭い。
 */
export function labelWidthBoundPx(text: string, fontPx: number, wrapped?: WrappedLabel): number {
  return (wrapped?.widthPx ?? Math.min(MAX_LABEL_WIDTH_PX, text.length * fontPx)) + HALO_ALLOWANCE_PX;
}

/** 配置位置を基準としたラベルの左端と右端（CSS px）。左方向を負とする。 */
export function labelExtentPx(label: {
  readonly text: string;
  readonly fontPx: number;
  readonly align?: CanvasTextAlign;
  readonly wrapped?: WrappedLabel;
  readonly offsetPx?: { readonly x: number };
}): { readonly left: number; readonly right: number } {
  const width = labelWidthBoundPx(label.text, label.fontPx, label.wrapped);
  const at = label.offsetPx?.x ?? 0;
  switch (label.align) {
    case 'center':
      return { left: at - width / 2, right: at + width / 2 };
    case 'right':
    case 'end':
      return { left: at - width, right: at + HALO_ALLOWANCE_PX };
    default:
      return { left: at - HALO_ALLOWANCE_PX, right: at + width };
  }
}

/** 位置を中心に書く名前（面情報の名前）。 */
interface CenteredLabel {
  readonly wrapped?: WrappedLabel;
  readonly at: { readonly lon: number; readonly lat: number };
  readonly text: string;
  readonly fontPx: number;
}

/** 名前の行ごとの幅と、中心からの縦の位置（CSS px。下が正）。 */
function rowsOf(label: CenteredLabel, measure: MeasureLabel): readonly { readonly widthPx: number; readonly y: number }[] {
  const { wrapped } = label;
  if (wrapped === undefined) return [{ widthPx: measure(label.text, label.fontPx).widthPx, y: 0 }];
  return wrapped.lineWidthsPx.map((widthPx, i) => ({ widthPx, y: (i - (wrapped.lines.length - 1) / 2) * wrapped.pitchPx }));
}

/**
 * 中心揃えの 2 つの名前が、倍率 `zoom`（1 度あたりの CSS px）の画面で重なるかを返す。
 * 同じ場所は経度が 360 度の倍数だけずれていても同じとみなす。幅は、描くときと同じ測り方 `measure` で求める。
 * 2 行の名前は行ごとに比べる（短い行の横の空きは、重なりに数えない）。
 * {@link labelWidthBoundPx} は上限なので、半角の名前では離れている名前まで重なっていると判定してしまう。
 */
export function centeredLabelsOverlap(a: CenteredLabel, b: CenteredLabel, zoom: number, measure: MeasureLabel): boolean {
  const lon = a.at.lon - b.at.lon;
  const dx = Math.abs(lon - Math.round(lon / LONGITUDE_PERIOD) * LONGITUDE_PERIOD) * zoom;
  const dy = (b.at.lat - a.at.lat) * zoom;
  if (Math.abs(dy) >= ((a.wrapped?.heightPx ?? a.fontPx) + (b.wrapped?.heightPx ?? b.fontPx)) / 2) return false;
  const others = rowsOf(b, measure);
  return rowsOf(a, measure).some((p) =>
    others.some((q) => dx < (p.widthPx + q.widthPx) / 2 && Math.abs(dy + p.y - q.y) < (a.fontPx + b.fontPx) / 2),
  );
}
