// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useNamedOverlayRegistry } from './index';

describe('useNamedOverlayRegistry', () => {
  it('名前ごとの開閉は通知順・重複に依らない', () => {
    const { result } = renderHook(useNamedOverlayRegistry);
    const a = result.current.channel('a');
    const b = result.current.channel('b');
    expect(result.current.anyOpen).toBe(false);
    act(() => { a(true); b(true); a(true); a(false); });
    expect([...result.current.openNames]).toEqual(['b']);
    expect(result.current.anyOpen).toBe(true);
    const before = result.current;
    act(() => { a(false); b(true); });
    expect(result.current).toBe(before);
    act(() => { b(false); });
    expect(result.current.openNames.size).toBe(0);
    expect(result.current.anyOpen).toBe(false);
  });

  it('再描画でも通知関数は同じで、別の集合には干渉しない', () => {
    const { result, rerender } = renderHook(() => ({
      modal: useNamedOverlayRegistry(), popover: useNamedOverlayRegistry(),
    }));
    const modal = result.current.modal.channel('same');
    const popover = result.current.popover.channel('same');
    expect(modal).not.toBe(popover);
    act(() => { modal(true); });
    rerender();
    expect(result.current.modal.channel('same')).toBe(modal);
    expect(result.current.popover.channel('same')).toBe(popover);
    expect(result.current.modal.anyOpen).toBe(true);
    expect(result.current.popover.anyOpen).toBe(false);
    act(() => { popover(true); modal(false); });
    expect(result.current.modal.anyOpen).toBe(false);
    expect(result.current.popover.anyOpen).toBe(true);
  });
});
