// `Ctrl` を押している間は既存の頂点への吸着を切る道具（地物の追加、穴・飛び地、穴あけ）が、`Ctrl` の押し離しを聞く口。
//
// 吸着の予告はカーソルの位置で決まるので、カーソルを動かさずに `Ctrl` だけを押し離ししたときにも、同じ位置の予告を
// 出し直す。ウィンドウから焦点が外れたら、離したことを聞けないので予告ごと片付ける。聞くだけで、キーは横取りしない
// （配置のときの `Ctrl` は、クリックのイベント自身から読む）。

import { useEffect, useRef } from 'react';

/**
 * `active` の間、`Ctrl` キーの押し離しで `onControl`（引数は押しているか）を、ウィンドウの blur で `onBlur` を呼ぶ。
 * 呼ぶのは、その時点で最後に渡された関数。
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
