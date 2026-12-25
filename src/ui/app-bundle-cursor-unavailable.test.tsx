// 第83調査で再現した、送り先がないときの不在地物の再選択。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence';
import { BUNDLE_STRINGS, LEDGER_STRINGS } from './discovery/strings';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featuresAt } from './live-lookup';
import { PROPERTY_STRINGS } from './property/messages';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (load) => {
  const actual = await load<typeof import('./state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store = actual.createSessionStore(options);
      captured.stores.push(store);
      return store;
    },
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  captured.stores.length = 0;
});

function fixture(temporary = false): DomainProject {
  const names = { a: '仮A', b: '仮B', c: '仮C', d: '仮D', x: 'その他' };
  const histories = Object.entries(names).map(([id, name], i) => {
    const tile = leafTile(id, i * 20, 0, 8, 8);
    const body = { features: [withName(tile.feature, name)], vertices: tile.vertices };
    return history(id, temporary && id === 'b'
      ? [{ year: 1000, end: 1200, ...body }, { year: 1300, end: 1400, ...body }]
      : [{ year: 1000, end: id === 'x' ? 1800 : 1400, ...body }]);
  });
  return { ...buildEmptyProject(), histories };
}

const active = (app: AppBench) => app.store.getState().activeFeature;
const cursor = (app: AppBench) => app.store.getState().ledger.bundle?.cursor;
const members = (app: AppBench) => app.store.getState().ledger.bundle?.members.map(m => String(m.featureId));
const current = (app: AppBench) => {
  const state = app.store.getState();
  return featuresAt(state.domain, state.currentTime).map(f => ({ id: String(f.id), name: f.attributes.name }));
};
const rows = () => Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="ledger-row-"]'))
  .map(el => el.dataset.testid!.slice('ledger-row-'.length));

async function mount(expression = '^仮', temporary = false): Promise<AppBench> {
  Element.prototype.scrollIntoView = () => {};
  const app = await mountApp(
    () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
    fixture(temporary),
  );
  await app.moveTo(1100);
  await app.click('mode-view');
  await app.click('list-shape-flat');
  act(() => fireEvent.change(screen.getByTestId('bundle-expression'), { target: { value: expression } }));
  await app.flush();
  await app.click('bundle-make');
  expect(members(app)).toEqual(expression === '^仮A$' ? ['a'] : ['a', 'b', 'c', 'd']);
  expect(active(app)).toBe('a');
  expect(cursor(app)).toBe(0);
  return app;
}

async function deleteSelected(app: AppBench): Promise<void> {
  // 名前欄に焦点があると Delete は文字削除になる。
  act(() => screen.getByTestId('ledger-scroller').focus());
  await app.key('Delete', { code: 'Delete' });
  await app.click('delete-impact-confirm');
  expect(active(app)).toBeNull();
}

async function rename(app: AppBench, id: string, name: string): Promise<void> {
  act(() => fireEvent.doubleClick(screen.getByTestId(`feature-list-item-${id}`)));
  await app.flush();
  const input = screen.getByTestId(`ledger-name-input-${id}`);
  act(() => fireEvent.change(input, { target: { value: name } }));
  act(() => fireEvent.keyDown(input, { key: 'Enter' }));
  await app.flush();
  expect(current(app).find(f => f.id === id)?.name).toBe(name);
}

async function step(app: AppBench, dir: 'prev' | 'next', id: string, index: number): Promise<void> {
  await app.click(`bundle-${dir}`);
  expect(active(app)).toBe(id);
  expect(cursor(app)).toBe(index);
  expect(app.text('bundle-position')).toBe(`${index + 1} / 4`);
}

async function expectNoSelectionChange(app: AppBench, action: () => Promise<void>): Promise<void> {
  const before = app.store.getState();
  const priorPosition = app.text('bundle-position');
  const priorRows = rows();
  await action();
  const after = app.store.getState();
  expect(after.activeFeature).toBe(before.activeFeature);
  expect(after.camera).toEqual(before.camera);
  expect(after.ledger.bundle).toEqual(before.ledger.bundle);
  expect(app.text('bundle-position')).toBe(priorPosition);
  expect(rows()).toEqual(priorRows);
}

