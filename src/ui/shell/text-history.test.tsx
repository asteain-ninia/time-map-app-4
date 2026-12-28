// B499・B507: テキスト・数値の入力欄における Ctrl+Z・Ctrl+Y。その欄に入力した文字だけを戻し、ブラウザの取り消し（別の
// 欄まで戻す）はどこでも使わない。ブラウザの取り消しで実際に年の欄が戻ることは E2E（`text-undo-per-field.spec.ts`）で
// 確認する。
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BLOCKED, pressHistoryKey as press, spinInto as spin, typeInto as type, type TextField } from '../../test-support/text-typing';
import { EDIT_MODE } from '../state/session';
import { COMMAND_ID, CommandRegistry } from './commands';
import { buildDefaultKeymap } from './default-keymap';
import { OptionPopover } from './OptionPopover';
import { useShortcuts } from './useShortcuts';

const KEYMAP = buildDefaultKeymap();
const refusal = vi.fn();
const mapUndo = vi.fn();
const mapRedo = vi.fn();
const REGISTRY = new CommandRegistry();
REGISTRY.register(COMMAND_ID.EditUndo, { run: mapUndo });
REGISTRY.register(COMMAND_ID.EditRedo, { run: mapRedo });

const get = (id: string): TextField => screen.getByTestId<TextField>(id);

beforeEach(() => vi.clearAllMocks());
afterEach(() => cleanup());

describe('板の中の欄（B499）', () => {
  function Host(): JSX.Element {
    const [depth, setDepth] = useState(2);
    useShortcuts({ keymap: KEYMAP, registry: REGISTRY, mode: EDIT_MODE.Edit, suspended: true, onSuspendedRefusal: refusal });
    return (
      <OptionPopover
        label="板"
        buttonTestId="open"
        panelTestId="panel"
        buttonClassName=""
        panelClassName=""
        ariaLabel="板"
        closeKey=""
      >
        {() => <input type="number" data-testid="depth" value={depth} onChange={(e) => setDepth(Number(e.target.value))} />}
      </OptionPopover>
    );
  }
  const field = (): TextField => get('depth');

  beforeEach(() => {
    render(<Host />);
    fireEvent.click(screen.getByTestId('open'));
    field().focus();
  });

  it('何も打っていなければ、断りを言い、ブラウザの取り消しを止める', () => {
    expect(press('z', field())).toEqual(BLOCKED);
    expect(refusal).toHaveBeenCalledWith(COMMAND_ID.EditUndo, expect.anything());
    expect(press('y', field())).toEqual(BLOCKED);
    expect(refusal).toHaveBeenCalledWith(COMMAND_ID.EditRedo, expect.anything());
    expect(field()).toHaveValue(2);
  });

  it('焦点が板のボタンにあっても、ブラウザの取り消しを止める。押しっぱなしでも同じ', () => {
    const button = screen.getByTestId('open');
    button.focus();
    expect(press('z', button)).toEqual(BLOCKED);
    expect(press('z', button, { repeat: true })).toEqual(BLOCKED);
    expect(refusal).toHaveBeenCalledTimes(1);
  });

  it('続けて打った文字は 1 回で戻り、戻し切った後のもう 1 回は断りを言う。Ctrl+Y でやり直せる', () => {
    type(field(), '24');
    type(field(), '245');
    press('z', field());
    expect(field()).toHaveValue(2);
    expect(refusal).not.toHaveBeenCalled();
    press('z', field());
    expect(refusal).toHaveBeenCalledTimes(1);
    expect(field()).toHaveValue(2);
    press('y', field());
    expect(field()).toHaveValue(245);
    press('y', field());
    expect(field()).toHaveValue(245);
    expect(refusal).toHaveBeenCalledTimes(2);
  });

  it('矢印キーで変えた値は打った文字ではないので、戻さずに断りを言う', () => {
    spin(field(), '3');
    press('z', field());
    expect(field()).toHaveValue(3);
    expect(refusal).toHaveBeenCalledTimes(1);
  });

  it('打った後に矢印キーで変えたときは、打つ前の値へ戻る', () => {
    type(field(), '24');
    spin(field(), '25');
    press('z', field());
    expect(field()).toHaveValue(2);
  });

  it.each<[string, () => void]>([
    ['Ctrl+A', () => fireEvent.keyDown(field(), { key: 'a', ctrlKey: true })],
    ['Home', () => fireEvent.keyDown(field(), { key: 'Home' })],
    ['End', () => fireEvent.keyDown(field(), { key: 'End' })],
    ['左の矢印', () => fireEvent.keyDown(field(), { key: 'ArrowLeft' })],
    ['右の矢印', () => fireEvent.keyDown(field(), { key: 'ArrowRight' })],
    ['ポインタの押下', () => fireEvent.pointerDown(field())],
  ])('カーソルの位置を読めない数値の欄は、%s で区切る', (_name, move) => {
    type(field(), '1');
    type(field(), '12');
    move();
    type(field(), '7');
    press('z', field());
    expect(field()).toHaveValue(12);
    press('z', field());
    expect(field()).toHaveValue(2);
  });

  it('上下の矢印で値が変わらなければ、続けて打った文字を区切らない', () => {
    type(field(), '24');
    fireEvent.keyDown(field(), { key: 'ArrowUp' });
    type(field(), '245');
    press('z', field());
    expect(field()).toHaveValue(2);
  });

  it('ほかの部品へ移って戻っても打った文字を戻せる。板を閉じたら忘れる', () => {
    type(field(), '24');
    screen.getByTestId('open').focus();
    field().focus();
    press('z', field());
    expect(field()).toHaveValue(2);
    expect(refusal).not.toHaveBeenCalled();

    type(field(), '24');
    fireEvent.click(screen.getByTestId('open'));
    fireEvent.click(screen.getByTestId('open'));
    field().focus();
    press('z', field());
    expect(field()).toHaveValue(24);
    expect(refusal).toHaveBeenCalledTimes(1);
  });
});

