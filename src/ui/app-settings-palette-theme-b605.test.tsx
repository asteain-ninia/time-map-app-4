// B892: 既定テーマを画面から除いても、現在の保存形式と値を維持する（B605 の記録の保証は残す）。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { manifestToProject, projectsEqual, serialize, type DomainProject } from '../domain/persistence';
import { createColorInfo } from '../domain/attributes';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { withColor } from '../domain/feature';
import { timePointYear } from '../domain/time/time-point';
import { buildTmap, loadTmapBytes } from '../shell/io';
import { featureByIdAt } from './live-lookup';
import { PROPERTY_STRINGS, STYLE_STRINGS } from './property/messages';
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
  const area = leafTile('A',0,0,10,10);
  const color = createColorInfo(false,'#245678','#123456','#b20a3a','legacy-feature',.37,.83);
  return {...p,histories:[history('A',[
    {year:1000,features:[withColor(area.feature,color)],vertices:area.vertices},
    {year:1400,features:[withColor(area.feature,{...color,paletteTheme:'newer-feature'})],vertices:area.vertices},
  ])],uiSettings:{...p.uiSettings!,project:{...p.uiSettings.project,defaultPaletteTheme:theme,customPalette:['#112244','#334466']}}};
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
function expectNoThemeControl() {
  const scope=screen.getByTestId('settings-project');
  expect(scope.querySelectorAll('select')).toHaveLength(1);
  expect(screen.getByLabelText(PROJECT_FIELD_STRINGS.gridSpacingDeg)).toBeInTheDocument();
}
function change(el:HTMLElement,value:string) {
  act(()=>fireEvent.change(el,{target:{value}}));
}
function expectTheme(app:AppBench,theme:string) {
  expect(app.store.getState().projectSettings.defaultPaletteTheme).toBe(theme);
  expect(app.store.getState().domain.uiSettings.project.defaultPaletteTheme).toBe(theme);
}

it.each(['ocean','海の色',''])('読み取りのみのファイル %j も読み込め、テーマを変える欄は無い',async theme=>{
  const {app}=await boot(theme);
  await settings(app);
  expectTheme(app,theme);
  expectNoThemeControl();
  expect(screen.getByLabelText(PROJECT_FIELD_STRINGS.gridSpacingDeg)).toBeDisabled();
  const old=project(theme);
  const loaded=loadTmapBytes('/tmp/old.gimoza',buildTmap({manifest:serialize(old),baseMapImage:new Uint8Array()}));
  expect(loaded.ok).toBe(true);
  if(!loaded.ok) throw new Error('旧形式を開けない');
  expect(projectsEqual(old,manifestToProject(loaded.manifest))).toBe(true);
});

it('設定の他の欄と面の色を変えて保存・再開しても、二つのテーマの記録を保持する',async()=>{
  const {app,saved}=await boot('ocean');
  await app.click('mode-view');
  await settings(app);
  expectNoThemeControl();
  expect(screen.getByLabelText(PROJECT_FIELD_STRINGS.gridSpacingDeg)).toBeEnabled();
  change(screen.getByLabelText(PROJECT_FIELD_STRINGS.equatorLengthKm),'12345');
  await app.click('settings-save');
  await waitFor(()=>expect(app.has('settings-dialog')).toBe(false));
  expectTheme(app,'ocean');
  expect(app.store.getState().projectSettings.equatorLengthKm).toBe(12345);

  await app.moveTo(1200);
  act(()=>app.store.getState().setActiveFeature(fid('A')));
  await app.flush();
  expect(screen.getByTestId('style-section').querySelectorAll('select')).toHaveLength(0);
  change(screen.getByLabelText(STYLE_STRINGS.fillColorLabel,{exact:true}),'#18a54b');
  change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel),'新しい名');
  await app.click('save-button');
  const read=(year:number)=>featureByIdAt(app.store.getState().domain,timePointYear(year),fid('A'))!;
  expect(read(1199).color).toMatchObject({paletteTheme:'legacy-feature',fillColor:'#245678'});
  expect(read(1200).color).toMatchObject({paletteTheme:'legacy-feature',fillColor:'#18a54b',fillOpacity:.37,selectedOpacity:.83});
  expect(read(1400).color.paletteTheme).toBe('newer-feature');

  await app.key('s',{ctrlKey:true,shiftKey:true,code:'KeyS'});
  await waitFor(()=>expect(saved).toHaveLength(1));
  const manifest=saved[0]!.manifest;
  expect(manifest.ui?.project?.defaultPaletteTheme).toBe('ocean');
  const loaded=loadTmapBytes('/tmp/edited.gimoza',buildTmap({manifest,baseMapImage:new Uint8Array()}));
  expect(loaded.ok).toBe(true);
  if(!loaded.ok) throw new Error('保存したファイルが読めない');
  expect(serialize(manifestToProject(loaded.manifest))).toEqual(manifest);
  await app.open(manifestToProject(loaded.manifest));
  await app.moveTo(1200);
  expect(read(1200).color.paletteTheme).toBe('legacy-feature');
  expect(read(1400).color.paletteTheme).toBe('newer-feature');
  await settings(app);
  expectNoThemeControl();
});

it('基準色の追加を取消・保存・Undo・Redoしても既定テーマを保つ',async()=>{
  const {app}=await boot('ocean');
  await app.click('mode-view');
  for(const button of ['settings-cancel','settings-save']) {
    await settings(app);
    expectNoThemeControl();
    await app.click('settings-palette-add');
    await app.click(button);
    await waitFor(()=>expect(app.has('settings-dialog')).toBe(false));
    expectTheme(app,'ocean');
  }
  await app.key('z',{ctrlKey:true,code:'KeyZ'});
  expectTheme(app,'ocean');
  expect(app.store.getState().projectSettings.customPalette).toEqual(['#112244','#334466']);
  await app.key('y',{ctrlKey:true,code:'KeyY'});
  expectTheme(app,'ocean');
  expect(app.store.getState().projectSettings.customPalette).toHaveLength(3);
});

it('別ファイルの記録を開けば、そのファイルの既定テーマと基準色を保つ',async()=>{
  const {app}=await boot('ocean');
  await settings(app);
  expectNoThemeControl();
  await app.click('settings-cancel');
  await app.open(project('default'));
  await settings(app);
  expectNoThemeControl();
  expectTheme(app,'default');
  expect(app.store.getState().projectSettings.customPalette).toEqual(['#112244','#334466']);
});
