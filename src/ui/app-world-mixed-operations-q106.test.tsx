// Q106: 画面を通した一周の土地の混在操作。jsdom の App、実 ZIP、独立した平面積の検算。
// GIMOZA_Q106_EXPLORE=1 で全32種の混在列を回す。通常も1/2点・逆順・両極・斜辺・日付変更線・直轄領を含む。
import { act, cleanup, fireEvent, screen, waitFor as waitForDom } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { createAnchorEntry } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { aggregate, anchorOf, fid, leafTile, rng } from '../domain/deletion/fixtures';
import { createLeafFeature, referencedVertexIds, type Feature } from '../domain/feature';
import { asRingId, asVertexId } from '../domain/ids';
import { checkConsistency, serialize, type DomainProject, type FeatureHistory, type Manifest } from '../domain/persistence';
import { createShape, createTerritoryRing, type Ring, type PoleSide } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear as y, type TimePoint } from '../domain/time/time-point';
import { createVertex, type Vertex } from '../domain/vertex';
import { loadTmapBytes } from '../shell/io/load';
import { buildTmap } from '../shell/io/tmap';
import type { SaveRequest, SaveResponse } from '../shell/ipc/contract';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featureByIdAt, featuresAt, recordedFeaturesAt, verticesAt } from './live-lookup';
import { COMMAND_ID } from './shell/commands';
import { MENU_ITEM_LABELS } from './shell/strings';
import { EDIT_MODE } from './state/session';
import { TIME_CHANGE_SOURCE, type SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store = actual.createSessionStore(options);
    captured.stores.push(store);
    return store;
  }};
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); captured.stores.length = 0; });
vi.setConfig({ testTimeout: 60_000 });
const waitFor = <T,>(check: () => T | Promise<T>): Promise<T> => waitForDom(check, { timeout: 5000 });
const cal = getCalendar('gregorian');
const manual = createColorInfo(false, '#102030', '#405060', '#708090');
type Point = readonly [number, number];
type Tile = { feature: Feature; vertices: readonly Vertex[] };
const named = (f:Feature,name:string):Feature=>({...withName(f,name),color:manual});
const root = (app: AppBench) => app.store.getState().domain;
const record = (p: DomainProject): Manifest => structuredClone(serialize(p));
const row = (p: DomainProject,id: string) => p.histories.find(h => h.featureId === fid(id))!;
async function menu(app: AppBench,which: 'edit'|'file',command: keyof typeof MENU_ITEM_LABELS): Promise<void> {
  await app.click('menu-'+which);
  const item=screen.getAllByRole('menuitem').find(e=>e.textContent?.startsWith(MENU_ITEM_LABELS[command]));
  expect(item,command).toBeDefined();
  expect(item,command).not.toBeDisabled();
  act(()=>{fireEvent.click(item!);}); await app.flush();
}
async function editingAt(app: AppBench, at: TimePoint, depth=2): Promise<void> {
  if(app.store.getState().mode===EDIT_MODE.View) await app.click('mode-view');
  if(app.text('app-active-tool')!=='edit.select') await app.click('tool-edit.select');
  act(()=>{app.store.getState().setCurrentTime(at,TIME_CHANGE_SOURCE.NumericJump);app.store.getState().setGlobalDepth(depth);});
  await app.flush();
}
async function select(app: AppBench,id: string,at: TimePoint,point: Point): Promise<void> {
  await editingAt(app,at);
  await app.tap('map-input-layer',...point);
  expect(app.text('app-active-feature')).toBe(id);
  await app.click('sidebar-tab-properties');
}
async function openDetails(app: AppBench,id: string,summary: string): Promise<void> {
  if(!screen.getByTestId<HTMLDetailsElement>(id).open) await app.click(summary);
}
async function input(app: AppBench,id: string,value: string): Promise<void> {
  act(()=>{fireEvent.change(screen.getByTestId(id),{target:{value}});});await app.flush();
}
async function confirm(app: AppBench,id: string): Promise<void> {
  await waitFor(()=>expect(screen.getByTestId(id)).not.toBeDisabled());
  await app.click(id);
}
const path='/tmp/q106.gimoza';
async function roundTrip(app: AppBench,zip:{bytes?:Uint8Array;count:number},before: Manifest,after: Manifest): Promise<void> {
  await app.click('tool-edit.select');
  expect(record(root(app))).toEqual(after);
  await menu(app,'edit',COMMAND_ID.EditUndo);
  expect(record(root(app)),'undo').toEqual(before);
  await menu(app,'edit',COMMAND_ID.EditRedo);
  expect(record(root(app)),'redo').toEqual(after);
  const beforeSave=zip.count;
  await menu(app,'file',COMMAND_ID.FileSave);
  if(app.has('overwrite-confirm')) await app.click('overwrite-confirm');
  await waitFor(()=>expect(zip.count).toBeGreaterThan(beforeSave));
  await waitFor(()=>expect(app.store.getState().projectDirty).toBe(false));
  const loaded=loadTmapBytes(path,zip.bytes!);
  if(!loaded.ok) throw Error(JSON.stringify(loaded));
  expect(loaded.manifest,'ZIP').toEqual(after);
  const old=root(app);
  app.api.next=async()=>loaded;
  await menu(app,'file',COMMAND_ID.FileOpen);
  await waitFor(()=>expect(app.has('repair-dialog')||root(app)!==old).toBe(true));
  expect(app.has('repair-dialog')).toBe(false);
  expect(root(app)).not.toBe(old);
  expect(record(root(app)),'open').toEqual(after);
  expect(checkConsistency(root(app),cal).inconsistencies).toEqual([]);
}

