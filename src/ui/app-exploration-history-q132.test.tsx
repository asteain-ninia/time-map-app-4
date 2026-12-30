// Q132: 実Appで探索台本の操作が本当に確定したか、全保存記録で確かめる。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { SPLIT_REJECT_TEXT } from '../domain/knife/messages';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { checkConsistency, serialize, type DomainProject } from '../domain/persistence';
import { getCalendar } from '../domain/time/calendar';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { featuresAt, recordedFeaturesAt, featureByIdAt } from './live-lookup';
import { EDIT_MODE } from './state/session';
import type { SessionStore } from './state/store';
import { STATUS_STRINGS } from './shell/strings';
import { COMMAND_LABEL_TEXT, RESULT_STRINGS } from './shell/command-result-strings';
const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store = actual.createSessionStore(options);
    captured.stores.push(store);
    return store;
  }};
});
afterEach(() => { cleanup(); vi.restoreAllMocks();  });
vi.setConfig({ testTimeout: 60_000 });
const root = (app: AppBench) => app.store.getState().domain;
const record = (app: AppBench) => structuredClone(serialize(root(app)));
const features = (app: AppBench) => featuresAt(root(app), app.store.getState().currentTime);
const count = (app: AppBench) => features(app).length;
async function open(tiles: readonly ReturnType<typeof leafTile>[] = []) {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
    ...buildEmptyProject(), histories: tiles.map(t => history(String(t.feature.id), [{ year: 1000, features: [t.feature], vertices: t.vertices }])),
  });
  await app.moveTo(1150);
  await edit(app);
  act(() => app.store.getState().setGlobalDepth(8));
  await app.flush();
  return app;
}
async function edit(app: AppBench) {
  if (app.store.getState().mode === EDIT_MODE.View) await app.click('mode-view');
}
async function view(app: AppBench) {
  if (app.store.getState().mode !== EDIT_MODE.View) await app.click('mode-view');
}
async function key(app: AppBench, k: 'z'|'y') {
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  await app.key(k, { ctrlKey: true, code: k === 'z' ? 'KeyZ' : 'KeyY' });
}
async function clickEnabled(app: AppBench,id:string) {
  await waitFor(() => expect(screen.getByTestId(id)).not.toBeDisabled());
  await app.click(id);
}
async function type(app:AppBench,id:string,value:string) {
  act(() => {fireEvent.change(screen.getByTestId(id),{target:{value}});}); await app.flush();
}
const points = (cx:number,cy:number,half:number) => [[cx-half,cy-half],[cx+half,cy-half],[cx+half,cy+half],[cx-half,cy+half]] as const;
async function add(app:AppBench,name:string,cx:number,cy:number,half:number,parent?:string) {
  await edit(app);
  if(app.text('app-active-tool')!=='add.area') await app.click('tool-add.area');
  expect(app.text('app-active-tool')).toBe('add.area');
  for (const [x,y] of points(cx,cy,half)) await app.tap('add-input-layer',x,y);
  expect(app.text('add-vertex-count')).toBe('4');
  await clickEnabled(app,'add-complete');
  await type(app,'add-name',name);
  if(parent!==undefined) await type(app,'add-parent',parent);
  await clickEnabled(app,'add-save');
  await waitFor(() => expect(app.has('add-property-form')).toBe(false));
  expect(app.has('conflict-modal-root')).toBe(false);
  const f=features(app).find(f=>f.attributes.name===name);
  expect(f).toBeDefined();
  return String(f!.id);
}
async function roundtrip(app:AppBench,before:ReturnType<typeof record>,label:string, tryViewRedo=false) {
  const after=record(app);
  expect(after).not.toEqual(before);
  expect(screen.getByTestId('statusbar-undo').getAttribute('title')).toContain(label);
  await edit(app);
  if(app.text('app-active-tool')!=='edit.select') await app.click('tool-edit.select');
  await key(app,'z');
  expect(record(app)).toEqual(before);
  expect(app.text('statusbar-result')).toContain(RESULT_STRINGS.undone(''));
  expect(app.text('statusbar-result')).toContain(label);
  expect(app.text('app-can-redo')).toBe('1');
  if(tryViewRedo) {
    await view(app);
    await app.click('menu-help');
    const diag=screen.getByTestId('menu-items-help').querySelector<HTMLElement>('[data-command="help.diagnostics"]');
    expect(diag).not.toBeNull();
    act(()=>fireEvent.click(diag!)); await app.flush();
    await app.click('diagnostics-panel-close');
    expect(app.text('app-can-redo')).toBe('1');
    await key(app,'y');
    expect(record(app)).toEqual(before); // 読むだけのままでは履歴操作は拒否される。
    expect(app.text('statusbar-result')).toContain(STATUS_STRINGS.historyViewOnly);
    expect(app.text('app-can-redo')).toBe('1');
    await edit(app);
    if(app.text('app-active-tool')!=='edit.select') await app.click('tool-edit.select');
  }
  await key(app,'y');
  expect(record(app)).toEqual(after);
  expect(app.text('statusbar-result')).toContain(RESULT_STRINGS.redone(''));
  expect(app.text('statusbar-result')).toContain(label);
  expect(checkConsistency(root(app),getCalendar('gregorian')).inconsistencies).toEqual([]);
}
/** 選択している地物をツールの対象にせず（B590）、地図で対象を押すところから始める。 */
async function pickUnselected(app:AppBench,tool:'edit.knife'|'edit.reparent') {
  if(app.text('app-active-tool')===tool) return;
  act(()=>app.store.getState().setActiveFeature(null)); await app.flush();
  await app.click(`tool-${tool}`);
}
async function split(app:AppBench,x:number,y:number,reach:number,name:string) {
  await edit(app); await pickUnselected(app,'edit.knife');
  await app.tap('knife-input-layer',x,y);
  await app.tap('knife-input-layer',x,y-reach);
  await app.tap('knife-input-layer',x,y+reach);
  await clickEnabled(app,'knife-confirm-cut');
  await waitFor(()=>expect(app.has('knife-confirm-inheritor')).toBe(true));
  await app.click('knife-choose-0');
  await clickEnabled(app,'knife-confirm-inheritor');
  await waitFor(()=>expect(app.has('add-name')).toBe(true));
  await type(app,'add-name',name);
  await clickEnabled(app,'add-save');
  await waitFor(()=>expect(app.has('add-property-form')).toBe(false));
  expect(app.has('conflict-modal-root')).toBe(false);
  expect(screen.getByTestId('knife-tool')).toHaveAttribute('data-flow','selecting-target');
}
it('nest-count / child-count: each first ordinary parent creates a direct-domain',async()=>{
  const app=await open();
  let parent:string|undefined; const counts:number[]=[];
  for (const [i,h] of [60,44,32,23,16].entries()) {
    const before=record(app),old=parent;
    parent=await add(app,'L'+i,0,0,h,parent);
    counts.push(count(app));
    expect(count(app)).toBe(2*i+1);
    if(old!==undefined) {
      expect(featureByIdAt(root(app),app.store.getState().currentTime,fid(old))?.kind).toBe('aggregate');
      expect(features(app).filter(f=>String(f.parentId)===old&&f.directDomain)).toHaveLength(1);
    }
    await roundtrip(app,before,COMMAND_LABEL_TEXT.add);
  }
  expect(counts).toEqual([1,3,5,7,9]);
});
it('nested split count, undo and redo after diagnostics and read-only mode',async()=>{
  const app=await open();
  let parent:string|undefined;
  for(const [i,h] of [60,44,32,23,16].entries()) parent=await add(app,'L'+i,0,0,h,parent);
  const before=record(app),n=count(app);
  await split(app,27,0,40,'middle piece');
  expect(count(app)).toBe(n+1);
  await roundtrip(app,before,COMMAND_LABEL_TEXT.split,true);
});
it('merge count and redo after diagnostics',async()=>{
  const a=leafTile('a',-40,-10,40,20),b=leafTile('b',0,-10,40,20,undefined,[a]);
  const app=await open([a,b]); const before=record(app);
  await app.click('tool-edit.merge');
  await app.tap('merge-input-layer',-20,0);await app.tap('merge-input-layer',20,0);
  expect(app.text('merge-target-count')).toBe('2');
  await clickEnabled(app,'merge-confirm');await clickEnabled(app,'merge-options-confirm');
  await waitFor(()=>expect(app.has('merge-options-dialog')).toBe(false));
  expect(count(app)).toBe(1);
  await roundtrip(app,before,COMMAND_LABEL_TEXT.merge,true);
});
it('undo burst: one add has one inverse; four undo operations undo four edits',async()=>{
  const app=await open(); const states=[record(app)];
  for(const [i,x] of [-90,-30,30,90].entries()) {
    await add(app,'F'+i,x,0,15);
    states.push(record(app));
  }
  await edit(app);if(app.text('app-active-tool')!=='edit.select') await app.click('tool-edit.select');
  for(let i=3;i>=0;i--) {
    await key(app,'z');expect(record(app)).toEqual(states[i]);expect(count(app)).toBe(i);
  }
  for(let i=1;i<=4;i++) {
    await key(app,'y');expect(record(app)).toEqual(states[i]);expect(count(app)).toBe(i);
  }
});
it('vertex drag miss creates no history; undo after miss is previous add, actual dragged vertex roundtrips',async()=>{
  const app=await open();
  await add(app,'A',-90,0,15); await add(app,'B',0,0,25); const beforeThird=record(app);
  const id=await add(app,'C',90,0,25);const beforeMove=record(app);
  await app.click('tool-edit.vertex');
  await app.tap('map-input-layer',0,60);
  expect(app.text('app-active-vertex')).toBe('');
  await app.drag([0,60],[12,65]);
  expect(record(app)).toEqual(beforeMove);
  await key(app,'z'); expect(record(app)).toEqual(beforeThird); expect(count(app)).toBe(2);
  await key(app,'y');expect(record(app)).toEqual(beforeMove);
  if(app.text('app-active-tool')!=='edit.select') await app.click('tool-edit.select');
  await app.tap('map-input-layer',90,0);
  expect(app.text('app-active-feature')).toBe(id);
  await app.click('tool-edit.vertex');
  await app.tap('map-input-layer',65,25);
  expect(app.text('app-active-vertex-owner')).toBe(id);
  await app.drag([65,25],[70,20]);
  expect(count(app)).toBe(3);
  await roundtrip(app,beforeMove,COMMAND_LABEL_TEXT.vertexMove);
});
async function chooseReparent(app:AppBench,child:readonly [number,number],parent:readonly [number,number]) {
  await edit(app); await pickUnselected(app,'edit.reparent');
  await app.tap('reparent-input-layer',...child);
  await app.tap('reparent-input-layer',...parent);
  await clickEnabled(app,'reparent-confirm');
  await waitFor(()=>expect(app.has('reparent-options-dialog')).toBe(true));
}
function checkSource(app:AppBench,p:string,records:number){
  const time=app.store.getState().currentTime;
  const all=recordedFeaturesAt(root(app),time);
  expect(all).toHaveLength(records);
  const children=all.filter(f=>f.parentId===fid(p));
  expect(children).toHaveLength(1);
  const d=children[0]!;
  expect(d.directDomain).toBe(true);
  if(d.kind!=='leaf') throw Error('direct domain');
  expect(featureByIdAt(root(app),time,fid(p))).toMatchObject({kind:'leaf',shape:d.shape});
  expect(count(app)).toBe(records-1);
}
it('reparent a child between independent subtrees: actual parent change, direct-domain fate and history',async()=>{
  const app=await open();
  const p=await add(app,'P',-60,0,30);
  const q=await add(app,'Q',60,0,30);
  const c=await add(app,'C',-60,0,12,p);
  const before=record(app),n=count(app);
  expect(n).toBe(4);
  await chooseReparent(app,[-60,0],[60,0]);
  await waitFor(()=>expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
  await app.click('reparent-options-confirm');
  await waitFor(()=>expect(app.has('reparent-options-dialog')).toBe(false));
  expect(app.has('conflict-modal-root')).toBe(false);
  checkSource(app,p,n+1);
  expect(features(app).filter(f=>String(f.parentId)===q&&f.directDomain)).toHaveLength(1);
  expect(featureByIdAt(root(app),app.store.getState().currentTime,fid(c))?.parentId).toBe(fid(q));
  await roundtrip(app,before,COMMAND_LABEL_TEXT.affiliation,true);
});
it('canceled reparent: no edit history frame; a blind undo removes the previous add',async()=>{
  const app=await open();
  const p=await add(app,'P',-60,0,30);
  await add(app,'Q',60,0,30);
  const beforeChild=record(app);
  await add(app,'C',-60,0,12,p);
  const before=record(app);
  await chooseReparent(app,[-60,0],[60,0]);
  await app.click('reparent-options-cancel');
  expect(record(app)).toEqual(before);
  expect(screen.getByTestId('statusbar-undo').getAttribute('title')).toContain(COMMAND_LABEL_TEXT.add);
  await app.click('tool-edit.select');
  await key(app,'z');expect(record(app)).toEqual(beforeChild);
  await key(app,'y');expect(record(app)).toEqual(before);
});
it('knife nonpiercing rejection then reset and a true piercing cut', async()=>{
  const app=await open([leafTile('a',-30,-30,60,60)]); const before=record(app);
  await app.click('tool-edit.knife');
  await app.tap('knife-input-layer',0,0);
  await app.tap('knife-input-layer',-40,-40);
  await app.tap('knife-input-layer',40,-40);
  await clickEnabled(app,'knife-confirm-cut');
  await waitFor(()=>expect(app.text('knife-message')).toBe(SPLIT_REJECT_TEXT.doesNotPierce));
  expect(app.has('knife-confirm-inheritor')).toBe(false);
  expect(record(app)).toEqual(before);
  await app.click('knife-cancel');
  expect(app.has('knife-tool')).toBe(false);
  await app.click('tool-edit.knife');
  expect(screen.getByTestId('knife-tool')).toHaveAttribute('data-flow','selecting-target');
  expect(app.text('knife-point-count')).toBe('0');
  await split(app,0,0,40,'half');
  expect(count(app)).toBe(2);
  await roundtrip(app,before,COMMAND_LABEL_TEXT.split);
});
it('old r2 knife sequence appends points after a non-piercing refusal rather than starting a fresh cut',async()=>{
  const app=await open([leafTile('a',-30,-30,60,60)]);
  const before=record(app);
  await app.click('tool-edit.knife');
  await app.tap('knife-input-layer',0,0);
  for(const [x,y] of [[-40,-40],[40,-40]] as const) await app.tap('knife-input-layer',x,y);
  await clickEnabled(app,'knife-confirm-cut');
  await waitFor(()=>expect(app.text('knife-message')).toBe(SPLIT_REJECT_TEXT.doesNotPierce));
  const rejectedFlow=screen.getByTestId('knife-tool').getAttribute('data-flow');
  const rejectedPoints=app.text('knife-point-count');
  expect(rejectedFlow).toBe('drawing-cut');
  expect(rejectedPoints).toBe('2');
  // 元の台本は、確定の拒否を見ても残った下書きを消さずに次の3クリックへ進む。
  for(const [x,y] of [[0,0],[0,40],[0,-40]] as const) await app.tap('knife-input-layer',x,y);
  const appendedPoints=app.text('knife-point-count');
  expect(appendedPoints).toBe('5');
  await clickEnabled(app,'knife-confirm-cut');
  await waitFor(()=>expect(app.text('knife-message')).toBe(SPLIT_REJECT_TEXT.selfIntersectingCut));
  expect(app.has('knife-confirm-inheritor')).toBe(false);
  expect(record(app)).toEqual(before);
});
it('first outside child after split makes one additional direct domain, further child does not',async()=>{
  const app=await open();
  const base=await add(app,'base',0,0,30);
  await split(app,0,0,45,'half');
  expect(count(app)).toBe(2);
  const before=record(app);
  await add(app,'child',-75,50,12,base);
  expect(count(app)).toBe(4);
  expect(features(app).filter(f=>String(f.parentId)===base&&f.directDomain)).toHaveLength(1);
  await roundtrip(app,before,COMMAND_LABEL_TEXT.add);
  const nextBefore=record(app);
  await add(app,'child2',75,50,12,base);
  expect(count(app)).toBe(5);
  expect(features(app).filter(f=>String(f.parentId)===base&&f.directDomain)).toHaveLength(1);
  await roundtrip(app,nextBefore,COMMAND_LABEL_TEXT.add);
});
it('reparent to an already aggregate receiver preserves records and displays the source as one area',async()=>{
  const app=await open();
  const p=await add(app,'P',-60,0,30);
  const q=await add(app,'Q',60,0,30);
  const c=await add(app,'C',-60,0,12,p);
  await add(app,'D',60,0,12,q);
  const before=record(app),n=count(app);
  expect(n).toBe(6);
  // 受け手の直轄領から、集約地物 Q を板で明示的に選ぶ。
  await chooseReparent(app,[-60,0],[80,0]);
  await app.click('reparent-parent-open-list');
  if(!app.has('reparent-parent-existing-pick-item-'+q))throw Error('receiver missing');
  await app.click('reparent-parent-existing-pick-item-'+q);
  await clickEnabled(app,'reparent-options-confirm');
  await waitFor(()=>expect(app.has('reparent-options-dialog')).toBe(false));
  expect(app.has('conflict-modal-root')).toBe(false);
  checkSource(app,p,n);
  expect(featureByIdAt(root(app),app.store.getState().currentTime,fid(c))?.parentId).toBe(fid(q));
  await roundtrip(app,before,COMMAND_LABEL_TEXT.affiliation);
});
it('reparent options are initially pending; canceling at that point undoes nothing',async()=>{
  const app=await open();
  const p=await add(app,'P',-60,0,30);
  await add(app,'Q',60,0,30);
  const beforeChild=record(app);
  await add(app,'C',-60,0,12,p);
  const before=record(app);
  await app.click('tool-edit.reparent');
  await app.tap('reparent-input-layer',-60,0);
  await app.tap('reparent-input-layer',60,0);
  // 旧台本は板の出現直後に isEnabled を1度読み、無効なら取り消していた。
  act(()=>fireEvent.click(screen.getByTestId('reparent-confirm')));
  expect(screen.getByTestId('reparent-options-dialog')).toBeInTheDocument();
  expect(screen.getByTestId('reparent-options-confirm')).toBeDisabled();
  act(()=>fireEvent.click(screen.getByTestId('reparent-options-cancel')));
  await app.flush();
  expect(record(app)).toEqual(before);
  expect(screen.getByTestId('statusbar-undo').getAttribute('title')).toContain(COMMAND_LABEL_TEXT.add);
  await app.click('tool-edit.select');
  await key(app,'z');
  expect(record(app)).toEqual(beforeChild);
});
it('r3 named line + point + area: default last row is the area; hit miss and true move distinguish history',async()=>{
  const app=await open();
  await app.click('tool-add.line');
  for(const [x,y] of [[-45,0],[-20,5],[20,-5],[45,0]] as const) await app.tap('add-input-layer',x,y);
  await clickEnabled(app,'add-complete');
  await type(app,'add-name','zigzag-line');
  await clickEnabled(app,'add-save');
  await waitFor(()=>expect(app.has('add-property-form')).toBe(false));
  await app.click('tool-add.point');
  await app.tap('add-input-layer',80,50);
  if(app.has('add-complete')) await clickEnabled(app,'add-complete');
  await type(app,'add-name','lone-point');
  await clickEnabled(app,'add-save');
  await waitFor(()=>expect(app.has('add-property-form')).toBe(false));
  const area=await add(app,'edit-target',0,0,32);
  expect(count(app)).toBe(3);
  const before=record(app);
  await view(app);
  await app.click('sidebar-tab-list');
  await app.click('list-mode-current');
  const rows=screen.getAllByTestId(/^feature-list-item-/);
  const last=rows.at(-1)!;
  act(()=>fireEvent.click(last));await app.flush();
  // 通常のこの材料では旧台本でも最後の行は面だった。実際の Windows のクリック欠落までは未再現。
  expect(app.text('app-active-feature')).toBe(area);
  await edit(app); await app.click('tool-edit.vertex');
  await app.tap('map-input-layer',-32,32);
  expect(app.text('app-active-vertex-owner')).toBe(area);
  await app.drag([-32,32],[-22,22]);
  await roundtrip(app,before,COMMAND_LABEL_TEXT.vertexMove);
});
