// 確認の画面の背後を覆う層を押したときに、フォーカスを画面の中に残す。

import type { PointerEvent } from 'react';

/**
 * 背後を覆う層の `onPointerDown`（または `onPointerDownCapture`）に渡す。何もしないと、押した所にフォーカスを
 * 受ける部品が無いのでフォーカスが `body` へ移り、Esc と Tab が画面に届かなくなる。`preventDefault` で移動を止め、
 * 既に画面の外にあれば画面へ戻す。画面は、覆う層と同じ親の中にある `aria-modal="true"` の要素である。
 */
export function keepFocusOnBackdropPress(e: PointerEvent<HTMLElement>): void {
  e.preventDefault();
  const active = document.activeElement;
  if (active !== null && active !== document.body && active.closest('[aria-modal="true"]') !== null) return;
  const dialogs = e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[aria-modal="true"]');
  dialogs?.[dialogs.length - 1]?.focus();
}
