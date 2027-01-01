import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, runLabeledMenuCommand, withName, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { PROPERTY_STRINGS } from './property/messages';
import { COMMAND_ID } from './shell/commands';
import { readRailObservation } from './e2e/rail-observation';

vi.mock('./state/store', async load=>(await import('./fixtures-store-capture')).captureStores(await load()));
afterEach(()=>{cleanup();vi.restoreAllMocks();});

function root(app: AppBench) { return app.store.getState().domain; }
function years(app: AppBench) { return root(app).histories.find(h=>h.featureId===fid('P'))!.series.entries.map(e=>e.start.year); }
async function setup() {
  const a=leafTile('a',0,0,10,10,'P'),b=leafTile('b',0,20,10,10,'P');
  const app=await mountApp(latestStore,{...buildEmptyProject(),histories:[
    history('P',[{year:1000,features:[withName(aggregate('P'),'国')],vertices:[]},{year:1200,features:[withName(aggregate('P'),'新しい国')],vertices:[]}]),
    history('a',[{year:1000,features:[withName(a.feature,'州 a')],vertices:a.vertices}]),
    history('b',[{year:1100,features:[withName(b.feature,'州 b')],vertices:b.vertices}]),
  ]});
  await app.moveTo(1150);await app.click('mode-view');
  act(()=>app.store.getState().setActiveFeature(fid('P')));await app.flush();
  await app.click('create-anchor-here');expect(years(app)).toEqual([1000,1150,1200]);
  await app.moveTo(1000);
  return app;
}
async function open(app:AppBench,route:'sidebar'|'rail') {
  if(route==='sidebar'){
    await app.click('anchor-row-anchor-P-0');
    await app.click('anchor-interval-delete-anchor-P-0');
  }else{
    const lane=screen.getByTestId('anchor-lane');
    const marks=readRailObservation()!.getAnchorMarkPositions();
    fireEvent.contextMenu(lane,{clientX:lane.getBoundingClientRect().left+marks[0]!});
    await app.flush();
    const item=document.querySelector<HTMLButtonElement>('[data-rail-item="deleteAnchor"]');
    expect(item).not.toBeNull();
    fireEvent.click(item!);await app.flush();
  }
  expect(app.has('anchor-delete-impact')).toBe(true);
}
describe('B1326 Undo/Redo後の歴史の錨の削除確認',()=>{
  it.each(['sidebar','rail'] as const)('%s: 中間錨のUndoで1000年錨削除の影響が1150→1200年に延びたら旧承認を断る',async route=>{
    const app=await setup();await open(app,route);
    expect(app.text('anchor-delete-impact')).toContain('1000年から1150年まで');
    await runLabeledMenuCommand(app,'edit',COMMAND_ID.EditUndo);
    const after=root(app);expect(years(app)).toEqual([1000,1200]);
    expect(app.text('anchor-delete-impact')).toContain('1000年から1150年まで');
    const undo=app.text('app-can-undo'),redo=app.text('app-can-redo');
    await app.click('anchor-delete-impact-confirm');
    expect(root(app)).toBe(after);
    expect(app.text('app-can-undo')).toBe(undo);
    expect(app.text('app-can-redo')).toBe(redo);
    expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardChangedContext);
    await open(app,route);
    expect(app.text('anchor-delete-impact')).toContain('1000年から1200年まで');
    await app.click('anchor-delete-impact-confirm');
    expect(years(app)).toEqual([1200]);
  });
  it.each(['sidebar','rail'] as const)('%s: 中間錨のRedoで期間が縮む場合も古い承認では確定しない',async route=>{
    const app=await setup();
    await runLabeledMenuCommand(app,'edit',COMMAND_ID.EditUndo);
    await open(app,route);
    expect(app.text('anchor-delete-impact')).toContain('1000年から1200年まで');
    await runLabeledMenuCommand(app,'edit',COMMAND_ID.EditRedo);
    const after=root(app);expect(years(app)).toEqual([1000,1150,1200]);
    await app.click('anchor-delete-impact-confirm');
    expect(root(app)).toBe(after);
    expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardChangedContext);
    await open(app,route);expect(app.text('anchor-delete-impact')).toContain('1000年から1150年まで');
    await app.click('anchor-delete-impact-confirm');
    expect(years(app)).toEqual([1150,1200]);
  });
});
