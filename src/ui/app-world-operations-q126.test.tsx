// 第126キュー。世界一周・極・海を、Appの操作入口、保存ZIP、開き直しから照合する。
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { withAutoColorEnabled } from '../domain/attributes';
import { FEATURE_KIND, referencedVertexIds } from '../domain/feature';
import { checkConsistency, serialize, type DomainProject } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { getVertex } from '../domain/vertex';
import { sameWorldLand, worldOverlapDeg2 } from '../domain/world-ring/world-land';
import { worldAreaDeg2 } from '../domain/world-ring/world-ring';
import { loadTmapBytes } from '../shell/io/load';
import { buildTmap } from '../shell/io/tmap';
import type { SaveRequest, SaveResponse } from '../shell/ipc/contract';
import { ADD_STRINGS } from './add/strings';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { hist, project } from './fixtures-vanish-shape';
import { box, face, idAt, landAt, N, S, type Face, type LonLat } from './fixtures-world-circling';
import { featuresAt, verticesAt } from './live-lookup';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    captured.stores.push(store);
    return store;
  } };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); captured.stores.length = 0; });
vi.setConfig({ testTimeout: 60_000 });
const root = (app: AppBench) => app.store.getState().domain;
const stamp = (app: AppBench) => serialize(root(app));
const at = timePointYear(1150);
const WORLD = 360*180;
const coast: readonly LonLat[] = [[-150,52],[-80,54],[-40,55],[-20,60],[0,55],[60,55],[120,52]];
const cap = face('A',{at:coast,side:N});
const neighbour = face('B',{at:[[-40,55],[-20,60],[0,55],[0,24],[-40,24]]});
const south = face('A',{at:coast.map(([x,y])=>[x,-y]),side:S});
const rootOf = (faces: readonly Face[], later = false) => project(faces.map(f => hist(String(f.feature.id), (later?[1000,1500]:[1000]).map(year=>({year,features:[{...f.feature,color:withAutoColorEnabled(f.feature.color,false)}],vertices:f.vertices})))));
type Harness = { app: AppBench; written: Uint8Array[] };
async function open(world:DomainProject):Promise<Harness>{
  const written:Uint8Array[]=[];
  const app=await mountApp(()=>captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,world,({api})=>{
    const save=async(request:SaveRequest):Promise<SaveResponse>=>{written.push(buildTmap(request));return {ok:true,path:'/tmp/q126-save.gimoza'};};
    Object.assign(api,{save,saveAs:save});
  });
  await app.moveTo(1150);
  await app.click('mode-view');
  return {app,written};
}
async function points(app:AppBench,layer:string,p:readonly LonLat[]){
  for(const coord of p) await app.tap(layer,...coord);
}
const blur=()=>act(()=>(document.activeElement as HTMLElement|null)?.blur());
async function finishName(app:AppBench){
  await screen.findByTestId('add-name');
  act(()=>fireEvent.change(screen.getByTestId('add-name'),{target:{value:'新国'}}));
  await app.click('add-save');
  await waitFor(()=>expect(app.has('add-name')).toBe(false));
}
async function cutStart(app:AppBench, target:LonLat, line:readonly LonLat[]){
  await app.click('tool-edit.knife');
  await points(app,'knife-input-layer',[target,...line]);
}
async function cutEnd(app:AppBench) {
  await app.click('knife-confirm-cut');
  await screen.findByTestId('knife-confirm-inheritor');
  await app.click('knife-confirm-inheritor');
  await finishName(app);
}
const area=(state:DomainProject,id:string,year=1150)=>worldAreaDeg2(landAt(state,id,year)!);
function check(app:AppBench){
  const checked=checkConsistency(root(app),getCalendar('gregorian'));
  expect(checked.inconsistencies).toEqual([]);
  expect(checked.notices??[]).toEqual([]);
}
async function roundtrip(h:Harness,before:ReturnType<typeof serialize>){
  const {app,written}=h;
  check(app);
  const after=stamp(app);
  expect(after).not.toEqual(before);
  blur(); await app.key('z',{ctrlKey:true,code:'KeyZ'}); expect(stamp(app)).toEqual(before);
  await app.key('y',{ctrlKey:true,code:'KeyY'}); expect(stamp(app)).toEqual(after);
  await app.click('tool-edit.select'); blur();
  await app.key('s',{ctrlKey:true,shiftKey:true,code:'KeyS'});
  if(app.has('overwrite-confirm'))await app.click('overwrite-confirm');
  await waitFor(()=>expect(written.length).toBeGreaterThan(0));
  const loaded=loadTmapBytes('/tmp/q126-save.gimoza',written.at(-1)!);
  if(!loaded.ok)throw new Error(loaded.reason);
  const old=root(app);
  app.api.next=async()=>loaded;
  await app.key('o',{ctrlKey:true,code:'KeyO'});
  if(app.has('unsaved-dialog'))await app.click('unsaved-discard');
  await waitFor(()=>expect(root(app)).not.toBe(old));
  expect(app.has('repair-dialog')).toBe(false);
  // 初回保存で旧UI未設定の資料に既定のUI設定が補われる。記録本体は1バイト相当も変わらない。
  const {ui: savedUi,...savedRecord}=loaded.manifest;
  const {ui: oldUi,...editedRecord}=after;
  expect(savedUi).toBeDefined();
  if(oldUi!==undefined)expect(savedUi).toEqual(oldUi);
  expect(savedRecord).toEqual(editedRecord);
  expect(stamp(app)).toEqual(loaded.manifest);
  check(app);
}
function compareSplit(app:AppBench,before:DomainProject,other?:string, expectedShared?:LonLat){
  const fs=featuresAt(root(app),at);
  const ids=fs.filter(f=>String(f.id)!==other).map(f=>String(f.id));
  expect(ids).toHaveLength(2);
  const a=landAt(root(app),ids[0]!,1150)!,b=landAt(root(app),ids[1]!,1150)!;
  // 斜めの海岸との交点は1目盛りで丸める。独立面積差も最大0.00005度²に抑え、下の土地の比較も通す。
  expect(worldAreaDeg2(a)+worldAreaDeg2(b)).toBeCloseTo(area(before,'A'),4);
  expect(worldOverlapDeg2(a,b)).toBeCloseTo(0,6);
  expect(sameWorldLand([...a,...b],landAt(before,'A',1150)!)).toBe(true);
  const both=fs.filter(f=>String(f.id)!==other);
  const shared=referencedVertexIds(both[0]!).filter(id=>referencedVertexIds(both[1]!).includes(id));
  expect(shared.length).toBeGreaterThan(0);
  if(expectedShared!==undefined){
    const vs=verticesAt(root(app),at);
    expect(shared.map(id=>getVertex(vs,id)!.coordinate).some(p=>Math.abs(p.lon)===Math.abs(expectedShared[0])&&p.lat===expectedShared[1])).toBe(true);
  }
  if(other){
    expect(sameWorldLand(landAt(root(app),other,1150)!,landAt(before,other,1150)!)).toBe(true);
    expect(worldOverlapDeg2(a,landAt(root(app),other,1150)!)).toBeCloseTo(0,6);
    expect(worldOverlapDeg2(b,landAt(root(app),other,1150)!)).toBeCloseTo(0,6);
    for(const p of coast.slice(2,5)){
      const neighbourId=idAt(root(app),other,p,1150);
      expect(neighbourId).toBeDefined();
      expect(ids.map(id=>idAt(root(app),id,p,1150))).toContain(neighbourId);
    }
  }
}
describe('独立した分割線と極の操作',()=>{
  it('日付変更線上で始める一周線、山形海岸を2回横切り隣国がある',async()=>{
    const h=await open(rootOf([cap,neighbour])),{app}=h,before=root(app);
    await cutStart(app,[10,77],[[180,70],[-60,48],[60,70],[180,70]]);
    expect(app.text('option-bar-next-step')).toContain('北側と南側');
    await cutEnd(app);
    compareSplit(app,before,'B',[180,70]);
    await roundtrip(h,serialize(before));
  });
  it('一周の分断線1点を確定しても、より新しい同じ錨の土地はそのまま',async()=>{
    const h=await open(rootOf([cap],true)),{app}=h,before=root(app);
    await cutStart(app,[10,77],[[180,70]]);
    await app.click('knife-circle-world');await cutEnd(app);
    compareSplit(app,before,undefined,[180,70]);
    expect(featuresAt(root(app),timePointYear(1500)).map(f=>String(f.id))).toEqual(['A']);
    expect(sameWorldLand(landAt(root(app),'A',1500)!,landAt(before,'A',1500)!)).toBe(true);
    await roundtrip(h,serialize(before));
  });
  it('南の極を通る分断線、南側を土地とする一周の国',async()=>{
    const h=await open(rootOf([south])),{app}=h,before=root(app);
    await cutStart(app,[10,-77],[[-55,-41],[137,-96],[125,-41]]);
    await cutEnd(app);
    compareSplit(app,before);
    await roundtrip(h,serialize(before));
  });
  it('北の極を通る普通の面で、極の経度を変えても期待する片を得る',async()=>{
    // 普通の外周で北極に沿う国の両側の経線は -72/58 度。
    const f=face('A',{at:[[-72,50],[0,50],[58,50],[58,90],[0,90],[-72,90]]});
    const h=await open(rootOf([f])),{app}=h,before=root(app);
    await cutStart(app,[12,65],[[-11,35],[143,96]]);
    await cutEnd(app);
    compareSplit(app,before);
    expect(featuresAt(root(app),at).map(f=>area(root(app),String(f.id))).sort((a,b)=>a-b)).toEqual([2440,2760]);
    await roundtrip(h,serialize(before));
  });
  it('普通の面の分割は一周ボタンを出さず面積を分ける',async()=>{
    const h=await open(rootOf([face('A',box(-20,5,20,25))])),{app}=h,before=root(app);
    await cutStart(app,[10,15],[[0,0],[0,30]]);
    expect(app.has('knife-circle-world')).toBe(false);
    await cutEnd(app);
    compareSplit(app,before);
    expect(featuresAt(root(app),at).map(f=>area(root(app),String(f.id))).sort()).toEqual([400,400]);
    await roundtrip(h,serialize(before));
  });
});
describe('北極から南極までの追加と反転',()=>{
  it('地図の上下端の直前で押した両極も帯の幅を変えない',async()=>{
    const h=await open(rootOf([])),{app}=h,before=stamp(app);
    await app.click('tool-add.area');
    await points(app,'add-input-layer',[[35,35],[35,-35],[60,-89.5],[110,-35],[110,35],[90,89.5]]);
    await app.click('add-complete');await finishName(app);
    const f=featuresAt(root(app),at)[0]!;
    expect(area(root(app),String(f.id))).toBeCloseTo(75*180,6);
    const coords=referencedVertexIds(f).map(id=>getVertex(verticesAt(root(app),at),id)!.coordinate);
    expect(coords.filter(p=>p.lat===90).map(p=>p.lon).sort()).toEqual([110,35]);
    expect(coords.filter(p=>p.lat===-90).map(p=>p.lon).sort()).toEqual([110,35]);
    await roundtrip(h,before);
  });
  it('保存済みの両極に届く面を右欄から反転、隣国を残し未来の形もそのまま',async()=>{
    const f=face('A',{at:[[140,90],[140,0],[140,-90],[-140,-90],[-140,-10],[-140,10],[-140,90]]});
    const other=face('B',box(-140,-10,-100,10));
    const h=await open(rootOf([f,other],true)),{app}=h,before=root(app);
    await app.tap('map-input-layer',165,0);
    expect(app.text('app-active-feature')).toBe('A');
    await app.click('outline-flip');await app.click('conflict-cancel');
    expect(stamp(app)).toEqual(serialize(before));
    await app.click('outline-flip');await preserve(app,'B');
    expect(area(root(app),'A')).toBeCloseTo(280*180-800,6);
    expect(sameWorldLand(landAt(root(app),'B',1150)!,landAt(before,'B',1150)!)).toBe(true);
    for(const id of ['A','B']) {
      expect(sameWorldLand(landAt(root(app),id,1500)!,landAt(before,id,1500)!)).toBe(true);
      expect(root(app).histories.find(f=>f.featureId===id)!.series.entries.filter(e=>e.start.year>=1500)).toEqual(before.histories.find(f=>f.featureId===id)!.series.entries.filter(e=>e.start.year>=1500));
    }
    await roundtrip(h,serialize(before));
  });
  it.each([false,true])('日付変更線側80度の帯、反転=%s',async flip=>{
    const h=await open(rootOf([])),{app}=h,before=stamp(app);
    await app.click('tool-add.area');
    await points(app,'add-input-layer',[[140,35],[140,-35],[20,-96],[-140,-35],[-140,35],[100,96]]);
    expect(app.text('option-bar-target')).toContain(ADD_STRINGS.poleSpanState(true));
    if(flip)await app.click('add-flip-circling-side');
    await app.click('add-complete');
    await finishName(app);
    const made=featuresAt(root(app),at).find(f=>f.kind===FEATURE_KIND.Leaf)!;
    expect(area(root(app),String(made.id))).toBeCloseTo((flip?280:80)*180,6);
    await roundtrip(h,before);
  });
});
async function pressSea(app:AppBench,target:LonLat,atSea:LonLat){
  await app.click('tool-edit.ring');await app.click('ring-edit-submode');
  await points(app,'ring-edit-input-layer',[target,atSea]);
  expect(app.has('ring-delete-impact')).toBe(true);
}
async function preserve(app:AppBench,id:string){
  const choices=within(screen.getByTestId('conflict-dialog')).getAllByTestId(new RegExp('^policy-.*-'+id+'$'));
  for(const choice of choices)await app.click(choice.dataset.testid!);
  await app.click('conflict-apply');
  await waitFor(()=>expect(app.has('conflict-dialog')).toBe(false));
}
describe('海の削除',()=>{
  it('山形海岸を共有する隣国を残し、1500年の記録には海を残す',async()=>{
    const h=await open(rootOf([cap,neighbour],true)),{app}=h,before=root(app);
    await pressSea(app,[14,77],[90,-20]);
    await app.click('ring-delete-impact-cancel');expect(stamp(app)).toEqual(serialize(before));
    await app.tap('ring-edit-input-layer',90,-20);
    await app.click('ring-delete-impact-confirm');
    await app.click('conflict-cancel');expect(stamp(app)).toEqual(serialize(before));
    await app.click('tool-edit.select');
    await pressSea(app,[14,77],[90,-20]);await app.click('ring-delete-impact-confirm');
    await preserve(app,'B');
    expect(area(root(app),'A')).toBeCloseTo(WORLD-1340,6);
    expect(sameWorldLand(landAt(root(app),'B',1150)!,landAt(before,'B',1150)!)).toBe(true);
    for(const p of coast.slice(2,5))expect(idAt(root(app),'A',p,1150)).toBe(idAt(root(app),'B',p,1150));
    for(const id of ['A','B'])expect(root(app).histories.find(f=>f.featureId===id)!.series.entries.filter(e=>e.start.year>=1500)).toEqual(before.histories.find(f=>f.featureId===id)!.series.entries.filter(e=>e.start.year>=1500));
    expect(app.text('statusbar-result')).toContain('1500年');
    await roundtrip(h,serialize(before));
  });
  it('外海と普通の湖を別々に消し、最後の海を消すと全世界になる',async()=>{
    const f=face('A',{at:coast,side:N},[box(35,67,55,77)]);
    const h=await open(rootOf([f])),{app}=h,before=stamp(app);
    await pressSea(app,[12,77],[75,-30]);
    await app.click('ring-delete-impact-confirm');
    expect(area(root(app),'A')).toBeCloseTo(WORLD-200,6);
    await app.click('tool-edit.select');
    await roundtrip(h,before);
    // 保存から開いた書類の編集を再開し、残った湖を削除。
    await app.moveTo(1150);await app.click('mode-view');
    const old=stamp(app);
    await pressSea(app,[8,70],[45,72]);await app.click('ring-delete-impact-confirm');
    expect(area(root(app),'A')).toBe(WORLD);
    h.written.length=0;
    await roundtrip(h,old);
  });
  it('海削除の確認中にEscでやめ、年を移ってから別の年の海だけを削除する',async()=>{
    const h=await open(rootOf([cap],true)),{app}=h,before=root(app);
    await pressSea(app,[14,77],[90,-20]);
    await app.key('Escape');
    expect(app.has('ring-delete-impact')).toBe(false);
    expect(stamp(app)).toEqual(serialize(before));
    await app.click('tool-edit.select');
    await jump(app,'1600');
    expect(app.store.getState().currentTime.year).toBe(1600);
    await pressSea(app,[14,77],[90,-20]);await app.click('ring-delete-impact-confirm');
    expect(area(root(app),'A',1600)).toBe(WORLD);
    expect(sameWorldLand(landAt(root(app),'A',1150)!,landAt(before,'A',1150)!)).toBe(true);
    expect(root(app).histories.find(f=>f.featureId==='A')!.series.entries[0]).toEqual(before.histories.find(f=>f.featureId==='A')!.series.entries[0]);
    await roundtrip(h,serialize(before));
  });
  it('普通の国で国の外を押しても削除でなく理由のみ',async()=>{
    const {app}=await open(rootOf([face('A',box(-20,5,20,25))]));const before=stamp(app);
    await app.click('tool-edit.ring');await app.click('ring-edit-submode');
    await points(app,'ring-edit-input-layer',[[10,15],[80,30]]);
    expect(app.has('ring-delete-impact')).toBe(false);expect(app.text('ring-edit-message')).not.toBe('');
    expect(stamp(app)).toEqual(before);
  });
});
async function jump(app:AppBench,year:string){
  const field=screen.getByTestId('rail-year').querySelector('input')!;
  act(()=>fireEvent.change(field,{target:{value:year}}));
  await app.click('rail-jump');
}
describe('作業途中の取り消しと年移動',()=>{
  it('両極に届く面の反転を選んだ後、Esc・道具切替・年変更を拒否して同じ側を保存できる',async()=>{
    const h=await open(rootOf([])),{app}=h,before=stamp(app);
    await app.click('tool-add.area');
    await points(app,'add-input-layer',[[-30,40],[-30,-40],[30,-96],[40,-40],[40,40],[30,96]]);
    await app.click('add-flip-circling-side');
    const count=app.text('add-vertex-count'),guide=app.text('option-bar-target');
    expect(guide).toContain(ADD_STRINGS.poleSpanState(false));
    await app.key('Escape');expect(app.has('add-draft-discard-confirm')).toBe(true);await app.click('add-draft-discard-no');
    await app.click('tool-edit.vertex');expect(app.has('add-draft-discard-confirm')).toBe(true);await app.click('add-draft-discard-no');
    await jump(app,'1300');expect(app.has('add-draft-discard-confirm')).toBe(true);await app.click('add-draft-discard-no');
    expect(app.text('add-vertex-count')).toBe(count);expect(app.text('option-bar-target')).toBe(guide);
    expect(app.store.getState().currentTime.year).toBe(1150);
    expect(stamp(app)).toEqual(before);
    await app.click('add-complete');await finishName(app);
    const made=featuresAt(root(app),at)[0]!;
    expect(area(root(app),String(made.id))).toBeCloseTo(290*180,6);
    await roundtrip(h,before);
  });
  it('極を含む飛び地の描きかけを年変更の拒否・承認で扱い、記録は変えない',async()=>{
    const {app}=await open(rootOf([face('A',box(-20,5,20,25))],true)),before=stamp(app);
    await app.click('tool-edit.ring');
    await points(app,'ring-edit-input-layer',[[10,15],[-40,-60],[-10,-60],[70,-96]]);
    expect(app.text('ring-edit-vertex-count')).toBe('3');
    await app.key('Escape');expect(app.has('ring-edit-draft-discard-confirm')).toBe(true);await app.click('ring-edit-draft-discard-no');
    await app.click('tool-edit.vertex');expect(app.has('ring-edit-draft-discard-confirm')).toBe(true);await app.click('ring-edit-draft-discard-no');
    await jump(app,'1300');expect(app.has('ring-edit-draft-discard-confirm')).toBe(true);await app.click('ring-edit-draft-discard-no');
    expect(app.text('ring-edit-vertex-count')).toBe('3');expect(app.store.getState().currentTime.year).toBe(1150);
    await jump(app,'1300');await app.click('ring-edit-draft-discard-yes');
    expect(app.store.getState().currentTime.year).toBe(1300);expect(app.text('ring-edit-vertex-count')).toBe('0');
    expect(app.text('statusbar-result')).toContain('1300年');expect(stamp(app)).toEqual(before);
  });
  it('一周分断線はEsc・道具変更の拒否で残り、年移動の確認でも拒否なら残る',async()=>{
    const h=await open(rootOf([cap],true)),{app}=h,before=stamp(app);
    await cutStart(app,[10,77],[[35,72]]);
    await app.click('knife-circle-world');
    const count=app.text('knife-point-count'),guide=app.text('option-bar-next-step');
    await app.key('Escape');expect(app.has('knife-draft-discard-confirm')).toBe(true);await app.click('knife-draft-discard-no');
    expect(app.text('knife-point-count')).toBe(count);expect(app.text('option-bar-next-step')).toBe(guide);
    await app.click('tool-edit.vertex');expect(app.has('knife-draft-discard-confirm')).toBe(true);await app.click('knife-draft-discard-no');
    await jump(app,'1300');
    expect(app.has('knife-draft-discard-confirm')).toBe(true);
    expect(app.store.getState().currentTime.year).toBe(1150);
    await app.click('knife-draft-discard-no');
    expect(app.text('knife-point-count')).toBe(count);expect(app.text('option-bar-next-step')).toBe(guide);
    expect(stamp(app)).toEqual(before);
    await jump(app,'1300');
    await app.click('knife-draft-discard-yes');
    expect(app.store.getState().currentTime.year).toBe(1300);
    expect(app.text('knife-point-count')).toBe('0');
    expect(app.text('statusbar-result')).toContain('1300年');
    expect(stamp(app)).toEqual(before);
  });
});
