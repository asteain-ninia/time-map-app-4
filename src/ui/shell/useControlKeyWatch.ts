// `Ctrl` の押し離しを聞く。`Ctrl` を押している間は吸着を切るので、カーソルを動かさなくても吸着の
// 予告を出し直すために使う。
//
// ウィンドウからフォーカスが外れると離したことが分からないので、予告を消す。キーは横取りしない。

import { useEffect, useRef } from 'react';

/**
 * `active` の間、`Ctrl` の押し離しで `onControl`（引数は押しているか）を、ウィンドウの blur で
 * `onBlur` を呼ぶ。
 */
export function useControlKeyWatch(
  active: boolean,
  onControl: (ctrlKey: boolean) => void,
  onBlur: () => void,
): void {
  const controlRef = useRef(onControl);
  controlRef.current = onControl;
  const blurRef = useRef(onBlur);
  blurRef.current = onBlur;
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Control') controlRef.current(e.ctrlKey);
    };
    const onWindowBlur = (): void => blurRef.current();
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKey, true);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [active]);
}