interface Material {
  sign: 1|-1;
  latitude: number;
  west: number;
  width: number;
  variation: number;
  keepCap: boolean;
  wave?: boolean;
}
const foldLon=(lon:number):number=>lon>180?lon-360:lon;
const coastalOffset=(lon:number):number=>lon===80?4:lon===160?6:lon===-150?2:0;
function cap(m: Material): Tile {
  const side: PoleSide = m.sign===1?'north':'south';
  const lons = m.variation===0?[0]:m.variation===1?[0,120]:[-150,-60,-40,-20,80,160];
  if(m.variation===3)lons.reverse();
  const vertices=lons.map((lon,i)=>createVertex(asVertexId('cap-'+i),{lon,lat:(m.latitude+(m.wave?coastalOffset(lon):0))*m.sign}));
  return {feature:createLeafFeature(fid('A'),createBasicAttributes('Cap',0,1),manual,
    createShape([createTerritoryRing(asRingId('cap-ring'),vertices.map(v=>v.id),undefined,side)])),vertices};
}
function series(id:string,tile:Tile,years:readonly number[]):FeatureHistory {
  return {featureId:fid(id),series:{entries:years.map((year,i)=>createAnchorEntry(
    anchorOf('a-'+id+'-'+year,[named(tile.feature,id+'@'+i)],tile.vertices),y(year),null))}};
}
function fixture(m:Material):DomainProject {
  const a=cap(m);
  const edge=(m.latitude-(m.variation<2?5:0))*m.sign, outer=edge-12*m.sign;
  const c=leafTile('C',-60,Math.min(edge,outer),20,12,'P',[a]);
  const d=leafTile('D',-40,Math.min(edge,outer),20,12,'P',[a,c]);
  if(d.feature.kind!=='leaf')throw Error('直轄領の材料が面ではない');
  const direct={...d,feature:createLeafFeature(fid('D'),d.feature.attributes,manual,d.feature.shape,
    {parentId:fid('P'),directDomain:true,directDomainNamedByUser:true})};
  const w=leafTile('W',-130,-15,12,12);
  return {...buildEmptyProject(),histories:[
    series('A',a,[1000,1500]),series('P',{feature:aggregate('P'),vertices:[]},[1000,1500]),
    series('C',c,[1000,1500]),series('D',direct,[1000,1500]),series('W',w,[1000,1500,1800]),
  ]};
}

/**
 * 台形の符号付き積分。製品の輪展開・面積・ブーリアン演算を呼ばない。一周する輪は移動量を独立して ±
 * 360 に補い、北側/南側の長方形から海岸線の積分を引く。普通の輪は閉曲線の積分。極に角を持つ普通の
 * 輪はこのテストでは作らない。
 */
