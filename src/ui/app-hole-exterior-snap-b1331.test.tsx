import { act,cleanup,fireEvent,screen,waitFor } from '@testing-library/react';
import { afterEach,describe,expect,it,vi } from 'vitest';
import { createBasicAttributes,createColorInfo } from '../domain/attributes';
import { createCoordinate } from '../domain/coordinate';
import { createLeafFeature, FEATURE_KIND } from '../domain/feature';
import { asFeatureId,asRingId,asVertexId } from '../domain/ids';
import { createShape,createTerritoryRing,createHoleRing } from '../domain/ring';
import { createVertex,getVertex } from '../domain/vertex';
import { checkConsistency,type DomainProject } from '../domain/persistence';
import { CAL } from '../domain/persistence/fixtures';
import { history,leafTile } from '../domain/deletion/fixtures';
import { Canvas2DMapRenderer } from '../render/canvas2d-renderer';
import { DEFAULT_EDIT_HANDLE_STYLE } from '../render/edit-handles-layer';
import type { HandlePrimitive,RenderBatch } from '../render/map-renderer';
import { buildEmptyProject } from './file-ops/save-context';
import { clientOf,mountApp,type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { featuresAt, verticesAt } from './live-lookup';
vi.mock('./state/store',async load=>(await import('./fixtures-store-capture')).captureStores(await load()));
let stopFrames:(()=>void)|undefined;
afterEach(()=>{cleanup();stopFrames?.();stopFrames=undefined;vi.restoreAllMocks();});
const A=asFeatureId('a');
const color=createColorInfo(true,'#112233','#445566','#778899');
type P=readonly [number,number];
type Material = 'outside' | 'inside' | 'both';
function world(where:Material):DomainProject{
  const vs=(prefix:string,ps:readonly P[])=>ps.map((p,i)=>createVertex(asVertexId(prefix+i),createCoordinate(...p)));
  const outer=vs('a',[[-20,-20],[20,-20],[20,20],[-20,20]]);
  const hole=vs('h',where === 'both' ? [[-6,-6],[6,-6],[6,18.8],[-6,19.8]] : [[-6,-6],[6,-6],[6,6],[-6,6]]);
  const outerId=asRingId('a-outer');
  const a=createLeafFeature(A,createBasicAttributes('穴のある面',0,1),color,createShape([
    createTerritoryRing(outerId,outer.map(v=>v.id)),createHoleRing(asRingId('a-hole'),hole.map(v=>v.id),outerId),
  ]));
  const b=where==='inside'?leafTile('b',-2,2,4,2):leafTile('b',6,where === 'both' ? 20.25 : 21,4,4);
  const c = where === 'both' ? leafTile('c',5.4,18.4,0.4,0.38) : undefined;
  const empty=buildEmptyProject();
  return {...empty,histories:[history('a',[{year:1000,features:[a],vertices:[...outer,...hole]}]),history('b',[{year:1000,features:[b.feature],vertices:b.vertices}]),
    ...(c === undefined ? [] : [history('c',[{year:1000,features:[c.feature],vertices:c.vertices}])])],
    uiSettings:{...empty.uiSettings!,project:{...empty.uiSettings!.project,zoomMin:2,zoomMax:40}}};
}
// 実App・Canvas2Dの配線はそのままで、jsdomの描画フレーム時刻だけ進める。
function installFrames(){
  const pending=new Map<number,FrameRequestCallback>();
  let count=0,timestamp=performance.now(),timer:ReturnType<typeof setTimeout>|undefined;
  const schedule=()=>{
    if(timer!==undefined)return;
    timer=setTimeout(()=>{
      timer=undefined;timestamp=Math.max(timestamp+17,performance.now());
      for(const id of [...pending.keys()]){const cb=pending.get(id);pending.delete(id);cb?.(timestamp);}
      if(pending.size>0)schedule();
    },0);
  };
  vi.spyOn(globalThis,'requestAnimationFrame').mockImplementation(cb=>{const id=++count;pending.set(id,cb);schedule();return id;});
  vi.spyOn(globalThis,'cancelAnimationFrame').mockImplementation(id=>{pending.delete(id);if(!pending.size&&timer!==undefined){clearTimeout(timer);timer=undefined;}});
  return ()=>{if(timer!==undefined)clearTimeout(timer);pending.clear();};
}
function observe(){
  let last:RenderBatch|undefined;
  const draw=Canvas2DMapRenderer.prototype.drawBatch;
  vi.spyOn(Canvas2DMapRenderer.prototype,'drawBatch').mockImplementation(function(this:Canvas2DMapRenderer,batch){last=batch;draw.call(this,batch);});
  return ()=>last?.primitives.find((p):p is HandlePrimitive=>p.kind==='handle'&&p.handleKind==='vertex'&&p.ring?.stroke===DEFAULT_EDIT_HANDLE_STYLE.draggingRing.stroke);
}
async function setup(where:Material){
  stopFrames=installFrames();const moving=observe(),project=world(where);
  expect(checkConsistency(project,CAL).inconsistencies).toEqual([]);
  const app=await mountApp(latestStore,project);
  await app.moveTo(1100);await app.click('mode-view');await app.click('tool-edit.vertex');
  await app.tap('map-input-layer',0,-12);expect(app.store.getState().selection.activeFeature).toBe(A);
  const layer=screen.getByTestId('map-input-layer');
  for(let i=0;i<14&&Number(layer.dataset.zoom)<12;i++)await app.click('map-zoom-in');
  expect(Number(layer.dataset.zoom)).toBeGreaterThanOrEqual(12);
  return {app,moving,layer};
}
async function begin(app:AppBench,layer:HTMLElement,to:P,start:P=[6,6]){
  const from=clientOf(...start),end=clientOf(...to);
  act(()=>fireEvent.pointerDown(layer,{button:0,buttons:1,pointerId:1,...from}));
  act(()=>fireEvent.pointerMove(layer,{buttons:1,pointerId:1,...end}));
  await app.flush();return end;
}
async function release(app:AppBench,layer:HTMLElement,end:{clientX:number;clientY:number}){
  act(()=>fireEvent.pointerUp(layer,{button:0,pointerId:1,...end}));await app.flush();
}
function ownerVertices(app: AppBench) {
  const s = app.store.getState();
  const leaf = featuresAt(s.domain, s.currentTime).find((f) => f.id === A);
  if (leaf?.kind !== FEATURE_KIND.Leaf) throw new Error('穴のある面が無い');
  const store = verticesAt(s.domain, s.currentTime);
  return leaf.shape.rings.flatMap((ring) => ring.vertexIds.map((id) => ({ id, coordinate: getVertex(store, id)?.coordinate })));
}
function diagnostic(app:AppBench){
  const s=app.store.getState();
  return {consistent:checkConsistency(s.domain,CAL).inconsistencies.length};
}
describe('FR-89 穴の頂点を動かすときの吸着先の範囲',()=>{
  it('外周より1度外の候補には吸着せず、プレビューの頂点も外に出ない',async()=>{
    const {app,moving,layer}=await setup('outside');
    const before=app.store.getState().domain,end=await begin(app,layer,[6,20]);
    await waitFor(()=>expect(moving()?.at.lat).toBeGreaterThanOrEqual(19.9));
    const preview=moving()!.at;
    expect(app.store.getState().domain).toBe(before);
    await release(app,layer,end);
    const after=diagnostic(app);
    expect(after.consistent).toBe(0);
    expect(preview).toEqual({lon:6,lat:20});
    expect(app.store.getState().domain).not.toBe(before);
    const vertices = ownerVertices(app);
    expect(vertices).toContainEqual(expect.objectContaining({coordinate:{lon:6,lat:20}}));
    expect(vertices.some(({id}) => id === asVertexId('v-b-0'))).toBe(false);
  });
  it('外側の候補が最も近くても、次の合法な候補を選ぶ', async () => {
    const {app,moving,layer}=await setup('both');
    const before=app.store.getState().domain;
    const end=await begin(app,layer,[6,20],[6,18.8]);
    await waitFor(()=>expect(moving()?.at).toEqual({lon:5.8,lat:18.78}));
    await release(app,layer,end);
    expect(app.store.getState().domain).not.toBe(before);
    expect(diagnostic(app).consistent).toBe(0);
    expect(ownerVertices(app)).toContainEqual({id:asVertexId('v-c-2'),coordinate:{lon:5.8,lat:18.78}});
  });
  it('穴の内側にある別の地物の頂点は、近くへ引くと従来どおり吸着できる',async()=>{
    const {app,moving,layer}=await setup('inside');
    const before=app.store.getState().domain,end=await begin(app,layer,[2.5,4]);
    await waitFor(()=>expect(moving()?.at).toEqual({lon:2,lat:4}));
    await release(app,layer,end);
    const after=diagnostic(app);
    expect(after.consistent).toBe(0);
    expect(app.store.getState().domain).not.toBe(before);
    expect(ownerVertices(app)).toContainEqual({id:asVertexId('v-b-2'),coordinate:{lon:2,lat:4}});
  });
});
