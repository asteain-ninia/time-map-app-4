// a11y unit test (jsdom): the shared modal keydown helper (第5次バグハント
// MEDIUM / a11y). Verifies Esc calls onClose and Tab / Shift+Tab wrap focus at the
// ends of the dialog's focusable ring so it never escapes to the背面.

import { useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { useKeepFocusInModal, useModalKeydown } from './focus-trap';

afterEach(() => cleanup());

/** A minimal dialog with three buttons, wired to the shared trap. */
function Harness(props: { readonly onClose: () => void }): JSX.Element {
  const ref = useRef<HTMLDivElement | null>(null);
  const onKeyDown = useModalKeydown(ref, props.onClose);
  return (
    <div data-testid="dialog" role="dialog" tabIndex={-1} ref={ref} onKeyDown={onKeyDown}>
      <button type="button" data-testid="first">
        first
      </button>
      <button type="button" data-testid="mid">
        mid
      </button>
      <button type="button" data-testid="last">
        last
      </button>
    </div>
  );
}

describe('useModalKeydown (shared modal a11y)', () => {
  it('Esc calls onClose', () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    fireEvent.keyDown(screen.getByTestId('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('日本語変換の最中の Esc は板を閉じない（バグ狩り 1-2）', () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    fireEvent.keyDown(screen.getByTestId('dialog'), { key: 'Escape', isComposing: true });
    fireEvent.keyDown(screen.getByTestId('dialog'), { key: 'Escape', keyCode: 229 });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('押したままの Esc の繰り返しは板を閉じず、背後へも漏らさない', () => {
    const onClose = vi.fn();
    const behind = vi.fn();
    window.addEventListener('keydown', behind);
    try {
      render(<Harness onClose={onClose} />);
      fireEvent.keyDown(screen.getByTestId('dialog'), { key: 'Escape', repeat: true });
      expect(onClose).not.toHaveBeenCalled();
      expect(behind).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', behind);
    }
  });

  it('Tab on the last focusable wraps to the first', () => {
    render(<Harness onClose={() => {}} />);
    const last = screen.getByTestId('last');
    last.focus();
    expect(document.activeElement).toBe(last);
    fireEvent.keyDown(screen.getByTestId('dialog'), { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByTestId('first'));
  });

  it('Shift+Tab on the first focusable wraps to the last', () => {
    render(<Harness onClose={() => {}} />);
    const first = screen.getByTestId('first');
    first.focus();
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(screen.getByTestId('dialog'), { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(screen.getByTestId('last'));
  });

  it('Tab in the middle of the ring does not force-wrap (browser default handles it)', () => {
    render(<Harness onClose={() => {}} />);
    const mid = screen.getByTestId('mid');
    mid.focus();
    fireEvent.keyDown(screen.getByTestId('dialog'), { key: 'Tab' });
    // Not at an end ⇒ the helper leaves focus alone (does not jump to first/last).
    expect(document.activeElement).toBe(mid);
  });

  // 回帰 (bughunt review #4): on mount the dialog ROOT (tabIndex=-1) holds focus, so it
  // is NOT in the focusable ring. The wrap branches only fire on active===first/last, so
  // the FIRST key being Shift+Tab used to fall through to the browser default and escape
  // to the背面. When focus is on the root, Tab must land on `first` and Shift+Tab on
  // `last` — both trapped inside the dialog.
  it('Shift+Tab from the focused root wraps to the last (no escape to背面)', () => {
    render(<Harness onClose={() => {}} />);
    const dialog = screen.getByTestId('dialog');
    dialog.focus();
    expect(document.activeElement).toBe(dialog);
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(screen.getByTestId('last'));
  });

  it('Tab from the focused root moves into the first focusable (no escape to背面)', () => {
    render(<Harness onClose={() => {}} />);
    const dialog = screen.getByTestId('dialog');
    dialog.focus();
    expect(document.activeElement).toBe(dialog);
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByTestId('first'));
  });
});

/** 重なりの画面のように、焦点を自分の板へ引き戻す側。 */
function KeepFocusHarness(props: { readonly tick: number; readonly disabled?: 'button' | 'fieldset' }): JSX.Element {
  const ref = useRef<HTMLDivElement | null>(null);
  useKeepFocusInModal(ref);
  return (
    <div data-testid="lower-dialog" role="dialog" aria-modal="true" tabIndex={-1} ref={ref}>
      <span>{props.tick}</span>
      <fieldset disabled={props.disabled === 'fieldset'}>
        <button type="button" data-testid="lower-button" disabled={props.disabled === 'button'}>
          lower
        </button>
      </fieldset>
    </div>
  );
}

describe('useKeepFocusInModal（焦点の引き戻し）', () => {
  it('焦点がどこにも無いときは自分の板へ戻す', () => {
    render(<KeepFocusHarness tick={0} />);
    expect(document.activeElement).toBe(screen.getByTestId('lower-dialog'));
  });

  // 入力欄から別の入力欄へフォーカスが移る途中は、フォーカスがどこにも無い。その間の再描画でルート
  // 要素へフォーカスを移すと、ブラウザは次の欄へフォーカスを移さない。
  it('焦点がどこにも無い瞬間の描き直しでは戻さず、一拍置いてもどこにも無ければ戻す', () => {
    vi.useFakeTimers();
    try {
      const { rerender } = render(<KeepFocusHarness tick={0} />);
      const root = screen.getByTestId('lower-dialog');
      const button = screen.getByTestId('lower-button');

      button.focus();
      button.blur();
      rerender(<KeepFocusHarness tick={1} />);
      expect(document.activeElement).toBe(document.body);
      button.focus(); // 移り先へ入った。
      vi.runAllTimers();
      expect(document.activeElement).toBe(button);

      button.blur();
      rerender(<KeepFocusHarness tick={2} />);
      vi.runAllTimers();
      expect(document.activeElement).toBe(root);
    } finally {
      vi.useRealTimers();
    }
  });

  // 押した［適用］が計算中だけ押せなくなる場合。ブラウザがフォーカスを外すのは再描画の後なので、再描画した
  // 時点では、押せなくなったボタンにまだフォーカスが残っている。
  it.each(['button', 'fieldset'] as const)('フォーカスのあるボタンが押せなくなったら（%s）、自分の画面へ戻す', (disabled) => {
    const { rerender } = render(<KeepFocusHarness tick={0} />);
    const button = screen.getByTestId('lower-button');
    button.focus();
    rerender(<KeepFocusHarness tick={1} disabled={disabled} />);
    expect(document.activeElement).toBe(screen.getByTestId('lower-dialog'));
  });

  // 終了・入れ替えの確認が重なっている画面の上に出ている間、再描画のたびに重なっている画面が
  // フォーカスを引き戻すと、確認のボタンへキーボードで届かなくなる。
  it('上に出ている別の確認に焦点がある間は引き戻さない', () => {
    const { rerender } = render(
      <>
        <KeepFocusHarness tick={0} />
        <div data-testid="upper-dialog" role="dialog" aria-modal="true" tabIndex={-1}>
          <button type="button" data-testid="upper-button">
            upper
          </button>
        </div>
      </>,
    );
    const upper = screen.getByTestId('upper-button');
    upper.focus();
    rerender(
      <>
        <KeepFocusHarness tick={1} />
        <div data-testid="upper-dialog" role="dialog" aria-modal="true" tabIndex={-1}>
          <button type="button" data-testid="upper-button">
            upper
          </button>
        </div>
      </>,
    );
    expect(document.activeElement).toBe(upper);
  });

  it('確認ではない背後の部品へ焦点が移っていたら自分の板へ戻す', () => {
    const { rerender } = render(
      <>
        <KeepFocusHarness tick={0} />
        <button type="button" data-testid="behind-button">
          behind
        </button>
      </>,
    );
    screen.getByTestId('behind-button').focus();
    rerender(
      <>
        <KeepFocusHarness tick={1} />
        <button type="button" data-testid="behind-button">
          behind
        </button>
      </>,
    );
    expect(document.activeElement).toBe(screen.getByTestId('lower-dialog'));
  });
});

describe('useModalKeydown: 端に選択肢の組がある画面（B880）', () => {
  function RadioHarness(props: { readonly checked: 'a' | 'b' | null; readonly atEnd?: boolean }): JSX.Element {
    const ref = useRef<HTMLDivElement | null>(null);
    const onKeyDown = useModalKeydown(ref, () => {});
    const radios = (['a', 'b'] as const).map((v) => (
      <input key={v} type="radio" name="g" data-testid={v} checked={props.checked === v} onChange={() => {}} />
    ));
    return (
      <div role="dialog" tabIndex={-1} ref={ref} onKeyDown={onKeyDown}>
        {props.atEnd !== true && radios}
        <button type="button" data-testid="button">
          x
        </button>
        {props.atEnd === true && radios}
      </div>
    );
  }
  const tabFrom = (id: string, shiftKey: boolean): boolean => {
    const el = screen.getByTestId(id);
    el.focus();
    return fireEvent.keyDown(el, { key: 'Tab', shiftKey });
  };

  it('先頭の組で 2 番目を選んでいても、Shift+Tab は後ろの画面へ出ずに末尾へ回る', () => {
    render(<RadioHarness checked="b" />);
    expect(tabFrom('b', true)).toBe(false);
    expect(screen.getByTestId('button')).toHaveFocus();
  });

  it('末尾から Tab で先頭の組へ回ると、選んでいるものにフォーカスする', () => {
    render(<RadioHarness checked="b" />);
    expect(tabFrom('button', false)).toBe(false);
    expect(screen.getByTestId('b')).toHaveFocus();
  });

  it('末尾の組で 1 番目を選んでいるときの Tab は、先頭へ回る', () => {
    render(<RadioHarness checked="a" atEnd />);
    expect(tabFrom('a', false)).toBe(false);
    expect(screen.getByTestId('button')).toHaveFocus();
  });

  it('どれも選んでいない組では、どの選択肢からでも端として回る', () => {
    render(<RadioHarness checked={null} />);
    expect(tabFrom('b', true)).toBe(false);
    expect(screen.getByTestId('button')).toHaveFocus();
  });
});

describe('useModalKeydown: 囲みごと押せなくなった部品（B880）', () => {
  it('押せない囲みの中の部品を、端として数えない', () => {
    function Harness2(): JSX.Element {
      const ref = useRef<HTMLDivElement | null>(null);
      const onKeyDown = useModalKeydown(ref, () => {});
      return (
        <div role="dialog" tabIndex={-1} ref={ref} onKeyDown={onKeyDown}>
          <fieldset disabled>
            <button type="button">押せない</button>
          </fieldset>
          <button type="button" data-testid="a">
            a
          </button>
          <button type="button" data-testid="b">
            b
          </button>
        </div>
      );
    }
    render(<Harness2 />);
    screen.getByTestId('a').focus();
    expect(fireEvent.keyDown(screen.getByTestId('a'), { key: 'Tab', shiftKey: true })).toBe(false);
    expect(screen.getByTestId('b')).toHaveFocus();
  });
});
