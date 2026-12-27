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

describe('開発ビルドの StrictMode と、跳ぶ欄から開いた板（GPT 審査 3・4）', () => {
  it('StrictMode でも、板を閉じると開いたボタンへ戻る', async () => {
    const { StrictMode } = await import('react');
    render(
      <StrictMode>
        <Host />
      </StrictMode>,
    );
    const opener = screen.getByTestId('opener');
    opener.focus();
    fireEvent.click(opener);
    screen.getByTestId('dialog').focus();
    fireEvent.keyDown(screen.getByTestId('dialog'), { key: 'Escape' });
    await flush();
    expect(document.activeElement).toBe(opener);
  });

  it('跳ぶ欄のコマンドで開いた板は、跳ぶ欄が開く前の部品へ戻る', async () => {
    const { useRestoreFocusOnClose } = await import('./focus-trap');
    function Palette(props: { readonly open: boolean; readonly run: () => void }): JSX.Element | null {
      const ref = useRef<HTMLDivElement | null>(null);
      const { publishOpener } = useRestoreFocusOnClose(props.open, ref);
      if (!props.open) return null;
      return (
        <div ref={ref}>
          <button
            type="button"
            data-testid="run"
            onClick={() => {
              publishOpener();
              props.run();
            }}
          >
            実行
          </button>
        </div>
      );
    }
    function H(): JSX.Element {
      const [palette, setPalette] = useState(false);
      const [dialog, setDialog] = useState(false);
      return (
        <div>
          <button type="button" data-testid="origin" onClick={() => setPalette(true)}>
            元
          </button>
          <Palette
            open={palette}
            run={() => {
              setPalette(false);
              setDialog(true);
            }}
          />
          {dialog ? <Dialog onClose={() => setDialog(false)} /> : null}
        </div>
      );
    }
    render(<H />);
    const origin = screen.getByTestId('origin');
    origin.focus();
    fireEvent.click(origin);
    screen.getByTestId('run').focus();
    fireEvent.click(screen.getByTestId('run'));
    await flush();
    screen.getByTestId('dialog').focus();
    fireEvent.keyDown(screen.getByTestId('dialog'), { key: 'Escape' });
    await flush();
    expect(document.activeElement).toBe(origin);
  });
});

describe('戻る部品が残っていないときの、次の Tab の起点（B477）', () => {
  /** 開いたボタンが、板を閉じるのと同時に消える（`gone`）か押せなくなる（`disabled`）画面。 */
  function Screen(props: { readonly after: 'gone' | 'disabled'; readonly panel: boolean }): JSX.Element {
    const [open, setOpen] = useState(false);
    const [closed, setClosed] = useState(false);
    const button =
      closed && props.after === 'gone' ? null : (
        <button type="button" data-testid="opener" disabled={closed} onClick={() => setOpen(true)}>
          開く
        </button>
      );
    return (
      <div>
        <div className="map-area" data-testid="map" />
        {props.panel ? <div data-testid="panel">{button}</div> : button}
        <button type="button" data-testid="from-map" onMouseUp={() => setOpen(true)} />
        {open ? (
          <Dialog
            onClose={() => {
              setOpen(false);
              setClosed(true);
            }}
          />
        ) : null}
      </div>
    );
  }

  /**
   * 板を閉じ、その間にフォーカスが入った要素を順に返す。ブラウザは最後にフォーカスが外れた場所を次の
   * Tab の起点にする。
   */
  async function closeAndTrace(): Promise<(string | null)[]> {
    screen.getByTestId('dialog').focus();
    const visited: (string | null)[] = [];
    const onFocusIn = (e: FocusEvent): void => {
      visited.push((e.target as HTMLElement).getAttribute('data-testid'));
    };
    document.addEventListener('focusin', onFocusIn);
    fireEvent.keyDown(screen.getByTestId('dialog'), { key: 'Escape' });
    await flush();
    document.removeEventListener('focusin', onFocusIn);
    expect(document.body).toHaveFocus();
    return visited;
  }

  it.each(['gone', 'disabled'] as const)('開いたボタンが使えない（%s）: 残っている囲みへ置き、焦点は残さない', async (after) => {
    render(<Screen after={after} panel />);
    screen.getByTestId('opener').focus();
    fireEvent.click(screen.getByTestId('opener'));
    expect(await closeAndTrace()).toEqual(['panel']);
    expect(screen.getByTestId('panel')).not.toHaveAttribute('tabindex');
  });

  it('囲みが画面全体しか残っていなければ、地図へ置く', async () => {
    render(<Screen after="gone" panel={false} />);
    screen.getByTestId('opener').focus();
    fireEvent.click(screen.getByTestId('opener'));
    expect(await closeAndTrace()).toEqual(['map']);
  });

  it('焦点がどこにも無い所（地図の操作）から開いた板は、地図へ置く', async () => {
    render(<Screen after="gone" panel />);
    fireEvent.mouseUp(screen.getByTestId('from-map'));
    expect(await closeAndTrace()).toEqual(['map']);
    expect(screen.getByTestId('map')).not.toHaveAttribute('tabindex');
  });
});