describe('作業リストの送り先がないときは不在地物を選ばない', () => {
  it.each(['prev', 'next'] as const)('最小1件：全削除後の%sでは選択なしのまま', async (dir) => {
    const app = await mount('^仮A$');
    await deleteSelected(app);
    expect(app.store.getState().domain.histories.some(h => String(h.featureId) === 'a')).toBe(false);
    expect(app.text('bundle-position')).toBe('1 / 1');
    expect(members(app)).toEqual(['a']);
    expect(rows()).not.toContain('a');
    await expectNoSelectionChange(app, () => app.click(`bundle-${dir}`));
    expect(app.has('property-title-name')).toBe(false);
    expect(app.text('ledger-footer')).toContain(
      dir === 'next' ? LEDGER_STRINGS.bundleRestAbsent(1) : BUNDLE_STRINGS.unavailableMembers(1),
    );
  });

  it.each(['prev', 'next'] as const)('全員一時不在：%sで実在する別地物の選択を奪わない', async (dir) => {
    const app = await mount();
    await app.moveTo(1500);
    expect(current(app)).toEqual([{ id: 'x', name: 'その他' }]);
    await app.click('feature-list-item-x');
    expect(active(app)).toBe('x');
    await app.click('bundle-only-unfinished');
    expect(app.text('unified-list-count')).toBe('0 / 4件');
    // 作業リストに無くても、選択中の地物の行は残る（B688）。
    expect(rows()).toEqual(['x']);
    expect(app.has('ledger-outside-filter-x')).toBe(true);
    await expectNoSelectionChange(app, () => app.click(`bundle-${dir}`));
    expect(app.text('property-title-name')).toBe('その他');
    expect(app.has('property-absent-year')).toBe(false);
    expect(app.text('ledger-footer')).toContain(
      dir === 'next' ? LEDGER_STRINGS.bundleRestAbsent(4) : BUNDLE_STRINGS.unavailableMembers(4),
    );
  });

  it('右欄Enterで別地物を保存しても、不在の作業リストへ選択を移さない', async () => {
    const app = await mount();
    await app.moveTo(1500);
    await app.click('feature-list-item-x');
    expect(active(app)).toBe('x');
    await app.click('bundle-only-unfinished');
    expect(app.text('unified-list-count')).toBe('0 / 4件');
    const input = screen.getByRole('textbox', { name: PROPERTY_STRINGS.nameLabel });
    act(() => fireEvent.change(input, { target: { value: 'その他改' } }));
    await app.flush();
    await expectNoSelectionChange(app, async () => {
      act(() => fireEvent.keyDown(input, { key: 'Enter' }));
      await app.flush();
    });
    expect(current(app)).toEqual([{ id: 'x', name: 'その他改' }]);
    expect(app.text('property-title-name')).toBe('その他改');
    expect(app.has('property-absent-year')).toBe(false);
    expect(app.text('unified-list-count')).toBe('0 / 4件');
    expect(app.text('ledger-footer')).toContain(BUNDLE_STRINGS.unavailableMembers(4));
  });

  it('先頭を全削除した前へは選択なしのまま。次へは残るBへ進む', async () => {
    const app = await mount();
    await deleteSelected(app);
    expect(members(app)).toEqual(['a', 'b', 'c', 'd']);
    await expectNoSelectionChange(app, () => app.click('bundle-prev'));
    await step(app, 'next', 'b', 1);
  });

  it('済のA/B/Cより後のDを全削除した次へは選択なしのまま', async () => {
    const app = await mount();
    for (const id of ['a', 'b', 'c']) await rename(app, id, `正式${id}`);
    await app.click('feature-list-item-d');
    expect(cursor(app)).toBe(3);
    await deleteSelected(app);
    await app.click('bundle-only-unfinished');
    expect(rows()).toEqual([]);
    expect(app.text('unified-list-count')).toBe('0 / 4件');
    await expectNoSelectionChange(app, () => app.click('bundle-next'));
    expect(app.text('ledger-footer')).toBe(LEDGER_STRINGS.bundleRestAbsent(1));
    await step(app, 'prev', 'c', 2);
  });

  it('残る実在の未処理を回り込んで選び、済も前へで見直せる', async () => {
    const app = await mount();
    await step(app, 'prev', 'a', 0);
    for (const [index, id] of ['b', 'c', 'd'].entries()) await step(app, 'next', id, index + 1);
    await step(app, 'next', 'a', 0);
    expect(app.text('ledger-footer')).toBe(LEDGER_STRINGS.bundleWrapped);
    await step(app, 'next', 'b', 1);
    await app.click('bundle-only-unfinished');
    await rename(app, 'b', '正式B');
    // 編集済みになっても、選択中は行が残る。次へ進むと消える（B688）。
    expect(rows()).toEqual(['a', 'b', 'c', 'd']);
    expect(app.has('ledger-outside-filter-b')).toBe(true);
    expect(active(app)).toBe('b');
    expect(cursor(app)).toBe(1);
    expect(app.text('unified-list-count')).toBe('3 / 4件');
    await step(app, 'next', 'c', 2);
    expect(rows()).toEqual(['a', 'c', 'd']);
    await step(app, 'prev', 'b', 1);
    await app.click('bundle-only-unfinished');
    expect(app.has('ledger-done-b')).toBe(true);
    expect(app.text('unified-list-count')).toBe('5件');
  });

  it('途中の削除済みメンバーを飛ばし、通し番号を保つ', async () => {
    const app = await mount();
    await step(app, 'next', 'b', 1);
    await deleteSelected(app);
    expect(cursor(app)).toBe(1);
    await app.click('bundle-only-unfinished');
    expect(rows()).toEqual(['a', 'c', 'd']);
    await step(app, 'next', 'c', 2);
    await step(app, 'prev', 'a', 0);
    expect(app.text('ledger-footer')).toContain(BUNDLE_STRINGS.unavailableMembers(1));
  });

  it('一時不在の途中メンバーを飛ばし、再び居れば同じ位置を選べる', async () => {
    const app = await mount('^仮', true);
    await step(app, 'next', 'b', 1);
    await app.moveTo(1250);
    expect(current(app).map(f => f.id)).not.toContain('b');
    expect(cursor(app)).toBe(1);
    await app.click('bundle-only-unfinished');
    await step(app, 'next', 'c', 2);
    await step(app, 'prev', 'a', 0);
    await app.moveTo(1350);
    await step(app, 'next', 'b', 1);
    expect(app.text('unified-list-count')).toBe('4 / 4件');
  });

  it('全員実在して済なら末尾でそのまま止まり、前へ戻れる', async () => {
    const app = await mount();
    for (const id of ['a', 'b', 'c', 'd']) await rename(app, id, `正式${id}`);
    await app.click('feature-list-item-d');
    await step(app, 'next', 'd', 3);
    expect(app.text('ledger-footer')).toBe(LEDGER_STRINGS.bundleAllDone);
    await step(app, 'prev', 'c', 2);
    await step(app, 'next', 'd', 3);
  });
});
