// 影響確認ダイアログで、フォーカスのあるボタンが表示中に押せなくなったときのフォーカスの扱い。
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ImpactConfirmDialog } from './ImpactConfirmDialog';

describe('ImpactConfirmDialog のフォーカス', () => {
  // 右サイドバーの入力を破棄する確認は、表示中にファイルの読み込みが終わると［元の場所に戻る］が押せなくなる。
  it.each([
    ['cancel', { cancelBlockedReason: '理由' }],
    ['confirm', { blockedReason: '理由' }],
  ] as const)('フォーカスのある %s ボタンが押せなくなったら、画面へ戻す', (button, blocked) => {
    const props = {
      testIdPrefix: 'x',
      title: '題',
      groups: [],
      confirmLabel: '実行',
      cancelLabel: 'やめる',
      onConfirm: vi.fn(),
      onCancel: vi.fn(),
    };
    const { rerender } = render(<ImpactConfirmDialog {...props} />);
    screen.getByTestId(`x-${button}`).focus();
    rerender(<ImpactConfirmDialog {...props} {...blocked} />);
    expect(document.activeElement).toBe(screen.getByTestId('x'));
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    expect(screen.getByTestId('x').contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(screen.getByTestId('x'));
  });
});
