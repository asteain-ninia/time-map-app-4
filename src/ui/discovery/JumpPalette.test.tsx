// 地物へ跳ぶ欄（`JumpPalette`）は、日本語変換を確定する Enter で跳ばず、変換を取り消す Escape で
// 閉じない（検証の指摘 D1。素性欄の 3 欄と同じ守り）。
//
//   npx vitest run src/ui/discovery/JumpPalette.test.tsx

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { timePointYear } from '../../domain/time/time-point';
import type { DomainRoot } from '../consistency-context';
import { CommandRegistry } from '../shell/commands';
import { createSessionStore } from '../state/store';

import { JumpPalette } from './JumpPalette';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

function emptyProject(): DomainRoot {
  return {
    histories: [],
    settings: {
      calendarId: 'gregorian',
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

function renderPalette() {
  const store = createSessionStore<DomainRoot>({
    initialDomain: emptyProject(),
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
