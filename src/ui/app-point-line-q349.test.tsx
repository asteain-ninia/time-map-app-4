import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../domain/attributes';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { createLineFeature, createPointFeature, referencedVertexIds } from '../domain/feature';
import { asVertexId, type FeatureId } from '../domain/ids';
import { checkConsistency, serialize, type DomainProject } from '../domain/persistence';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex } from '../domain/vertex';
import type { SaveRequest } from '../shell/ipc/contract';
import { buildTmap } from '../shell/io/tmap';
import { loadTmapBytes } from '../shell/io/load';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench, clickWhenEnabled, historyKey, typeInto, openLedgerRowMenu } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { featureByIdAt, featuresAt, verticesAt } from './live-lookup';
import { buildCommittedFeatures } from './map/committed-features';
import { PROPERTY_STRINGS, STYLE_STRINGS } from './property/messages';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
afterEach(() => { vi.restoreAllMocks(); });
vi.setConfig({ testTimeout: 90_000 });
const cal = getCalendar('gregorian');
const color = pointLineColorOf(createColorInfo(false, '#102030', '#405060', '#708090'));
const root = (app: AppBench) => app.store.getState().domain;
const manifest = (app: AppBench) => serialize(root(app));
const feature = (app: AppBench, id: FeatureId, year = app.store.getState().currentTime.year) =>
  featureByIdAt(root(app), timePointYear(year), id);
const ids = (app: AppBench, id: FeatureId, year?: number) => referencedVertexIds(feature(app, id, year)!);
const coords = (app: AppBench, id: FeatureId, year = app.store.getState().currentTime.year) =>
  ids(app, id, year).map(v => verticesAt(root(app), timePointYear(year)).byId.get(v)!.coordinate);
