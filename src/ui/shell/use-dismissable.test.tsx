// 「◯◯ ▾」のパネルは、日本語変換を取り消す Esc では閉じない（B882）。

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { OptionPopover } from './OptionPopover';

afterEach(() => cleanup());

describe('日本語変換中の Esc', () => {
  it.each([{ isComposing: true }, { keyCode: 229 }])('パネルを閉じない（%j）', (ime) => {
    render(
      <OptionPopover
        label="座標"
        ariaLabel="座標"
        buttonTestId="button"
        panelTestId="panel"
        buttonClassName=""
        panelClassName=""
        closeKey=""
      >
        {() => <input data-testid="field" />}
      </OptionPopover>,
    );
    fireEvent.click(screen.getByTestId('button'));
    const field = screen.getByTestId('field');
    fireEvent.keyDown(field, { key: 'Escape', ...ime });
    expect(screen.getByTestId('panel')).not.toHaveAttribute('hidden');
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.getByTestId('panel')).toHaveAttribute('hidden');
  });
});
