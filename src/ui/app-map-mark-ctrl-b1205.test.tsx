// B1205: 地図と一覧の対象チェックは選択と別のものである（設計書 D.2/D.5）。
import { act,cleanup,fireEvent,screen } from '@testing-library/react';
import { afterEach,describe,it,expect,vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { fid,history,leafTile } from '../domain/deletion/fixtures';
import { serialize,type DomainProject } from '../domain/persistence';
import { buildEmptyProject } from './file-ops/save-context';
import { clientOf,mountApp,withName,type AppBench } from './fixtures-app-bench';
import { PROPERTY_STRINGS } from './property/messages';
import type { SessionStore } from './state/store';
const captured=vi.hoisted(()=>({stores:[] as unknown[]}));
vi.mock('./state/store',async(load)=>{const actual=await load<typeof import('./state/store')>();return {...actual,createSessionStore:(options:never)=>{const s=actual.createSessionStore(options);captured.stores.push(s);return s;}};});
afterEach(()=>{cleanup();vi.restoreAllMocks();captured.stores.length=0;});
async function mount():Promise<AppBench>{
 const histories=['a','b','c'].map((id,i)=>{const t=leafTile(id,-40+i*30,0,14,14);return history(id,[{year:1000,features:[withName(t.feature,id.toUpperCase())],vertices:t.vertices}]);});
 const app=await mountApp(()=>captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,{...buildEmptyProject(),histories});
 await app.moveTo(1100);await app.click('mode-view');await app.click('tool-edit.select');return app;
}
const marks=(app:AppBench)=>[...app.store.getState().ledger.marked].map(String).sort();
const selection=(app:AppBench)=>app.store.getState().selection;
async function modifiedMapClick(app:AppBench,lon:number,lat:number,modifier:'ctrl'|'meta'='ctrl'){
 const layer=screen.getByTestId('map-input-layer'),p=clientOf(lon,lat);
 const mods=modifier==='ctrl'?{ctrlKey:true}:{metaKey:true};
 act(()=>fireEvent.pointerDown(layer,{button:0,buttons:1,pointerId:1,...p,...mods}));
 act(()=>fireEvent.pointerUp(layer,{button:0,buttons:0,pointerId:1,...p,...mods}));await app.flush();
}
describe('B1205: 選択の道具で地図から対象に加除する',()=>{
 it.each(['ctrl','meta'] as const)('%s: 対象を選択から分け、一覧と右欄を合わせる',async(modifier)=>{
  const app=await mount();await app.click('feature-list-item-c');
  const before=serialize(app.store.getState().domain);
  act(()=>fireEvent.click(screen.getByTestId('feature-list-item-a'),{ctrlKey:true}));await app.flush();
  expect(marks(app)).toEqual(['a']);
  await modifiedMapClick(app,-3,7,modifier);
  expect(selection(app).activeFeature).toBe(fid('c'));
  expect(marks(app)).toEqual(['a','b']);
  expect(screen.getByTestId('ledger-mark-b')).toBeChecked();
  expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('C');
  await modifiedMapClick(app,-3,7,modifier);expect(marks(app)).toEqual(['a']);
  await modifiedMapClick(app,60,50,modifier);expect(selection(app).activeFeature).toBe(fid('c'));expect(marks(app)).toEqual(['a']);
  await app.tap('map-input-layer',-3,7);expect(selection(app).activeFeature).toBe(fid('b'));expect(marks(app)).toEqual(['a']);
  expect(serialize(app.store.getState().domain)).toEqual(before);expect(app.text('app-can-undo')).toBe('0');
 });
 it('隠れていて当たらない面や閲覧中の面を対象にしない',async()=>{
  const app=await mount();await app.click('feature-list-item-c');await app.click('ledger-eye-b');
  await modifiedMapClick(app,-3,7);expect(marks(app)).toEqual([]);expect(selection(app).activeFeature).toBe(fid('c'));
  await app.click('ledger-eye-b');await app.click('mode-view');await modifiedMapClick(app,-3,7);
  expect(marks(app)).toEqual([]);
 });
 it('押したまま引いても対象を付けず、通常のクリックは今までどおり',async()=>{
  const app=await mount();await app.click('feature-list-item-c');const layer=screen.getByTestId('map-input-layer'),p=clientOf(-3,7);
  act(()=>fireEvent.pointerDown(layer,{button:0,buttons:1,pointerId:1,...p,ctrlKey:true}));
  act(()=>fireEvent.pointerMove(layer,{buttons:1,pointerId:1,clientX:p.clientX+50,clientY:p.clientY+10,ctrlKey:true}));
  act(()=>fireEvent.pointerUp(layer,{button:0,pointerId:1,clientX:p.clientX+50,clientY:p.clientY+10,ctrlKey:true}));await app.flush();
  expect(marks(app)).toEqual([]);expect(selection(app).activeFeature).toBe(fid('c'));
  await app.tap('map-input-layer',-3,7);expect(selection(app).activeFeature).toBe(fid('b'));
 });
});

it('名前を入力していても地図のチェックは入力先を変えない',async()=>{
 const app=await mount();await app.click('feature-list-item-c');
 const name=screen.getByLabelText(PROPERTY_STRINGS.nameLabel);
 act(()=>fireEvent.change(name,{target:{value:'編集中のC'}}));await app.flush();
 const before=serialize(app.store.getState().domain);
 await modifiedMapClick(app,-3,7);
 expect(app.has('draft-discard-confirm')).toBe(false);
 expect(selection(app).activeFeature).toBe(fid('c'));expect(marks(app)).toEqual(['b']);
 expect(name).toHaveValue('編集中のC');expect(serialize(app.store.getState().domain)).toEqual(before);
 await app.click('save-button');
 const h=app.store.getState().domain.histories.find(h=>h.featureId===fid('c'))!;
 expect(h.series.entries.at(-1)!.anchor.snapshot.features[0]!.attributes.name).toBe('編集中のC');
 expect(app.store.getState().domain.histories.find(h=>h.featureId===fid('b'))!.series.entries[0]!.anchor.snapshot.features[0]!.attributes.name).toBe('B');
});
