// Q102: 実 App の複数の確定入口をつなぎ、各手で記録・履歴・ZIP 往復を照合する。
// jsdom の検査台を使用する。描画・OS・IPC の外側は模擬し、保存要求を本物の ZIP 処理へ渡す。
// 通常実行は固定種と境界例。GIMOZA_Q102_EXPLORE=1 で探索種もすべて再実行できる。
import { act, cleanup, fireEvent, screen, waitFor as waitForDom } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { createColorInfo } from '../domain/attributes';
import { createCoordinate } from '../domain/coordinate';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { FEATURE_KIND, referencedVertexIds, type Feature, type LeafFeature } from '../domain/feature';
import { checkConsistency, serialize, type DomainProject, type Manifest } from '../domain/persistence';
import { timePointYear as y } from '../domain/time/time-point';
import { getCalendar } from '../domain/time/calendar';
import { loadTmapBytes } from '../shell/io/load';
import { buildTmap } from '../shell/io/tmap';
import type { LoadResponse, SaveRequest, SaveResponse } from '../shell/ipc/contract';
import { RESOLVED_STRINGS } from './conflict/strings';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featureByIdAt, featuresAt, leafAtPoint, verticesAt } from './live-lookup';
import { COMMAND_ID } from './shell/commands';
import { MENU_ITEM_LABELS } from './shell/strings';
import { EDIT_MODE } from './state/session';
import type { SessionStore } from './state/store';

const captured=vi.hoisted(()=>({stores:[] as unknown[]}));
vi.mock('./state/store',async(importActual)=>{
  const actual=await importActual<typeof import('./state/store')>();
  return {...actual,createSessionStore:(options:never)=>{
    const store=actual.createSessionStore(options);captured.stores.push(store);return store;
  }};
});
afterEach(()=>{cleanup();vi.restoreAllMocks();captured.stores.length=0;});
vi.setConfig({testTimeout:60_000});
const waitFor=<T,>(check:()=>T|Promise<T>):Promise<T>=>waitForDom(check,{timeout:5000});

