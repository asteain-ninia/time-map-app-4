// 作成中の形を破棄する確認の、フォーカスの扱い（B773）。4 つのツールが同じこの部品を使う。

import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DISCARD_REASON, DraftDiscardConfirm } from './DraftDiscardConfirm';

const onKeep = vi.fn();
const onDiscard = vi.fn();
let opener: HTMLButtonElement;

beforeEach(() => {
  onKeep.mockClear();
  onDiscard.mockClear();
  opener = document.body.appendChild(document.createElement('button'));
  opener.focus();
});
afterEach(() => {
  opener.remove();
});

const show = () =>
  render(
    <DraftDiscardConfirm
      idPrefix="t"
      reason={DISCARD_REASON.Tool}
      vertexCount={3}
      onKeep={onKeep}
      onDiscard={onDiscard}
    />,
  );
const tab = (shiftKey = false) => fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey });

describe('B773: 作成中の形を破棄する確認のフォーカス', () => {
  it('表示するとフォーカスが確認へ移り、Tab は中の 2 つのボタンだけを回る', () => {
    const view = show();
    expect(screen.getByTestId('t-confirm')).toHaveFocus();
    tab();
    expect(screen.getByTestId('t-no')).toHaveFocus();
    tab(true);
    expect(screen.getByTestId('t-yes')).toHaveFocus();
    tab();
    expect(screen.getByTestId('t-no')).toHaveFocus();
    view.unmount();
  });

  it('閉じてもフォーカスを元の部品へ戻さず、次の Tab は地図から始める', async () => {
    const map = document.body.appendChild(document.createElement('div'));
    map.className = 'map-area';
    const view = show();
    const visited: EventTarget[] = [];
    const onFocusIn = (e: FocusEvent): void => { visited.push(e.target!); };
    document.addEventListener('focusin', onFocusIn);
    view.unmount();
    await Promise.resolve();
    document.removeEventListener('focusin', onFocusIn);
    map.remove();
    expect(document.body).toHaveFocus();
    expect(visited).toEqual([map]);
  });

  it('Esc は確認が答えず、ツールの受け口（window）へ届く', () => {
    const view = show();
    const heard = vi.fn();
    window.addEventListener('keydown', heard);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    window.removeEventListener('keydown', heard);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(onKeep).not.toHaveBeenCalled();
    expect(onDiscard).not.toHaveBeenCalled();
    view.unmount();
  });
});
