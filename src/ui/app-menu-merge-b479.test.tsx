// B479: 2 件以上を対象に加えてから、その 1 件を右クリックして［結合］を押すと、選んだ対象のまま結合へ進む。

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { MENU_ITEM_KIND, MENU_ITEM_LABEL } from '../domain/context-menu/items';
import { history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence/index';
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

async function mountThree(): Promise<AppBench> {
  const tiles = [leafTile('a', 0, 0, 10, 10), leafTile('b', 10, 0, 10, 10), leafTile('c', 40, 0, 10, 10)];
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
    ...buildEmptyProject(),
    histories: tiles.map((t) =>
      history(t.feature.id as unknown as string, [
        { year: 1000, end: 1200, features: [withName(t.feature, t.feature.id as unknown as string)], vertices: t.vertices },
      ])),
  });
  await app.moveTo(1100);
  await app.click('mode-view');
  return app;
}

async function openMenuOn(app: AppBench, id: string): Promise<HTMLButtonElement> {
  act(() => {
    fireEvent.contextMenu(screen.getByTestId(`ledger-row-${id}`));
  });
  await app.flush();
  const label = MENU_ITEM_LABEL[MENU_ITEM_KIND.Merge];
  const item = screen.getAllByTestId('context-menu-item').find((el) => el.textContent === label);
  if (item === undefined) throw new Error('結合の項目が無い');
  return item as HTMLButtonElement;
}

describe('B479: 右クリックの［結合］', () => {
  it('対象の 2 件の 1 つで押すと、その 2 件を対象に結合の道具を構える', async () => {
    const app = await mountThree();
    await app.click('ledger-mark-a');
    await app.click('ledger-mark-b');
    const item = await openMenuOn(app, 'a');
    expect(item.disabled).toBe(false);
    act(() => {
      fireEvent.click(item);
    });
    await app.flush();
    expect(app.text('merge-target-count')).toBe('2');
    expect([...app.store.getState().ledger.marked]).toEqual(['a', 'b']);
  });

  it('描きかけの面があれば、結合の道具へ移る前に聞く（B406）', async () => {
    const app = await mountThree();
    await app.click('ledger-mark-a');
    await app.click('ledger-mark-b');
    await app.click('tool-add.area');
    for (const [lon, lat] of [[0, 30], [10, 30], [10, 40]] as const) await app.tap('add-input-layer', lon, lat);
    expect(app.text('add-vertex-count')).toBe('3');
    const item = await openMenuOn(app, 'a');
    act(() => {
      fireEvent.click(item);
    });
    await app.flush();
    expect(app.has('add-draft-discard-confirm')).toBe(true);
    expect(app.store.getState().activeTool).toBe('add.area');
  });

  it('対象に入っていない地物では押せず、対象に入っていないと言う', async () => {
    const app = await mountThree();
    await app.click('ledger-mark-a');
    await app.click('ledger-mark-b');
    const item = await openMenuOn(app, 'c');
    expect(item.disabled).toBe(true);
    expect(item.title).toContain('この地物は対象に含まれていません');
  });

  it('対象が 1 件だけなら、今までどおり押せず、相手が要ると言う', async () => {
    const app = await mountThree();
    await app.click('ledger-mark-a');
    const item = await openMenuOn(app, 'a');
    expect(item.disabled).toBe(true);
    expect(item.title).toContain('2 つ以上の対象が必要');
  });
});
