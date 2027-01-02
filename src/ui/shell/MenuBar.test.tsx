// U20 React component tests: the standard menu bar — open/close契機 (UX一貫性:
// メニューも他オーバーレイ(設定/競合/ヘルプ)・コンテキストメニューと同じく Esc /
// 外側クリックで閉じる, ContextMenu と同型の close契機). FR-111.


import { useEffect, useRef, useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useModalKeydown } from '../a11y/focus-trap';
import { EDIT_MODE } from '../state/session';
import { COMMAND_ID, CommandRegistry } from './commands';
import { MENU_KEY, STANDARD_MENUS } from './menu';
import { MenuBar } from './MenuBar';
import { TOOLTIPS } from './strings';

function setup(
  mode: typeof EDIT_MODE.View | typeof EDIT_MODE.Edit = EDIT_MODE.Edit,
  onOpenChange?: (open: boolean) => void,
) {
  const registry = new CommandRegistry();
  registry.register(COMMAND_ID.FileNew, { run: vi.fn() });
  registry.register(COMMAND_ID.FileOpen, { run: vi.fn() });
  const view = render(
    <MenuBar
      registry={registry}
      mode={mode}
      platform="other"
      {...(onOpenChange ? { onOpenChange } : {})}
    />,
  );
  return { registry, view };
}

describe('MenuBar close契機 (UX一貫性)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('定義にあるメニューのボタンを、全部その順に並べる', () => {
    const { view } = setup();
    const buttons = [...view.container.querySelectorAll('button[aria-expanded]')];
    expect(buttons.map((b) => b.getAttribute('data-testid'))).toEqual(
      STANDARD_MENUS.map((menu) => `menu-${menu.key}`),
    );
  });

  it('toggles a menu open and closed via its button', () => {
    setup();
    const fileBtn = screen.getByTestId(`menu-${MENU_KEY.File}`);
    expect(screen.queryByTestId(`menu-items-${MENU_KEY.File}`)).not.toBeInTheDocument();
    fireEvent.click(fileBtn);
    expect(screen.getByTestId(`menu-items-${MENU_KEY.File}`)).toBeInTheDocument();
    expect(fileBtn).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(fileBtn);
    expect(screen.queryByTestId(`menu-items-${MENU_KEY.File}`)).not.toBeInTheDocument();
  });

  it('Escape closes the open menu (他モーダルと同じ離脱経路)', () => {
    setup();
    fireEvent.click(screen.getByTestId(`menu-${MENU_KEY.File}`));
    expect(screen.getByTestId(`menu-items-${MENU_KEY.File}`)).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });

    expect(screen.queryByTestId(`menu-items-${MENU_KEY.File}`)).not.toBeInTheDocument();
    expect(screen.getByTestId(`menu-${MENU_KEY.File}`)).toHaveAttribute('aria-expanded', 'false');
  });

  it('an outside pointerdown closes the open menu (背面操作を遮らない)', () => {
    vi.useFakeTimers();
    setup();
    fireEvent.click(screen.getByTestId(`menu-${MENU_KEY.File}`));
    expect(screen.getByTestId(`menu-items-${MENU_KEY.File}`)).toBeInTheDocument();

    // Before the deferred attach fires, the opening click cannot self-close.
    fireEvent.pointerDown(document.body);
    expect(screen.getByTestId(`menu-items-${MENU_KEY.File}`)).toBeInTheDocument();

    // After the deferred attach, an outside interaction closes it.
    act(() => {
      vi.runAllTimers();
    });
    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId(`menu-items-${MENU_KEY.File}`)).not.toBeInTheDocument();
  });

  it('a pointerdown inside the bar does not close the menu', () => {
    vi.useFakeTimers();
    setup();
    fireEvent.click(screen.getByTestId(`menu-${MENU_KEY.File}`));
    act(() => {
      vi.runAllTimers(); // flush the deferred outside-click attach
    });

    fireEvent.pointerDown(screen.getByTestId('menubar'));

    expect(screen.getByTestId(`menu-items-${MENU_KEY.File}`)).toBeInTheDocument();
  });
});

