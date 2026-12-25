// B605: ファイルの既定テーマが組み込みの選択肢に無くても、実際の値を表示し保存する。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import type { DomainProject } from '../domain/persistence';
import type { SaveRequest } from '../shell/ipc/contract';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { PROJECT_FIELD_STRINGS } from './settings/strings';
import type { SessionStore } from './state/store';

const captured=vi.hoisted(()=>({stores:[] as unknown[]}));
vi.mock('./state/store',async(importActual)=>{
  const actual=await importActual<typeof import('./state/store')>();
  return {...actual,createSessionStore:(options:never)=>{
    const store:unknown=actual.createSessionStore(options);
    captured.stores.push(store);
    return store;
  }};
});
afterEach(()=>{cleanup();vi.restoreAllMocks();captured.stores.length=0;});

function project(theme:string):DomainProject {
  const p=buildEmptyProject();
  return {...p,uiSettings:{...p.uiSettings!,project:{...p.uiSettings!.project,defaultPaletteTheme:theme,customPalette:['#112244','#334466']}}};
}
async function boot(theme:string) {
  const saved:SaveRequest[]=[];
  const app=await mountApp(()=>captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,project(theme),bench=>{
    const save=async(req:SaveRequest)=>{saved.push(req);return {ok:true as const,path:'/tmp/bench.gimoza'};};
    Object.assign(bench.api,{save,saveAs:save});
  });
  return {app,saved};
}
async function settings(app:AppBench) {
  await app.click('menu-tools');
  act(()=>fireEvent.click(document.querySelector('[data-command="tools.settings"]')!));
  await app.flush();
  expect(app.has('settings-dialog')).toBe(true);
}
const select=()=>screen.getByLabelText(PROJECT_FIELD_STRINGS.defaultPaletteTheme) as HTMLSelectElement;
const options=()=>Array.from(select().options).map(o=>o.value);
function change(el:HTMLElement,value:string) {
  act(()=>fireEvent.change(el,{target:{value}}));
}
function expectTheme(app:AppBench,theme:string) {
  expect(app.store.getState().projectSettings.defaultPaletteTheme).toBe(theme);
  expect(app.store.getState().domain.uiSettings?.project.defaultPaletteTheme).toBe(theme);
}

it.each(['ocean','海の色',''])('読み取りのみのファイルでも実際のテーマ %j を表示する',async theme=>{
  const {app}=await boot(theme);
  await settings(app);
  expectTheme(app,theme);
  expect(select()).toBeDisabled();
  expect(select().value).toBe(theme);
  expect(options()).toEqual(['default',theme]);
});

it('他の欄だけを変えて保存したファイルでも、表示と記録のテーマを変えない',async()=>{
  const {app,saved}=await boot('ocean');
  await app.click('mode-view');
  await settings(app);
  expect(select()).toBeEnabled();
  expect(select().value).toBe('ocean');
  change(screen.getByLabelText(PROJECT_FIELD_STRINGS.equatorLengthKm),'12345');
  await app.click('settings-save');
  await waitFor(()=>expect(app.has('settings-dialog')).toBe(false));
  expectTheme(app,'ocean');
  expect(app.store.getState().projectSettings.equatorLengthKm).toBe(12345);
  await app.key('s',{ctrlKey:true,shiftKey:true,code:'KeyS'});
  await waitFor(()=>expect(saved).toHaveLength(1));
  expect(saved[0]!.manifest.ui?.project?.defaultPaletteTheme).toBe('ocean');
  await settings(app);
  expect(select().value).toBe('ocean');
});

it('別の色の追加を取消・保存・Undoしても、テーマの表示と記録は維持される',async()=>{
  const {app}=await boot('ocean');
  await app.click('mode-view');
  for(const button of ['settings-cancel','settings-save']) {
    await settings(app);
    expect(select().value).toBe('ocean');
    await app.click('settings-palette-add');
    await app.click(button);
    await waitFor(()=>expect(app.has('settings-dialog')).toBe(false));
    expectTheme(app,'ocean');
  }
  await app.key('z',{ctrlKey:true,code:'KeyZ'});
  expectTheme(app,'ocean');
  expect(app.store.getState().projectSettings.customPalette).toEqual(['#112244','#334466']);
  await settings(app);
  expect(select().value).toBe('ocean');
});

it('defaultへ変更する途中でも元のテーマに戻せ、次のdefaultのファイルに選択肢を持ち越さない',async()=>{
  const {app}=await boot('ocean');
  await app.click('mode-view');
  await settings(app);
  expect(options()).toEqual(['default','ocean']);
  change(select(),'default');
  expect(select().value).toBe('default');
  expect(options()).toContain('ocean');
  change(select(),'ocean');
  expect(select().value).toBe('ocean');
  await app.click('settings-cancel');
  expectTheme(app,'ocean');
  await app.open(project('default'));
  await settings(app);
  expect(options()).toEqual(['default']);
  expect(select().value).toBe('default');
});

it('明示的なテーマ変更は保存し、Undoで元のテーマと選択肢が戻る',async()=>{
  const {app}=await boot('ocean');
  await app.click('mode-view');
  await settings(app);
  change(select(),'default');
  await app.click('settings-save');
  await waitFor(()=>expect(app.has('settings-dialog')).toBe(false));
  expectTheme(app,'default');
  await settings(app);
  expect(options()).toEqual(['default']);
  await app.click('settings-cancel');
  await app.key('z',{ctrlKey:true,code:'KeyZ'});
  expectTheme(app,'ocean');
  await settings(app);
  expect(select().value).toBe('ocean');
  expect(options()).toEqual(['default','ocean']);
});
