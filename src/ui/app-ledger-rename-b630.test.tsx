// B630: 名前の無い地物を地物一覧で改名するとき、内部の id を名前として記録しない。

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence/index';
import { LEDGER_STRINGS } from './discovery/strings';
import { buildEmptyProject } from './file-ops/save-context';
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

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function mount(histories: DomainProject['histories'], year: number): Promise<AppBench> {
  // 名前欄への焦点移動が呼ぶ（jsdom には無い）。
  Element.prototype.scrollIntoView = () => {};
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
    ...buildEmptyProject(),
    histories,
  });
  await app.moveTo(year);
  await app.click('mode-view');
  return app;
}

/** いちばん新しい歴史の錨に記録された名前。 */
const nameOf = (app: AppBench): string | undefined =>
  app.store.getState().domain.histories[0]?.series.entries.at(-1)?.anchor.snapshot.features[0]?.attributes.name;

async function openRename(app: AppBench): Promise<HTMLInputElement> {
  act(() => {
    fireEvent.doubleClick(screen.getByTestId('feature-list-item-a'));
  });
  await app.flush();
  return screen.getByTestId<HTMLInputElement>('ledger-name-input-a');
}

async function enter(app: AppBench): Promise<void> {
  act(() => {
    fireEvent.keyDown(screen.getByTestId('ledger-name-input-a'), { key: 'Enter' });
  });
  await app.flush();
}

async function mountNamed(name: string): Promise<AppBench> {
  const a = leafTile('a', 0, 0, 10, 10);
  return mount([history('a', [{ year: 1000, features: [withName(a.feature, name)], vertices: a.vertices }])], 1100);
}

describe('B630: 地物一覧での改名', () => {
  it('名前の無い地物の入力欄は空で始まり、そのまま Enter を押しても何も記録しない', async () => {
    const app = await mountNamed('');
    const before = app.store.getState().domain;
    const input = await openRename(app);
    expect(input.value).toBe('');
    await enter(app);
    expect(app.has('ledger-name-input-a')).toBe(false);
    expect(app.store.getState().domain).toBe(before);
    expect(nameOf(app)).toBe('');
    expect(document.body.textContent).not.toContain(LEDGER_STRINGS.renameEmpty);
  });

  it('名前の無い地物に、入力した名前を記録する', async () => {
    const app = await mountNamed('');
    fireEvent.change(await openRename(app), { target: { value: 'エー' } });
    await enter(app);
    expect(nameOf(app)).toBe('エー');
  });

  it('名前のある地物は、記録の名前から始まり、空にして Enter を押すと確定できない', async () => {
    const app = await mountNamed('エー');
    const input = await openRename(app);
    expect(input.value).toBe('エー');
    fireEvent.change(input, { target: { value: '' } });
    await enter(app);
    expect(nameOf(app)).toBe('エー');
    expect(document.body.textContent).toContain(LEDGER_STRINGS.renameEmpty);
  });
});
