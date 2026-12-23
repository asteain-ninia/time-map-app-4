// 文字と数値の欄への打鍵を、ブラウザと同じ順のイベントで真似る（文字の Ctrl+Z の検査用）。
import { fireEvent } from '@testing-library/react';

export type TextField = HTMLInputElement | HTMLTextAreaElement;

/** 要素自身の書き込み口を通さずに値を書く（ブラウザの打鍵と同じく、React に変更と見せる）。 */
function write(field: TextField, value: string): void {
  const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(field, value);
}
/** 1 回打った結果（ブラウザは `beforeinput` の後に値を変え、種類の付いた `input` を出す）。 */
export function typeInto(field: TextField, value: string, inputType = 'insertText', isComposing = false): void {
  fireEvent(field, new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType, isComposing }));
  write(field, value);
  fireEvent(field, new InputEvent('input', { bubbles: true, inputType, isComposing }));
}
/** 矢印キー・上下のボタン（種類の無い `Event`）。 */
export function spinInto(field: TextField, value: string): void {
  write(field, value);
  fireEvent(field, new Event('input', { bubbles: true }));
}
/** 打鍵を送る。止まらなければ、ブラウザと同じく文字の取り消しの合図を出す。 */
export function pressHistoryKey(key: 'z' | 'y', on: HTMLElement, init: KeyboardEventInit = {}): { readonly browserUndo: boolean } {
  const down = new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true, ...init });
  fireEvent(on, down);
  if (down.defaultPrevented) return { browserUndo: false };
  const before = new InputEvent('beforeinput', {
    bubbles: true,
    cancelable: true,
    inputType: key === 'z' ? 'historyUndo' : 'historyRedo',
  });
  fireEvent(on, before);
  return { browserUndo: !before.defaultPrevented };
}
/** ブラウザの文字の取り消しが止まったときの {@link pressHistoryKey} の答え。 */
export const BLOCKED = { browserUndo: false };