describe('全部の欄（B507）', () => {
  function Host(props: { readonly subject?: number; readonly forced?: string; readonly readOnly?: boolean }): JSX.Element {
    const [name, setName] = useState('B');
    const [seen, setSeen] = useState(props.forced);
    if (seen !== props.forced) {
      setSeen(props.forced);
      setName(props.forced ?? '');
    }
    useShortcuts({ keymap: KEYMAP, registry: REGISTRY, mode: EDIT_MODE.Edit });
    return (
      <>
        <input
          type="text"
          data-testid="name"
          data-pristine={name === 'B'}
          data-text-history-key={props.subject ?? 0}
          readOnly={props.readOnly === true}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <input type="text" data-testid="other" defaultValue="" />
        <textarea data-testid="memo" defaultValue="一" />
        <select data-testid="choice" />
      </>
    );
  }

  it('打っていない欄の Ctrl+Z では、別の欄に打った文字も地図も戻らない', () => {
    render(<Host />);
    get('memo').focus();
    type(get('memo'), '一二');
    for (const id of ['other', 'choice']) {
      screen.getByTestId(id).focus();
      expect(press('z', screen.getByTestId(id))).toEqual(BLOCKED);
    }
    expect(get('memo')).toHaveValue('一二');
    expect(mapUndo).not.toHaveBeenCalled();
  });

  it('複数行の欄も同じ仕組みで戻り、選んでいた範囲も戻る', () => {
    render(<Host />);
    const memo = get('memo');
    memo.focus();
    memo.setSelectionRange(0, 1);
    type(memo, '二', 'insertFromPaste');
    type(memo, '二\n', 'insertLineBreak');
    press('z', memo);
    expect(memo).toHaveValue('二');
    press('z', memo);
    expect(memo).toHaveValue('一');
    expect([memo.selectionStart, memo.selectionEnd]).toEqual([0, 1]);
    press('y', memo);
    expect(memo).toHaveValue('二');
  });

  it('カーソルを動かした所で区切る', () => {
    render(<Host />);
    const memo = get('memo');
    memo.focus();
    type(memo, '一二');
    memo.setSelectionRange(0, 0);
    type(memo, '三一二');
    press('z', memo);
    expect(memo).toHaveValue('一二');
    press('z', memo);
    expect(memo).toHaveValue('一');
  });

  it('改行ごとに区切って戻し、焦点は欄に残る', () => {
    render(<Host />);
    const memo = get('memo');
    memo.focus();
    type(memo, '一い');
    type(memo, '一い\n', 'insertLineBreak');
    type(memo, '一い\n二');
    press('z', memo);
    expect(memo).toHaveValue('一い');
    press('z', memo);
    expect(memo).toHaveValue('一');
    expect(memo).toHaveFocus();
  });

  it('打って消した名前は、消す前へ戻る。戻し切った後も地図の取り消しへは抜けない（B393）', () => {
    render(<Host />);
    const name = get('name');
    name.focus();
    type(name, 'Bx');
    type(name, 'B', 'deleteContentBackward');
    press('z', name);
    expect(name).toHaveValue('Bx');
    press('z', name);
    expect(name).toHaveValue('B');
    press('z', name);
    expect(mapUndo).not.toHaveBeenCalled();
    press('y', name);
    press('y', name);
    expect(name).toHaveValue('B');
    press('y', name);
    expect(mapRedo).not.toHaveBeenCalled();
  });

  it('値が同じでも、欄の相手が替わったら履歴を捨て、Ctrl+Z は地図の操作を戻す', () => {
    const { rerender } = render(<Host subject={1} />);
    const name = get('name');
    name.focus();
    type(name, 'Bx');
    type(name, 'B', 'deleteContentBackward');
    rerender(<Host subject={2} />);
    press('z', name);
    expect(name).toHaveValue('B');
    expect(mapUndo).toHaveBeenCalledTimes(1);
  });

  it('値をプログラムが書き替えたら、前の文字は書き戻さない', () => {
    const { rerender } = render(<Host />);
    const name = get('name');
    name.focus();
    type(name, 'Bx');
    rerender(<Host forced="別の地物" />);
    press('z', name);
    expect(name).toHaveValue('別の地物');
  });

  it('読み取りだけの間は戻さない', () => {
    const { rerender } = render(<Host />);
    const name = get('name');
    name.focus();
    type(name, 'Bx');
    rerender(<Host readOnly />);
    expect(press('z', name)).toEqual(BLOCKED);
    expect(name).toHaveValue('Bx');
    expect(mapUndo).not.toHaveBeenCalled();
  });

  it('変換の途中の Ctrl+Z には触らない。変換 1 回が 1 回で戻り、取り消した変換は数えない', () => {
    render(<Host />);
    const name = get('name');
    name.focus();
    const compose = (steps: readonly string[]): void => {
      fireEvent.compositionStart(name);
      for (const value of steps) type(name, value, 'insertCompositionText', true);
      fireEvent.compositionEnd(name);
    };
    compose(['Bに', 'Bにほ', 'B日本']);
    compose(['B日本ご', 'B日本語']);
    compose(['B日本語の', 'B日本語']);

    fireEvent.compositionStart(name);
    type(name, 'B日本語の', 'insertCompositionText', true);
    expect(press('z', name, { isComposing: true })).toEqual(BLOCKED);
    expect(name).toHaveValue('B日本語の');
    // 打鍵に変換中の印が載らない環境でも触らない。
    expect(press('z', name)).toEqual(BLOCKED);
    expect(name).toHaveValue('B日本語の');
    type(name, 'B日本語', 'insertCompositionText', true);
    fireEvent.compositionEnd(name);

    press('z', name);
    expect(name).toHaveValue('B日本');
    press('z', name);
    expect(name).toHaveValue('B');
    press('y', name);
    expect(name).toHaveValue('B日本');
  });

  it('Alt+Backspace のように Ctrl+Z を通らない取り消しも、その欄に打った文字だけを戻す', () => {
    render(<Host />);
    const other = get('other');
    other.focus();
    type(other, 'x');
    const undo = new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'historyUndo' });
    fireEvent(other, undo);
    expect(undo.defaultPrevented).toBe(true);
    expect(other).toHaveValue('');
  });

  // Chromium は `historyUndo` を、フォーカスのある欄でなく、ブラウザが戻そうとしている文字のある欄へ送る。
  it('ブラウザの取り消しの知らせが、前に打った別の欄へ届いても、その欄の文字は戻らない', () => {
    render(<Host />);
    const memo = get('memo');
    memo.focus();
    type(memo, '一二');
    const other = get('other');
    other.focus();
    const send = (inputType: string): boolean =>
      fireEvent(memo, new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType }));
    expect(send('historyUndo')).toBe(false);
    expect(memo).toHaveValue('一二');

    type(other, 'x');
    expect(send('historyUndo')).toBe(false);
    expect(other).toHaveValue('');
    expect(send('historyRedo')).toBe(false);
    expect(other).toHaveValue('x');
    expect(memo).toHaveValue('一二');
  });
});