function ringArea(ring:Ring,coordinates:ReadonlyMap<string,Vertex>):number{
  const points=ring.vertexIds.map(id=>{const v=coordinates.get(id);if(v===undefined)throw Error('missing '+id);return v.coordinate;});
  const steps=points.map((p,i)=>{
    let delta=points[(i+1)%points.length]!.lon-p.lon;
    while(delta>180)delta-=360;
    while(delta<=-180)delta+=360;
    return delta;
  });
  if(ring.circlingSide!==undefined){
    if(points.length===1)steps[0]=360;
    if(points.length===2)steps[1]=Math.sign(steps[0]!)*360-steps[0]!;
  }
  const integral=points.reduce((sum,p,i)=>sum+steps[i]!*(p.lat+points[(i+1)%points.length]!.lat)/2,0);
  const turn=steps.reduce((sum,s)=>sum+s,0);
  if(ring.circlingSide===undefined){expect(turn).toBeCloseTo(0,5);return Math.abs(integral);}
  expect(Math.abs(turn)).toBeCloseTo(360,5);
  return 32400-(ring.circlingSide==='north'?1:-1)*Math.sign(turn)*integral;
}
function areas(p:DomainProject,year:number,read=featuresAt):Map<string,number>{
  const vertices=verticesAt(p,y(year)).byId;
  return new Map(read(p,y(year)).flatMap(f=>f.kind==='leaf'?[[String(f.id),
    f.shape.rings.reduce((sum,r)=>sum+(r.kind==='hole'?-1:1)*ringArea(r,vertices),0)] as const]:[]));
}
const total=(a:Map<string,number>):number=>[...a.values()].reduce((x,z)=>x+z,0);
function checkArea(p:DomainProject,year:number,area:number):void{
  const actual=areas(p,year);
  expect([...actual.values()].every(v=>v>0)).toBe(true);
  expect(total(actual),'year '+year+' '+JSON.stringify([...actual])).toBeCloseTo(area,4);
}
function sharedAt(p:DomainProject,year:number,a:Feature,b:Feature,points:readonly Point[]):void{
  const shared=referencedVertexIds(a).filter(id=>referencedVertexIds(b).includes(id));
  const coords=verticesAt(p,y(year)).byId;
  for(const [lon,lat] of points){
    const matches=shared.filter(id=>{
      const v=coords.get(id)!;
      const distance=Math.abs(v.coordinate.lon-lon);
      return Math.min(distance,Math.abs(distance-360))<2e-7&&Math.abs(v.coordinate.lat-lat)<2e-7;
    });
    expect(matches,'shared '+String(a.id)+'/'+String(b.id)+' '+lon+','+lat).toHaveLength(1);
  }
}
function noProblems(p:DomainProject):void{
  const report=checkConsistency(p,cal);
  expect(report.inconsistencies).toEqual([]);
  expect(report.notices??[]).toEqual([]);
}
function untouched(before:Manifest,after:Manifest,ids:readonly string[]):void{
  for(const id of ids)expect(after.histories.find(h=>h.featureId===id),'untouched '+id).toEqual(before.histories.find(h=>h.featureId===id));
}
async function settle(app:AppBench,before:DomainProject,prefer:string):Promise<number>{
  let rounds=0;
  for(;;){
    await waitFor(()=>expect(root(app)!==before||app.has('conflict-dialog'),app.text('statusbar-result')).toBe(true));
    if(root(app)!==before)return rounds;
    const groups=new Map<string,HTMLInputElement[]>();
    for(const el of screen.getByTestId('conflict-dialog').querySelectorAll<HTMLInputElement>('input[type="radio"][data-testid^="policy-"]')){
      const group=groups.get(el.name)??[];group.push(el);groups.set(el.name,group);
    }
    expect(groups.size).toBeGreaterThan(0);
    for(const group of groups.values()){
      const choice=group.find(el=>el.dataset.testid?.endsWith('-'+prefer));
      expect(choice, '希望する解決先 '+prefer+' が選択肢に無い: '+group.map(el=>el.dataset.testid).join(', ')).toBeDefined();
      act(()=>fireEvent.click(choice!));await app.flush();
    }
    if(++rounds>8)throw Error('重なりが解決しない');
    await confirm(app,'conflict-apply');
    await waitFor(()=>expect(root(app)!==before||!app.has('conflict-dialog')||
      [...screen.getByTestId('conflict-dialog').querySelectorAll<HTMLInputElement>('input[type="radio"][data-testid^="policy-"]')].every(el=>!el.checked)).toBe(true));
  }
}
async function add(app:AppBench,m:Material):Promise<string>{
  const before=root(app);
  await editingAt(app,y(1200));
  await app.click('tool-add.area');
  const west=m.west,east=west+m.width, south=m.sign*(m.latitude-12),north=m.sign*(m.latitude+12);
  // 他の面の内側へは、外から描き始めた頂点を配置できない（FR-29）。一周する国の内側の 2 点から描き始める。
  for(const [lon,lat] of [[east,north],[west,north],[west,south],[east,south]] as const)await app.tap('add-input-layer',foldLon(lon),lat);
  await app.click('add-complete');
  await input(app,'add-name','Added');
  await confirm(app,'add-save');
  await waitFor(()=>expect(app.has('conflict-dialog')).toBe(true));
  const radio=[...screen.getByTestId('conflict-dialog').querySelectorAll<HTMLInputElement>('input[data-testid^="policy-"]')];
  const added=radio.find(el=>!el.dataset.testid?.endsWith('-A'));
  // Radio の id は組の識別子を含むので、新しい地物は確定後の記録から特定する。
  expect(added).toBeDefined();
  const nameBefore=new Set(before.histories.map(h=>h.featureId));
  const readName=added!.closest('label')?.textContent;
  expect(readName).toContain('Added');
  if(m.keepCap)await settle(app,before,'A');
  else {
    for(const el of radio.filter(el=>el.closest('label')?.textContent?.includes('Added')===true)){act(()=>fireEvent.click(el));await app.flush();}
    await confirm(app,'conflict-apply');
    await waitFor(()=>expect(root(app)).not.toBe(before));
  }
  const newFeature=root(app).histories.find(h=>!nameBefore.has(h.featureId)&&h.series.entries.some(e=>e.anchor.snapshot.features.some(f=>f.attributes.name==='Added')));
  expect(newFeature).toBeDefined();
  return String(newFeature!.featureId);
}
async function merge(app:AppBench,m:Material):Promise<void>{
  const before=root(app);
  await editingAt(app,y(1250));
  await app.click('tool-edit.merge');
  await app.tap('merge-input-layer',-100,m.sign*(m.latitude+15));
  await app.tap('merge-input-layer',foldLon(m.west+m.width/2),m.sign*(m.latitude-7));
  await confirm(app,'merge-confirm');
  await waitFor(()=>expect(app.has('merge-options-dialog')).toBe(true));
  await app.click('merge-property-new');
  await input(app,'merge-property-new-name','Merged');
  await confirm(app,'merge-options-confirm');
  await settle(app,before,'A');
}
async function editInterval(app:AppBench,m:Material,kind:'start'|'end'):Promise<void>{
  const before=root(app), anchor='a-C-1500';
  const boundary=(m.latitude-(m.variation<2?5:0))*m.sign;
  await select(app,'C',y(1500),[-50,boundary-6*m.sign]);
  await openDetails(app,'anchor-section','anchor-section-summary');
  await openDetails(app,'anchor-interval-'+anchor,'anchor-interval-summary-'+anchor);
  if(kind==='end'&&!app.has('anchor-interval-end-'+anchor+'-year'))await app.click('anchor-interval-end-'+anchor+'-specify');
  await input(app,'anchor-interval-'+kind+'-'+anchor+'-year',kind==='start'?'1470':'1700');
  await confirm(app,'save-button');
  await settle(app,before,'C');
}
async function run(seed:number,wave=false):Promise<void>{
  const next=rng(seed);
  const m:Material={sign:next()<.5?1:-1,latitude:50+Math.floor(next()*8),west:35+Math.floor(next()*10),
    width:24+Math.floor(next()*9),variation:wave?2+seed%2:seed%4,keepCap:next()<.5,wave};
  if(wave&&seed%3!==0)m.west=165+seed%5;
  const base=fixture(m), zip:{bytes?:Uint8Array;count:number}={count:0};
  const app=await mountApp(()=>captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,base,({api})=>{
    const save=async(request:SaveRequest):Promise<SaveResponse>=>{zip.bytes=buildTmap(request);zip.count++;return {ok:true,path};};
    Object.assign(api,{save,saveAs:save});
  });
  expect(app.has('repair-dialog')).toBe(false);
  noProblems(root(app));
  // 波のある輪の追加面は -20→80 又は 160→210(=-150) の斜辺にしか当たらない。
  // 線分の両端の高さの平均で、実在する面積を直接積分する。
  const coastAt=(lon:number):number=>m.wave?(m.west>160?6-(lon-160)*4/50:(lon+20)*4/100):0;
  const capArea=360*(90-m.latitude)-(m.wave?890:0);
  const initial=capArea+20*12*2+12*12;
  const extra=m.width*(12+(coastAt(m.west)+coastAt(m.west+m.width))/2), inner=24*m.width-extra;
  checkArea(root(app),1200,initial);
  const beforeAdd=record(root(app));
  const added=await add(app,m), afterAdd=record(root(app));
  checkArea(root(app),1200,initial+extra);
  const a=featureByIdAt(root(app),y(1200),fid('A'))!, b=featureByIdAt(root(app),y(1200),fid(added))!;
  sharedAt(root(app),1200,a,b,[m.west,m.west+m.width].map(lon=>[foldLon(lon),m.sign*(m.latitude+coastAt(lon))]));
  expect(areas(root(app),1200).get('A')).toBeCloseTo(capArea-(m.keepCap?0:inner),4);
  expect(areas(root(app),1200).get(added)).toBeCloseTo(m.keepCap?extra:24*m.width,4);
  untouched(beforeAdd,afterAdd,['W','C','D','P']);
  noProblems(root(app));
  await roundTrip(app,zip,beforeAdd,afterAdd);
  const beforeMerge=record(root(app));
  await merge(app,m);
  const afterMerge=record(root(app));
  const merged=featuresAt(root(app),y(1250)).find(f=>f.attributes.name==='Merged');
  expect(merged).toBeDefined();
  expect(areas(root(app),1250).get(String(merged!.id))).toBeCloseTo(capArea+extra,4);
  checkArea(root(app),1250,initial+extra);
  untouched(beforeMerge,afterMerge,['W','C','D','P']);
  noProblems(root(app));
  await roundTrip(app,zip,beforeMerge,afterMerge);
  let ended=false;
  for(const kind of (next()<.5?['start','end']:['end','start']) as ('start'|'end')[]){
    const before=record(root(app));
    await editInterval(app,m,kind);
    const after=record(root(app));
    const entry=row(root(app),'C').series.entries.find(e=>e.anchor.id==='a-C-1500');
    expect(entry).toBeDefined();
    expect(kind==='start'?entry!.start.year:entry!.end?.year).toBe(kind==='start'?1470:1700);
    untouched(before,after,['W']);
    expect(after.histories.find(h=>h.featureId==='C')!.entries.find(e=>e.anchor.id==='a-C-1000')?.anchor)
      .toEqual(before.histories.find(h=>h.featureId==='C')!.entries.find(e=>e.anchor.id==='a-C-1000')?.anchor);
    ended ||= kind==='end';
    // C の終わりを決めた後は、1700 年以降の C だけが消える（D の記録は明示的に別の土地）。
    for(const year of [1000,1100,1200,1250,1400,1469,1470,1500,1699,1700,1800]){
      const expected=initial+(year>=1200?extra:0)-(ended&&year>=1700?240:0);
      checkArea(root(app),year,expected);
      expect(areas(root(app),year,recordedFeaturesAt).get('D')).toBeCloseTo(240,4);
    }
    noProblems(root(app));
    await roundTrip(app,zip,before,after);
  }
  expect(zip.count).toBe(4);

}
describe('Q106 一周と普通の面の混在操作',()=>{
  it.each(process.env.GIMOZA_Q106_EXPLORE==='1'?Array.from({length:12},(_,i)=>10600+i):[10600,10601,10602,10603,10609])('固定種%s',async(seed)=>run(seed));
  it.each(process.env.GIMOZA_Q106_EXPLORE==='1'?Array.from({length:8},(_,i)=>10800+i):[10800,10802,10806])('斜めの海岸・日付変更線の固定種%s',async(seed)=>run(seed,true));
});

