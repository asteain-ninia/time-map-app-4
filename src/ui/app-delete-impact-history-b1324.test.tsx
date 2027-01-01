import { act, cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { CONTEXT_MENU_ITEM_MESSAGES } from '../domain/context-menu/item-messages';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, openLedgerRowMenu, chooseContextMenu, runLabeledMenuCommand, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { PROPERTY_STRINGS } from './property/messages';
import { COMMAND_ID } from './shell/commands';

vi.mock('./state/store', async (load) => (await import('./fixtures-store-capture')).captureStores(await load()));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

async function setup() {
  const a = leafTile('a',0,0,20,20);
  const b = leafTile('b',30,0,20,20);
  const app = await mountApp(latestStore, { ...buildEmptyProject(), histories: [
    history('a',[{year:1000,features:[a.feature],vertices:a.vertices}]),
    history('b',[{year:1000,features:[b.feature],vertices:b.vertices}]),
  ] });
  await app.moveTo(1150); await app.click('mode-view');
  await app.click('sidebar-tab-list');
  act(() => app.store.getState().setActiveFeature(fid('a'))); await app.flush();
  await runLabeledMenuCommand(app,'edit',COMMAND_ID.EditCreateAnchorHere);
  expect(entries(app)).toBe(2);
  return app;
}
function entries(app: AppBench) {
  return app.store.getState().domain.histories.find(h => h.featureId === fid('a'))?.series.entries.length;
}
async function openDelete(app: AppBench) {
  await openLedgerRowMenu(app,'a');
  await chooseContextMenu(app,CONTEXT_MENU_ITEM_MESSAGES.delete);
  expect(app.has('delete-impact')).toBe(true);
}
describe('B1324 確認中のUndo/Redoで削除する錨が変わった', () => {
  it.each(['undo','redo'] as const)('%s: 古い件数への承認では地物を削除しない', async kind => {
    const app = await setup();
    if(kind==='redo') {
      await runLabeledMenuCommand(app,'edit',COMMAND_ID.EditUndo);
      expect(entries(app)).toBe(1);
    }
    const initial = entries(app)!;
    await openDelete(app);
    const beforeMessage = app.text('delete-impact');
    expect(beforeMessage).toContain('歴史の錨 '+String(initial)+' 件');
    await runLabeledMenuCommand(app,'edit',kind === 'undo' ? COMMAND_ID.EditUndo : COMMAND_ID.EditRedo);
    const after = app.store.getState().domain;
    const updated = kind==='undo' ? 1 : 2;
    expect(entries(app)).toBe(updated);
    expect(app.text('delete-impact')).toBe(beforeMessage);
    const undo = app.text('app-can-undo');
    const redo = app.text('app-can-redo');
    await app.click('delete-impact-confirm');
    expect(app.store.getState().domain).toBe(after);
    expect(app.text('app-can-undo')).toBe(undo);
    expect(app.text('app-can-redo')).toBe(redo);
    expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardChangedContext);
    expect(app.has('delete-impact')).toBe(false);
    // 現在の件数を示した確認を開き直したときだけ削除を許す。
    await openDelete(app);
    expect(app.text('delete-impact')).toContain('歴史の錨 '+String(updated)+' 件');
    await app.click('delete-impact-confirm');
    expect(entries(app)).toBeUndefined();
    expect(app.store.getState().domain.histories.some(h=>h.featureId===fid('b'))).toBe(true);
  });
  it('記録が変わらない対照では2錨を削除する', async () => {
    const app = await setup();
    await openDelete(app);
    expect(app.text('delete-impact')).toContain('歴史の錨 2 件');
    await app.click('delete-impact-confirm');
    expect(entries(app)).toBeUndefined();
    expect(screen.queryByTestId('delete-impact')).not.toBeInTheDocument();
  });
});
