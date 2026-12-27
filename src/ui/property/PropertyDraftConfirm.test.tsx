// 右サイドバーの入力を捨てる前の確認ダイアログが、ほかの確認ダイアログと同じ決まりで画面全体を
// 覆うこと。覆いそのもの（背面を押せないこと）は jsdom では測れないので、ここでは確認ダイアログの
// 構造（背面の覆い・`aria-modal`・フォーカス・Esc・名乗り）を確認する。背面を押せないことは E2E の
// 走査で確認する。

/// <reference types="@testing-library/jest-dom" />

import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { PropertyDraftStatusStore, type DraftDiscardConfirmView } from './draft-status';
import { PROPERTY_STRINGS } from './messages';
import { PropertyDraftConfirm } from './PropertyDraftConfirm';

function mount(over: Partial<DraftDiscardConfirmView> = {}) {
  const draftStatus = new PropertyDraftStatusStore();
  const onModalChange = vi.fn();
  const keep = vi.fn();
  const drop = vi.fn();
  const view: DraftDiscardConfirmView = {
    message: PROPERTY_STRINGS.draftDiscardBody(PROPERTY_STRINGS.draftOrigin('織田領', '1200年')),
    keepBlockedReason: null,
    keep,
    drop,
    ...over,
  };
  render(
    <>
      <button type="button" data-testid="behind">背後</button>
      <PropertyDraftConfirm draftStatus={draftStatus} onModalChange={onModalChange} />
    </>,
  );
  const open = (): void => act(() => draftStatus.setDiscardConfirm(view));
  const close = (): void => act(() => draftStatus.setDiscardConfirm(null));
  return { open, close, keep, drop, onModalChange };
}

describe('右サイドバーの入力を捨てる前の確認', () => {
  it('頼まれるまで何も出さず、名乗りもしない', () => {
    const { onModalChange } = mount();
    expect(screen.queryByTestId('draft-discard-confirm')).not.toBeInTheDocument();
    expect(onModalChange).not.toHaveBeenCalled();
  });

  it('背面を覆う板を敷き、焦点を中へ移し、出ている間だけ名乗る', () => {
    const { open, close, onModalChange } = mount();
    screen.getByTestId('behind').focus();
    open();
    const dialog = screen.getByTestId('draft-discard-confirm');
    expect(dialog).toHaveAttribute('role', 'alertdialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAccessibleName(PROPERTY_STRINGS.draftDiscardTitle);
    expect(screen.getByTestId('draft-discard-confirm-backdrop')).toBeInTheDocument();
    expect(screen.getByTestId('draft-discard-confirm-message')).toHaveTextContent('織田領（1200年）');
    // 焦点はボタンでなく確認の根に置く。押したままの Enter が届いても、どちらの答えにもならない。
    expect(dialog).toHaveFocus();
    expect(onModalChange).toHaveBeenLastCalledWith(true);
    close();
    expect(onModalChange).toHaveBeenLastCalledWith(false);
  });

  it('答えは 2 つで、文は決まりのまま', () => {
    const { open, keep, drop } = mount();
    open();
    const keepButton = screen.getByTestId('draft-discard-confirm-cancel');
    const dropButton = screen.getByTestId('draft-discard-confirm-confirm');
    expect(keepButton).toHaveTextContent(PROPERTY_STRINGS.draftDiscardKeep);
    expect(dropButton).toHaveTextContent(PROPERTY_STRINGS.draftDiscardDrop);
    fireEvent.click(keepButton);
    expect(keep).toHaveBeenCalledOnce();
    fireEvent.click(dropButton);
    expect(drop).toHaveBeenCalledOnce();
  });

  it('Tab は確認の中を回り、背後へ抜けない', () => {
    const { open } = mount();
    open();
    const dialog = screen.getByTestId('draft-discard-confirm');
    const keepButton = screen.getByTestId('draft-discard-confirm-cancel');
    const dropButton = screen.getByTestId('draft-discard-confirm-confirm');
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(keepButton).toHaveFocus();
    dropButton.focus();
    fireEvent.keyDown(dropButton, { key: 'Tab' });
    expect(keepButton).toHaveFocus();
    fireEvent.keyDown(keepButton, { key: 'Tab', shiftKey: true });
    expect(dropButton).toHaveFocus();
  });

  it('Esc は［元の場所に戻る］。押したままの繰り返しは答えにしない', () => {
    const { open, keep, drop } = mount();
    open();
    const dialog = screen.getByTestId('draft-discard-confirm');
    // 選択を外す Esc で開いた確認へ、その Esc の繰り返しが届く形。
    fireEvent.keyDown(dialog, { key: 'Escape', repeat: true });
    expect(keep).not.toHaveBeenCalled();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(keep).toHaveBeenCalledOnce();
    expect(drop).not.toHaveBeenCalled();
  });

  it('戻り先が無いときは［元の場所に戻る］を押せず、Esc も答えにしない。捨てるは選べる', () => {
    const { open, keep, drop } = mount({ keepBlockedReason: PROPERTY_STRINGS.draftDiscardKeepUnavailable });
    open();
    const keepButton = screen.getByTestId('draft-discard-confirm-cancel');
    expect(keepButton).toBeDisabled();
    expect(screen.getByTestId('draft-discard-confirm-cancel-blocked'))
      .toHaveTextContent(PROPERTY_STRINGS.draftDiscardKeepUnavailable);
    fireEvent.keyDown(screen.getByTestId('draft-discard-confirm'), { key: 'Escape' });
    expect(keep).not.toHaveBeenCalled();
    expect(screen.getByTestId('draft-discard-confirm')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('draft-discard-confirm-confirm'));
    expect(drop).toHaveBeenCalledOnce();
  });
});
