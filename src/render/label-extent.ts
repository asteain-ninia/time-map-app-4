// 地図の文字が、置く位置から左右へどこまで届くか。
//
// 日付変更線の複製を選ぶ所（`canvas2d-renderer.ts`）と、画面の外の地物を省く所（`feature-layer.ts`）が使う。
// 置く位置が画面の外でも、文字の一部は画面に入ることがある。毎コマ通るので、実寸は測らず上限で見積もる。
// 多く見積もっても、画面の外へ余分に描くだけで、文字は欠けない。

/** 文字の幅の上限（CSS px）。これより長い名前は、描くときに字の幅を詰めてこの幅に収める。 */
export const MAX_LABEL_WIDTH_PX = 240;

/** 縁取りが字の外へはみ出す分の余裕（CSS px）。 */
const HALO_ALLOWANCE_PX = 2;

/** 文字の幅の見積もりの上限（CSS px）。全角 1 字は字の大きさ 1 つ分で、半角はそれより狭い。 */
export function labelWidthBoundPx(text: string, fontPx: number): number {
  return Math.min(MAX_LABEL_WIDTH_PX, text.length * fontPx) + HALO_ALLOWANCE_PX;
}

/** 置く位置から見た、文字の左端と右端（CSS px。左は負）。 */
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
