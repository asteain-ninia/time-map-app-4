// 地図の経度中心と、全期間削除・所属変更の予告の回帰。Appの操作入口から確定・取り消しまで通す。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { FEATURE_KIND, withColor, type Feature } from '../domain/feature';
import { checkConsistency, serialize, type DomainProject } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featureByIdAt, featuresAt } from './live-lookup';
import { LONGITUDE_SHIFT_TEXT } from './map/strings';
import { affiliationRecordPreview, affiliationRecordChanges } from './reparent/fixtures-record-preview';
import * as reparentPreview from './reparent/record-preview';
import { REPARENT_STRINGS } from './reparent/strings';
import { COMMAND_ID } from './shell/commands';
import { MENU_ITEM_LABELS } from './shell/strings';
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
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const CAL = getCalendar('gregorian');
const mount = (project: DomainProject): Promise<AppBench> =>
  mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project);
async function startEditing(app: AppBench, year: number, selected?: string): Promise<void> {
  await app.moveTo(year);
  await app.click('mode-view');
  if (selected !== undefined) {
    act(() => app.store.getState().setActiveFeature(fid(selected)));
    await app.flush();
  }
}

describe('全期間削除の予告は別の年の下位領域も名前で数える', () => {
  it.each([1000, 2000, 3000])('年 %i の上位領域の全期間削除', async (year) => {
    const a = leafTile('a', 0, 0, 10, 10, 'p');
    const b = leafTile('b', 10, 0, 10, 10, 'p', [a]);
    const c = leafTile('c', 20, 0, 10, 10, 'p', [b]);
    const p = leafTile('p', 40, 0, 10, 10);
    const app = await mount({
      ...buildEmptyProject(),
      histories: [
        history('p', [
          { year: 1000, end: 2000, features: [withName(aggregate('p'), '親')], vertices: [] },
          { year: 2000, end: 3000, features: [withName(aggregate('p'), '親')], vertices: [] },
          { year: 3000, features: [withName(p.feature, '親')], vertices: p.vertices },
        ]),
        history('a', [{ year: 1000, end: 2000, features: [withName(a.feature, '甲')], vertices: a.vertices }]),
        history('b', [{ year: 2000, end: 3000, features: [withName(b.feature, '乙')], vertices: b.vertices }]),
        history('c', [{ year: 2000, end: 3000, features: [withName(c.feature, '丙')], vertices: c.vertices }]),
      ],
    });
    await startEditing(app, year, 'p');
    const before = app.store.getState().domain;
    await app.key('Delete', { code: 'Delete' });
    expect(app.text('delete-impact-referenced')).toContain('下位領域 3 件（甲・乙 ほか 1 件）');
    await app.click('delete-impact-cancel');
    expect(app.store.getState().domain).toBe(before);
  });
});

