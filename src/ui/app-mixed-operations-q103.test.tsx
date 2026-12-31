// Q103: Q102 の入口の列を、月日・深い所属・時間の飛び地・穴と飛び地・180 度の面に広げる。jsdom の
// 実際の App と実際の ZIP の読み書きを使う。canvas・OS・IPC はテスト環境で置き換える。
// GIMOZA_Q102_EXPLORE=1 を指定すると追加のシードも実行する。
import { act, cleanup, fireEvent, screen, waitFor as waitForDom } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAnchorEntry } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { createCoordinate } from '../domain/coordinate';
import { aggregate, anchorOf, fid, leafTile, rng } from '../domain/deletion/fixtures';
import { createLeafFeature, type Feature, withColor } from '../domain/feature';
import { asRingId, asVertexId } from '../domain/ids';
import { checkConsistency, serialize, type DomainProject, type FeatureHistory, type Manifest } from '../domain/persistence';
import { createHoleRing, createShape, createTerritoryRing } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { compare } from '../domain/time/normalized';
import { timePointYear as y, timePointYearMonthDay as d, type TimePoint } from '../domain/time/time-point';
import { createVertex, type Vertex } from '../domain/vertex';
import { loadTmapBytes } from '../shell/io/load';
import { buildTmap } from '../shell/io/tmap';
import type { SaveRequest, SaveResponse } from '../shell/ipc/contract';
import { RESOLVED_STRINGS } from './conflict/strings';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench, runLabeledMenuCommand, typeInto } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { featureByIdAt, featuresAt, leafAtPoint, recordedFeaturesAt } from './live-lookup';
import { COMMAND_ID } from './shell/commands';
import { EDIT_MODE } from './state/session';
import { TIME_CHANGE_SOURCE } from './state/store';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
vi.setConfig({ testTimeout: 60_000 });
const waitFor = <T,>(check: () => T | Promise<T>): Promise<T> => waitForDom(check, { timeout: 5000 });

const cal = getCalendar('gregorian');
const manual = createColorInfo(false, '#102030', '#405060', '#708090');
const feb = d(1200, 2, 10);
const jul = d(1200, 7, 15);
const april = d(1200, 4, 15);
const june = d(1200, 6, 12);
const oct = d(1200, 10, 20);
const times = [y(1000), feb, jul, y(1400)];
type Tile = { feature: Feature; vertices: readonly Vertex[] };
type Point = readonly [number, number];
const named = (feature: Feature, name: string): Feature => withColor(withName(feature, name), manual);
const tileOf = (id: string, tile: Tile, starts = times, end: TimePoint | null = null): FeatureHistory => ({
  featureId: fid(id),
  series: { entries: starts.map((start, i) => createAnchorEntry(
    anchorOf('anchor-' + id + '-' + i, [named(tile.feature, id + '@' + i)], tile.vertices),
    start, i === starts.length - 1 ? end : null,
  )) },
});
const group = (id: string, parent?: string) =>
  tileOf(id, { feature: aggregate(id, parent), vertices: [] });

/**
 * 連合 U → 国 N → 州 P → 郡 C/E。U は直轄領 UD も持つ。G/J は1000年には下位領域が存在し、1200
 * 年には存在せず、1300年に戻る。記録は空の集約として残る。H は穴・穴内の飛び地・離れた飛び地を
 * 持ち、M1/M2 は180度をまたぐ共有境界を持つ。
 */
