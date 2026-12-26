// 押し続けた Enter・Space を、画面が替わった後の部品へ届けない見張り（B879）。

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installHeldPressGuard } from './held-press';

let uninstall: () => void = () => {};
const reached = vi.fn();
beforeEach(() => {
  uninstall = installHeldPressGuard(window);
  render(
    <div onKeyDown={(e) => reached(e.key)}>
      <button type="button" data-testid="open" />
      <button type="button" data-testid="row" />
      <input type="text" data-testid="text" />
    </div>,
  );
});
afterEach(() => {
  uninstall();
  cleanup();
  reached.mockClear();
});

/** 打鍵が部品の受け口まで届き、既定の動き（ボタンを押す）も残っているか。 */
const press = (id: string, key: string, repeat = false, extra: object = {}): boolean => {
  reached.mockClear();
  const kept = fireEvent.keyDown(screen.getByTestId(id), { key, repeat, ...extra });
  expect(reached.mock.calls.length > 0).toBe(kept);
  return kept;
};

describe('installHeldPressGuard', () => {
  it.each(['Enter', ' '])('押し始めた部品と違う部品へ届いた繰り返しを止める（%j）', (key) => {
    expect(press('open', key)).toBe(true);
    expect(press('row', key, true)).toBe(false);
    expect(press('row', key, true)).toBe(false);
  });

  it('同じ部品を押し続ける繰り返しは止めない（年送りのボタン）', () => {
    expect(press('open', 'Enter')).toBe(true);
    expect(press('open', 'Enter', true)).toBe(true);
  });

  it('離して押し直せば、替わった後の部品にも届く', () => {
    press('open', 'Enter');
    expect(press('row', 'Enter', true)).toBe(false);
    fireEvent.keyUp(screen.getByTestId('row'), { key: 'Enter' });
    expect(press('row', 'Enter')).toBe(true);
    expect(press('row', 'Enter', true)).toBe(true);
  });

  it('押し始めをこの窓で受けていない繰り返しも止める（OS の画面で押した Enter の続き）', () => {
    expect(press('row', 'Enter', true)).toBe(false);
  });

  it('文字の欄の空白と、ほかのキーの繰り返しは止めない', () => {
    press('open', ' ');
    expect(press('text', ' ', true)).toBe(true);
    expect(press('row', 'ArrowDown', true)).toBe(true);
  });

  it('日本語変換中の打鍵は止めない', () => {
    expect(press('text', 'Enter', true, { isComposing: true })).toBe(true);
  });
});
