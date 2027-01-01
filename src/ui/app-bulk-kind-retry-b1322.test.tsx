import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, runLabeledMenuCommand, typeInto, openLedgerRowMenu, chooseContextMenu, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { PROPERTY_STRINGS } from './property/messages';
import { COMMAND_ID } from './shell/commands';
import { APP_STRINGS } from './shell/strings';
import { featureByIdAt } from './live-lookup';
import type { FeatureId } from '../domain/ids';

vi.mock('./state/store', async (load) => (await import('./fixtures-store-capture')).captureStores(await load()));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function world() {
  const a = leafTile('a', 0, 0, 30, 20);
  const b = leafTile('b', 30, 0, 20, 20, undefined, [a]);
  const c = leafTile('c', -20, 0, 20, 20, undefined, [a]);
  return { ...buildEmptyProject(), histories: [a,b,c].map(t => history(String(t.feature.id), [{year:1000,end:1800,features:[t.feature],vertices:t.vertices}])) };
}
async function setup() {
  const app = await mountApp(latestStore, world());
  await app.moveTo(1150);
  await app.click('mode-view');
  return app;
}
async function nameDraft(app: AppBench) {
  act(() => app.store.getState().setActiveFeature(fid('a')));
  await app.flush();
  await app.click('sidebar-tab-properties');
  fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), { target: { value: '残す右欄' } });
  await app.flush();
}
const label = '  未保存の州  ';
async function bulk(app: AppBench, targets: FeatureId[]) {
  await app.click('sidebar-tab-list');
  act(() => app.store.getState().setFeatureMarks(targets));
  await app.flush();
  await openLedgerRowMenu(app, targets[0]!);
  await chooseContextMenu(app, '種別ラベルを一括設定');
  expect(app.has('bulk-kind-dialog')).toBe(true);
  await typeInto(app,'bulk-kind-input',label);
  await app.click('bulk-kind-confirm');
  expect(app.has('bulk-kind-dialog')).toBe(false);
  expect(app.has('draft-discard-confirm')).toBe(true);
}
async function addPoint(app: AppBench): Promise<FeatureId> {
  await app.click('tool-add.point'); await app.tap('add-input-layer',70,30);
  await app.click('add-complete'); await typeInto(app,'add-name','一時点'); await app.click('add-save');
  await waitFor(() => expect(app.text('app-can-undo')).toBe('1'));
  return app.store.getState().domain.histories.find(h => !['a','b','c'].includes(String(h.featureId)))!.featureId;
}
function reopened(count: number) {
  expect(screen.getByTestId('bulk-kind-dialog')).toHaveAccessibleName(PROPERTY_STRINGS.bulkKindTitle(count));
  expect(screen.getByTestId('bulk-kind-input')).toHaveValue(label);
  expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('残す右欄');
  expect(screen.queryByTestId('draft-discard-confirm')).not.toBeInTheDocument();
}
describe('B1322 右欄の破棄を伴う一括確定が実行されなかったとき', () => {
  it('右欄を残すと答えたら、同じ対象と入力に戻る。直接キャンセルは捨てる', async () => {
    const app = await setup();
    await nameDraft(app);
    await bulk(app, [fid('a'),fid('b')]);
    const before = app.store.getState().domain;
    await app.click('draft-discard-confirm-cancel');
    expect(app.store.getState().domain).toBe(before);
    reopened(2);
    await app.click('bulk-kind-cancel');
    expect(app.has('bulk-kind-dialog')).toBe(false);
    await openLedgerRowMenu(app,'a'); await chooseContextMenu(app,'種別ラベルを一括設定');
    expect(screen.getByTestId('bulk-kind-input')).toHaveValue('');
  });
  it('確認中の実際のUndoで一部の対象が消えたら、残る対象だけで再開し入力を保つ', async () => {
    const app = await setup();
    const id = await addPoint(app);
    await nameDraft(app);
    await bulk(app, [fid('a'),id]);
    await runLabeledMenuCommand(app,'edit',COMMAND_ID.EditUndo);
    const afterUndo = app.store.getState().domain;
    expect(afterUndo.histories.some(h => h.featureId === id)).toBe(false);
    await app.click('draft-discard-confirm-confirm');
    expect(app.store.getState().domain).toBe(afterUndo);
    expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardChangedContext);
    reopened(1);
    await app.click('bulk-kind-confirm');
    expect(app.has('draft-discard-confirm')).toBe(true);
    await app.click('draft-discard-confirm-confirm');
    expect(app.has('bulk-kind-dialog')).toBe(false);
    const s = app.store.getState();
    expect(featureByIdAt(s.domain,s.currentTime,fid('a'))?.kindLabel).toBe('未保存の州');
    expect(s.domain.histories.some(h => h.featureId === id)).toBe(false);
    expect(app.text('app-can-undo')).toBe('1');
    expect(s.ledger.marked.size).toBe(0);
    await runLabeledMenuCommand(app,'edit',COMMAND_ID.EditUndo);
    expect(app.store.getState().domain).toEqual(afterUndo);
  });
  it('確認を待つ間に別の文書が反映されたら古い一括欄を復活させない', async () => {
    const app = await setup();
    await nameDraft(app);
    await bulk(app,[fid('a'),fid('b')]);
    const next = world();
    // 実際の読み込み反映口を通す。確認中に読み込みが完了した場合の対照。
    act(() => app.store.getState().reflectLoadedProject(next, {})); await app.flush();
    if (app.has('draft-discard-confirm')) await app.click('draft-discard-confirm-confirm');
    expect(app.store.getState().domain).toBe(next);
    expect(app.has('bulk-kind-dialog')).toBe(false);
  });
  it('確認中の読み込み拒否でも、空白を含む入力と対象をそのまま戻す', async () => {
    const app = await setup();
    await nameDraft(app);
    await bulk(app,[fid('a'),fid('b')]);
    const before = app.store.getState().domain;
    // モーダルの後から読み込み中の印が立つ経路を代入して検査する。
    act(() => app.store.getState().setDocumentLoadActive(true)); await app.flush();
    await app.click('draft-discard-confirm-confirm');
    expect(app.store.getState().domain).toBe(before);
    expect(app.text('statusbar-result')).toContain(APP_STRINGS.editRefusedDuringLoad);
    reopened(2);
    act(() => app.store.getState().setDocumentLoadActive(false)); await app.flush();
    await app.click('bulk-kind-confirm');
    expect(app.has('draft-discard-confirm')).toBe(true);
    await app.click('draft-discard-confirm-confirm');
    expect(app.store.getState().domain).not.toBe(before);
    expect(app.has('bulk-kind-dialog')).toBe(false);
  });
});