const historyFor = (app: AppBench, id: FeatureId) => root(app).histories.find(h => h.featureId === id)!;
function fixture(mixed: boolean): DomainProject {
  const vertices = [[-50, 0], [-20, 0], [20, 0]].map(([lon, lat], i) =>
    createVertex(asVertexId('l-' + i), { lon: lon!, lat: lat! }));
  const p = createVertex(asVertexId('p-v'), { lon: -20, lat: 15 });
  const line = createLineFeature(fid('l'), createBasicAttributes('本線', 0, 1), color, vertices.map(v => v.id));
  const point = createPointFeature(fid('p'), createBasicAttributes('遠い点', 0, 1), color, p.id);
  const a = leafTile('a', -70, -25, 130, 50);
  return {...buildEmptyProject(), histories:[
    history('l', [{year:1000,features:[line],vertices}]),
    history('p', [{year:1000,features:[point],vertices:[p]}]),
    ...(mixed ? [history('a', [{year:1000,features:[a.feature],vertices:a.vertices}])] : []),
  ]};
}
async function select(app:AppBench, id:FeatureId, tool='tool-edit.select', center=0) {
  if(app.text('app-active-tool')!==tool.substring(5)) await app.click(tool);
  act(()=>{app.store.getState().setActiveFeature(id); app.store.getState().updateCamera({centerLon:center,centerLat:0,zoom:5});});
  await app.flush();
}
function verifyIndependent(app:AppBench) {
  const p=root(app);
  expect(checkConsistency(p,cal).inconsistencies).toEqual([]);
  for(const h of p.histories) for(const e of h.series.entries) for(const f of e.anchor.snapshot.features) {
    if(f.kind==='point'||f.kind==='line') {
      expect(f).not.toHaveProperty('parentId');
      expect(f).not.toHaveProperty('directDomain');
      expect(f).not.toHaveProperty('topLevelByUser');
    }
  }
  const fs=featuresAt(p,app.store.getState().currentTime);
  for(const f of fs) for(const other of fs) {
    if(f.id===other.id || (f.kind==='line' && other.kind==='line') ||
      ((f.kind==='leaf'||f.kind==='aggregate')&&(other.kind==='leaf'||other.kind==='aggregate')))continue;
    const theirs=new Set(referencedVertexIds(other));
    expect(referencedVertexIds(f).filter(v=>theirs.has(v))).toEqual([]);
  }
}
async function roundtrip(app:AppBench,before:ReturnType<typeof manifest>) {
  const after=manifest(app);
  expect(after).not.toEqual(before);
  await historyKey(app,'z'); expect(manifest(app)).toEqual(before);
  await historyKey(app,'y'); expect(manifest(app)).toEqual(after);
  verifyIndependent(app);
}
async function add(app:AppBench,kind:'point'|'line',name:string,at:readonly (readonly [number,number])[]) {
  await app.click('tool-add.'+kind);
  for(const [lon,lat] of at)await app.tap('add-input-layer',lon,lat);
  await clickWhenEnabled(app,'add-complete');
  expect(app.has('add-parent')).toBe(false);
  await typeInto(app,'add-name',name);
  await clickWhenEnabled(app,'add-save');
  expect(app.has('add-property-form')).toBe(false);
  const f=featuresAt(root(app),app.store.getState().currentTime).find(f=>f.attributes.name===name);
  expect(f?.kind).toBe(kind);
  return f!.id;
}
function areaRecord(app:AppBench){return manifest(app).histories.find(h=>h.featureId===fid('a'));}
async function checkProperties(app:AppBench,id:FeatureId,kind:'point'|'line') {
  await select(app,id);
  expect(app.has('parent-row')).toBe(false);
  expect(app.has('area-value')).toBe(false);
  expect(app.has('length-value')).toBe(kind==='line');
  expect(screen.queryByLabelText(PROPERTY_STRINGS.borderColorLabel)).toBeNull();
  expect(screen.queryByLabelText(STYLE_STRINGS.autoColorLabel)).toBeNull();
  expect(screen.queryByLabelText(STYLE_STRINGS.pointIconLabel)!==null).toBe(kind==='point');
  await app.click('sidebar-tab-list');await openLedgerRowMenu(app,String(id));
  const menu=screen.getByTestId('context-menu');
  for(const item of ['split','changeAffiliation','merge','markSubtree','unshare'])
    expect(menu.querySelector(`[data-item-kind="${item}"]`)).toBeNull();
  for(const item of ['endHere','delete','editProperties','createAnchorHere'])
    expect(menu.querySelector(`[data-item-kind="${item}"]`)).not.toBeNull();
  await app.key('Escape');
  await app.click('sidebar-tab-properties');await select(app,id);
}
async function openAnchor(app:AppBench,id:FeatureId,year:number) {
  const e=historyFor(app,id).series.entries.find(e=>e.start.year===year)!;
  expect(e).toBeDefined();
  await app.click('anchor-edit-open-'+e.anchor.id);
  expect(app.has('anchor-edit-row-parent')).toBe(false);
  return e.anchor.id;
}
const saves = new WeakMap<AppBench, SaveRequest[]>();
async function mount(project:DomainProject) {
  const requests:SaveRequest[]=[];
  const app=await mountApp(latestStore,project,bench=>{
    for(const method of ['save','saveAs'] as const)vi.spyOn(bench.api,method).mockImplementation(async req=>{
      requests.push(req);return {ok:true,path:'/tmp/bench.gimoza'};
    });
  });
  saves.set(app,requests);return app;
}
async function zipRoundtrip(app:AppBench, removedArea=false) {
  const live=manifest(app);
  let expected=live;
  if(removedArea){
    // B500: 保存時にだけ、どの錨も使わない吸着の書き置きを落とす。
    const {snapMarks,...withoutMarks}=live;
    expect(snapMarks).toHaveLength(4);
    const allIds=new Set(live.histories.flatMap(h=>h.entries.flatMap(e=>e.anchor.snapshot.vertices.map(v=>v.id))));
    expect(snapMarks!.every(m=>m.from.startsWith('v-a-')&&!allIds.has(m.from)&&!allIds.has(m.to))).toBe(true);
    expected=withoutMarks;
  }
  const requests=saves.get(app)!;
  const n=requests.length;
  act(()=> (document.activeElement as HTMLElement|null)?.blur());
  await app.key('s',{ctrlKey:true,code:'KeyS'});
  if(app.has('overwrite-confirm')) await app.click('overwrite-confirm');
  expect(requests.length, app.text('statusbar-result')).toBe(n+1);
  const request=requests[n]!;
  expect(request.manifest).toEqual(expected);
  const found=loadTmapBytes('/tmp/q349.gimoza',buildTmap(request));
  if(!found.ok)throw Error(found.reason);
  app.api.next=async()=>found;
  await app.key('o',{ctrlKey:true,code:'KeyO'});
  expect(manifest(app)).toEqual(expected);
  verifyIndependent(app);
}
describe.each([false,true])('Q349 点と線 / 面混在=%s',mixed=>{
  it('追加、共有線の移動・解除、独立点の移動、線の辺の追加削除、Undo/Redo',async()=>{
    const app=await mount(fixture(mixed));
    await app.moveTo(1150);await app.click('mode-view');await select(app,fid('l'));
    const area=areaRecord(app);
    let before=manifest(app);
    const branch=await add(app,'line','支線',[[20,0],[45,15]]);
    expect(ids(app,branch)[0]).toBe(ids(app,fid('l'))[2]);
    await roundtrip(app,before);
    expect(areaRecord(app)).toEqual(area);
    before=manifest(app);
    const p=await add(app,'point','交点の点',[[20,0]]);
    expect(ids(app,p)[0]).not.toBe(ids(app,branch)[0]);
    expect(coords(app,p)).toEqual([{lon:20,lat:0}]);
    await roundtrip(app,before);
    expect(areaRecord(app)).toEqual(area);
    await select(app,p,'tool-edit.move');
    before=manifest(app);
    const lineBefore=coords(app,fid('l')),branchBefore=coords(app,branch);
    await app.drag([20,0],[28,-10]);
    expect(coords(app,p)).toEqual([{lon:28,lat:-10}]);
    expect(coords(app,fid('l'))).toEqual(lineBefore);
    expect(coords(app,branch)).toEqual(branchBefore);
    await roundtrip(app,before);
    expect(areaRecord(app)).toEqual(area);
    await select(app,branch,'tool-edit.vertex');
    before=manifest(app);
    await app.drag([20,0],[20,6]);
    expect(coords(app,fid('l'))[2]).toEqual({lon:20,lat:6});
    expect(coords(app,branch)[0]).toEqual({lon:20,lat:6});
    await roundtrip(app,before);
    expect(areaRecord(app)).toEqual(area);
    await select(app,branch,'tool-edit.vertex');
    before=manifest(app);
    await app.rightClick('map-input-layer',20,6);
    const unshare=screen.getByTestId('context-menu').querySelector<HTMLElement>('[data-item-kind="unshare"]');
    expect(unshare).not.toBeNull();act(()=>{fireEvent.click(unshare!);});await app.flush();
    expect(ids(app,fid('l'))[2]).not.toBe(ids(app,branch)[0]);
    expect(coords(app,branch)[0]).toEqual(coords(app,fid('l'))[2]);
    await roundtrip(app,before);
    expect(areaRecord(app)).toEqual(area);
    await select(app,branch,'tool-edit.vertex');
    before=manifest(app);
    await app.drag([20,6],[30,15]);
    expect(coords(app,fid('l'))[2]).toEqual({lon:20,lat:6});
    expect(coords(app,branch)[0]).toEqual({lon:30,lat:15});
    await roundtrip(app,before);
    expect(areaRecord(app)).toEqual(area);
    await select(app,fid('l'),'tool-edit.vertex');
    before=manifest(app);
    await app.drag([-35,0],[-35,-12]);
    expect(coords(app,fid('l'))).toContainEqual({lon:-35,lat:-12});
    expect(ids(app,fid('l'))).toHaveLength(4);
    await roundtrip(app,before);
    expect(areaRecord(app)).toEqual(area);
    await select(app,fid('l'),'tool-edit.vertex');
    before=manifest(app);
    await app.tap('map-input-layer',-35,-12);
    expect(app.store.getState().selection.vertexOwner).toBe(fid('l'));
    await app.key('Delete',{code:'Delete'});await app.click('vertex-delete-impact-confirm');
    expect(ids(app,fid('l'))).toHaveLength(3);
    await roundtrip(app,before);
    expect(areaRecord(app)).toEqual(area);
    expect(areaRecord(app)).toEqual(area);
    await zipRoundtrip(app);
  });

  it('属性・錨作成/写し/削除・検索/通史・終了/削除、保存再開で別地物不変',async()=>{
    const app=await mount(fixture(mixed));
    await app.moveTo(1150);await app.click('mode-view');
    const area=areaRecord(app);
    for(const [id,kind] of [[fid('p'),'point'],[fid('l'),'line']] as const){
      await checkProperties(app,id,kind);
      let before=manifest(app);
      await app.key('k',{ctrlKey:true,code:'KeyK'});
      expect(historyFor(app,id).series.entries.map(e=>e.start.year)).toEqual([1000,1150]);
      await roundtrip(app,before);
      expect(areaRecord(app)).toEqual(area);
      await app.moveTo(1300);await select(app,id);
      before=manifest(app);
      act(()=>{
        fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel),{target:{value:'改名'+kind}});
        fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.kindLabelLabel),{target:{value:'種類'+kind}});
        fireEvent.change(screen.getByLabelText(STYLE_STRINGS.fillColorLabel),{target:{value:'#aabbcc'}});
      });await app.flush();
      await app.click('save-button');
      expect(feature(app,id)?.attributes.name).toBe('改名'+kind);
      expect(feature(app,id)?.kindLabel).toBe('種類'+kind);
      expect(feature(app,id)?.color.fillColor).toBe('#aabbcc');
      await roundtrip(app,before);
      expect(areaRecord(app)).toEqual(area);
      await select(app,id);
      before=manifest(app);
      await openAnchor(app,id,1300);
      await app.click('anchor-edit-name-older');
      await app.click('anchor-edit-confirm');
      expect(feature(app,id)?.attributes.name).toBe(feature(app,id,1150)?.attributes.name);
      expect(feature(app,id)?.kindLabel).toBe('種類'+kind);
      await roundtrip(app,before);
      expect(areaRecord(app)).toEqual(area);
      await select(app,id);
      before=manifest(app);
      const e=historyFor(app,id).series.entries.find(e=>e.start.year===1150)!;
      if(!screen.getByTestId<HTMLDetailsElement>('anchor-section').open) await app.click('anchor-section-summary');
      if(screen.getByTestId('anchor-row-'+e.anchor.id).getAttribute('aria-selected')!=='true')
        await app.click('anchor-row-'+e.anchor.id);
      if(!screen.getByTestId<HTMLDetailsElement>('anchor-interval-'+e.anchor.id).open)
        await app.click('anchor-interval-summary-'+e.anchor.id);
      await app.click('anchor-interval-delete-'+e.anchor.id);
      await app.click('anchor-delete-impact-confirm');
      expect(historyFor(app,id).series.entries.map(e=>e.start.year)).toEqual([1000,1300]);
      await roundtrip(app,before);
      expect(areaRecord(app)).toEqual(area);
      await app.moveTo(1150);
    }
    await app.moveTo(1300);await app.click('sidebar-tab-list');await app.click('list-mode-current');
    await typeInto(app,'unified-list-filter','種類line');
    expect(app.has('ledger-row-l')).toBe(true);
    expect(app.has('ledger-row-p')).toBe(false);
    await app.click('list-mode-history');
    const l1300=historyFor(app,fid('l')).series.entries.find(e=>e.start.year===1300)!;
    expect(app.has('event-list-item-'+l1300.anchor.id)).toBe(true);
    await typeInto(app,'unified-list-filter','');
    await app.click('list-mode-current');
    await app.click('sidebar-tab-properties');
    await app.moveTo(1400);await select(app,fid('p'));
    let before=manifest(app);
    await app.click('end-here');if(app.has('end-here-impact-confirm'))await app.click('end-here-impact-confirm');
    expect(feature(app,fid('p'))).toBeUndefined();
    expect(feature(app,fid('p'),1300)).toBeDefined();
    expect(feature(app,fid('l'))).toBeDefined();
    await roundtrip(app,before);
    expect(areaRecord(app)).toEqual(area);
    await select(app,fid('l'));
    before=manifest(app);
    await app.key('Delete',{code:'Delete'});await app.click('delete-impact-confirm');
    expect(root(app).histories.some(h=>h.featureId===fid('l'))).toBe(false);
    expect(feature(app,fid('p'),1300)).toBeDefined();
    await roundtrip(app,before);
    expect(areaRecord(app)).toEqual(area);
    expect(areaRecord(app)).toEqual(area);
    await zipRoundtrip(app);
  });
});

