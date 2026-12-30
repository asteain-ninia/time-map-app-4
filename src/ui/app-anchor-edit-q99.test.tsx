// Q99: 錨編集を実際の画面から確定し、選んだ期間・記録・履歴・未保存入力を照合する。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { aggregate, fid, history, leafTile, type EntrySpec } from '../domain/deletion/fixtures';
import { createLeafFeature, createLineFeature, createPointFeature, referencedVertexIds, type Feature } from '../domain/feature';
import { asRingId, asVertexId } from '../domain/ids';
import { recordedSliceAt, sliceVertexStore } from '../domain/hierarchy/existence';
import { checkConsistency, serialize, type DomainProject, type FeatureHistory } from '../domain/persistence';
import { createHoleRing, createShape, createTerritoryRing, type Ring } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear as y, timePointYearMonthDay as ymd, type TimePoint } from '../domain/time/time-point';
import { createVertex, type Vertex } from '../domain/vertex';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featureByIdAt, verticesAt } from './live-lookup';
import { PROPERTY_STRINGS } from './property/messages';
import { COMMAND_ID } from './shell/commands';
import { MENU_ITEM_LABELS } from './shell/strings';

const harness=vi.hoisted(()=>({stores:[] as unknown[]}));
vi.mock('./state/store',async importActual=>{
 const actual=await importActual<typeof import('./state/store')>();
 return {...actual,createSessionStore:(options:never)=>{
  const s=actual.createSessionStore(options);harness.stores.push(s);return s;
 }};
});
afterEach(()=>{cleanup();vi.restoreAllMocks();});
vi.setConfig({testTimeout:30_000});
const cal=getCalendar('gregorian');
const color=createColorInfo(false,'#102030','#405060','#708090');
const project=(histories:readonly FeatureHistory[]):DomainProject=>({...buildEmptyProject(),histories});
const root=(app:AppBench)=>app.store.getState().domain;
const recorded=(p:DomainProject,year:number,id:string)=>recordedSliceAt(p.histories,y(year),cal).features.find(f=>f.id===fid(id));
const entries=(p:DomainProject,id:string)=>p.histories.find(h=>h.featureId===fid(id))!.series.entries;
function clean(p:DomainProject){expect(checkConsistency(p,cal).inconsistencies).toEqual([]);}
function recordSignature(p:DomainProject,t:TimePoint,allowAutoNeighbour=false) {
 const slice=recordedSliceAt(p.histories,t,cal);
 const v=sliceVertexStore(slice);
 return slice.features.map(f=>({f:allowAutoNeighbour&&f.id===fid('b')&&f.color.autoColorEnabled ? {...f,color:null}:f,vertices:referencedVertexIds(f).map(id=>v.byId.get(id))}));
}
function expectOutside(before:DomainProject,after:DomainProject,times:readonly TimePoint[],allowAutoNeighbour=false){
 for(const t of times) expect(recordSignature(after,t,allowAutoNeighbour),JSON.stringify(t)).toEqual(recordSignature(before,t,allowAutoNeighbour));
}
async function start(p:DomainProject,id:string,year=1300){
 clean(p);
 const app=await mountApp(()=>harness.stores.at(-1) as never,p);
 expect(app.has('repair-dialog')).toBe(false);
 await app.moveTo(year);
 await app.click('mode-view');
 act(()=>app.store.getState().setActiveFeature(fid(id)));
 await app.flush();
 return app;
}
async function open(app:AppBench,id:string,i:number){
 const anchor=entries(root(app),id)[i]!;
 await app.click(`anchor-edit-open-${anchor.anchor.id}`);
 expect(app.has('anchor-edit')).toBe(true);
}
const shortcut=async(app:AppBench,key:'z'|'y')=>{
 act(()=>(document.activeElement as HTMLElement|null)?.blur());
 await app.key(key,{ctrlKey:true,code:key==='z'?'KeyZ':'KeyY'});
};
async function roundTrip(app:AppBench,before:DomainProject,outside:readonly TimePoint[]=[],allowAutoNeighbour=false){
 const after=root(app);
 expect(serialize(after)).not.toEqual(serialize(before));
 expectOutside(before,after,outside,allowAutoNeighbour);
 clean(after);
 await shortcut(app,'z');
 expect(serialize(root(app))).toEqual(serialize(before));
 await shortcut(app,'y');
 expect(serialize(root(app))).toEqual(serialize(after));
 clean(root(app));
}
function geoAt(p:DomainProject,id:string,t:TimePoint){
 const f=featureByIdAt(p,t,fid(id));
 if(!f) return undefined;
 return referencedVertexIds(f).map(v=>verticesAt(p,t).byId.get(v)?.coordinate);
}
const times=[y(1000),y(1299),y(1500),y(1600)];
function standard(id:string,kind:'point'|'line'|'face'|'hole'|'enclave',year:number,variant:number):EntrySpec {
 const name=['甲','乙','丙'][variant]!;
 const attr=createBasicAttributes(name,0,9999);
 if(kind==='point'||kind==='line'){
  const vertices=[createVertex(asVertexId(`${id}-${variant}-0`),{lon:5+variant*3,lat:5+variant}),...(kind==='line'?[createVertex(asVertexId(`${id}-${variant}-1`),{lon:15+variant*3,lat:9+variant})]:[])];
  const feature=kind==='point'?createPointFeature(fid(id),attr,color,vertices[0]!.id):createLineFeature(fid(id),attr,color,vertices.map(v=>v.id));
  return {year,features:[feature],vertices};
 }
 const tile=leafTile(id,0,0,20+variant*5,20+variant*5);
 const vertices:Vertex[]=tile.vertices.map((v,i)=>createVertex(asVertexId(`${id}-${variant}-${i}`),v.coordinate));
 const outer=createTerritoryRing(asRingId(`${id}-outer`),vertices.map(v=>v.id));
 let rings:Ring[]=[outer];
 if(kind==='hole'&&variant!==1){
  const inner=leafTile('inner',5,5,4+variant,4+variant).vertices.map((v,i)=>createVertex(asVertexId(`${id}-h${variant}-${i}`),v.coordinate));
  vertices.push(...inner);
  rings=[outer,createHoleRing(asRingId(`${id}-hole`),inner.map(v=>v.id),outer.id)];
 }
 if(kind==='enclave'&&variant!==1){
  const inner=leafTile('inner',35,5+variant,5,5).vertices.map((v,i)=>createVertex(asVertexId(`${id}-e${variant}-${i}`),v.coordinate));
  vertices.push(...inner);
  rings=[outer,createTerritoryRing(asRingId(`${id}-enclave`),inner.map(v=>v.id))];
 }
 return {year,features:[createLeafFeature(fid(id),attr,color,createShape(rings))],vertices};
}
const simple=(kind:'point'|'line'|'face'|'hole'|'enclave')=>project([history('a',[standard('a',kind,1000,0),standard('a',kind,1300,1),standard('a',kind,1500,2)])]);
describe('Q99 anchor edits',()=>{
 for(const kind of ['point','line','hole','enclave'] as const){
  for(const source of ['older','newer'] as const){
   it(`${kind} ${source} shape, name stays; exact outside and roundtrip`,async()=>{
    const app=await start(simple(kind),'a');
    const before=root(app);
    const sourceAt=source==='older'?y(1000):y(1500);
    await open(app,'a',1);
    await app.click(`anchor-edit-shape-${source}`);
    await app.click('anchor-edit-confirm');
    expect(app.has('anchor-edit')).toBe(false);
    expect(app.has('conflict-dialog')).toBe(false);
    expect(geoAt(root(app),'a',y(1300))).toEqual(geoAt(before,'a',sourceAt));
    expect(featureByIdAt(root(app),y(1300),fid('a'))?.attributes.name).toBe('乙');
    expect(entries(root(app),'a').map(e=>e.anchor.id)).toEqual(entries(before,'a').map(e=>e.anchor.id));
    await roundTrip(app,before,times);
   });
  }
 }
 it('gap and month-day anchor: bounded shape edit, copy across gap',async()=>{
  const h=history('a',[standard('a','face',1000,0),standard('a','face',1300,1),standard('a','face',1500,2)]);
  const e=h.series.entries;
  const p=project([{...h,series:{entries:[{...e[0]!,end:ymd(1100,2,3)},{...e[1]!,start:ymd(1300,6,7),end:ymd(1400,4,5)},e[2]!]}}]);
  const app=await start(p,'a',1301);
  const before=root(app);
  await open(app,'a',1);
  expect(app.text('anchor-edit')).toContain('1300年6月7日');
  await app.click('anchor-edit-shape-older');
  await app.click('anchor-edit-confirm');
  expect(geoAt(root(app),'a',ymd(1300,6,7))).toEqual(geoAt(before,'a',y(1000)));
  expect(geoAt(root(app),'a',ymd(1300,6,6))).toBeUndefined();
  expect(geoAt(root(app),'a',ymd(1400,4,5))).toBeUndefined();
  expect(entries(root(app),'a')[1]!.start).toEqual(ymd(1300,6,7));
  expect(entries(root(app),'a')[1]!.end).toEqual(ymd(1400,4,5));
  await roundTrip(app,before,[...times,ymd(1300,6,6),ymd(1400,4,5)]);
 });
 it('one anchor has no open button and command disabled',async()=>{
  const app=await start(project([history('a',[standard('a','face',1000,0)])]),'a');
  expect(app.has('anchor-edit-open-anchor-a-0')).toBe(false);
  await app.click('menu-edit');
  const menu=screen.getAllByRole('menuitem').find(el=>el.textContent?.startsWith(MENU_ITEM_LABELS[COMMAND_ID.EditAnchorItems]));
  expect(menu).toBeDefined();
  expect(menu).toBeDisabled();
 });
 it('国の隣の錨から直轄領だけの年へ形を写して取り消せる',async()=>{
  const p=project([
   history('p',[1000,1300,1500].map(year=>({year,features:[{...aggregate('p'),color}],vertices:[]}))),
   history('d',[1000,1200].map((year,i)=>{
    const d=leafTile('d',i*30,0,20,20,'p');
    return {year,features:[{...d.feature,directDomain:true,color}],vertices:d.vertices};
   })),
  ]);
  const app=await start(p,'p');
  const before=root(app);
  await open(app,'p',1);
  await app.click('anchor-edit-shape-older');
  await app.click('anchor-edit-confirm');
  expect(geoAt(root(app),'p',y(1300))).toEqual(geoAt(before,'p',y(1000)));
  expect(recorded(root(app),1300,'p')).toEqual(recorded(before,1300,'p'));
  await roundTrip(app,before,times);
 });
 it('aggregate rename and direct-domain follow limited to selected interval',async()=>{
  const state=leafTile('s',30,0,10,10,'p');
  const d=leafTile('d',0,0,20,20,'p');
  const dd=(name:string):Feature=>({...d.feature,attributes:{...d.feature.attributes,name},directDomain:true,color});
  const p=project([
   history('s',[{year:1000,features:[state.feature],vertices:state.vertices}]),
   history('p',[1000,1300,1500].map((year,i)=>({year,features:[{...withName(aggregate('p'),['甲','乙','丙'][i]!),color}],vertices:[]}))),
   history('d',[1000,1300,1500].map((year,i)=>({year,features:[dd(['甲 直轄領','乙 直轄領','丙 直轄領'][i]!)],vertices:d.vertices}))),
  ]);
  const app=await start(p,'p');
  const before=root(app);
  await open(app,'p',1);
  expect(app.has('anchor-edit-shape-older')).toBe(false);
  await app.click('anchor-edit-name-older');
  await app.click('anchor-edit-confirm');
  expect(featureByIdAt(root(app),y(1300),fid('p'))?.attributes.name).toBe('甲');
  expect(featureByIdAt(root(app),y(1300),fid('d'))?.attributes.name).toBe('甲 直轄領');
  await roundTrip(app,before,times);
 });
 it('direct domain copies user name without changing parent or newer names',async()=>{
  const d=leafTile('d',0,0,20,20,'p');
  const state=leafTile('s',30,0,10,10,'p');
  const dd=(name:string,custom=false):Feature=>({...d.feature,attributes:{...d.feature.attributes,name},directDomain:true,...(custom?{directDomainNamedByUser:true}:{}),color});
  const p=project([
   history('s',[{year:1500,features:[state.feature],vertices:state.vertices}]),
   history('p',[{year:1000,features:[{...withName(aggregate('p'),'甲'),color}],vertices:[]}]),
   history('d',[1000,1300,1500].map((year,i)=>({year,features:[dd(['王領','甲 直轄領','甲 直轄領'][i]!,i===0)],vertices:d.vertices}))),
  ]);
  const app=await start(p,'d',1500);
  await app.click('anchor-row-anchor-d-1');
  const before=root(app);
  await open(app,'d',1);
  expect(app.has('anchor-edit-parent-older')).toBe(false);
  await app.click('anchor-edit-name-older');
  await app.click('anchor-edit-confirm');
  expect(recorded(root(app),1300,'d')).toMatchObject({attributes:{name:'王領'},directDomain:true,directDomainNamedByUser:true,parentId:fid('p')});
  await roundTrip(app,before,times);
 });
 it('gap with parent copy; no affiliation outside selected interval',async()=>{
  const a=leafTile('a',0,0,10,10,'p'),p=leafTile('p0',30,20,10,10,'p'),q=leafTile('q0',50,20,10,10,'q');
  const x=[
   history('a',[{year:1000,end:1100,features:[a.feature],vertices:a.vertices},{year:1300,end:1400,features:[{...a.feature,parentId:fid('q')}],vertices:a.vertices},{year:1500,features:[{...a.feature,parentId:fid('q')}],vertices:a.vertices}]),
   history('p',[{year:1000,features:[aggregate('p')],vertices:[]}]),
   history('q',[{year:1000,features:[aggregate('q')],vertices:[]}]),
   history('p0',[{year:1000,features:[p.feature],vertices:p.vertices}]),
   history('q0',[{year:1000,features:[q.feature],vertices:q.vertices}]),
  ];
  const app=await start(project(x),'a');
  const before=root(app);
  await open(app,'a',1);
  await app.click('anchor-edit-parent-older');
  await app.click('anchor-edit-confirm');
  expect(featureByIdAt(root(app),y(1300),fid('a'))?.parentId).toBe(fid('p'));
  expect(featureByIdAt(root(app),y(1400),fid('a'))).toBeUndefined();
  await roundTrip(app,before,[...times,y(1100),y(1400),y(1450)]);
 });

 for(const keep of ['edited','neighbor'] as const){
 for(const auto of [false,true]){
  it(`overlap resolve keep ${keep} auto=${auto}, exact outside and dirty draft cancellation`,async()=>{
   const aOld=leafTile('a',0,0,20,20);
   const aSmall=leafTile('a',0,0,10,20);
   const b=leafTile('b',12,0,20,20);
   const colored=(f:Feature,name:string)=>({...withName(f,name),color:auto?f.color:color});
   const p=project([
    history('a',[{year:1000,features:[colored(aOld.feature,'甲')],vertices:aOld.vertices},{year:1300,features:[colored(aSmall.feature,'乙')],vertices:aSmall.vertices},{year:1500,features:[colored(aSmall.feature,'丙')],vertices:aSmall.vertices}]),
    history('b',[{year:1300,features:[colored(b.feature,'隣')],vertices:b.vertices}]),
   ]);
   const app=await start(p,'a');
   const before=root(app);
   const name=()=>screen.getByLabelText(PROPERTY_STRINGS.nameLabel);
   act(()=>fireEvent.change(name(),{target:{value:'入力を保持する'}})); await app.flush();
   await open(app,'a',1);
   await app.click('anchor-edit-shape-older');
   await app.click('anchor-edit-confirm');
   expect(app.has('draft-discard-confirm')).toBe(true);
   await app.click('draft-discard-confirm-cancel');
   expect(root(app)).toBe(before);
   expect(name()).toHaveValue('入力を保持する');
   await open(app,'a',1);
   await app.click('anchor-edit-shape-older');
   await app.click('anchor-edit-confirm');
   await app.click('draft-discard-confirm-confirm');
   expect(app.has('conflict-dialog')).toBe(true);
   expect(root(app)).toBe(before);
   // 途中で解決を取りやめても入力は保持。
   await app.click('conflict-cancel'); await app.flush();
   expect(root(app)).toBe(before);
   expect(name()).toHaveValue('入力を保持する');
   await open(app,'a',1);
   await app.click('anchor-edit-shape-older');
   await app.click('anchor-edit-confirm');
   await app.click('draft-discard-confirm-confirm');
   expect(app.has('conflict-dialog')).toBe(true);
   for(const row of document.querySelectorAll('[data-testid^="conflict-row-"][data-state]')){
    act(()=>fireEvent.click(row.querySelectorAll('input[data-testid^="policy-"]')[keep==='edited'?0:1]!));
    await app.flush();
   }
   await app.click('conflict-apply');
   await waitFor(() => expect(app.has('conflict-dialog'), app.text('conflict-dialog')).toBe(false));
   expect(name()).not.toHaveValue('入力を保持する');
   // FR-101: adjacent auto-colour is written to its own anchor until
   // its next anchor; the edited subject's outside record and all geometry still agree.
   await roundTrip(app,before,times,auto);
  });
 }
 }
 it('source vertex number already has a different body in the selected year',async()=>{
  const a0=createVertex(asVertexId('shared'),{lon:0,lat:0});
  const a1=createVertex(asVertexId('a1'),{lon:20,lat:20});
  const b0=createVertex(asVertexId('shared'),{lon:10,lat:10});
  const a2=createVertex(asVertexId('a2'),{lon:25,lat:0});
  const b2=createVertex(asVertexId('b2'),{lon:30,lat:10});
  const ln=(id:string,v:Vertex,last:Vertex)=>createLineFeature(fid(id),createBasicAttributes(id,0,1),color,[v.id,last.id]);
  const p=project([
   history('a',[{year:1000,features:[ln('a',a0,a2)],vertices:[a0,a2]},{year:1300,features:[ln('a',a1,a2)],vertices:[a1,a2]},{year:1500,features:[ln('a',a1,a2)],vertices:[a1,a2]}]),
   history('b',[{year:1300,features:[ln('b',b0,b2)],vertices:[b0,b2]}]),
  ]);
  const app=await start(p,'a');
  const before=root(app);
  await open(app,'a',1);
  await app.click('anchor-edit-shape-older'); await app.click('anchor-edit-confirm');
  const after=root(app);
  expect(after).toBe(before);
  expect(app.text('statusbar-result')).toContain('共有頂点の位置が一致しなくなるため、確定しませんでした');
  clean(after);
  expect(geoAt(after,'b',y(1300))).toEqual(geoAt(before,'b',y(1300)));
 });

 it('dissolved direct domain copies only one selected anchor; later direct-domain return untouched',async()=>{
  const d=leafTile('d',0,0,20,20,'p');
  const dd=(name:string,custom=false):Feature=>({...d.feature,attributes:{...d.feature.attributes,name},directDomain:true,...(custom?{directDomainNamedByUser:true}:{}),color});
  const p=project([
   history('p',[{year:1000,end:1200,features:[{...withName(aggregate('p'),'甲'),color}],vertices:[]},{year:1500,features:[{...withName(aggregate('p'),'丙'),color}],vertices:[]}]),
   history('d',[{year:1000,features:[dd('甲 直轄領')],vertices:d.vertices},{year:1300,features:[dd('旧領',true)],vertices:d.vertices},{year:1500,features:[dd('丙 直轄領')],vertices:d.vertices}]),
  ]);
  const app=await start(p,'d');
  const before=root(app);
  await open(app,'d',1); await app.click('anchor-edit-name-older'); await app.click('anchor-edit-confirm');
  expect(featureByIdAt(root(app),y(1300),fid('d'))?.attributes.name).toBe('甲 直轄領');
  expect(featureByIdAt(root(app),y(1300),fid('d'))?.directDomain).not.toBe(true);
  expect(recorded(root(app),1500,'d')?.directDomain).toBe(true);
  await roundTrip(app,before,times);
 });
 for(const keep of ['edited','neighbor'] as const){
  it(`fully overlapping copied territory, keep ${keep}, both unrelated years intact`,async()=>{
   const old=leafTile('a',0,0,10,10);
   const moved=leafTile('a',30,0,10,10);
   const b=leafTile('b',0,0,10,10);
   const p=project([
    history('a',[{year:1000,features:[{...withName(old.feature,'甲'),color}],vertices:old.vertices},{year:1300,features:[{...withName(moved.feature,'乙'),color}],vertices:moved.vertices},{year:1500,features:[{...withName(moved.feature,'丙'),color}],vertices:moved.vertices}]),
    history('b',[{year:1300,features:[{...withName(b.feature,'隣'),color}],vertices:b.vertices}]),
   ]);
   const app=await start(p,'a');
   const before=root(app);
   await open(app,'a',1);
   await app.click('anchor-edit-shape-older'); await app.click('anchor-edit-confirm');
   expect(app.has('conflict-dialog')).toBe(true);
   for(const row of document.querySelectorAll('[data-testid^="conflict-row-"][data-state]')){
    act(()=>fireEvent.click(row.querySelectorAll('input[data-testid^="policy-"]')[keep==='edited'?0:1]!));
    await app.flush();
   }
   await app.click('conflict-apply');
   await waitFor(() => expect(app.has('conflict-dialog'), app.text('conflict-dialog')).toBe(false));
   expect(featureByIdAt(root(app),y(1300),fid('a'))===undefined).toBe(keep==='neighbor');
   expect(featureByIdAt(root(app),y(1300),fid('b'))===undefined).toBe(keep==='edited');
   await roundTrip(app,before,times);
  });
 }

 it('copy a subset of metadata and manual colour; uncopied fields and shape remain',async()=>{
  const c=createColorInfo(false,'#112233','#445566','#778899');
  const rec=(year:number,k:number)=>{const r=standard('a','face',year,k);return {...r,features:[{...r.features[0]!,kindLabel:k===0?'国':'州',referenceName:k===2?'資料':'前の参照',detailDocument:k===0?'昔のメモ':'現在のメモ',color:k===0?c:color}]};};
  const app=await start(project([history('a',[rec(1000,0),rec(1300,1),rec(1500,2)])]),'a');
  const before=root(app);
  await open(app,'a',1);
  await app.click('anchor-edit-name-older');await app.click('anchor-edit-kindLabel-older');
  await app.click('anchor-edit-referenceName-newer');await app.click('anchor-edit-color-older');
  await app.click('anchor-edit-confirm');
  expect(featureByIdAt(root(app),y(1300),fid('a'))).toMatchObject({attributes:{name:'甲'},kindLabel:'国',referenceName:'資料',detailDocument:'現在のメモ',color:c});
  expect(geoAt(root(app),'a',y(1300))).toEqual(geoAt(before,'a',y(1300)));
  await roundTrip(app,before,times);
 });
 it('copy parent of aggregate with child, descendants and out-of-period unchanged',async()=>{
  const a=leafTile('a',0,0,10,10,'m'),p=leafTile('p0',30,20,10,10,'p'),q=leafTile('q0',50,20,10,10,'q');
  const hs=[
   history('m',[{year:1000,features:[aggregate('m','p')],vertices:[]},{year:1300,features:[aggregate('m','q')],vertices:[]},{year:1500,features:[aggregate('m','q')],vertices:[]}]),
   history('a',[{year:1000,features:[a.feature],vertices:a.vertices}]),
   history('p',[{year:1000,features:[aggregate('p')],vertices:[]}]),
   history('q',[{year:1000,features:[aggregate('q')],vertices:[]}]),
   history('p0',[{year:1000,features:[p.feature],vertices:p.vertices}]),
   history('q0',[{year:1000,features:[q.feature],vertices:q.vertices}]),
  ];
  const app=await start(project(hs),'m');
  const before=root(app);
  await open(app,'m',1);await app.click('anchor-edit-parent-older');await app.click('anchor-edit-confirm');
  expect(featureByIdAt(root(app),y(1300),fid('m'))?.parentId).toBe(fid('p'));
  expect(featureByIdAt(root(app),y(1300),fid('a'))?.parentId).toBe(fid('m'));
  await roundTrip(app,before,times);
 });
 it('recover recorded but empty parent only in selected interval',async()=>{
  const a=leafTile('a',0,0,10,10,'p'),q=leafTile('q0',50,20,10,10,'q');
  const hs=[
   history('a',[{year:1000,features:[a.feature],vertices:a.vertices},{year:1300,features:[{...a.feature,parentId:fid('q')}],vertices:a.vertices},{year:1500,features:[{...a.feature,parentId:fid('q')}],vertices:a.vertices}]),
   history('p',[{year:1000,features:[aggregate('p')],vertices:[]}]),
   history('q',[{year:1000,features:[aggregate('q')],vertices:[]}]),
   history('q0',[{year:1000,features:[q.feature],vertices:q.vertices}]),
  ];
  const app=await start(project(hs),'a');
  const before=root(app);
  expect(featureByIdAt(before,y(1300),fid('p'))).toBeUndefined();
  await open(app,'a',1);await app.click('anchor-edit-parent-older');await app.click('anchor-edit-confirm');
  expect(featureByIdAt(root(app),y(1300),fid('a'))?.parentId).toBe(fid('p'));
  expect(featureByIdAt(root(app),y(1300),fid('p'))).toBeDefined();
  expect(featureByIdAt(root(app),y(1500),fid('p'))).toBeUndefined();
  await roundTrip(app,before,times);
 });
 it('editing another anchor while current sidebar has draft: cancellation keeps draft and year',async()=>{
  const app=await start(simple('face'),'a',1500);
  const before=root(app);
  const name=()=>screen.getByLabelText(PROPERTY_STRINGS.nameLabel);
  act(()=>fireEvent.change(name(),{target:{value:'新しい錨の入力'}}));await app.flush();
  await app.click('anchor-row-anchor-a-1');
  expect(app.has('draft-discard-confirm')).toBe(true);
  await app.click('draft-discard-confirm-cancel');
  expect(name()).toHaveValue('新しい錨の入力');
  expect(root(app)).toBe(before);
  expect(app.store.getState().currentTime.year).toBe(1500);
  expect(screen.getByTestId('anchor-row-anchor-a-2')).toHaveAttribute('aria-selected','true');
  await app.click('anchor-row-anchor-a-1');
  await app.click('draft-discard-confirm-confirm');
  expect(app.store.getState().currentTime.year).toBe(1300);
  expect(screen.getByTestId('anchor-row-anchor-a-1')).toHaveAttribute('aria-selected','true');
  await open(app,'a',1);await app.click('anchor-edit-shape-older');await app.click('anchor-edit-confirm');
  expect(geoAt(root(app),'a',y(1300))).toEqual(geoAt(before,'a',y(1000)));
  expect(app.store.getState().currentTime.year).toBe(1300);
  expect(name()).toHaveValue('乙');
  await roundTrip(app,before,times);
 });

 it('released direct domain is ordinary in the selected anchor: can copy ordinary parent from newer',async()=>{
  const d=leafTile('d',0,0,20,20,'p'),q0=leafTile('q0',50,20,10,10,'q');
  const dd=(name:string):Feature=>({...d.feature,attributes:{...d.feature.attributes,name},directDomain:true,color});
  const normal={...d.feature,parentId:fid('q'),color};
  const hs=[
   history('p',[{year:1000,end:1200,features:[{...withName(aggregate('p'),'甲'),color}],vertices:[]}]),
   history('d',[{year:1000,features:[dd('甲 直轄領')],vertices:d.vertices},{year:1300,features:[dd('旧領')],vertices:d.vertices},{year:1500,features:[normal],vertices:d.vertices}]),
   history('q',[{year:1000,features:[aggregate('q')],vertices:[]}]),
   history('q0',[{year:1000,features:[q0.feature],vertices:q0.vertices}]),
  ];
  const app=await start(project(hs),'d');
  const before=root(app);
  const actual=featureByIdAt(before,y(1300),fid('d'));
  expect(actual?.directDomain).not.toBe(true);
  expect(actual?.parentId).toBeUndefined();
  expect(app.text('parent-value')).toBe(PROPERTY_STRINGS.parentNone);
  await open(app,'d',1);
  expect(screen.getByTestId('anchor-edit-parent-newer')).toBeEnabled();
  await app.click('anchor-edit-parent-newer');await app.click('anchor-edit-confirm');
  expect(featureByIdAt(root(app),y(1300),fid('d'))?.parentId).toBe(fid('q'));
  expect(featureByIdAt(root(app),y(1300),fid('d'))?.directDomain).not.toBe(true);
  await roundTrip(app,before,times);
 });

 it('B700: ordinary parent copy from newer preserves unrelated parent record and child ordering after boundary',async()=>{
  const a=leafTile('a',0,0,10,10),q0=leafTile('q0',50,20,10,10,'q');
  const hs=[
   history('a',[{year:1000,features:[a.feature],vertices:a.vertices},{year:1300,features:[a.feature],vertices:a.vertices},{year:1500,features:[{...a.feature,parentId:fid('q')}],vertices:a.vertices}]),
   history('q',[{year:1000,features:[aggregate('q')],vertices:[]},{year:1500,features:[aggregate('q')],vertices:[]}]),
   history('q0',[{year:1000,features:[q0.feature],vertices:q0.vertices}]),
  ];
  const app=await start(project(hs),'a');
  const before=root(app);
  await open(app,'a',1);await app.click('anchor-edit-parent-newer');await app.click('anchor-edit-confirm');
  expect(featureByIdAt(root(app),y(1300),fid('a'))?.parentId).toBe(fid('q'));
  const future=entries(before,'q').find(e=>e.start.year===1500)!;
  expect(entries(root(app),'q').find(e=>e.anchor.id===future.anchor.id)).toEqual(future);
  await roundTrip(app,before,times);
 });

 it('released target copies newer parent only until original direct-domain return inside selected interval',async()=>{
  const d=leafTile('d',0,0,20,20,'p'),q0=leafTile('q0',50,20,10,10,'q');
  const dd=(name:string):Feature=>({...d.feature,attributes:{...d.feature.attributes,name},directDomain:true,color});
  const normal={...d.feature,parentId:fid('q'),color};
  const hs=[
   history('p',[{year:1000,end:1200,features:[{...withName(aggregate('p'),'甲'),color}],vertices:[]},{year:1400,features:[{...withName(aggregate('p'),'丙'),color}],vertices:[]}]),
   history('d',[{year:1000,features:[dd('甲 直轄領')],vertices:d.vertices},{year:1300,features:[dd('旧領')],vertices:d.vertices},{year:1500,features:[normal],vertices:d.vertices}]),
   history('q',[{year:1000,features:[aggregate('q')],vertices:[]}]),
   history('q0',[{year:1000,features:[q0.feature],vertices:q0.vertices}]),
  ];
  const app=await start(project(hs),'d');
  const before=root(app);
  await open(app,'d',1);await app.click('anchor-edit-parent-newer');await app.click('anchor-edit-confirm');
  expect(featureByIdAt(root(app),y(1300),fid('d'))?.parentId).toBe(fid('q'));
  expect(featureByIdAt(root(app),y(1399),fid('d'))?.parentId).toBe(fid('q'));
  expect(recorded(root(app),1400,'d')).toMatchObject({parentId:fid('p'),directDomain:true});
  await roundTrip(app,before,[...times,y(1400),y(1499)]);
 });
 it('released source is top-level; copying its parent from older detaches ordinary target only',async()=>{
  const d=leafTile('d',0,0,20,20,'p'),q0=leafTile('q0',50,20,10,10,'q');
  const dd=(name:string):Feature=>({...d.feature,attributes:{...d.feature.attributes,name},directDomain:true,color});
  const normal={...d.feature,parentId:fid('q'),color};
  const hs=[
   history('p',[{year:1000,end:1200,features:[{...withName(aggregate('p'),'甲'),color}],vertices:[]}]),
   history('d',[{year:1000,features:[dd('甲 直轄領')],vertices:d.vertices},{year:1300,features:[dd('旧領')],vertices:d.vertices},{year:1500,features:[normal],vertices:d.vertices},{year:1700,features:[normal],vertices:d.vertices}]),
   history('q',[{year:1000,features:[aggregate('q')],vertices:[]}]),
   history('q0',[{year:1000,features:[q0.feature],vertices:q0.vertices}]),
  ];
  const app=await start(project(hs),'d',1500);
  const before=root(app);
  await open(app,'d',2);
  expect(screen.getByTestId('anchor-edit-parent-older')).toBeEnabled();
  await app.click('anchor-edit-parent-older');await app.click('anchor-edit-confirm');
  expect(featureByIdAt(root(app),y(1500),fid('d'))?.parentId).toBeUndefined();
  expect(featureByIdAt(root(app),y(1700),fid('d'))?.parentId).toBe(fid('q'));
  await roundTrip(app,before,[y(1000),y(1300),y(1499),y(1700),y(1800)]);
 });

});
