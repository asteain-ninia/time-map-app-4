// B1045: 既存の領土の重なりを残して開いた文書でも、形を変えない属性編集を保存できる。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { fid } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence/index';

import { mountApp, type AppBench } from './fixtures-app-bench';
import { featureByIdAt } from './live-lookup';
import { PROPERTY_STRINGS } from './property/messages';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store: unknown = actual.createSessionStore(options);
      captured.stores.push(store);
      return store;
    },
  };
});

const originalScrollIntoView = Element.prototype.scrollIntoView;
afterEach(() => {
  Element.prototype.scrollIntoView = originalScrollIntoView;
  cleanup();
  vi.restoreAllMocks();
});

const mount = (project: DomainProject): Promise<AppBench> =>
  mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project);

async function startEditing(app: AppBench, year: number, selected: string): Promise<void> {
  await app.moveTo(year);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(fid(selected)));
  await app.flush();
}


import {shapesAt} from './fixtures-edit-rig';
import {F,Y,leafOf,hist,project,verts,reopen,issues} from './fixtures-vanish-shape';
import {serialize} from '../domain/persistence/index';
import {createColorInfo} from '../domain/attributes';
import {STYLE_STRINGS} from './property/style-section';

const root=(a:AppBench)=>a.store.getState().domain;
const box=(id:string,l:number,b:number,r:number,t:number)=>[[id+'0',l,b],[id+'1',r,b],[id+'2',r,t],[id+'3',l,t]] as const;
const rec=(id:string,year:number,pts:readonly(readonly[string,number,number])[])=>({year,features:[{...leafOf(id,pts.map(x=>x[0])),color:createColorInfo(false,'#123456','#345678','#456789')}],vertices:verts(pts)});
function material(mode:'full'|'north'){
 return mode==='full'?project([hist('X',[rec('X',1000,box('x',0,0,10,10))]),hist('K',[rec('K',1000,box('k',-5,-5,15,15)),rec('K',2000,box('k',-5,-5,-1,15))])]):project([hist('X',[rec('X',1000,box('x',0,0,40,20))]),hist('N',[rec('N',1000,[['x3',0,20],['x2',40,20],['n2',40,40],['n3',0,40]])]),hist('K',[rec('K',1000,box('k',30,0,50,20)),rec('K',2000,box('k',30,0,50,30))])]);
}
const pictures=(r:DomainProject)=>[1000,1100,1499,1500,1999,2000,3000].map(y=>[y,[...shapesAt(r,Y(y))].sort(([a],[b])=>a.localeCompare(b))]);
async function undoRedo(a:AppBench,before:DomainProject,after:DomainProject){act(()=>(document.activeElement as HTMLElement|null)?.blur());await a.key('z',{ctrlKey:true,code:'KeyZ'});expect(serialize(root(a))).toEqual(serialize(before));await a.key('y',{ctrlKey:true,code:'KeyY'});expect(serialize(root(a))).toEqual(serialize(after));}
for(const mode of ['full','north'] as const)for(const kind of ['name','kind','color','memo'] as const)for(const year of [1000,1500])it('B1045 属性保存 '+[mode,kind,year].join('/'),async()=>{
 const a=await mount(material(mode));if(a.has('repair-dialog'))await a.click('repair-apply');await startEditing(a,year,'X');const before=root(a);expect(issues(before).some(s=>s.includes('overlap'))).toBe(true);
 const value=kind==='color'?'#aabbcc':kind==='memo'?'地図の覚書':'変更';
 if(kind==='memo')await a.click('detail-document-summary');
 const input=kind==='memo'?screen.getByTestId('detail-doc-textarea'):screen.getByLabelText(kind==='color'?STYLE_STRINGS.fillColorLabel:kind==='name'?PROPERTY_STRINGS.nameLabel:PROPERTY_STRINGS.kindLabelLabel);
 expect(input).not.toBeDisabled();act(()=>fireEvent.change(input,{target:{value}}));await a.flush();expect(screen.getByTestId('save-button')).not.toBeDisabled();await a.click('save-button');await a.flush();
 expect(a.has('conflict-dialog')).toBe(false);expect(root(a)).not.toBe(before);const after=root(a);
 const f=featureByIdAt(after,Y(year),F('X'))!;
 expect(kind==='name'?f.attributes.name:kind==='kind'?f.kindLabel:kind==='memo'?f.detailDocument:f.color.fillColor).toBe(value);
 expect(pictures(after)).toEqual(pictures(before));expect(issues(after).some(s=>s.includes('overlap'))).toBe(true);
 const original=featureByIdAt(before,Y(1000),F('X'))!;if(year===1500)expect(featureByIdAt(after,Y(1000),F('X'))).toEqual(original);
 expect(serialize(reopen(after))).toEqual(serialize(after));await undoRedo(a,before,after);
});
for(const mode of ['full','north'] as const)it('B1045 一括種別変更 '+mode,async()=>{
 Element.prototype.scrollIntoView = () => {};
 const a=await mount(material(mode));if(a.has('repair-dialog'))await a.click('repair-apply');await startEditing(a,1500,'X');await a.click('sidebar-tab-list');await a.click('list-shape-flat');
 const before=root(a);await a.click('ledger-mark-X');await a.click('ledger-mark-K');
 act(()=>fireEvent.contextMenu(screen.getByTestId('ledger-row-X')));await a.flush();const item=screen.getAllByTestId('context-menu-item').find(e=>e.textContent?.includes('種別ラベルを一括設定'))!;expect(item).toBeDefined();act(()=>fireEvent.click(item));await a.flush();
 act(()=>fireEvent.change(screen.getByTestId('bulk-kind-input'),{target:{value:'分類'}}));await a.flush();await a.click('bulk-kind-confirm');await a.flush();
 const after=root(a);expect(after).not.toBe(before);expect(a.has('conflict-dialog')).toBe(false);for(const id of ['X','K'])expect(featureByIdAt(after,Y(1500),F(id))?.kindLabel).toBe('分類');expect(pictures(after)).toEqual(pictures(before));await undoRedo(a,before,after);
});