const cal=getCalendar('gregorian');
const manual=createColorInfo(false,'#102030','#405060','#708090');
const years=[1000,1200,1400];
type Root=DomainProject;
type Kind='split'|'merge'|'reparent'|'interval'|'anchorDelete'|'anchorEdit'|'overlap';
type Variant='ocShapeOlder'|'ocShapeNewer'|'ocDelete'|'pName'|'pInterval'|'pDelete';
type Op={kind:Kind;pick:number;variant?:Variant};
const path='/tmp/q102.gimoza';
const recorded=(root:Root):Manifest=>structuredClone(serialize(root));
const root=(app:AppBench):Root=>app.store.getState().domain;
const row=(p:Root,id:string)=>p.histories.find(h=>h.featureId===fid(id))!;
function named(f:Feature,name:string):Feature{return {...withName(f,name),color:manual};}
function series(id:string,tile:ReturnType<typeof leafTile>):Root['histories'][number]{
  return history(id,years.map(year=>({year,features:[named(tile.feature,id+'@'+year)],vertices:tile.vertices})));
}
function fixture(direct=false,gap=false):Root{
  const a=leafTile('A',-60,-20,20,20);
  const b=leafTile('B',-40,-20,20,20,undefined,[a]);
  const t=leafTile('T',10,-20,10,10);
  const p1=leafTile('P1',30,-20,10,10,'P');
  const p2=leafTile('P2',40,-20,10,10,'P',[p1]);
  const ob=leafTile('OB',70,-20,10,10);
  const oc=leafTile('OC',80,-20,10,10,undefined,[ob]);
  const wide=leafTile('OC',72,-20,18,10);
  const watch=leafTile('W',-130,20,15,10);
  const watch2=leafTile('W2',-105,25,8,8);
  return {...buildEmptyProject(),histories:[
    series('A',a),series('B',b),gap?history('T',years.map((year,i)=>({year,...(i===2?{}:{end:year+100}),features:[named(t.feature,'T@'+year)],vertices:t.vertices}))):series('T',t),
    direct?history('P1',years.map(year=>({year,features:[{...named(p1.feature,'P@'+year+' 直轄領'),directDomain:true}],vertices:p1.vertices}))):series('P1',p1),
    series('P2',p2),
    history('P',years.map(year=>({year,features:[named(aggregate('P',['P1','P2']),'P@'+year)],vertices:[]}))),
    history('OB',[{year:1000,end:1200,features:[named(ob.feature,'OB')],vertices:ob.vertices}]),
    history('OC',[
      {year:1000,features:[named(oc.feature,'OC')],vertices:oc.vertices},
      {year:1300,features:[named(wide.feature,'OC広')],vertices:wide.vertices},
    ]),
    series('W',watch),series('W2',watch2),
  ]};
}
function noChildren(value:unknown):unknown {
  if(Array.isArray(value))return value.map(noChildren);
  if(value!==null&&typeof value==='object'){
    return Object.fromEntries(Object.entries(value).filter(([key])=>key!=='childIds').map(([key,v])=>[key,noChildren(v)]));
  }
  return value;
}
function changePaths(a:unknown,b:unknown,key=''):string[]{
  if(Object.is(a,b))return [];
  if(typeof a!==typeof b||a===null||b===null||typeof a!=='object'||typeof b!=='object')return [key||'/'];
  const aa=Object.entries(a),bb=new Map(Object.entries(b));
  return [...aa.flatMap(([k,v])=>bb.has(k)?changePaths(v,bb.get(k),key+'/'+k):[key+'/'+k]),
    ...[...bb.keys()].filter(k=>!aa.some(([n])=>n===k)).map(k=>key+'/'+k)];
}
async function menu(app:AppBench,which:'edit'|'file',command:keyof typeof MENU_ITEM_LABELS):Promise<void>{
  await app.click('menu-'+which);
  const item=screen.getAllByRole('menuitem').find(e=>e.textContent?.startsWith(MENU_ITEM_LABELS[command]));
  expect(item,command).toBeDefined();
  expect(item,command).not.toBeDisabled();
  act(()=>{fireEvent.click(item!);});await app.flush();
}
async function editingAt(app:AppBench,year:number):Promise<void>{
  if(app.store.getState().mode===EDIT_MODE.View)await app.click('mode-view');
  expect(app.store.getState().mode).toBe(EDIT_MODE.Edit);
  // 実際の確定用の道具を選んでから操作。取り残した下書きは黙って先に進めない。
  if(app.text('app-active-tool')!=='edit.select')await app.click('tool-edit.select');
  await app.moveTo(year);
}
async function select(app:AppBench,id:string):Promise<void>{
  act(()=>app.store.getState().setGlobalDepth(id==='P'?0:1));await app.flush();
  const lon=id==='T'?15:id==='P'?35:id==='OC'?85:75;
  await app.tap('map-input-layer',lon,-15);
  expect(app.text('app-active-feature')).toBe(id);
  await app.click('sidebar-tab-properties');
}
async function openDetails(app:AppBench,detail:string,summary:string):Promise<void>{
  const element=screen.getByTestId<HTMLDetailsElement>(detail);
  if(!element.open)await app.click(summary);
}
async function chooseAnchor(app:AppBench,id:string,anchor:string):Promise<void>{
  await select(app,id);
  await openDetails(app,'anchor-section','anchor-section-summary');
  if(screen.getByTestId('anchor-row-'+anchor).getAttribute('aria-selected')!=='true')await app.click('anchor-row-'+anchor);
  expect(screen.getByTestId('anchor-row-'+anchor)).toHaveAttribute('aria-selected','true');
}
async function type(app:AppBench,id:string,value:string):Promise<void>{
  act(()=>{fireEvent.change(screen.getByTestId(id),{target:{value}});});await app.flush();
}
async function confirm(app:AppBench,id:string):Promise<void>{
  await waitFor(()=>expect(screen.getByTestId(id)).not.toBeDisabled());
  await app.click(id);
}
const noResolutionChange=(app:AppBench)=>app.text('statusbar-result').includes(RESOLVED_STRINGS.unchanged);
function policies():HTMLInputElement[]{
  return [...(screen.queryByTestId('conflict-dialog')?.querySelectorAll<HTMLInputElement>('input[type="radio"][data-testid^="policy-"]')??[])];
}
async function resolveConflictRound(app:AppBench,before:Root,pick:number):Promise<void>{
  const options=policies();
  if(options.length===0)throw Error('No conflict options');
  const groups=new Map<string,HTMLInputElement[]>();
  for(const el of options){const list=groups.get(el.name)??[];list.push(el);groups.set(el.name,list);}
  for(const list of groups.values()){
    act(()=>{fireEvent.click(list[pick%list.length]!);});await app.flush();
  }
  const current=screen.getByTestId('conflict-dialog');
  const keys=options.map(el=>el.dataset.testid).join('|');
  await confirm(app,'conflict-apply');
  // 解決中に別の年の重なりが見つかると次の板が出る。閉じた一瞬だけで確定とは数えない。
  await waitFor(()=>{
    const modal=screen.queryByTestId('conflict-dialog'),next=policies();
    expect(root(app)!==before||modal===null||modal!==current||next.map(el=>el.dataset.testid).join('|')!==keys||
      next.length>0&&next.every(el=>!el.checked)).toBe(true);
  });
}
const seedRng=(seed:number)=>(n:number)=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)%n);
function operations(seed:number):Op[]{
  const rnd=seedRng(seed);
  const kinds:Kind[]=['split','merge','reparent','interval','anchorDelete','anchorEdit','overlap'];
  if(seed%2===0)kinds.push('reparent');
  if(seed%3===0)kinds.push('anchorEdit');
  for(let i=kinds.length-1;i>0;i--){const j=rnd(i+1);[kinds[i],kinds[j]]=[kinds[j]!,kinds[i]!];}
  return kinds.map(kind=>({kind,pick:rnd(1000)}));
}
// 所属や共有境界から変更が波及する可能性がある一群を、保守的に同じ区域とする。
// 他区域の全履歴（W/W2 はどの手でも対象外）を比較する。対象区域にも触らない錨はあり得るが、
// この比較だけでは波及先を個々の錨まで断定しない。
type Region='geometry'|'affiliation'|'overlap'|'watch';
const regions:Record<string,Region>={A:'geometry',B:'geometry',T:'affiliation',P:'affiliation',P1:'affiliation',P2:'affiliation',OB:'overlap',OC:'overlap',W:'watch',W2:'watch'};
function variantOperations(seed:number):Op[]{
  return operations(seed).map((op,i):Op=>{
    if(op.kind==='anchorEdit')return {...op,variant: i%3===0?'pName':seed%2===0?'ocShapeOlder':'ocShapeNewer'};
    if(op.kind==='anchorDelete')return {...op,variant:seed%2===0?'pDelete':'ocDelete'};
    if(op.kind==='interval'&&seed%3===0)return {...op,variant:'pInterval'};
    return op;
  });
}
function regionOf(op:Op):Region{return op.kind==='split'||op.kind==='merge'?'geometry':op.kind==='overlap'||op.variant?.startsWith('oc')?'overlap':'affiliation';}
const probes=[-58,-54,-46,-42,-38,-34,-26,-22].map(lon=>({lon,lat:-10}));
function geoPicks(p:Root,year:number){
  const found=new Map<string,{lon:number;lat:number}>();
  for(const point of probes){
    const id=leafAtPoint(p,y(year),createCoordinate(point.lon,point.lat));
    if(id!==null&&!found.has(id))found.set(id,point);
  }
  return [...found.entries()];
}
const bounds=(p:Root,f:LeafFeature,year:number)=>{
  const vs=verticesAt(p,y(year));
  const points=referencedVertexIds(f).map(id=>vs.byId.get(id)!.coordinate);
  return {west:Math.min(...points.map(c=>c.lon)),east:Math.max(...points.map(c=>c.lon)),
    south:Math.min(...points.map(c=>c.lat)),north:Math.max(...points.map(c=>c.lat))};
};
type OpResult=false|{kind:Kind;rounds:number}|{refusal:string}|{noop:string;rounds:number};
async function operation(app:AppBench,op:Op,step:number):Promise<OpResult>{
  const before=root(app);
  let verify: (()=>void)|undefined;
  const year=[1100,1250,1450][op.pick%3]!;
  if(op.kind==='split'||op.kind==='merge'){
    await editingAt(app,year);
    const picks=geoPicks(before,year);
    const leafCount=(p:Root)=>featuresAt(p,y(year)).filter(f=>f.kind===FEATURE_KIND.Leaf).length;
    verify=()=>expect(leafCount(root(app))).toBe(leafCount(before)+(op.kind==='split'?1:-1));
    if(op.kind==='split'){
      const candidates=picks.flatMap(([id,probe])=>{
        const f=featureByIdAt(before,y(year),fid(id));
        return f?.kind===FEATURE_KIND.Leaf?[{probe,f,box:bounds(before,f,year)}]:[];
      }).sort((a,b)=>(b.box.east-b.box.west)-(a.box.east-a.box.west));
      const next=candidates[0];
      if(next===undefined||next.box.east-next.box.west<7)return false;
      const {box,probe}=next;
      const lon=box.west+(box.east-box.west)*(op.pick%2===0?0.4:0.6);
      await app.click('tool-edit.knife');
      await app.tap('knife-input-layer',probe.lon,probe.lat);
      await app.tap('knife-input-layer',lon,box.north+3);
      await app.tap('knife-input-layer',lon,box.south-3);
      if(screen.getByTestId<HTMLButtonElement>('knife-confirm-cut').disabled)return false;
      await app.click('knife-confirm-cut');
      await waitFor(()=>expect(app.has('knife-confirm-inheritor')||app.has('conflict-dialog')||root(app)!==before).toBe(true));
      if(app.has('knife-confirm-inheritor')){
        await app.click('knife-confirm-inheritor');
        await waitFor(()=>expect(app.has('add-name')||app.has('conflict-dialog')||root(app)!==before).toBe(true));
        if(app.has('add-name')){await type(app,'add-name','split-'+step);await confirm(app,'add-save');}
      }
    }else{
      if(picks.length<2)return false;
      const index=op.pick%(picks.length-1);
      await app.click('tool-edit.merge');
      for(const [,probe] of [picks[index]!,picks[index+1]!])await app.tap('merge-input-layer',probe.lon,probe.lat);
      await confirm(app,'merge-confirm');
      await waitFor(()=>expect(app.has('merge-options-dialog')).toBe(true));
      await app.click('merge-parent-none');
      if(op.pick%2===0){await app.click('merge-property-new');await type(app,'merge-property-new-name','merge-'+step);}
      else await app.click('merge-property-inherit');
      await confirm(app,'merge-options-confirm');
      await waitFor(()=>expect(!app.has('merge-options-dialog')||app.has('conflict-dialog')).toBe(true));
    }
  }else if(op.kind==='reparent'){
    const target=featureByIdAt(before,y(year),fid('T'));
    if(target===undefined||target.parentId!==fid('P')&&featureByIdAt(before,y(year),fid('P'))===undefined)return false;
    verify=()=>expect(featureByIdAt(root(app),y(year),fid('T'))?.parentId).toBe(target.parentId===fid('P')?undefined:fid('P'));
    await editingAt(app,year);
    // 集約の P を地図で選択できる深さ、次に現在の所属と逆の操作を選ぶ。
    act(()=>app.store.getState().setGlobalDepth(target.parentId===fid('P')?1:0));await app.flush();
    await app.click('tool-edit.reparent');await app.tap('reparent-input-layer',15,-15);
    if(target.parentId!==fid('P'))await app.tap('reparent-input-layer',35,-15);
    await confirm(app,'reparent-confirm');
    if(target.parentId===fid('P'))await app.click('reparent-parent-none');
    await confirm(app,'reparent-options-confirm');
    await waitFor(()=>expect(!app.has('reparent-options-dialog')||app.has('conflict-dialog')).toBe(true));
  }else if(op.kind==='overlap'){
    await editingAt(app,1150);
    await select(app,'OB');
    const ended=row(before,'OB').series.entries[0]!;
    if(ended.end===null)return false;
    const anchor=ended.anchor.id;
    await openDetails(app,'anchor-section','anchor-section-summary');
    await openDetails(app,'anchor-interval-'+anchor,'anchor-interval-summary-'+anchor);
    await app.click('anchor-interval-end-'+anchor+'-clear');
    await confirm(app,'save-button');
    // OC の後の錨を先に消した／形を写した場合は、延ばしても重ならないことがある。
    await waitFor(()=>expect(app.has('conflict-dialog')||root(app)!==before).toBe(true));
  }else{
    const id=op.variant?.startsWith('oc')?'OC':op.variant?.startsWith('p')?'P':'T';
    const entries=row(before,id).series.entries;
    if(entries.length<2)return false;
    const nameOf=(entry:typeof entries[number])=>entry.anchor.snapshot.features.find(f=>f.id===fid(id))?.attributes.name;
    const shapeCopy=op.variant==='ocShapeOlder'||op.variant==='ocShapeNewer';
    const newer=op.variant==='ocShapeNewer';
    const editable=entries.map((entry,i)=>({entry,i})).filter(({entry,i})=>{
      if(op.kind!=='anchorEdit')return i>0;
      const source=entries[newer?i+1:i-1];if(source===undefined)return false;
      return shapeCopy||nameOf(entry)!==nameOf(source);
    });
    const selected=editable[op.pick%editable.length];
    if(selected===undefined)return false;
    const {entry,i}=selected;
    if(featureByIdAt(before,entry.start,fid(id))===undefined)return false;
    await editingAt(app,entry.start.year);
    await chooseAnchor(app,id,entry.anchor.id);
    if(op.kind==='anchorEdit'){
      const source=entries[newer?i+1:i-1]!;
      await app.click('anchor-edit-open-'+entry.anchor.id);
      const choice='anchor-edit-'+(shapeCopy?'shape':'name')+'-'+(newer?'newer':'older');
      const button=screen.queryByTestId<HTMLButtonElement>(choice);
      if(button===null||button.disabled){await app.click('anchor-edit-cancel');return false;}
      await app.click(choice);
      if(!shapeCopy)verify=()=>expect(featureByIdAt(root(app),entry.start,fid(id))?.attributes.name).toBe(nameOf(source));
      await confirm(app,'anchor-edit-confirm');
      await waitFor(()=>expect(!app.has('anchor-edit')||app.has('conflict-dialog')).toBe(true));
    }else{
      await openDetails(app,'anchor-interval-'+entry.anchor.id,'anchor-interval-summary-'+entry.anchor.id);
      if(op.kind==='interval'){
        const next=entries[i+1]?.start.year??2000;
        const newYear=entry.start.year+5;
        if(newYear>=next||entry.end!==null&&newYear>=entry.end.year)return false;
        await type(app,'anchor-interval-start-'+entry.anchor.id+'-year',String(newYear));
        await confirm(app,'save-button');
      }else{
        verify=()=>expect(row(root(app),id)?.series.entries.some(e=>e.anchor.id===entry.anchor.id)??false).toBe(false);
        const deleteButton=screen.getByTestId<HTMLButtonElement>('anchor-interval-delete-'+entry.anchor.id);
        if(deleteButton.disabled)return false;
        await app.click('anchor-interval-delete-'+entry.anchor.id);
        if(!app.has('anchor-delete-impact-confirm')){
          // B255/B74/B346 の既存の断りは、影響確認の板を開く前に欄で言う。
          const refusal=app.text('anchor-interval-message-'+entry.anchor.id);
          expect(root(app)).toBe(before);
          expect(refusal).not.toBe('');
          return {refusal};
        }
        await confirm(app,'anchor-delete-impact-confirm');
      }
    }
  }
  let rounds=0;
  for(;;){
    try{
      await waitFor(()=>expect(root(app)!==before||app.has('conflict-dialog')||rounds>0&&noResolutionChange(app)).toBe(true));
    }catch(error){
      const visible=['statusbar-result','option-bar-next-step','knife-message','knife-rejected','anchor-edit','conflict-dialog','app-active-tool','app-can-undo'];
      throw Error('確定の記録が変わらない '+JSON.stringify(Object.fromEntries(visible.map(id=>[id,app.text(id)]))),{cause:error});
    }
    if(root(app)!==before)break;
    if(!app.has('conflict-dialog')&&noResolutionChange(app))return {noop:app.text('statusbar-result'),rounds};
    if(rounds>=8)throw Error('重なりの解決が8回で終わらない');
    await resolveConflictRound(app,before,op.pick+rounds);
    rounds++;
  }
  if(rounds===0)verify?.();
  // 「overlap」の手順でも実際の板が出なかった場合は存続期間編集として数える。
  return {kind:op.kind==='overlap'&&rounds===0?'interval':op.kind,rounds};
}

