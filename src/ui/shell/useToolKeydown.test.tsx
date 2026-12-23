// 道具の打鍵の入口（7 道具共通）: 押しっぱなしの Escape の繰り返しでは段を下りない（B491）。輪郭・追加・測る道具も
// この 1 か所を通る。4 つの道具の画面での動きは `app-tools-conflict-cancel-b491.test.tsx` が見る。
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useToolKeydown } from './useToolKeydown';

afterEach(cleanup);

function Tool({ onEscape, onOtherKey }: { readonly onEscape: () => void; readonly onOtherKey: () => void }) {
  useToolKeydown({ active: true, confirmOpen: () => false, escapeInEditable: true, onEscape, onOtherKey, deps: [] });
  return <input data-testid="name" />;
}

describe('B491: 押しっぱなしの Escape', () => {
  it.each([
    ['地図の上', () => document.body],
    ['文字の欄の中', () => screen.getByTestId('name')],
  ] as const)('%s: 最初の 1 打だけ段を下り、繰り返しは止めて大域へも渡さない。離して押し直せばまた 1 段下りる', (_label, target) => {
    const onEscape = vi.fn();
    render(<Tool onEscape={onEscape} onOtherKey={vi.fn()} />);
    fireEvent.keyDown(target(), { key: 'Escape' });
    expect(onEscape).toHaveBeenCalledTimes(1);
    // `fireEvent` は、既定の動きが止められると false を返す。
    expect(fireEvent.keyDown(target(), { key: 'Escape', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(target(), { key: 'Escape', repeat: true })).toBe(false);
    expect(onEscape).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(target(), { key: 'Escape' });
    expect(onEscape).toHaveBeenCalledTimes(2);
  });

  it('ほかの打鍵の繰り返しは、今までどおり道具へ渡す', () => {
    const onOtherKey = vi.fn();
    render(<Tool onEscape={vi.fn()} onOtherKey={onOtherKey} />);
    expect(fireEvent.keyDown(document.body, { key: 'Backspace', repeat: true })).toBe(true);
    expect(onOtherKey).toHaveBeenCalledTimes(1);
  });
});
