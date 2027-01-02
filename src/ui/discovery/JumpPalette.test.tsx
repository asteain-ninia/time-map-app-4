// 地物へ跳ぶ欄（`JumpPalette`）は、日本語変換を確定する Enter で跳ばず、変換を取り消す Escape で
// 閉じない（素性欄の 3 欄と同じ守り）。
//
//   npx vitest run src/ui/discovery/JumpPalette.test.tsx

import { useEffect, useRef, useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { timePointYear } from '../../domain/time/time-point';
import type { DomainRoot } from '../consistency-context';
import { project } from '../fixtures-project';
import { useModalKeydown } from '../a11y/focus-trap';
import { CommandRegistry } from '../shell/commands';
import { createSessionStore } from '../state/store';

import { JumpPalette } from './JumpPalette';

function renderPalette() {
  const store = createSessionStore<DomainRoot>({
    initialDomain: project([]),
    initial: { currentTime: timePointYear(1000) },
  });
  const onClose = vi.fn();
  const registry = new CommandRegistry();
  const palette = (open: boolean) => (
    <JumpPalette
      store={store}
      registry={registry}
      getRoot={() => store.getState().domain}
      getTime={() => store.getState().currentTime}
      open={open}
      onClose={onClose}
    />
  );
  const utils = render(palette(true));
  return {
    store,
    onClose,
    input: screen.getByTestId('jump-palette-input'),
    setOpen: (open: boolean) => utils.rerender(palette(open)),
  };
}

describe('JumpPalette — 日本語変換中の Enter / Escape', () => {
  it('変換中の Enter は跳ばない。確定のあとの Enter は年へ跳ぶ', () => {
    const { store, onClose, input } = renderPalette();
    fireEvent.change(input, { target: { value: '1500' } });
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(store.getState().currentTime.year).toBe(1000);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.compositionEnd(input);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(store.getState().currentTime.year).toBe(1500);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('変換中に外を押して閉じ、開き直しても Enter / Escape が効く（印が残らない）', () => {
    const { store, onClose, input, setOpen } = renderPalette();
    fireEvent.compositionStart(input);
    // 外を押す → 閉じる（欄は消え、compositionend は来ない）。
    fireEvent.pointerDown(document.body);
    expect(onClose).toHaveBeenCalledTimes(1);
    setOpen(false);
    setOpen(true);
    const reopened = screen.getByTestId('jump-palette-input');
    fireEvent.change(reopened, { target: { value: '1500' } });
    fireEvent.keyDown(reopened, { key: 'Enter' });
    expect(store.getState().currentTime.year).toBe(1500);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('変換中の Escape は閉じない（変換の取り消し）', () => {
    const { onClose, input } = renderPalette();
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.compositionEnd(input);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('JumpPalette — Tab（B881）', () => {
  it('Tab と Shift+Tab は欄の中だけで回り、後ろの画面へ出ない', () => {
    const { input } = renderPalette();
    const close = screen.getByTestId('jump-palette-close');
    expect(input).toHaveFocus();
    expect(fireEvent.keyDown(input, { key: 'Tab', shiftKey: true })).toBe(false);
    expect(close).toHaveFocus();
    expect(fireEvent.keyDown(close, { key: 'Tab' })).toBe(false);
    expect(input).toHaveFocus();
  });
});

describe('JumpPalette — 年候補の先の確認画面（B1558）', () => {
  it('年候補を選んだ先の確認画面を閉じたら、欄を開く前の部品へ戻る', async () => {
    const store = createSessionStore<DomainRoot>({
      initialDomain: project([]),
      initial: { currentTime: timePointYear(1000) },
    });
    const registry = new CommandRegistry();
    function Confirm(props: { readonly onClose: () => void }): JSX.Element {
      const ref = useRef<HTMLDivElement | null>(null);
      const onKeyDown = useModalKeydown(ref, props.onClose);
      useEffect(() => {
        ref.current?.focus();
      }, []);
      return (
        <div data-testid="b1558-confirm" role="dialog" tabIndex={-1} ref={ref} onKeyDown={onKeyDown}>
          <button type="button">中</button>
        </div>
      );
    }
    function Host(): JSX.Element {
      const [palette, setPalette] = useState(false);
      const [confirm, setConfirm] = useState(false);
      return (
        <div>
          <button type="button" data-testid="b1558-origin" onClick={() => setPalette(true)}>
            元
          </button>
          <JumpPalette
            store={store}
            registry={registry}
            getRoot={() => store.getState().domain}
            getTime={() => store.getState().currentTime}
            open={palette}
            onClose={() => {
              setPalette(false);
              // 未確定の入力があるときの確認画面の代わり。欄が閉じるのと同時に出る。
              setConfirm(true);
            }}
          />
          {confirm ? <Confirm onClose={() => setConfirm(false)} /> : null}
        </div>
      );
    }
    render(<Host />);
    const origin = screen.getByTestId('b1558-origin');
    origin.focus();
    fireEvent.click(origin);
    const input = screen.getByTestId('jump-palette-input');
    fireEvent.change(input, { target: { value: '1500' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    const confirm = screen.getByTestId('b1558-confirm');
    expect(confirm).toHaveFocus();
    // 欄を閉じたときの戻し（マイクロタスク）を先に流す。確認画面に焦点があるので戻しは起きない。
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.keyDown(confirm, { key: 'Escape' });
    await act(async () => {
      await Promise.resolve();
    });
    expect(origin).toHaveFocus();
  });
});
