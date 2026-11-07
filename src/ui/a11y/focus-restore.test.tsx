// 板を閉じたら、開いた所（押したボタン）へ焦点を戻す（バグ狩り 2026-11-08 の 3 回目 1-8）。
import { useRef, useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { useModalKeydown } from './focus-trap';

afterEach(() => cleanup());

function Dialog(props: { readonly onClose: () => void }): JSX.Element {
  const ref = useRef<HTMLDivElement | null>(null);
  const onKeyDown = useModalKeydown(ref, props.onClose);
  return (
    <div data-testid="dialog" role="dialog" tabIndex={-1} ref={ref} onKeyDown={onKeyDown}>
      <button type="button">中のボタン</button>
    </div>
  );
}

function Host(): JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" data-testid="opener" onClick={() => setOpen(true)}>
        開く
      </button>
      <button type="button" data-testid="other">
        別
      </button>
      {open ? <Dialog onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

describe('板を閉じたら開いたボタンへ焦点を戻す（1-8）', () => {
  it('Esc で閉じると、開いたボタンが焦点を持つ', async () => {
    render(<Host />);
    const opener = screen.getByTestId('opener');
    opener.focus();
    fireEvent.click(opener);
    screen.getByTestId('dialog').focus();
    fireEvent.keyDown(screen.getByTestId('dialog'), { key: 'Escape' });
    await flush();
    expect(screen.queryByTestId('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('板が閉じる前に別の部品へ意図して焦点を移していたら、奪わない', async () => {
    render(<Host />);
    const opener = screen.getByTestId('opener');
    opener.focus();
    fireEvent.click(opener);
    screen.getByTestId('dialog').focus();
    screen.getByTestId('other').focus();
    fireEvent.keyDown(screen.getByTestId('dialog'), { key: 'Escape' });
    await flush();
    expect(document.activeElement).toBe(screen.getByTestId('other'));
  });
});