it('合体で作った最上位の地物を同じ年に最上位へ指定しても、増えない錨を予告しない', async () => {
  const a = leafTile('a', 0, 0, 10, 10);
  const b = leafTile('b', 10, 0, 10, 10, undefined, [a]);
  const app = await mount({
    ...buildEmptyProject(),
    histories: [
      history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
      history('b', [{ year: 1000, features: [b.feature], vertices: b.vertices }]),
    ],
  });
  await startEditing(app, 1200);
  await app.click('tool-edit.merge');
  await app.tap('merge-input-layer', 5, 5);
  await app.tap('merge-input-layer', 15, 5);
  await app.click('merge-confirm');
  await app.click('merge-parent-none');
  await app.click('merge-options-confirm');
  expect(app.has('merge-options-dialog')).toBe(false);
  const at = timePointYear(1200);
  const before = app.store.getState().domain;
  const merged = featuresAt(before, at);
  expect(merged).toHaveLength(1);
  const id = merged[0]!.id;
  expect(merged[0]!.parentId).toBeUndefined();
  const recordIds = (root: DomainProject) =>
    root.histories.find((h) => h.featureId === id)?.series.entries.map((e) => e.anchor.id);
  const idsBefore = recordIds(before);
  expect(idsBefore).toHaveLength(1);
  await app.click('tool-edit.reparent');
  await app.tap('reparent-input-layer', 5, 5);
  await app.click('reparent-confirm');
  await app.click('reparent-parent-none');
  // B466: その年の錨が既にあるので、確定前に新規作成とは言わない。
  await waitFor(() => expect(app.text('reparent-preview')).not.toContain('記録が、移す地物に増えます'));
  await waitFor(() => expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
  const preview=app.text('reparent-preview');
  expect(preview).not.toContain(REPARENT_STRINGS.previewRecordsUnavailable);
  expect(preview).not.toContain('の記録を作成します');
  expect(app.store.getState().domain).toBe(before);
  await app.click('reparent-options-confirm');
  await waitFor(() => expect(app.has('reparent-options-dialog'), app.text('reparent-options-message')).toBe(false));
  const after = app.store.getState().domain;
  expect(recordIds(after)).toEqual(idsBefore);
  for(const line of affiliationRecordPreview(before,after,CAL) ?? []) expect(preview).toContain(line);
  expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
});

it.each([1000,1200])('B466: 所属変更の年%iで新設・変更・除去の予告が実際の記録に一致する', async start => {
  const c=leafTile('c',0,0,10,10,'p');
  const p=aggregate('p');
  const app=await mount({...buildEmptyProject(),histories:[
    history('p',[{year:start,features:[p],vertices:[]}]),
    history('c',[{year:start,features:[c.feature],vertices:c.vertices}]),
  ]});
  await startEditing(app,1200);
  // 地図では描かれている地物が選ばれるので、下位領域 c を押せる深さにする。
  act(()=>app.store.getState().setGlobalDepth(1));
  await app.flush();
  const before=app.store.getState().domain;
  await app.click('tool-edit.reparent');
  await app.tap('reparent-input-layer',5,5);
  await app.click('reparent-confirm');
  await app.click('reparent-parent-none');
  await waitFor(()=>expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
  const preview=app.text('reparent-preview');
  expect(preview).not.toContain(REPARENT_STRINGS.previewRecordsUnavailable);
  if(start===1000) expect(preview).toContain('の記録を作成します');
  else expect(preview).not.toContain('の記録を作成します');
  expect(app.store.getState().domain).toBe(before);
  await app.click('reparent-options-confirm');
  await waitFor(()=>expect(app.has('reparent-options-dialog')).toBe(false));
  const after=app.store.getState().domain;
  const actual=affiliationRecordPreview(before,after,CAL);
  expect(actual).not.toBeNull();
  // 上位領域がどの年にも存在しなくなるとき（1200 年から始まる記録しか無い）は、記録の削除もその 1 文で表示し、
  // 「記録を削除します」を重ねない（B576）。
  const gone='「agg-p」から1200年の記録を削除します。';
  if(start===1200){
    expect(actual).toContain(gone);
    expect(preview).toContain('集約地物「agg-p」は下位領域がすべてなくなるため、どの年にも存在しなくなり、記録も同時に削除されます。');
    expect(preview).not.toContain(gone);
  }
  for(const line of actual ?? []) if(line!==gone) expect(preview).toContain(line);
  expect(checkConsistency(after,CAL).inconsistencies).toEqual([]);
  await app.click('menu-edit');
  const undo=screen.getAllByRole('menuitem').find(item=>item.textContent?.startsWith(MENU_ITEM_LABELS[COMMAND_ID.EditUndo]));
  expect(undo).toBeDefined();
  act(()=>fireEvent.click(undo!));
  await app.flush();
  expect(serialize(app.store.getState().domain)).toEqual(serialize(before));
});

it('Q25: 自動配色の追加記録も所属変更の確認に含める',async()=>{
  const a=leafTile('a',0,0,10,10,'p');
  const b=leafTile('b',10,0,10,10,'p',[a]);
  const c=leafTile('c',20,0,10,10,undefined,[b]);
  const d=leafTile('d',30,0,10,10,undefined,[c]);
  const named=<F extends Feature>(feature:F,name:string)=>withName(withColor(feature,{...feature.color,autoColorEnabled:true}),name);
  const app=await mount({...buildEmptyProject(),histories:[
    history('p',[{year:1000,features:[named(aggregate('p'),'親')],vertices:[]}]),
    ...[a,b,c,d].map((tile,i)=>history(['a','b','c','d'][i]!,[{year:1000,features:[named(tile.feature,['甲','乙','丙','丁'][i]!)],vertices:tile.vertices}])),
  ]});
  await startEditing(app,1200);
  const before=app.store.getState().domain;
  await app.click('tool-edit.reparent');
  await app.tap('reparent-input-layer',25,5);
  await app.click('reparent-confirm');
  await app.click('reparent-parent-existing-pick-item-p');
  await waitFor(()=>expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
  const preview=app.text('reparent-preview');
  const previewLines=Array.from(screen.getByTestId('reparent-preview').querySelectorAll('li'), e=>e.textContent??'');
  expect(app.store.getState().domain).toBe(before);
  await app.click('reparent-options-confirm');
  await waitFor(()=>expect(app.has('reparent-options-dialog')).toBe(false));
  const after=app.store.getState().domain;
  const added=after.histories.filter(h=>h.series.entries.some(e=>e.start.year===1200)&&
    !before.histories.find(old=>old.featureId===h.featureId)?.series.entries.some(e=>e.start.year===1200));
  expect(added.map(h=>h.featureId).sort()).toEqual(['a','b','c','d']);
  for(const name of ['甲','乙','丙','丁','親']){
    expect(preview).toContain(`「${name}」`);
    expect(previewLines.filter(line=>line.startsWith('自動配色で、') && line.includes('1200年の記録を変更します。')).some(line=>line.includes(`「${name}」`))).toBe(false);
  }
  expect(checkConsistency(after,CAL).inconsistencies).toEqual([]);
});

it('Q25: 実Appで入力・未保存の印・読み込みの旗を変えても古い試しを使わない',async()=>{
  const a=leafTile('a',0,0,10,10);
  const b=leafTile('b',10,0,10,10,undefined,[a]);
  const app=await mount({...buildEmptyProject(),histories:[
    history('a',[{year:1000,features:[a.feature],vertices:a.vertices}]),
    history('b',[{year:1000,features:[b.feature],vertices:b.vertices}]),
  ]});
  await startEditing(app,1200);
  const before=app.store.getState().domain;
  const spy=vi.spyOn(reparentPreview,'affiliationRecordPresentation');
  await app.click('tool-edit.reparent');
  await app.tap('reparent-input-layer',5,5);
  await app.click('reparent-confirm');
  await app.click('reparent-parent-create');
  await waitFor(()=>expect(spy).toHaveBeenCalledTimes(1));
  const name=screen.getByTestId('reparent-parent-create-name');
  const kind=screen.getByTestId('reparent-parent-create-kind');
  for(const value of ['新','新国','新国名']){
    act(()=>fireEvent.change(name,{target:{value}}));
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,220));});
    expect(spy).toHaveBeenCalledTimes(1);
    expect(app.text('reparent-preview')).toContain(`「${value}」`);
  }
  act(()=>fireEvent.change(kind,{target:{value:'連邦'}}));
  act(()=>app.store.setState({projectDirty:!app.store.getState().projectDirty}));
  await act(async()=>{await new Promise(resolve=>setTimeout(resolve,220));});
  expect(spy).toHaveBeenCalledTimes(1);
  expect(app.store.getState().domain).toBe(before);
  // 実際の読み込みは行わず、旗の再現だけで以前の試しを消し、解除後に取り直す。
  act(()=>app.store.getState().setDocumentLoadActive(true));
  await act(async()=>{await new Promise(resolve=>setTimeout(resolve,220));});
  expect(spy).toHaveBeenCalledTimes(1);
  act(()=>app.store.getState().setDocumentLoadActive(false));
  await waitFor(()=>expect(spy).toHaveBeenCalledTimes(2));
  await waitFor(()=>expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
  const preview=app.text('reparent-preview');
  const recordLines=Array.from(screen.getByTestId('reparent-preview').querySelectorAll('li'), e=>e.textContent??'').filter(line=>line.endsWith('に1200年の記録を作成します。'));
  expect(recordLines.some(line=>line.includes('「新国名」'))).toBe(true);
  expect(recordLines.join('')).not.toContain('__B466_PREVIEW_AGGREGATE__');
  await app.click('reparent-options-confirm');
  await waitFor(()=>expect(app.has('reparent-options-dialog')).toBe(false));
  const after=app.store.getState().domain;
  const created=featuresAt(after,timePointYear(1200)).find(f=>f.kind===FEATURE_KIND.Aggregate);
  expect(created?.attributes.name).toBe('新国名');
  expect(created?.kindLabel).toBe('連邦');
  const added=affiliationRecordChanges(before,after,CAL)?.filter(c=>c.kind==='added')??[];
  expect(added.map(c=>c.name).sort()).toEqual(['leaf-a','leaf-b','新国名'].sort());
  for(const change of added)expect(preview).toContain(`「${change.name}」`);
  expect(preview).toContain('自動配色で、「leaf-b」に1200年の記録を作成します');
  expect(checkConsistency(after,CAL).inconsistencies).toEqual([]);
});

