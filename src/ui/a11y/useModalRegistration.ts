// ダイアログを表示するコンポーネント自身が、表示中であることを登録する。ダイアログが出ている間は、
// ツールや地図のキー操作を止める。App 側の一覧に追加する形にすると、追加し忘れたダイアログの背後で
// Ctrl+Z などが動く。登録漏れは `modal-registration.test.tsx` で検査する。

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