describe('Q349 日付変更線の線と点・面の独立',()=>{
  it.each([false,true])('面混在=%s: 線全体の移動は共有線に効き、同じ座標の点・面に効かない',async mixed=>{
    const v=[createVertex(asVertexId('seam0'),{lon:175,lat:20}),createVertex(asVertexId('seam1'),{lon:-175,lat:20}),createVertex(asVertexId('seam2'),{lon:-165,lat:25})];
    const w=createVertex(asVertexId('branch1'),{lon:-145,lat:35});
    const p=createVertex(asVertexId('point0'),{lon:-165,lat:25});
    const l=createLineFeature(fid('l'),createBasicAttributes('海路',0,1),color,v.map(x=>x.id));
    const b=createLineFeature(fid('b'),createBasicAttributes('支線',0,1),color,[v[2]!.id,w.id]);
    const point=createPointFeature(fid('p'),createBasicAttributes('独立港',0,1),color,p.id);
    const a=leafTile('a',-165,25,15,15);
    const app=await mount({...buildEmptyProject(),histories:[
      history('l',[1000,1300].map(year=>({year,features:[l],vertices:v}))),
      history('b',[1000,1300].map(year=>({year,features:[b],vertices:[v[2]!,w]}))),
      history('p',[1000,1300].map(year=>({year,features:[point],vertices:[p]}))),
      ...(mixed?[history('a',[{year:1000,features:[a.feature],vertices:a.vertices}])]:[])
    ]});
    await app.moveTo(1150);await app.click('mode-view');await select(app,fid('l'),'tool-edit.move',180);
    const area=areaRecord(app);
    const initialPoint=coords(app,fid('p'));
    // 画面で実際に見ている経度の周回へ入力点を合わせる。
    const center=(window as unknown as {__E2E__:{screenToWorld(x:number,y:number):{lon:number}}}).__E2E__.screenToWorld(400,300).lon;
    const around=(lon:number)=>lon+360*Math.round((center-lon)/360);
    const before=manifest(app);
    await app.drag([around(180),20],[around(180)+5,25]);
    expect(coords(app,fid('l'))).toEqual([{lon:-180,lat:25},{lon:-170,lat:25},{lon:-160,lat:30}]);
    expect(coords(app,fid('b'))).toEqual([{lon:-160,lat:30},{lon:-145,lat:35}]);
    expect(coords(app,fid('p'))).toEqual(initialPoint);
    expect(coords(app,fid('l'),1000)).toEqual(v.map(x=>x.coordinate));
    expect(coords(app,fid('l'),1300)).toEqual(coords(app,fid('l')));
    expect(coords(app,fid('b'),1300)).toEqual(coords(app,fid('b')));
    expect(areaRecord(app)).toEqual(area);
    await roundtrip(app,before);
    // 点・線とも種別フィルタで個別に切り替えられる。
    await app.click('tool-edit.select');
    act(()=>app.store.getState().setActiveFeature(null));await app.flush();
    const drawnIds=()=>{
      const state=app.store.getState();
      return buildCommittedFeatures(state.domain,state.currentTime,null,state.displayControl,state.filter).map(f=>f.id).sort();
    };
    const drawnAll=['b','l','p',...(mixed?['a']:[])].sort();
    expect(drawnIds()).toEqual(drawnAll);
    await app.click('option-display-button');
    await app.click('display-filter-kind-point');
    expect(screen.getByTestId('display-filter-kind-point')).not.toBeChecked();
    expect(screen.getByTestId('display-filter-kind-line')).toBeChecked();
    expect(drawnIds()).toEqual(drawnAll.filter(id=>id!=='p'));
    await app.click('display-filter-kind-point');
    await app.click('display-filter-kind-line');
    expect(screen.getByTestId('display-filter-kind-point')).toBeChecked();
    expect(screen.getByTestId('display-filter-kind-line')).not.toBeChecked();
    expect(drawnIds()).toEqual(drawnAll.filter(id=>id!=='l'&&id!=='b'));
    await app.click('display-filter-kind-line');
    expect(drawnIds()).toEqual(drawnAll);
    await app.click('option-display-button');
    await zipRoundtrip(app);
  });
});

