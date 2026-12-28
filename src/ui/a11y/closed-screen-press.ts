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
 * 押下を受ける「画面」。オーバーレイの無いポップオーバー（`role="dialog"`）とメニューも、押すと閉じて 2 回目の操作が
 * 背後に通るため対象に含める。`data-press-screen` は、これらの role を持たないまま押すと閉じる要素（設定画面内で切り
 * 替わる確認・初回ガイド・時間軸でまとまった歴史の錨の一覧）に付ける属性。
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
  /** 預かっている `pointerdown` と、その宛先。あれば、押した時点で直前の画面が消えていた。 */
  let held: { readonly event: PointerEvent; readonly target: EventTarget } | null = null;
  let replaying = false;
  /** いまの押下を止めているか。続く離し・クリックも止める。 */
  let swallowing = false;
  /** いまの押下の `pointerdown` を部品が断ったか。続く `mousedown` と `mouseup` だけを止める。 */
  let refused = false;

  /** 直前の画面が消えたか。オプションバーの吹き出しは、閉じても `hidden` で文書に残る。 */
  const screenGone = (): boolean =>
    pressed !== null && (!pressed.isConnected || pressed.closest('[hidden]') !== null);

  const onPointerDown = (e: PointerEvent): void => {
    if (replaying) return;
    swallowing = false;
    refused = false;
    held = null;
    // 対象にするのは、直後に `mousedown` が続くマウス操作だけ。タッチやペンでは `mousedown` が離した後に来るか
    // 発生しないため、保留すると押下中の操作が効かず、再表示した際に押されたままの状態になる。
    if (e.pointerType !== 'mouse' || e.target === null || !screenGone()) return;
    held = { event: e, target: e.target };
    e.stopImmediatePropagation();
  };

  const onMouseDown = (e: MouseEvent): void => {
    const waiting = held;
    held = null;
    if (waiting === null) {
      // `pointerdown` を通した押下は、最後まで通す。その `pointerdown` でポップオーバーが
      // 閉じることがあるため、画面が消えたかをここで再判定すると、押下だけが届いて解放が届かなくなる。
      // 止めた押下の途中で別のボタンを押した場合は `pointerdown` が発生しないため、同じ押下として止める。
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
    // 本物なら、`pointerdown` を断った押下には `mousedown` と `mouseup` が来ない。
    if (again.defaultPrevented) {
      refused = true;
      stop(e);
    }
  };

  const onFollow = (e: Event): void => {
    // 鍵盤の Enter・Space で押したボタンの `click` は detail が 0 で、連打の続きではない。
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
