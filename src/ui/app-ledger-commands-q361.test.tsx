// 一覧の検索・移動・改名の登録を App の画面から通す。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { buildEmptyProject } from './file-ops/save-context';
import { loadedResponse, mountApp, withName, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { APP_STRINGS } from './shell/strings';
import { featureByIdAt } from './live-lookup';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

async function setup(): Promise<AppBench> {
  const tiles = [leafTile('a', 0, 0, 10, 10), leafTile('b', 40, 0, 10, 10)];
  const app = await mountApp(latestStore, { ...buildEmptyProject(), histories: tiles.map((tile, i) =>
    history(String(tile.feature.id), [{ year: 1000, features: [withName(tile.feature, i === 0 ? 'エー' : 'ビー')], vertices: tile.vertices }])) });
  await app.moveTo(1200);
  await app.click('mode-view');
  await app.click('sidebar-tab-list');
  await app.click('feature-list-item-a');
  expect(app.store.getState().activeFeature).toBe(fid('a'));
  return app;
}
const focusList = () => act(() => { screen.getByTestId('ledger-scroller').focus(); });
const search = (app: AppBench) => app.key('f', { ctrlKey: true, code: 'KeyF' });
const jump = (app: AppBench) => app.key('p', { ctrlKey: true, code: 'KeyP' });
const rename = (app: AppBench) => app.key('F2', { code: 'F2' });

describe('一覧のコマンドの配線', () => {
  it('別の欄から地物検索を開くと一覧の絞り込み欄へ焦点を移す', async () => {
    const app = await setup();
    await app.click('sidebar-tab-properties');
    act(() => { screen.getByTestId('sidebar-tab-properties').focus(); });
    expect(screen.getByTestId('sidebar-tab-properties')).toHaveAttribute('aria-pressed', 'true');
    const before = app.store.getState();
    await search(app);
    expect(screen.getByTestId('sidebar-tab-list')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('unified-list-filter')).toHaveFocus();
    expect(app.store.getState().domain).toBe(before.domain);
    expect(app.store.getState().selection).toEqual(before.selection);
    expect(app.store.getState().currentTime).toEqual(before.currentTime);
  });

  it('検索して移動の取りやめで一覧に焦点が戻り、移動後のF2は選んだ地物だけを改名する', async () => {
    const app = await setup();
    focusList();
    await jump(app);
    expect(screen.getByTestId('jump-palette-input')).toHaveFocus();
    await app.key('Escape');
    expect(app.has('jump-palette')).toBe(false);
    expect(screen.getByTestId('ledger-scroller')).toHaveFocus();
    await jump(app);
    act(() => { fireEvent.change(screen.getByTestId('jump-palette-input'), { target: { value: 'ビー' } }); });
    await app.flush();
    await app.click('jump-palette-item-b');
    expect(app.store.getState().activeFeature).toBe(fid('b'));
    const before = app.store.getState();
    focusList();
    await rename(app);
    const box = screen.getByTestId<HTMLInputElement>('ledger-name-input-b');
    expect(box).toHaveFocus();
    act(() => { fireEvent.change(box, { target: { value: 'ビー改' } }); });
    await app.key('Enter');
    const after = app.store.getState();
    expect(featureByIdAt(after.domain, after.currentTime, fid('b'))?.attributes.name).toBe('ビー改');
    expect(featureByIdAt(after.domain, after.currentTime, fid('a'))?.attributes.name).toBe('エー');
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.store.getState().domain).toBe(before.domain);
  });

  it('削除確認中には3つのコマンドを通さず、取りやめ後にそれぞれ開ける', async () => {
    const app = await setup();
    focusList();
    await app.key('Delete', { code: 'Delete' });
    const dialog = screen.getByTestId('delete-impact');
    const before = app.store.getState();
    for (const command of [search, jump, rename]) {
      await command(app);
      expect(dialog).toBeInTheDocument();
      expect(dialog).toHaveFocus();
      expect(app.has('jump-palette')).toBe(false);
      expect(app.has('ledger-name-input-a')).toBe(false);
      expect(app.store.getState().domain).toBe(before.domain);
      expect(app.store.getState().selection).toEqual(before.selection);
    }
    await app.key('Escape');
    expect(app.has('delete-impact')).toBe(false);
    focusList(); await search(app); expect(screen.getByTestId('unified-list-filter')).toHaveFocus();
    focusList(); await jump(app); expect(screen.getByTestId('jump-palette-input')).toHaveFocus();
    await app.key('Escape');
    focusList(); await rename(app); expect(screen.getByTestId('ledger-name-input-a')).toHaveFocus();
  });

  it('読み込み中は改名を断り、閲覧の検索・移動は許し、読み込み完了後のF2は新しい対象を扱う', async () => {
    const app = await setup();
    let finish = (): void => {};
    const tile = leafTile('new', 0, 0, 10, 10);
    app.api.next = () => new Promise(resolve => { finish = () => resolve(loadedResponse({ ...buildEmptyProject(), histories: [history('new', [{ year: 1000, features: [tile.feature], vertices: tile.vertices }])] })); });
    focusList(); await app.key('o', { ctrlKey: true, code: 'KeyO' });
    expect(app.store.getState().documentLoadActive).toBe(true);
    const before = app.store.getState();
    // 一覧自身のキー処理とは分けて、登録したコマンドの読み込み中の可否を確認する。
    act(() => { (document.activeElement as HTMLElement | null)?.blur(); });
    await rename(app);
    expect(app.has('ledger-name-input-a')).toBe(false);
    expect(app.text('statusbar-result')).toContain(APP_STRINGS.editRefusedDuringLoad);
    expect(app.store.getState().domain).toBe(before.domain);
    await search(app);
    expect(screen.getByTestId('unified-list-filter')).toHaveFocus();
    focusList(); await jump(app);
    expect(screen.getByTestId('jump-palette-input')).toHaveFocus();
    await app.key('Escape');
    finish(); await app.flush();
    expect(app.store.getState().documentLoadActive).toBe(false);
    expect(app.store.getState().projectLoadNonce).toBe(before.projectLoadNonce + 1);
    await app.moveTo(1200);
    await app.click('mode-view');
    await app.click('sidebar-tab-list');
    await app.click('feature-list-item-new');
    focusList(); await rename(app);
    expect(screen.getByTestId('ledger-name-input-new')).toHaveFocus();
    expect(app.has('ledger-name-input-a')).toBe(false);
  });
});
