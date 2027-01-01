import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench, clickWhenEnabled, typeInto, runLabeledMenuCommand } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { featuresAt } from './live-lookup';
import { checkConsistency, serialize } from '../domain/persistence';
import { buildTmap } from '../shell/io/tmap';
import { loadTmapBytes } from '../shell/io/load';
import type { SaveRequest, SaveResponse } from '../shell/ipc/contract';
import { COMMAND_ID } from './shell/commands';
import { EDIT_MODE } from './state/session';
import { CAL } from '../domain/persistence/fixtures';
import { FEATURE_KIND } from '../domain/feature';
import { Canvas2DMapRenderer } from '../render/canvas2d-renderer';
import type { RenderBatch, PolygonShapePrimitive } from '../render/map-renderer';
vi.mock('./state/store',async load=>(await import('./fixtures-store-capture')).captureStores(await load()));
let stopFrames: (()=>void)|undefined;
afterEach(()=>{cleanup();stopFrames?.();stopFrames=undefined;vi.restoreAllMocks();});
function frames(){
  const pending=new Map<number,FrameRequestCallback>();let count=0,timestamp=performance.now(),timer: ReturnType<typeof setTimeout>|undefined;
  const schedule=()=>{if(timer!==undefined)return;timer=setTimeout(()=>{timer=undefined;timestamp=Math.max(timestamp+17,performance.now());for(const id of [...pending.keys()]){const cb=pending.get(id);pending.delete(id);cb?.(timestamp);}if(pending.size>0)schedule();},0);};
  vi.spyOn(globalThis,'requestAnimationFrame').mockImplementation(cb=>{const id=++count;pending.set(id,cb);schedule();return id;});
  vi.spyOn(globalThis,'cancelAnimationFrame').mockImplementation(id=>{pending.delete(id);if(!pending.size&&timer!==undefined){clearTimeout(timer);timer=undefined;}});
  return ()=>{if(timer!==undefined)clearTimeout(timer);pending.clear();};
}
const fs=(app:AppBench)=>featuresAt(app.store.getState().domain,app.store.getState().currentTime);
async function add(app:AppBench,name:string,cx:number){
  if(app.text('app-active-tool')!=='add.area')await app.click('tool-add.area');
  for(const [lon,lat] of [[cx-5,-5],[cx+5,-5],[cx+5,5],[cx-5,5]])await app.tap('add-input-layer',lon!,lat!);
  expect(app.text('add-vertex-count')).toBe('4');
  await clickWhenEnabled(app,'add-complete');await typeInto(app,'add-name',name);await clickWhenEnabled(app,'add-save');
  await waitFor(()=>expect(app.has('add-property-form')).toBe(false));
  return fs(app).find(f=>f.attributes.name===name)!.id;
}
it.each([false,true])('UIで作った所属：全体の深さ1と個別の深さ0で描画される親子の前後（追加順反転=%s）',async(reverse)=>{
  stopFrames=frames();
  let last:RenderBatch|undefined;
  const draw=Canvas2DMapRenderer.prototype.drawBatch;
  vi.spyOn(Canvas2DMapRenderer.prototype,'drawBatch').mockImplementation(function(this:Canvas2DMapRenderer,batch){last=batch;draw.call(this,batch);});
  const saved: { bytes?: Uint8Array } = {};
  const path = '/tmp/fr113.gimoza';
  const app=await mountApp(latestStore,buildEmptyProject(),({api})=>{
    const save=async(request:SaveRequest):Promise<SaveResponse>=>{
      saved.bytes=buildTmap(request);
      return {ok:true,path};
    };
    Object.assign(api,{save,saveAs:save});
  });await app.moveTo(1150);await app.click('mode-view');
  const [first,second]=reverse? [await add(app,'B',12),await add(app,'A',-12)] : [await add(app,'A',-12),await add(app,'B',12)];
  const [a,b]=reverse?[second,first]:[first,second];
  await app.click('tool-edit.select');
  await app.click('ledger-mark-'+a);await app.click('ledger-mark-'+b);
  await app.click('tool-edit.reparent');await app.click('reparent-confirm');
  await app.click('reparent-parent-create');await typeInto(app,'reparent-parent-create-name','P');
  await clickWhenEnabled(app,'reparent-options-confirm');
  await waitFor(()=>expect(app.has('reparent-options-dialog')).toBe(false));
  const p=fs(app).find(f=>f.attributes.name==='P')!;
  expect(p.kind).toBe(FEATURE_KIND.Aggregate);
  expect(fs(app).filter(f=>f.kind===FEATURE_KIND.Leaf).map(f=>f.parentId)).toEqual([p.id,p.id]);
  expect(checkConsistency(app.store.getState().domain,CAL).inconsistencies).toEqual([]);
  expect(app.store.getState().domain.histories.map(h=>h.featureId)).toEqual([first,second,p.id]);
  if(reverse){
    // 逆順の見本は実アプリから保存し、ZIPを解いて開き直した記録でも同じことを確かめる。
    const before=app.store.getState().domain;
    await runLabeledMenuCommand(app,'file',COMMAND_ID.FileSaveAs);
    await waitFor(()=>expect(saved.bytes).toBeDefined());
    await waitFor(()=>expect(app.store.getState().projectDirty).toBe(false));
    const loaded=loadTmapBytes(path,saved.bytes!);
    expect(loaded.ok).toBe(true);
    if(!loaded.ok)throw new Error('ZIP load failed');
    expect(loaded.manifest.histories).toEqual(serialize(before).histories);
    app.api.next=async()=>loaded;
    await runLabeledMenuCommand(app,'file',COMMAND_ID.FileOpen);
    await waitFor(()=>expect(app.store.getState().domain).not.toBe(before));
    expect(app.has('repair-dialog')).toBe(false);
    expect(app.store.getState().domain.histories.map(h=>h.featureId)).toEqual([first,second,p.id]);
    await app.moveTo(1150);
    if(app.store.getState().mode===EDIT_MODE.View)await app.click('mode-view');
  }
  await app.click('tool-edit.select');await app.click('option-depth-button');
  act(()=>fireEvent.change(screen.getByTestId('global-depth-slider'),{target:{value:'1'}}));await app.flush();
  await app.click('option-depth-button');
  const hook=(window as unknown as {__E2E__:{getDrawnFeatureFills():Record<string,string>}}).__E2E__;
  await app.tap('map-input-layer',0,30);
  expect(app.store.getState().selection.activeFeature).toBeNull();
  expect(Object.keys(hook.getDrawnFeatureFills())).toEqual([first,second]);
  await app.tap('map-input-layer',-12,0);expect(app.store.getState().selection.activeFeature).toBe(a);
  await app.click('option-depth-button');await app.click('depth-focus-apply');
  act(()=>fireEvent.change(screen.getByTestId('depth-focus-depth'),{target:{value:'0'}}));await app.flush();
  expect(app.store.getState().displayControl).toMatchObject({globalDepth:1,focus:{originId:a,depth:0}});
  const order=Object.keys(hook.getDrawnFeatureFills());
  function shapes(){
    return last?.primitives.filter((x):x is PolygonShapePrimitive=>x.kind==='shape').map(x=>({fill:x.fill,range:x.pieces.map(piece=>[Math.min(...piece[0]!.map(q=>q.lon)),Math.max(...piece[0]!.map(q=>q.lon))]).sort((l,r)=>l[0]!-r[0]!)}));
  }
  await waitFor(()=>expect(shapes()?.map(shape=>shape.range)).toEqual([[[-17,-7],[7,17]],[[7,17]],[[-17,-7]]]));
  await app.click('option-depth-button');
  await app.tap('map-input-layer',12,0);
  expect(order).toEqual([p.id,b,a]);
  expect(app.store.getState().selection.activeFeature).toBe(b);
  // 選択だけを解いても個別の深さは残る。選択による前面化に頼らず親より下位を上にする。
  await app.tap('map-input-layer',0,30);
  expect(app.store.getState().selection.activeFeature).toBeNull();
  expect(app.store.getState().displayControl.focus.originId).toBe(a);
  expect(Object.keys(hook.getDrawnFeatureFills())).toEqual([p.id,b]);
  await waitFor(()=>expect(shapes()?.map(shape=>shape.range)).toEqual([[[-17,-7],[7,17]],[[7,17]]]));
  await app.tap('map-input-layer',12,0);
  expect(app.store.getState().selection.activeFeature).toBe(b);
  // 通常の階層表示へ戻す。上位は枠だけで、Bの場所を押せば下位が選べる。
  await app.click('option-depth-button');await app.click('depth-focus-clear');await app.flush();
  await app.click('option-depth-button');
  await app.tap('map-input-layer',12,0);expect(app.store.getState().selection.activeFeature).toBe(b);
  expect(hook.getDrawnFeatureFills()[p.id]).toBe('rgba(0, 0, 0, 0)');
  // 全体の深さ0で選択が無ければ、上位領域だけが塗られる（B128）。
  await app.tap('map-input-layer',0,30);
  await app.click('option-depth-button');
  act(()=>fireEvent.change(screen.getByTestId('global-depth-slider'),{target:{value:'0'}}));await app.flush();
  await app.click('option-depth-button');
  expect(Object.keys(hook.getDrawnFeatureFills())).toEqual([p.id]);
  await app.tap('map-input-layer',12,0);expect(app.store.getState().selection.activeFeature).toBe(p.id);
},60000);