/** P の土地は一周の帯の極側全部。C が海岸の四角を持ち、残りを D が持つ。
 * C/D の境界3辺を同じ頂点番号で用意する（製品の引き算で材料を作らない）。
 */
function directFixture(sign:1|-1,latitude:number,reverse:boolean):DomainProject{
  const y0=sign*latitude,y1=sign*(latitude+16);
  const points:Point[]=[[-150,y0],[-60,y0],[-60,y1],[-20,y1],[-20,y0],[80,y0],[160,y0]];
  if(reverse)points.reverse();
  const dv=points.map(([lon,lat],i)=>createVertex(asVertexId('d-'+i),{lon,lat}));
  const side:PoleSide=sign===1?'north':'south';
  const d:Tile={vertices:dv,feature:createLeafFeature(fid('D'),createBasicAttributes('Direct',0,1),manual,
    createShape([createTerritoryRing(asRingId('direct-ring'),dv.map(v=>v.id),undefined,side)]),
    {parentId:fid('P'),directDomain:true,directDomainNamedByUser:true})};
  const c=leafTile('C',-60,Math.min(y0,y1),40,16,'P',[d]);
  // E も P の子として残すので、C が消えても P が単なる末端に戻らない。
  // E は南/北側の別の長方形で、C/Dの境から離れている。
  const e=leafTile('E',-120,sign===1?latitude-30:-latitude+18,12,12,'P');
  const w=leafTile('W',20,-10,12,12);
  const parent=series('P',{feature:aggregate('P'),vertices:[]},[1000,1500]);
  const oldVertices=dv.filter(v=>v.coordinate.lat===y0);
  const oldParent=createLeafFeature(fid('P'),createBasicAttributes('P@old',0,1),manual,
    createShape([createTerritoryRing(asRingId('original-coast'),oldVertices.map(v=>v.id),undefined,side)]));
  const withOrigin:FeatureHistory={...parent,series:{entries:[
    createAnchorEntry(anchorOf('a-P-900',[oldParent],oldVertices),y(900),null),...parent.series.entries,
  ]}};
  return {...buildEmptyProject(),histories:[
    withOrigin,series('D',d,[1000,1500]),series('C',c,[1000,1500]),series('E',e,[1000,1500]),series('W',w,[1000,1500,1800]),
  ]};
}
async function drawChild(app:AppBench,sign:1|-1,lat:number,west:number,east:number,keepC:boolean):Promise<string>{
  const before=root(app);
  await editingAt(app,y(1200));
  await app.click('tool-add.area');
  // 直轄領の内側の 2 点から描き始める（FR-29）。
  for(const [lon,l] of [[east,sign*(lat+20)],[west,sign*(lat+20)],[west,sign*(lat-10)],[east,sign*(lat-10)]] as const)
    await app.tap('add-input-layer',lon,l);
  await app.click('add-complete');
  await input(app,'add-name','Child');
  await input(app,'add-parent','P');
  await confirm(app,'add-save');
  await waitFor(()=>expect(app.has('conflict-dialog')).toBe(true));
  if(keepC)await settle(app,before,'C');
  else{
    const radio=[...screen.getByTestId('conflict-dialog').querySelectorAll<HTMLInputElement>('input[data-testid^="policy-"]')];
    const wanted=radio.filter(el=>el.closest('label')?.textContent?.includes('Child')===true);
    expect(wanted.length).toBeGreaterThan(0);
    for(const el of wanted){act(()=>fireEvent.click(el));await app.flush();}
    await confirm(app,'conflict-apply');
    await waitFor(()=>expect(root(app)).not.toBe(before));
  }
  const child=featuresAt(root(app),y(1200)).find(f=>f.attributes.name==='Child');
  expect(child?.parentId).toBe(fid('P'));
  return String(child!.id);
}
async function mergeChildren(app:AppBench,sign:1|-1,lat:number,west:number,east:number):Promise<string>{
  const before=root(app);
  await editingAt(app,y(1250));
  await app.click('tool-edit.merge');
  await app.tap('merge-input-layer',-55,sign*(lat+8));
  await app.tap('merge-input-layer',(west+east)/2,sign*(lat-5));
  await confirm(app,'merge-confirm');
  await waitFor(()=>expect(app.has('merge-options-dialog')).toBe(true));
  await app.click('merge-parent-existing');
  await input(app,'merge-parent-existing-pick','P');
  await app.click('merge-property-new');
  await input(app,'merge-property-new-name','Merged children');
  await confirm(app,'merge-options-confirm');
  await settle(app,before,'C');
  const f=featuresAt(root(app),y(1250)).find(f=>f.attributes.name==='Merged children');
  expect(f?.parentId).toBe(fid('P'));
  return String(f!.id);
}
async function runDirect(seed:number):Promise<void>{
  const next=rng(seed),sign:1|-1=next()<.5?1:-1,latitude=48+Math.floor(next()*9),reverse=next()<.5;
  const west=-40+Math.floor(next()*5),east=-7+Math.floor(next()*5),keepC=next()<.5;
  const base=directFixture(sign,latitude,reverse), zip:{bytes?:Uint8Array;count:number}={count:0};
  const app=await mountApp(()=>captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,base,({api})=>{
    const save=async(request:SaveRequest):Promise<SaveResponse>=>{zip.bytes=buildTmap(request);zip.count++;return {ok:true,path};};
    Object.assign(api,{save,saveAs:save});
  });
  expect(app.has('repair-dialog')).toBe(false);
  noProblems(root(app));
  const capArea=360*(90-latitude),initial=capArea+288, extra=(east-west)*10, overlap=(-20-west)*16;
  checkArea(root(app),1200,initial);
  expect(areas(root(app),1200).get('D')).toBeCloseTo(capArea-640,4);
  const beforeAdd=record(root(app)),child=await drawChild(app,sign,latitude,west,east,keepC), afterAdd=record(root(app));
  checkArea(root(app),1200,initial+extra);
  const c=featureByIdAt(root(app),y(1200),fid('C'))!, b=featureByIdAt(root(app),y(1200),fid(child))!;
  const d=featuresAt(root(app),y(1200)).find(f=>f.directDomain===true)!;
  expect(d.parentId).toBe(fid('P'));
  sharedAt(root(app),1200,c,b,[[west,sign*latitude],[west,sign*(latitude+16)]]);
  sharedAt(root(app),1200,d,b,[[east,sign*latitude],[east,sign*(latitude+20)]]);
  expect(areas(root(app),1200).get('C')).toBeCloseTo(640-(keepC?0:overlap),4);
  expect(areas(root(app),1200).get(child)).toBeCloseTo((east-west)*30-(keepC?overlap:0),4);
  untouched(beforeAdd,afterAdd,['W','E']);
  noProblems(root(app));
  await roundTrip(app,zip,beforeAdd,afterAdd);
  const beforeMerge=record(root(app)), merged=await mergeChildren(app,sign,latitude,west,east),afterMerge=record(root(app));
  checkArea(root(app),1250,initial+extra);
  expect(areas(root(app),1250).get(merged)).toBeCloseTo(640+(east-west)*30-overlap,4);
  untouched(beforeMerge,afterMerge,['W','E']);
  noProblems(root(app));
  await roundTrip(app,zip,beforeMerge,afterMerge);
  // 結合後の子の存在期間を変更する。結合前の C/B の記録、上位領域と直轄領を追う。
  const anchor=row(root(app),merged).series.entries.find(e=>e.start.year===1250)!.anchor.id;
  const mergedArea=640+(east-west)*30-overlap, directArea=capArea+extra-mergedArea;
  let movedStart=false, ended=false;
  for(const kind of (next()<.5?['start','end']:['end','start']) as ('start'|'end')[]){
    const before=record(root(app)), entry=row(root(app),merged).series.entries.find(e=>e.anchor.id===anchor)!;
    await select(app,merged,entry.start,[-55,sign*(latitude+8)]);
    await openDetails(app,'anchor-section','anchor-section-summary');
    await openDetails(app,'anchor-interval-'+anchor,'anchor-interval-summary-'+anchor);
    if(kind==='end'&&!app.has('anchor-interval-end-'+anchor+'-year'))await app.click('anchor-interval-end-'+anchor+'-specify');
    await input(app,'anchor-interval-'+kind+'-'+anchor+'-year',kind==='start'?'1280':'1450');
    const old=root(app);
    await confirm(app,'save-button');
    await settle(app,old,merged);
    const after=record(root(app));
    const changed=row(root(app),merged).series.entries.find(e=>e.anchor.id===anchor)!;
    expect(kind==='start'?changed.start.year:changed.end?.year).toBe(kind==='start'?1280:1450);
    untouched(before,after,['W','E']);
    const oldParent=before.histories.find(h=>h.featureId==='P')!.entries.find(e=>e.anchor.id==='a-P-900')!;
    expect(after.histories.find(h=>h.featureId==='P')!.entries.find(e=>e.anchor.id==='a-P-900')).toEqual(oldParent);
    movedStart ||= kind==='start'; ended ||= kind==='end';
    // 技術方針6.23: 開始を後ろへ動かした年だけ、元の一枚の面に含まれた土地を返す。終了年より後は、
    // FR-39 の通り消えた子の土地が上位領域から外れる。
    for(const year of [1100,1200,1249,1250,1279,1280,1400,1449,1450,1500,1700]){
      const gap=movedStart&&year>=1250&&year<1280, gone=ended&&year>=1450;
      checkArea(root(app),year,year<1200||gap?initial:initial+extra-(gone?mergedArea:0));
      const all=areas(root(app),year);
      const domain=featuresAt(root(app),y(year)).find(f=>f.directDomain===true)!;
      expect(domain.parentId).toBe(fid('P'));
      expect(all.get(String(domain.id))).toBeCloseTo(year<1200?capArea-640:gap?capArea:directArea,4);
      if(year>=1250)expect(all.has(merged)).toBe(!gap&&!gone);
    }
    noProblems(root(app));
    await roundTrip(app,zip,before,after);
  }
  expect(zip.count).toBe(4);

}
describe('Q106 一周の直轄領・普通の子・結合後の期間',()=>{
  it.each(process.env.GIMOZA_Q106_EXPLORE==='1'?Array.from({length:12},(_,i)=>10700+i):[10700,10701,10703,10705,10707])('固定種%s',async(seed)=>runDirect(seed));
});

