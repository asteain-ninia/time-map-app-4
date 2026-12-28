// UI layer (U20 / shell): 「いま文字を打っているか」を 1 か所で観測する hook（増分 5c）。
//
// 鍵盤の持ち主（`focus-owner.ts`）の入力の 1 つ。**判定は `focus-guard` の 1 本を通す**
// ―― `tagName === 'INPUT'` のような写しを増やすと、`contenteditable` や `select` の
// 扱いが場所ごとに食い違う（教訓 5.13 / 5.44）。
//
// **なぜ hook が要るか**: `document.activeElement` は React の状態ではないので、
// 焦点が動いても再レンダーは起きない。`focusin` / `focusout` を文書全体で 1 回だけ
// 聞いて、変わったときだけ真偽値を更新する。
//
// **窓が前に戻ったときも読み直す**（B450）。窓が後ろにある間は、焦点のある欄が消えても
// ブラウザは `focusout` を出さない（Electron の実機で確認）。名前の欄で Enter を押して保存が
// 終わる前に別の窓へ移ると、欄は無いのに「文字の欄に居る」が残り、描いている途中の Delete が
// 止まらずに地物の削除へ届いていた。

import { useEffect, useState } from 'react';

import { isTextEntryElement } from './focus-guard';

function textFocusedNow(): boolean {
  if (typeof document === 'undefined') return false;
  const el = document.activeElement;
  return el instanceof Element && isTextEntryElement(el);
}

export function useTextFocused(): boolean {
  const [focused, setFocused] = useState<boolean>(() => textFocusedNow());

  useEffect(() => {
    const update = (): void => {
      setFocused((prev) => {
        const now = textFocusedNow();
        return prev === now ? prev : now;
      });
    };
    // `focusout` は次のフォーカスが当たる **前** に発生するので、そのまま読むと一瞬 false になる。
    // マイクロタスクに遅延させて移動先のフォーカスを読む（入力欄から入力欄へ移るあいだにフォーカス
    // 所有者が地図へ戻ってしまうのを防ぐ）。
    const onFocusOut = (): void => {
      queueMicrotask(update);
    };
    document.addEventListener('focusin', update, true);
    document.addEventListener('focusout', onFocusOut, true);
    window.addEventListener('focus', update);
    update();
    return () => {
      document.removeEventListener('focusin', update, true);
      document.removeEventListener('focusout', onFocusOut, true);
      window.removeEventListener('focus', update);
    };
  }, []);

  return focused;
}
