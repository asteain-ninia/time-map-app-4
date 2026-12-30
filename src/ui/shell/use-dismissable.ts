// 一時的に開くパネルの閉じ方。`OptionPopover` と時刻の吹き出しが使う。
//
//   - 背面を覆う要素は置かず、文書の `pointerdown` の捕捉段と Escape で閉じる。
//   - `closeKey` が変わったら閉じる。
//   - 開閉を呼び出し側へ知らせる。

import { useEffect, useRef, type RefObject } from 'react';

import { isImeComposingKey } from '../ime-composition';

export interface DismissableOptions {
  /** いま開いているか。 */
  readonly open: boolean;
  /** 閉じる。 */
  readonly close: () => void;
  /** 状態の指紋。変わったら閉じる（作法 4）。 */
  readonly closeKey: string;
  /** 「中」と見なす要素（ここを押しても閉じない）。 */
  readonly insideRefs: readonly RefObject<HTMLElement | null>[];
  /** 開閉の報せ（作法 5）。 */
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  /** Escape で閉じたあとにすること（焦点を戻すなど）。 */
  readonly onEscape?: (() => void) | undefined;
}

export function useDismissable(options: DismissableOptions): void {
  // 最新の値は ref から読む。依存配列に入れると、呼び出し側が新しい関数を渡すたびにクリーンアップ
  // 処理が実行され、開いている状態なのに false が通知される。
  const latest = useRef(options);
  latest.current = options;
  const { open, closeKey } = options;

  // 部品が消えるときも、閉じたと通知する。通知しないと、キーボード操作がパネルに
  // 奪われたままになる。
  useEffect(() => {
    latest.current.onOpenChange?.(open);
  }, [open]);
  useEffect(
    () => () => {
      latest.current.onOpenChange?.(false);
    },
    [],
  );

  useEffect(() => {
    if (!open) return;
    const isInside = (target: Node): boolean =>
      latest.current.insideRefs.some((r) => r.current?.contains(target) === true);
    const onPointerDown = (e: PointerEvent): void => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (isInside(target)) return;
      latest.current.close();
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      // 日本語変換を取り消す Esc は、閉じる操作ではない。
      if (e.key !== 'Escape' || isImeComposingKey(e, false)) return;
      e.stopPropagation();
      e.preventDefault();
      latest.current.close();
      latest.current.onEscape?.();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const closeKeyRef = useRef(closeKey);
  useEffect(() => {
    const prev = closeKeyRef.current;
    closeKeyRef.current = closeKey;
    if (!open) return;
    if (prev === closeKey) return;
    latest.current.close();
  }, [open, closeKey]);
}