async function repairMixed(sign:1|-1,variation:number,keepCap:boolean):Promise<void>{
  const m:Material={sign,latitude:75,west:25,width:30,variation,keepCap};
  const high=cap(m),low=cap({...m,latitude:50});
  const h:FeatureHistory={featureId:fid('A'),series:{entries:[high,low,high].map((t,i)=>
    createAnchorEntry(anchorOf('a-A-'+[1000,1300,1600][i],[named(t.feature,'A@'+i)],t.vertices),y([1000,1300,1600][i]!),null))}};
  const b=leafTile('B',25,Math.min(sign*40,sign*60),30,20),w=leafTile('W',-100,-10,12,12);
  const inputProject:DomainProject={...buildEmptyProject(),histories:[h,series('B',b,[1000,1700]),series('W',w,[1000,1400])]};
  const inputManifest=record(inputProject);
  const app=await mountApp(()=>captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,inputProject);
  await waitFor(()=>expect(app.has('repair-dialog')).toBe(true));
  const rows=screen.getAllByTestId(/^repair-row-\d+$/);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toHaveTextContent('1300年');
  expect(rows[0]).toHaveTextContent('1600年');
  expect(rows[0]).not.toHaveTextContent('1000年');
  expect(root(app).histories).toHaveLength(0);
  await app.click('repair-option-0-choose-subtraction');
  await confirm(app,'repair-apply');
  await waitFor(()=>expect(app.has('conflict-dialog')).toBe(true));
  const radio=[...screen.getByTestId('conflict-dialog').querySelectorAll<HTMLInputElement>('input[data-testid^="policy-"]')];
  expect(radio).toHaveLength(2);
  const keep=radio.find(el=>el.dataset.testid?.endsWith(keepCap?'-A':'-B'));
  expect(keep).toBeDefined();
  act(()=>fireEvent.click(keep!));await app.flush();
  await confirm(app,'conflict-apply');
  await waitFor(()=>expect(root(app).histories.length).toBeGreaterThan(0));
  expect(app.has('repair-dialog')).toBe(false);
  noProblems(root(app));
  // 1300–1600 年だけ 300 の積。ほかの年は元の土地と錨をそのまま保つ。
  for(const year of [1000,1299,1300,1400,1599,1600,1700,1800]){
    const overlap=year>=1300&&year<1600?300:0, capArea=year>=1300&&year<1600?14400:5400;
    const result=areas(root(app),year);
    expect(result.get('A')).toBeCloseTo(capArea-(keepCap?0:overlap),4);
    expect(result.get('B')).toBeCloseTo(600-(keepCap?overlap:0),4);
    checkArea(root(app),year,capArea+600+144-overlap);
    if(overlap!==0){
      const a=featureByIdAt(root(app),y(year),fid('A'))!, b=featureByIdAt(root(app),y(year),fid('B'))!;
      expect(referencedVertexIds(a).filter(v=>referencedVertexIds(b).includes(v)).length).toBeGreaterThanOrEqual(2);
    }
  }
  const after=record(root(app));
  untouched(inputManifest,after,['W']);
  for(const id of ['a-A-1000','a-A-1600']){
    const old=inputManifest.histories.find(q=>q.featureId==='A')!.entries.find(e=>e.anchor.id===id);
    const newEntry=after.histories.find(q=>q.featureId==='A')!.entries.find(e=>e.anchor.id===id);
    expect(newEntry).toEqual(old);
  }
}
describe('Q106 履歴の中間年だけ重なる一周の輪を画面の修復で直す',()=>{
  it.each([[1,0,true],[1,1,false],[-1,0,false],[-1,1,true]] as const)('極%s 点の形%s 残す側%s',async(sign,variation,keepCap)=>repairMixed(sign,variation,keepCap));
});

