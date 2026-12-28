// B523–525: 実際の App の地物一覧と「検索して移動」を操作して画面の結果を見る。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence/serialize';
import { buildEmptyProject } from './file-ops/save-context';
import { JUMP_MAX_CANDIDATES, jumpCandidates } from './discovery/jump-palette';
import { LEDGER_ROW_HEIGHT } from './discovery/ledger';
import { LEDGER_STRINGS } from './discovery/strings';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store: unknown = actual.createSessionStore(options);
      captured.stores.push(store);
      return store;
    },
  };
});
const scroll = vi.fn();
const originalScroll = Element.prototype.scrollIntoView;
beforeEach(() => { Element.prototype.scrollIntoView = scroll; scroll.mockClear(); });
afterEach(() => {
  cleanup();
  Element.prototype.scrollIntoView = originalScroll;
  vi.restoreAllMocks();
});
const latest = (): StoreApi<SessionStore<DomainProject>> =>
  captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>;

function project(count = 2, commonName?: string): DomainProject {
  return { ...buildEmptyProject(), histories: Array.from({ length: count }, (_, i) => {
    const id = String.fromCharCode(97 + i);
    const t = leafTile(id, (i % 10) * 4, Math.floor(i / 10) * 4, 3, 3);
    return history(id, [{ year: 1000, features: [withName(t.feature, commonName ?? `テスト${String(i)}`)], vertices: t.vertices }]);
  }) };
}
async function setup(editable: boolean, count = 2): Promise<AppBench> {
  const app = await mountApp(latest, project(count));
  await app.moveTo(1100);
  if (editable) await app.click('mode-view');
  await app.click('sidebar-tab-list');
  expect(app.has('feature-list-item-a')).toBe(true);
  await app.click('feature-list-item-a');
  expect(app.store.getState().selection.activeFeature).toBe(fid('a'));
  return app;
}
async function palette(app: AppBench, query: string): Promise<HTMLElement> {
  await app.key('p', { ctrlKey: true, code: 'KeyP' });
  const input = screen.getByTestId('jump-palette-input');
  act(() => fireEvent.change(input, { target: { value: query } }));
  await app.flush();
  return input;
}

describe('B523: 一覧の中のボタンはEnterで押せる', () => {
  it('地物選択のままTabで通史に移りEnterで通史を開く', async () => {
    const app = await setup(true);
    const user = userEvent.setup();
    const current = screen.getByTestId('list-mode-current');
    current.focus();
    await user.tab();
    expect(screen.getByTestId('list-mode-history')).toHaveFocus();
    await user.keyboard('{Enter}');
    await app.flush();
    expect(screen.getByTestId('list-mode-history')).toHaveAttribute('aria-pressed', 'true');
  });

  it('一覧の器に焦点があるときのEnter・矢印はこれまでどおり', async () => {
    const app = await setup(true);
    screen.getByTestId('ledger-scroller').focus();
    await app.key('ArrowDown', { code: 'ArrowDown' });
    expect(app.store.getState().selection.activeFeature).toBe(fid('b'));
    await app.key('Enter', { code: 'Enter' });
    expect(app.store.getState().selection.activeFeature).toBe(fid('b'));
  });
});

describe('B1109: 地物一覧の両端にキーボードで移動する', () => {
  it('選択した末尾の行が絞り込みで窓から外れても End でもう一度表示できる', async () => {
    const app = await mountApp(latest, project(24, '港'));
    await app.moveTo(1100);
    const list = screen.getByTestId('ledger-scroller');
    Object.defineProperty(list, 'clientHeight', { value: 4 * LEDGER_ROW_HEIGHT });
    list.focus();
    await app.key('End', { code: 'End' });
    fireEvent.scroll(list);
    const last = app.text('app-active-feature');
    expect(list.scrollTop).toBe(20 * LEDGER_ROW_HEIGHT);
    expect(list).toHaveAttribute('aria-activedescendant', `ledger-row-${last}`);
    fireEvent.change(screen.getByTestId('unified-list-filter'), { target: { value: '港' } });
    expect(list.scrollTop).toBe(0);
    expect(app.has(`ledger-row-${last}`)).toBe(false);
    expect(app.text('app-active-feature')).toBe(last);
    list.focus();
    await app.key('End', { code: 'End' });
    expect(list.scrollTop).toBe(20 * LEDGER_ROW_HEIGHT);
    fireEvent.scroll(list);
    expect(list).toHaveAttribute('aria-activedescendant', `ledger-row-${last}`);
    expect(list).toHaveFocus();
    expect(app.text('app-active-feature')).toBe(last);
  });
});