// B588: 灰色の理由はツールバーの吹き出しと同じ 1 本から出す。
describe('閲覧のみで押せない項目の吹き出し', () => {
  const tipOf = (id: string): string =>
    screen
      .getByTestId('menubar')
      .querySelector(`[data-command="${id}"]`)
      ?.closest('.tooltip')
      ?.querySelector('[role="tooltip"]')?.textContent ?? '';

  it('編集ロックを解除すれば使える項目だけが、閲覧のみを理由に言う', () => {
    const registry = new CommandRegistry();
    registry.register(COMMAND_ID.ToolsAddFace, { run: vi.fn() });
    registry.register(COMMAND_ID.ToolsSelect, { run: vi.fn() });
    registry.register(COMMAND_ID.ToolsSurvey, { run: vi.fn() });
    // 解除しても押せない項目（対象が無いなど）。
    registry.register(COMMAND_ID.ToolsKnife, { run: vi.fn(), canRun: () => false });
    const { rerender } = render(<MenuBar registry={registry} mode={EDIT_MODE.View} platform="other" />);
    fireEvent.click(screen.getByTestId(`menu-${MENU_KEY.Tools}`));
    expect(tipOf(COMMAND_ID.ToolsAddFace)).toMatch(/閲覧のみ.*使えません.*編集ロックを解除/);
    for (const id of [COMMAND_ID.ToolsSelect, COMMAND_ID.ToolsKnife]) {
      expect(tipOf(id), id).toBe(TOOLTIPS[id]);
    }
    expect(tipOf(COMMAND_ID.ToolsSurvey)).not.toContain('使えません');

    rerender(<MenuBar registry={registry} mode={EDIT_MODE.Edit} platform="other" />);
    expect(tipOf(COMMAND_ID.ToolsAddFace)).toBe(TOOLTIPS[COMMAND_ID.ToolsAddFace]);
  });
});

