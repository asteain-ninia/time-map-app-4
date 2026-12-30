// B630: 名前の無い地物を地物一覧で改名するとき、内部の id を名前として記録しない。

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { history, leafTile } from '../domain/deletion/fixtures';
import { LEDGER_STRINGS } from './discovery/strings';
import { withName, type AppBench, mountInViewMode } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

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
  return mountInViewMode([history('a', [{ year: 1000, features: [withName(a.feature, name)], vertices: a.vertices }])], 1100, latestStore);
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
