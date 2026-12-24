// B494: 作業のまとまりの残りがその年に存在しないだけのとき、「全部済みました」と言わない。

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { fid, history, leafTile } from '../domain/deletion/fixtures';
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

/** エーは 1000〜1200 年、ビーは 1000〜1300 年。1100 年に 2 件のまとまりを作る。 */
async function mountWithBundle(): Promise<AppBench> {
  // 名前欄への焦点移動が呼ぶ（jsdom には無い）。
  Element.prototype.scrollIntoView = () => {};
  const a = leafTile('a', 0, 0, 10, 10);
  const b = leafTile('b', 30, 0, 10, 10);
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
    ...buildEmptyProject(),
    histories: [
      history('a', [{ year: 1000, end: 1200, features: [withName(a.feature, 'エー')], vertices: a.vertices }]),
      history('b', [{ year: 1000, end: 1300, features: [withName(b.feature, 'ビー')], vertices: b.vertices }]),
    ],
  });
  await app.moveTo(1100);
  await app.click('mode-view');
  act(() => {
    fireEvent.change(screen.getByTestId('bundle-expression'), { target: { value: '^(エー|ビー)$' } });
  });
  await app.flush();
  await app.click('bundle-make');
  expect(app.store.getState().ledger.bundle?.members).toHaveLength(2);
  return app;
}

/** 一覧のその場編集で名前を直す（まとまりの「済」になる）。 */
async function rename(app: AppBench, id: string, name: string): Promise<void> {
  act(() => {
    fireEvent.doubleClick(screen.getByTestId(`feature-list-item-${id}`));
  });
  await app.flush();
  const input = screen.getByTestId(`ledger-name-input-${id}`);
  act(() => {
    fireEvent.change(input, { target: { value: name } });
  });
  act(() => {
    fireEvent.keyDown(input, { key: 'Enter' });
  });
  await app.flush();
}

const status = (app: AppBench): string => app.text('unified-list');

describe('B494: まとまりの送りの知らせ', () => {
  it('全員がその年に存在しないとき、残りの件数と、存在しないことを言う', async () => {
    const app = await mountWithBundle();
    await app.moveTo(1400);
    await app.click('bundle-next');
    expect(status(app)).toContain(LEDGER_STRINGS.bundleRestAbsent(2));
    expect(status(app)).not.toContain(LEDGER_STRINGS.bundleAllDone);
  });

  it('存在する 1 件だけ済んだときも、残りの 1 件を言う', async () => {
    const app = await mountWithBundle();
    await app.moveTo(1250);
    await rename(app, 'b', 'ビー改');
    await app.click('bundle-next');
    expect(status(app)).toContain(LEDGER_STRINGS.bundleRestAbsent(1));
    expect(status(app)).not.toContain(LEDGER_STRINGS.bundleAllDone);
  });

  it('全員が済んでいれば、今までどおり全部済んだと言う', async () => {
    const app = await mountWithBundle();
    await rename(app, 'a', 'エー改');
    await rename(app, 'b', 'ビー改');
    act(() => app.store.getState().setActiveFeature(fid('a')));
    await app.flush();
    await app.click('bundle-next');
    expect(status(app)).toContain(LEDGER_STRINGS.bundleAllDone);
  });
});
