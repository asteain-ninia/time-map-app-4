// 文字の欄にフォーカスがあるか。
//
// フォーカスは React の状態ではないので、`focusin` / `focusout` を文書全体で聞く。ウィンドウが前に
// 戻ったときも読み直す。後ろにある間に欄が消えると、Electron では `focusout` が来ない。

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
    // `focusout` は次のフォーカスが当たる前に起きるので、少し遅らせて読む。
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
