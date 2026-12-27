// 地図上のラベルが、配置位置から左右へどこまで広がるかを求める。
//
// 日付変更線の複製を選択する処理（`canvas2d-renderer.ts`）と、表示領域外の地物を除外する処理
// （`feature-layer.ts`）で使用する。配置位置が表示領域外であっても、ラベルの一部が表示領域内に入る
// 場合がある。毎フレーム実行されるため、実寸は計測せず上限値で見積もる。
// 広めに見積もっても、表示領域外へ余分に描画されるだけで、ラベルが欠けることはない。

import { LONGITUDE_PERIOD } from '../domain/geo/seam';

import { splitGlyphs } from './name-lines';

/** ラベル幅の上限（CSS px）。これより長い名前は、描画時に文字幅を縮小してこの幅に収める。 */
export const MAX_LABEL_WIDTH_PX = 240;

/** 縁取りが文字の外側へはみ出す分の余白（CSS px）。 */
const HALO_ALLOWANCE_PX = 2;

/**
 * ラベル幅の見積もり上限（CSS px）。全角 1 文字はフォントサイズと同じ幅で、半角文字はそれより狭い。
 */
export function labelWidthBoundPx(text: string, fontPx: number): number {
  return Math.min(MAX_LABEL_WIDTH_PX, text.length * fontPx) + HALO_ALLOWANCE_PX;
}

/** 配置位置を基準としたラベルの左端と右端（CSS px）。左方向を負とする。 */
export function labelExtentPx(label: {
  readonly text: string;
  readonly fontPx: number;
  readonly align?: CanvasTextAlign;
  readonly offsetPx?: { readonly x: number };
}): { readonly left: number; readonly right: number } {
  const width = labelWidthBoundPx(label.text, label.fontPx);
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
function labelWidthEstimatePx(text: string, fontPx: number): number {
  let width = 0;
  for (const ch of splitGlyphs(text)) width += ch.codePointAt(0)! < 0x2000 ? fontPx * HALF_WIDTH_RATIO : fontPx;
  return Math.min(MAX_LABEL_WIDTH_PX, width);
}

/** 位置を中心に書く名前（面情報の名前）。 */
interface CenteredLabel {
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
    dx < (labelWidthEstimatePx(a.text, a.fontPx) + labelWidthEstimatePx(b.text, b.fontPx)) / 2 &&
    dy < (a.fontPx + b.fontPx) / 2
  );
}