async function roundTrip(app:AppBench,before:Manifest,after:Manifest):Promise<void>{
  // 道具は確定後の通常の入口から降り、画面のメニューで履歴を戻す。
  await app.click('tool-edit.select');
  expect(recorded(root(app))).toEqual(after);
  await menu(app,'edit',COMMAND_ID.EditUndo);
  expect(recorded(root(app))).toEqual(before);
  await menu(app,'edit',COMMAND_ID.EditRedo);
  expect(recorded(root(app))).toEqual(after);
}

async function saveZip(app:AppBench,zip:{bytes?:Uint8Array;count:number},after:Manifest):Promise<Extract<LoadResponse,{ok:true}>>{
  const beforeSave=zip.count;
  await menu(app,'file',COMMAND_ID.FileSave);
  if(app.has('overwrite-confirm'))await app.click('overwrite-confirm');
  await waitFor(()=>expect(zip.count).toBeGreaterThan(beforeSave));
  await waitFor(()=>expect(app.store.getState().projectDirty).toBe(false));
  const loaded=loadTmapBytes(path,zip.bytes!);
  if(!loaded.ok)throw Error(JSON.stringify(loaded));
  expect(loaded.manifest).toEqual(after);
  return loaded;
}
async function reopen(app:AppBench,loaded:Extract<LoadResponse,{ok:true}>,after:Manifest):Promise<void>{
  const old=root(app);
  app.api.next=async()=>loaded;
  await menu(app,'file',COMMAND_ID.FileOpen);
  await waitFor(()=>expect(app.has('repair-dialog')||root(app)!==old).toBe(true));
  expect(app.has('repair-dialog')).toBe(false);
  expect(root(app)).not.toBe(old);
  expect(recorded(root(app))).toEqual(after);
}