describe('地図の経度中心を切り替えても穴を追加・削除できる', () => {
  it.each([{ pacific: false, turn: 0 }, { pacific: true, turn: 360 }])(
    '180度中心=$pacific: 西経175〜155度の面', async ({ pacific, turn }) => {
      const a = leafTile('a', -175, 0, 20, 20);
      const app = await mount({
        ...buildEmptyProject(),
        histories: [history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }])],
      });
      await startEditing(app, 1200);
      act(() => {
        fireEvent.click(screen.getByRole('button', { name: pacific
          ? LONGITUDE_SHIFT_TEXT.presetPacific
          : LONGITUDE_SHIFT_TEXT.presetPrimeMeridian }));
      });
      await app.flush();
      const rings = () => {
        const f = featureByIdAt(app.store.getState().domain, timePointYear(1200), fid('a'));
        if (f?.kind !== FEATURE_KIND.Leaf) throw new Error('面が存在しない');
        return f.shape.rings;
      };
      await app.click('tool-edit.ring');
      await app.tap('ring-edit-input-layer', -172 + turn, 2);
      for (const [lon, lat] of [[-170, 5], [-160, 5], [-165, 10]] as const) {
        await app.tap('ring-edit-input-layer', lon + turn, lat);
      }
      await app.click('ring-edit-confirm');
      expect(rings()).toHaveLength(2);
      const afterAdd = app.store.getState().domain;
      expect(checkConsistency(afterAdd, CAL).inconsistencies).toEqual([]);
      // 新しく作った穴の内側を、追加と同じ周で選ぶ。
      if (!app.has('ring-edit-submode')) await app.click('tool-edit.ring');
      await app.click('ring-edit-submode');
      await app.tap('ring-edit-input-layer', -172 + turn, 2);
      await app.tap('ring-edit-input-layer', -165 + turn, 7);
      await app.click('ring-delete-impact-confirm');
      expect(rings()).toHaveLength(1);
      expect(checkConsistency(app.store.getState().domain, CAL).inconsistencies).toEqual([]);
      await app.key('z', { ctrlKey: true });
      expect(serialize(app.store.getState().domain)).toEqual(serialize(afterAdd));
    },
  );
});

