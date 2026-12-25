// B324: 本物のApp→ファイル操作の橋→整合性検査→状態行。知らせだけで修復板を出さない。
import { cleanup, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { history, leafTile } from '../../domain/deletion/fixtures';
import type { DomainProject } from '../../domain/persistence';
import { mountApp } from '../fixtures-app-bench';
import type { SessionStore } from '../state/store';
import { buildEmptyProject } from './save-context';

const harness=vi.hoisted(()=>({stores:[] as unknown[]}));
vi.mock('../state/store', async(importActual)=>{
  const actual=await importActual<typeof import('../state/store')>();
  return {...actual,createSessionStore:(options:never)=>{
    const store:unknown=actual.createSessionStore(options);harness.stores.push(store);return store;
  }};
});
afterEach(()=>{cleanup();vi.restoreAllMocks();harness.stores.length=0;});

const noticeText='共有頂点でつながっていない境界';
function fixture(withWarning:boolean,broken=false):DomainProject{
  const a=leafTile('A',0,0,10,10),b=leafTile('B',10,0,10,10,undefined,withWarning?[]:[a]);
  const histories=[history('A',[{year:0,features:[a.feature],vertices:a.vertices}]),history('B',[{year:0,features:[b.feature],vertices:b.vertices}])];
  if(broken){
    const d=leafTile('D',100,0,10,10);
    histories.push(history('D',[{year:0,features:[d.feature],vertices:d.vertices.slice(1)}]));
  }
  return {...buildEmptyProject(),histories};
}
const mount=(p:DomainProject)=>mountApp(()=>harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,p);

it('知らせだけのファイルを開くと1回知らせ、記録はそのまま、次に正常なファイルを開くと消える',async()=>{
  const project=fixture(true);const app=await mount(project);
  await waitFor(()=>expect(app.store.getState().domain.histories).toEqual(project.histories));
  expect(app.has('repair-dialog')).toBe(false);
  expect(app.text('statusbar-result')).toContain(noticeText);
  expect(app.text('statusbar-result')).toContain('1 件');
  expect(app.text('statusbar-result').split(noticeText)).toHaveLength(2);
  const clean=fixture(false);
  await app.open(clean);
  await waitFor(()=>expect(app.store.getState().domain.histories).toEqual(clean.histories));
  expect(app.has('repair-dialog')).toBe(false);
  expect(app.text('statusbar-result')).not.toContain(noticeText);
});

it('本当に修復が必要な行だけを板に出し、その修復を終えてから境の件数を知らせる',async()=>{
  const app=await mount(fixture(true,true));
  expect(app.has('repair-dialog')).toBe(true);
  expect(screen.getByTestId('repair-dialog').textContent).not.toContain(noticeText);
  expect(app.text('statusbar-result')).not.toContain(noticeText);
  await app.click('repair-apply');
  await waitFor(()=>expect(app.has('repair-dialog')).toBe(false));
  expect(app.text('statusbar-result')).toContain(noticeText);
  expect(app.text('statusbar-result').split(noticeText)).toHaveLength(2);
});

it('修復を中止すれば開かず、通知もしない',async()=>{
  const old=fixture(false);const app=await mount(old);
  await app.open(fixture(true,true));
  await waitFor(()=>expect(app.has('repair-dialog')).toBe(true));
  await app.click('repair-abort');
  expect(app.has('repair-dialog')).toBe(false);
  expect(app.store.getState().domain.histories).toEqual(old.histories);
  expect(app.text('statusbar-result')).not.toContain(noticeText);
});

it('修復で境の片方を除外した場合、開いた記録にない境は知らせない',async()=>{
  const project=fixture(true);
  const b=leafTile('B',10,0,10,10);
  // Aとの境にはB独自の2点があるまま、反対側の1点だけ体が欠けている。
  const damaged={...project,histories:[project.histories[0]!,history('B',[{
    year:0,features:[b.feature],vertices:b.vertices.filter((_,i)=>i!==1),
  }])]};
  const app=await mount(damaged);
  expect(app.has('repair-dialog')).toBe(true);
  expect(screen.getByTestId('repair-dialog').textContent).not.toContain(noticeText);
  await app.click('repair-apply');
  await waitFor(()=>expect(app.has('repair-dialog')).toBe(false));
  expect(app.store.getState().domain.histories.map(h=>String(h.featureId))).toEqual(['A']);
  expect(app.text('statusbar-result')).not.toContain(noticeText);
});
