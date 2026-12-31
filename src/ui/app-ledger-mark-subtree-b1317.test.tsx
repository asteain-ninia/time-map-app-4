// B1317: 下位領域を対象に「追加」しても、それまでのチェックを外さない。
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { aggregate, history, leafTile } from '../domain/deletion/fixtures';
import { serialize } from '../domain/persistence';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, openLedgerRowMenu, type AppBench, typeInto, withName } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { LEDGER_STRINGS } from './discovery/strings';
import { APP_STRINGS } from './shell/strings';

vi.mock('./state/store', async (load) => (await import('./fixtures-store-capture')).captureStores(await load()));
afterEach(() => vi.restoreAllMocks());

const marks = (app: AppBench): string[] => [...app.store.getState().ledger.marked].sort();
const record = (app: AppBench) => serialize(app.store.getState().domain);
async function setup(): Promise<AppBench> {
  const west = leafTile('w', -60, 10, 12, 14, 'N');
  const east = leafTile('e', -30, 10, 12, 14, 'P');
  const island = leafTile('i', 45, 0, 8, 8);
  const outer = leafTile('o', 70, -10, 12, 10, 'Q');
  const leaf = (tile: ReturnType<typeof leafTile>, name: string, end?: number) =>
    history(String(tile.feature.id), [{
      year: 1000, ...(end === undefined ? {} : { end }), features: [withName(tile.feature, name)], vertices: tile.vertices,
    }]);
  const group = (id: string, name: string, parent?: string) =>
    history(id, [{ year: 900, features: [withName(aggregate(id, parent), name)], vertices: [] }]);
  const app = await mountApp(latestStore, {
    ...buildEmptyProject(),
    histories: [
      group('P', '北連合'), group('N', '北国', 'P'), group('Q', '南国'),
      leaf(west, '西州'), leaf(east, '東州', 1300), leaf(island, '離島'), leaf(outer, '南州'),
    ],
  });
  await app.moveTo(1200);
  await app.click('mode-view');
  await app.click('sidebar-tab-list');
  await app.click('list-shape-flat');
  return app;
}

async function markSubtree(app: AppBench, id: string): Promise<void> {
  await openLedgerRowMenu(app, id);
  const item = screen.getByTestId('context-menu').querySelector<HTMLButtonElement>('[data-item-kind="markSubtree"]');
  expect(item).not.toBeNull();
  expect(item).not.toBeDisabled();
  act(() => fireEvent.click(item!));
  await app.flush();
}

it('別の島・すでに選んだ州・親の明示チェックを保ち、見えていない末端も重複なく追加する', async () => {
  const app = await setup();
  const before = record(app);
  for (const id of ['i', 'w', 'P']) await app.click(`ledger-mark-${id}`);
  await typeInto(app, 'unified-list-filter', '北連合');
  expect(app.has('ledger-row-i')).toBe(false);
  expect(app.has('ledger-row-w')).toBe(false);
  expect(app.text('ledger-marked-count')).toBe(LEDGER_STRINGS.markedCountFiltered(3, 2));

  await markSubtree(app, 'P');
  expect(marks(app)).toEqual(['P', 'e', 'i', 'w']);
  expect(app.text('ledger-marked-count')).toBe(LEDGER_STRINGS.markedCountFiltered(4, 3));
  expect(app.text('statusbar-result')).toContain(APP_STRINGS.markSubtreeDone(2));
  expect(screen.getByTestId('ledger-mark-P')).toBeChecked();
  await markSubtree(app, 'P');
  expect(marks(app)).toEqual(['P', 'e', 'i', 'w']);

  await typeInto(app, 'unified-list-filter', '南国');
  await markSubtree(app, 'Q');
  expect(marks(app)).toEqual(['P', 'e', 'i', 'o', 'w']);
  expect(app.text('ledger-marked-count')).toBe(LEDGER_STRINGS.markedCountFiltered(5, 5));
  await app.moveTo(1400);
  expect(marks(app)).toEqual(['P', 'i', 'o', 'w']); // 東州が終了した年だけ外す。
  await app.moveTo(1200);
  expect(marks(app)).toEqual(['P', 'i', 'o', 'w']); // 再登場しても外れた印は戻らない。
  await app.click('ledger-marks-clear');
  expect(marks(app)).toEqual([]);
  expect(record(app)).toEqual(before);
  expect(app.text('app-can-undo')).toBe('0');
});

it('印が無いときは末端の下位領域だけにチェックを付ける', async () => {
  const app = await setup();
  const before = record(app);
  await markSubtree(app, 'P');
  expect(marks(app)).toEqual(['e', 'w']);
  expect(app.text('ledger-marked-count')).toBe(LEDGER_STRINGS.markedCount(2));
  expect(record(app)).toEqual(before);
  expect(app.text('app-can-undo')).toBe('0');
});
