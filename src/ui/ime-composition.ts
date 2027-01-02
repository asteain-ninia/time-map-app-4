// 日本語変換の最中の Enter と Escape を、入力欄の「保存」「閉じる」と取り違えないための判定。
//
// `KeyboardEvent.isComposing` は環境によって付かないので、compositionstart / compositionend で
// 自前のフラグも立てる。変換を確定する keydown が compositionend の後に届く環境（Safari など）でも
// `keyCode === 229` は残るので、それも変換中とみなす。

import { useMemo, useRef, type KeyboardEvent } from 'react';

export interface ImeComposition {
  /**
   * `<input {...handlers}>` のように渡す。変換中に欄の外を押すと compositionend が
   * 発生しないことがあるので、`onBlur` でもフラグを下ろす。自前の `onBlur` を持つ欄は、その中で
   * {@link reset} を呼ぶ。
   */
  readonly handlers: {
    readonly onCompositionStart: () => void;
    readonly onCompositionEnd: () => void;
    readonly onBlur: () => void;
  };
  /**
   * 変換中のフラグを下ろす。変換中に欄そのものが消えると、blur も compositionend も発生しないので、
   * 欄を再表示する側が呼ぶ。
   */
  readonly reset: () => void;
  /** この keydown が変換中（変換の確定・取り消し）の打鍵か。 */
  readonly isComposing: (e: KeyboardEvent<HTMLElement>) => boolean;
  /** document で直接受ける keydown 用の、同じ判定。 */
  readonly isComposingNative: (e: globalThis.KeyboardEvent) => boolean;
}

/**
 * 変換中かの判定。入力欄の部品では、フラグの持ち方までそろえた {@link useImeComposition} を
 * 使う。
 */
export function isImeComposingKey(
  e: KeyboardEvent<HTMLElement> | globalThis.KeyboardEvent,
  composing: boolean,
): boolean {
  const native = 'nativeEvent' in e ? e.nativeEvent : e;
  return composing || native.isComposing || native.keyCode === 229;
}

/** 1 つの入力欄（または同時に 1 つしか変換できない入力欄の組）の、変換中かどうかの状態と判定。 */
export function useImeComposition(): ImeComposition {
  const composingRef = useRef(false);
  return useMemo(
    () => ({
      handlers: {
        onCompositionStart: () => {
          composingRef.current = true;
        },
        onCompositionEnd: () => {
          composingRef.current = false;
        },
        onBlur: () => {
          composingRef.current = false;
        },
      },
      reset: () => {
        composingRef.current = false;
      },
      isComposing: (e: KeyboardEvent<HTMLElement>) => isImeComposingKey(e, composingRef.current),
      isComposingNative: (e: globalThis.KeyboardEvent) => isImeComposingKey(e, composingRef.current),
    }),
    [],
  );
}