it.each(['full', 'north'] as const)('B1045 重なりの残る年にも、歴史の錨を作れる %s', async (mode) => {
  const a = await mount(material(mode));
  if (a.has('repair-dialog')) await a.click('repair-apply');
  await startEditing(a, 1500, 'X');
  const before = root(a);
  const timesOf = (r: DomainProject) => r.histories.find((h) => h.featureId === F('X'))!.series.entries.map((e) => e.start.year);
  expect(timesOf(before)).toEqual([1000]);
  await a.click('create-anchor-here');
  await a.flush();
  const after = root(a);
  expect(a.has('conflict-dialog')).toBe(false);
  expect(timesOf(after)).toEqual([1000, 1500]);
  expect(pictures(after)).toEqual(pictures(before));
  await undoRedo(a, before, after);
});

it('B1045 形を変える移動で新しい重なりを作ると、従来どおり解決を聞く', async () => {
  const initial=project([
    hist('X',[rec('X',1000,box('x',0,0,10,10))]),
    hist('Y',[rec('Y',1000,box('y',5,0,15,10))]),
    hist('K',[rec('K',1000,box('k',30,0,40,10))]),
    hist('F',[rec('F',1000,box('f',50,0,60,10))]),
  ]);
  const a=await mount(initial);if(a.has('repair-dialog'))await a.click('repair-apply');await startEditing(a,1000,'F');
  const before=root(a);await a.click('tool-edit.move');await a.drag([55,5],[41,5]);await waitFor(()=>expect(a.has('conflict-dialog')).toBe(true));
  expect(root(a)).toBe(before);
  expect(screen.getByTestId('conflict-dialog').textContent).toContain('Kの名');
});
