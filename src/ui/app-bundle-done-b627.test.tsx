// B627: 作業リストを作った直後は、どの地物も「済」にしない。知らせは、表示中の年の状態に合わせる。

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence/index';
import { withKindLabel } from '../domain/feature';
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

async function change(app: AppBench, testId: string, value: string): Promise<void> {
  act(() => {
    fireEvent.change(screen.getByTestId(testId), { target: { value } });
  });
  await app.flush();
}

async function makeBundle(app: AppBench, expression: string): Promise<void> {
  await change(app, 'bundle-expression', expression);
  await app.click('bundle-make');
}

/** 一覧のその場編集で名前を変更する。 */
async function rename(app: AppBench, id: string, name: string): Promise<void> {
  act(() => {
    fireEvent.doubleClick(screen.getByTestId(`feature-list-item-${id}`));
  });
  await app.flush();
  await change(app, `ledger-name-input-${id}`, name);
  act(() => {
    fireEvent.keyDown(screen.getByTestId(`ledger-name-input-${id}`), { key: 'Enter' });
  });
  await app.flush();
}

it('B864: 済の地物の削除をやり直しても、削除した地物を選び直さない', async () => {
  const a = leafTile('a', 0, 0, 10, 10);
  const app = await mount([
    history('a', [{ year: 1000, features: [withName(a.feature, '仮名')], vertices: a.vertices }]),
  ], 1200);
  await makeBundle(app, '^仮名$');
  await rename(app, 'a', '島');
  expect(app.has('ledger-done-a')).toBe(true);
  act(() => app.store.getState().setActiveFeature(a.feature.id));
  await app.flush();
  await app.key('Delete', { code: 'Delete' });
  await app.click('delete-impact-confirm');
  expect(app.store.getState().activeFeature).toBeNull();
  await app.key('z', { ctrlKey: true, code: 'KeyZ' });
  expect(app.has('ledger-done-a')).toBe(true);
  await app.key('y', { ctrlKey: true, code: 'KeyY' });
  expect(app.store.getState().domain.histories).toHaveLength(0);
  expect(app.has('ledger-done-a')).toBe(false);
  expect(app.store.getState().activeFeature).toBeNull();
});

describe('B627: 作業リストを作った直後の「済」', () => {
  it('種別が後の歴史の錨で付いた地物も、編集するまで済にならない', async () => {
    const a = leafTile('a', 0, 0, 10, 10);
    const b = leafTile('b', 30, 0, 10, 10);
    const plain = (f: typeof a.feature, name: string) => withName(f, name);
    const kinded = (f: typeof a.feature, name: string) => withKindLabel(withName(f, name), '州');
    const app = await mount(
      [
        history('a', [
          { year: 1000, features: [plain(a.feature, '西の島01')], vertices: a.vertices },
          { year: 1200, features: [kinded(a.feature, '西の島01')], vertices: a.vertices },
        ]),
        history('b', [
          { year: 1000, features: [plain(b.feature, '東の島02')], vertices: b.vertices },
          { year: 1200, features: [kinded(b.feature, '東の島02')], vertices: b.vertices },
        ]),
      ],
      1300,
    );
    await makeBundle(app, 'の島[0-9]+$');
    expect(app.store.getState().ledger.bundle?.members).toHaveLength(2);
    expect(app.has('ledger-done-a')).toBe(false);
    expect(app.has('ledger-done-b')).toBe(false);
    expect(app.text('ledger-footer')).not.toContain(LEDGER_STRINGS.bundleAllDone);
  });

  it('地物が存在しない期間を、空の名前として式に当てはめない', async () => {
    const a = leafTile('a', 0, 0, 10, 10);
    const app = await mount(
      [
        history('a', [
          { year: 1000, features: [withName(a.feature, '仮名')], vertices: a.vertices },
          { year: 1200, features: [], vertices: [] },
          { year: 1400, features: [withName(a.feature, 'エー')], vertices: a.vertices },
        ]),
      ],
      1500,
    );
    await makeBundle(app, '^(?!仮名)');
    expect(app.store.getState().ledger.bundle?.members[0]?.baselineName).toBe('エー');
    expect(app.has('ledger-done-a')).toBe(false);
  });
});

describe('B627: 「すべて編集済み」の知らせ', () => {
  it('未編集の地物が残る年へ移ると消え、すべて済んでいる年へ戻ると出る', async () => {
    const a = leafTile('a', 0, 0, 10, 10);
    const app = await mount(
      [
        history('a', [
          { year: 1000, features: [withName(a.feature, 'エー')], vertices: a.vertices },
          { year: 1200, features: [withName(a.feature, 'エー')], vertices: a.vertices },
        ]),
      ],
      1300,
    );
    await makeBundle(app, '^エー$');
    await rename(app, 'a', 'エー改');
    await app.click('bundle-next');
    expect(app.text('ledger-footer')).toBe(LEDGER_STRINGS.bundleAllDone);
    await app.moveTo(1100);
    expect(app.has('ledger-done-a')).toBe(false);
    expect(app.text('ledger-footer')).not.toContain(LEDGER_STRINGS.bundleAllDone);
    await app.moveTo(1300);
    expect(app.text('ledger-footer')).toBe(LEDGER_STRINGS.bundleAllDone);
  });
});
