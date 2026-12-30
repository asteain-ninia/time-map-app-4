// ダイアログを出す部品が、出ていることを自分で伝える。ダイアログが出ている間は、ツールや地図の
// キーを止める。App 側の一覧に書き足す形にすると、足し忘れたダイアログの後ろで Ctrl+Z などが動く。
// 伝え漏れは `modal-registration.test.tsx` が調べる。

import { useLayoutEffect } from 'react';

/**
 * `open` が真の間だけ「出ている」と伝える。閉じたときと、部品が外れたときに取り消す。
 *
 * 描画の確定と同時に伝える。遅れると、その間の入力が、後ろの地図やツールに効く。
 * `onModalChange` が無ければ（単体テストなど）何もしない。
 */
export function useModalRegistration(
  onModalChange: ((open: boolean) => void) | undefined,
  open: boolean,
): void {
  useLayoutEffect(() => {
    if (onModalChange === undefined || !open) return undefined;
    onModalChange(true);
    return () => {
      onModalChange(false);
    };
  }, [onModalChange, open]);
}
