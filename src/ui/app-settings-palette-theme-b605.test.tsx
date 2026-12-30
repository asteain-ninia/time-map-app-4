// B892: 使用パレット・既定テーマの欄を除き、カスタムの基準色は従来どおり扱う（旧 B605 の検査を置き換える）。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import type { DomainProject } from '../domain/persistence';
import type { SaveRequest } from '../shell/ipc/contract';
import { buildTmap } from '../shell/io/tmap';
import { loadTmapBytes } from '../shell/io/load';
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

function project(colors:readonly string[]):DomainProject {
  const p=buildEmptyProject();
  return {...p,uiSettings:{...p.uiSettings!,project:{...p.uiSettings.project,customPalette:[...colors]}}};
}
async function boot(colors:readonly string[]=BASE) {
  const saved:SaveRequest[]=[];
  const app=await mountApp(()=>captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,project(colors),bench=>{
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
const BASE = ['#112244', '#334466'];
const projectSelects = () => screen.getByTestId('settings-project').querySelectorAll('select');
const colorFields = () => Array.from(screen.getByTestId('settings-custom-palette').querySelectorAll<HTMLInputElement>('input[type=color]'));
const expectColors = (app:AppBench, colors:readonly string[]) => {
  expect(app.store.getState().projectSettings.customPalette).toEqual(colors);
  expect(app.store.getState().domain.uiSettings.project.customPalette).toEqual(colors);
};

it('閲覧のみでもテーマの欄が無く、基準色は順序どおり読める', async()=>{
  const {app}=await boot();
  await settings(app);
  expect(projectSelects()).toHaveLength(1);
  expect(screen.getByLabelText(PROJECT_FIELD_STRINGS.gridSpacingDeg)).toBeInTheDocument();
  expect(colorFields().map(c=>c.value)).toEqual(BASE);
  for (const c of colorFields()) expect(c).toBeDisabled();
  expect(screen.getByTestId('settings-palette-add')).toBeDisabled();
  expect(screen.getByTestId('settings-palette-remove-0')).toBeDisabled();
  expectColors(app,BASE);
});

it('編集・取消・保存・取り消し・やり直し・別欄変更でも基準色を保つ', async()=>{
  const {app,saved}=await boot();
  await app.click('mode-view');
  const next=['#446688','#000000'];
  for(const button of ['settings-cancel','settings-save']) {
    await settings(app);
    expect(projectSelects()).toHaveLength(1);
    expect(screen.getByLabelText(PROJECT_FIELD_STRINGS.gridSpacingDeg)).toBeInTheDocument();
    expect(colorFields().map(c=>c.value)).toEqual(BASE);
    expect(colorFields()[0]).toBeEnabled();
    await app.click('settings-palette-remove-0');
    act(()=>fireEvent.change(colorFields()[0]!,{target:{value:next[0]}}));
    await app.click('settings-palette-add');
    expect(colorFields().map(c=>c.value)).toEqual(next);
    await app.click(button);
    await waitFor(()=>expect(app.has('settings-dialog')).toBe(false));
    expectColors(app,button==='settings-cancel'?BASE:next);
  }
  await app.key('z',{ctrlKey:true,code:'KeyZ'});
  expectColors(app,BASE);
  await app.key('y',{ctrlKey:true,code:'KeyY'});
  expectColors(app,next);
  await settings(app);
  act(()=>fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.equatorLengthKm),{target:{value:'12345'}}));
  await app.click('settings-save');
  await waitFor(()=>expect(app.has('settings-dialog')).toBe(false));
  expectColors(app,next);
  expect(app.store.getState().projectSettings.equatorLengthKm).toBe(12345);
  await app.key('s',{ctrlKey:true,shiftKey:true,code:'KeyS'});
  await waitFor(()=>expect(saved).toHaveLength(1));
  expect(saved[0]!.manifest.ui?.project?.customPalette).toEqual(next);
  expect(saved[0]!.manifest.ui?.project).not.toHaveProperty('defaultPaletteTheme');
  const reopened = loadTmapBytes('/tmp/b892.gimoza', buildTmap({ manifest: saved[0]!.manifest, baseMapImage: new Uint8Array() }));
  expect(reopened.ok).toBe(true);
  if (!reopened.ok) throw new Error('保存したファイルが読めない');
  expect(reopened.manifest).toEqual(saved[0]!.manifest);
});

it('別のファイルを開けばその基準色に替わり、空のパレットを表示できる', async()=>{
  const {app}=await boot();
  await app.click('mode-view');
  await app.open(project([]));
  await settings(app);
  expect(projectSelects()).toHaveLength(1);
  expect(screen.getByLabelText(PROJECT_FIELD_STRINGS.gridSpacingDeg)).toBeInTheDocument();
  expect(colorFields()).toHaveLength(0);
  await app.click('settings-cancel');
  await app.open(project(['#556677','#001122']));
  await settings(app);
  expect(colorFields().map(c=>c.value)).toEqual(['#556677','#001122']);
});
