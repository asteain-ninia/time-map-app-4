// 第125キュー: 右クリックの実配線を、押す相手・表示・道具・確認・履歴の組み合わせで検査する。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { CONTEXT_MENU_ITEM_MESSAGES as LABEL } from '../domain/context-menu/item-messages';
import { MENU_ITEM_KIND } from '../domain/context-menu/items';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { createLineFeature, createPointFeature, type Feature } from '../domain/feature';
import { asVertexId } from '../domain/ids';
import { serialize, type DomainProject } from '../domain/persistence';
import { createVertex } from '../domain/vertex';

import { ADD_STRINGS } from './add/strings';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featureByIdAt } from './live-lookup';
import { PROPERTY_STRINGS } from './property/messages';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store = actual.createSessionStore(options);
    captured.stores.push(store);
    return store;
  } };
});
const originalScroll = Element.prototype.scrollIntoView;
beforeEach(() => { Element.prototype.scrollIntoView = () => {}; });
afterEach(() => { cleanup(); vi.restoreAllMocks(); Element.prototype.scrollIntoView = originalScroll; captured.stores.length = 0; });
const latest = () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>;
const root = (app: AppBench) => app.store.getState().domain;
const record = (app: AppBench) => serialize(root(app));
const selected = (app: AppBench) => app.text('app-active-feature');
const kinds = () => [...screen.getByTestId('context-menu').querySelectorAll<HTMLButtonElement>('[data-item-kind]')].map(e => e.dataset.itemKind);
const menuItem = (kind: string) => screen.getByTestId('context-menu').querySelector<HTMLButtonElement>(`[data-item-kind="${kind}"]`);
async function choose(app: AppBench, kind: string) {
  const item = menuItem(kind);
  expect(item).not.toBeNull();
  expect(item).not.toBeDisabled();
  act(() => fireEvent.click(item!));
  await app.flush();
}
async function rowMenu(app: AppBench, id: string) {
  act(() => fireEvent.contextMenu(screen.getByTestId('ledger-row-' + id), { clientX: 270, clientY: 110 }));
  await app.flush();
}
const close = (app: AppBench) => app.key('Escape', { code: 'Escape' });

function material(): DomainProject {
  const a = leafTile('a', 0, 0, 16, 16), b = leafTile('b', 35, 0, 16, 16);
  const color = createColorInfo(false, '#102030', '#405060', '#708090');
  const p = createVertex(asVertexId('point-v'), { lon: 8, lat: 8 });
  const l = [createVertex(asVertexId('line-a'), { lon: -20, lat: 0 }), createVertex(asVertexId('line-b'), { lon: -20, lat: 15 })];
  return { ...buildEmptyProject(), histories: [
    history('a', [{ year: 1000, features: [withName(a.feature, '甲国')], vertices: a.vertices }]),
    history('b', [{ year: 1000, end: 1400, features: [withName(b.feature, '乙国')], vertices: b.vertices }]),
    history('p', [{ year: 1000, features: [createPointFeature(fid('p'), createBasicAttributes('町', 0, 1), color, p.id)], vertices: [p] }]),
    history('l', [{ year: 1000, features: [createLineFeature(fid('l'), createBasicAttributes('道', 0, 1), color, l.map(v => v.id))], vertices: l }]),
  ] };
}
async function setup(edit = true, p = material()) {
  const app = await mountApp(latest, p);
  await app.moveTo(1100);
  if (edit) await app.click('mode-view');
  await app.click('sidebar-tab-list');
  return app;
}
const K = MENU_ITEM_KIND;

