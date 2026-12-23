// UI layer (a11y): **閉じた画面へのダブルクリックの続きを、下の画面へ届かせない**（B511）。
//
// ［キャンセル］などをダブルクリックすると、1 回目で画面と背面の覆いが外れ、2 回目は真下の部品（時間軸の
// つまみ・地図の道具・次の確認のボタン）に落ちる。画面ごとに止めると次に足した画面で漏れるので、窓の捕捉段の
// 1 か所で止める（教訓 5.75 と同じ考え方）。起動のときに `main.tsx` が 1 回だけ張る。
//
// **見分け方**: 同じ連打の続き（`MouseEvent.detail` が 2 以上）で、直前の押下を受けた画面がもう出ていないとき
// だけ止める。間隔とずれの判定は OS に任せるので、閉じた直後の普通の 1 回（detail は 1）も、残っている画面での
// 連打も止めない。経過時間と場所で見分ける形は、同じ場所の普通の 1 回まで奪うので採らない。
//
// **`pointerdown` は預かってから決める**: `pointerdown` の `detail` は常に 0 で、連打かどうかは直後の
// `mousedown` まで分からない。一方で時間軸のつまみと地図は `pointerdown` で動く。そこで、直前の画面が消えて
// いるときの `pointerdown` だけを止めて預かり、続く `mousedown` が連打なら捨て、普通の 1 回なら同じ中身で
// 出し直す。`pointerdown` を `preventDefault` すると `mousedown` が来なくなるので、伝わるのを止めるだけにする。

/**
 * 押下を受ける「画面」。覆いの無い吹き出し（`role="dialog"`）とメニューも、押すと閉じて 2 回目が下に落ちるので数える。
 * `data-press-screen` は、これらの役割を持たないまま押すと消えるもの（設定の画面の中で入れ替わる問い・初回の
 * ガイド・時間軸でまとまった歴史の錨の一覧）が名乗る印。
 */
const SCREEN_SELECTOR = '[aria-modal="true"], [role="dialog"], [role="menu"], [data-press-screen]';

/** 押された所が属する画面。背面の覆いは画面の中ではなく隣に居るので、隣も見る。 */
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
  /** 預かっている `pointerdown` と、その宛先。 */
  let held: { readonly event: PointerEvent; readonly target: EventTarget } | null = null;
  let replaying = false;
  /** いまの押下を止めているか。続く離し・クリックも止める。 */
  let swallowing = false;

  /** 直前の画面が消えたか。オプションバーの吹き出しは、閉じても `hidden` で文書に残る。 */
  const screenGone = (): boolean =>
    pressed !== null && (!pressed.isConnected || pressed.closest('[hidden]') !== null);

  const onPointerDown = (e: PointerEvent): void => {
    if (replaying) return;
    swallowing = false;
    held = null;
    // 預かるのは、すぐ後に `mousedown` が続くマウスとペンだけ。指の `mousedown` は離した後に来るので、
    // 預かると押している間の操作が効かない。
    if (!screenGone() || !['mouse', 'pen'].includes(e.pointerType) || e.target === null) return;
    held = { event: e, target: e.target };
    e.stopImmediatePropagation();
  };

  const onMouseDown = (e: MouseEvent): void => {
    const waiting = held;
    held = null;
    if (e.detail >= 2 && screenGone()) {
      // 3 回目以降も同じ連打なので、`pressed` は消えた画面のまま持ち続ける。
      swallowing = true;
      stop(e);
      return;
    }
    pressed = screenOf(e.target);
    if (waiting === null) return;
    const again = new PointerEvent('pointerdown', waiting.event);
    replaying = true;
    try {
      waiting.target.dispatchEvent(again);
    } finally {
      replaying = false;
    }
    // 本物なら、`pointerdown` を断った部品には `mousedown` が来ない。
    if (again.defaultPrevented) stop(e);
  };

  const onFollow = (e: Event): void => {
    // 鍵盤の Enter・Space で押したボタンの `click` は detail が 0 で、連打の続きではない。
    if (!swallowing || (e.type === 'click' && (e as MouseEvent).detail === 0)) return;
    stop(e);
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
