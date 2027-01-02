import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../domain/attributes';
import { createCoordinate } from '../domain/coordinate';
import { createLineFeature } from '../domain/feature';
import { asFeatureId, asVertexId } from '../domain/ids';
import { createVertex } from '../domain/vertex';
import { history } from '../domain/deletion/fixtures';
import { checkConsistency, type DomainProject } from '../domain/persistence';
import { CAL } from '../domain/persistence/fixtures';
import { Canvas2DMapRenderer } from '../render/canvas2d-renderer';
import { DEFAULT_EDIT_HANDLE_STYLE } from '../render/edit-handles-layer';
import type { HandlePrimitive, RenderBatch } from '../render/map-renderer';
import { DEFAULT_APP_PREFS } from '../shell/ipc/contract';
import { buildEmptyProject } from './file-ops/save-context';
import { clientOf, mountApp, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';

vi.mock('./state/store',async load=>(await import('./fixtures-store-capture')).captureStores(await load()));
let stopFrames: (()=>void)|undefined;
afterEach(()=>{cleanup();stopFrames?.();stopFrames=undefined;vi.restoreAllMocks();});


const id=asFeatureId('line');
const WEST=[-100,-90,-80,-70,-60,-50];
const CENTRE=[-6,-3,0,3,6];
function project():DomainProject {
  const vertices=[...WEST,...CENTRE].map((lon,i)=>createVertex(asVertexId('v'+String(i)),createCoordinate(lon,0)));
  const line=createLineFeature(id,createBasicAttributes('道',0,1000),
    pointLineColorOf(createColorInfo(true,'#112233','#445566','#778899')),vertices.map(v=>v.id));
  const empty=buildEmptyProject();
  return {...empty,histories:[history('line',[{year:1000,features:[line],vertices}])],
    uiSettings:{...empty.uiSettings!,project:{...empty.uiSettings!.project,zoomMin:2,zoomMax:40}}};
}
// Appと実描画器はそのまま使い、jsdomの描画フレーム時刻だけ単調に進める。
function installFrames():()=>void {
  const pending=new Map<number,FrameRequestCallback>();
  let handle=0, timestamp=performance.now();
  let timer:ReturnType<typeof setTimeout>|undefined;
  const schedule=():void=>{
    if(timer!==undefined)return;
    timer=setTimeout(()=>{
      timer=undefined;
      timestamp=Math.max(timestamp+17,performance.now());
      for(const id of [...pending.keys()]){
        const callback=pending.get(id);pending.delete(id);callback?.(timestamp);
      }
      if(pending.size>0)schedule();
    },0);
  };
  vi.spyOn(globalThis,'requestAnimationFrame').mockImplementation(callback=>{
    const id=++handle;pending.set(id,callback);schedule();return id;
  });
  vi.spyOn(globalThis,'cancelAnimationFrame').mockImplementation(id=>{
    pending.delete(id);
    if(pending.size===0&&timer!==undefined){clearTimeout(timer);timer=undefined;}
  });
  return ()=>{if(timer!==undefined)clearTimeout(timer);timer=undefined;pending.clear();};
}
function observe(){
  let last:{batch:RenderBatch;zoom:number;centre:number}|null=null;
  const draw=Canvas2DMapRenderer.prototype.drawBatch;
  vi.spyOn(Canvas2DMapRenderer.prototype,'drawBatch').mockImplementation(function(this:Canvas2DMapRenderer,batch){
    const c=this.getCamera();last={batch,zoom:c.zoom,centre:c.centerLon};draw.call(this,batch);
  });
  return {
    frame:()=>last,
    handles:()=>last?.batch.primitives.filter((p):p is HandlePrimitive=>p.kind==='handle'&&p.handleKind==='vertex')??[],
  };
}
async function setup(cap:number){
  stopFrames=installFrames();
  const observation=observe();
  const world=project();expect(checkConsistency(world,CAL).inconsistencies).toEqual([]);
  const app=await mountApp(latestStore,world,bench=>{
    Object.assign(bench.api,{readAppPrefs:async()=>({...DEFAULT_APP_PREFS,vertexMarkerCap:cap})});
  });
  await app.moveTo(1100);await app.click('mode-view');await app.click('tool-edit.vertex');
  await app.tap('map-input-layer',-30,0);
  expect(app.store.getState().selection.activeFeature).toBe(id);
  expect(app.store.getState().appSettings.vertexMarkerCap).toBe(cap);
  return {app,observation};
}
async function selectWest(app:AppBench){
  await app.drag([-110,-15],[-45,15]);
  expect([...app.store.getState().selection.vertexIds].map(String).sort()).toEqual(['v0','v1','v2','v3','v4','v5']);
  expect(app.store.getState().selection.activeFeature).toBe(id);
}
async function zoomCentre(app:AppBench){
  const layer=screen.getByTestId('map-input-layer');
  for(let i=0;i<16&&Number(layer.dataset.zoom)<12;i++)await app.click('map-zoom-in');
  expect(Number(layer.dataset.zoom)).toBeGreaterThanOrEqual(12);
  expect(Number(layer.dataset.panX)).toBe(0);
}
const lons=(ps:readonly HandlePrimitive[])=>[...new Set(ps.map(p=>p.at.lon))].sort((a,b)=>a-b);
const visible=(ps:readonly HandlePrimitive[])=>ps.filter(p=>CENTRE.includes(p.at.lon));
const capNotice=(app:AppBench)=>app.text('option-bar-next-step');
describe('B1330 表示中の頂点数と上限の案内',()=>{
  it.each([10,5])('%i個の上限：画面外で選んだ6点は視野内5点を消さない',async cap=>{
    const {app,observation}=await setup(cap);
    await selectWest(app);
    await waitFor(()=>expect(capNotice(app)).toContain(`上限（${cap}）`));
    await zoomCentre(app);
    await waitFor(()=>expect(observation.frame()?.zoom).toBeGreaterThanOrEqual(12));
    // 画面外の 6 点は選択状態のままにする。実際の描画処理へ渡される 5 個の頂点ハンドルを確認する。
    expect(app.store.getState().selection.vertexIds.size).toBe(6);
    expect(observation.frame()?.centre).toBe(0);
    expect(lons(observation.handles().filter(h=>h.ring!==undefined))).toEqual(WEST);
    expect.soft(lons(visible(observation.handles()))).toEqual(CENTRE);
    expect(capNotice(app)).not.toContain(`上限（${cap}）`);
  });
  it('上限4では画面内5点をまとめて省き、案内にも画面内の5点だけを数える',async()=>{
    const {app,observation}=await setup(4);
    await selectWest(app);await zoomCentre(app);
    await waitFor(()=>expect(observation.frame()?.zoom).toBeGreaterThanOrEqual(12));
    expect(lons(visible(observation.handles()))).toEqual([]);
    expect(capNotice(app)).toContain('頂点が 5 あり、上限（4）');
    expect(app.store.getState().selection.vertexIds.size).toBe(6);
  });
  it('上限0でも実際の頂点ドラッグ中は動かした点の輪が出る',async()=>{
    const {app,observation}=await setup(0);
    const layer=screen.getByTestId('map-input-layer');
    const start=clientOf(0,0),end=clientOf(0,8);
    act(()=>fireEvent.pointerDown(layer,{button:0,buttons:1,pointerId:1,...start}));
    act(()=>fireEvent.pointerMove(layer,{buttons:1,pointerId:1,...end}));
    await waitFor(()=>expect(observation.handles().some(h=>h.ring?.stroke===DEFAULT_EDIT_HANDLE_STYLE.draggingRing.stroke&&h.at.lat>0)).toBe(true));
    expect(observation.handles().every(h=>h.ring!==undefined)).toBe(true);
    act(()=>fireEvent.pointerUp(layer,{button:0,pointerId:1,...end}));await app.flush();
  });
  it('画面内11点なら上限10で未選択の印を全て省き、選択中は残す',async()=>{
    const {app,observation}=await setup(10);
    await selectWest(app);
    await waitFor(()=>expect(capNotice(app)).toContain('上限（10）'));
    await waitFor(()=>expect(lons(observation.handles())).toEqual(WEST));
    expect(observation.handles().every(h=>h.ring!==undefined)).toBe(true);
  });
  it('選択なしなら、同じ拡大で視野内の5点が普通に出る',async()=>{
    const {app,observation}=await setup(10);
    await zoomCentre(app);
    await waitFor(()=>expect(lons(observation.handles())).toEqual(CENTRE));
    expect(capNotice(app)).not.toContain('上限（10）');
  });
});