describe('B1316: 階層を持たない地物は個別の深さの対象にしない',()=>{
  it.each([[false,'p'],[false,'l'],[true,'p'],[true,'l']] as const)('面混在=%s 対象=%s: 空のフォーカスを作らない',async (mixed,target)=>{
    const app=await mount(fixture(mixed));
    await app.moveTo(1150);
    if(mixed){
      act(()=>app.store.getState().setActiveFeature(fid('a')));await app.flush();
      await app.click('option-depth-button');await app.click('depth-focus-apply');
      expect(app.store.getState().displayControl.focus.originId).toBe(fid('a'));
      await app.click('option-depth-button');
    }
    const before=app.store.getState().displayControl;
    const draw=(control:typeof before)=>buildCommittedFeatures(root(app),app.store.getState().currentTime,null,control);
    const drawn=draw(before);
    act(()=>app.store.getState().setActiveFeature(fid(target)));await app.flush();
    await app.click('option-depth-button');
    const button=screen.getByTestId('depth-focus-apply');
    act(()=>{fireEvent.click(button);});await app.flush();
    const after=app.store.getState().displayControl;
    // 表示の実体も変わらず、元の面フォーカスを壊さない。
    expect(draw(after)).toEqual(drawn);
    expect(after).toBe(before);
    expect(button).toBeDisabled();
    expect(button.getAttribute('title')).toContain('点情報・線情報');
    for(const control of ['depth-focus-clear','depth-focus-depth','depth-focus-emphasize'])
      expect(screen.getByTestId(control).hasAttribute('disabled')).toBe(!mixed);
    await app.click('option-depth-button');
  });
});