async function runSequence(seed:number,ops:readonly Op[],direct=false,resident=false,gap=false){
  const base=fixture(direct,gap);
  const zip:{bytes?:Uint8Array;count:number}={count:0};
  const app=await mountApp(()=>captured.stores.at(-1) as StoreApi<SessionStore<Root>>,base,({api})=>{
    const save=async(request:SaveRequest):Promise<SaveResponse>=>{
      zip.bytes=buildTmap(request);zip.count++;
      return {ok:true,path};
    };
    Object.assign(api,{save,saveAs:save});
  });
  expect(app.has('repair-dialog')).toBe(false);
  expect(recorded(root(app))).toEqual(recorded(base));
  expect(checkConsistency(root(app),cal).inconsistencies).toEqual([]);
  const membership=new Map(Object.entries(regions));
  const done:Kind[]=[];
  const childOnly:string[]=[];
  const snapshots=[recorded(root(app))];
  let lastSaved:Extract<LoadResponse,{ok:true}>|undefined;
  let declines=0,noops=0,resolutions=0,conflictRounds=0,noopRounds=0;
  const refusals:string[]=[];
  for(const [i,op] of ops.entries()){
    const before=recorded(root(app));
    const region=regionOf(op);
    const undoBefore=app.text('app-can-undo');
    try{
      const accepted=await operation(app,op,i);
      if(accepted===false||'refusal' in accepted||'noop' in accepted){
        if(accepted!==false&&'noop' in accepted){noops++;noopRounds+=accepted.rounds;}
        else{declines++;if(accepted!==false)refusals.push(accepted.refusal);}
        expect(recorded(root(app))).toEqual(before);
        // 明示的な拒否・無変更は手数として数えない。残した道具を次の手に持ち越さない。
        await app.key('Escape',{code:'Escape'});await app.key('Escape',{code:'Escape'});
        if(app.has('knife-draft-discard-yes'))await app.click('knife-draft-discard-yes');
        await app.click('tool-edit.select');
        expect(recorded(root(app))).toEqual(before);
        expect(app.text('app-can-undo')).toBe(undoBefore);
        continue;
      }
      const after=recorded(root(app));
      if(JSON.stringify(after)===JSON.stringify(before)){noops++;expect(app.text('app-can-undo')).toBe(undoBefore);continue;}
      done.push(accepted.kind);if(accepted.rounds>0)resolutions++;conflictRounds+=accepted.rounds;
      const consistency=checkConsistency(root(app),cal).inconsistencies;
      expect(consistency,'整合性').toEqual([]);
      for(const h of after.histories)if(!membership.has(h.featureId)){
        expect(['split','merge'], 'new unrelated owner '+h.featureId).toContain(op.kind);
        membership.set(h.featureId,region);
      }
      for(const h of before.histories){
        if(membership.get(h.featureId)===region)continue;
        const current=after.histories.find(a=>a.featureId===h.featureId);
        const paths=changePaths(h,current);
        // childIds の一覧だけは別班の変更対象なので、別に報告して他の差分と混同しない。
        if(paths.length>0&&changePaths(noChildren(h),noChildren(current)).length===0){
          childOnly.push(seed+':'+i+':'+h.featureId);continue;
        }
        expect(paths,'unrelated '+h.featureId).toEqual([]);
      }
      await roundTrip(app,before,after);
      lastSaved=await saveZip(app,zip,after);
      snapshots.push(after);
      if(!resident)await reopen(app,lastSaved,after);
      expect(checkConsistency(root(app),cal).inconsistencies).toEqual([]);
    }catch(error){throw new Error(`seed=${seed} step=${i} op=${JSON.stringify(op)} completed=${JSON.stringify(done)}: ${error}`,{cause:error});}
  }
  if(resident){
    // 主検査は各手で本物の「開く」を通す。こちらは反対に同じ履歴を保持したまま、
    // 列全体を往復させて、直前の1手の比較では見えない履歴の取り違えにも反証する。
    for(let i=snapshots.length-2;i>=0;i--){
      await menu(app,'edit',COMMAND_ID.EditUndo);
      expect(recorded(root(app)),`resident undo ${i}`).toEqual(snapshots[i]);
    }
    expect(app.text('app-can-undo')).toBe('0');
    for(let i=1;i<snapshots.length;i++){
      await menu(app,'edit',COMMAND_ID.EditRedo);
      expect(recorded(root(app)),`resident redo ${i}`).toEqual(snapshots[i]);
    }
    expect(app.text('app-can-redo')).toBe('0');
    if(lastSaved!==undefined)await reopen(app,lastSaved,snapshots.at(-1)!);
  }
  return {done,childOnly,attempted:ops.length,saves:zip.count,declines,noops,resolutions,conflictRounds,noopRounds,refusals,resident,gap};
}
// First known sequence, then fixed-seed operation/argument permutations.
describe('Q102 実Appの5〜10手の混在列',()=>{
  it('全入口を含む固定列',async()=>{
    const kinds:Kind[]=['split','merge','reparent','anchorEdit','interval','anchorDelete','overlap'];
    const sequence=kinds.map(kind=>({kind,pick:4}));
    const result=await runSequence(10201,sequence);
    console.log('Q102 fixed',result);
    expect(result.done).toHaveLength(7);
  });
  it.each([10202,10203,10204,10205,10206,10207,10208,10209,10210,10211,10212,10213])('乱数種 %s',async(seed)=>{
    const sequence=operations(seed);
    const result=await runSequence(seed,sequence);
    console.log('Q102 result',seed,result);
    expect(result.done.length).toBeGreaterThanOrEqual(5);
    expect(result.done.length).toBeLessThanOrEqual(10);
  });
  it.each([10214,10215,10216,10217,10218,10219,10220,10221])('重なりと錨の編集・直轄領を混ぜる乱数種 %s',async(seed)=>{
    const sequence=variantOperations(seed);
    const result=await runSequence(seed,sequence,true);
    console.log('Q102 variant result',seed,result);
    expect(result.done.length).toBeGreaterThanOrEqual(5);
    expect(result.done.length).toBeLessThanOrEqual(10);
  });
  it.each([10204,10209,10214,10221])('履歴を保持した列全体を元へ戻してやり直す %s',async(seed)=>{
    const variant=seed>=10214;
    const result=await runSequence(seed,variant?variantOperations(seed):operations(seed),variant,true);
    console.log('Q102 resident result',seed,result);
    expect(result.done.length).toBeGreaterThanOrEqual(5);
  });
});

