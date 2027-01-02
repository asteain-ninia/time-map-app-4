// テキスト欄と数値欄へのキー入力を、ブラウザと同じ順のイベントで再現する（テキストの Ctrl+Z の
// テスト用）。
import { fireEvent } from '@testing-library/react';

export type TextField = HTMLInputElement | HTMLTextAreaElement;

/** 要素自身のセッターを通さずに値を書き込む（ブラウザのキー入力と同様に、React に変更として認識させる）。 */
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
/** キー入力を送る。キャンセルされなければ、ブラウザと同様にテキストの取り消しイベントを発火する。 */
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
