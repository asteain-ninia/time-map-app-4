// 「◯◯ ▾」の板の中の欄の、Ctrl+Z・Ctrl+Y（B499）。
//
// ブラウザの文字の取り消しは画面全体で 1 本なので、いまの欄に戻す文字が無いと、前に書き替えた別の欄（年の欄）の値を
// 戻す。欄に文字が残っているかはブラウザに訊けないので、板の欄だけは打った文字の履歴をここで持ち、ブラウザの
// 取り消しを使わない。履歴は欄ごとに、板を閉じるまで持つ。矢印キーで変えた値は打った文字ではないので、履歴に数えない。
// 欄を離れている間に、ほかの部品（強調の入り切りなど）が欄の値を変えたら、履歴は前の値のものなので捨てる。

import { useEffect, type RefObject } from 'react';

import { isTextEntryElement } from './focus-guard';

interface BoardField {
  readonly input: HTMLInputElement;
  readonly undo: string[];
  readonly redo: string[];
  /** 続けて打っている間は真。続けて打った文字は 1 回で戻す。 */
  typing: boolean;
  /** 打つ直前の値（`beforeinput` で控える）。 */
  before: string;
  /** 欄を離れて表示が整った後の値。整うまでと、欄にいる間は null。 */
  left: string | null;
}

/** いま焦点のある、板の中の欄。 */
let current: BoardField | null = null;
/** 履歴から値を書き戻している最中か（自分の `input` を打鍵と数えない）。 */
let stepping = false;

export type BoardHistoryStep = 'undo' | 'redo';

/** 板の中の欄に焦点があるか（{@link stepBoardTextHistory} が受け持つ欄か）。 */
export function isBoardTextField(target: EventTarget | null): boolean {
  return current !== null && target === current.input;
}

/** 打った文字を 1 回分戻す／やり直す。戻すものが無ければ false。 */
export function stepBoardTextHistory(step: BoardHistoryStep): boolean {
  if (current === null) return false;
  const { input } = current;
  const [from, to] = step === 'undo' ? [current.undo, current.redo] : [current.redo, current.undo];
  const value = from.pop();
  if (value === undefined) return false;
  to.push(input.value);
  current.typing = false;
  stepping = true;
  try {
    // React は要素自身の `value` への代入を変更と見なさないので、元の書き込み口から書く。
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  } finally {
    stepping = false;
  }
  return true;
}

/** 開いている板（`panelRef`）の中の文字の欄を、上の履歴の対象にする。 */
export function useBoardTextHistory(panelRef: RefObject<HTMLElement>, open: boolean): void {
  useEffect(() => {
    const panel = panelRef.current;
    if (!open || panel === null) return;
    const fields = new Map<HTMLInputElement, BoardField>();
    const onFocusIn = (e: FocusEvent): void => {
      const input = e.target;
      if (!(input instanceof HTMLInputElement) || !isTextEntryElement(input)) {
        current = null;
        return;
      }
      const known = fields.get(input);
      const stale = known === undefined || (known.left !== null && known.left !== input.value);
      current = stale ? { input, undo: [], redo: [], typing: false, before: input.value, left: null } : known;
      current.typing = false;
      current.left = null;
      fields.set(input, current);
    };
    const release = (): void => {
      if (current === null || !panel.contains(current.input)) return;
      const field = current;
      current = null;
      // 欄は離れたときに自分で表示を整える（空欄を元の値へ戻すなど）ので、その後の値を控える。
      setTimeout(() => {
        if (current !== field) field.left = field.input.value;
      }, 0);
    };
    const onBeforeInput = (e: Event): void => {
      if (isBoardTextField(e.target) && current !== null) current.before = current.input.value;
    };
    const onInput = (e: Event): void => {
      if (stepping || !isBoardTextField(e.target) || current === null) return;
      // 打鍵・貼り付け・削除は種類の付いた `InputEvent`、矢印キーと上下のボタンは種類の無い `Event` で届く。
      const typed = e instanceof InputEvent && e.inputType !== '';
      if (typed && !current.typing) current.undo.push(current.before);
      current.typing = typed;
      current.redo.length = 0;
    };
    panel.addEventListener('focusin', onFocusIn);
    panel.addEventListener('focusout', release);
    panel.addEventListener('beforeinput', onBeforeInput);
    panel.addEventListener('input', onInput);
    return () => {
      release();
      panel.removeEventListener('focusin', onFocusIn);
      panel.removeEventListener('focusout', release);
      panel.removeEventListener('beforeinput', onBeforeInput);
      panel.removeEventListener('input', onInput);
    };
  }, [panelRef, open]);
}
