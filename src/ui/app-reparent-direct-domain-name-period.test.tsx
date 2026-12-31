// B237: 所属変更で指定する直轄領の名前の期間は、確定した記録の区間と一致する。
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { effectiveEnd } from '../domain/anchor-series';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { isDirectDomainLeaf } from '../domain/feature';
import { getCalendar } from '../domain/time/calendar';
import { REPAIR_OPTION, serialize, type DomainProject } from '../domain/persistence/index';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, runLabeledMenuCommand } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { COMMAND_ID } from './shell/commands';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
afterEach(() => { vi.restoreAllMocks(); });
const CAL = getCalendar('gregorian');

type Mode = 'early' | 'later' | 'never' | 'gap' | 'unbounded' | 'later-unbounded' | 'reserved' | 'reserved-same' | 'returning';
function material(mode: Mode): DomainProject {
  const p = leafTile('p', 0, 0, 40, 40);
  const d = leafTile('d', 0, 0, 40, 40, 'p', [p]);
  const child = leafTile('x', 0, 50, 40, 10, 'p');
  const small = leafTile('y', 50, 0, 10, 10);
  const cover = leafTile('y', -5, -5, 50, 50);
  const start = 3400;
  const reserved = mode === 'reserved' || mode === 'reserved-same';
  const unbounded = mode === 'unbounded' || mode === 'later-unbounded';
  const own = history('p', [
    ...(reserved ? [{year:1000,end:2000,features:[aggregate('p')],vertices:[]}] : []),
    { year: reserved ? 2000 : 1000, ...(unbounded ? {} : {end:start}), features: [withName(p.feature, '王国')], vertices: p.vertices },
    ...(unbounded ? [] : [{ year:start, features:[withName(aggregate('p'), '王国')], vertices:[] }]),
    ...(mode === 'returning' ? [
      {year:3600,end:3800,features:[withName(p.feature,'王国')],vertices:p.vertices},
      {year:3800,features:[withName(aggregate('p'),'王国')],vertices:[]},
    ] : []),
  ]);
  const oldDomainRecord = (year:number, name:string, end?:number) => ({
    year, ...(end===undefined?{}:{end}), features:[{...withName(d.feature,name),directDomain:true as const,directDomainNamedByUser:true as const}], vertices:d.vertices,
  });
  const oldDomain = history('d', [
    // 末端の年には存在しない直轄領の記録を、前の国で存在していた直轄領が持っている場合。
    ...(reserved ? [oldDomainRecord(1000,'古王領',2000),oldDomainRecord(3200,'中王領',3300)] : []),
    ...(mode==='reserved-same' ? [oldDomainRecord(3300,'中王領',3400)] : []),
    oldDomainRecord(start,'王領'),
    ...(mode==='returning' ? [oldDomainRecord(3500,'改王領'),oldDomainRecord(3800,'終王領')] : []),
  ]);
  const x = history('x', mode==='returning' ? [
    {year:start,end:3600,features:[child.feature],vertices:child.vertices},
    {year:3800,features:[child.feature],vertices:child.vertices},
  ] : [{year:start,features:[child.feature],vertices:child.vertices}]);
  const tileOf = (tile: typeof small, year:number,end?:number) => ({
    year, ...(end===undefined?{}:{end}), features:[withName(tile.feature,'乙州')], vertices:tile.vertices,
  });
  // 上位領域の末端期間中に新しい子が全部覆う年を挟む。
  const y = history('y', mode === 'later' || mode === 'later-unbounded'
    ? [tileOf(cover,3000,3200),tileOf(small,3200,unbounded?undefined:3400)]
    : mode === 'never' ? [tileOf(cover,3000,3400)]
      : mode === 'gap' ? [tileOf(small,3000,3100),tileOf(cover,3100,3200),tileOf(small,3200,3400)]
        : [tileOf(small,3000,mode==='unbounded'?undefined:mode==='returning'?3800:3400)]);
  return {
    ...buildEmptyProject(),
    histories: unbounded ? [own,y] : [own,x,oldDomain,y],
  };
}

function domainNamePeriods(project:DomainProject): (readonly [number,number | null,string])[] {
  return project.histories.flatMap(h=>h.series.entries.flatMap((e,i)=>{
    const record=e.anchor.snapshot.features.find(f=>isDirectDomainLeaf(f) && f.parentId===fid('p'));
    return record===undefined?[]:[[e.start.year,effectiveEnd(h.series.entries,i,CAL)?.year??null,record.attributes.name] as const];
  }));
}

