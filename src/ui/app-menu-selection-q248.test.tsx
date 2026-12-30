// 第248 B1187〜B1189: 画面の入口と実際の処理の対象・拒否理由を照合する。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { createBasicAttributes } from '../domain/attributes';
import { createCoordinate } from '../domain/coordinate';
import { CONTEXT_MENU_ITEM_MESSAGES } from '../domain/context-menu/item-messages';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { createLineFeature, createPointFeature } from '../domain/feature';
import { asVertexId } from '../domain/ids';
import { MSG_MERGE_NOT_AREA } from '../domain/merge/messages';
import type { DomainProject } from '../domain/persistence';
import { timePointYear } from '../domain/time/time-point';
import { createVertex } from '../domain/vertex';
import { readRailObservation } from './e2e/rail-observation';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featureByIdAt } from './live-lookup';
import { EDIT_PLAN_STRINGS } from './property/edit-plan-strings';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    captured.stores.push(store);
    return store;
  }};
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); captured.stores.length = 0; });

const a = leafTile('a', 0, 0, 10, 10, 'parent');
const b = leafTile('b', 30, 0, 10, 10);
const c = leafTile('c', 60, 0, 10, 10);
const v = createVertex(asVertexId('v-p'), createCoordinate(80,5));
const p = createPointFeature(fid('p'), createBasicAttributes('港',0,1), a.feature.color, v.id);
const lv=[createVertex(asVertexId('v-l-0'),createCoordinate(80,20)),createVertex(asVertexId('v-l-1'),createCoordinate(85,20))];
const line=createLineFeature(fid('l'),createBasicAttributes('道',0,1),a.feature.color,lv.map(x=>x.id));
const histories = [
  history('a',[{year:1000,end:2000,features:[withName(a.feature,'エー')],vertices:a.vertices}]),
  history('parent',[{year:1000,features:[withName(aggregate('parent'),'親')],vertices:[]}]),
  history('b',[{year:1000,features:[withName(b.feature,'ビー')],vertices:b.vertices}]),
  history('c',[{year:1000,features:[withName(c.feature,'シー')],vertices:c.vertices}]),
  history('p',[{year:1000,features:[p],vertices:[v]}]),
  history('l',[{year:1000,features:[line],vertices:lv}]),
];
async function setup(): Promise<AppBench> {
  const app=await mountApp(()=>captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {...buildEmptyProject(),histories});
  await app.moveTo(1200);
  await app.click('mode-view');
  act(()=>app.store.getState().setActiveFeature(fid('a')));
  await app.flush();
  return app;
}
const parentOf=(app:AppBench,id:string)=>featureByIdAt(app.store.getState().domain,timePointYear(1200),fid(id))?.parentId??null;

describe('B1187: 面の描きかけから右欄の親操作へ',()=>{
  it.each([
    ['parent-pick','reparent-parent-existing'],
    ['parent-create','reparent-parent-create'],
    ['parent-clear','reparent-parent-none'],
  ] as const)('%s: やめれば描きかけ、破棄したらエーだけが対象となる',async (button,choice)=>{
    const app=await setup();
    await app.click('ledger-mark-b');
    await app.click('tool-add.area');
    for(const [lon,lat] of [[100,10],[110,10],[110,20]] as const) await app.tap('add-input-layer',lon,lat);
    expect(app.store.getState().activeFeature).toBe(fid('a'));
    expect(screen.getByTestId(button)).toBeEnabled();
    await app.click(button);
    expect(app.has('add-draft-discard-confirm')).toBe(true);
    await app.click('add-draft-discard-no');
    expect(app.text('app-active-tool')).toBe('add.area');
    expect(app.has('reparent-options-dialog')).toBe(false);
    expect(parentOf(app,'a')).toBe(fid('parent'));
    await app.click(button);
    expect(app.has('add-draft-discard-confirm')).toBe(true);
    await app.click('add-draft-discard-yes');
    expect(app.text('app-active-tool')).toBe('edit.reparent');
    expect(app.has('reparent-options-dialog')).toBe(true);
    expect(app.text('reparent-target')).toBe('a');
    expect(screen.getByTestId(choice)).toBeChecked();
    expect([...app.store.getState().ledger.marked]).toEqual([fid('b')]);
    if (button==='parent-pick') await app.click('reparent-parent-existing-pick-item-c');
    else if (button==='parent-create') {
      act(()=>fireEvent.change(screen.getByTestId('reparent-parent-create-name'),{target:{value:'新国'}}));
      await app.flush();
    }
    await waitFor(()=>expect(screen.getByTestId('reparent-options-confirm')).toBeEnabled());
    await app.click('reparent-options-confirm');
    await waitFor(()=>expect(app.has('reparent-options-dialog')).toBe(false));
    expect(parentOf(app,'b')).toBeNull();
    if (button==='parent-pick') expect(parentOf(app,'a')).toBe(fid('c'));
    else if (button==='parent-clear') expect(parentOf(app,'a')).toBeNull();
    else {
      const id=parentOf(app,'a');
      expect(id).not.toBeNull();
      expect(featureByIdAt(app.store.getState().domain,timePointYear(1200),id!)?.attributes.name).toBe('新国');
    }
  });
});

