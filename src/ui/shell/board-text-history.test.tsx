// B499: 「◯◯ ▾」の板の中の欄の Ctrl+Z・Ctrl+Y。打った文字だけを戻し、無ければ断りを言い、どちらでもブラウザの
// 文字の取り消し（板の外の欄まで戻す）は使わない。ブラウザの取り消しで実際に年の欄が戻ることは E2E で見る。
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EDIT_MODE } from '../state/session';
import { COMMAND_ID, CommandRegistry } from './commands';
import { buildDefaultKeymap } from './default-keymap';
import { DepthNumberInput } from './DepthNumberInput';
import { OptionPopover } from './OptionPopover';
import { useShortcuts } from './useShortcuts';

const KEYMAP = buildDefaultKeymap();
const REGISTRY = new CommandRegistry();
const refusal = vi.fn(() => true);

function Host(): JSX.Element {
  const [depth, setDepth] = useState(2);
  useShortcuts({ keymap: KEYMAP, registry: REGISTRY, mode: EDIT_MODE.Edit, suspended: true, onSuspendedRefusal: refusal });
  return (
    <>
      <OptionPopover
        label="板"
        buttonTestId="open"
        panelTestId="panel"
        buttonClassName=""
        panelClassName=""
        ariaLabel="板"
        closeKey=""
      >
        {() => (
          <DepthNumberInput testId="depth" ariaLabel="深さ" disabled={false} value={depth} onCommit={setDepth} />
        )}
      </OptionPopover>
      <input type="text" data-testid="outside" defaultValue="" />
      <button type="button" data-testid="reset" onClick={() => setDepth(0)} />
    </>
  );
}

const field = (): HTMLInputElement => screen.getByTestId<HTMLInputElement>('depth');

/** 1 文字打った結果（ブラウザは `beforeinput` の後に値を変え、種類の付いた `input` を出す）。 */
function typeTo(value: string): void {
  fireEvent(field(), new InputEvent('beforeinput', { bubbles: true, inputType: 'insertText' }));
  fireEvent.input(field(), { target: { value }, inputType: 'insertText' });
}
/** 矢印キー・上下のボタン（種類の無い `Event`）。 */
function spinTo(value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), value);
  fireEvent(field(), new Event('input', { bubbles: true }));
}
/** 欄を離れた後の表示が整うのを待つ。 */
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
/** 打鍵を送り、ブラウザの既定の動きが止まったかを返す。 */
function press(key: 'z' | 'y', on: HTMLElement = field()): boolean {
  const e = new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true });
  fireEvent(on, e);
  return e.defaultPrevented;
}

beforeEach(() => {
  refusal.mockClear();
  render(<Host />);
  fireEvent.click(screen.getByTestId('open'));
  field().focus();
});
afterEach(() => cleanup());

describe('板の中の欄の Ctrl+Z・Ctrl+Y（B499）', () => {
  it('何も打っていなければ、断りを言い、既定の動きを止める', () => {
    expect(press('z')).toBe(true);
    expect(refusal).toHaveBeenCalledWith(COMMAND_ID.EditUndo, expect.anything());
    expect(press('y')).toBe(true);
    expect(refusal).toHaveBeenCalledWith(COMMAND_ID.EditRedo, expect.anything());
    expect(field()).toHaveValue(2);
  });

  it('続けて打った文字は 1 回で戻り、戻し切った後のもう 1 回は断りを言う。Ctrl+Y でやり直せる', () => {
    typeTo('24');
    typeTo('245');
    expect(press('z')).toBe(true);
    expect(field()).toHaveValue(2);
    expect(refusal).not.toHaveBeenCalled();
    expect(press('z')).toBe(true);
    expect(refusal).toHaveBeenCalledTimes(1);
    expect(field()).toHaveValue(2);
    expect(press('y')).toBe(true);
    expect(field()).toHaveValue(245);
    expect(press('y')).toBe(true);
    expect(field()).toHaveValue(245);
    expect(refusal).toHaveBeenCalledTimes(2);
  });

  it('矢印キーで変えた値は打った文字ではないので、戻さずに断りを言う', () => {
    spinTo('3');
    expect(field()).toHaveValue(3);
    expect(press('z')).toBe(true);
    expect(field()).toHaveValue(3);
    expect(refusal).toHaveBeenCalledTimes(1);
  });

  it('打った後に矢印キーで変えたときは、打つ前の値へ戻る', () => {
    typeTo('24');
    spinTo('25');
    expect(press('z')).toBe(true);
    expect(field()).toHaveValue(2);
  });

  it('ほかの部品へ移って戻っても打った文字を戻せる。板を閉じたら忘れる', () => {
    typeTo('24');
    screen.getByTestId('open').focus();
    field().focus();
    expect(press('z')).toBe(true);
    expect(field()).toHaveValue(2);
    expect(refusal).not.toHaveBeenCalled();

    typeTo('24');
    screen.getByTestId('open').focus();
    fireEvent.click(screen.getByTestId('open'));
    fireEvent.click(screen.getByTestId('open'));
    field().focus();
    expect(press('z')).toBe(true);
    expect(field()).toHaveValue(24);
    expect(refusal).toHaveBeenCalledTimes(1);
  });

  it('欄を離れている間に外から値が変わったら、前の値の履歴で書き戻さない', async () => {
    typeTo('45');
    press('z');
    screen.getByTestId('open').focus();
    await settled();
    fireEvent.click(screen.getByTestId('reset'));
    expect(field()).toHaveValue(0);
    field().focus();
    expect(press('y')).toBe(true);
    expect(field()).toHaveValue(0);
    expect(refusal).toHaveBeenCalledTimes(1);
  });

  it('離れたときに欄が自分で表示を整えても、打った文字は戻せる', async () => {
    typeTo('045');
    screen.getByTestId('open').focus();
    await settled();
    field().focus();
    expect(press('z')).toBe(true);
    expect(field()).toHaveValue(2);
    expect(refusal).not.toHaveBeenCalled();
  });

  it('板の外の欄の Ctrl+Z は、今までどおりその欄の文字の取り消しに任せる', () => {
    typeTo('24');
    const outside = screen.getByTestId('outside');
    outside.focus();
    expect(press('z', outside)).toBe(false);
    expect(refusal).not.toHaveBeenCalled();
    expect(field()).toHaveValue(24);
  });
});
