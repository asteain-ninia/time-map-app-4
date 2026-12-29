// 地図上のラベルが、配置位置からどこまで広がるかを求める。
//
// 日付変更線の複製を選択する処理（`canvas2d-renderer.ts`）と、表示領域外の地物を除外する処理
// （`feature-layer.ts`）で使用する。配置位置が表示領域外であっても、ラベルの一部が表示領域内に入る
// 場合がある。1 行は従来の上限値で見積もり、2 行は折り返したときに測った幅を使う。

import { LONGITUDE_PERIOD } from '../domain/geo/seam';

import { LINE_PITCH, splitGlyphs, textWidth, wrapName } from './name-lines';

/** 1 行の幅の上限（CSS px）。折り返しても超える行は、描画時に横に縮める。 */
export const MAX_LABEL_WIDTH_PX = 240;

export interface WrappedLabel {
  readonly lines: readonly string[];
  readonly widthPx: number;
  readonly heightPx: number;
  readonly pitchPx: number;
}

export type WrapLabel = (text: string, fontPx: number) => WrappedLabel | undefined;

/** 描画するフォントで測る。Canvas を使わずに組み立てるときは字幅から見積もる。 */
export function wrapFixedLabel(
  text: string,
  fontPx: number,
  measure = (s: string): number => textWidth(s) * fontPx,
): WrappedLabel | undefined {
  if (measure(text) <= MAX_LABEL_WIDTH_PX) return undefined;
  const lines = wrapName(text, 'fixed')[0];
  if (!lines) return undefined;
  const widthPx = Math.min(MAX_LABEL_WIDTH_PX, Math.max(...lines.map(measure)));
  const pitchPx = LINE_PITCH * fontPx;
  return { lines, widthPx, heightPx: fontPx + pitchPx, pitchPx };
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

/** 半角文字 1 字の幅の見積もり（フォントサイズに対する比）。 */
const HALF_WIDTH_RATIO = 0.6;

/**
 * 名前どうしの重なりを調べるときの幅の見積もり（CSS px）。{@link labelWidthBoundPx} は上限なので、半角の名前では
 * 実際の 2 倍近くになり、離れている名前まで重なっていると判定してしまう。
 */
function labelWidthEstimatePx({ text, fontPx, wrapped }: CenteredLabel): number {
  if (wrapped) return wrapped.widthPx;
  let width = 0;
  for (const ch of splitGlyphs(text)) width += ch.codePointAt(0)! < 0x2000 ? fontPx * HALF_WIDTH_RATIO : fontPx;
  return Math.min(MAX_LABEL_WIDTH_PX, width);
}

/** 位置を中心に書く名前（面情報の名前）。 */
interface CenteredLabel {
  readonly wrapped?: WrappedLabel;
  readonly at: { readonly lon: number; readonly lat: number };
  readonly text: string;
  readonly fontPx: number;
}

/**
 * 中心揃えの 2 つの名前が、倍率 `zoom`（1 度あたりの CSS px）の画面で重なるかを返す。
 * 同じ場所は経度が 360 度の倍数だけずれていても同じとみなす。
 */
export function centeredLabelsOverlap(a: CenteredLabel, b: CenteredLabel, zoom: number): boolean {
  const lon = a.at.lon - b.at.lon;
  const dx = Math.abs(lon - Math.round(lon / LONGITUDE_PERIOD) * LONGITUDE_PERIOD) * zoom;
  const dy = Math.abs(a.at.lat - b.at.lat) * zoom;
  return (
    dx < (labelWidthEstimatePx(a) + labelWidthEstimatePx(b)) / 2 &&
    dy < ((a.wrapped?.heightPx ?? a.fontPx) + (b.wrapped?.heightPx ?? b.fontPx)) / 2
  );
}