describe('B237: 名前を指定する区間を確認画面に表示する',()=>{
  it.each([
    {mode:'early', input:'新王領', periods:[[3000,3400,'新王領'],[3400,null,'王領']], lines:['3000年から3400年の直前まで、直轄領の名前を「新王領」にします。']},
    {mode:'early', input:'王領', periods:[[3000,null,'王領']], lines:['3000年から3400年の直前まで、直轄領の名前を「王領」にします。']},
    {mode:'early', input:'', periods:[[3000,null,'王領']], lines:['3000年から3400年の直前まで、直轄領の名前を「王領」にします。']},
    {mode:'later', input:'新王領', periods:[[3200,3400,'新王領'],[3400,null,'王領']], lines:['3200年から3400年の直前まで、直轄領の名前を「新王領」にします。']},
    {mode:'gap', input:'新王領', periods:[[3000,3100,'新王領'],[3200,3400,'新王領'],[3400,null,'王領']], lines:['3000年から3100年の直前まで、直轄領の名前を「新王領」にします。','3200年から3400年の直前まで、直轄領の名前を「新王領」にします。']},
    {mode:'never', input:'新王領', periods:[[3400,null,'王領']], lines:['この変更では、直轄領の新しい名前が使われる年はありません。']},
    {mode:'unbounded', input:'新王領', periods:[[3000,null,'新王領']], lines:[]},
    {mode:'later-unbounded', input:'新王領', periods:[[3200,null,'新王領']], lines:['3200年以降、直轄領の名前を「新王領」にします。']},
    {mode:'reserved', input:'新王領', periods:[[1000,2000,'古王領'],[3000,3200,'新王領'],[3200,3300,'中王領'],[3300,3400,'新王領'],[3400,null,'王領']], lines:['3000年から3200年の直前まで、直轄領の名前を「新王領」にします。','3300年から3400年の直前まで、直轄領の名前を「新王領」にします。']},
    {mode:'reserved', input:'中王領', periods:[[1000,2000,'古王領'],[3000,3400,'中王領'],[3400,null,'王領']], lines:['3000年から3200年の直前まで、直轄領の名前を「中王領」にします。','3300年から3400年の直前まで、直轄領の名前を「中王領」にします。']},

  ] as const)('$mode / $input',async({mode,input,periods,lines})=>{
    const app=await mountApp(latestStore,material(mode));
    if(app.has('repair-dialog'))await app.click('repair-apply'); // 全面と子の重なりを残してから、所属変更で解く。
    await app.moveTo(3000);
    await app.click('mode-view');
    const before=app.store.getState().domain;
    await app.click('ledger-mark-y');
    await app.click('tool-edit.reparent');
    await app.click('reparent-confirm');
    await app.click('reparent-parent-existing-pick-item-p');
    act(()=>fireEvent.change(screen.getByTestId('reparent-direct-domain-name'),{target:{value:input}}));
    await waitFor(()=>expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
    const preview=Array.from(screen.getByTestId('reparent-preview').querySelectorAll('li'),e=>e.textContent??'');
    expect(app.store.getState().domain).toBe(before);
    await app.click('reparent-options-confirm');
    await waitFor(()=>expect(app.has('reparent-options-dialog'),app.text('reparent-options-message')).toBe(false));
    expect(app.has('conflict-dialog')).toBe(false);
    const after=app.store.getState().domain;
    expect(domainNamePeriods(after)).toEqual(periods);
    await runLabeledMenuCommand(app,'edit',COMMAND_ID.EditUndo);
    expect(serialize(app.store.getState().domain)).toEqual(serialize(before));
    expect(preview.filter(line=>line.includes('直轄領の名前を「') || line.includes('直轄領の新しい名前が使われる年はありません'))).toEqual(lines);
  });

  it.each([
    { mode:'returning', input:'', checks:[[3000,'王領'],[3600,'改王領'],[3700,'改王領'],[3800,'終王領']], lines:['3000年から3400年の直前まで、直轄領の名前を「王領」にします。','3600年から3800年の直前まで、直轄領の名前を「改王領」にします。'] },
    { mode:'reserved-same', input:'新王領', checks:[[3000,'新王領'],[3200,'中王領'],[3300,'中王領'],[3400,'王領']], lines:['3000年から3200年の直前まで、直轄領の名前を「新王領」にします。'] },
  ] as const)('審査の反例 $mode: 名前のつく範囲を確定の記録と照合する',async({mode,input,checks,lines})=>{
    const app=await mountApp(latestStore,material(mode));
    if(app.has('repair-dialog')){
      // 読み込み時の検査はそのまま残し、この所属変更で作られる記録だけを確かめる。
      for(const option of screen.queryAllByTestId(new RegExp(`^repair-option-\\d+-${REPAIR_OPTION.KeepLeafWithChildren}$`))) {
        act(()=>fireEvent.click(option));
      }
      await app.click('repair-apply');
    }
    await app.moveTo(3000);await app.click('mode-view');
    const before=app.store.getState().domain;
    if(mode==='reserved-same')expect(domainNamePeriods(before)).toContainEqual([3300,3400,'中王領']);
    if(mode==='returning')expect(domainNamePeriods(before)).toContainEqual([3500,3800,'改王領']);
    await app.click('ledger-mark-y');await app.click('tool-edit.reparent');await app.click('reparent-confirm');
    await app.click('reparent-parent-existing-pick-item-p');
    act(()=>fireEvent.change(screen.getByTestId('reparent-direct-domain-name'),{target:{value:input}}));
    await waitFor(()=>expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
    const preview=Array.from(screen.getByTestId('reparent-preview').querySelectorAll('li'),e=>e.textContent??'');
    expect(app.store.getState().domain).toBe(before);
    await app.click('reparent-options-confirm');
    await waitFor(()=>expect(app.has('reparent-options-dialog'),app.text('reparent-options-message')).toBe(false));
    expect(app.has('conflict-dialog')).toBe(false);
    const after=app.store.getState().domain;
    const saved=domainNamePeriods(after);
    for(const [year,name] of checks)expect(saved.find(([start,end])=>start<=year && (end===null || end>year))?.[2],String(year)).toBe(name);
    await runLabeledMenuCommand(app,'edit',COMMAND_ID.EditUndo);
    expect(serialize(app.store.getState().domain)).toEqual(serialize(before));
    const periodLines=preview.filter(line=>line.includes('直轄領の名前を「'));
    expect(periodLines).toEqual(lines);
  });
});
