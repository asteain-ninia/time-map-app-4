// 種別ラベルをまとめて変える確認の、確定の処理中のフォーカス。処理中は確定ボタンが押せなくなるので、
// フォーカスを画面へ戻さないと、Esc と Tab がこの画面に届かない。
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { BulkKindLabelDialog } from './BulkKindLabelDialog';

function renderCommitting(): { readonly onCancel: ReturnType<typeof vi.fn> } {
  const onCancel = vi.fn();
  // 予約した確定を走らせず、処理中のまま止める。
  render(<BulkKindLabelDialog count={2} onConfirm={() => {}} onCancel={onCancel} commitScheduler={() => {}} />);
  const confirm = screen.getByTestId<HTMLButtonElement>('bulk-kind-confirm');
  confirm.focus();
  fireEvent.click(confirm);
  expect(confirm.disabled).toBe(true);
  return { onCancel };
}

describe('BulkKindLabelDialog の確定の処理中', () => {
  it('フォーカスが画面へ戻り、Esc が届く', () => {
    const { onCancel } = renderCommitting();
    expect(document.activeElement).toBe(screen.getByTestId('bulk-kind-dialog'));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('Tab が画面の中を回る', () => {
    renderCommitting();
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByTestId('bulk-kind-input'));
  });
});
