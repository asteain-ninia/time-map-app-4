// 第124キュー: 一覧の実配線と保存記録を、複数の操作を組み合わせて見比べる。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { CONTEXT_MENU_ITEM_MESSAGES } from '../domain/context-menu/item-messages';
import { aggregate, history, leafTile } from '../domain/deletion/fixtures';
import { serialize, type DomainProject } from '../domain/persistence';
import { LEDGER_STRINGS } from './discovery/strings';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import type { SessionStore } from './state/store';
import { COMMAND_ID } from './shell/commands';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store = actual.createSessionStore(options);
    captured.stores.push(store);
    return store;
  } };
});
const originalScroll = Element.prototype.scrollIntoView;
beforeEach(() => { Element.prototype.scrollIntoView = () => {}; });
afterEach(() => { cleanup(); vi.restoreAllMocks(); Element.prototype.scrollIntoView = originalScroll; captured.stores.length = 0; });

const latest = () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>;
const selected = (app: AppBench) => app.text('app-active-feature');
const state = (app: AppBench) => app.store.getState().domain;
const currentRows = () => screen.queryAllByTestId(/^ledger-row-/).map(e => e.dataset.testid!.slice(11)).sort();
const historyRows = () => screen.queryAllByTestId(/^event-list-item-/).map(e => e.dataset.testid!.slice(16)).sort();

function material(): DomainProject {
  const a = leafTile('a', 0, 0, 8, 8), b = leafTile('b', 15, 0, 8, 8), c = leafTile('c', 30, 0, 8, 8);
  const named = (t: typeof a, name: string, kindLabel: string) => ({ features: [{ ...withName(t.feature, name), kindLabel }], vertices: t.vertices });
  return { ...buildEmptyProject(), histories: [
    history('a', [{ year: 1000, ...named(a, 'アーカイブ', '古都') }, { year: 1300, ...named(a, '新都', '首府') }]),
    history('b', [{ year: 1000, end: 1400, ...named(b, 'ビー', '古都') }]),
    history('c', [{ year: 1200, ...named(c, 'シー', '港町') }]),
  ] };
}
async function setup(root = material()) {
  const app = await mountApp(latest, root);
  await app.moveTo(1100);
  await app.click('mode-view');
  await app.click('sidebar-tab-list');
  await app.click('list-shape-flat');
  return app;
}
async function filter(app: AppBench, value: string) {
  const input = screen.getByTestId('unified-list-filter');
  act(() => { input.focus(); fireEvent.change(input, { target: { value } }); });
  await app.flush();
}
async function palette(app: AppBench, query: string) {
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  await app.key('p', { ctrlKey: true, code: 'KeyP' });
  act(() => fireEvent.change(screen.getByTestId('jump-palette-input'), { target: { value: query } }));
  await app.flush();
}
async function deleteRow(app: AppBench, id: string) {
  act(() => fireEvent.contextMenu(screen.getByTestId('ledger-row-' + id)));
  await app.flush();
  expect(selected(app)).toBe(id);
  const item = screen.getAllByTestId('context-menu-item').find(e => e.textContent === CONTEXT_MENU_ITEM_MESSAGES.delete);
  expect(item).toBeDefined();
  act(() => fireEvent.click(item!));
  await app.flush();
  expect(selected(app)).toBe(id);
  await app.click('delete-impact-confirm');
  await waitFor(() => expect(state(app).histories.some(h => h.featureId === id)).toBe(false));
}

