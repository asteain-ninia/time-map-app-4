import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { withAutoColorEnabled } from '../domain/attributes';
import { history, leafTile, fid } from '../domain/deletion/fixtures';
import { referencedVertexIds } from '../domain/feature';
import { getCalendar } from '../domain/time/calendar';
import { checkConsistency, serialize, type DomainProject } from '../domain/persistence';
import { worldAreaDeg2 } from '../domain/world-ring/world-ring';
import { sameWorldLand, worldOverlapDeg2 } from '../domain/world-ring/world-land';
import { buildTmap } from '../shell/io/tmap';
import { loadTmapBytes } from '../shell/io/load';
import type { SaveRequest,SaveResponse } from '../shell/ipc/contract';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, historyKey,runLabeledMenuCommand } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { Y } from './fixtures-vanish-shape';
import { landAt } from './fixtures-world-circling';
import { featureByIdAt, verticesAt } from './live-lookup';
import { LONGITUDE_SHIFT_TEXT } from './map/strings';
import { COMMAND_ID } from './shell/commands';

vi.mock('./state/store',async load=>(await import('./fixtures-store-capture')).captureStores(await load()));
afterEach(()=>{cleanup();vi.restoreAllMocks();});
const CAL=getCalendar('gregorian'),YEAR=1100;
function material(shift:number):DomainProject{
  const a0=leafTile('A',shift,0,24,30),a1=leafTile('A',shift,0,30,30);
  const c=leafTile('C',shift-12,0,12,30,undefined,[a1]);
  const named=(t:typeof a0,name:string)=>withName({...t.feature,color:withAutoColorEnabled(t.feature.color,false)},name);
  return {...buildEmptyProject(),histories:[
    history('A',[{year:1000,features:[named(a0,'旧名')],vertices:a0.vertices},{year:1100,features:[named(a1,'今名')],vertices:a1.vertices},{year:1500,features:[named(a1,'未来名')],vertices:a1.vertices}]),
    history('C',[{year:1000,features:[named(c,'西隣')],vertices:c.vertices}]),
  ]};
}
function shared(root:DomainProject){
  const a=featureByIdAt(root,Y(YEAR),fid('A'))!,c=featureByIdAt(root,Y(YEAR),fid('C'))!;
  const ids=new Set(referencedVertexIds(c)),v=verticesAt(root,Y(YEAR)).byId;
  return referencedVertexIds(a).filter(id=>ids.has(id)).map(id=>({id,point:v.get(id)?.coordinate})).sort((a,b)=>String(a.id).localeCompare(b.id));
}
const land=(r:DomainProject,id:string)=>landAt(r,id,YEAR)!;
const current=(r:DomainProject)=>r.histories.find(h=>h.featureId===fid('A'))!.series.entries.find(e=>e.start.year===YEAR)!;
for(const shift of [0,170]) for(const op of ['one','both','name','detached-and-moved'] as const) it('B1338 '+op+' after detach, older copy shift '+shift,async()=>{
  const bytes:Uint8Array[]=[];const path='/tmp/b1338.gimoza';
  const app=await mountApp(latestStore,material(shift),({api})=>{
    const save=async(req:SaveRequest):Promise<SaveResponse>=>{bytes.push(buildTmap(req));return{ok:true,path};};Object.assign(api,{save,saveAs:save});
  });
  const root=()=>app.store.getState().domain;
  await app.moveTo(YEAR);await app.click('mode-view');
  if(shift){act(()=>fireEvent.click(screen.getByRole('button',{name:LONGITUDE_SHIFT_TEXT.presetPacific})));await app.flush();}
  act(()=>app.store.getState().setActiveFeature(fid('A')));await app.flush();
  await app.click('tool-edit.vertex');
  expect(shared(root())).toHaveLength(2);
  const detach=async(lat:number)=>{
    await app.rightClick('map-input-layer',shift,lat);
    act(()=>fireEvent.click(screen.getByTestId('context-menu').querySelector('[data-item-kind="unshare"]')!));await app.flush();
  };
  await detach(30);
  if(op==='both')await detach(0);
  const detached=root(),beforeShared=shared(detached);
  expect(beforeShared).toHaveLength(op==='both'?0:1);
  const owned=(r:DomainProject,lat:number)=>{
    const a=featureByIdAt(r,Y(YEAR),fid('A'))!,vs=verticesAt(r,Y(YEAR)).byId;
    return referencedVertexIds(a).find(id=>{const c=vs.get(id)?.coordinate;return c?.lat===lat&&c.lon===shift;});
  };
  const carryIds=[owned(detached,0),owned(detached,30)];
  expect(carryIds.every(id=>id!==undefined)).toBe(true);
  if(op==='detached-and-moved'){
    act(()=>app.store.getState().setSnapSettings({enabled:false}));await app.flush();
    await app.drag([shift,30],[shift+2,30]);
    expect(root()).not.toBe(detached);
    expect(owned(root(),30)).toBeUndefined();
  }
  const before=root();
  const priorEntries=before.histories.find(h=>h.featureId===fid('A'))!.series.entries.filter(e=>e.start.year!==YEAR);
  await app.click('tool-edit.select');
  act(()=>app.store.getState().setActiveFeature(fid('A')));await app.flush();
  await app.click('anchor-edit-open-'+current(before).anchor.id);
  const option=op==='name'?'anchor-edit-name-older':'anchor-edit-shape-older';
  expect(screen.getByTestId(option)).toBeEnabled();
  await app.click(option);await app.click('anchor-edit-confirm');
  expect(app.has('conflict-dialog')).toBe(false);
  const after=root(),afterShared=shared(after);
  if(op==='detached-and-moved'){
    // 直す範囲外: 現行と同じ、写した位置では共有に戻る。
    expect(afterShared).toHaveLength(2);
  }else{
    expect(afterShared).toEqual(beforeShared);
    expect([owned(after,0),owned(after,30)]).toEqual(carryIds);
  }
  if(op==='name'){
    expect(sameWorldLand(land(after,'A'),land(before,'A'))).toBe(true);
    expect(referencedVertexIds(featureByIdAt(after,Y(YEAR),fid('A'))!)).toEqual(referencedVertexIds(featureByIdAt(before,Y(YEAR),fid('A'))!));
  }else{
    expect(worldAreaDeg2(land(after,'A'))).toBeCloseTo(24*30,7);
    expect(sameWorldLand(land(after,'A'),landAt(before,'A',1000)!)).toBe(true);
  }
  expect(after.histories.find(h=>h.featureId===fid('A'))!.series.entries.filter(e=>e.start.year!==YEAR)).toEqual(priorEntries);
  expect(worldOverlapDeg2(land(after,'A'),land(after,'C'))).toBe(0);
  expect(after.histories.find(h=>h.featureId===fid('C'))).toEqual(before.histories.find(h=>h.featureId===fid('C')));
  expect(featureByIdAt(after,Y(YEAR),fid('A'))?.attributes.name).toBe(op==='name'?'旧名':'今名');
  expect(checkConsistency(after,CAL).inconsistencies).toEqual([]);
  expect(after.snapMarks??[]).toEqual(before.snapMarks??[]);
  await historyKey(app,'z');expect(serialize(root())).toEqual(serialize(before));
  await historyKey(app,'y');expect(serialize(root())).toEqual(serialize(after));
  await app.click('tool-edit.select');await runLabeledMenuCommand(app,'file',COMMAND_ID.FileSaveAs);
  await waitFor(()=>expect(bytes).toHaveLength(1));
  const z=loadTmapBytes(path,bytes[0]!);if(!z.ok)throw Error(z.reason);
  expect(z.manifest.histories).toEqual(serialize(after).histories);
  const prev=root();app.api.next=async()=>z;await runLabeledMenuCommand(app,'file',COMMAND_ID.FileOpen);
  await waitFor(()=>expect(root()).not.toBe(prev));expect(app.has('repair-dialog')).toBe(false);
  expect(serialize(root())).toEqual(z.manifest);
  expect(shared(root())).toEqual(afterShared);
});