function extendedOperations(seed:number):Op[]{
  const rnd=seedRng(seed), kinds:Kind[]=['split','merge','reparent','interval','anchorDelete','anchorEdit','overlap'];
  const sequence=[...kinds,...Array.from({length:3},()=>kinds[rnd(kinds.length)]!)];
  for(let i=sequence.length-1;i>0;i--){const j=rnd(i+1);[sequence[i],sequence[j]]=[sequence[j]!,sequence[i]!];}
  const direct=seed%2===0;
  return sequence.map((kind):Op=>{
    const pick=rnd(1000);
    if(kind==='anchorEdit'&&pick%3===0)return {kind,pick,variant:pick%2===0?'ocShapeNewer':'ocShapeOlder'};
    if(direct&&kind==='anchorEdit'&&pick%3===1)return {kind,pick,variant:'pName'};
    if(kind==='anchorDelete'&&pick%3===0)return {kind,pick,variant:'ocDelete'};
    if(direct&&kind==='anchorDelete'&&pick%3===1)return {kind,pick,variant:'pDelete'};
    if(direct&&kind==='interval'&&pick%3===0)return {kind,pick,variant:'pInterval'};
    return {kind,pick};
  });
}
describe('Q102 反証と追加の境界例',()=>{
  it('比較は別の地物の名前・頂点・開始年・錨の消失を拾い、childIdsだけを明示して分けられる',()=>{
    const manifest=recorded(fixture());
    const old=manifest.histories.find(h=>h.featureId==='W')!;
    const changed=structuredClone(old);
    changed.entries[1]!.anchor.snapshot.features[0]!.attributes.name='unexpected';
    changed.entries[2]!.anchor.snapshot.vertices[0]!.coordinate.lon+=1;
    changed.entries[0]!.start.year+=1;
    expect(changePaths(old,changed)).toEqual([
      '/entries/0/start/year','/entries/1/anchor/snapshot/features/0/attributes/name','/entries/2/anchor/snapshot/vertices/0/coordinate/lon',
    ]);
    expect(changePaths(old,undefined)).toEqual(['/']);
    const parent=manifest.histories.find(h=>h.featureId==='P')!;
    const copy=structuredClone(parent),feature=copy.entries[0]!.anchor.snapshot.features[0]!;
    if(feature.kind!=='aggregate')throw Error('fixture parent not aggregate');
    feature.childIds.reverse();
    expect(changePaths(parent,copy).length).toBeGreaterThan(0);
    expect(changePaths(noChildren(parent),noChildren(copy))).toEqual([]);
    feature.attributes.name='unexpected';
    expect(changePaths(noChildren(parent),noChildren(copy))).toContain('/entries/0/anchor/snapshot/features/0/attributes/name');
  });

  it('重なりを解決した結果の錨編集が無変更のときは履歴・記録を増やさない（探索種10258の2手）',async()=>{
    const ops=extendedOperations(10258).slice(0,2);
    const result=await runSequence(10258,ops,true,false,false);
    expect(result.done).toEqual(['overlap']);
    expect(result.noops).toBe(1);
    expect(result.noopRounds).toBe(1);
    expect(result.saves).toBe(1);
  });

  it.each([10256,10258])('遅れて出る競合・無変更を含む10手の固定種 %s',async(seed)=>{
    const result=await runSequence(seed,extendedOperations(seed),true,false,false);
    console.log('Q102 boundary result',seed,result);
    expect(result.done.length).toBeGreaterThanOrEqual(5);
    expect(result.conflictRounds).toBeGreaterThan(0);
  });
});
if(process.env.GIMOZA_Q102_EXPLORE==='1'){
  it.each(Array.from({length:24},(_,i)=>10240+i).filter(seed=>seed!==10256&&seed!==10258))('追加の探索 %s',async(seed)=>{
    const result=await runSequence(seed,extendedOperations(seed),seed%2===0,false,seed%3===0);
    console.log('Q102 extended result',seed,result);
    // 断られた操作まで「確定10回」と数えない。少なくとも5回の確定を見た列だけを採用する。
    expect(result.done.length).toBeGreaterThanOrEqual(5);
  });
}
