// UI layer: **日本語変換（IME）の最中の打鍵を、欄の Enter / Escape と取り違えない**ための 1 本。
//
// 変換を確定する Enter・変換を取り消す Escape は、欄の「保存」「跳ぶ」「閉じる」ではない。
// `KeyboardEvent.isComposing` は環境によって載らないので、compositionstart / compositionend で
// 立てる自前の印とどちらかで見る。さらに、変換確定の keydown が compositionend の後に
// `isComposing: false` で届く環境（Safari など）でも `keyCode === 229`（IME 処理中の印）は残るので、
// それも変換中として扱う。
//
// 素性欄の名前・種別・参照名、時刻レールの年の欄、一覧のその場の名前・種別の欄、地物へ跳ぶ欄が
// 同じこの 1 本を通す（検証の指摘 D1。欄ごとに写すと、新しい欄で抜ける）。

import { useMemo, useRef, type KeyboardEvent } from 'react';

/** 欄に渡す compositionstart / compositionend / blur の口と、「変換中か」の判定。 */
export interface ImeComposition {
  /**
   * `<input {...handlers}>` のように渡す。`onBlur` は印を下ろす（変換中に欄の外を押すと compositionend が
   * 来ないまま焦点が外れ、印が立ったまま残る。GPT の審査）。自前の `onBlur` を持つ欄は、その中で
   * {@link reset} を呼ぶ。
   */
  readonly handlers: {
    readonly onCompositionStart: () => void;
    readonly onCompositionEnd: () => void;
    readonly onBlur: () => void;
  };
  /**
   * 印を下ろす。欄が描かれ直す（板を開き直す）とき・焦点が外れるときに呼ぶ。変換中に欄そのものが
   * 消されると blur も compositionend も来ないので、欄を出し直す側が呼ぶ。
   */
  readonly reset: () => void;
  /** この keydown が変換中（変換の確定・取り消し）の打鍵か。 */
  readonly isComposing: (e: KeyboardEvent<HTMLElement>) => boolean;
  /** 同じ判定を、document で直に聞く生の keydown に対して。 */
  readonly isComposingNative: (e: globalThis.KeyboardEvent) => boolean;
}

/**
 * 「変換中か」の判定そのもの。自前の印（`composing`）‖ `isComposing` ‖ `keyCode === 229`。
 * 欄の部品は {@link useImeComposition} を使い、印の持ち方まで揃える。
 */
export function isImeComposingKey(
  e: KeyboardEvent<HTMLElement> | globalThis.KeyboardEvent,
  composing: boolean,
): boolean {
  const native = 'nativeEvent' in e ? e.nativeEvent : e;
  return composing || native.isComposing || native.keyCode === 229;
}

/** 1 つの欄（または同時に 1 つしか変換できない欄の組）の、変換中の印と判定。 */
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