async function menuItem(app:AppBench,way:'ledger'|'map',label:string):Promise<HTMLElement> {
  if(way==='ledger') {act(()=>fireEvent.contextMenu(screen.getByTestId('ledger-row-a')));await app.flush();}
  else await app.rightClick('map-input-layer',5,5);
  return screen.getAllByTestId('context-menu-item').find(e=>e.textContent===label)!;
}
const mergeMenu=(app:AppBench,way:'ledger'|'map')=>menuItem(app,way,CONTEXT_MENU_ITEM_MESSAGES.merge);
describe('B1188: 結合の可否が対象の種類と合う',()=>{
  it.each([['ledger','p'],['map','p'],['ledger','l'],['map','l']] as const)('%s: 面と%sを印に入れると押せない理由がある',async (way,other)=>{
    const app=await setup();
    await app.click('ledger-mark-a');
    await app.click(`ledger-mark-${other}`);
    const item=await mergeMenu(app,way);
    expect(item).toBeDisabled();
    expect(item).toHaveAttribute('title',MSG_MERGE_NOT_AREA);
  });
  it('所属の一括変更は、点情報・線情報だけの印では理由を出して押せない',async()=>{
    const app=await setup();
    await app.click('ledger-mark-p');
    await app.click('ledger-mark-l');
    const item=await menuItem(app,'ledger',CONTEXT_MENU_ITEM_MESSAGES.reparentMarked);
    expect(item).toBeDisabled();
    expect(item).toHaveAttribute('title',CONTEXT_MENU_ITEM_MESSAGES.disabledReparentNotArea);
  });
  it('所属の一括変更は、印に面情報があれば点情報が混じっていても押せる',async()=>{
    const app=await setup();
    await app.click('ledger-mark-p');
    await app.click('ledger-mark-a');
    expect(await menuItem(app,'ledger',CONTEXT_MENU_ITEM_MESSAGES.reparentMarked)).toBeEnabled();
  });
  it('2面の印なら押せる',async()=>{
    const app=await setup();
    await app.click('ledger-mark-a');
    await app.click('ledger-mark-b');
    expect(await mergeMenu(app,'ledger')).toBeEnabled();
  });
});

function railMenu(year:number):HTMLButtonElement {
  const view=readRailObservation()!.getRailView();
  expect(year).toBeGreaterThan(view.minYear);
  expect(year).toBeLessThan(view.maxYear);
  const px=((year+0.5-view.minYear)/(view.maxYear-view.minYear))*view.pixelLength;
  act(()=>fireEvent.contextMenu(screen.getByTestId('anchor-lane'),{clientX:px,clientY:10}));
  expect(screen.getByTestId('context-menu')).toHaveAttribute('data-rail-target','empty');
  return screen.getByTestId('context-menu').querySelector<HTMLButtonElement>('[data-rail-item="createAnchorHere"]')!;
}
describe('B1189: 時間軸の空白に錨を作れない年の理由',()=>{
  it.each([500,2500])('不在年 %i: 選択地物に錨を作れない',async year=>{
    await setup();
    const item=railMenu(year);
    expect(item).toBeDisabled();
    expect(item.title).toContain(EDIT_PLAN_STRINGS.createAnchorHereAbsent(`${year}年`));
  });
  it('自分の錨は続いていても、下位領域のない不在年の国では押せない',async()=>{
    const app=await setup();
    act(()=>app.store.getState().setActiveFeature(fid('parent')));
    await app.flush();
    const item=railMenu(2500);
    expect(item).toBeDisabled();
    expect(item.title).toBe(EDIT_PLAN_STRINGS.createAnchorHereAbsent('2500年'));
  });
  it('存在する年の空白では作成できる',async()=>{
    const app=await setup();
    const item=railMenu(1500);
    expect(item).toBeEnabled();
    act(()=>fireEvent.click(item));
    await app.flush();
    const series=app.store.getState().domain.histories.find(h=>h.featureId===fid('a'))!.series;
    expect(series.entries.map(e=>e.start.year)).toEqual([1000,1500]);
  });
});
