// 一覧のその場の名前・種別の欄（`FeatureLedger` の `InlineInput`）は、日本語変換を確定する Enter で
// 保存せず、変換を取り消す Escape でやめない（検証の指摘 D1。素性欄の 3 欄と同じ守り）。
//
//   npx vitest run src/ui/discovery/InlineInput.test.tsx

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { InlineInput } from './FeatureLedger';

function renderInput() {
  const onCommit = vi.fn();
  const onCancel = vi.fn();
  const onBlurAway = vi.fn();
  render(
    <InlineInput
      testid="inline"
      ariaLabel="名前"
      initial="元の名"
      onCommit={onCommit}
      onCancel={onCancel}
      onBlurAway={onBlurAway}
    />,
  );
  return { input: screen.getByTestId('inline'), onCommit, onCancel };
}

describe('InlineInput — 日本語変換中の Enter / Escape', () => {
  it('変換中の Enter は保存しない。確定のあとの Enter は保存する', () => {
    const { input, onCommit } = renderInput();
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: '新しい名' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.compositionEnd(input);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledWith('新しい名');
  });

  it('印が無くても isComposing: true / keyCode 229 の Enter は保存しない', () => {
    const { input, onCommit } = renderInput();
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('変換中に焦点が外れたら印を下ろす（次に戻って来た打鍵は通る）', () => {
    const { input, onCommit } = renderInput();
    fireEvent.compositionStart(input);
    fireEvent.blur(input);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it('変換中の Escape はやめない（変換の取り消し）', () => {
    const { input, onCancel } = renderInput();
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.compositionEnd(input);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