describe('B524: 閲覧のみの印の切替は同じ理由で断る', () => {
  it.each([{ ctrlKey: true }, { metaKey: true }])('閲覧中の修飾クリックを断り、選択と記録は保持する (%j)', async (modifier) => {
    const app = await setup(false);
    const check = screen.getByTestId('ledger-mark-b');
    const before = app.store.getState().domain;
    expect(check).toBeDisabled();
    const reason = check.getAttribute('title');
    expect(reason).toBe(LEDGER_STRINGS.markReadOnly);
    act(() => fireEvent.click(screen.getByTestId('feature-list-item-b'), modifier));
    await app.flush();
    expect(check).not.toBeChecked();
    expect([...app.store.getState().ledger.marked]).toEqual([]);
    expect(app.store.getState().selection.activeFeature).toBe(fid('a'));
    expect(app.store.getState().domain).toBe(before);
    expect(app.text('statusbar-result')).toContain(reason!);
  });

  it('編集可能なら修飾クリックで印を付け外しし、選択は変えない', async () => {
    const app = await setup(true);
    const item = screen.getByTestId('feature-list-item-b');
    act(() => fireEvent.click(item, { ctrlKey: true }));
    await app.flush();
    expect(screen.getByTestId('ledger-mark-b')).toBeChecked();
    expect(app.store.getState().selection.activeFeature).toBe(fid('a'));
    act(() => fireEvent.click(item, { metaKey: true }));
    await app.flush();
    expect(screen.getByTestId('ledger-mark-b')).not.toBeChecked();
  });
});

describe('B525: コマンドの検索結果の並び', () => {
  it('上限を越える全件と、文字で絞り込んだ全件を元の順に返す', () => {
    const commands = Array.from({ length: 40 }, (_, i) => ({
      id: `command-${String(i)}`, label: i % 2 === 0 ? `対象${String(i)}` : `別${String(i)}`,
    }));
    const search = (query: string) => jumpCandidates({
      query, commands, features: [], yearLabel: String, moreLabel: String,
      timelineYears: { min: 0, max: 10000 }, outOfTimelineLabel: String,
    });
    for (const [query, all] of [['>', commands], ['>対象', commands.filter((c) => c.label.startsWith('対象'))]] as const) {
      const result = search(query);
      expect(result.truncated).toBe(0);
      expect(result.candidates).toEqual(all.map((c) => ({ kind: 'command', commandId: c.id, label: c.label })));
    }
    expect(search('>無い')).toEqual({ candidates: [], truncated: 0 });
  });
});

describe('B1105: 地物の検索でも矢印キーで選んだ候補までスクロールする', () => {
  it('同名の地物から「ほかに」へ進み、1 行戻って選ぶ', async () => {
    const app = await mountApp(latest, project(15, '港'));
    await app.moveTo(1100);
    const input = await palette(app, '港');
    const items = screen.getAllByTestId(/^jump-palette-item-/);
    expect(items).toHaveLength(JUMP_MAX_CANDIDATES + 1);
    for (let i = 0; i < JUMP_MAX_CANDIDATES; i++) fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(scroll.mock.instances.at(-1)).toBe(screen.getByTestId('jump-palette-item-more'));
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    const last = items[JUMP_MAX_CANDIDATES - 1]!;
    expect(scroll.mock.instances.at(-1)).toBe(last);
    expect(input).toHaveFocus();
    fireEvent.keyDown(input, { key: 'Enter' });
    await app.flush();
    expect(last.dataset.testid).toBe(`jump-palette-item-${app.text('app-active-feature')}`);
  });
});

describe('B525: コマンド検索の続きを地物一覧へ送らない', () => {
  it('> で全コマンドが並び、12件より後の診断情報まで鍵盤で送って開ける', async () => {
    const app = await setup(true);
    const input = await palette(app, '>');
    // 旧版は「ほかに…」を選ぶとフィルターへ > が入って一覧が0件になる。
    expect(app.has('jump-palette-item-more')).toBe(false);
    const items = [...document.querySelectorAll<HTMLButtonElement>('[data-testid^="jump-palette-item-"]')];
    expect(items.length).toBeGreaterThan(JUMP_MAX_CANDIDATES);
    expect(items.every((el) => el.dataset.kind === 'command')).toBe(true);
    const diag = screen.getByTestId('jump-palette-item-help.diagnostics');
    const index = items.indexOf(diag as HTMLButtonElement);
    expect(index).toBeGreaterThanOrEqual(JUMP_MAX_CANDIDATES);
    for (let i = 0; i < index; i += 1) act(() => fireEvent.keyDown(input, { key: 'ArrowDown' }));
    expect(diag).toHaveAttribute('aria-pressed', 'true');
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
    expect(scroll.mock.instances.at(-1)).toBe(diag);
    expect(input).toHaveFocus();
    act(() => fireEvent.keyDown(input, { key: 'Enter' }));
    await app.flush();
    expect(app.has('jump-palette')).toBe(false);
    expect(app.has('diagnostics-feature-count')).toBe(true);
    expect(screen.getByTestId('unified-list-filter')).toHaveValue('');
  });

  it('地物の検索は引き続き12件と「ほかに」を出し、一覧の絞り込みに送れる', async () => {
    const app = await setup(true, 15);
    await palette(app, 'テスト');
    expect(document.querySelectorAll('[data-kind="feature"]').length).toBe(JUMP_MAX_CANDIDATES);
    await app.click('jump-palette-item-more');
    expect(app.has('jump-palette')).toBe(false);
    expect(screen.getByTestId('unified-list-filter')).toHaveValue('テスト');
  });
});