describe('第124: 一覧の組合せ探索', () => {
  it('B1107: 存在しない期間と年による上位領域の変更をまたいで、一覧は実際にある選択行だけを指す', async () => {
    const west = leafTile('a', 0, 0, 4, 4, 'w');
    const east = leafTile('a', 0, 0, 4, 4, 'e');
    const b = leafTile('b', 10, 0, 4, 4);
    const app = await setup({ ...buildEmptyProject(), histories: [
      history('w', [{ year: 1000, features: [withName(aggregate('w'), '西')], vertices: [] }]),
      history('e', [{ year: 1000, features: [withName(aggregate('e'), '東')], vertices: [] }]),
      history('a', [
        { year: 1000, end: 1200, features: [withName(west.feature, '港')], vertices: west.vertices },
        { year: 1300, features: [withName(east.feature, '新港')], vertices: east.vertices },
      ]),
      history('b', [{ year: 1000, features: [withName(b.feature, '港')], vertices: b.vertices }]),
    ] });
    await app.click('list-shape-tree');
    await filter(app, '港');
    await app.click('feature-list-item-a');
    await app.click('ledger-mark-a');
    await app.click('ledger-mark-b');
    const list = screen.getByTestId('ledger-scroller');
    list.focus();
    expect(list).toHaveAttribute('aria-activedescendant', 'ledger-row-a');
    expect(app.text('parent-value')).toBe('西');
    expect(app.store.getState().ledger.marked.size).toBe(2);
    await app.moveTo(1250);
    expect(selected(app)).toBe('a');
    expect(app.has('property-absent')).toBe(true);
    expect([...app.store.getState().ledger.marked]).toEqual(['b']);
    expect(app.has('ledger-row-a')).toBe(false);
    expect(list).not.toHaveAttribute('aria-activedescendant');
    await app.moveTo(1350);
    expect(selected(app)).toBe('a');
    expect(app.text('property-title-name')).toBe('新港');
    expect(app.text('parent-value')).toBe('東');
    expect(list).toHaveAttribute('aria-activedescendant', 'ledger-row-a');
    expect(screen.getByTestId('ledger-row-a')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('ledger-mark-a')).not.toBeChecked();
    expect(screen.getByTestId('ledger-mark-b')).toBeChecked();
    expect(list).toHaveFocus();
  });

  it('B1106: 通史で焦点のある行が改名の取り消しで消えても、矢印で残った行へ移れる', async () => {
    const app = await setup();
    await app.moveTo(1000);
    await app.click('feature-list-item-a');
    fireEvent.doubleClick(screen.getByTestId('feature-list-item-a'));
    const input = screen.getByTestId('ledger-name-input-a');
    fireEvent.change(input, { target: { value: 'ビー' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await app.flush();
    await app.click('list-mode-history');
    await filter(app, 'ビー');
    expect(historyRows()).toEqual(['anchor-a-0', 'anchor-b-0']);
    await app.key('ArrowDown', { code: 'ArrowDown' });
    expect(screen.getByTestId('event-list-item-anchor-a-0')).toHaveFocus();
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(historyRows()).toEqual(['anchor-b-0']);
    expect(selected(app)).toBe('a');
    expect(screen.getByTestId('ledger-scroller')).toHaveFocus();
    await app.key('ArrowDown', { code: 'ArrowDown' });
    expect(screen.getByTestId('event-list-item-anchor-b-0')).toHaveFocus();
    expect(selected(app)).toBe('a');
    await app.key('y', { ctrlKey: true, code: 'KeyY' });
    expect(historyRows()).toEqual(['anchor-a-0', 'anchor-b-0']);
    expect(screen.getByTestId('event-list-item-anchor-b-0')).toHaveFocus();
  });

  it('現在時刻の名前・種別を年替えと階層・一覧の切替で照合する', async () => {
    const app = await setup();
    const before = serialize(state(app));
    for (const [year, q, expected, total] of [
      [1100, '', ['a','b'], 2], [1100, '古都', ['a','b'], 2], [1250, '港町', ['c'], 3],
      [1350, '古都', ['b'], 3], [1350, '首府', ['a'], 3], [1500, '古都', [], 2],
    ] as const) {
      await app.moveTo(year); await filter(app, q);
      for (const shape of ['list-shape-tree','list-shape-flat']) {
        await app.click(shape);
        expect(currentRows()).toEqual(expected);
        expect(app.text('unified-list-count')).toBe(q === '' ? LEDGER_STRINGS.countAll(total) : LEDGER_STRINGS.countFiltered(expected.length,total));
        expect(selected(app)).toBe('');
      }
    }
    expect(serialize(state(app))).toEqual(before);
  });
  it('通史の同じ絞り込み語で、その錨の種別を使う', async () => {
    const app = await setup();
    await filter(app, '古都');
    expect(currentRows()).toEqual(['a','b']);
    await app.click('list-mode-history');
    expect(historyRows()).toEqual(['anchor-a-0','anchor-b-0']);
    expect(app.text('unified-list-count')).toBe(LEDGER_STRINGS.countFiltered(2,4));
    await app.moveTo(1500);
    expect(historyRows()).toEqual(['anchor-a-0','anchor-b-0']);
    await filter(app, '1300');
    expect(historyRows()).toEqual(['anchor-a-1']);
    await filter(app, 'アーカイブ');
    expect(historyRows()).toEqual(['anchor-a-0']);
    await filter(app, '首府');
    await app.click('event-list-item-anchor-a-1');
    expect(app.store.getState().currentTime.year).toBe(1300);
    expect(selected(app)).toBe('a');
    await app.click('list-mode-current');
    expect(currentRows()).toEqual(['a']);
  });
  it('絞り込み中に別の地物を削除し、Undo/Redoとファイルを開き直しても行が記録に合う', async () => {
    const app = await setup();
    await app.click('feature-list-item-a');
    await filter(app, '古都');
    await deleteRow(app, 'b');
    expect(currentRows()).toEqual(['a']);
    expect(selected(app)).toBe('');
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await app.key('z', { ctrlKey:true, code:'KeyZ' });
    expect(currentRows()).toEqual(['a','b']);
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await app.key('y', { ctrlKey:true, code:'KeyY' });
    expect(currentRows()).toEqual(['a']);
    await app.click('list-mode-history');
    await filter(app, '');
    expect(historyRows()).toEqual(state(app).histories.flatMap(h => h.series.entries.map(e => String(e.anchor.id))).sort());
    expect(state(app).histories.some(h => h.featureId === 'b')).toBe(false);
    const root = state(app);
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await app.open(root);
    if (app.has('unsaved-dialog')) await app.click('unsaved-discard');
    await waitFor(() => expect(state(app)).not.toBe(root));
    await app.moveTo(1100);
    expect(currentRows()).toEqual(['a']);
    expect(selected(app)).toBe('');
  });
  it('時刻で存在しなくなった選択は保ち、一覧の焦点にある間の単文字キーは道具を起動しない', async () => {
    const app = await setup();
    await app.click('feature-list-item-b');
    await app.moveTo(1500);
    expect(selected(app)).toBe('b');
    expect(currentRows()).toEqual(['a','c']);
    await app.moveTo(1100);
    expect(selected(app)).toBe('b');
    expect(screen.getByTestId('ledger-row-b')).toHaveAttribute('aria-selected','true');
    const before = app.text('app-active-tool');
    screen.getByTestId('ledger-scroller').focus();
    expect(screen.getByTestId('ledger-scroller')).toHaveFocus();
    for (const [key, code] of [['k','KeyK'],['u','KeyU']] as const) {
      await app.key(key, { code });
      expect(app.text('app-active-tool')).toBe(before);
      expect(selected(app)).toBe('b');
    }
    await app.key('p', { ctrlKey: true, code:'KeyP' });
    expect(app.has('jump-palette-input')).toBe(true);
    await app.key('Escape', { code:'Escape' });
    expect(selected(app)).toBe('b');
  });
  it('親を開く・絞り込みで自動展開・平らに戻す・通史から選ぶ、を年替えと組み合わせる', async () => {
    const a = leafTile('a', 0, 0, 8, 8, 'K'), b = leafTile('b', 15, 0, 8, 8, 'K');
    const app = await setup({ ...buildEmptyProject(), histories: [
      history('K', [{ year: 1000, features: [withName(aggregate('K'), '国')], vertices: [] }]),
      history('a', [{ year: 1000, features: [{ ...withName(a.feature, 'アルファ'), kindLabel: '州' }], vertices: a.vertices }]),
      history('b', [{ year: 1000, features: [{ ...withName(b.feature, 'ベータ'), kindLabel: '都' }], vertices: b.vertices }]),
    ] });
    const before = serialize(state(app));
    await app.click('list-shape-tree');
    expect(currentRows()).toEqual(['K']);
    await filter(app, '州');
    expect(currentRows()).toEqual(['K','a']);
    expect(app.text('unified-list-count')).toBe(LEDGER_STRINGS.countFiltered(1,3));
    await app.click('feature-list-item-a');
    await app.click('list-shape-flat');
    expect(currentRows()).toEqual(['a']);
    await app.moveTo(1400);
    expect(selected(app)).toBe('a');
    expect(screen.getByTestId('ledger-row-a')).toHaveAttribute('aria-selected','true');
    await app.click('list-mode-history');
    expect(historyRows()).toEqual(['anchor-a-0']);
    await filter(app, 'ベータ');
    await app.click('event-list-item-anchor-b-0');
    expect(selected(app)).toBe('b');
    expect(app.store.getState().currentTime.year).toBe(1000);
    await app.click('list-mode-current');
    await app.click('list-shape-tree');
    expect(currentRows()).toEqual(['K','b']);
    expect(serialize(state(app))).toEqual(before);
  });
  it('結合・分割の確定と取り消しを、絞り込み・通史を使いながら検査する', async () => {
    const a = leafTile('a', 0, 0, 10, 10), b = leafTile('b', 10, 0, 10, 10, undefined, [a]);
    const c = leafTile('c', 30, 0, 10, 10);
    const p = { ...buildEmptyProject(), histories: [
      history('a', [{ year: 1000, features: [withName(a.feature, '甲')], vertices: a.vertices }]),
      history('b', [{ year: 1000, features: [withName(b.feature, '乙')], vertices: b.vertices }]),
      history('c', [{ year: 1000, features: [withName(c.feature, '丙')], vertices: c.vertices }]),
    ] };
    const app = await setup(p);
    const before = serialize(state(app));
    await filter(app, '甲');
    await app.click('tool-edit.merge');
    await app.tap('merge-input-layer', 5, 5);
    await app.tap('merge-input-layer', 15, 5);
    await app.click('merge-confirm');
    await app.click('merge-parent-none');
    await app.click('merge-property-new');
    act(() => fireEvent.change(screen.getByTestId('merge-property-new-name'), { target: { value: '合成' } }));
    await app.flush();
    await app.click('merge-options-confirm');
    await waitFor(() => expect(state(app).origins?.length).toBe(1));
    const combined = state(app).origins![0]!.featureId;
    const merged = serialize(state(app));
    await app.click('tool-edit.select');
    await filter(app, '');
    expect(currentRows()).toEqual(['c', String(combined)].sort());
    await app.click('list-mode-history');
    expect(historyRows()).toEqual(state(app).histories.flatMap(h => h.series.entries.map(e => String(e.anchor.id))).sort());
    await app.click('list-mode-current');
    await app.moveTo(1050);
    expect(currentRows()).toEqual(['a','b','c']);
    await app.moveTo(1100);
    expect(currentRows()).toEqual(['c', String(combined)].sort());
    await app.click('feature-list-item-' + combined);
    await filter(app, '合成');
    await app.click('tool-edit.knife');
    await app.tap('knife-input-layer', 10, -4);
    await app.tap('knife-input-layer', 10, 14);
    await app.click('knife-confirm-cut');
    await waitFor(() => expect(app.has('knife-confirm-inheritor')).toBe(true));
    await app.click('knife-confirm-inheritor');
    act(() => fireEvent.change(screen.getByTestId('add-name'), { target: { value: '分割片' } }));
    await app.flush();
    await app.click('add-save');
    await waitFor(() => expect(state(app).origins?.length).toBe(2));
    const split = state(app).origins!.find(o => o.kind === 'split')!.featureId;
    const after = serialize(state(app));
    await app.click('tool-edit.select');
    await filter(app, '');
    expect(currentRows()).toEqual(['c', String(combined), String(split)].sort());
    await app.click('list-mode-history');
    expect(historyRows()).toEqual(state(app).histories.flatMap(h => h.series.entries.map(e => String(e.anchor.id))).sort());
    await app.click('list-mode-current');
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await app.key('z', { ctrlKey:true, code:'KeyZ' });
    expect(serialize(state(app))).toEqual(merged);
    expect(currentRows()).toEqual(['c',String(combined)].sort());
    await palette(app, '>');
    await app.click('jump-palette-item-' + COMMAND_ID.EditUndo);
    expect(serialize(state(app))).toEqual(before);
    expect(currentRows()).toEqual(['a','b','c']);
    await palette(app, '>');
    await app.click('jump-palette-item-' + COMMAND_ID.EditRedo);
    await app.key('y', { ctrlKey:true, code:'KeyY' });
    expect(serialize(state(app))).toEqual(after);
    expect(currentRows()).toEqual(['c', String(combined), String(split)].sort());
  });
  it('絞り込みに当たらない選択は印つきで残り、コマンド検索を閉じても選択を変えない', async () => {
    const app = await setup();
    await app.click('feature-list-item-a');
    await filter(app, 'ビー');
    expect(currentRows()).toEqual(['a','b']);
    expect(screen.getByTestId('ledger-row-a')).toHaveAttribute('aria-selected','true');
    expect(app.has('ledger-outside-filter-a')).toBe(true);
    expect(app.text('unified-list-count')).toBe(LEDGER_STRINGS.countFiltered(1,2));
    await palette(app, '>');
    expect(app.has('jump-palette-input')).toBe(true);
    await app.key('Escape', { code:'Escape' });
    expect(selected(app)).toBe('a');
    expect(currentRows()).toEqual(['a','b']);
  });
});
