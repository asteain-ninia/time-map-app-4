// 第95 B687: いま存在しない地物を選択したまま改名を指図しても、入力を開始せず事実を知らせる。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { aggregate, history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence';
import { timePointYear, timePointYearMonthDay } from '../domain/time/time-point';
import { LEDGER_STRINGS } from './discovery/strings';
import { LEDGER_MODE } from './discovery/ledger-state';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName } from './fixtures-app-bench';
import { SIDEBAR_CONTENT_STRINGS, STATUS_STRINGS } from './shell/strings';
import { TIME_CHANGE_SOURCE, type SessionStore } from './state/store';
import { formatThisTime } from './timeline/time-display';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    captured.stores.push(store);
    return store;
  } };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); captured.stores.length = 0; });

async function mount() {
  const a = leafTile('a', 0, 0, 10, 10);
  const b = leafTile('b', 30, 0, 10, 10, 'p');
  const root = { ...buildEmptyProject(), histories: [
    history('a', [{ year: 1000, end: 1200, features: [withName(a.feature, 'エー')], vertices: a.vertices }]),
    history('p', [{ year: 1000, features: [withName(aggregate('p', ['b']), 'ピー')], vertices: [] },
      { year: 1200, features: [withName(aggregate('p', []), 'ピー')], vertices: [] }]),
    history('b', [{ year: 1000, end: 1200, features: [withName(b.feature, 'ビー')], vertices: b.vertices }]),
  ] };
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, root);
  await app.moveTo(1100);
  await app.click('mode-view');
  await app.click('sidebar-tab-list');
  return app;
}

it.each([
  ['a', 900, 'list', false],
  ['a', 1300, 'map', false],
  ['a', 1300, 'list', true],
  ['p', 1300, 'map', true],
] as const)('B687: %s・%i・%s・通史=%sでF2を押しても入力を始めず、存在しない理由を出す', async (id, year, focus, historyMode) => {
  const app = await mount();
  await app.click(`feature-list-item-${id}`);
  await app.moveTo(year);
  expect(app.text('app-active-feature')).toBe(id);
  if (historyMode) await app.click('list-mode-history');
  act(() => {
    if (focus === 'list') screen.getByTestId('ledger-scroller').focus();
    else (document.activeElement as HTMLElement | null)?.blur();
  });
  const before = app.store.getState().domain;
  await app.key('F2', { code: 'F2' });
  expect(app.has(`ledger-name-input-${id}`)).toBe(false);
  expect(document.body.textContent).not.toContain(LEDGER_STRINGS.editDiscardedContextChanged);
  expect(app.text('statusbar-result')).toContain(SIDEBAR_CONTENT_STRINGS.quickEditNoTarget(formatThisTime(timePointYear(year))));
  expect(app.store.getState().domain).toBe(before);
  expect(app.text('app-active-feature')).toBe(id);
  expect(app.text('timeline-current')).toBe(`${year}年`);
  expect(app.store.getState().ledger.mode).toBe(historyMode ? LEDGER_MODE.History : LEDGER_MODE.Current);
  expect(app.text('app-can-undo')).toBe('0');
});

it('B687: 存在する年へ戻るとF2で名前を確定でき、古い拒否は残らない', async () => {
  const app = await mount();
  await app.click('feature-list-item-a');
  await app.moveTo(1300);
  await app.key('F2', { code: 'F2' });
  expect(app.text('statusbar-result')).toContain(SIDEBAR_CONTENT_STRINGS.quickEditNoTarget('この年'));
  await app.moveTo(1100);
  await app.key('F2', { code: 'F2' });
  const box = screen.getByTestId<HTMLInputElement>('ledger-name-input-a');
  expect(box.value).toBe('エー');
  expect(document.activeElement).toBe(box);
  act(() => { fireEvent.change(box, { target: { value: '改名済み' } }); });
  act(() => { fireEvent.keyDown(box, { key: 'Enter' }); });
  await app.flush();
  expect(app.text('feature-list-item-a')).toContain('改名済み');
  expect(app.text('statusbar-result')).not.toContain(SIDEBAR_CONTENT_STRINGS.quickEditNoTarget('この年'));
});

it('B687: 月日付きの不在時点は、同じ既存文言でその月日を言う', async () => {
  const app = await mount();
  await app.click('feature-list-item-a');
  const time = timePointYearMonthDay(1300, 7, 1);
  act(() => app.store.getState().setCurrentTime(time, TIME_CHANGE_SOURCE.NumericJump));
  await app.flush();
  await app.key('F2', { code: 'F2' });
  expect(app.has('ledger-name-input-a')).toBe(false);
  expect(app.text('statusbar-result')).toContain(SIDEBAR_CONTENT_STRINGS.quickEditNoTarget('1300年7月1日'));
});

it('B687: 閲覧のみでは、従来どおり編集ロック解除の理由を出す', async () => {
  const app = await mount();
  await app.click('feature-list-item-a');
  await app.moveTo(1300);
  await app.click('mode-view');
  act(() => screen.getByTestId('ledger-scroller').focus());
  await app.key('F2', { code: 'F2' });
  expect(app.has('ledger-name-input-a')).toBe(false);
  expect(app.text('statusbar-result')).toContain(STATUS_STRINGS.viewOnlyRefusal);
  expect(app.text('statusbar-result')).not.toContain(SIDEBAR_CONTENT_STRINGS.quickEditNoTarget('この年'));
});
