// U20 の部品テスト: 右パネルの **上下 2 区画の同時表示**（増分 4 / FR-111 / 設計書 §E-1）。
//
// **増分 4 で排他タブをやめた。** それまでは「片方が `hidden`、押すと入れ替わる」を
// 固定していたが、上下 2 区画では **両方いつも見えている**のが正しい。ここで固定するのは
// 3 つ:
//   1. 2 つの区画が同時に居て、どちらにも `hidden` が付いていない
//   2. 見出しのボタンは「その区画へ寄せる」印を移す（`aria-pressed`）
//   3. 外から寄せる口（`SidebarFocusStore`）が効く ＝ 結合点 #3 の置き換え
//
// **`role="tab"` / `aria-selected` は使わない。** 2 つとも見えている状態で「選ばれている
// タブ」を名乗るのは嘘になるので、押されている状態はトグルボタンの `aria-pressed` で表す。

/// <reference types="@testing-library/jest-dom" />

import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { Sidebar, SIDEBAR_SECTION } from './Sidebar';
import { REVEAL_SCROLLER, SidebarFocusStore } from './sidebar-focus';

describe('Sidebar（増分 4: 上下 2 区画の同時表示）', () => {
  it('地物一覧と選んだ地物の 2 区画が同時に出ていて、どちらも隠れていない', () => {
    render(
      <Sidebar
        initialSection={SIDEBAR_SECTION.List}
        listContent={<div data-testid="ls" />}
        propertiesContent={<div data-testid="pr" />}
      />,
    );
    // FR-111 の「2 区画」という数は守る。変わったのは **同時に見えるか** だけである。
    expect(screen.getByTestId('sidebar-panel-list')).not.toHaveAttribute('hidden');
    expect(screen.getByTestId('sidebar-panel-properties')).not.toHaveAttribute('hidden');
    // 両方の中身が同時に載っている（＝タブを押さなくても素性欄が読める）。
    expect(screen.getByTestId('ls')).toBeInTheDocument();
    expect(screen.getByTestId('pr')).toBeInTheDocument();
  });

  it('見出しのボタンを押すと「いまどちらを見るか」の印が移る（区画は消えない）', () => {
    render(
      <Sidebar
        initialSection={SIDEBAR_SECTION.List}
        listContent={<div data-testid="ls" />}
        propertiesContent={<div data-testid="pr" />}
      />,
    );
    expect(screen.getByTestId('sidebar-tab-list')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('sidebar-tab-properties')).toHaveAttribute(
      'aria-pressed',
      'false',
    );

    fireEvent.click(screen.getByTestId('sidebar-tab-properties'));

    expect(screen.getByTestId('sidebar-tab-properties')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByTestId('sidebar-tab-list')).toHaveAttribute('aria-pressed', 'false');
    // **押しても区画は消えない**（ここが排他タブとの違い）。
    expect(screen.getByTestId('sidebar-panel-list')).not.toHaveAttribute('hidden');
    expect(screen.getByTestId('ls')).toBeInTheDocument();
  });

  it('見出しを押すと、中身の側でスクロールしている器も先頭へ戻す（B657）。もう片方の区画は動かさない', () => {
    const scroller = (id: string) => <div data-testid={id} {...REVEAL_SCROLLER} />;
    render(<Sidebar listContent={scroller('ls')} propertiesContent={scroller('pr')} />);
    screen.getByTestId('ls').scrollTop = 120;
    screen.getByTestId('pr').scrollTop = 340;

    fireEvent.click(screen.getByTestId('sidebar-tab-properties'));

    expect(screen.getByTestId('pr').scrollTop).toBe(0);
    expect(screen.getByTestId('ls').scrollTop).toBe(120);
  });

  it('見出しと区画が id + aria-controls / aria-labelledby で結ばれている', () => {
    render(<Sidebar initialSection={SIDEBAR_SECTION.List} />);
    const head = screen.getByTestId('sidebar-tab-list');
    const panel = screen.getByTestId('sidebar-panel-list');
    expect(head).toHaveAttribute('id', 'sidebar-tab-list');
    expect(head).toHaveAttribute('aria-controls', 'sidebar-panel-list');
    expect(panel).toHaveAttribute('id', 'sidebar-panel-list');
    expect(panel).toHaveAttribute('aria-labelledby', 'sidebar-tab-list');
  });

  // 結合点 #3 の置き換え。旧実装は `document.getElementById('sidebar-tab-properties')
  // ?.click()` で、**DOM に在ることと押すと切り替わることの両方**に依存していた。
  it('外からの「この区画へ寄せて」の口が効く（結合点 #3 の置き換え）', () => {
    const focusStore = new SidebarFocusStore();
    render(
      <Sidebar
        initialSection={SIDEBAR_SECTION.List}
        focusStore={focusStore}
        listContent={<div data-testid="ls" />}
        propertiesContent={<div data-testid="pr" />}
      />,
    );
    expect(screen.getByTestId('sidebar-tab-properties')).toHaveAttribute(
      'aria-pressed',
      'false',
    );

    act(() => {
      focusStore.focus(SIDEBAR_SECTION.Properties);
    });

    expect(screen.getByTestId('sidebar-tab-properties')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('同じ区画へ続けて 2 回寄せても、2 回とも届く（要求ごとに別物として扱う）', () => {
    const focusStore = new SidebarFocusStore();
    const seen: string[] = [];
    focusStore.subscribe((r) => seen.push(`${r.section}:${String(r.nonce)}`));
    focusStore.focus(SIDEBAR_SECTION.Properties);
    focusStore.focus(SIDEBAR_SECTION.Properties);
    expect(seen).toEqual(['properties:1', 'properties:2']);
  });

  it('仕切りが居る（掴んで上下に動かせる）', () => {
    render(<Sidebar />);
    const splitter = screen.getByTestId('sidebar-splitter');
    expect(splitter).toHaveAttribute('role', 'separator');
    expect(splitter).toHaveAttribute('aria-orientation', 'horizontal');
  });

  // `role="separator"` は「動かせる仕切り」を表す。**動かす手段と現在値の両方が必要**になるため、
  // キーボード操作でのフォーカス到達（tabIndex）・矢印キー・Home/End と、支援技術へ渡す現在値
  // （aria-valuenow / min / max）をここで検証する。
  it('仕切りは鍵盤で動かせて、現在値を持っている', () => {
    render(<Sidebar listContent={<div />} propertiesContent={<div />} />);
    const splitter = screen.getByTestId('sidebar-splitter');
    expect(splitter).toHaveAttribute('tabindex', '0');
    expect(splitter).toHaveAttribute('aria-valuenow');
    expect(splitter).toHaveAttribute('aria-valuemin', '172');
    expect(splitter).toHaveAttribute('aria-valuemax');

    const list = screen.getByTestId('sidebar-panel-list');
    // レイアウト計算を行わない環境のため、寸法そのものは測れない（教訓 5.49）。ここでは「キーボード
    // 操作でフォーカスでき、上段の高さが px で固定される」ところまで確認する。
    expect(list.getAttribute('style') ?? '').not.toContain('flex');
    fireEvent.keyDown(splitter, { key: 'ArrowDown' });
    expect(list.getAttribute('style') ?? '').toContain('flex');
    const afterDown = list.getAttribute('style') ?? '';
    fireEvent.keyDown(splitter, { key: 'Home' });
    expect(list.getAttribute('style') ?? '').toContain('172px');
    // 窓が低くなったら CSS の下限まで縮む（B501）。縮まない `0 0` だと下の区画が枠の外へ出る。
    expect(list.style.flex).toBe('0 1 172px');
    expect(list.getAttribute('style') ?? '').not.toBe(afterDown);
  });

  it.each(['double-click', 'Enter'] as const)('B1059: %s で既定の割合に戻る', (method) => {
    const heights: (number | null)[] = [];
    const { rerender } = render(<Sidebar listHeight={320} onListHeightChange={(h) => { heights.push(h); }} />);
    const list = screen.getByTestId('sidebar-panel-list');
    const splitter = screen.getByTestId('sidebar-splitter');
    expect(list.style.flex).toBe('0 1 320px');
    if (method === 'double-click') fireEvent.doubleClick(splitter);
    else fireEvent.keyDown(splitter, { key: method });
    expect(list.style.flex).toBe('');
    expect(heights).toEqual([null]);
    rerender(<Sidebar listHeight={null} onListHeightChange={(h) => { heights.push(h); }} />);
    expect(list.style.flex).toBe('');
    fireEvent.keyDown(splitter, { key: 'Enter' });
    fireEvent.doubleClick(splitter);
    expect(heights).toEqual([null]);
    fireEvent.keyDown(splitter, { key: 'Home' });
    expect(list.style.flex).toBe('0 1 172px');
    expect(heights).toEqual([null, 172]);
  });

  it('前に決めた高さで表示し、動かし終えた高さを知らせる（B979）', () => {
    const heights: (number | null)[] = [];
    const onListHeightChange = (h: number | null): void => { heights.push(h); };
    const { rerender } = render(<Sidebar listHeight={null} onListHeightChange={onListHeightChange} />);
    const list = screen.getByTestId('sidebar-panel-list');
    expect(list.style.flex).toBe('');
    // 設定ファイルは起動の後に読み終わる。
    rerender(<Sidebar listHeight={320} onListHeightChange={onListHeightChange} />);
    expect(list.style.flex).toBe('0 1 320px');
    expect(heights).toEqual([]);
    fireEvent.keyDown(screen.getByTestId('sidebar-splitter'), { key: 'Home' });
    expect(heights).toEqual([172]);
  });

  it.each([
    // 全体 600 では、上段の上限が 294。
    [600, [0], []],
    [600, [10], []],
    [600, [-10, 0], []],
    [600, [-10], [284]],
    [800, [10], [304]],
  ] as const)('全体 %i で縮んで表示された境界は、縦に %j 動かすと %j を知らせる（B979）', (total, moves, expected) => {
    const heights: (number | null)[] = [];
    render(<Sidebar listHeight={600} onListHeightChange={(h) => { heights.push(h); }} />);
    const splitter = screen.getByTestId('sidebar-splitter');
    const box = (height: number) => () => new DOMRect(0, 0, 300, height);
    const list = screen.getByTestId('sidebar-panel-list');
    vi.spyOn(list, 'getBoundingClientRect').mockImplementation(box(294));
    vi.spyOn(splitter.parentElement!, 'getBoundingClientRect').mockImplementation(box(total));
    splitter.setPointerCapture = vi.fn();
    splitter.hasPointerCapture = () => false;
    fireEvent.pointerDown(splitter, { pointerId: 1, clientX: 5, clientY: 300 });
    for (const dy of moves) fireEvent.pointerMove(splitter, { pointerId: 1, clientX: 6, clientY: 300 + dy });
    fireEvent.pointerUp(splitter, { pointerId: 1, clientX: 6, clientY: 300 + moves.at(-1)! });
    expect(heights).toEqual(expected);
    expect(list.style.flex).toBe(`0 1 ${String(expected[0] ?? 600)}px`);
  });

  it('上限まで縮んだ境界を矢印で下げても、決めた高さを残す（B979）', () => {
    const heights: (number | null)[] = [];
    render(<Sidebar listHeight={600} onListHeightChange={(h) => { heights.push(h); }} />);
    const splitter = screen.getByTestId('sidebar-splitter');
    const list = screen.getByTestId('sidebar-panel-list');
    vi.spyOn(list, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 300, 294));
    vi.spyOn(splitter.parentElement!, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 300, 600));
    fireEvent.keyDown(splitter, { key: 'ArrowDown' });
    fireEvent.keyDown(splitter, { key: 'End' });
    expect(heights).toEqual([]);
    expect(list.style.flex).toBe('0 1 600px');
    fireEvent.keyDown(splitter, { key: 'ArrowUp' });
    expect(heights).toHaveLength(1);
  });

  it('下限まで縮んだ境界を上げる操作は、いちばん低い高さに決める（B979）', () => {
    const heights: (number | null)[] = [];
    render(<Sidebar listHeight={600} onListHeightChange={(h) => { heights.push(h); }} />);
    const splitter = screen.getByTestId('sidebar-splitter');
    const list = screen.getByTestId('sidebar-panel-list');
    vi.spyOn(list, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 300, 172));
    vi.spyOn(splitter.parentElement!, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 300, 400));
    splitter.setPointerCapture = vi.fn();
    splitter.hasPointerCapture = () => false;
    fireEvent.pointerDown(splitter, { pointerId: 1, clientX: 5, clientY: 300 });
    fireEvent.pointerMove(splitter, { pointerId: 1, clientX: 5, clientY: 280 });
    fireEvent.pointerUp(splitter, { pointerId: 1, clientX: 5, clientY: 280 });
    fireEvent.keyDown(splitter, { key: 'ArrowUp' });
    fireEvent.keyDown(splitter, { key: 'Home' });
    expect(heights).toEqual([172, 172, 172]);
    expect(list.style.flex).toBe('0 1 172px');
  });
});