// メニューの開閉を外へ報せる／Escape を捕捉段で止める。
describe('メニューの開閉の報せと Escape の段（手直し D4 / 設計書 §D.4）', () => {
  it('開いているかどうかが変わったときだけ onOpenChange が呼ばれる', () => {
    const onOpenChange = vi.fn();
    setup(EDIT_MODE.Edit, onOpenChange);
    // 取り付け直後に「閉じている」が 1 回。
    expect(onOpenChange.mock.calls).toEqual([[false]]);

    fireEvent.click(screen.getByTestId(`menu-${MENU_KEY.File}`));
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    const afterOpen = onOpenChange.mock.calls.length;

    // **メニューを渡り歩いても開いていることは変わらない** ―― 報せは流れない。
    fireEvent.click(screen.getByTestId(`menu-${MENU_KEY.Edit}`));
    expect(screen.getByTestId(`menu-items-${MENU_KEY.Edit}`)).toBeInTheDocument();
    expect(onOpenChange.mock.calls.length).toBe(afterOpen);

    fireEvent.click(screen.getByTestId(`menu-${MENU_KEY.Edit}`));
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it('部品ごと消えるときも「閉じた」が流れる（鍵盤の持ち主が固まらない＝K-5）', () => {
    const onOpenChange = vi.fn();
    const { view } = setup(EDIT_MODE.Edit, onOpenChange);
    fireEvent.click(screen.getByTestId(`menu-${MENU_KEY.File}`));
    expect(onOpenChange).toHaveBeenLastCalledWith(true);

    view.unmount();
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it('Escape はメニューが捕捉段で受けて止める（同じ 1 回で大域の Escape が走らない）', () => {
    // **設計書 §D.4 の階段は 1 回に 1 段**である。バブル段で聞くと、メニューを
    // 閉じる Escape が大域の Escape（選択を外す）と同時に走り、**1 回押しただけで
    // メニューが閉じたうえに選択まで外れて**しまう。
    const global = vi.fn();
    window.addEventListener('keydown', global);
    try {
      setup();
      fireEvent.click(screen.getByTestId(`menu-${MENU_KEY.File}`));
      expect(screen.getByTestId(`menu-items-${MENU_KEY.File}`)).toBeInTheDocument();

      // **`window` ではなく本文へ打つ。** `window` を的にすると捕捉段もバブル段も
      // 「的の上」で同列に呼ばれ、`stopPropagation()` では止まらない（止まるのは
      // 別のノードへ伝わる分だけ）。実アプリでの打鍵の的は本文か焦点のある要素である。
      fireEvent.keyDown(document.body, { key: 'Escape' });

      expect(screen.queryByTestId(`menu-items-${MENU_KEY.File}`)).not.toBeInTheDocument();
      expect(global, 'メニューを閉じる Escape が大域まで抜けた').not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', global);
    }
  });

  it('メニューが閉じているあいだの Escape は大域へそのまま通る', () => {
    // イベントを捕捉するのは **開いているあいだだけ** にする。閉じているのに捕捉すると、Escape
    // キーの段階処理（選択を外す → 道具を戻す）が動かなくなる。
    const global = vi.fn();
    window.addEventListener('keydown', global);
    try {
      setup();
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(global).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('keydown', global);
    }
  });
});

describe('MenuBar の鍵盤（バグ狩り 2026-11-08 の 3 回目 1-7）', () => {
  it('上の段で ↓ を押すと開き、最初の項目へ焦点が移る。↓ ↑ で項目を動く', () => {
    setup();
    const fileBtn = screen.getByTestId(`menu-${MENU_KEY.File}`);
    fileBtn.focus();
    fireEvent.keyDown(fileBtn, { key: 'ArrowDown' });
    const items = Array.from(
      screen.getByTestId(`menu-items-${MENU_KEY.File}`).querySelectorAll<HTMLButtonElement>(
        '.menubar__item:not([disabled])',
      ),
    );
    expect(items.length).toBeGreaterThan(1);
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0] as HTMLElement, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(items[1] as HTMLElement, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items[0]);
  });

  it('← → で隣のメニューを開く', () => {
    setup();
    const fileBtn = screen.getByTestId(`menu-${MENU_KEY.File}`);
    fileBtn.focus();
    fireEvent.keyDown(fileBtn, { key: 'ArrowDown' });
    const first = document.activeElement as HTMLElement;
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(screen.queryByTestId(`menu-items-${MENU_KEY.File}`)).not.toBeInTheDocument();
    const second = screen.getByTestId(`menu-${MENU_KEY.Edit}`);
    expect(second).toHaveAttribute('aria-expanded', 'true');
  });

  it('Esc で閉じると、焦点は上の段のボタンへ戻る', () => {
    setup();
    const fileBtn = screen.getByTestId(`menu-${MENU_KEY.File}`);
    fileBtn.focus();
    fireEvent.keyDown(fileBtn, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId(`menu-items-${MENU_KEY.File}`)).not.toBeInTheDocument();
    expect(document.activeElement).toBe(fileBtn);
  });

  it('項目で Tab を押すとメニューが閉じる（開いたまま外へ出ない）', () => {
    setup();
    const fileBtn = screen.getByTestId(`menu-${MENU_KEY.File}`);
    fileBtn.focus();
    fireEvent.keyDown(fileBtn, { key: 'ArrowDown' });
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Tab' });
    expect(screen.queryByTestId(`menu-items-${MENU_KEY.File}`)).not.toBeInTheDocument();
    expect(document.activeElement).toBe(fileBtn);
  });

  it('焦点が外へ出たらメニューは閉じる', () => {
    setup();
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    try {
      const fileBtn = screen.getByTestId(`menu-${MENU_KEY.File}`);
      fireEvent.click(fileBtn);
      fireEvent.blur(fileBtn, { relatedTarget: outside });
      expect(screen.queryByTestId(`menu-items-${MENU_KEY.File}`)).not.toBeInTheDocument();
    } finally {
      outside.remove();
    }
  });
});

describe('MenuBar: すでに開いているメニューへ矢印で入る（GPT 審査 1）', () => {
  it('クリックで開いたあとの ↓ で最初の項目へ、↑ で最後の項目へ焦点が移る', () => {
    setup();
    const fileBtn = screen.getByTestId(`menu-${MENU_KEY.File}`);
    fireEvent.click(fileBtn);
    fileBtn.focus();
    const items = (): HTMLButtonElement[] =>
      Array.from(
        screen.getByTestId(`menu-items-${MENU_KEY.File}`).querySelectorAll<HTMLButtonElement>(
          '.menubar__item:not([disabled])',
        ),
      );
    fireEvent.keyDown(fileBtn, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items()[0]);
    fileBtn.focus();
    fireEvent.keyDown(fileBtn, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items()[items().length - 1]);
  });
});

describe('MenuBar: F10 でメニューバーへ移る（B170）', () => {
  const file = (): HTMLElement => screen.getByTestId(`menu-${MENU_KEY.File}`);
  function withOrigin(run: (origin: HTMLButtonElement, registry: CommandRegistry) => void): void {
    const { registry } = setup();
    const origin = document.createElement('button');
    document.body.appendChild(origin);
    try {
      origin.focus();
      act(() => {
        registry.dispatch(COMMAND_ID.ViewFocusMenuBar);
      });
      expect(file()).toHaveFocus();
      run(origin, registry);
    } finally {
      origin.remove();
    }
  }

  it('Esc で元の部品へ戻り、大域の選択解除へは渡さない', () => {
    withOrigin((origin) => {
      const behind = vi.fn();
      window.addEventListener('keydown', behind);
      fireEvent.keyDown(file(), { key: 'Escape' });
      window.removeEventListener('keydown', behind);
      expect(origin).toHaveFocus();
      expect(behind).not.toHaveBeenCalled();
    });
  });

  it('もう一度 F10 を押しても戻る。メニューを開いていれば閉じて戻る', () => {
    withOrigin((origin) => {
      fireEvent.keyDown(file(), { key: 'ArrowDown' });
      expect(screen.getByTestId(`menu-items-${MENU_KEY.File}`)).toBeInTheDocument();
      fireEvent.keyDown(document.activeElement!, { key: 'F10' });
      expect(screen.queryByTestId(`menu-items-${MENU_KEY.File}`)).not.toBeInTheDocument();
      expect(origin).toHaveFocus();
    });
  });

  it('← → で隣のメニューへ移る間もフォーカスはメニューバーの中にあり、戻り先を忘れない', () => {
    withOrigin((origin) => {
      fireEvent.keyDown(file(), { key: 'ArrowDown' });
      const bar = screen.getByTestId('menubar');
      const cameFromInside: boolean[] = [];
      const record = (e: FocusEvent): void =>
        void cameFromInside.push(e.relatedTarget instanceof Node && bar.contains(e.relatedTarget));
      bar.addEventListener('focus', record, true);
      fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
      bar.removeEventListener('focus', record, true);
      expect(screen.getByTestId(`menu-items-${MENU_KEY.Edit}`)).toBeInTheDocument();
      expect(cameFromInside.length).toBeGreaterThan(0);
      expect(cameFromInside).not.toContain(false);
      fireEvent.keyDown(document.activeElement!, { key: 'F10' });
      expect(origin).toHaveFocus();
    });
  });

  it('マウスで開いたメニューの F10 は、閉じて上の段へ戻る', () => {
    setup();
    fireEvent.click(file());
    fireEvent.keyDown(file(), { key: 'ArrowDown' });
    fireEvent.keyDown(document.activeElement!, { key: 'F10' });
    expect(screen.queryByTestId(`menu-items-${MENU_KEY.File}`)).not.toBeInTheDocument();
    expect(file()).toHaveFocus();
  });

  it('F10 で来ていなければ、閉じたメニューの上の Esc は今までどおり大域へ渡す', () => {
    setup();
    const behind = vi.fn();
    window.addEventListener('keydown', behind);
    file().focus();
    fireEvent.keyDown(file(), { key: 'Escape' });
    window.removeEventListener('keydown', behind);
    expect(behind).toHaveBeenCalledTimes(1);
  });

  // B1556: F10 で来て項目から開いた画面を閉じたら、F10 の前の所へ戻る（上段ボタンではない）。
  it.each([
    ['元の部品', true],
    ['どこにも無い状態', false],
  ])('項目から開いたダイアログを閉じたら%sへ戻る（B1556）', async (_label, fromOrigin) => {
    function TestDialog(props: { readonly onClose: () => void }): JSX.Element {
      const ref = useRef<HTMLDivElement | null>(null);
      const onKeyDown = useModalKeydown(ref, props.onClose);
      useEffect(() => {
        ref.current?.focus();
      }, []);
      return (
        <div data-testid="b1556-dialog" role="dialog" tabIndex={-1} ref={ref} onKeyDown={onKeyDown}>
          <button type="button">中</button>
        </div>
      );
    }
    let hostRegistry: CommandRegistry | null = null;
    function Host(): JSX.Element {
      const [dialog, setDialog] = useState(false);
      const [registry] = useState(() => new CommandRegistry());
      hostRegistry = registry;
      useEffect(() => {
        registry.register(COMMAND_ID.FileNew, { run: () => setDialog(true) });
      }, [registry]);
      return (
        <div>
          <button type="button" data-testid="b1556-origin">
            元
          </button>
          <MenuBar registry={registry} mode={EDIT_MODE.Edit} platform="other" />
          {dialog ? <TestDialog onClose={() => setDialog(false)} /> : null}
        </div>
      );
    }
    render(<Host />);
    const origin = screen.getByTestId('b1556-origin');
    if (fromOrigin) origin.focus();
    act(() => {
      hostRegistry!.dispatch(COMMAND_ID.ViewFocusMenuBar);
    });
    expect(file()).toHaveFocus();
    fireEvent.keyDown(file(), { key: 'ArrowDown' });
    const item = screen
      .getByTestId('menubar')
      .querySelector<HTMLElement>(`[data-command="${COMMAND_ID.FileNew}"]`)!;
    fireEvent.click(item);
    const dialog = screen.getByTestId('b1556-dialog');
    expect(dialog).toHaveFocus();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await act(async () => {
      await Promise.resolve();
    });
    if (fromOrigin) expect(origin).toHaveFocus();
    else expect(document.body).toHaveFocus();
  });
});