describe('B466: 直轄領の記録の本数は名前の扱いに従う', () => {
  it.each([
    { label: 'A 空欄・後年改名', rename: true, first: undefined, final: '', missing: '「新国 直轄領」に1500年の記録を作成します。' },
    { label: 'A 既定名・後年改名', rename: true, first: undefined, final: '旧国 直轄領', missing: '「新国 直轄領」に1500年の記録を作成します。' },
    { label: 'B 空欄・後年統合', rename: false, first: '', final: '', missing: '「甲国」・「甲国 直轄領」から1800年の記録を削除します。' },
    { label: 'C 同じ利用者名・後年統合', rename: false, first: '直', final: '直', missing: '「甲国」・「直」から1800年の記録を削除します。' },
    { label: '新しい利用者名・後年改名', rename: true, first: undefined, final: '新しい直轄領', missing: undefined },
  ])('$label', async ({rename, first, final, missing}) => {
    const a = leafTile('a', 0, 0, 10, 10);
    const c = leafTile('c', 10, 0, 10, 10, undefined, [a]);
    const d = leafTile('d', 20, 0, 10, 10, undefined, [c]);
    const named = (f: typeof a.feature, name: string) => withName(withColor(f, {...f.color,autoColorEnabled:false}),name);
    const app = await mount({...buildEmptyProject(), histories:[
      history('a', [{year:1000,features:[named(a.feature,rename?'旧国':'甲国')],vertices:a.vertices},
        ...(rename?[{year:1500,features:[named(a.feature,'新国')],vertices:a.vertices}]:[])]),
      history('c', [{year:1000,features:[named(c.feature,'丙国')],vertices:c.vertices}]),
      history('d', [{year:1000,features:[named(d.feature,'丁国')],vertices:d.vertices}]),
    ]});
    await startEditing(app,first===undefined?1200:1800);
    async function open(x:number) {
      if(!app.has('reparent-input-layer')) await app.click('tool-edit.reparent');
      await app.tap('reparent-input-layer',x,5);
      await app.click('reparent-confirm');
      await app.click('reparent-parent-existing-pick-item-a');
      await waitFor(()=>expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
    }
    async function setName(value:string) {
      act(()=>fireEvent.change(screen.getByTestId('reparent-direct-domain-name'),{target:{value}}));
      await waitFor(()=>expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
    }
    async function confirm() {
      await app.click('reparent-options-confirm');
      await waitFor(()=>expect(app.has('reparent-options-dialog'),app.text('reparent-options-message')).toBe(false));
    }
    if(first!==undefined){
      await open(15);
      await setName(first);
      await confirm();
      await app.moveTo(1200);
    }
    const before=app.store.getState().domain;
    const spy=vi.spyOn(reparentPreview,'affiliationRecordPresentation');
    await open(first===undefined?15:25);
    if(missing===undefined){
      await setName('新');
      const count=spy.mock.calls.length;
      for(const value of ['新しい','新しい直轄','新しい直轄領']){
        await setName(value);
        await act(async()=>{await new Promise(resolve=>setTimeout(resolve,220));});
        expect(spy).toHaveBeenCalledTimes(count);
      }
    } else if(final!=='') await setName(final);
    const preview=app.text('reparent-preview');
    expect(app.store.getState().domain).toBe(before);
    await confirm();
    const after=app.store.getState().domain;
    expect(checkConsistency(after,CAL).inconsistencies).toEqual([]);
    const actual=affiliationRecordPreview(before,after,CAL);
    expect(actual).not.toBeNull();
    if(missing!==undefined){
      expect(actual).toContain(missing);
      expect(preview).toContain(missing);
    } else {
      expect(preview).not.toContain('「新国 直轄領」');
      expect(preview).toContain('「新しい直轄領」');
    }
    for(const line of actual??[])expect(preview).toContain(line);
  });
});