function fixture(): DomainProject {
  const c = leafTile('C', -55, 20, 12, 10, 'P');
  const e = leafTile('E', -43, 20, 12, 10, 'P', [c]);
  const udTile = leafTile('UD', -25, 20, 12, 10, 'U');
  if(udTile.feature.kind!=='leaf') throw Error('直轄領の材料が面ではない');
  const ud:Tile={...udTile,feature:createLeafFeature(fid('UD'),udTile.feature.attributes,manual,udTile.feature.shape,{parentId:fid('U'),directDomain:true})};
  const gl = leafTile('GL', 0, 25, 10, 10, 'G');
  const jl = leafTile('JL', 15, 25, 10, 10, 'J');
  const gap = (id: string, tile: Tile): FeatureHistory => ({
    featureId: fid(id),
    series: { entries: [
      createAnchorEntry(anchorOf('anchor-' + id + '-0', [named(tile.feature,id+'@0')],tile.vertices),y(1000),y(1100)),
      createAnchorEntry(anchorOf('anchor-' + id + '-1', [named(tile.feature,id+'@1')],tile.vertices),y(1300),null),
    ]},
  });
  const absent = (id: string): FeatureHistory => ({
    featureId: fid(id),
    series: { entries: [y(1000), y(1100), y(1300)].map((start,i) => createAnchorEntry(
      anchorOf('anchor-'+id+'-'+i,[named(aggregate(id,'U'),id+'@'+i)],[]),start,null,
    )) },
  });
  const ringTile = (id: string, rings: readonly { name: string; points: readonly Point[]; hole?: string; parent?: string }[]): Tile => {
    const vertices = rings.flatMap(r => r.points.map(([lon,lat],i) => createVertex(asVertexId(id+'-'+r.name+'-'+i),createCoordinate(lon,lat))));
    const shape = createShape(rings.map(r => {
      const rid = asRingId(id+'-'+r.name), vids = r.points.map((_,i) => asVertexId(id+'-'+r.name+'-'+i));
      return r.hole === undefined
        ? createTerritoryRing(rid,vids,r.parent === undefined ? undefined : asRingId(id+'-'+r.parent))
        : createHoleRing(rid,vids,asRingId(id+'-'+r.hole));
    }));
    return {feature:createLeafFeature(fid(id),createBasicAttributes(id,0,1),manual,shape),vertices};
  };
  const multi = (holeWest: number): Tile => ringTile('H',[
    {name:'outer',points:[[-110,-55],[-70,-55],[-70,-20],[-110,-20]]},
    {name:'hole',hole:'outer',points:[[holeWest,-45],[-80,-45],[-80,-30],[holeWest,-30]]},
    {name:'island',parent:'hole',points:[[-85,-39],[-82,-39],[-82,-35],[-85,-35]]},
    {name:'far',points:[[-65,-60],[-55,-60],[-55,-50],[-65,-50]]},
  ]);
  const h0 = multi(-99), h1 = multi(-96);
  const h: FeatureHistory = {featureId:fid('H'),series:{entries:times.map((start,i) => {
    const t=i===1?h1:h0;
    return createAnchorEntry(anchorOf('anchor-H-'+i,[named(t.feature,'H@'+i)],t.vertices),start,null);
  })}};
  const m1 = ringTile('M1',[{name:'outer',points:[[170,-10],[-170,-10],[-170,10],[170,10]]}]);
  const m2 = leafTile('M2',-170,-10,20,20,undefined,[m1]);
  const ob = leafTile('OB',70,-45,10,10), oc = leafTile('OC',80,-45,10,10,undefined,[ob]);
  const wide = leafTile('OC',72,-45,18,10);
  const w = leafTile('W',100,45,10,10);
  const cHistory=tileOf('C',c);
  const datedC:FeatureHistory={...cHistory,series:{entries:cHistory.series.entries.map((e,i)=>i===0?createAnchorEntry(e.anchor,e.start,feb):e)}};
  const udHistory = tileOf('UD',ud);
  // 直轄領の名前は上位領域の名前と一緒に決まる形を材料にする。
  const coalition = group('U');
  const direct: FeatureHistory = {...udHistory,series:{entries:udHistory.series.entries.map((entry,i) =>
    createAnchorEntry(anchorOf('anchor-UD-'+i,[named(ud.feature,'U@'+i+' 直轄領')],ud.vertices),entry.start,entry.end))}};
  return {...buildEmptyProject(),histories:[
    coalition,group('N','U'),group('P','N'),datedC,tileOf('E',e),direct,
    absent('G'),absent('J'),gap('GL',gl),gap('JL',jl),h,tileOf('M1',m1),tileOf('M2',m2),
    tileOf('OB',ob,[y(1000)],y(1200)),
    {featureId:fid('OC'),series:{entries:[
      createAnchorEntry(anchorOf('anchor-OC-0',[named(oc.feature,'OC@0')],oc.vertices),y(1000),null),
      createAnchorEntry(anchorOf('anchor-OC-1',[named(wide.feature,'OC@1')],wide.vertices),y(1300),null),
    ]}},
    tileOf('W',w),
  ]};
}

