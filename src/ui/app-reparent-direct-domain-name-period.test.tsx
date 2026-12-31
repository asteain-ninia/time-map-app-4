// B237: 所属変更で指定する直轄領の名前の期間は、確定した記録の区間と一致する。
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { effectiveEnd } from '../domain/anchor-series';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { isDirectDomainLeaf } from '../domain/feature';
import { getCalendar } from '../domain/time/calendar';
import { serialize, type DomainProject } from '../domain/persistence/index';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, runLabeledMenuCommand } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { COMMAND_ID } from './shell/commands';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
afterEach(() => { vi.restoreAllMocks(); });
const CAL = getCalendar('gregorian');

function material(mode: 'early' | 'later' | 'never' | 'gap' | 'unbounded' | 'reserved'): DomainProject {
  const p = leafTile('p', 0, 0, 40, 40);
  const d = leafTile('d', 0, 0, 40, 40, 'p', [p]);
  const child = leafTile('x', 0, 50, 40, 10, 'p');
  const small = leafTile('y', 50, 0, 10, 10);
  const cover = leafTile('y', -5, -5, 50, 50);
  const start = 3400;
  const own = history('p', [
    ...(mode === 'reserved' ? [{year:1000,end:2000,features:[aggregate('p')],vertices:[]}] : []),
    { year: mode === 'reserved' ? 2000 : 1000, ...(mode === 'unbounded' ? {} : {end:start}), features: [withName(p.feature, '王国')], vertices: p.vertices },
    ...(mode === 'unbounded' ? [] : [{ year:start, features:[withName(aggregate('p'), '王国')], vertices:[] }]),
  ]);
  const oldDomainRecord = (year:number, name:string, end?:number) => ({
    year, ...(end===undefined?{}:{end}), features:[{...withName(d.feature,name),directDomain:true as const,directDomainNamedByUser:true as const}], vertices:d.vertices,
  });
  const oldDomain = history('d', [
    // 末端の年には存在しない直轄領の記録を、前の国で存在していた直轄領が持っている場合。
    ...(mode==='reserved' ? [oldDomainRecord(1000,'古王領',2000),oldDomainRecord(3200,'中王領',3300)] : []),
    oldDomainRecord(start,'王領'),
  ]);
  const x = history('x', [{year:start,features:[child.feature],vertices:child.vertices}]);
  const tileOf = (tile: typeof small, year:number,end?:number) => ({
    year, ...(end===undefined?{}:{end}), features:[withName(tile.feature,'乙州')], vertices:tile.vertices,
  });
  // 上位領域の末端期間中に新しい子が全部覆う年を挟む。
  const y = history('y', mode === 'later' ? [tileOf(cover,3000,3200),tileOf(small,3200,3400)]
    : mode === 'never' ? [tileOf(cover,3000,3400)]
      : mode === 'gap' ? [tileOf(small,3000,3100),tileOf(cover,3100,3200),tileOf(small,3200,3400)]
        : [tileOf(small,3000,mode==='unbounded'?undefined:3400)]);
  return {
    ...buildEmptyProject(),
    histories: mode === 'unbounded' ? [own,y] : [own,x,oldDomain,y],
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
    {mode:'early', input:'新王領', periods:[[3000,3400,'新王領'],[3400,null,'王領']], lines:['直轄領の名前を指定する期間は、3000年から3400年の直前までです。']},
    {mode:'early', input:'王領', periods:[[3000,null,'王領']], lines:['直轄領の名前を指定する期間は、3000年から3400年の直前までです。']},
    {mode:'early', input:'', periods:[[3000,null,'王領']], lines:['直轄領の名前を指定する期間は、3000年から3400年の直前までです。']},
    {mode:'later', input:'新王領', periods:[[3200,3400,'新王領'],[3400,null,'王領']], lines:['直轄領の名前を指定する期間は、3200年から3400年の直前までです。']},
    {mode:'gap', input:'新王領', periods:[[3000,3100,'新王領'],[3200,3400,'新王領'],[3400,null,'王領']], lines:['直轄領の名前を指定する期間は、3000年から3100年の直前までです。','直轄領の名前を指定する期間は、3200年から3400年の直前までです。']},
    {mode:'never', input:'新王領', periods:[[3400,null,'王領']], lines:['この変更では、直轄領の名前を指定する期間はありません。']},
    {mode:'unbounded', input:'新王領', periods:[[3000,null,'新王領']], lines:['直轄領の名前を指定する期間は、3000年以降です。']},
    {mode:'reserved', input:'新王領', periods:[[1000,2000,'古王領'],[3000,3200,'新王領'],[3200,3300,'中王領'],[3300,3400,'新王領'],[3400,null,'王領']], lines:['直轄領の名前を指定する期間は、3000年から3200年の直前までです。','直轄領の名前を指定する期間は、3300年から3400年の直前までです。']},
    {mode:'reserved', input:'中王領', periods:[[1000,2000,'古王領'],[3000,3400,'中王領'],[3400,null,'王領']], lines:['直轄領の名前を指定する期間は、3000年から3200年の直前までです。','直轄領の名前を指定する期間は、3300年から3400年の直前までです。']},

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
    expect(preview.filter(line=>line.includes('直轄領の名前を指定する期間'))).toEqual(lines);
  });
});
