import { act, cleanup, fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, runLabeledMenuCommand, typeInto, openLedgerRowMenu, chooseContextMenu, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { PROPERTY_STRINGS, PROPERTY_TEXT } from './property/messages';
import { COMMAND_ID } from './shell/commands';
import { featureByIdAt } from './live-lookup';
import type { FeatureId } from '../domain/ids';
import { createSessionStore } from './state/store';
import { timePointYear } from '../domain/time/time-point';
import { TIME_CHANGE_SOURCE } from './state/store';
import { useBulkKindLabelCommands } from './useBulkKindLabelCommands';
import { StatusMessageStore } from './shell/status-message';
import type { DomainRoot } from './consistency-context';

vi.mock('./state/store', async (load) => (await import('./fixtures-store-capture')).captureStores(await load()));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function world() {
  const a = leafTile('a', 0, 0, 30, 20);
  return { ...buildEmptyProject(), histories: [history('a', [{year:1000,end:1800,features:[a.feature],vertices:a.vertices}])] };
}
async function setup() {
  const app = await mountApp(latestStore, world());
  await app.moveTo(1150);
  await app.click('mode-view');
  return app;
}
async function addPoint(app: AppBench) {
  await app.click('tool-add.point'); await app.tap('add-input-layer',70,30);
  await app.click('add-complete'); await typeInto(app,'add-name','一時点'); await app.click('add-save');
  await waitFor(() => expect(app.text('app-can-undo')).toBe('1'));
  return app.store.getState().domain.histories.find(h => h.featureId !== fid('a'))!.featureId;
}
const kind = '  失われない種別  ';
async function open(app: AppBench, targets: FeatureId[]) {
  await app.click('sidebar-tab-list');
  act(() => app.store.getState().setFeatureMarks(targets));
  await app.flush();
  await openLedgerRowMenu(app,targets[0]!);
  await chooseContextMenu(app,'種別ラベルを一括設定');
  await typeInto(app,'bulk-kind-input',kind);
}
describe('B1323 一括設定の対象が全件無くなった場合', () => {
  it('実際のUndoで唯一の対象が無くなると、入力を残して断る。Redo後に同じ入力で確定できる',async () => {
    const app = await setup();
    const id = await addPoint(app);
    await open(app,[id]);
    await runLabeledMenuCommand(app,'edit',COMMAND_ID.EditUndo);
    const before = app.store.getState().domain;
    expect(before.histories.some(h => h.featureId === id)).toBe(false);
    for (let i = 0; i < 2; i++) {
      await app.click('bulk-kind-confirm');
      expect(app.store.getState().domain).toBe(before);
      expect(screen.getByTestId('bulk-kind-input')).toHaveValue(kind);
      expect(app.text('statusbar-result')).toContain(PROPERTY_TEXT.editTargetMissingAtTime);
      expect(app.text('app-can-undo')).toBe('0');
      expect(app.text('app-can-redo')).toBe('1');
    }
    await runLabeledMenuCommand(app,'edit',COMMAND_ID.EditRedo);
    const redone = app.store.getState().domain;
    expect(redone.histories.some(h => h.featureId === id)).toBe(true);
    expect(screen.getByTestId('bulk-kind-input')).toHaveValue(kind);
    await app.click('bulk-kind-confirm');
    expect(app.has('bulk-kind-dialog')).toBe(false);
    const s = app.store.getState();
    expect(featureByIdAt(s.domain,s.currentTime,id)?.kindLabel).toBe('失われない種別');
    expect(s.ledger.marked.size).toBe(0);
    await runLabeledMenuCommand(app,'edit',COMMAND_ID.EditUndo);
    expect(app.store.getState().domain).toEqual(redone);
  });
  it('唯一の編集中地物を消すUndoは右欄の入力保護により断られる対照', async () => {
    const app = await setup();
    const id = await addPoint(app);
    act(() => app.store.getState().setActiveFeature(id)); await app.flush();
    await app.click('sidebar-tab-properties');
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), { target: { value: '右欄の入力' } });
    await app.flush();
    await open(app,[id]);
    await app.click('bulk-kind-confirm');
    expect(app.has('draft-discard-confirm')).toBe(true);
    const before = app.store.getState().domain;
    await runLabeledMenuCommand(app,'edit',COMMAND_ID.EditUndo);
    expect(app.store.getState().domain).toBe(before);
    expect(app.has('draft-discard-confirm')).toBe(true);
    await app.click('draft-discard-confirm-confirm');
    expect(app.has('bulk-kind-dialog')).toBe(false);
    const state = app.store.getState();
    expect(featureByIdAt(state.domain,state.currentTime,id)?.kindLabel).toBe('失われない種別');
  });
  it('中間確認の後に全対象が消えた場合の再開口は元の対象を保持する', () => {
    // 実際の App で唯一の編集中の地物を消す Undo は、上の対照の通り止まる。確認の非同期結果と
    // 全対象の消失が重なる状況は、確定口を差し替えて個別に検査する。
    const original = world();
    const store = createSessionStore<DomainRoot>({ initialDomain: original });
    store.getState().setCurrentTime(timePointYear(1150), TIME_CHANGE_SOURCE.NumericJump);
    const status = new StatusMessageStore();
    let refuse = (): void => { throw Error('中間確認なし'); };
    const rendered = renderHook(() => useBulkKindLabelCommands(store, (_command, _at, _done, close, rejected) => {
      close?.();
      refuse = () => rejected?.();
    }, status));
    act(() => rendered.result.current.openBulkKindLabel(new Set([fid('a')])));
    act(() => rendered.result.current.commitBulkKindLabel(kind));
    expect(rendered.result.current.bulkKindDialog).toBeNull();
    act(() => store.setState({ domain: buildEmptyProject() }));
    act(() => refuse());
    expect(rendered.result.current.bulkKindDialog).toMatchObject({ targets: [fid('a')], kindLabel: kind });
    act(() => rendered.result.current.commitBulkKindLabel(kind));
    expect(rendered.result.current.bulkKindDialog).toMatchObject({ targets: [fid('a')], kindLabel: kind });
    expect(status.get()?.text).toContain(PROPERTY_TEXT.editTargetMissingAtTime);
    act(() => store.setState({ domain: original }));
    act(() => rendered.result.current.commitBulkKindLabel(kind));
    expect(rendered.result.current.bulkKindDialog).toBeNull();
  });
  it('対象が残っていて変更が無い場合は従来どおり閉じる',async () => {
    const app = await setup();
    await open(app,[fid('a')]);
    await app.click('bulk-kind-confirm');
    await open(app,[fid('a')]);
    const before = app.store.getState().domain;
    await app.click('bulk-kind-confirm');
    expect(app.store.getState().domain).toBe(before);
    expect(app.has('bulk-kind-dialog')).toBe(false);
    expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.bulkKindNoChange);
  });
  it('一部だけ無くなった場合は残りに従来どおり確定する',async () => {
    const app = await setup();
    const id = await addPoint(app);
    await open(app,[fid('a'),id]);
    await runLabeledMenuCommand(app,'edit',COMMAND_ID.EditUndo);
    const before = app.store.getState().domain;
    await app.click('bulk-kind-confirm');
    expect(app.has('bulk-kind-dialog')).toBe(false);
    const s = app.store.getState();
    expect(s.domain).not.toBe(before);
    expect(featureByIdAt(s.domain,s.currentTime,fid('a'))?.kindLabel).toBe('失われない種別');
    expect(s.domain.histories.some(h => h.featureId===id)).toBe(false);
  });
});
