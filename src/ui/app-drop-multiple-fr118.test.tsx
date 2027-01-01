import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { buildEmptyProject } from './file-ops/save-context';
import { loadedResponse, mountApp, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { FILE_DROP_STRINGS, REPAIR_STRINGS } from './file-ops/strings';
import { history, leafTile } from '../domain/deletion/fixtures';
import type { LoadResponse } from '../shell/ipc/contract';

vi.mock('./state/store', async (load) => (await import('./fixtures-store-capture')).captureStores(await load()));
afterEach(() => vi.restoreAllMocks());

const NOTICE = FILE_DROP_STRINGS.multipleFirstOnly;
const emptyNamed = (name: string) => {
  const project = buildEmptyProject();
  return { ...project, uiSettings: { project: { ...project.uiSettings.project, projectName: name } } };
};
const fileAt = (name: string) => Object.assign(new File(['x'], name), { path: '/tmp/' + name });
const status = () => screen.getByTestId('statusbar-result').textContent ?? '';

async function drop(app: AppBench, files: File[]): Promise<void> {
  act(() => { fireEvent.drop(screen.getByTestId('app-shell'), { dataTransfer: { files, types: ['Files'] } }); });
  await app.flush();
}

it.each([1, 2, 3])('FR-118: %s 個のファイルを落とすと先頭だけ開き、複数の場合だけ知らせる', async count => {
  const first = emptyNamed('先頭の書類');
  const second = emptyNamed('別の書類');
  const dropped = vi.fn(async (path: string): Promise<LoadResponse> => {
    const response = loadedResponse(path === '/tmp/first.gimoza' ? first : second);
    if (!response.ok) throw new Error('検査用の文書を組み立てられませんでした。');
    return { ...response, path };
  });
  const app = await mountApp(latestStore, emptyNamed('開いていた書類'), ({ api }) => Object.assign(api, { loadDropped: dropped }));
  const old = app.store.getState().projectLoadNonce;
  const files = [fileAt('first.gimoza'), fileAt('second.gimoza'), fileAt('third.gimoza')].slice(0, count);
  await drop(app, files);
  await waitFor(() => expect(app.store.getState().projectLoadNonce).toBe(old + 1));
  expect(dropped).toHaveBeenCalledTimes(1);
  expect(dropped).toHaveBeenCalledWith('/tmp/first.gimoza');
  expect(app.store.getState().domain.uiSettings.project.projectName).toBe('先頭の書類');
  if (count > 1) await waitFor(() => expect(status()).toContain(NOTICE));
  else expect(status()).not.toContain(NOTICE);
});

it.each(['cancelled', 'invalid', 'blocked'] as const)('FR-118: 複数ドロップの先頭を開かなかった場合 %s は成功したと知らせない', async kind => {
  vi.spyOn(globalThis, 'alert').mockImplementation(() => {});
  const dropped = vi.fn(async (): Promise<LoadResponse> => kind === 'cancelled'
    ? { ok: false, reason: 'cancelled' }
    : { ok: false, reason: 'invalid', message: '検査用の読み込み失敗' });
  const app = await mountApp(latestStore, emptyNamed('元の書類'), ({ api }) => Object.assign(api, { loadDropped: dropped }));
  const before = app.store.getState();
  if (kind === 'blocked') {
    await app.click('menu-tools');
    act(() => fireEvent.click(document.querySelector('[data-command="tools.settings"]')!));
    await app.flush();
    expect(app.has('settings-dialog')).toBe(true);
  }
  await drop(app, [fileAt('first.gimoza'), fileAt('second.gimoza')]);
  if (kind === 'blocked') {
    expect(dropped).not.toHaveBeenCalled();
    expect(status()).toContain(FILE_DROP_STRINGS.blockedByDialog);
    await app.click('settings-cancel');
    expect(dropped).not.toHaveBeenCalled();
  } else {
    expect(dropped).toHaveBeenCalledTimes(1);
    expect(dropped).toHaveBeenCalledWith('/tmp/first.gimoza');
  }
  expect(app.store.getState().domain).toBe(before.domain);
  expect(app.store.getState().projectLoadNonce).toBe(before.projectLoadNonce);
  expect(status()).not.toContain(NOTICE);
});

it('FR-118: 未保存の確認で中止すると複数ドロップの知らせは出ない', async () => {
  const dropped = vi.fn(async (): Promise<LoadResponse> => loadedResponse(emptyNamed('先頭')));
  const app = await mountApp(latestStore, emptyNamed('元の書類'), ({ api }) => Object.assign(api, { loadDropped: dropped }));
  act(() => app.store.getState().updateProjectSetting('gridVisible', !app.store.getState().projectSettings.gridVisible));
  expect(app.store.getState().projectDirty).toBe(true);
  const before = app.store.getState();
  await drop(app, [fileAt('first.gimoza'), fileAt('second.gimoza')]);
  expect(app.has('unsaved-dialog')).toBe(true);
  expect(dropped).not.toHaveBeenCalled();
  await app.click('unsaved-cancel');
  expect(dropped).not.toHaveBeenCalled();
  expect(app.store.getState().domain).toBe(before.domain);
  expect(app.store.getState().projectLoadNonce).toBe(before.projectLoadNonce);
  expect(status()).not.toContain(NOTICE);
});

it('FR-118: 修復を中止したときは知らせず、修復して開いたときは修復の知らせを残す', async () => {
  const tile = leafTile('bad', 0, 0, 20, 20);
  const damaged = { ...emptyNamed('修復する書類'), histories: [
    history('bad', [{ year: 1000, features: [tile.feature], vertices: tile.vertices.slice(0, 3) }]),
  ] };
  const dropped = vi.fn(async (): Promise<LoadResponse> => loadedResponse(damaged));
  const app = await mountApp(latestStore, emptyNamed('元の書類'), ({ api }) => Object.assign(api, { loadDropped: dropped }));
  const before = app.store.getState();
  const files = [fileAt('first.gimoza'), fileAt('second.gimoza')];
  await drop(app, files);
  expect(app.has('repair-dialog')).toBe(true);
  expect(status()).not.toContain(NOTICE);
  await app.click('repair-abort');
  expect(app.store.getState().domain).toBe(before.domain);
  expect(app.store.getState().projectLoadNonce).toBe(before.projectLoadNonce);
  expect(status()).not.toContain(NOTICE);
  await drop(app, files);
  expect(app.has('repair-dialog')).toBe(true);
  await app.click('repair-apply');
  await waitFor(() => expect(app.store.getState().projectLoadNonce).toBe(before.projectLoadNonce + 1));
  await waitFor(() => expect(status()).toContain(NOTICE));
  expect(status()).toContain(REPAIR_STRINGS.loaded({ repaired: 1, discarded: 0, kept: 0 }));
  expect(dropped.mock.calls).toEqual([['/tmp/first.gimoza'], ['/tmp/first.gimoza']]);
});

it('FR-118: 読み込み中の複数ドロップを待ち行列に入れず、先に開いた1件に複数の知らせを付けない', async () => {
  let resolveLoad: ((result: LoadResponse) => void) | undefined;
  const dropped = vi.fn(() => new Promise<LoadResponse>(resolve => { resolveLoad = resolve; }));
  const first = emptyNamed('先に開いた書類');
  const app = await mountApp(latestStore, emptyNamed('元の書類'),
    ({ api }) => Object.assign(api, { loadDropped: dropped }), { waitForCommit: false });
  const old = app.store.getState().projectLoadNonce;
  await drop(app, [fileAt('first.gimoza')]);
  await waitFor(() => expect(dropped).toHaveBeenCalledTimes(1));
  await drop(app, [fileAt('second.gimoza'), fileAt('third.gimoza')]);
  expect(dropped).toHaveBeenCalledTimes(1);
  expect(status()).not.toContain(NOTICE);
  await act(async () => { resolveLoad!(loadedResponse(first)); });
  await app.flush();
  await waitFor(() => expect(app.store.getState().projectLoadNonce).toBe(old + 1));
  expect(app.store.getState().domain.uiSettings.project.projectName).toBe('先に開いた書類');
  expect(dropped).toHaveBeenCalledTimes(1);
  expect(status()).not.toContain(NOTICE);
});

it('FR-118: 後から届く共有境の知らせと複数ドロップの知らせを両方残す', async () => {
  const a = leafTile('A', 0, 0, 10, 10);
  const b = leafTile('B', 10, 0, 10, 10);
  const project = { ...emptyNamed('共有境のある書類'), histories: [
    history('A', [{ year: 0, features: [a.feature], vertices: a.vertices }]),
    history('B', [{ year: 0, features: [b.feature], vertices: b.vertices }]),
  ] };
  const dropped = vi.fn(async (): Promise<LoadResponse> => loadedResponse(project));
  const app = await mountApp(latestStore, emptyNamed('元の書類'), ({ api }) => Object.assign(api, { loadDropped: dropped }));
  await drop(app, [fileAt('first.gimoza'), fileAt('second.gimoza')]);
  await waitFor(() => expect(status()).toContain(NOTICE));
  await waitFor(() => expect(status()).toContain(REPAIR_STRINGS.unsharedSeams(1)));
  expect(status()).toContain(NOTICE);
  expect(app.has('repair-dialog')).toBe(false);
  expect(dropped.mock.calls).toEqual([['/tmp/first.gimoza']]);
});

it('FR-118: 先頭のパスを取得できない場合、2件目を代わりに開かず知らせない', async () => {
  const dropped = vi.fn(async (): Promise<LoadResponse> => loadedResponse(emptyNamed('2件目')));
  const app = await mountApp(latestStore, emptyNamed('元の書類'), ({ api }) => Object.assign(api, { loadDropped: dropped }));
  const before = app.store.getState();
  await drop(app, [new File(['x'], 'unknown.gimoza'), fileAt('second.gimoza')]);
  expect(dropped).not.toHaveBeenCalled();
  expect(app.store.getState().domain).toBe(before.domain);
  expect(app.store.getState().projectLoadNonce).toBe(before.projectLoadNonce);
  expect(status()).not.toContain(NOTICE);
});