describe('Q349 独立性と頂点数の下限',()=>{
  it('点・線を覆う面を動かし、終了し、削除しても、点・線の全記録は変わらない',async()=>{
    const app=await mount(fixture(true));
    await app.moveTo(1150);await app.click('mode-view');await select(app,fid('a'),'tool-edit.move');
    const independent=()=>manifest(app).histories.filter(h=>h.featureId!==fid('a'));
    const expected=independent();
    let before=manifest(app);
    // 面だけが占める場所。点・線の上を押さない。
    await app.drag([0,-15],[7,-10]);
    expect(independent()).toEqual(expected);
    await roundtrip(app,before);
    await app.moveTo(1300);await select(app,fid('a'));
    before=manifest(app);
    await app.click('end-here');if(app.has('end-here-impact-confirm'))await app.click('end-here-impact-confirm');
    expect(feature(app,fid('a'))).toBeUndefined();
    expect(independent()).toEqual(expected);
    await roundtrip(app,before);
    await app.moveTo(1200);await select(app,fid('a'));
    before=manifest(app);
    await app.key('Delete',{code:'Delete'});await app.click('delete-impact-confirm');
    expect(root(app).histories.some(h=>h.featureId===fid('a'))).toBe(false);
    expect(independent()).toEqual(expected);
    await roundtrip(app,before);
    await zipRoundtrip(app,true);
  });

  it.each([false,true])('面混在=%s: 2点未満の線・1点未満の点を消しても次の錨は残る',async mixed=>{
    const initial=fixture(mixed);
    const app=await mount({...initial,histories:initial.histories.map(h=>{
      if(h.featureId===fid('a'))return h;
      const snapshot=h.series.entries[0]!.anchor.snapshot;
      return history(String(h.featureId),[1000,1300].map(year=>({
        year,features:snapshot.features,vertices:[...snapshot.vertices.byId.values()],
      })));
    })});
    await app.moveTo(1150);await app.click('mode-view');
    for(const [id,at] of [[fid('l'),[-50,0]], [fid('p'),[-20,15]]] as const){
      const old1300=coords(app,id,1300);
      await select(app,id,'tool-edit.vertex');
      const before=manifest(app);
      if(id===fid('l')){
        act(()=>app.store.getState().replaceVertexSelection(id,ids(app,id).slice(0,2)));await app.flush();
      }else{
        await app.tap('map-input-layer',at[0],at[1]);
      }
      expect(app.store.getState().selection.vertexOwner).toBe(id);
      await app.key('Delete',{code:'Delete'});
      expect(app.text('vertex-delete-impact')).toContain('1300年');
      await app.click('vertex-delete-impact-confirm');
      expect(feature(app,id)).toBeUndefined();
      expect(coords(app,id,1300)).toEqual(old1300);
      await roundtrip(app,before);
    }
    await zipRoundtrip(app);
  });
});