describe('Q106 新しい一周の輪を足す',()=>{
  it.each([1,-1] as const)('極%sの新しい一周の輪を普通の面と重ねて足す',async(sign)=>{
    const existing=leafTile('B',10,Math.min(sign*40,sign*65),25,25);
    const base:DomainProject={...buildEmptyProject(),histories:[series('B',existing,[1000]),series('W',leafTile('W',-100,-10,12,12),[1000])]};
    const app=await mountApp(()=>captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,base);
    const before=root(app);
    await editingAt(app,y(1200));
    await app.click('tool-add.area');
    await app.tap('add-input-layer',-60,sign*50);
    await app.click('add-circle-world');
    await confirm(app,'add-complete');
    await input(app,'add-name','New cap');
    await confirm(app,'add-save');
    await waitFor(()=>expect(app.has('conflict-dialog')).toBe(true));
    await settle(app,before,'B');
    const f=featuresAt(root(app),y(1200)).find(f=>f.attributes.name==='New cap')!;
    expect(f).toBeDefined();
    expect(areas(root(app),1200).get(String(f.id))).toBeCloseTo(360*40-375,4);
    expect(areas(root(app),1200).get('B')).toBeCloseTo(625,4);
    expect(referencedVertexIds(f).filter(v=>referencedVertexIds(featureByIdAt(root(app),y(1200),fid('B'))!).includes(v)).length).toBeGreaterThanOrEqual(2);
    noProblems(root(app));
  });
});

