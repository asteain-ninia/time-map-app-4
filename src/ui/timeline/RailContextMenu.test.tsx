// 時間軸の右クリックメニューのフォーカス（B1557）。地図の右クリックメニューと同じく、
// 開いたら自分へ移り、閉じたら開く前へ戻り、項目から開いた画面もそこへ戻る。

import { useEffect, useRef, useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useModalKeydown } from '../a11y/focus-trap';

import { RAIL_MENU_ITEM, type RailMenuItem } from './rail-menu';
import { RailContextMenu } from './RailContextMenu';

const ITEMS: readonly RailMenuItem[] = [
  { id: RAIL_MENU_ITEM.JumpToAnchor, label: '項目1', enabled: true, reason: null },
  { id: RAIL_MENU_ITEM.DeleteAnchor, label: '項目2', enabled: true, reason: null },
];

function TestDialog(props: { readonly onClose: () => void }): JSX.Element {
  const ref = useRef<HTMLDivElement | null>(null);
  const onKeyDown = useModalKeydown(ref, props.onClose);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <div data-testid="b1557-dialog" role="dialog" tabIndex={-1} ref={ref} onKeyDown={onKeyDown}>
      <button type="button">中</button>
    </div>
  );
}

function Host(): JSX.Element {
  const [menu, setMenu] = useState(false);
  const [dialog, setDialog] = useState(false);
  return (
    <div>
      <button type="button" data-testid="b1557-origin" onClick={() => setMenu(true)}>
        元
      </button>
      {menu ? (
        <RailContextMenu
          clientX={10}
          clientY={10}
          target="anchor"
          items={ITEMS}
          onSelect={(id) => {
            if (id === RAIL_MENU_ITEM.DeleteAnchor) setDialog(true);
          }}
          onClose={() => setMenu(false)}
        />
      ) : null}
      {dialog ? <TestDialog onClose={() => setDialog(false)} /> : null}
    </div>
  );
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

function openMenu(): HTMLElement {
  render(<Host />);
  const origin = screen.getByTestId('b1557-origin');
  origin.focus();
  fireEvent.click(origin);
  return origin;
}

describe('時間軸の右クリックメニューのフォーカス（B1557）', () => {
  it('開いた直後にメニューがフォーカスを持ち、矢印で項目へ移る', () => {
    openMenu();
    const menu = screen.getByTestId('context-menu');
    expect(menu).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(screen.getAllByTestId('context-menu-item')[0]).toHaveFocus();
  });

  it('Tab で閉じて開く前の部品へ戻る（背後へ抜けない）', async () => {
    const origin = openMenu();
    fireEvent.keyDown(screen.getByTestId('context-menu'), { key: 'Tab' });
    await flush();
    expect(screen.queryByTestId('context-menu')).toBeNull();
    expect(origin).toHaveFocus();
  });

  it('Esc で閉じて開く前の部品へ戻る', async () => {
    const origin = openMenu();
    fireEvent.keyDown(window, { key: 'Escape' });
    await flush();
    expect(screen.queryByTestId('context-menu')).toBeNull();
    expect(origin).toHaveFocus();
  });

  it('項目から開いたダイアログを閉じたら、開く前の部品へ戻る', async () => {
    const origin = openMenu();
    fireEvent.click(screen.getAllByTestId('context-menu-item')[1]!);
    const dialog = screen.getByTestId('b1557-dialog');
    expect(dialog).toHaveFocus();
    await flush();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await flush();
    expect(origin).toHaveFocus();
  });
});
