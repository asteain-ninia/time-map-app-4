// 閉じた画面へのダブルクリックの続きを、下の画面へ届かせない。
//
// ［キャンセル］などをダブルクリックすると、1 回目で画面が閉じ、2 回目は真下の部品に当たる。
// 画面ごとに止めると、新しい画面で漏れるので、`window` の 1 か所で止める。起動のときに
// `main.tsx` が 1 回だけ付ける。
//
// 止めるのは、連打の続き（`MouseEvent.detail` が 2 以上）で、直前に押した画面がもう
// 出ていないときだけ。時間と場所で見分けると、同じ場所の普通の 1 回まで止めてしまう。
//
// `pointerdown` の `detail` は常に 0 で、連打かは次の `mousedown` まで分からない。直前の画面が
// 消えているときの `pointerdown` は、いったん止めておき、連打でなければ同じ中身で出し直す。
// `preventDefault` すると `mousedown` が来なくなるので、伝わるのだけを止める。

/**
 * 押下を受け付ける「画面」。押すと閉じるポップオーバーとメニューも含める。`data-press-screen` は、
 * これらの role はないが、押すと閉じる要素（設定の中の確認・初回ガイドなど）に付ける。
 */
const SCREEN_SELECTOR = '[aria-modal="true"], [role="dialog"], [role="menu"], [data-press-screen]';

/** 押された要素が属する画面。背面の覆いは画面の中ではなく隣にあるので、隣も確認する。 */
function screenOf(target: EventTarget | null): Element | null {
  if (!(target instanceof Element)) return null;
  return (
    target.closest(SCREEN_SELECTOR) ??
    target.parentElement?.querySelector(':scope > [aria-modal="true"]') ??
    null
  );
}

function stop(e: Event): void {
  e.preventDefault();
  e.stopImmediatePropagation();
}

/** 窓に見張りを張る。返した関数で外す。 */
export function installClosedScreenPressGuard(view: Window): () => void {
  /** 直前に届けた押下を受けた画面。 */
  let pressed: Element | null = null;
  /** 止めてある `pointerdown` と、その宛先。 */
  let held: { readonly event: PointerEvent; readonly target: EventTarget } | null = null;
  let replaying = false;
  /** いまの押下を止めているか。続く離し・クリックも止める。 */
  let swallowing = false;
  /**
   * 今の押下の `pointerdown` を部品が断ったか。断ったら、続く `mousedown` と `mouseup` を
   * 止める。
   */
  let refused = false;

  /** 直前の画面が消えたか。オプションバーの吹き出しは、閉じても `hidden` で残る。 */
  const screenGone = (): boolean =>
    pressed !== null && (!pressed.isConnected || pressed.closest('[hidden]') !== null);

  const onPointerDown = (e: PointerEvent): void => {
    if (replaying) return;
    swallowing = false;
    refused = false;
    held = null;
    // 対象はマウスだけ。タッチとペンでは `mousedown` が離した後に来るので、止めておくと、
    // 押している間の操作が効かない。
    if (e.pointerType !== 'mouse' || e.target === null || !screenGone()) return;
    held = { event: e, target: e.target };
    e.stopImmediatePropagation();
  };

  const onMouseDown = (e: MouseEvent): void => {
    const waiting = held;
    held = null;
    if (waiting === null) {
      // `pointerdown` を通したら、最後まで通す。途中で調べ直すと、押したことだけが届き、
      // 離したことが届かなくなる。
      if (swallowing || refused) stop(e);
      else pressed = screenOf(e.target);
      return;
    }
    if (e.detail >= 2) {
      // 3 回目以降も同じ連打なので、`pressed` は消えた画面のまま持ち続ける。
      swallowing = true;
      stop(e);
      return;
    }
    pressed = screenOf(e.target);
    const again = new PointerEvent('pointerdown', waiting.event);
    replaying = true;
    try {
      waiting.target.dispatchEvent(again);
    } finally {
      replaying = false;
    }
    // 本物の `pointerdown` でも、断られたら `mousedown` と `mouseup` は来ない。
    if (again.defaultPrevented) {
      refused = true;
      stop(e);
    }
  };

  const onFollow = (e: Event): void => {
    // キーボードで押したボタンの `click` は detail が 0 で、連打の続きではない。
    if (e.type === 'click' && (e as MouseEvent).detail === 0) return;
    if (swallowing || (refused && e.type === 'mouseup')) stop(e);
  };

  const FOLLOW = ['pointerup', 'mouseup', 'click', 'dblclick'] as const;
  view.addEventListener('pointerdown', onPointerDown, true);
  view.addEventListener('mousedown', onMouseDown, true);
  for (const type of FOLLOW) view.addEventListener(type, onFollow, true);
  return () => {
    view.removeEventListener('pointerdown', onPointerDown, true);
    view.removeEventListener('mousedown', onMouseDown, true);
    for (const type of FOLLOW) view.removeEventListener(type, onFollow, true);
  };
}