describe('Q106 一周同士の重なりと第三の面へ割った点を配る',()=>{
  it.each([1,-1] as const)('極%s 既存の二面を残して新しい緯度の輪を確定',async(sign)=>{
    const coast=60*sign;
    const av=[createVertex(asVertexId('cap-single'),{lon:110,lat:coast})];
    const a:Tile={vertices:av,feature:createLeafFeature(fid('A'),createBasicAttributes('A',0,1),manual,
      createShape([createTerritoryRing(asRingId('a'),av.map(v=>v.id),undefined,sign===1?'north':'south')]))};
    const c=leafTile('C',-70,Math.min(30*sign,coast),40,30);
    const base:DomainProject={...buildEmptyProject(),histories:[series('A',a,[1000]),series('C',c,[1000])]};
    const app=await mountApp(()=>captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,base);
    const before=root(app),oldNotices=checkConsistency(before,cal).notices??[];
    await editingAt(app,y(1200));
    await app.click('tool-add.area');
    await app.tap('add-input-layer',80,55*sign);
    await app.click('add-circle-world');
    await confirm(app,'add-complete');
    await input(app,'add-name','New band');
    await confirm(app,'add-save');
    await waitFor(()=>expect(app.has('conflict-dialog')).toBe(true));
    const radios=[...screen.getByTestId('conflict-dialog').querySelectorAll<HTMLInputElement>('input[data-testid^="policy-"]')];
    const keep=radios.filter(el=>el.dataset.testid?.endsWith('-A')||el.dataset.testid?.endsWith('-C'));
    expect(keep).toHaveLength(2);
    for(const choice of keep){act(()=>fireEvent.click(choice));await app.flush();}
    await confirm(app,'conflict-apply');
    await waitFor(()=>expect(root(app)).not.toBe(before));
    const land=featuresAt(root(app),y(1200));
    const x=land.find(f=>f.attributes.name==='New band')!, oldA=land.find(f=>f.id===fid('A'))!, oldC=land.find(f=>f.id===fid('C'))!;
    expect(x).toBeDefined();
    const report=checkConsistency(root(app),cal);
    expect(report.inconsistencies).toEqual([]);
    // 以前から繋がっていない場所があれば、それを新規の食い違いとはしない。
    expect((report.notices??[]).filter(n=>!oldNotices.some(o=>o.kind===n.kind&&o.featureIds.join(',')===n.featureIds.join(',')))).toEqual([]);
    const actual=areas(root(app),1200);
    expect(actual.get('A')).toBeCloseTo(10800,4);
    expect(actual.get('C')).toBeCloseTo(1200,4);
    expect(actual.get(String(x.id))).toBeCloseTo(1600,4);
    sharedAt(root(app),1200,oldC,x,[[-70,55*sign],[-30,55*sign],[-70,60*sign],[-30,60*sign]]);
    sharedAt(root(app),1200,oldA,oldC,[[-70,60*sign],[-30,60*sign]]);
    // 他面の境の上に追加された点があるなら、同じ番号でその面にも載っている。
    const store=verticesAt(root(app),y(1200)).byId;
    for(const id of referencedVertexIds(oldA)){
      const {lon,lat}=store.get(id)!.coordinate;
      if(lon>=-70&&lon<=-30&&Math.abs(lat-coast)<1e-7)expect(referencedVertexIds(oldC)).toContain(id);
    }
  });
});