const root = (app: AppBench) => app.store.getState().domain;
const record = (p: DomainProject): Manifest => structuredClone(serialize(p));
const row = (p: DomainProject,id: string) => p.histories.find(h => h.featureId === fid(id))!;
const entry = (manifest: Manifest,id: string,anchor: string) =>
  manifest.histories.find(h => h.featureId === id)?.entries.find(e => e.anchor.id === anchor);

async function editingAt(app: AppBench, at: TimePoint, depth=4): Promise<void> {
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
async function chooseAnchor(app: AppBench,id: string,anchor: string,point: Point): Promise<void> {
  const selected=row(root(app),id).series.entries.find(e=>e.anchor.id===anchor)!;
  await select(app,id,selected.start,point);
  await openDetails(app,'anchor-section','anchor-section-summary');
  if(screen.getByTestId('anchor-row-'+anchor).getAttribute('aria-selected')!=='true') await app.click('anchor-row-'+anchor);
  expect(screen.getByTestId('anchor-row-'+anchor)).toHaveAttribute('aria-selected','true');
}
async function confirm(app: AppBench,id: string): Promise<void> {
  await waitFor(()=>expect(screen.getByTestId(id)).not.toBeDisabled());
  await app.click(id);
}
function policies(): HTMLInputElement[] {
  return [...(screen.queryByTestId('conflict-dialog')?.querySelectorAll<HTMLInputElement>('input[type="radio"][data-testid^="policy-"]')??[])];
}
async function settle(app: AppBench,before: DomainProject,pick: number): Promise<{rounds:number;committed:boolean}> {
  let rounds=0;
  for(;;){
    await waitFor(()=>expect(root(app)!==before||app.has('conflict-dialog')||
      rounds>0&&app.text('statusbar-result').includes(RESOLVED_STRINGS.unchanged), JSON.stringify(['statusbar-result','option-bar-next-step','knife-message','knife-rejected','app-active-tool','app-can-undo'].map(id=>[id,app.text(id)]))).toBe(true));
    if(root(app)!==before) return {rounds,committed:true};
    if(!app.has('conflict-dialog')) return {rounds,committed:false};
    if(rounds>=8) throw Error('重なりの解決が8回で終わらない');
    const options=policies(), groups=new Map<string, HTMLInputElement[]>();
    for(const el of options) { const list=groups.get(el.name)??[];list.push(el);groups.set(el.name,list); }
    expect(groups.size).toBeGreaterThan(0);
    for(const list of groups.values()){act(()=>fireEvent.click(list[(pick+rounds)%list.length]!));await app.flush();}
    const modal=screen.getByTestId('conflict-dialog'),keys=options.map(el=>el.dataset.testid).join('|');
    await confirm(app,'conflict-apply');
    await waitFor(()=>{const next=policies();expect(root(app)!==before||!app.has('conflict-dialog')||
      screen.queryByTestId('conflict-dialog')!==modal||next.map(el=>el.dataset.testid).join('|')!==keys||
      next.length>0&&next.every(el=>!el.checked)).toBe(true);});
    rounds++;
  }
}

type Kind='name'|'day'|'delete'|'reparent'|'detach'|'merge'|'split'|'shape'|'overlap';
type Op={kind:Kind;pick:number};
type Proof={id:string;anchor:string;kind:'name'|'day';name?:string;day?:number};
type Outcome={region:'hierarchy'|'multi'|'overlap';proof?:Proof;rounds:number;committed:boolean;dateRefusals:number};
async function operation(app: AppBench,op: Op,index:number): Promise<Outcome> {
  const before=root(app), kind=op.kind;
  let region:Outcome['region']='hierarchy', proof:Proof|undefined, dateRefusals=0;
  if(kind==='name'||kind==='day'||kind==='delete'){
    const anchor=kind==='name'?'anchor-C-2':kind==='day'?'anchor-C-1':'anchor-C-3';
    await chooseAnchor(app,'C',anchor,[-50,25]);
    if(kind==='name'){
      const es=row(before,'C').series.entries, i=es.findIndex(e=>e.anchor.id===anchor);
      const source=op.pick%2===0||es[i+1]===undefined?'older':'newer';
      const from=es[source==='older'?i-1:i+1];
      if(from===undefined) throw Error('source anchor missing');
      const name=from.anchor.snapshot.features[0]!.attributes.name;
      await app.click('anchor-edit-open-'+anchor);
      await app.click('anchor-edit-name-'+source);
      await confirm(app,'anchor-edit-confirm');
      proof={id:'C',anchor,kind:'name',name};
    }else{
      await openDetails(app,'anchor-interval-'+anchor,'anchor-interval-summary-'+anchor);
      if(kind==='day'){
        const undo=app.text('app-can-undo');
        // FR-58: 同じ年の別の錨と同じ日には移せない。断られても入力を直して確定できる。
        await typeInto(app,'anchor-interval-start-'+anchor+'-month','7');
        await typeInto(app,'anchor-interval-start-'+anchor+'-day','15');
        await app.click('save-button');
        expect(app.text('save-message')).toContain('1200年7月15日');
        expect(root(app)).toBe(before);
        expect(app.text('app-can-undo')).toBe(undo);
        dateRefusals++;
        const day=op.pick%2===0?11:8;
        await typeInto(app,'anchor-interval-start-'+anchor+'-month','2');
        await typeInto(app,'anchor-interval-start-'+anchor+'-day',String(day));
        await confirm(app,'save-button');
        proof={id:'C',anchor,kind:'day',day};
      }else{
        await app.click('anchor-interval-delete-'+anchor);
        await confirm(app,'anchor-delete-impact-confirm');
      }
    }
  }else if(kind==='reparent'){
    await editingAt(app,april);
    expect(featureByIdAt(before,april,fid('G'))).toBeUndefined();
    expect(recordedFeaturesAt(before,april).some(f=>f.id===fid('G'))).toBe(true);
    expect(featureByIdAt(before,april,fid('GL'))).toBeUndefined();
    await app.click('tool-edit.reparent');
    await app.tap('reparent-input-layer',-38,25);
    await app.tap('reparent-input-layer',5,30); // 不在の GL は選べない
    await confirm(app,'reparent-confirm');
    if(!app.has('reparent-parent-existing-pick-item-G')) await app.click('reparent-parent-existing-pick-expand-U');
    expect(app.has('reparent-parent-existing-pick-absent-G')).toBe(true);
    expect(app.has('reparent-parent-existing-pick-item-GL')).toBe(false);
    await app.click('reparent-parent-existing-pick-item-G');
    await confirm(app,'reparent-options-confirm');
  }else if(kind==='detach'){
    await editingAt(app,oct);
    expect(featureByIdAt(before,oct,fid('UD'))?.directDomain).toBe(true);
    await app.click('tool-edit.reparent');
    await app.tap('reparent-input-layer',-18,25);
    await confirm(app,'reparent-confirm');
    await app.click('reparent-parent-none');
    await confirm(app,'reparent-options-confirm');
  }else if(kind==='merge'){
    await editingAt(app,june);
    expect(featureByIdAt(before,june,fid('J'))).toBeUndefined();
    expect(featureByIdAt(before,june,fid('JL'))).toBeUndefined();
    await app.click('tool-edit.merge');
    await app.tap('merge-input-layer',175,0);
    await app.tap('merge-input-layer',20,30); // 不在の JL を結合対象として選べない
    expect(screen.getByTestId('merge-confirm')).toBeDisabled();
    await app.tap('merge-input-layer',-160,0);
    await confirm(app,'merge-confirm');
    await waitFor(()=>expect(app.has('merge-options-dialog')).toBe(true));
    await app.click('merge-parent-existing');
    const options=[...screen.getByTestId<HTMLSelectElement>('merge-parent-existing-pick').options];
    expect(options.some(o=>o.value==='J')).toBe(true);
    expect(options.some(o=>o.value==='JL')).toBe(false);
    await typeInto(app,'merge-parent-existing-pick','J');
    expect(app.has('merge-parent-absent-notice')).toBe(true);
    await app.click('merge-property-new');
    await typeInto(app,'merge-property-new-name','seam-'+index);
    await confirm(app,'merge-options-confirm');
  }else if(kind==='split'){
    region='multi';await editingAt(app,oct);
    await app.click('tool-edit.knife');
    await app.tap('knife-input-layer',-107,-37);
    const lon=op.pick%2===0?-103:-101;
    await app.tap('knife-input-layer',lon,-16);
    await app.tap('knife-input-layer',lon,-59);
    await confirm(app,'knife-confirm-cut');
    await waitFor(()=>expect(app.has('knife-confirm-inheritor')||app.has('conflict-dialog')||root(app)!==before, JSON.stringify(['knife-message','knife-rejected','statusbar-result','option-bar-next-step'].map(id=>[id,app.text(id)]))).toBe(true));
    if(app.has('knife-confirm-inheritor')){
      await app.click('knife-confirm-inheritor');
      await waitFor(()=>expect(app.has('add-name')||app.has('conflict-dialog')||root(app)!==before).toBe(true));
      if(app.has('add-name')){await typeInto(app,'add-name','hole-split-'+index);await confirm(app,'add-save');}
    }
  }else if(kind==='shape'){
    region='multi';
    await chooseAnchor(app,'H','anchor-H-1',[-107,-37]);
    await app.click('anchor-edit-open-anchor-H-1');
    await app.click('anchor-edit-shape-older');
    await confirm(app,'anchor-edit-confirm');
  }else{
    region='overlap';
    await select(app,'OB',y(1150),[75,-40]);
    await openDetails(app,'anchor-section','anchor-section-summary');
    await openDetails(app,'anchor-interval-anchor-OB-0','anchor-interval-summary-anchor-OB-0');
    await app.click('anchor-interval-end-anchor-OB-0-clear');
    await confirm(app,'save-button');
  }
  const result=await settle(app,before,op.pick);
  if(result.committed&&result.rounds===0){
    if(kind==='reparent'){
      expect(featureByIdAt(root(app),april,fid('E'))?.parentId).toBe(fid('G'));
      expect(featureByIdAt(root(app),april,fid('G'))).toBeDefined();
    }else if(kind==='detach'){
      const detached=featureByIdAt(root(app),oct,fid('UD'));
      expect(detached).toBeDefined();
      expect(detached?.parentId).toBeUndefined();
      expect(detached?.directDomain,'原則7: 元の上位領域から分離した直轄領の印').toBeUndefined();
      expect(featureByIdAt(root(app),june,fid('UD'))?.directDomain).toBe(true);
    }else if(kind==='merge'){
      const merged=featuresAt(root(app),june).find(f=>f.attributes.name==='seam-'+index);
      expect(merged?.parentId).toBe(fid('J'));
      expect(featureByIdAt(root(app),june,fid('J'))).toBeDefined();
      expect(leafAtPoint(root(app),june,createCoordinate(175,0))).toBe(merged?.id);
      expect(leafAtPoint(root(app),june,createCoordinate(-160,0))).toBe(merged?.id);
    }else if(kind==='split'){
      const left=leafAtPoint(root(app),oct,createCoordinate(-107,-37));
      const right=leafAtPoint(root(app),oct,createCoordinate(-75,-37));
      expect(left).not.toBeNull();expect(right).not.toBeNull();expect(left).not.toBe(right);
      expect(leafAtPoint(root(app),oct,createCoordinate(-90,-40)),'穴').toBeNull();
      expect(leafAtPoint(root(app),oct,createCoordinate(-83,-37)),'穴の中の飛び地').not.toBeNull();
      expect(leafAtPoint(root(app),oct,createCoordinate(-60,-55)),'離れた飛び地').not.toBeNull();
    }else if(kind==='shape'){
      const entries=row(root(app),'H').series.entries;
      const holeWest=(e:typeof entries[number])=>{
        const f=e.anchor.snapshot.features.find(f=>f.id===fid('H'));
        if(f?.kind!=='leaf') throw Error('面の錨が無い');
        const hole=f.shape.rings.find(r=>r.id===asRingId('H-hole'));
        if(hole===undefined) throw Error('穴が無い');
        return Math.min(...hole.vertexIds.map(v=>e.anchor.snapshot.vertices.byId.get(v)!.coordinate.lon));
      };
      expect(holeWest(entries.find(e=>e.anchor.id==='anchor-H-1')!)).toBe(holeWest(entries.find(e=>e.anchor.id==='anchor-H-0')!));
    }else if(kind==='delete'){
      expect(row(root(app),'C').series.entries.some(e=>e.anchor.id==='anchor-C-3')).toBe(false);
    }
  }
  return {...result,region,dateRefusals,...(proof===undefined ? {} : {proof})};
}

/**
 * FR-119 の選択項目と、FR-58 の月日を含む隣の歴史の錨との境界。ここでは C の所属・形は歴史の錨間で
 * 同じで、前後の名前は異なる。移動する日は他の歴史の錨や所属の境界をまたがない。名前だけの写しと
 * 日だけの移動では、変更した項目と FR-58 の直前の終了だけを除いて同じ区域も照合する。形・所属・削除・
 * U13 では、頂点追加や所属の繰り越しが許されるため（FR-55 の例外、原則3/4）、断定しない。
 */
function verifyAnchorScope(before: Manifest,after: Manifest,p: Proof): number {
  const original=entry(before,p.id,p.anchor), next=entry(after,p.id,p.anchor);
  expect(original).toBeDefined();expect(next).toBeDefined();
  const expected=structuredClone(original!);
  if(p.kind==='name'){
    expected.anchor.snapshot.features[0]!.attributes.name=p.name!;
  }else{
    if(expected.start.granularity!=='yearMonthDay') throw Error('月日付きの材料ではない');
    expected.start.day=p.day!;
  }
  expect(next, '選んだ錨の選んだ項目だけ').toEqual(expected);
  let checked=0;
  const own=before.histories.find(h=>h.featureId===p.id)!;
  const i=own.entries.findIndex(e=>e.anchor.id===p.anchor);
  for(const h of before.histories){
    for(const e of h.entries){
      if(h.featureId===p.id&&e.anchor.id===p.anchor) continue;
      const actual=entry(after,h.featureId,e.anchor.id);
      const allowed=structuredClone(e);
      if(p.kind==='day'&&h.featureId===p.id&&e===own.entries[i-1]&&e.end!==null){
        // FR-58: 既存の終了が移動先より後なら、直前の錨の終了を新しい開始に縮める。
        if(compare(e.end,original!.start,cal)===0||compare(e.end,expected.start,cal)>0){
          // 続いている終了は書かなくても次の開始まで有効になる。FR-58 はその有効な終了を定め、原則
          // 1/2により、明記したものと空欄のものが同じ有効な終了であれば区別しない。
          expect(actual?.end===null||actual?.end!==undefined&&compare(actual.end,expected.start,cal)===0, '直前の有効終わり').toBe(true);
          allowed.end=actual!.end;
        }
      }
      expect(actual, '未接触錨 '+h.featureId+'/'+e.anchor.id).toEqual(allowed);
      checked++;
    }
  }
  expect(after.histories.map(h=>[h.featureId,h.entries.length])).toEqual(before.histories.map(h=>[h.featureId,h.entries.length]));
  return checked;
}

const path='/tmp/q103.gimoza';
async function roundTrip(app: AppBench,zip:{bytes?:Uint8Array;count:number},before: Manifest,after: Manifest): Promise<void> {
  await app.click('tool-edit.select');
  expect(record(root(app))).toEqual(after);
  await runLabeledMenuCommand(app,'edit',COMMAND_ID.EditUndo);
  expect(record(root(app)),'undo').toEqual(before);
  await runLabeledMenuCommand(app,'edit',COMMAND_ID.EditRedo);
  expect(record(root(app)),'redo').toEqual(after);
  const beforeSave=zip.count;
  await runLabeledMenuCommand(app,'file',COMMAND_ID.FileSave);
  if(app.has('overwrite-confirm')) await app.click('overwrite-confirm');
  await waitFor(()=>expect(zip.count).toBeGreaterThan(beforeSave));
  await waitFor(()=>expect(app.store.getState().projectDirty).toBe(false));
  const loaded=loadTmapBytes(path,zip.bytes!);
  if(!loaded.ok) throw Error(JSON.stringify(loaded));
  expect(loaded.manifest,'ZIP').toEqual(after);
  const old=root(app);
  app.api.next=async()=>loaded;
  await runLabeledMenuCommand(app,'file',COMMAND_ID.FileOpen);
  await waitFor(()=>expect(app.has('repair-dialog')||root(app)!==old).toBe(true));
  expect(app.has('repair-dialog')).toBe(false);
  expect(root(app)).not.toBe(old);
  expect(record(root(app)),'open').toEqual(after);
  expect(checkConsistency(root(app),cal).inconsistencies).toEqual([]);
}
function regionFor(id:string): Outcome['region'] {
  if(id==='H') return 'multi';
  if(id==='OB'||id==='OC') return 'overlap';
  // 結合の行き先 J は連合 U の下なので、M1/M2 も所属と同じ影響区域とする。
  return 'hierarchy';
}
function related(region:Outcome['region'],id:string,known:Map<string,Outcome['region']>):boolean{
  return id!=='W'&&known.get(id)===region;
}
async function runSequence(seed: number,ops: readonly Op[]){
  const base=fixture(), zip:{bytes?:Uint8Array;count:number}={count:0};
  const app=await mountApp(latestStore,base,({api})=>{
    const save=async(request:SaveRequest):Promise<SaveResponse>=>{
      zip.bytes=buildTmap(request);zip.count++;
      return {ok:true,path};
    };
    Object.assign(api,{save,saveAs:save});
  });
  expect(app.has('repair-dialog'), app.text('repair-dialog')).toBe(false);
  expect(record(root(app))).toEqual(record(base));
  expect(checkConsistency(root(app),cal).inconsistencies).toEqual([]);
  const known=new Map(base.histories.map(h=>[String(h.featureId),regionFor(h.featureId)]));
  const done:Kind[]=[];
  let noops=0,rounds=0,anchorChecks=0,noopRounds=0,dateRefusals=0;
  for(const [i,op] of ops.entries()){
    const before=record(root(app)), undoBefore=app.text('app-can-undo');
    try{
      const result=await operation(app,op,i);
      dateRefusals+=result.dateRefusals;
      if(!result.committed){
        noops++;noopRounds+=result.rounds;
        expect(record(root(app))).toEqual(before);
        await app.click('tool-edit.select');
        expect(app.text('app-can-undo')).toBe(undoBefore);
        continue;
      }
      const after=record(root(app));
      expect(after).not.toEqual(before);
      done.push(op.kind);rounds+=result.rounds;
      expect(checkConsistency(root(app),cal).inconsistencies,'整合性').toEqual([]);
      if(result.proof!==undefined&&result.rounds===0) anchorChecks+=verifyAnchorScope(before,after,result.proof);
      for(const h of after.histories) if(!known.has(h.featureId)){
        expect(['split','merge']).toContain(op.kind);known.set(h.featureId,result.region);
      }
      for(const h of before.histories){
        if(related(result.region,h.featureId,known)) continue;
        const current=after.histories.find(a=>a.featureId===h.featureId);
        expect(current,'unrelated '+h.featureId).toEqual(h);
      }
      await roundTrip(app,zip,before,after);
    }catch(error){throw Error('seed='+seed+' step='+i+' '+JSON.stringify(op)+' done='+JSON.stringify(done)+': '+String(error),{cause:error});}
  }
  return {done,attempted:ops.length,saves:zip.count,rounds,noops,noopRounds,dateRefusals,anchorChecks};
}

function sequence(seed:number):Op[]{
  const next=rng(seed), kinds:Kind[]=['name','day','delete','reparent','detach','merge','split','shape','overlap'];
  for(let i=kinds.length-1;i>0;i--){const j=Math.floor(next()*(i+1));[kinds[i],kinds[j]]=[kinds[j]!,kinds[i]!];}
  return kinds.map(kind=>({kind,pick:Math.floor(next()*1000)}));
}
const fixed:Op[]=['name','day','reparent','merge','split','shape','delete','overlap','detach'].map(kind=>({kind:kind as Kind,pick:4}));
describe('Q103 月日・深い階層・時間の飛び地・複数輪と日付変更線',()=>{
  it('複雑な材料の固定9手',async()=>{
    const result=await runSequence(10301,fixed);
    console.log('Q103 fixed',result);
    expect(result.done).toEqual(fixed.map(op=>op.kind));
    expect(result.rounds).toBeGreaterThan(0);
    expect(result.dateRefusals).toBe(1);
    expect(result.anchorChecks).toBeGreaterThan(0);
  });
  if(process.env.GIMOZA_Q102_EXPLORE==='1'){
    it.each(Array.from({length:20},(_,i)=>10302+i))('乱数種 %s',async(seed)=>{
      const result=await runSequence(seed,sequence(seed));
      console.log('Q103 result',seed,result);
      expect(result.done.length).toBeGreaterThanOrEqual(5);
      expect(result.anchorChecks).toBeGreaterThan(0);
    });
  }
});

it('180 度をまたいで結合した土地に穴をあけ、できた州の所属と終了年を変えて全て元に戻し、やり直す', async () => {
  const app = await mountApp(latestStore, fixture());
  const states = [record(root(app))];
  const remember = async () => {
    await app.click('tool-edit.select');
    expect(checkConsistency(root(app), cal).inconsistencies).toEqual([]);
    states.push(record(root(app)));
  };

  const merged = await operation(app, { kind: 'merge', pick: 0 }, 0);
  expect(merged.committed).toBe(true);
  await remember();
  await editingAt(app, oct);
  await app.click('tool-edit.drill');
  const points: Point[] = [[175, 0], [176, -4], [-174, -4], [-174, 4], [176, 4]];
  for (const point of points) await app.tap('drill-input-layer', ...point);
  await confirm(app, 'drill-confirm');
  await typeInto(app, 'add-name', '島');
  await confirm(app, 'add-save');
  await waitFor(() => expect(featuresAt(root(app), oct).some(f => f.attributes.name === '島')).toBe(true));
  await remember();
  const island = featuresAt(root(app), oct).find(f => f.attributes.name === '島')!;
  expect(island.parentId).toBe(fid('J'));
  for (const lon of [179, -179]) {
    expect(leafAtPoint(root(app), oct, createCoordinate(lon, 0))).toBe(island.id);
  }

  expect(featureByIdAt(root(app), y(1250), fid('G'))).toBeUndefined();
  await editingAt(app, y(1250));
  await app.click('tool-edit.reparent');
  await app.tap('reparent-input-layer', 179, 0);
  await confirm(app, 'reparent-confirm');
  if (!app.has('reparent-parent-existing-pick-item-G')) await app.click('reparent-parent-existing-pick-expand-U');
  await app.click('reparent-parent-existing-pick-item-G');
  await confirm(app, 'reparent-options-confirm');
  await waitFor(() => expect(featureByIdAt(root(app), y(1250), island.id)?.parentId).toBe(fid('G')));
  expect(featureByIdAt(root(app), oct, island.id)?.parentId).toBe(fid('J'));
  await remember();

  const anchor = row(root(app), island.id).series.entries.at(-1)!.anchor.id;
  await chooseAnchor(app, island.id, anchor, [179, 0]);
  await openDetails(app, 'anchor-interval-' + anchor, 'anchor-interval-summary-' + anchor);
  await typeInto(app, 'anchor-interval-end-' + anchor + '-year', '1350');
  await confirm(app, 'save-button');
  await waitFor(() => expect(featureByIdAt(root(app), y(1350), island.id)).toBeUndefined());
  expect(featureByIdAt(root(app), y(1349), island.id)?.parentId).toBe(fid('G'));
  await remember();

  for (const state of states.slice(0, -1).reverse()) {
    await runLabeledMenuCommand(app, 'edit', COMMAND_ID.EditUndo);
    expect(record(root(app))).toEqual(state);
  }
  for (const state of states.slice(1)) {
    await runLabeledMenuCommand(app, 'edit', COMMAND_ID.EditRedo);
    expect(record(root(app))).toEqual(state);
  }
});
