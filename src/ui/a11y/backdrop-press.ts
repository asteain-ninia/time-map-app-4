// 確認の画面の背後を覆う層を押したときに、フォーカスを画面の中に残す。

import type { PointerEvent } from 'react';

/**
 * 背後を覆う層の `onPointerDown`（または `onPointerDownCapture`）に渡す。何もしないと、押した所にフォーカスを
 * 受ける部品が無いのでフォーカスが `body` へ移り、Esc と Tab が画面に届かなくなる。`preventDefault` で移動を止め、
 * 既に画面の外にあれば画面へ戻す。画面は、覆う層と同じ親の中にある `aria-modal="true"` の要素である。下に重なった
 * 別の画面にフォーカスが残っているときも、画面の外にあると扱う。
 */
export function keepFocusOnBackdropPress(e: PointerEvent<HTMLElement>): void {
  e.preventDefault();
  const dialogs = Array.from(
    e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[aria-modal="true"]') ?? [],
  );
  if (dialogs.some((dialog) => dialog.contains(document.activeElement))) return;
  dialogs[dialogs.length - 1]?.focus();
}
