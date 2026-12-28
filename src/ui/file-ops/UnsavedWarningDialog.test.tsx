// U39 component test (jsdom): the unsaved-changes warning DIALOG BODY (FR-107 /
// spec §B / 受け入れ基準 2). Verifies the 3-choice dialog actually renders on
// U20's modal vessel and that each choice (保存 / 保存せず続行 / キャンセル), the
// close button, and Esc all resolve the correct {@link UnsavedChoice} so the
// caller can feed it into `runUnsavedGuard`.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { UnsavedWarningDialog } from './UnsavedWarningDialog';
import { OverwriteConfirmDialog } from './OverwriteConfirmDialog';
import { PreSaveConfirmDialog } from './PreSaveConfirmDialog';
import { GUARD_PURPOSE, UNSAVED_CHOICE } from './unsaved-guard';
import { UNSAVED_STRINGS } from './strings';

afterEach(() => cleanup());

describe('UnsavedWarningDialog (FR-107 3択, 受け入れ基準 2)', () => {
  it('renders the 3-choice warning dialog with the Japanese body + buttons', () => {
    render(<UnsavedWarningDialog onChoose={() => {}} />);
    expect(screen.getByTestId('unsaved-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('unsaved-body')).toHaveTextContent(UNSAVED_STRINGS.body);
    expect(screen.getByTestId('unsaved-save')).toHaveTextContent(UNSAVED_STRINGS.save);
    expect(screen.getByTestId('unsaved-discard')).toHaveTextContent(UNSAVED_STRINGS.discard);
    expect(screen.getByTestId('unsaved-cancel')).toHaveTextContent(UNSAVED_STRINGS.cancel);
  });

  it('保存して続行 resolves Save', () => {
    const onChoose = vi.fn();
    render(<UnsavedWarningDialog onChoose={onChoose} />);
    fireEvent.click(screen.getByTestId('unsaved-save'));
    expect(onChoose).toHaveBeenCalledWith(UNSAVED_CHOICE.Save);
  });

  it('保存せずに続行 resolves Discard', () => {
    const onChoose = vi.fn();
    render(<UnsavedWarningDialog onChoose={onChoose} />);
    fireEvent.click(screen.getByTestId('unsaved-discard'));
    expect(onChoose).toHaveBeenCalledWith(UNSAVED_CHOICE.Discard);
  });

  it('キャンセル resolves Cancel', () => {
    const onChoose = vi.fn();
    render(<UnsavedWarningDialog onChoose={onChoose} />);
    fireEvent.click(screen.getByTestId('unsaved-cancel'));
    expect(onChoose).toHaveBeenCalledWith(UNSAVED_CHOICE.Cancel);
  });

  it('the close button resolves Cancel (safe default: keep state)', () => {
    const onChoose = vi.fn();
    render(<UnsavedWarningDialog onChoose={onChoose} />);
    fireEvent.click(screen.getByLabelText('閉じる'));
    expect(onChoose).toHaveBeenCalledWith(UNSAVED_CHOICE.Cancel);
  });

  it('Esc resolves Cancel (protect unsaved data)', () => {
    const onChoose = vi.fn();
    render(<UnsavedWarningDialog onChoose={onChoose} />);
    fireEvent.keyDown(screen.getByTestId('unsaved-modal-root'), { key: 'Escape' });
    expect(onChoose).toHaveBeenCalledWith(UNSAVED_CHOICE.Cancel);
  });

  it('focuses the dialog on mount (a11y: keyboard drives it from the start)', () => {
    render(<UnsavedWarningDialog onChoose={() => {}} />);
    expect(document.activeElement).toBe(screen.getByTestId('unsaved-modal-root'));
  });

  it('Tab from the last focusable wraps to the first (focus trap, 背面へ抜けない)', () => {
    render(<UnsavedWarningDialog onChoose={() => {}} />);
    const root = screen.getByTestId('unsaved-modal-root');
    const focusables = root.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    last.focus();
    fireEvent.keyDown(root, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
  });

  it('Shift+Tab from the first focusable wraps to the last (focus trap)', () => {
    render(<UnsavedWarningDialog onChoose={() => {}} />);
    const root = screen.getByTestId('unsaved-modal-root');
    const focusables = root.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    first.focus();
    fireEvent.keyDown(root, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
  });
});

describe('UnsavedWarningDialog 終了の確認（B35 の残り）', () => {
  it('未保存なし＋描きかけあり: 終了の本文と破棄ボタン、保存ボタンは出ない', () => {
    render(
      <UnsavedWarningDialog
        onChoose={() => {}}
        replacement={{ dirty: false, drawing: true, property: false, ledger: false, purpose: GUARD_PURPOSE.Quit }}
      />,
    );
    expect(screen.getByTestId('unsaved-body')).toHaveTextContent('終了すると、作成中の形は失われます。');
    expect(screen.queryByTestId('unsaved-save')).not.toBeInTheDocument();
    expect(screen.getByTestId('unsaved-discard')).toHaveTextContent('作成中の形を破棄して終了');
  });

  it('未保存あり＋右の欄あり: 保存・破棄とも終了の文', () => {
    render(
      <UnsavedWarningDialog
        onChoose={() => {}}
        replacement={{ dirty: true, drawing: false, property: true, ledger: false, purpose: GUARD_PURPOSE.Quit }}
      />,
    );
    expect(screen.getByTestId('unsaved-body')).toHaveTextContent(
      '保存するのは確定済みの変更だけです。終了すると、右サイドバーの未確定の変更は失われます。',
    );
    expect(screen.getByTestId('unsaved-save')).toHaveTextContent('保存して終了');
    expect(screen.getByTestId('unsaved-discard')).toHaveTextContent('保存せずに終了');
  });

  // 重なりの画面（conflict.css、z-index 1000）が開いている間に終了・入れ替えの確認が出ても、同じ
  // 重なり順では後から描画される重なりの画面が操作を受け付けてしまい、［作成中の形を破棄して終了］
  // も［キャンセル］も押せなかった。続く上書き・保存前の確認も含め、重なりの画面（1000）と
  // 背景地図の縦横比の確認（1100）より前面に表示する。
  it('終了・入れ替えの確認と上書き・保存前の確認は重なりの画面より上に出る', () => {
    const { unmount } = render(<UnsavedWarningDialog onChoose={() => {}} />);
    expect(Number(screen.getByTestId('panel-unsaved-warning').style.zIndex)).toBeGreaterThan(1100);
    unmount();
    const overwrite = render(
      <OverwriteConfirmDialog savePath="/tmp/a.gimoza" fileName="a.gimoza" onDecide={() => {}} />,
    );
    expect(Number(screen.getByTestId('panel-overwrite-confirm').style.zIndex)).toBeGreaterThan(1100);
    overwrite.unmount();
    render(<PreSaveConfirmDialog lines={['理由']} onDecide={() => {}} />);
    expect(Number(screen.getByTestId('panel-pre-save-confirm').style.zIndex)).toBeGreaterThan(1100);
  });

  it('未保存だけの終了: ボタンは終了の文、本文は従来どおり', () => {
    render(
      <UnsavedWarningDialog
        onChoose={() => {}}
        replacement={{ dirty: true, drawing: false, property: false, ledger: false, purpose: GUARD_PURPOSE.Quit }}
      />,
    );
    expect(screen.getByTestId('unsaved-body')).toHaveTextContent(UNSAVED_STRINGS.body);
    expect(screen.getByTestId('unsaved-save')).toHaveTextContent('保存して終了');
    expect(screen.getByTestId('unsaved-discard')).toHaveTextContent('保存せずに終了');
  });
});