describe('第125: 地図と一覧の右クリック', () => {
  it.each([false,true])('空白で選択した別の地物の操作を出さない（編集=%s）', async edit => {
    const app = await setup(edit);
    await app.tap('map-input-layer', 41, 5);
    expect(selected(app)).toBe('b');
    const before = record(app);
    await app.rightClick('map-input-layer', 90, 45);
    expect(app.has('context-menu')).toBe(true);
    expect(selected(app)).toBe('b');
    expect(kinds()).toEqual([]);
    expect(screen.getByTestId('context-menu').querySelectorAll('[data-command]').length).toBeGreaterThan(0);
    await close(app);
    expect(selected(app)).toBe('b');
    expect(record(app)).toEqual(before);
  });
  it.each([false,true])('重なった面の上の点・離れた線・面と一覧で、押した物の種類に合う項目（編集=%s）', async edit => {
    const app = await setup(edit);
    const before = record(app);
    for (const [id, lon, lat] of [['p',8,8],['l',-20,7],['a',4,4]] as const) {
      await app.rightClick('map-input-layer', lon, lat);
      expect(selected(app)).toBe(id);
      const mapKinds = kinds();
      expect(mapKinds.includes(K.HideFeature)).toBe(true);
      expect(mapKinds.includes(K.EditProperties)).toBe(edit);
      expect(mapKinds.includes(K.Delete)).toBe(edit);
      expect(mapKinds.includes(K.Split)).toBe(edit && id === 'a');
      await close(app);
      await rowMenu(app,id);
      expect(kinds()).toEqual(mapKinds);
      expect(selected(app)).toBe(id);
      await close(app);
    }
    expect(record(app)).toEqual(before);
  });
  it.each(['地図','一覧'] as const)('別の面の削除・確認中の右クリック・取り消し1回（%s）', async route => {
    const app = await setup();
    await app.click('feature-list-item-a');
    const before = record(app);
    if (route === '地図') await app.rightClick('map-input-layer', 41,5);
    else await rowMenu(app,'b');
    expect(selected(app)).toBe('b');
    await choose(app,K.Delete);
    expect(app.text('delete-impact')).toContain('乙国');
    // jsdomでは覆いの後ろへ入力できてしまう。確認が持ち主の間はそれも護る。
    await app.rightClick('map-input-layer',4,4);
    await rowMenu(app,'a');
    expect(app.has('context-menu')).toBe(false);
    expect(selected(app)).toBe('b');
    expect(record(app)).toEqual(before);
    await app.click('delete-impact-cancel');
    expect(record(app)).toEqual(before);
    await rowMenu(app,'b'); await choose(app,K.Delete);
    await app.click('delete-impact-confirm');
    await waitFor(() => expect(root(app).histories.some(h=>h.featureId==='b')).toBe(false));
    const after = record(app);
    expect(root(app).histories.some(h=>h.featureId==='a')).toBe(true);
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await app.key('z',{ctrlKey:true,code:'KeyZ'});
    expect(record(app)).toEqual(before);
    await app.key('y',{ctrlKey:true,code:'KeyY'});
    expect(record(app)).toEqual(after);
  });
  it('選択中の地物が存在しない年でも、空白を押して過去の地物に効かない', async () => {
    const app = await setup();
    await app.click('feature-list-item-b');
    await app.moveTo(1500);
    expect(selected(app)).toBe('b');
    const before = record(app);
    await app.rightClick('map-input-layer',41,5);
    expect(kinds()).toEqual([]);
    await close(app);
    expect(selected(app)).toBe('b');
    expect(record(app)).toEqual(before);
  });
  it.each(['地図','一覧'] as const)('右の名前の入力を残して別地物を右クリックし、プロパティを押しても確認で止まる（%s）', async route => {
    const app = await setup();
    await app.click('feature-list-item-a');
    const field = () => screen.getByLabelText(PROPERTY_STRINGS.nameLabel);
    act(() => fireEvent.change(field(), { target: { value:'未確定' } }));
    await app.flush();
    const before = record(app);
    if (route === '地図') await app.rightClick('map-input-layer',41,5);
    else await rowMenu(app,'b');
    expect(selected(app)).toBe('a');
    expect(field()).toHaveValue('未確定');
    await choose(app,K.EditProperties);
    expect(selected(app)).toBe('a');
    expect(app.has('context-menu')).toBe(false);
    expect(record(app)).toEqual(before);
    expect(field()).toHaveValue('未確定');
    const cancel = screen.getByTestId('draft-discard-confirm-cancel');
    act(() => fireEvent.click(cancel));
    await app.flush();
    expect(selected(app)).toBe('a');
    expect(field()).toHaveValue('未確定');
  });
  it('作図途中の空白では道具の確定・取り消しは出すが、背後の選択地物の項目は出さない', async () => {
    const app = await setup();
    await app.click('feature-list-item-a');
    await app.click('tool-add.area');
    await app.tap('add-input-layer',55,35);
    await app.tap('add-input-layer',65,35);
    await app.tap('add-input-layer',65,45);
    const before = record(app), owner = selected(app);
    await app.rightClick('add-input-layer',90,45);
    expect(app.has('context-menu')).toBe(true);
    expect(screen.getByTestId('context-menu').querySelectorAll('[data-tool-commit]').length).toBeGreaterThan(0);
    expect(kinds()).toEqual([]);
    expect(selected(app)).toBe(owner);
    await close(app);
    expect(app.text('add-vertex-count')).toBe('3');
    expect(record(app)).toEqual(before);
  });
  it.each([['一覧',false],['地図',false],['一覧',true]] as const)('集約地物を含む結合を右クリックから始められる（%s、末端混在=%s）', async (route,mixed) => {
    const a=leafTile('a',0,0,10,10,'P'), b=leafTile('b',30,0,10,10,mixed?undefined:'Q');
    const app = await setup(true,{...buildEmptyProject(),histories:[
      history('P',[{year:1000,features:[withName(aggregate('P'),'上位甲')],vertices:[]}]),
      ...(mixed?[]:[history('Q',[{year:1000,features:[withName(aggregate('Q'),'上位乙')],vertices:[]}])]),
      history('a',[{year:1000,features:[a.feature],vertices:a.vertices}]),
      history('b',[{year:1000,features:[b.feature],vertices:b.vertices}]),
    ]});
    await rowMenu(app,'P');
    expect(menuItem(K.Merge)).toBeDisabled();
    expect(menuItem(K.Merge)!.title).toBe(LABEL.disabledMergeNeedsMoreTargets);
    await close(app);
    await app.click('ledger-mark-P'); await app.click('ledger-mark-' + (mixed?'b':'Q'));
    const before=record(app);
    if(route==='地図') await app.rightClick('map-input-layer',5,5);
    else await rowMenu(app,'P');
    expect(kinds()).toContain(K.Merge);
    expect(kinds()).not.toContain(K.Split);
    await choose(app,K.Merge);
    expect(app.text('merge-target-count')).toBe('2');
    await app.click('merge-confirm');
    await app.click('merge-parent-none');
    await app.click('merge-options-confirm');
    await waitFor(()=>expect(root(app).origins?.some(o=>o.kind==='merge')).toBe(true));
    const after=record(app);
    await app.click('tool-edit.select');
    act(()=> (document.activeElement as HTMLElement|null)?.blur());
    await app.key('z',{ctrlKey:true,code:'KeyZ'});
    expect(record(app)).toEqual(before);
    await app.key('y',{ctrlKey:true,code:'KeyY'});
    expect(record(app)).toEqual(after);
  });
  it('上位領域と直轄領を深さ・一覧で選び分け、同年の錨の作成は理由つきで押せない', async () => {
    const a=leafTile('a',0,0,10,10,'P'), d=leafTile('d',10,0,10,10,'P',[a]);
    const direct: Feature={...withName(d.feature,'直轄領'),directDomain:true};
    const app=await setup(true,{...buildEmptyProject(),histories:[
      history('P',[{year:1000,features:[withName(aggregate('P'),'国')],vertices:[]}]),
      history('a',[{year:1000,features:[withName(a.feature,'州')],vertices:a.vertices}]),
      history('d',[{year:1000,features:[direct],vertices:d.vertices}]),
    ]});
    await app.moveTo(1000);
    const before=record(app);
    await app.rightClick('map-input-layer',15,5);
    expect(selected(app)).toBe('P');
    expect(kinds()).not.toContain(K.Split);
    expect(menuItem(K.CreateAnchorHere)).toBeDisabled();
    expect(menuItem(K.CreateAnchorHere)!.title).not.toBe('');
    await close(app);
    await app.click('option-depth-button');
    act(()=>fireEvent.change(screen.getByTestId('global-depth-slider'),{target:{value:'1'}}));
    await app.flush();
    await close(app);
    if(app.has('ledger-expand-P') && !app.has('ledger-row-d')) await app.click('ledger-expand-P');
    await app.rightClick('map-input-layer',15,5);
    expect(selected(app)).toBe('d');
    expect(kinds()).toContain(K.Split);
    await close(app);
    await rowMenu(app,'d');
    expect(selected(app)).toBe('d');
    expect(menuItem(K.CreateAnchorHere)).toBeDisabled();
    await choose(app,K.EditProperties);
    expect(selected(app)).toBe('d');
    expect(record(app)).toEqual(before);
  });
  it('作業リスト中に印を付けた2地物だけに、別の地物から一括種別を行い1回で戻す', async()=>{
    const app=await setup();
    act(()=>fireEvent.change(screen.getByTestId('bundle-expression'),{target:{value:'.*'}}));
    await app.flush(); await app.click('bundle-make');
    await app.click('ledger-mark-a'); await app.click('ledger-mark-l');
    const before=record(app);
    await rowMenu(app,'b'); await choose(app,K.BulkKindLabel);
    act(()=>fireEvent.change(screen.getByTestId('bulk-kind-input'),{target:{value:'分類'}}));
    await app.flush(); await app.click('bulk-kind-confirm');
    await waitFor(()=>expect(app.has('bulk-kind-dialog')).toBe(false));
    const at=app.store.getState().currentTime;
    expect(['a','l'].map(id=>featureByIdAt(root(app),at,fid(id))?.kindLabel)).toEqual(['分類','分類']);
    expect(['p','b'].map(id=>featureByIdAt(root(app),at,fid(id))?.kindLabel)).not.toContain('分類');
    expect(app.store.getState().ledger.marked.size).toBe(0);
    act(()=> (document.activeElement as HTMLElement|null)?.blur());
    await app.key('z',{ctrlKey:true,code:'KeyZ'});
    expect(record(app)).toEqual(before);
  });
  it('作図の点が足りないとき、右クリックの確定項目にも同じ案内がある', async () => {
    const app = await setup();
    await app.click('tool-add.area');
    await app.tap('add-input-layer', 55, 35);
    await app.rightClick('add-input-layer', 90, 45);
    const item = screen.getByTestId('context-menu').querySelector<HTMLButtonElement>('[data-tool-commit="complete"]');
    expect(item).not.toBeNull();
    expect(item).toBeDisabled();
    expect(item!.title).toBe(ADD_STRINGS.nextStepFaceMore(2));
    await close(app);
    expect(app.text('add-vertex-count')).toBe('1');
  });
  it('非表示にした地物の行では、既に非表示の項目に理由がある', async ()=>{
    const app = await setup();
    await rowMenu(app,'a'); await choose(app,K.HideFeature);
    expect(app.store.getState().filter.individual.get(fid('a'))?.hidden).toBe(true);
    await app.click('feature-list-item-b');
    await rowMenu(app,'a');
    const item = menuItem(K.HideFeature);
    expect(item).not.toBeNull();
    expect(item).toBeDisabled();
    expect(item!.title).toBe(LABEL.disabledFeatureAlreadyHidden);
    await close(app);
    await app.click('ledger-eye-a');
    expect(app.store.getState().filter.individual.get(fid('a'))?.hidden??false).toBe(false);
    await rowMenu(app,'a');
    expect(menuItem(K.HideFeature)).not.toBeDisabled();
    await close(app);
  });
});
