import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, runLabeledMenuCommand, chooseContextMenu, openLedgerRowMenu, typeInto, withName, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { COMMAND_ID } from './shell/commands';
import { featureByIdAt } from './live-lookup';
import { CONTEXT_MENU_ITEM_MESSAGES } from '../domain/context-menu/item-messages';
import { readRailObservation } from './e2e/rail-observation';
import type { FeatureId } from '../domain/ids';

vi.mock('./state/store',async load=>(await import('./fixtures-store-capture')).captureStores(await load()));
afterEach(()=>{cleanup();vi.restoreAllMocks();});
type Direction='undo'|'redo';
type Route='map'|'ledger'|'rail';
const root=(app:AppBench)=>app.store.getState().domain;
const nonce=(app:AppBench)=>app.store.getState().undoRedoNonce;
const exists=(app:AppBench,id:FeatureId)=>featureByIdAt(root(app),app.store.getState().currentTime,id)!==undefined;
async function step(app:AppBench,direction:Direction){
  await runLabeledMenuCommand(app,'edit',direction==='undo'?COMMAND_ID.EditUndo:COMMAND_ID.EditRedo);
}
async function setup(route:Route,direction:Direction){
  const a=leafTile('a',0,0,20,20);
  const app=await mountApp(latestStore,{...buildEmptyProject(),histories:[history('a',[{
    year:1000,features:[withName(a.feature,'甲')],vertices:a.vertices,
  },{year:1200,features:[withName(a.feature,'新甲')],vertices:a.vertices}])]});
  await app.moveTo(1000);await app.click('mode-view');
  if(route==='rail'){
    await app.moveTo(1150);
    act(()=>app.store.getState().setActiveFeature(fid('a')));await app.flush();
    await app.click('create-anchor-here');
    await app.moveTo(1000);
    if(direction==='redo')await step(app,'undo');
    expect(app.store.getState().selection.activeFeature).toBe(fid('a'));
    return {app,id:fid('a')};
  }
  await app.click('tool-add.area');
  for(const [x,y] of [[-40,0],[-20,0],[-20,20],[-40,20]] as const)await app.tap('add-input-layer',x,y);
  await app.click('add-complete');await typeInto(app,'add-name','対象');await app.click('add-save');
  await waitFor(()=>expect(app.text('app-can-undo')).toBe('1'));
  const id=root(app).histories.find(h=>h.featureId!==fid('a'))!.featureId;
  await app.click('tool-edit.select');
  if(direction==='redo'){
    await app.click('sidebar-tab-list');await openLedgerRowMenu(app,id);await chooseContextMenu(app,CONTEXT_MENU_ITEM_MESSAGES.delete);
    await app.click('delete-impact-confirm');expect(exists(app,id)).toBe(false);await step(app,'undo');
  }
  expect(exists(app,id)).toBe(true);
  return {app,id};
}
async function open(app:AppBench,route:Route,id:FeatureId){
  if(route==='rail'){
    const lane=screen.getByTestId('anchor-lane');
    const marks=readRailObservation()!.getAnchorMarkPositions();
    fireEvent.contextMenu(lane,{clientX:lane.getBoundingClientRect().left+marks[0]!});
    await app.flush();
    expect(screen.getByTestId('context-menu')).toHaveAttribute('data-rail-target','anchor');
    expect(document.querySelector('[data-rail-item="deleteAnchor"]')).not.toBeNull();
  }else if(route==='map'){
    await app.rightClick('map-input-layer',-30,10);
  }else{
    await app.click('sidebar-tab-list');await openLedgerRowMenu(app,id);
  }
  expect(app.has('context-menu')).toBe(true);
  if(route!=='rail')expect(screen.getAllByTestId('context-menu-item').some(e=>e.textContent===CONTEXT_MENU_ITEM_MESSAGES.delete)).toBe(true);
}
function expectApplied(app:AppBench,route:Route,direction:Direction,id:FeatureId){
  if(route==='rail'){
    const years=root(app).histories.find(h=>h.featureId===id)!.series.entries.map(e=>e.start.year);
    expect(years).toEqual(direction==='undo'?[1000,1200]:[1000,1150,1200]);
    expect(app.store.getState().selection.activeFeature).toBe(id);
  }else expect(exists(app,id)).toBe(false);
}
const CASES=(['map','ledger','rail'] as const).flatMap(route=>(['undo','redo'] as const).map(direction=>[route,direction] as const));
describe('B1328 履歴操作と開いた時点の右クリックメニュー',()=>{
  it.each(CASES)('%s %s: 記録が替わったら古いメニューを閉じ、再び開ける',async(route,direction)=>{
    const {app,id}=await setup(route,direction);
    await open(app,route,id);
    const before=root(app),count=nonce(app);
    // 外を押すpointerdownを送らず、編集メニューの命令が先に適用された経路を検査。
    await step(app,direction);
    expect(root(app)).not.toBe(before);expect(nonce(app)).toBe(count+1);
    expectApplied(app,route,direction,id);
    expect(app.has('context-menu')).toBe(false);
    await step(app,direction==='undo'?'redo':'undo');
    expect(app.has('context-menu')).toBe(false);
    await open(app,route,id);
  });
  it.each(CASES)('%s %s: メニューが鍵盤を持つ間のCtrlキーでは履歴を変えない',async(route,direction)=>{
    const {app,id}=await setup(route,direction);
    await open(app,route,id);
    const before=root(app),count=nonce(app);
    const key=direction==='undo'?'z':'y';
    await app.key(key,{ctrlKey:true,code:direction==='undo'?'KeyZ':'KeyY'});
    expect(root(app)).toBe(before);expect(nonce(app)).toBe(count);
    expect(app.has('context-menu')).toBe(true);
    await app.key('Escape');expect(app.has('context-menu')).toBe(false);
    await app.key(key,{ctrlKey:true,code:direction==='undo'?'KeyZ':'KeyY'});
    expect(nonce(app)).toBe(count+1);expectApplied(app,route,direction,id);
  });
  it.each(['undo','redo'] as const)('時間軸の空白メニューも%sで閉じる',async direction=>{
    const {app,id}=await setup('rail',direction);
    const lane=screen.getByTestId('anchor-lane'),rect=lane.getBoundingClientRect();
    const marks=readRailObservation()!.getAnchorMarkPositions();
    const x=Array.from({length:Math.max(0,Math.floor(rect.width)-2)},(_,i)=>i+1)
      .find(candidate=>marks.every(mark=>Math.abs(candidate-mark)>20));
    expect(x).toBeDefined();
    fireEvent.contextMenu(lane,{clientX:rect.left+x!});await app.flush();
    expect(screen.getByTestId('context-menu')).toHaveAttribute('data-rail-target','empty');
    await step(app,direction);expectApplied(app,'rail',direction,id);
    expect(app.has('context-menu')).toBe(false);
  });
  it('未確定の点を戻すときは記録の履歴を適用せず、右クリックメニューを閉じない',async()=>{
    const {app}=await setup('map','undo');
    await app.click('tool-add.area');
    await app.tap('add-input-layer',50,30);await app.tap('add-input-layer',60,30);
    expect(app.text('add-vertex-count')).toBe('2');
    const before=root(app),count=nonce(app);
    await app.rightClick('add-input-layer',60,30);
    expect(app.has('context-menu')).toBe(true);
    await step(app,'undo');
    expect(app.text('add-vertex-count')).toBe('1');
    expect(root(app)).toBe(before);expect(nonce(app)).toBe(count);
    expect(app.has('context-menu')).toBe(true);
  });
  it('外側を押して閉じる操作では履歴を変えない',async()=>{
    const {app,id}=await setup('map','undo');await open(app,'map',id);
    const before=root(app),count=nonce(app);
    fireEvent.pointerDown(document.body);await app.flush();
    expect(app.has('context-menu')).toBe(false);expect(root(app)).toBe(before);expect(nonce(app)).toBe(count);
    await open(app,'map',id);
  });
});
