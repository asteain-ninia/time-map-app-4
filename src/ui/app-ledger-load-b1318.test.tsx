// 一覧で編集を始めるとき、文書を読み込んでいる間は登録コマンドと同じ理由で拒否する。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { CONTEXT_MENU_ITEM_MESSAGES } from '../domain/context-menu/item-messages';
import type { LoadResponse } from '../shell/ipc/contract';
import { buildEmptyProject } from './file-ops/save-context';
import { loadedResponse, mountApp, withName, openLedgerRowMenu, chooseContextMenu, runLabeledMenuCommand, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { COMMAND_ID } from './shell/commands';
import { APP_STRINGS } from './shell/strings';
import { UNSAVED_STRINGS } from './file-ops/strings';
import { featureByIdAt } from './live-lookup';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

async function setup(): Promise<AppBench> {
  const a = leafTile('a', 0, 0, 10, 10), b = leafTile('b', 40, 0, 10, 10);
  const app = await mountApp(latestStore, { ...buildEmptyProject(), histories: [a, b].map(tile =>
    history(String(tile.feature.id), [{ year: 1000, features: [withName(tile.feature, String(tile.feature.id))], vertices: tile.vertices }])) });
  await app.moveTo(1200); await app.click('mode-view'); await app.click('sidebar-tab-list');
  await app.click('feature-list-item-a'); expect(app.store.getState().activeFeature).toBe(fid('a'));
  return app;
}
const focusList = () => act(() => { screen.getByTestId('ledger-scroller').focus(); });
const rename = (app: AppBench) => app.key('F2', { code: 'F2' });
function deferLoad(app: AppBench) {
  let finish: (value: LoadResponse) => void = () => { throw Error('読み込みが始まっていない'); };
  let loads = 0;
  app.api.next = () => new Promise(resolve => { finish = resolve; loads++; });
  return { finish: (value: LoadResponse) => finish(value), loads: () => loads };
}
async function loadPending(app: AppBench, viaMenu = false) {
  const pending = deferLoad(app);
  if (viaMenu) await runLabeledMenuCommand(app, 'file', COMMAND_ID.FileOpen);
  else await app.key('o', { ctrlKey: true, code: 'KeyO' });
  expect(pending.loads()).toBe(1);
  expect(app.store.getState().documentLoadActive).toBe(true);
  return pending;
}
const newProject = () => {
  const tile = leafTile('new', 0, 0, 10, 10);
  return { ...buildEmptyProject(), histories: [history('new', [{ year: 1000, features: [tile.feature], vertices: tile.vertices }])] };
};

describe('B1318: 読み込み中の一覧編集の開始', () => {
  it.each([
    ['一覧のF2', 'ledger-name-input-a', async (app: AppBench) => { focusList(); await rename(app); }],
    ['登録コマンドF2', 'ledger-name-input-a', async (app: AppBench) => { act(() => { (document.activeElement as HTMLElement | null)?.blur(); }); await rename(app); }],
    ['名前のダブルクリック', 'ledger-name-input-a', async (app: AppBench) => { act(() => fireEvent.doubleClick(screen.getByTestId('feature-list-item-a'))); await app.flush(); }],
    ['種別欄のクリック', 'ledger-kind-input-a', async (app: AppBench) => { await app.click('ledger-kind-a'); }],
  ] as const)('%s は入力の前に断り、読み込み中止後は開ける', async (_label, input, start) => {
    const app = await setup(); focusList();
    const before = app.store.getState(); const pending = await loadPending(app);
    await start(app);
    expect(app.has(input)).toBe(false);
    expect(app.text('statusbar-result')).toContain(APP_STRINGS.editRefusedDuringLoad);
    expect(app.store.getState().domain).toBe(before.domain);
    expect(app.store.getState().projectLoadNonce).toBe(before.projectLoadNonce);
    expect(app.store.getState().selection).toEqual(before.selection);
    pending.finish({ ok: false, reason: 'cancelled' }); await app.flush();
    expect(app.store.getState().documentLoadActive).toBe(false);
    await start(app); expect(screen.getByTestId(input)).toHaveFocus();
    expect(app.store.getState().domain).toBe(before.domain);
  });

  it('右クリックの編集項目を読み込み中に選んでも、編集開始や記録はしない', async () => {
    const app = await setup(); focusList(); const before = app.store.getState(); const pending = await loadPending(app);
    await openLedgerRowMenu(app, 'a');
    expect(app.has('context-menu')).toBe(true);
    // 一覧の右クリックには、その場での名前変更の項目はない。プロパティ編集の開始を試す。
    await chooseContextMenu(app, CONTEXT_MENU_ITEM_MESSAGES.editProperties);
    expect(app.has('ledger-name-input-a')).toBe(false);
    expect(app.store.getState().domain).toBe(before.domain);
    expect(app.text('statusbar-result')).toContain(APP_STRINGS.editRefusedDuringLoad);
    pending.finish({ ok: false, reason: 'cancelled' }); await app.flush();
  });

  it.each([CONTEXT_MENU_ITEM_MESSAGES.bulkKindLabel])('印を付けた地物の操作 %s は読み込み中に編集を始めない', async label => {
    const app = await setup(); await app.click('ledger-mark-a'); await app.click('ledger-mark-b'); focusList();
    const before = app.store.getState(); expect([...before.ledger.marked].sort()).toEqual([fid('a'), fid('b')]); const pending = await loadPending(app);
    await openLedgerRowMenu(app, 'a'); await chooseContextMenu(app, label);
    expect(app.has('bulk-kind-dialog')).toBe(false);
    expect(app.store.getState().activeTool).toBe(before.activeTool);
    expect(app.store.getState().domain).toBe(before.domain);
    expect(app.text('statusbar-result')).toContain(APP_STRINGS.editRefusedDuringLoad);
    pending.finish({ ok: false, reason: 'cancelled' }); await app.flush();
  });
});

describe('改名の入力を開いた後に読み込みを頼む', () => {
  it('既に入力した文字の破棄確認を取りやめれば入力を残す', async () => {
    const app = await setup(); focusList(); await rename(app); const box = screen.getByTestId<HTMLInputElement>('ledger-name-input-a');
    act(() => { fireEvent.change(box, { target: { value: '下書き' } }); });
    const pending = deferLoad(app); await runLabeledMenuCommand(app, 'file', COMMAND_ID.FileOpen);
    expect(app.has('unsaved-cancel')).toBe(true); expect(pending.loads()).toBe(0);
    await app.click('unsaved-cancel'); expect(box.value).toBe('下書き'); expect(box).toHaveFocus();
    await app.key('Enter'); expect(featureByIdAt(app.store.getState().domain, app.store.getState().currentTime, fid('a'))?.attributes.name).toBe('下書き');
  });

  it('値を変えていない欄で読み込みを始めた後に文字を入れたら、新しい確認無しには切り替えない', async () => {
    const notify = vi.spyOn(window, 'alert').mockImplementation(() => {});
    const app = await setup(); focusList(); await rename(app); const box = screen.getByTestId<HTMLInputElement>('ledger-name-input-a');
    const before = app.store.getState(); const pending = await loadPending(app, true);
    expect(box).toBeInTheDocument(); act(() => { fireEvent.change(box, { target: { value: '遅れて入力' } }); }); await app.flush();
    pending.finish(loadedResponse(newProject())); await app.flush();
    expect(app.store.getState().documentLoadActive).toBe(false);
    expect(app.store.getState().domain).toBe(before.domain);
    expect(app.store.getState().projectLoadNonce).toBe(before.projectLoadNonce);
    expect(box).toHaveValue('遅れて入力');
    expect(notify).toHaveBeenCalledWith(UNSAVED_STRINGS.staleReplacement);
  });
});
