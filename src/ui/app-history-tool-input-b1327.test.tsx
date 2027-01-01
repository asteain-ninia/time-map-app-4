import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, runLabeledMenuCommand, chooseContextMenu, openLedgerRowMenu, typeInto, withName, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { COMMAND_ID } from './shell/commands';
import { featureByIdAt } from './live-lookup';
import { CONTEXT_MENU_ITEM_MESSAGES } from '../domain/context-menu/item-messages';
import { PROPERTY_STRINGS } from './property/messages';
import type { FeatureId } from '../domain/ids';

vi.mock('./state/store',async load=>(await import('./fixtures-store-capture')).captureStores(await load()));
afterEach(()=>{cleanup();vi.restoreAllMocks();});
type Tool='knife'|'drill'|'merge'|'reparent';
const TOOLS=['knife','drill','merge','reparent'] as const;
function world() {
  const a=leafTile('a',0,0,20,20),b=leafTile('b',20,0,20,20,undefined,[a]);
  return {...buildEmptyProject(),histories:[a,b].map((t,i)=>history(String(t.feature.id),[{year:1000,features:[withName(t.feature,['甲','乙'][i]!)],vertices:t.vertices}]))};
}
const root=(app:AppBench)=>app.store.getState().domain;
function exists(app:AppBench,id:FeatureId){
  return featureByIdAt(root(app),app.store.getState().currentTime,id)!==undefined;
}
async function undo(app:AppBench){await runLabeledMenuCommand(app,'edit',COMMAND_ID.EditUndo);}
async function redo(app:AppBench){await runLabeledMenuCommand(app,'edit',COMMAND_ID.EditRedo);}
async function setup(direction:'undo'|'redo'){
  const app=await mountApp(latestStore,world());
  await app.moveTo(1000);await app.click('mode-view');await app.click('tool-add.area');
  for(const [x,y] of [[-40,0],[-20,0],[-20,20],[-40,20]] as const)await app.tap('add-input-layer',x,y);
  await app.click('add-complete');await typeInto(app,'add-name','対象');await app.click('add-save');
  await waitFor(()=>expect(app.text('app-can-undo')).toBe('1'));
  const id=root(app).histories.find(h=>!['a','b'].includes(String(h.featureId)))!.featureId;
  await app.click('tool-edit.select');
  if(direction==='redo'){
    await app.click('sidebar-tab-list');await openLedgerRowMenu(app,id);await chooseContextMenu(app,CONTEXT_MENU_ITEM_MESSAGES.delete);
    await app.click('delete-impact-confirm');expect(exists(app,id)).toBe(false);await undo(app);expect(exists(app,id)).toBe(true);
  }
  act(()=>app.store.getState().setActiveFeature(null));await app.flush();
  return {app,id};
}
async function openTool(app:AppBench,id:FeatureId,tool:Tool,dirty:boolean){
  await app.click('tool-edit.'+tool);
  let field:string;
  if(tool==='merge'){
    act(()=>app.store.getState().setFeatureMarks([id,fid('a')]));await app.flush();
    await app.click('merge-confirm');await app.click('merge-property-new');field='merge-property-new-name';
  }else if(tool==='reparent'){
    await app.tap('reparent-input-layer',-30,10);await app.click('reparent-confirm');
    await app.click('reparent-parent-existing-pick-item-b');field='reparent-direct-domain-name';
  }else if(tool==='knife'){
    await app.tap('knife-input-layer',-30,10);await app.tap('knife-input-layer',-45,10);await app.tap('knife-input-layer',-15,10);
    await app.click('knife-confirm-cut');await app.click('knife-confirm-inheritor');field='add-name';
  }else{
    await app.tap('drill-input-layer',-30,10);await app.tap('drill-input-layer',-36,4);await app.tap('drill-input-layer',-24,4);await app.tap('drill-input-layer',-30,16);
    await app.click('drill-confirm');field='add-name';
  }
  const input=screen.getByTestId<HTMLInputElement>(field);
  const initial=input.value;
  if(dirty)await typeInto(app,field,'未保存の名前');
  return {field,initial};
}
describe('B1327 履歴で入力中の道具の対象が消えるとき',()=>{
  it.each(TOOLS.flatMap(tool=>['undo','redo'].map(direction=>[tool,direction as 'undo'|'redo'] as const)))('%s %s: 入力を先に確認し、続けると記録も履歴も変えない',async(tool,direction)=>{
    const {app,id}=await setup(direction);
    const {field}=await openTool(app,id,tool,true);
    const before=root(app);
    const history=[app.text('app-can-undo'),app.text('app-can-redo')];
    const run=direction==='undo'?undo:redo;
    await run(app);
    expect(root(app)).toBe(before);
    expect(app.has('history-tool-confirm')).toBe(true);
    if(tool==='knife')expect(app.text('history-tool-confirm')).toContain('作成中の分断線');
    expect(screen.getByTestId(field)).toHaveValue('未保存の名前');
    await app.click('history-tool-no');
    expect(root(app)).toBe(before);
    expect([app.text('app-can-undo'),app.text('app-can-redo')]).toEqual(history);
    expect(screen.getByTestId(field)).toHaveValue('未保存の名前');
    await run(app);
    await app.click('history-tool-yes');
    expect(root(app)).not.toBe(before);
    expect(exists(app,id)).toBe(false);
    expect(app.has('history-tool-confirm')).toBe(false);
    expect(app.has(field)).toBe(false);
  });
  it.each(TOOLS)('%s 未入力なら確認しない',async tool=>{
    const {app,id}=await setup('undo');
    const {field,initial}=await openTool(app,id,tool,false);
    expect(screen.getByTestId(field)).toHaveValue(initial);
    await undo(app);
    expect(exists(app,id)).toBe(false);
    expect(app.has('history-tool-confirm')).toBe(false);
  });
  it.each(TOOLS)('%s 一度入力して最初の値に戻したら確認しない',async tool=>{
    const {app,id}=await setup('undo');
    const {field,initial}=await openTool(app,id,tool,true);
    await typeInto(app,field,initial);
    await undo(app);
    expect(exists(app,id)).toBe(false);
    expect(app.has('history-tool-confirm')).toBe(false);
  });
  it.each(TOOLS)('%s 入力中でも対象が残るUndoは確認しない',async tool=>{
    const {app,id}=await setup('undo');
    await app.moveTo(1150);
    act(()=>app.store.getState().setActiveFeature(fid('b')));await app.flush();
    await runLabeledMenuCommand(app,'edit',COMMAND_ID.EditCreateAnchorHere);
    act(()=>app.store.getState().setActiveFeature(null));await app.flush();
    const {field}=await openTool(app,id,tool,true);
    const before=root(app);
    await undo(app);
    expect(root(app)).not.toBe(before);expect(exists(app,id)).toBe(true);
    expect(app.has('history-tool-confirm')).toBe(false);
    expect(screen.getByTestId(field)).toHaveValue('未保存の名前');
  });
  it.each(['knife','drill','reparent'] as const)('%s 種別だけを入力しても失う前に確認する',async tool=>{
    const {app,id}=await setup('undo');
    await openTool(app,id,tool,false);
    if(tool==='reparent')await app.click('reparent-parent-create');
    const field=tool==='reparent'?'reparent-parent-create-kind':'add-kind-label';
    await typeInto(app,field,'種別のみ');
    await undo(app);
    expect(exists(app,id)).toBe(true);
    expect(app.has('history-tool-confirm')).toBe(true);
    await app.click('history-tool-no');
    expect(screen.getByTestId(field)).toHaveValue('種別のみ');
  });
  it('所属変更で入力した直轄領の名前を、別の選択から戻すときのために保持している間も確認する',async()=>{
    const {app,id}=await setup('undo');
    await openTool(app,id,'reparent',true);
    await app.click('reparent-parent-none');
    expect(app.has('reparent-direct-domain-name')).toBe(false);
    await undo(app);
    expect(exists(app,id)).toBe(true);
    expect(app.has('history-tool-confirm')).toBe(true);
    await app.click('history-tool-no');
    await app.click('reparent-parent-existing');
    expect(screen.getByTestId('reparent-direct-domain-name')).toHaveValue('未保存の名前');
  });
  it.each(['knife','merge'] as const)('%s 確認でEscapeを押しても道具の入力は閉じない',async tool=>{
    const {app,id}=await setup('undo');
    const {field}=await openTool(app,id,tool,true);
    const before=root(app);
    await undo(app);
    act(()=>fireEvent.keyDown(screen.getByTestId('history-tool-confirm'),{key:'Escape'}));await app.flush();
    expect(app.has('history-tool-confirm')).toBe(false);
    expect(root(app)).toBe(before);
    expect(screen.getByTestId(field)).toHaveValue('未保存の名前');
  });
  it('確認の裏で入力が変わった古い承認では履歴を適用しない',async()=>{
    const {app,id}=await setup('undo');
    const {field}=await openTool(app,id,'merge',true);
    const before=root(app);
    await undo(app);
    // 既に始まった入力更新が確認を開いた後で届く経路の対照。
    await typeInto(app,field,'別の入力');
    await app.click('history-tool-yes');
    expect(root(app)).toBe(before);
    expect(screen.getByTestId(field)).toHaveValue('別の入力');
    await undo(app);await app.click('history-tool-yes');
    expect(exists(app,id)).toBe(false);
  });
  it('一覧の三対象の結合で一つ消えると欄が閉じる経路は確認する',async()=>{
    const {app,id}=await setup('undo');
    act(()=>app.store.getState().setFeatureMarks([id,fid('a'),fid('b')]));await app.flush();
    await app.click('tool-edit.merge');await app.click('merge-confirm');await app.click('merge-property-new');
    await typeInto(app,'merge-property-new-name','三件の名前');
    const before=root(app);
    await undo(app);expect(root(app)).toBe(before);
    expect(app.has('history-tool-confirm')).toBe(true);
    await app.click('history-tool-no');
    expect(screen.getByTestId('merge-property-new-name')).toHaveValue('三件の名前');
    await undo(app);await app.click('history-tool-yes');
    expect(exists(app,id)).toBe(false);
    expect(app.text('merge-target-count')).toBe('2');
    expect(app.has('merge-options-dialog')).toBe(false);
  });
  it('右サイドバーにも入力があって無くなるなら道具を先に聞き、右サイドバーで残すと道具の入力も残る',async()=>{
    const {app,id}=await setup('undo');
    act(()=>app.store.getState().setActiveFeature(id));await app.flush();
    await app.click('sidebar-tab-properties');
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel),{target:{value:'右の入力'}});
    await app.flush();
    // 結合の印から選ぶので右サイドバーの選択は同じ地物のまま。
    await app.click('tool-edit.merge');act(()=>app.store.getState().setFeatureMarks([id,fid('a')]));await app.flush();
    await app.click('merge-confirm');await app.click('merge-property-new');await typeInto(app,'merge-property-new-name','未保存の名前');
    const before=root(app);
    await undo(app);
    expect(app.has('history-tool-confirm')).toBe(true);expect(app.has('draft-discard-confirm')).toBe(false);
    await app.click('history-tool-yes');
    expect(app.has('draft-discard-confirm')).toBe(true);expect(root(app)).toBe(before);
    await app.click('draft-discard-confirm-cancel');
    expect(root(app)).toBe(before);
    expect(screen.getByTestId('merge-property-new-name')).toHaveValue('未保存の名前');
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('右の入力');
    await undo(app);await app.click('history-tool-yes');await app.click('draft-discard-confirm-confirm');
    expect(exists(app,id)).toBe(false);
    expect(app.has('history-tool-confirm')).toBe(false);
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(app.has('merge-options-dialog')).toBe(false);
  });
});
