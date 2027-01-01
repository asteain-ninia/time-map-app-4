// 読み込み中の確定拒否は、開いたままの入力を取り消す操作ではない。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import type { LoadResponse } from '../shell/ipc/contract';
import { LEDGER_STRINGS } from './discovery/strings';
import { buildEmptyProject } from './file-ops/save-context';
import { UNSAVED_STRINGS } from './file-ops/strings';
import { loadedResponse, mountApp, runLabeledMenuCommand, withName, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { featureByIdAt } from './live-lookup';
import { PROPERTY_STRINGS } from './property/messages';
import { COMMAND_ID } from './shell/commands';
import { APP_STRINGS } from './shell/strings';

vi.mock('./state/store', async (load) => (await import('./fixtures-store-capture')).captureStores(await load()));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
function world(id: string, name: string) {
  const tile = leafTile(id, 0, 0, 10, 10);
  return { ...buildEmptyProject(), histories: [history(id, [{ year: 1000, features: [withName(tile.feature, name)], vertices: tile.vertices }])] };
}
async function setup() {
  const app = await mountApp(latestStore, world('a', '元の名前'));
  await app.moveTo(1200); await app.click('mode-view'); await app.click('sidebar-tab-list');
  await app.click('feature-list-item-a');
  return app;
}
async function beginLoad(app: AppBench) {
  let finish: (v: LoadResponse) => void = () => { throw Error('読み込みが始まっていない'); };
  app.api.next = () => new Promise(resolve => { finish = resolve; });
  await runLabeledMenuCommand(app, 'file', COMMAND_ID.FileOpen);
  expect(app.store.getState().documentLoadActive).toBe(true);
  return async (v: LoadResponse) => { finish(v); await app.flush(); expect(app.store.getState().documentLoadActive).toBe(false); };
}
const cancelled: LoadResponse = { ok: false, reason: 'cancelled' };
const editFields = [
  ['name', 'ledger-name-input-a', '新しい名前'],
  ['kindLabel', 'ledger-kind-input-a', '新しい種別'],
] as const;
type Field = typeof editFields[number][0];
async function openField(app: AppBench, field: Field, testId: string): Promise<HTMLInputElement> {
  if (field === 'name') {
    act(() => { screen.getByTestId('ledger-scroller').focus(); });
    await app.key('F2', { code: 'F2' });
  } else await app.click('ledger-kind-a');
  const box = screen.getByTestId<HTMLInputElement>(testId);
  expect(box).toHaveFocus(); return box;
}
const read = (app: AppBench, field: Field) => {
  const feature = featureByIdAt(app.store.getState().domain, app.store.getState().currentTime, fid('a'));
  return field === 'name' ? feature?.attributes.name : feature?.kindLabel;
};

describe('B1320: 読み込み中に確定を断られた一覧の入力', () => {
  it.each(editFields.flatMap(([field, testId, text]) => [false, true].map(completes => ({ field, testId, text, completes }))))('$field: Enter で値・焦点・記録を保つ（読み込み応答あり=$completes）', async ({ field, testId, text, completes }) => {
    const notify = vi.spyOn(window, 'alert').mockImplementation(() => {});
    const app = await setup(); const box = await openField(app, field, testId);
    const before = app.store.getState(); const startValue = read(app, field);
    const finish = await beginLoad(app);
    act(() => { box.focus(); fireEvent.change(box, { target: { value: text } }); }); await app.flush();
    // 押し直しても、承認していない取り消しにはならない。
    for (let i = 0; i < 2; i++) {
      await app.key('Enter');
      expect(box).toBeInTheDocument(); expect(box.value).toBe(text); expect(box).toHaveFocus();
      expect(app.store.getState().domain).toBe(before.domain); expect(read(app, field)).toBe(startValue);
      expect(app.text('statusbar-result')).toContain(APP_STRINGS.editRefusedDuringLoad);
      expect(app.text('app-can-undo')).toBe('0');
    }
    await finish(completes ? loadedResponse(world('new','別の地物')) : cancelled);
    if (completes) expect(notify).toHaveBeenCalledWith(UNSAVED_STRINGS.staleReplacement);
    expect(app.store.getState().projectLoadNonce).toBe(before.projectLoadNonce);
    expect(app.store.getState().domain).toBe(before.domain);
    expect(box).toHaveValue(text); expect(box).toHaveFocus();
    await app.key('Enter');
    expect(app.has(testId)).toBe(false);
    expect(read(app, field)).toBe(text);
    expect(app.text('app-can-undo')).toBe('1');
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.store.getState().domain).toBe(before.domain); expect(app.text('app-can-undo')).toBe('0');
  });

  it.each(editFields)('%s: Esc は読み込み中も入力を取りやめる', async (field, testId, text) => {
    const app = await setup(); const box = await openField(app, field, testId);
    const before = app.store.getState(); const finish = await beginLoad(app);
    act(() => { box.focus(); fireEvent.change(box, { target: { value: text } }); }); await app.flush();
    await app.key('Escape'); expect(app.has(testId)).toBe(false);
    expect(app.store.getState().domain).toBe(before.domain);
    expect(screen.getByTestId('ledger-scroller')).toHaveFocus();
    await finish(cancelled); expect(app.has(testId)).toBe(false);
  });

  it.each(editFields)('%s: 通常の欄外への焦点移動は確定ではなく、取り消しの知らせを出す', async (field, testId, text) => {
    const app = await setup(); const box = await openField(app, field, testId);
    const before = app.store.getState(); const finish = await beginLoad(app);
    act(() => { box.focus(); fireEvent.change(box, { target: { value: text } }); }); await app.flush();
    act(() => { screen.getByTestId('sidebar-tab-properties').focus(); }); await app.flush();
    expect(app.has(testId)).toBe(false); expect(app.store.getState().domain).toBe(before.domain);
    expect(app.text('statusbar-result')).toContain(LEDGER_STRINGS.editDiscardedBlur);
    await finish(cancelled);
    expect(app.store.getState().domain).toBe(before.domain);
  });

  it('右欄の名前を読み込み中に保存すると、拒否して文字を残し、終了後に保存できる', async () => {
    const app = await setup(); await app.click('sidebar-tab-properties');
    const box = screen.getByLabelText<HTMLInputElement>(PROPERTY_STRINGS.nameLabel);
    const before = app.store.getState(); const finish = await beginLoad(app);
    act(() => { box.focus(); fireEvent.change(box, { target: { value: '右欄の未確定名' } }); }); await app.flush();
    await app.click('save-button');
    expect(app.store.getState().domain).toBe(before.domain);
    expect(box).toHaveValue('右欄の未確定名');
    expect(app.text('statusbar-result')).toContain(APP_STRINGS.editRefusedDuringLoad);
    expect(screen.getByTestId('save-button')).toBeEnabled();
    await finish(cancelled); expect(box).toHaveValue('右欄の未確定名');
    await app.click('save-button'); expect(read(app, 'name')).toBe('右欄の未確定名');
  });
});
