// UI layer (U20 / shell): ボタン（アンカー）の下へ開く `position: fixed` のパネルを、窓の中に収める置き場所。
// オプションバーの「◯◯ ▾」（`OptionPopover.tsx`）と、あふれた欄のメニュー（`OptionBar.tsx`）が使う。

/** 画面の端からの余白。 */
const VIEWPORT_MARGIN = 8;
/** アンカーとパネルのすき間。 */
const ANCHOR_GAP = 4;

export interface PanelPosition {
  readonly left: number;
  readonly top: number;
}

/** アンカーの矩形とパネルの実寸から決めた置き場所。下に入りきらなければ上へ出す。 */
export function anchoredPanelPosition(anchor: HTMLElement, panel: HTMLElement): PanelPosition {
  const a = anchor.getBoundingClientRect();
  const p = panel.getBoundingClientRect();
  const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - p.width - VIEWPORT_MARGIN);
  const left = Math.min(Math.max(a.left, VIEWPORT_MARGIN), maxLeft);
  const below = a.bottom + ANCHOR_GAP;
  const top =
    below + p.height + VIEWPORT_MARGIN <= window.innerHeight
      ? below
      : Math.max(VIEWPORT_MARGIN, a.top - p.height - ANCHOR_GAP);
  return { left, top };
}

/** 同じ場所なら前の値を返す（置き直しの再描画を起こさない）。 */
export function keepSamePosition(prev: PanelPosition | null, next: PanelPosition): PanelPosition {
  return prev !== null && prev.left === next.left && prev.top === next.top ? prev : next;
}
