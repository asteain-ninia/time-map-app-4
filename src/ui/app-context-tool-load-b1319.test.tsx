// 読み込み中の右クリックからは編集用の道具に切り替えない。一覧と地図は同じ条件を使う。
import { cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { CONTEXT_MENU_ITEM_MESSAGES as MENU } from '../domain/context-menu/item-messages';
import type { LoadResponse } from '../shell/ipc/contract';
import { buildEmptyProject } from './file-ops/save-context';
import { chooseContextMenu, mountApp, openLedgerRowMenu, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { APP_STRINGS } from './shell/strings';
import { TOOL_ID } from './shell/tools';

vi.mock('./state/store', async (load) => (await import('./fixtures-store-capture')).captureStores(await load()));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

async function setup() {
  const a = leafTile('a', 0, 0, 10, 10), b = leafTile('b', 10, 0, 10, 10, undefined, [a]);
  const app = await mountApp(latestStore, { ...buildEmptyProject(), histories: [a, b].map(tile =>
    history(String(tile.feature.id), [{ year: 1000, features: [tile.feature], vertices: tile.vertices }])) });
  await app.moveTo(1200); await app.click('mode-view'); await app.click('sidebar-tab-list');
  await app.click('feature-list-item-a');
  return app;
}
async function waitForLoad(app: AppBench) {
  let finish: (response: LoadResponse) => void = () => { throw Error('読み込みが始まっていない'); };
  app.api.next = () => new Promise(resolve => { finish = resolve; });
  await app.key('o', { ctrlKey: true, code: 'KeyO' });
  expect(app.store.getState().documentLoadActive).toBe(true);
  return async () => { finish({ ok: false, reason: 'cancelled' }); await app.flush(); expect(app.store.getState().documentLoadActive).toBe(false); };
}
async function open(app: AppBench, route: '一覧' | '地図') {
  if (route === '一覧') await openLedgerRowMenu(app, 'a');
  else await app.rightClick('map-input-layer', 5, 5);
  expect(app.has('context-menu')).toBe(true);
}
const cases = (['一覧', '地図'] as const).flatMap(route => [
  [route, MENU.split, TOOL_ID.EditKnife, false],
  [route, MENU.changeAffiliation, TOOL_ID.EditReparent, false],
  [route, MENU.merge, TOOL_ID.EditMerge, true],
  [route, MENU.reparentMarked, TOOL_ID.EditReparent, true],
] as const);

describe('B1319: 読み込み中の右クリックで道具を選ばない', () => {
  it.each(cases)('%s・%s は読み込み中だけ断り、終われば道具を選べる', async (route, label, tool, mark) => {
    const app = await setup();
    if (mark) { await app.click('ledger-mark-a'); await app.click('ledger-mark-b'); }
    const before = app.store.getState();
    const finish = await waitForLoad(app);
    await open(app, route);
    const item = screen.getAllByTestId('context-menu-item').find(x => x.textContent === label);
    expect(item).toBeEnabled();
    await chooseContextMenu(app, label);
    expect(app.store.getState().activeTool).toBe(before.activeTool);
    expect(app.store.getState().domain).toBe(before.domain);
    expect(app.store.getState().ledger.marked).toEqual(before.ledger.marked);
    expect(app.text('statusbar-result')).toContain(APP_STRINGS.editRefusedDuringLoad);
    await finish();
    await open(app, route); await chooseContextMenu(app, label);
    expect(app.store.getState().activeTool).toBe(tool);
    expect(app.store.getState().domain).toBe(before.domain);
  });

  it.each(['一覧', '地図'] as const)('%s では表示だけを変える項目は読み込み中も使える', async route => {
    const app = await setup(); const before = app.store.getState(); const finish = await waitForLoad(app);
    await open(app, route); await chooseContextMenu(app, MENU.markTarget);
    expect(app.store.getState().ledger.marked.has(fid('a'))).toBe(true);
    await open(app, route); await chooseContextMenu(app, MENU.hideFeature);
    expect(app.store.getState().filter.individual.get(fid('a'))?.hidden).toBe(true);
    expect(app.store.getState().activeTool).toBe(before.activeTool);
    expect(app.store.getState().domain).toBe(before.domain);
    expect(app.text('statusbar-result')).not.toContain(APP_STRINGS.editRefusedDuringLoad);
    await finish();
  });
});
