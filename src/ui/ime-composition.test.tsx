// 日本語変換中の打鍵の判定の 1 本（`ime-composition.ts`）。欄の部品はこれを通す。
//
//   npx vitest run src/ui/ime-composition.test.tsx

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useImeComposition } from './ime-composition';

function Field(props: { readonly onEnter: () => void }): JSX.Element {
  const ime = useImeComposition();
  return (
    <input
      data-testid="field"
      {...ime.handlers}
      onKeyDown={(e) => {
        if (ime.isComposing(e)) return;
        if (e.key === 'Enter') props.onEnter();
      }}
    />
  );
}

describe('useImeComposition', () => {
  it('compositionstart〜compositionend のあいだは変換中。終わると変換中でない', () => {
    const onEnter = vi.fn();
    render(<Field onEnter={onEnter} />);
    const field = screen.getByTestId('field');
    fireEvent.compositionStart(field);
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onEnter).not.toHaveBeenCalled();
    fireEvent.compositionEnd(field);
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onEnter).toHaveBeenCalledTimes(1);
  });

  it('変換中に焦点が外れたら印を下ろす（compositionend が来なくても次の打鍵は通る）', () => {
    const onEnter = vi.fn();
    render(<Field onEnter={onEnter} />);
    const field = screen.getByTestId('field');
    fireEvent.compositionStart(field);
    fireEvent.blur(field);
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onEnter).toHaveBeenCalledTimes(1);
  });

  it('印が無くても isComposing か keyCode 229 なら変換中', () => {
    const onEnter = vi.fn();
    render(<Field onEnter={onEnter} />);
    const field = screen.getByTestId('field');
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(field, { key: 'Enter', keyCode: 229 });
    expect(onEnter).not.toHaveBeenCalled();
  });
});
